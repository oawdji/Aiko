/**
 * LLM 生成层（bookshelf 插件从 index.mjs 拆出）：
 * - parseAnnotations / sanitizeNoteComment：纯解析（quote 逐字校验、剧透过滤）；
 * - 四个生成工厂（批注 / 划线评论 / 故事线 recap / 章节情绪）：依赖经参数注入
 *   （api / sqlite / loadPrompt / truncate / nowIso 与各 getter），保持无状态纯函数化，
 *   便于测试与未来复用。
 */

export const MAX_ANNOTATION_LENGTH = 280;
export const MAX_NOTE_COMMENT_LENGTH = 280;
export const MAX_RECAP_LENGTH = 400;
export const CHARS_PER_ANNOTATION = 3000;
export const MAX_ANNOTATIONS_PER_CHAPTER = 3;

/** 解析批注 JSON：quote 必须逐字命中章节正文，剧透/空反应过滤，按 maxCount 截取。 */
export function parseAnnotations(raw, chunks, maxCount, truncate) {
  let text = String(raw ?? '').trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) text = fence[1].trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return [];
  let parsed;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return [];
  }
  const items = Array.isArray(parsed?.annotations) ? parsed.annotations : [];
  const byIndex = new Map(chunks.map((chunk) => [chunk.chunk_index, chunk]));
  const picked = [];
  for (const item of items) {
    if (picked.length >= maxCount) break;
    if (!item || typeof item !== 'object') continue;
    const chunkIndex = Number(item.chunk) - 1;
    const chunk = byIndex.get(chunkIndex);
    if (!chunk) continue;
    const quote = typeof item.quote === 'string' ? item.quote.trim() : '';
    if (quote.length < 4 || quote.length > 200) continue;
    const startOffset = chunk.content.indexOf(quote);
    if (startOffset < 0) continue;
    const reaction = truncate(
      typeof item.reaction === 'string' ? item.reaction.trim() : '',
      MAX_ANNOTATION_LENGTH,
    );
    if (!reaction || /剧透|结局是|后面会|接下来会|最终会|最后会/.test(reaction)) continue;
    if (picked.some((a) => a.chunkIndex === chunkIndex && Math.abs(a.startOffset - startOffset) < quote.length)) {
      continue;
    }
    picked.push({ chunkIndex, startOffset, endOffset: startOffset + quote.length, quote, content: reaction });
  }
  return picked;
}

