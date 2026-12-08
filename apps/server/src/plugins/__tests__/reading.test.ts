import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_AGENT_ID, LOCAL_USER_ID } from '@aiko/shared';
import { composePersonaSystem } from '../../persona/compose';
import { composeRelationshipStageLine } from '../../plugins/context-contributors';
import { applyChapterEmotion, getEmotionDisplayLine, parseChapterEmotion, type ApplyChapterEmotionInput } from '../../emotion/apply';
import { eq } from 'drizzle-orm';
import { conversations, stateEvents } from '../../db/schema';
import { createDb, type DbHandle } from '../../db/client';
import { runMigrations } from '../../db/migrate';
import { seedDefaultData } from '../../db/seed';

const migrationsFolder = path.resolve(import.meta.dirname, '../../../drizzle');
const pluginUrl = new URL('../../../../../plugins/aiko-bookshelf/index.mjs', import.meta.url);

let handle: DbHandle;
let app: Hono;
let dataDir: string;
let readingContributor: {
  contribute(facts: {
    handle: DbHandle;
    agentId: string;
    conversationId: string;
    userText: string;
    now: string;
    emotion: null;
    memoryHits: never[];
    semanticHits: never[];
  }): string | null;
};
const llmPrompts: Array<{ system: string; prompt: string }> = [];
const removedCollections: string[] = [];
const NOTE_COMMENT = '这条划线让我也停了一下。';
const RECAP_TEXT = '故事线：石猴从石头里蹦了出来。';
let annotationLlmAvailable = true;
let annotationLlmEmpty = false;
let recapFailures = 0;
let vectorIndexGate: Promise<void> | null = null;
let onVectorIndexStarted: (() => void) | null = null;

function createRegistry() {
  const items = new Map<string, unknown>();
  return {
    register(item: { id: string }) {
      items.set(item.id, item);
    },
    get(id: string) {
      return items.get(id);
    },
  };
}

function fakeComplete(input: { system: string; prompt: string }): string {
  llmPrompts.push(input);
  if (input.system.includes('划线批注')) {
    if (!annotationLlmAvailable) throw new Error('annotation llm down');
    if (annotationLlmEmpty) return '';
    const match = input.prompt.match(/\[第 (\d+) 段\]\n([^\n]+)/);
    if (!match) return JSON.stringify({ annotations: [] });
    const chunk = Number(match[1]);
    const line = match[2]?.trim() ?? '';
    if (line.length < 4) return JSON.stringify({ annotations: [] });
    return JSON.stringify({
      annotations: [{ chunk, quote: line.slice(0, Math.min(8, line.length)), reaction: '这一处让我停了一下。' }],
    });
  }
  if (input.system.includes('到目前为止的故事线')) {
    if (recapFailures > 0) {
      recapFailures -= 1;
      throw new Error('recap llm down');
    }
    return RECAP_TEXT;
  }
  if (input.system.includes('情感分析模块')) return 'calm|3|读完一章很平静';
  return NOTE_COMMENT;
}

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(tmpdir(), 'aiko-reading-'));
  handle = createDb(path.join(dataDir, 'agent.sqlite'));
  runMigrations(handle, migrationsFolder);
  seedDefaultData(handle, '2026-11-20T00:00:00.000Z');
  app = new Hono();
  const contributors = createRegistry();
  const { install } = (await import(pluginUrl.href)) as { install: (api: unknown) => void };
  install({
    db: handle,
    dataDir,
    contextContributorRegistry: contributors,
    proactiveStrategyRegistry: createRegistry(),
    emotionExtractorRegistry: createRegistry(),
    memoryRetrieverRegistry: createRegistry(),
    persistence: { getDisabledPluginIds: () => [], setPluginEnabled: () => {} },
    memory: {
      getSharedMemoryClient: () => ({
        indexItems: async () => {
          onVectorIndexStarted?.();
          if (vectorIndexGate) await vectorIndexGate;
        },
        search: async () => [],
        searchIn: async () => [],
        removeCollection: async (collection: string) => {
          removedCollections.push(collection);
        },
        clearVectors: async () => {},
        indexDialogue: async () => {},
      }),
    },
    llm: {
      complete: async (input: { system: string; prompt: string }) => fakeComplete(input),
    },
    persona: { composeSystem: (agentId: string) => composePersonaSystem(handle, agentId) },
    relationship: {
      relationshipLine: (agentId: string) =>
        composeRelationshipStageLine(handle, agentId, '2026-11-20T00:00:00.000Z'),
    },
    emotion: {
      applyChapterEmotion: (input: ApplyChapterEmotionInput) => applyChapterEmotion(handle, input),
      emotionLine: (agentId: string) => getEmotionDisplayLine(handle, agentId),
      parseChapterEmotion: (raw: string) => parseChapterEmotion(raw),
    },
    createRouter: () => new Hono(),
    mount: (prefix: string, sub: Hono) => app.route(prefix, sub),
  });
  readingContributor = contributors.get('aiko-bookshelf.reading') as typeof readingContributor;
});

async function uploadText(text: string, name: string): Promise<string> {
  const form = new FormData();
  form.append('agentId', DEFAULT_AGENT_ID);
  form.append('file', new Blob([text], { type: 'text/plain' }), name);
  const response = await app.request('/api/books/upload', { method: 'POST', body: form });
  expect(response.status).toBe(201);
  const body = (await response.json()) as { book: { id: string } };
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const list = (await (await app.request(`/api/books?agentId=${DEFAULT_AGENT_ID}`)).json()) as {
      books: Array<{ id: string; status: string; totalChunks: number }>;
    };
    const book = list.books.find((item) => item.id === body.book.id);
    if (book?.status === 'ready') return book.id;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('book did not become ready');
}

async function uploadBook(markers: string[]): Promise<string> {
  const text = markers
    .map((marker, index) => `第${['一', '二', '三'][index] ?? index + 1}章\n${marker}${'文'.repeat(1200)}`)
    .join('\n');
  const bookId = await uploadText(text, `共读测试${markers.length}.txt`);
  const list = (await (await app.request(`/api/books?agentId=${DEFAULT_AGENT_ID}`)).json()) as {
    books: Array<{ id: string; totalChunks: number }>;
  };
  expect(list.books.find((book) => book.id === bookId)?.totalChunks).toBe(markers.length);
  return bookId;
}

type ReadingView = {
  session: { id: string; chunkCursor: number; autoAnnotations: boolean };
  chapter: { key: string; title: string | null; chunks: Array<{ index: number; content: string }> };
  annotations: Array<{ id: string; quote: string; content: string; chunkIndex: number }>;
  annotationsStatus: 'pending' | 'ready' | 'failed';
  notes: Array<{ id: string; quote: string; note: string | null; comment: string | null; commentStatus: string | null }>;
  storySoFar: string;
  storySoFarStatus: 'pending' | 'ready' | 'failed';
  progress: {
    current: number;
    total: number;
    percent: number;
    chapterCurrent: number;
    chapterTotal: number;
  };
};

async function startReading(bookId: string) {
  const response = await app.request('/api/reading/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ agentId: DEFAULT_AGENT_ID, bookId }),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as { created: boolean; view: ReadingView };
}

async function fetchView(sessionId: string): Promise<ReadingView> {
  const response = await app.request(`/api/reading/sessions/${sessionId}?agentId=${DEFAULT_AGENT_ID}`);
  expect(response.status).toBe(200);
  return ((await response.json()) as { view: ReadingView }).view;
}

async function waitForAnnotations(sessionId: string): Promise<ReadingView> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const view = await fetchView(sessionId);
    if (view.annotationsStatus === 'ready') return view;
    if (view.annotationsStatus === 'failed') throw new Error('annotations failed');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('annotations did not become ready');
}

async function waitForNoteComment(sessionId: string, noteId: string): Promise<ReadingView['notes'][number] | null> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const response = await app.request(`/api/reading/sessions/${sessionId}/notes?agentId=${DEFAULT_AGENT_ID}`);
    const notes = ((await response.json()) as { notes: ReadingView['notes'] }).notes;
    const note = notes.find((item) => item.id === noteId);
    if (note?.commentStatus === 'ready') return note;
    if (note?.commentStatus === 'failed') return note;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return null;
}