/** 划线评论清洗：取首段、去引号、剧透/空过滤。 */
export function sanitizeNoteComment(raw, truncate) {
  let text = String(raw ?? '').trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) text = fence[1].trim();
  text = text.replace(/^["“']+|["”']+$/g, '').trim();
  text = text.split(/\n{2,}/)[0].trim();
  const comment = truncate(text, MAX_NOTE_COMMENT_LENGTH);
  if (!comment || /剧透|结局是|后面会|接下来会|最终会|最后会/.test(comment)) return null;
  return comment;
}

/**
 * 章节批注生成工厂。deps 注入：api（llm/emotion）、sqlite、loadPrompt、
 * truncate、nowIso 与上下文 getter（getBook/getChapterChunks/getRecapRow/
 * relationshipHint/personaHint/emotionLine）。
 */
export function createChapterAnnotationGenerator(deps) {
  const { api, sqlite, loadPrompt, truncate, nowIso, getBook, getChapterChunks, getRecapRow, relationshipHint, personaHint, emotionLine } = deps;
  return async function generateChapterAnnotations(session, chapter) {
    try {
      if (typeof api.llm?.complete !== 'function') throw new Error('llm unavailable');
      const book = getBook(session.book_id, session.agent_id);
      if (!book) throw new Error('book missing');
      const chunks = getChapterChunks(session.book_id, chapter);
      if (chunks.length === 0) throw new Error('chapter empty');
      const recapRow = getRecapRow(session.id);
      const recapContent =
        recapRow && recapRow.status === 'ready' && recapRow.content
          ? truncate(recapRow.content, MAX_RECAP_LENGTH)
          : '';
      const chapterBody = truncate(
        chunks.map((chunk) => `[第 ${chunk.chunk_index + 1} 段]\n${truncate(chunk.content, 1800)}`).join('\n\n'),
        12_000,
      );
      // 按章节篇幅自适应批注数量（硬顶 MAX_ANNOTATIONS_PER_CHAPTER）。
      const totalChars = chunks.reduce((sum, chunk) => sum + chunk.content.length, 0);
      const targetCount = Math.min(
        MAX_ANNOTATIONS_PER_CHAPTER,
        Math.max(1, Math.ceil(totalChars / CHARS_PER_ANNOTATION)),
      );
      const raw = await api.llm.complete({
        system: loadPrompt('bookshelf_annotation_system', deps.annotationSystemPrompt),
        prompt: [
          `书名：《${book.title}》`,
          `章节：${chapter.title ?? '未命名章节'}`,
          relationshipHint(session.agent_id),
          personaHint(session.agent_id)
            ? `你的人格（批注必须出自"你"这个人格，用她的语气、节奏和小习惯写，绝不要用书评人或读后感口吻）：\n${personaHint(session.agent_id)}`
            : '',
          emotionLine(session.agent_id) ? `\n${emotionLine(session.agent_id)}` : '',
          `批注数量：${targetCount} 条（按章节篇幅自动确定）`,
          recapContent
            ? `你们已读部分的故事线（理解本章的背景，禁止据此提及未读章节）：\n${recapContent}`
            : '',
          '\n这一章的内容（只能讨论这些）：',
          chapterBody,
        ].filter(Boolean).join('\n'),
        maxOutputTokens: 2000,
        timeoutMs: 60_000,
      });
      const annotations = parseAnnotations(raw, chunks, targetCount, truncate);
      // 空响应（如推理模型把 token 预算耗在思考上导致截断）不能当作"本章无批注"，否则用户看到 ready 却无法重试。
      if (annotations.length === 0) throw new Error('no usable annotations from llm');
      sqlite.transaction(() => {
          const run = deps.getChapterRun(session.id, chapter.key);
          if (!run || run.status !== 'pending') return;
          if (!deps.getSession(session.id, session.agent_id) || !deps.bookExists(session.book_id)) return;
          sqlite
            .prepare('DELETE FROM book_annotations WHERE session_id = ? AND chunk_index BETWEEN ? AND ?')
            .run(session.id, chapter.startChunk, chapter.endChunk);
          const insert = sqlite.prepare(
            `INSERT INTO book_annotations
              (id, agent_id, book_id, session_id, chunk_index, start_offset, end_offset, quote, content, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          );
          for (const annotation of annotations) {
            insert.run(
              `bann_${deps.randomUUID()}`,
              session.agent_id,
              session.book_id,
              session.id,
              annotation.chunkIndex,
              annotation.startOffset,
              annotation.endOffset,
              annotation.quote,
              annotation.content,
              nowIso(),
            );
          }
          sqlite
            .prepare(
              "UPDATE reading_chapter_runs SET status = 'ready', updated_at = ? WHERE session_id = ? AND chapter_key = ?",
            )
            .run(nowIso(), session.id, chapter.key);
        })();
    } catch (error) {
      console.warn('[aiko-bookshelf] annotation failed:', error instanceof Error ? error.message : error);
      sqlite
        .prepare(
          `UPDATE reading_chapter_runs SET status = 'failed', updated_at = ?
           WHERE session_id = ? AND chapter_key = ? AND status = 'pending'`,
        )
        .run(nowIso(), session.id, chapter.key);
    }
  };
}

/** 划线评论生成工厂。 */
export function createNoteCommentGenerator(deps) {
  const { api, sqlite, loadPrompt, truncate, nowIso, getBook, chapterAt, getChapterChunks, relationshipHint, personaHint, emotionLine } = deps;
  return async function generateNoteComment(noteId, session, chunkIndex, quote, noteText) {
    try {
      if (typeof api.llm?.complete !== 'function') throw new Error('llm unavailable');
      const book = getBook(session.book_id, session.agent_id);
      const chapter = chapterAt(session.book_id, chunkIndex);
      if (!book || !chapter) throw new Error('chapter missing');
      const chapterText = getChapterChunks(session.book_id, chapter)
        .map((chunk) => chunk.content)
        .join('\n');
      const raw = await api.llm.complete({
        system: loadPrompt('bookshelf_note_comment_system', deps.noteCommentSystemPrompt),
        prompt: [
          `书名：《${book.title}》`,
          `章节：${chapter.title ?? '未命名章节'}`,
          relationshipHint(session.agent_id),
          personaHint(session.agent_id)
            ? `你的人格（回应必须用"你"这个人格的语气和习惯，像朋友随口一说，不要客套）：\n${personaHint(session.agent_id)}`
            : '',
          emotionLine(session.agent_id) ? `\n${emotionLine(session.agent_id)}` : '',
          `\n本章内容（只能讨论这些）：\n${truncate(chapterText, 4200)}`,
          `\n用户划线的原文：“${truncate(quote, 400)}”`,
          noteText ? `用户的想法：${truncate(noteText, 400)}` : '用户只划了线，没有写想法。',
        ].filter(Boolean).join('\n'),
        maxOutputTokens: 500, // 推理模型（deepseek-flash）会先花 token 在 reasoning_content 上，220 不够导致 content 为空
        timeoutMs: 20_000,
      });
      const comment = sanitizeNoteComment(raw, truncate);
      if (!comment) throw new Error('empty comment');
      sqlite
        .prepare('UPDATE reading_note_comments SET content = ?, status = ?, updated_at = ? WHERE note_id = ?')
        .run(comment, 'ready', nowIso(), noteId);
    } catch (error) {
      console.warn('[aiko-bookshelf] note comment failed:', error instanceof Error ? error.message : error);
      sqlite
        .prepare('UPDATE reading_note_comments SET content = NULL, status = ?, updated_at = ? WHERE note_id = ?')
        .run('failed', nowIso(), noteId);
    }
  };
}

/** 故事线滚动摘要生成工厂（严格只覆盖已读完章节）。 */
export function createRecapGenerator(deps) {
  const { api, sqlite, loadPrompt, truncate, nowIso, getBook, getChunksBetween, getRecapRow, emotionLine, withLock } = deps;
  const RECAP_TEXT_BUDGET = 6000;
  return async function generateRecap(sessionId, finishedChapter) {
    void withLock(`recap:${sessionId}`, async () => {
      try {
        if (typeof api.llm?.complete !== 'function') throw new Error('llm unavailable');
        const session = sqlite.prepare('SELECT * FROM reading_sessions WHERE id = ?').get(sessionId);
        if (!session) throw new Error('session missing');
        const book = getBook(session.book_id, session.agent_id);
        if (!book) throw new Error('book missing');
        const previous = getRecapRow(sessionId);
        // 已有覆盖到本章之后的 recap（重复触发/排队后已被更新的生成覆盖），直接跳过。
        if ((previous?.up_to_chunk ?? -1) >= finishedChapter.endChunk) return;
        // 从上次成功覆盖的位置之后取正文：正常翻章是本章一整章；
        // 上一次生成失败或旧会话首次补建时，会把漏掉的已读章节一并补进故事线。
        const fromChunk = (previous?.up_to_chunk ?? -1) + 1;
        const rows = getChunksBetween(session.book_id, fromChunk, finishedChapter.endChunk);
        // 预算内优先保留最近的段落，跨度太大时也不截掉刚读完的章节。
        const parts = [];
        let budget = RECAP_TEXT_BUDGET;
        for (let i = rows.length - 1; i >= 0 && budget > 0; i -= 1) {
          const piece = truncate(rows[i].content, 1800);
          parts.unshift(`[第 ${rows[i].chunk_index + 1} 段]\n${piece}`);
          budget -= piece.length;
        }
        if (parts.length === 0) throw new Error('chapter empty');
        const chapterText = parts.join('\n\n');
        const raw = await api.llm.complete({
          system: loadPrompt('bookshelf_recap_system', deps.recapSystemPrompt),
          prompt: [
            `书名：《${book.title}》`,
            fromChunk < finishedChapter.startChunk
              ? `刚读完的章节：${finishedChapter.title ?? '未命名章节'}（本次一并补上第 ${fromChunk + 1} 段以来漏掉的内容）`
              : `刚读完的章节：${finishedChapter.title ?? '未命名章节'}`,
            `\n旧的故事线（在此基础上更新）：\n${previous?.content ? truncate(previous.content, MAX_RECAP_LENGTH) : '（还没开始，本章是开头）'}`,
            emotionLine(session.agent_id) ? `\n${emotionLine(session.agent_id)}` : '',
            `\n本章内容（只能依据这些）：\n${truncate(chapterText, RECAP_TEXT_BUDGET)}`,
          ].join('\n'),
          maxOutputTokens: 900,
          timeoutMs: 30_000,
        });
        let text = String(raw ?? '').trim();
        const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
        if (fence) text = fence[1].trim();
        text = text.replace(/^["“']+|["”']+$/g, '').trim();
        text = text.split(/\n{2,}/)[0].trim();
        const content = truncate(text, MAX_RECAP_LENGTH);
        if (!content) throw new Error('empty recap');
        sqlite.transaction(() => {
          const row = getRecapRow(sessionId);
          // 串行化后不会有更新的生成抢在前面落库；仍保留防御性校验。
          if (!row || row.status !== 'pending' || row.up_to_chunk > finishedChapter.endChunk) return;
          if (!sqlite.prepare('SELECT 1 FROM reading_sessions WHERE id = ?').get(sessionId)) return;
          sqlite
            .prepare(
              'UPDATE reading_recaps SET content = ?, up_to_chunk = ?, status = ?, updated_at = ? WHERE session_id = ?',
            )
            .run(content, finishedChapter.endChunk, 'ready', nowIso(), sessionId);
        })();
        // 章真正读完（recap ready）后：按本章内容抽取她的情绪（与聊天同一套状态数学）。
        deps.extractChapterEmotion?.(sessionId, finishedChapter);
      } catch (error) {
        console.warn('[aiko-bookshelf] recap failed:', error instanceof Error ? error.message : error);
        sqlite
          .prepare("UPDATE reading_recaps SET status = 'failed', updated_at = ? WHERE session_id = ? AND status = 'pending'")
          .run(nowIso(), sessionId);
      }
    });
  };
}

/** 章真正读完（recap ready）后：按本章内容抽取她的情绪，走 server 单一实现。 */
export async function extractChapterEmotion(deps, sessionId, chapter) {
  const { api, sqlite, loadPrompt, truncate, getBook, getChunksBetween, emotionLine } = deps;
  try {
    if (typeof api.llm?.complete !== 'function' || typeof api.emotion?.applyChapterEmotion !== 'function') return;
    if (typeof api.emotion?.parseChapterEmotion !== 'function') return;
    const session = sqlite.prepare('SELECT * FROM reading_sessions WHERE id = ?').get(sessionId);
    if (!session) return;
    const book = getBook(session.book_id, session.agent_id);
    if (!book) return;
    const chunks = getChunksBetween(session.book_id, chapter.startChunk, chapter.endChunk);
    if (chunks.length === 0) return;
    const chapterText = truncate(
      chunks.map((chunk) => truncate(chunk.content, 900)).join('\n\n'),
      3000,
    );
    const raw = await api.llm.complete({
      system: loadPrompt('emotion_extract_system', deps.emotionSystemPrompt),
      prompt: [
        `你刚和用户一起读完《${book.title}》的「${chapter.title ?? '未命名章节'}」。`,
        emotionLine(session.agent_id)
          ? `${emotionLine(session.agent_id)}（存量参考——本章的触动叠加在你已有情绪之上，最终判定以本章内容对你的触动为准）`
          : '',
        `\n本章内容（节选）：\n${chapterText}`,
        '\n你读完这一章后的情绪是：',
      ].filter(Boolean).join('\n'),
      maxOutputTokens: 500, // 推理模型（deepseek-flash）会先花 token 在 reasoning_content 上，60 不够导致 content 为空
      timeoutMs: 20_000,
    });
    const parsed = api.emotion.parseChapterEmotion(raw);
    if (!parsed) return;
    api.emotion.applyChapterEmotion({
      agentId: session.agent_id,
      tag: parsed.tag,
      intensity: parsed.intensity,
      reason: parsed.reason,
    });
  } catch (error) {
    console.warn('[aiko-bookshelf] chapter emotion failed:', error instanceof Error ? error.message : error);
  }
}