function readingPrompt() {
  return readingContributor.contribute({
    handle,
    agentId: DEFAULT_AGENT_ID,
    conversationId: 'conv_reading_test',
    userText: '这里发生了什么',
    now: '2026-11-20T00:00:00.000Z',
    emotion: null,
    memoryHits: [],
    semanticHits: [],
  });
}

describe('aiko-bookshelf 共读', () => {
  it('按章返回正文，进入章节后生成划线批注，未读章节不会进入聊天上下文', async () => {
    const markers = ['已读开头标记', '当前片段标记', '未来剧透标记'];
    const bookId = await uploadBook(markers);
    const started = await startReading(bookId);
    expect(started.view.session.chunkCursor).toBe(0);
    expect(started.view.progress).toMatchObject({ current: 1, total: 3, percent: 33, chapterCurrent: 1, chapterTotal: 3 });
    expect(started.view.chapter.title).toBe('第一章');
    expect(started.view.chapter.chunks).toHaveLength(1);

    const resumed = await app.request(`/api/reading/sessions/active?agentId=${DEFAULT_AGENT_ID}&bookId=${bookId}`);
    expect(resumed.status).toBe(200);
    const resumedBody = (await resumed.json()) as { view: { session: { id: string } } };
    expect(resumedBody.view.session.id).toBe(started.view.session.id);

    const ready = await waitForAnnotations(started.view.session.id);
    expect(ready.annotations).toHaveLength(1);
    expect(ready.annotations[0]?.chunkIndex).toBe(0);
    expect(ready.annotations[0]?.quote).toContain('已读开头标记');
    expect(ready.annotations[0]?.content).toBe('这一处让我停了一下。');

    const prompt = readingPrompt();
    expect(prompt).toContain('已读开头标记');
    expect(prompt).toContain('严格剧透边界');
    expect(prompt).toContain('这一处让我停了一下');
    expect(prompt).not.toContain('当前片段标记');
    expect(prompt).not.toContain('未来剧透标记');
  });

  it('翻到下一章后生成该章批注，AI 输入不包含后续章节', async () => {
    const markers = ['第一段标记', '第二段关键标记', '第三段未来标记'];
    const bookId = await uploadBook(markers);
    const started = await startReading(bookId);
    const response = await app.request(`/api/reading/sessions/${started.view.session.id}/next?agentId=${DEFAULT_AGENT_ID}`, {
      method: 'POST',
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { view: ReadingView };
    expect(body.view.session.chunkCursor).toBe(1);
    expect(body.view.chapter.title).toBe('第二章');
    expect(body.view.chapter.chunks[0]?.content).toContain('第二段关键标记');
    expect(body.view.progress).toMatchObject({ current: 2, total: 3, percent: 67, chapterCurrent: 2, chapterTotal: 3 });

    const ready = await waitForAnnotations(started.view.session.id);
    expect(ready.annotations[0]?.quote).toContain('第二段关键标记');
    const annotationPrompt = llmPrompts.find(
      (item) => item.system.includes('划线批注') && item.prompt.includes('第二段关键标记'),
    );
    expect(annotationPrompt).toBeDefined();
    expect(annotationPrompt!.prompt).not.toContain('第三段未来标记');

    const prompt = readingPrompt();
    expect(prompt).toContain('第二段关键标记');
    expect(prompt).toContain('这一处让我停了一下');
    expect(prompt).not.toContain('第三段未来标记');
  });

  it('翻章后滚动更新故事线，并注入下一章批注重试与聊天上下文', async () => {
    const markers = ['第一段标记', '第二段关键标记', '第三段未来标记'];
    const bookId = await uploadBook(markers);
    const started = await startReading(bookId);
    expect(started.view.storySoFar).toBe('');

    const next = await app.request(`/api/reading/sessions/${started.view.session.id}/next?agentId=${DEFAULT_AGENT_ID}`, {
      method: 'POST',
    });
    expect(next.status).toBe(200);
    const nextBody = (await next.json()) as { view: ReadingView };
    expect(nextBody.view.storySoFarStatus).toBe('pending');

    let view = nextBody.view;
    for (let attempt = 0; attempt < 100 && view.storySoFarStatus !== 'ready'; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      view = await fetchView(started.view.session.id);
    }
    expect(view.storySoFarStatus).toBe('ready');
    expect(view.storySoFar).toBe(RECAP_TEXT);

    // 故事线就绪后再重试本章批注，批注 prompt 应包含故事线
    const retry = await app.request(
      `/api/reading/sessions/${started.view.session.id}/annotations/retry?agentId=${DEFAULT_AGENT_ID}`,
      { method: 'POST' },
    );
    expect(retry.status).toBe(200);
    await waitForAnnotations(started.view.session.id);
    const annotationPrompts = llmPrompts.filter(
      (item) => item.system.includes('划线批注') && item.prompt.includes('第二段关键标记'),
    );
    expect(annotationPrompts.at(-1)?.prompt).toContain(RECAP_TEXT);

    // 聊天上下文注入故事线，且仍不越过后续章节
    const prompt = readingPrompt();
    expect(prompt).toContain(RECAP_TEXT);
    expect(prompt).not.toContain('第三段未来标记');
  });

  it('故事线生成失败后，下一次翻章会把漏掉的章节一并补进故事线', async () => {
    const markers = ['第一段标记', '第二段关键标记', '第三段未来标记'];
    const bookId = await uploadBook(markers);
    const started = await startReading(bookId);
    const sessionId = started.view.session.id;

    recapFailures = 1;
    try {
      await app.request(`/api/reading/sessions/${sessionId}/next?agentId=${DEFAULT_AGENT_ID}`, { method: 'POST' });
      let view = await fetchView(sessionId);
      for (let attempt = 0; attempt < 100 && view.storySoFarStatus === 'pending'; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        view = await fetchView(sessionId);
      }
      expect(view.storySoFarStatus).toBe('failed');

      // 第二次翻章：生成范围从上次成功覆盖的位置之后开始，失败的第一章一并补上
      recapFailures = 0;
      await app.request(`/api/reading/sessions/${sessionId}/next?agentId=${DEFAULT_AGENT_ID}`, { method: 'POST' });
      let repaired = await fetchView(sessionId);
      for (let attempt = 0; attempt < 100 && repaired.storySoFarStatus !== 'ready'; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        repaired = await fetchView(sessionId);
      }
      expect(repaired.storySoFarStatus).toBe('ready');
      expect(repaired.storySoFar).toBe(RECAP_TEXT);
      const recapPrompt = llmPrompts.filter((item) => item.system.includes('到目前为止的故事线')).at(-1);
      expect(recapPrompt?.prompt).toContain('第一段标记');
      expect(recapPrompt?.prompt).toContain('第二段关键标记');
      expect(recapPrompt?.prompt).not.toContain('第三段未来标记');
    } finally {
      recapFailures = 0;
    }
  });

  it('短末块只在同一章节内合并，避免章节标题与正文错位', async () => {
    const bookId = await uploadText(
      `第一章\n${'甲'.repeat(1200)}\n第二章\n这是很短的第二章。\n第三章\n${'丙'.repeat(1200)}`,
      '章节边界.txt',
    );
    const chunks = (await (await app.request(`/api/books/${bookId}/chunks?agentId=${DEFAULT_AGENT_ID}`)).json()) as {
      chunks: Array<{ index: number; chapter: string; content: string }>;
    };
    expect(chunks.chunks).toHaveLength(3);
    expect(chunks.chunks[1]?.content).toBe('这是很短的第二章。');
    expect(chunks.chunks[2]?.content).not.toContain('这是很短的第二章。');
  });

  it('索引请求期间删除书籍，迟到的向量写入会被清理', async () => {
    let releaseIndex!: () => void;
    vectorIndexGate = new Promise<void>((resolve) => {
      releaseIndex = resolve;
    });
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    onVectorIndexStarted = markStarted;
    try {
      const bookId = await uploadText(`删除竞态正文${'文'.repeat(1200)}`, '删除竞态.txt');
      await started;

      const deleted = await app.request(`/api/books/${bookId}?agentId=${DEFAULT_AGENT_ID}`, {
        method: 'DELETE',
      });
      expect(deleted.status).toBe(200);

      removedCollections.length = 0;
      releaseIndex();
      for (let attempt = 0; attempt < 50; attempt += 1) {
        if (removedCollections.includes(`book:${bookId}`)) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(removedCollections).toContain(`book:${bookId}`);
    } finally {
      releaseIndex();
      vectorIndexGate = null;
      onVectorIndexStarted = null;
    }
  });

  it('保存划线后 Aiko 自动评论，跨章前进/后退，并在删除书籍时清理 FTS', async () => {
    const bookId = await uploadBook(['可划线片段', '后一段内容']);
    const started = await startReading(bookId);
    const sessionId = started.view.session.id;
    const noteResponse = await app.request(`/api/reading/sessions/${sessionId}/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentId: DEFAULT_AGENT_ID,
        chunkIndex: 0,
        quote: '可划线片段',
        note: '这里让我想到上次聊天。',
      }),
    });
    expect(noteResponse.status).toBe(201);
    const created = (await noteResponse.json()) as { note: ReadingView['notes'][number] };
    expect(created.note).toMatchObject({
      quote: '可划线片段',
      note: '这里让我想到上次聊天。',
      comment: null,
      commentStatus: 'pending',
    });
    const commented = await waitForNoteComment(sessionId, created.note.id);
    expect(commented).toMatchObject({ commentStatus: 'ready', comment: NOTE_COMMENT });

    const next = await app.request(`/api/reading/sessions/${sessionId}/next?agentId=${DEFAULT_AGENT_ID}`, { method: 'POST' });
    const nextBody = (await next.json()) as { view: ReadingView };
    expect(nextBody.view.chapter.title).toBe('第二章');
    const previous = await app.request(`/api/reading/sessions/${sessionId}/previous?agentId=${DEFAULT_AGENT_ID}`, { method: 'POST' });
    const previousBody = (await previous.json()) as { view: ReadingView };
    expect(previousBody.view.session.chunkCursor).toBe(0);
    expect(previousBody.view.chapter.title).toBe('第一章');

    const ftsBefore = handle.sqlite.prepare('SELECT COUNT(*) AS n FROM book_chunks_fts WHERE book_id = ?').get(bookId) as { n: number };
    expect(ftsBefore.n).toBe(2);
    const deleted = await app.request(`/api/books/${bookId}?agentId=${DEFAULT_AGENT_ID}`, { method: 'DELETE' });
    expect(deleted.status).toBe(200);
    const ftsAfter = handle.sqlite.prepare('SELECT COUNT(*) AS n FROM book_chunks_fts WHERE book_id = ?').get(bookId) as { n: number };
    expect(ftsAfter.n).toBe(0);
  });

  it('批注生成失败时保持 failed，可手动重试', async () => {
    const bookId = await uploadBook(['失败标记']);
    const started = await startReading(bookId);
    annotationLlmAvailable = false;
    try {
      let view = await fetchView(started.view.session.id);
      for (let attempt = 0; attempt < 100 && view.annotationsStatus === 'pending'; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        view = await fetchView(started.view.session.id);
      }
      expect(view.annotationsStatus).toBe('failed');

      // 重新开始生成（重试接口把 failed 重置为 pending 后再生成）
      annotationLlmAvailable = true;
      const retry = await app.request(
        `/api/reading/sessions/${started.view.session.id}/annotations/retry?agentId=${DEFAULT_AGENT_ID}`,
        { method: 'POST' },
      );
      expect(retry.status).toBe(200);
      const ready = await waitForAnnotations(started.view.session.id);
      expect(ready.annotations.length).toBeGreaterThan(0);
    } finally {
      annotationLlmAvailable = true;
    }
  });

  it('批注 LLM 返回空响应（如推理模型截断）时标记 failed，可重试', async () => {
    const bookId = await uploadBook(['空响应标记']);
    const started = await startReading(bookId);
    annotationLlmEmpty = true;
    try {
      let view = await fetchView(started.view.session.id);
      for (let attempt = 0; attempt < 100 && view.annotationsStatus === 'pending'; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        view = await fetchView(started.view.session.id);
      }
      expect(view.annotationsStatus).toBe('failed');

      annotationLlmEmpty = false;
      const retry = await app.request(
        `/api/reading/sessions/${started.view.session.id}/annotations/retry?agentId=${DEFAULT_AGENT_ID}`,
        { method: 'POST' },
      );
      expect(retry.status).toBe(200);
      const ready = await waitForAnnotations(started.view.session.id);
      expect(ready.annotations.length).toBeGreaterThan(0);
    } finally {
      annotationLlmEmpty = false;
    }
  });

  it('目录与封面不生成批注，正文章节正常生成', async () => {
    // TXT 解析下：正文前的无标题块（前言/目录/卷首语）合并为 front matter，第一章起才是正文。
    const bookId = await uploadText(
      `前言${'文'.repeat(1200)}\n卷首语一二三四五\n第一章\n${'甲'.repeat(1200)}\n第二章\n${'乙'.repeat(1200)}`,
      '目录边界.txt',
    );
    const started = await startReading(bookId);
    // 起点是 front matter（无标题前言）：不排程批注
    expect(started.view.annotationsStatus).toBe('ready');
    expect(started.view.annotations).toHaveLength(0);

    // 翻到第一章：开始批注
    const first = await app.request(
      `/api/reading/sessions/${started.view.session.id}/next?agentId=${DEFAULT_AGENT_ID}`,
      { method: 'POST' },
    );
    expect(((await first.json()) as { view: ReadingView }).view.chapter.title).toBe('第一章');
    const ready = await waitForAnnotations(started.view.session.id);
    expect(ready.annotations.length).toBeGreaterThan(0);
    // 批注 prompt 必须携带与聊天同源的完整人格（内核全文 + 风格段，不截断）
    const annotationPrompt = llmPrompts.filter((item) => item.system.includes('划线批注')).at(-1);
    expect(annotationPrompt?.prompt).toContain('十六岁的少女气质');
    expect(annotationPrompt?.prompt).toContain('关系与安全边界');
    expect(annotationPrompt?.prompt).toContain('表达风格配置');
  });

  it('自动批注开关：关闭后新章节不排程，手动重新生成仍可用', async () => {
    const bookId = await uploadBook(['可批注片段', '第二段内容']);
    const started = await startReading(bookId);
    const sessionId = started.view.session.id;

    const off = await app.request(`/api/reading/sessions/${sessionId}/auto-annotations?agentId=${DEFAULT_AGENT_ID}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: DEFAULT_AGENT_ID, enabled: false }),
    });
    expect(off.status).toBe(200);
    expect(((await off.json()) as { view: ReadingView }).view.session.autoAnnotations).toBe(false);

    // 翻到第二章：自动批注关闭 → 不排程（状态 ready、批注为空）
    await app.request(`/api/reading/sessions/${sessionId}/next?agentId=${DEFAULT_AGENT_ID}`, { method: 'POST' });
    const offView = await fetchView(sessionId);
    expect(offView.chapter.title).toBe('第二章');
    expect(offView.annotationsStatus).toBe('ready');
    expect(offView.annotations).toHaveLength(0);

    // 手动重新生成不受开关影响
    const retry = await app.request(`/api/reading/sessions/${sessionId}/annotations/retry?agentId=${DEFAULT_AGENT_ID}`, {
      method: 'POST',
    });
    expect(retry.status).toBe(200);
    const ready = await waitForAnnotations(sessionId);
    expect(ready.annotations.length).toBeGreaterThan(0);
  });

  it('从中间章节开始：cursor 落点正确，故事线预填覆盖跳过章节', async () => {
    const markers = ['第一段标记', '第二段关键标记', '第三段未来标记'];
    const bookId = await uploadBook(markers);
    const chunks = (await (await app.request(`/api/books/${bookId}/chunks?agentId=${DEFAULT_AGENT_ID}`)).json()) as {
      chunks: Array<{ index: number; chapter: string | null }>;
    };
    const secondStart = chunks.chunks.find((c) => c.chapter === '第二章')!.index;

    const started = await app.request('/api/reading/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: DEFAULT_AGENT_ID, bookId, startChunk: secondStart }),
    });
    expect(started.status).toBe(201);
    const view = ((await started.json()) as { view: ReadingView }).view;
    expect(view.session.chunkCursor).toBe(secondStart);
    expect(view.chapter.title).toBe('第二章');

    // 故事线异步预填：覆盖第一章，且不越过未读的第三章
    let recapView = view;
    for (let attempt = 0; attempt < 100 && recapView.storySoFarStatus !== 'ready'; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      recapView = await fetchView(view.session.id);
    }
    expect(recapView.storySoFarStatus).toBe('ready');
    expect(recapView.storySoFar).toBe(RECAP_TEXT);
    const recapPrompt = llmPrompts.filter((item) => item.system.includes('到目前为止的故事线')).at(-1);
    expect(recapPrompt?.prompt).toContain('第一段标记');
    expect(recapPrompt?.prompt).not.toContain('第三段未来标记');
  });

  it('读完一章后情绪闭环：章节情绪落库 state_events，批注 prompt 注入当前情绪行', async () => {
    handle.db
      .insert(conversations)
      .values({
        id: 'conv_reading_emotion',
        userId: LOCAL_USER_ID,
        agentId: DEFAULT_AGENT_ID,
        createdAt: '2026-11-20T00:00:00.000Z',
        updatedAt: '2026-11-20T00:00:00.000Z',
      })
      .run();

    const markers = ['第一段标记', '第二段关键标记'];
    const bookId = await uploadBook(markers);
    const started = await startReading(bookId);
    const sessionId = started.view.session.id;

    // 翻到第二章 → recap ready → 章节情绪抽取（与聊天同一套状态数学）
    await app.request(`/api/reading/sessions/${sessionId}/next?agentId=${DEFAULT_AGENT_ID}`, { method: 'POST' });
    let view = started.view;
    for (let attempt = 0; attempt < 100 && view.storySoFarStatus !== 'ready'; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      view = await fetchView(sessionId);
    }
    expect(view.storySoFarStatus).toBe('ready');

    for (let attempt = 0; attempt < 100; attempt += 1) {
      const events = handle.db.select().from(stateEvents).where(eq(stateEvents.source, 'chapter_finished')).all();
      if (events.length > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const emotionEvents = handle.db
      .select()
      .from(stateEvents)
      .where(eq(stateEvents.source, 'chapter_finished'))
      .all();
    expect(emotionEvents.length).toBe(1);
    expect(emotionEvents[0]!.reason).toBe('读完一章很平静');
    expect(emotionEvents[0]!.deltaValence).not.toBe(0);

    // 批注 prompt 注入当前情绪行（与聊天逐字相同格式）
    const annotationPrompt = llmPrompts.filter((item) => item.system.includes('划线批注')).at(-1);
    expect(annotationPrompt?.prompt).toContain('【当前情绪状态】');
  });

  it('章节列表返回每章真实起始块，与块边界一致（选择器依赖此契约）', async () => {
    const markers = ['第一段标记', '第二段关键标记', '第三段未来标记'];
    const bookId = await uploadBook(markers);
    const chunkRows = await (await app.request(`/api/books/${bookId}/chunks?agentId=${DEFAULT_AGENT_ID}`)).json();
    const chunks = chunkRows as { chunks: Array<{ index: number; chapter: string | null }> };
    const expected = new Map<number, string>();
    for (const chunk of chunks.chunks) {
      if (chunk.chapter && !expected.has(chunk.index)) expected.set(chunk.index, chunk.chapter);
    }
    const detailRows = await (await app.request(`/api/books/${bookId}?agentId=${DEFAULT_AGENT_ID}`)).json();
    const detail = detailRows as { book: { chapters: Array<{ title: string; startChunk: number }> } };
    expect(detail.book.chapters).toEqual(
      [...expected.entries()].map(([startChunk, title]) => ({ title, startChunk })),
    );
  });

  it('阅读中跳章：向后跳保留故事线，向前跳补齐跳过章节', async () => {
    const markers = ['第一段标记', '第二段关键标记', '第三段未来标记'];
    const bookId = await uploadBook(markers);
    const chunks = (await (await app.request(`/api/books/${bookId}/chunks?agentId=${DEFAULT_AGENT_ID}`)).json()) as {
      chunks: Array<{ index: number; chapter: string | null }>;
    };
    const secondStart = chunks.chunks.find((c) => c.chapter === '第二章')!.index;
    const thirdStart = chunks.chunks.find((c) => c.chapter === '第三章')!.index;

    const started = await app.request('/api/reading/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: DEFAULT_AGENT_ID, bookId, startChunk: secondStart }),
    });
    let view = ((await started.json()) as { view: ReadingView }).view;
    for (let attempt = 0; attempt < 100 && view.storySoFarStatus !== 'ready'; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      view = await fetchView(view.session.id);
    }
    expect(view.storySoFarStatus).toBe('ready');

    // 向后跳回第一章：cursor 回退，故事线保留不变
    const back = await app.request(`/api/reading/sessions/${view.session.id}/jump?agentId=${DEFAULT_AGENT_ID}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: DEFAULT_AGENT_ID, startChunk: 0 }),
    });
    expect(back.status).toBe(200);
    const backView = ((await back.json()) as { view: ReadingView }).view;
    expect(backView.session.chunkCursor).toBe(0);
    expect(backView.chapter.title).toBe('第一章');
    expect(backView.storySoFarStatus).toBe('ready');

    // 向前跳到第三章：故事线补齐第二章，不越过第三章
    const forward = await app.request(`/api/reading/sessions/${view.session.id}/jump?agentId=${DEFAULT_AGENT_ID}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: DEFAULT_AGENT_ID, startChunk: thirdStart }),
    });
    expect(forward.status).toBe(200);
    let forwardView = ((await forward.json()) as { view: ReadingView }).view;
    expect(forwardView.session.chunkCursor).toBe(thirdStart);
    expect(forwardView.chapter.title).toBe('第三章');
    for (let attempt = 0; attempt < 100 && forwardView.storySoFarStatus !== 'ready'; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      forwardView = await fetchView(forwardView.session.id);
    }
    expect(forwardView.storySoFarStatus).toBe('ready');
    const recapPrompt = llmPrompts.filter((item) => item.system.includes('到目前为止的故事线')).at(-1);
    expect(recapPrompt?.prompt).toContain('第二段关键标记');
    expect(recapPrompt?.prompt).not.toContain('第三段未来标记');
  });

  it('跳章参数越界返回 400', async () => {
    const markers = ['第一段标记', '第二段关键标记'];
    const bookId = await uploadBook(markers);
    const started = await app.request('/api/reading/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: DEFAULT_AGENT_ID, bookId }),
    });
    const sessionId = ((await started.json()) as { view: ReadingView }).view.session.id;
    const jump = await app.request(`/api/reading/sessions/${sessionId}/jump?agentId=${DEFAULT_AGENT_ID}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: DEFAULT_AGENT_ID, startChunk: 999 }),
    });
    expect(jump.status).toBe(400);
  });
});

describe('bookshelf fallback 提示词与 prompts.json 同步', () => {
  it('四个 fallback 与 prompts.json 对应键一致（空白规范化比对；改 prompts.json 必须同步改 prompt-fallbacks.mjs）', async () => {
    const promptsFile = path.resolve(import.meta.dirname, '../../prompts/prompts.json');
    const prompts = JSON.parse(readFileSync(promptsFile, 'utf8')) as Record<string, { text?: string }>;
    const fallbacks = await import(
      new URL('../../../../../plugins/aiko-bookshelf/lib/prompt-fallbacks.mjs', import.meta.url).href
    );
    const pairs: Array<[string, string]> = [
      ['bookshelf_annotation_system', fallbacks.annotationSystemPrompt],
      ['bookshelf_recap_system', fallbacks.recapSystemPrompt],
      ['bookshelf_note_comment_system', fallbacks.noteCommentSystemPrompt],
      ['emotion_extract_system', fallbacks.emotionSystemPrompt],
    ];
    for (const [key, fallback] of pairs) {
      const expected = prompts[key]?.text?.trim() ?? '';
      expect(fallback.replace(/\s+/g, ' ').trim()).toBe(expected.replace(/\s+/g, ' ').trim());
    }
  });
});
