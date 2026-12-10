import { useCallback, useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import type { BookDTO, BootstrapResponse, EmotionTag, ReadingNoteDTO, ReadingViewDTO } from '@aiko/shared';
import { CharacterPortrait } from '../../app/CharacterPortrait';
import { fetchBootstrap } from '../../shared/api/chat-recovery';
import {
  addReadingNote,
  deleteBook,
  fetchActiveReading,
  fetchBook,
  fetchBooks,
  fetchReadingSession,
  finishReading,
  jumpReading,
  nextReading,
  previousReading,
  resetReading,
  retryReadingAnnotations,
  setAutoAnnotations,
  startReading,
  uploadBook,
} from '../api/bookshelf-api';

const STATUS_LABELS: Record<BookDTO['status'], string> = {
  processing: '正在解析',
  ready: '可以共读',
  failed: '解析失败',
};

/** 情绪标签 → 中文短标签（侧栏立绘卡片状态行用）。 */
const TAG_LABELS: Record<EmotionTag, string> = {
  calm: '放松',
  curious: '好奇',
  happy: '开心',
  low: '低落',
  tense: '紧张',
  neutral: '平静',
};

const POPOVER_WIDTH = 320;

type Props = {
  open: boolean;
  agentId: string;
  onClose: () => void;
};

type NoteDraft = { quote: string; note: string; chunkIndex: number };
type MarkTarget = { kind: 'annotation' | 'note'; id: string };
type ActivePopover = MarkTarget & { top: number; left: number };

type MarkRange = { start: number; end: number; target: MarkTarget };

export function BookshelfPanel({ open, agentId, onClose }: Props) {
  const [books, setBooks] = useState<BookDTO[]>([]);
  const [view, setView] = useState<ReadingViewDTO | null>(null);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [turning, setTurning] = useState(false);
  const [savingNote, setSavingNote] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [deleteArmedId, setDeleteArmedId] = useState<string | null>(null);
  const [resetArmed, setResetArmed] = useState(false);
  const [noteDraft, setNoteDraft] = useState<NoteDraft | null>(null);
  const [activePopover, setActivePopover] = useState<ActivePopover | null>(null);
  /** 立绘情绪（bootstrap agent 快照的 currentTag）。 */
  const [mood, setMood] = useState('neutral');
  /** 状态行：最新状态事件的标签 + 一句话原因。 */
  const [portraitStatus, setPortraitStatus] = useState<{ tag: EmotionTag; reason: string } | null>(null);
  const [picker, setPicker] = useState<{
    bookId: string;
    chapters: Array<{ title: string; startChunk: number }>;
    currentStart: number;
    mode: 'start' | 'reset' | 'jump';
    start: number;
  } | null>(null);
  const articleRef = useRef<HTMLElement>(null);
  const markRefs = useRef(new Map<string, HTMLElement>());
  const requestIdRef = useRef(0);

  const refreshBooks = useCallback(async () => {
    const response = await fetchBooks(agentId);
    setBooks(response.books);
  }, [agentId]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const requestId = ++requestIdRef.current;
    setLoading(true);
    setError(null);
    void Promise.all([fetchBooks(agentId, { signal: controller.signal }), fetchActiveReading(agentId, { signal: controller.signal })])
      .then(([bookResponse, activeView]) => {
        if (controller.signal.aborted || requestId !== requestIdRef.current) return;
        setBooks(bookResponse.books);
        setView(activeView);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted || requestId !== requestIdRef.current) return;
        setError(reason instanceof Error ? reason.message : '书架加载失败');
      })
      .finally(() => {
        if (!controller.signal.aborted && requestId === requestIdRef.current) setLoading(false);
      });
    return () => controller.abort();
  }, [open, agentId]);

  useEffect(() => {
    setNoteDraft(null);
    setActivePopover(null);
    articleRef.current?.scrollTo({ top: 0 });
  }, [view?.chapter.key, view?.session.id]);

  const pendingAnnotations = view?.annotationsStatus === 'pending';
  const pendingComments = view?.notes.some((note) => note.commentStatus === 'pending') ?? false;
  const pendingRecap = view?.storySoFarStatus === 'pending';
  const pollingSessionId = view?.session.id;
  const pollingChapterKey = view?.chapter.key;

  useEffect(() => {
    if (!pollingSessionId || (!pendingAnnotations && !pendingComments && !pendingRecap)) return;
    let stopped = false;
    const timer = setInterval(() => {
      void fetchReadingSession(pollingSessionId, agentId)
        .then((next) => {
          if (stopped) return;
          setView((current) =>
            current && current.session.id === next.session.id && current.chapter.key === next.chapter.key
              ? next
              : current,
          );
        })
        .catch(() => {
          // 轮询失败静默，等待下一轮
        });
    }, 1500);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [pollingSessionId, pollingChapterKey, pendingAnnotations, pendingComments, pendingRecap, agentId]);

  const chapterKey = view?.chapter.key;
  const annotationsStatus = view?.annotationsStatus;
  const sessionStatus = view?.session.status;

  // 立绘情绪：打开共读 / 翻章 / 批注完成时刷新 bootstrap（currentTag + 最新状态事件）
  useEffect(() => {
    if (!open || !chapterKey) return;
    let stopped = false;
    void fetchBootstrap(agentId)
      .then((response: BootstrapResponse) => {
        if (stopped) return;
        setMood(response.agent.currentTag);
        const event = response.latestStateEvent;
        setPortraitStatus(event ? { tag: event.discreteTag, reason: event.reason } : null);
      })
      .catch(() => {
        // 立绘情绪刷新失败不影响阅读
      });
    return () => {
      stopped = true;
    };
  }, [open, agentId, chapterKey, annotationsStatus, sessionStatus]);

  const runViewAction = useCallback(async (action: () => Promise<ReadingViewDTO>) => {
    setTurning(true);
    setError(null);
    try {
      setView(await action());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '操作失败');
    } finally {
      setTurning(false);
    }
  }, []);

  const handleUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setUploading(true);
    setError(null);
    setNotice(null);
    try {
      await uploadBook(agentId, file, { timeoutMs: 30_000 });
      await refreshBooks();
      setNotice('上传成功，正在解析。解析完成后就可以开始共读。');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '上传失败');
    } finally {
      setUploading(false);
    }
  };

  const beginReading = async (bookId: string, startChunk: number) => {
    setTurning(true);
    setError(null);
    setNotice(null);
    try {
      const response = await startReading(agentId, bookId, { startChunk });
      setView(response.view);
      await refreshBooks();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '无法开始共读');
    } finally {
      setTurning(false);
    }
  };

  const openPicker = async (bookId: string, mode: 'start' | 'reset' | 'jump') => {
    try {
      const detail = await fetchBook(bookId, agentId);
      const chapters = detail.book.chapters ?? [];
      const current = mode === 'jump' && view ? chapters.find((c) => c.title === view.chapter.title) : undefined;
      const start = current?.startChunk ?? chapters[0]?.startChunk ?? 0;
      setPicker({ bookId, chapters, currentStart: start, mode, start });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '无法获取章节列表');
    }
  };

  const confirmPicker = (startChunk: number) => {
    if (!picker) return;
    const { bookId, mode } = picker;
    setPicker(null);
    if (mode === 'start') {
      void beginReading(bookId, startChunk);
    } else if (mode === 'jump' && view) {
      void runViewAction(() => jumpReading(view.session.id, agentId, { startChunk }));
    } else if (view) {
      void resetReading(view.session.id, agentId, { startChunk }).then((response) => setView(response.view));
    }
  };

  const handleStart = async (bookId: string) => {
    const book = books.find((item) => item.id === bookId);
    if (book?.activeSessionId) {
      await beginReading(bookId, 0); // 继续共读：服务端返回现有会话
      return;
    }
    await openPicker(bookId, 'start');
  };

  const handleDeleteBook = async (book: BookDTO) => {
    if (deleteArmedId !== book.id) {
      setDeleteArmedId(book.id);
      return;
    }
    setDeleteArmedId(null);
    setError(null);
    try {
      await deleteBook(book.id, agentId);
      if (view?.book.id === book.id) setView(null);
      await refreshBooks();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '删除失败');
    }
  };

  const captureSelection = () => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) return;
    const anchor = selection.anchorNode;
    const focus = selection.focusNode;
    if (!anchor || !focus || !articleRef.current?.contains(anchor) || !articleRef.current.contains(focus)) return;
    const quote = selection.toString().trim();
    if (!quote) return;
    const anchorElement = anchor instanceof Element ? anchor : anchor.parentElement;
    const paragraph = anchorElement?.closest<HTMLElement>('[data-chunk-index]');
    const focusElement = focus instanceof Element ? focus : focus.parentElement;
    const focusParagraph = focusElement?.closest<HTMLElement>('[data-chunk-index]');
    const chunkIndex = Number((paragraph ?? focusParagraph)?.dataset.chunkIndex ?? Number.NaN);
    if (!Number.isInteger(chunkIndex)) return;
    setNoteDraft({ quote: quote.slice(0, 500), note: '', chunkIndex });
    setActivePopover(null);
  };

  const saveNote = async () => {
    if (!view || !noteDraft?.quote.trim()) return;
    setSavingNote(true);
    setError(null);
    try {
      const note = await addReadingNote(view.session.id, agentId, {
        chunkIndex: noteDraft.chunkIndex,
        quote: noteDraft.quote,
        note: noteDraft.note,
      });
      setView({ ...view, notes: [note, ...view.notes] });
      setNoteDraft(null);
      window.getSelection()?.removeAllRanges();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '划线保存失败');
    } finally {
      setSavingNote(false);
    }
  };

  const handleReset = async () => {
    if (!view) return;
    if (!resetArmed) {
      setResetArmed(true);
      return;
    }
    setResetArmed(false);
    setTurning(true);
    try {
      const response = await resetReading(view.session.id, agentId);
      setView(response.view);
      await refreshBooks();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '重读失败');
    } finally {
      setTurning(false);
    }
  };

  const openPopover = (target: MarkTarget, element?: HTMLElement | null) => {
    if (!element) {
      setActivePopover({
        ...target,
        top: Math.max(24, window.innerHeight / 2 - 120),
        left: Math.max(8, window.innerWidth / 2 - POPOVER_WIDTH / 2),
      });
      return;
    }
    const rect = element.getBoundingClientRect();
    const top = rect.bottom + 8 + 200 < window.innerHeight ? rect.bottom + 8 : Math.max(8, rect.top - 220);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - POPOVER_WIDTH - 8));
    setActivePopover({ ...target, top, left });
  };

  const focusMark = (target: MarkTarget) => {
    const element = markRefs.current.get(`${target.kind}:${target.id}`);
    element?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    openPopover(target, element);
  };

  if (!open) return null;

  const atEnd = !!view && view.progress.chapterTotal > 0 && view.progress.chapterCurrent >= view.progress.chapterTotal;
  // 立绘事件态：批注/评论/故事线生成中 → thinking；读完 → celebrate；深夜 → drowsy；其余交给情绪标签
  const hour = new Date().getHours();
  const portraitState =
    pendingAnnotations || pendingComments || pendingRecap
      ? 'thinking'
      : sessionStatus === 'finished'
        ? 'celebrate'
        : hour >= 22 || hour < 8
          ? 'drowsy'
          : null;
  const activeAnnotation =
    activePopover?.kind === 'annotation'
      ? view?.annotations.find((annotation) => annotation.id === activePopover.id)
      : undefined;
  const activeNote =
    activePopover?.kind === 'note' ? view?.notes.find((note) => note.id === activePopover.id) : undefined;

  const renderChunk = (chunk: ReadingViewDTO['chapter']['chunks'][number]): ReactNode => {
    if (!view) return null;
    const { content } = chunk;
    const marks: MarkRange[] = [];
    for (const annotation of view.annotations) {
      if (annotation.chunkIndex !== chunk.index) continue;
      if (annotation.startOffset < 0 || annotation.endOffset > content.length) continue;
      marks.push({
        start: annotation.startOffset,
        end: annotation.endOffset,
        target: { kind: 'annotation', id: annotation.id },
      });
    }
    for (const note of view.notes) {
      if (note.chunkIndex !== chunk.index) continue;
      const start = content.indexOf(note.quote);
      if (start < 0) continue;
      marks.push({ start, end: start + note.quote.length, target: { kind: 'note', id: note.id } });
    }
    marks.sort((a, b) => a.start - b.start || b.end - a.end);
    const segments: ReactNode[] = [];
    let position = 0;
    for (const mark of marks) {
      if (mark.start < position) continue;
      if (mark.start > position) segments.push(content.slice(position, mark.start));
      const key = `${mark.target.kind}:${mark.target.id}`;
      segments.push(
        <mark
          key={key}
          ref={(element) => {
            if (element) markRefs.current.set(key, element);
          }}
          role="button"
          tabIndex={0}
          onClick={(event) => openPopover(mark.target, event.currentTarget)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') openPopover(mark.target, event.currentTarget);
          }}
          className={`cursor-pointer rounded-sm px-0.5 text-inherit ${
            mark.target.kind === 'annotation'
              ? 'bg-amber-400/10 underline decoration-amber-400/70 decoration-2 underline-offset-4 hover:bg-amber-400/20'
              : 'bg-sky-400/10 underline decoration-sky-400/70 decoration-2 underline-offset-4 hover:bg-sky-400/20'
          }`}
        >
          {content.slice(mark.start, mark.end)}
        </mark>,
      );
      position = mark.end;
    }
    if (position < content.length) segments.push(content.slice(position));
    return (
      <p
        key={chunk.index}
        data-chunk-index={chunk.index}
        className="mb-4 whitespace-pre-wrap font-serif tracking-wide"
      >
        {segments.length > 0 ? segments : content}
      </p>
    );
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="一起阅读"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className="flex h-[96dvh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-neutral-700 bg-neutral-900 shadow-2xl">
        <header className="flex items-center gap-3 border-b border-neutral-800 px-4 py-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-semibold text-neutral-100">一起阅读</h2>
            <p className="mt-0.5 truncate text-xs text-neutral-500">
              她在书页上留下划线批注，点开才看她的反应；你划的线，她也会回应。
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-2 py-1 text-sm text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100"
          >
            关闭
          </button>
        </header>

        {error && (
          <p role="alert" className="border-b border-red-900 bg-red-950/60 px-4 py-2 text-xs text-red-300">
            {error}
          </p>
        )}
        {notice && (
          <p className="border-b border-emerald-900 bg-emerald-950/40 px-4 py-2 text-xs text-emerald-300">
            {notice}
          </p>
        )}

        {loading && books.length === 0 && !view ? (
          <div className="flex flex-1 items-center justify-center text-sm text-neutral-500">正在打开书架…</div>
        ) : view ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex items-center gap-3 border-b border-neutral-800 px-4 py-2">
              <button
                type="button"
                onClick={() => setView(null)}
                className="shrink-0 rounded border border-neutral-700 px-2 py-1 text-xs text-neutral-300 hover:bg-neutral-800"
              >
                返回书架
              </button>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-neutral-200">{view.book.title}</p>
                <p className="text-[11px] text-neutral-500">
                  {view.chapter.title ?? '未命名章节'} · 第 {view.progress.chapterCurrent} / {view.progress.chapterTotal} 章
                </p>
              </div>
              <span className="text-xs tabular-nums text-neutral-400">{view.progress.percent}%</span>
            </div>
            <div className="h-1 bg-neutral-800">
              <div className="h-full bg-sky-500 transition-all" style={{ width: `${view.progress.percent}%` }} />
            </div>

            <div className="grid min-h-0 flex-1 overflow-y-auto lg:grid-cols-[minmax(0,1fr)_20rem] lg:overflow-hidden">
              <div className="flex min-h-0 flex-col border-neutral-800 lg:border-r">
                <article
                  ref={articleRef}
                  onMouseUp={captureSelection}
                  onKeyUp={captureSelection}
                  className="min-h-0 flex-1 overflow-y-auto px-5 py-6 text-[15px] leading-8 text-neutral-200 sm:px-8"
                >
                  {view.chapter.chunks.length > 0 ? (
                    <>
                      {view.chapter.title && (
                        <h3 className="mb-5 text-lg font-semibold text-neutral-100">{view.chapter.title}</h3>
                      )}
                      {view.chapter.chunks.map((chunk) => renderChunk(chunk))}
                    </>
                  ) : (
                    <p className="text-sm text-neutral-500">这本书还没有可读片段。</p>
                  )}
                </article>

                {noteDraft && (
                  <div className="border-t border-neutral-800 bg-neutral-950/80 px-4 py-3">
                    <div className="space-y-2">
                      <p className="line-clamp-2 border-l-2 border-sky-500 pl-2 text-xs text-neutral-400">{noteDraft.quote}</p>
                      <textarea
                        value={noteDraft.note}
                        onChange={(event) => setNoteDraft({ ...noteDraft, note: event.target.value })}
                        placeholder="写下你的想法（可选），Aiko 会回应这条划线"
                        maxLength={1000}
                        rows={2}
                        className="w-full resize-none rounded border border-neutral-700 bg-neutral-900 px-2 py-1.5 text-sm text-neutral-200 outline-none focus:border-sky-500"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setNoteDraft(null);
                            window.getSelection()?.removeAllRanges();
                          }}
                          className="rounded px-2 py-1 text-xs text-neutral-400 hover:bg-neutral-800"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          onClick={() => void saveNote()}
                          disabled={savingNote}
                          className="rounded bg-sky-600 px-3 py-1 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                        >
                          {savingNote ? '保存中…' : '保存划线'}
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                <footer className="flex items-center gap-2 border-t border-neutral-800 px-4 py-3">
                  <button
                    type="button"
                    onClick={() => view && void runViewAction(() => previousReading(view.session.id, agentId))}
                    disabled={turning || view.progress.chapterCurrent <= 1}
                    className="rounded border border-neutral-700 px-3 py-1.5 text-xs text-neutral-300 hover:bg-neutral-800 disabled:opacity-40"
                  >
                    上一章
                  </button>
                  <button
                    type="button"
                    onClick={() => view && void openPicker(view.book.id, 'jump')}
                    disabled={turning || view.session.status !== 'active'}
                    className="rounded border border-neutral-700 px-3 py-1.5 text-xs text-neutral-300 hover:bg-neutral-800 disabled:opacity-40"
                  >
                    目录
                  </button>
                  <button
                    type="button"
                    onClick={() => onClose()}
                    className="rounded px-3 py-1.5 text-xs text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200"
                  >
                    去聊天讨论
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      view &&
                      void runViewAction(() =>
                        atEnd ? finishReading(view.session.id, agentId) : nextReading(view.session.id, agentId),
                      )
                    }
                    disabled={turning || view.chapter.chunks.length === 0}
                    className="ml-auto rounded bg-sky-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                  >
                    {turning ? '翻页中…' : atEnd ? '标记读完' : '下一章'}
                  </button>
                </footer>
              </div>

              <aside className="space-y-4 overflow-y-auto bg-neutral-950/40 p-4">
                <div className="rounded-lg border border-neutral-800 bg-neutral-900 p-3">
                  <div className="flex flex-col items-center">
                    <CharacterPortrait mood={mood} state={portraitState} />
                    {portraitStatus && (
                      <div className="mt-2 flex flex-col items-center gap-1 text-center">
                        <span className="rounded-full bg-neutral-800 px-2.5 py-0.5 text-[11px] text-neutral-200">
                          {TAG_LABELS[portraitStatus.tag]}
                        </span>
                        <p className="max-w-[15rem] text-xs leading-5 text-neutral-400">{portraitStatus.reason}</p>
                      </div>
                    )}
                  </div>
                </div>

                {view.session.status === 'finished' && (
                  <div className="rounded-lg border border-emerald-800 bg-emerald-950/40 p-3 text-xs text-emerald-300">
                    <p className="font-medium">你们读完了这一段旅程。</p>
                    <button
                      type="button"
                      onClick={() => void openPicker(view.book.id, 'reset')}
                      disabled={turning}
                      className="mt-2 rounded border border-emerald-700 px-2 py-1 text-emerald-200 hover:bg-emerald-900 disabled:opacity-50"
                    >
                      重新读一遍
                    </button>
                  </div>
                )}

                <div className="rounded-lg border border-neutral-800 bg-neutral-900 p-3">
                  <div className="mb-2 flex items-center justify-between">
                    <h3 className="aiko-sticker">Aiko 的批注</h3>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          void setAutoAnnotations(view.session.id, agentId, !view.session.autoAnnotations).then(setView)
                        }
                        className={`text-[11px] disabled:opacity-40 ${
                          view.session.autoAnnotations ? 'text-amber-400' : 'text-neutral-500'
                        }`}
                      >
                        自动批注 {view.session.autoAnnotations ? '开' : '关'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void runViewAction(() => retryReadingAnnotations(view.session.id, agentId))}
                        disabled={view.annotationsStatus === 'pending'}
                        className="text-[11px] text-amber-400 hover:text-amber-300 disabled:opacity-40"
                      >
                        {view.annotationsStatus === 'pending' ? '生成中…' : '重新生成本章批注'}
                      </button>
                    </div>
                  </div>
                  {view.annotationsStatus === 'pending' ? (
                    <p className="text-xs leading-6 text-neutral-500">她正在这一章的书页边写下想法…</p>
                  ) : view.annotations.length === 0 ? (
                    <p className="text-xs leading-6 text-neutral-500">
                      {view.annotationsStatus === 'failed'
                        ? '这一章的批注没有生成出来，可以点右上角重试。'
                        : '这一章她没有特别想标出的地方。'}
                    </p>
                  ) : (
                    <ul className="space-y-2">
                      {view.annotations.map((annotation) => (
                        <li key={annotation.id}>
                          <button
                            type="button"
                            onClick={() => focusMark({ kind: 'annotation', id: annotation.id })}
                            className="w-full rounded border border-neutral-800 bg-neutral-950/60 p-2.5 text-left hover:border-amber-700/60"
                          >
                            <p className="border-l-2 border-amber-500 pl-2 text-xs leading-5 text-neutral-300">
                              {annotation.quote}
                            </p>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div>
                  <h3 className="mb-2 text-xs font-semibold text-neutral-400">我们的划线</h3>
                  {view.notes.length === 0 ? (
                    <p className="text-xs leading-6 text-neutral-600">选中正文里的句子，就能留下划线或自己的想法。</p>
                  ) : (
                    <ul className="space-y-2">
                      {view.notes.map((note: ReadingNoteDTO) => (
                        <li key={note.id}>
                          <button
                            type="button"
                            onClick={() => focusMark({ kind: 'note', id: note.id })}
                            className="w-full rounded border border-neutral-800 bg-neutral-900/70 p-2.5 text-left hover:border-sky-700/60"
                          >
                            <p className="border-l-2 border-sky-500 pl-2 text-xs leading-5 text-neutral-300">{note.quote}</p>
                            {note.note && <p className="mt-1.5 text-xs leading-5 text-neutral-500">{note.note}</p>}
                            {note.comment ? (
                              <p className="mt-2 rounded bg-neutral-950/70 px-2 py-1.5 text-xs leading-5 text-amber-200/90">
                                Aiko：{note.comment}
                              </p>
                            ) : note.commentStatus === 'pending' ? (
                              <p className="mt-2 text-[11px] text-neutral-500">Aiko 正在想怎么回应…</p>
                            ) : note.commentStatus === 'failed' ? (
                              <p className="mt-2 text-[11px] text-neutral-600">她没有想好怎么回应这条划线。</p>
                            ) : null}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {view.storySoFarStatus !== 'ready' || view.storySoFar ? (
                  <div className="rounded-lg border border-neutral-800 bg-neutral-900 p-3">
                    <h3 className="aiko-sticker mb-1.5">她记着的故事线</h3>
                    {view.storySoFarStatus === 'pending' ? (
                      <p className="text-xs leading-6 text-neutral-500">她正在整理前面读过的故事…</p>
                    ) : view.storySoFarStatus === 'failed' ? (
                      <>
                        {view.storySoFar ? (
                          <p className="text-xs leading-5 text-neutral-400">{view.storySoFar}</p>
                        ) : null}
                        <p className="text-[11px] leading-5 text-neutral-600">这次故事线没更新成功，下次翻章会自动再试。</p>
                      </>
                    ) : (
                      <p className="text-xs leading-5 text-neutral-400">{view.storySoFar}</p>
                    )}
                  </div>
                ) : null}

                <div className="rounded border border-neutral-800 p-3 text-[11px] leading-5 text-neutral-500">
                  共读中，她也能在聊天里接着聊这本书。她只知道读到的章节；没读到的地方，她会坦白说不知道。
                </div>

                <div className="flex items-center justify-between rounded border border-neutral-800 p-2.5">
                  <span className="text-[11px] text-neutral-500">进度：第 {view.progress.chapterCurrent} / {view.progress.chapterTotal} 章</span>
                  <button
                    type="button"
                    onClick={() => void handleReset()}
                    disabled={turning}
                    className="rounded border border-neutral-700 px-2 py-1 text-[11px] text-neutral-300 hover:bg-neutral-800 disabled:opacity-40"
                  >
                    {resetArmed ? '确认重置？划线会留在旧进度里' : '重置进度'}
                  </button>
                </div>
              </aside>
            </div>
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
            <div className="mb-5 flex flex-wrap items-center gap-3">
              <div>
                <h3 className="text-sm font-semibold text-neutral-200">书架</h3>
                <p className="mt-1 text-xs text-neutral-500">放入 TXT 或 EPUB，按章节和她一起读。</p>
              </div>
              <label className="ml-auto cursor-pointer rounded bg-sky-600 px-3 py-2 text-xs font-medium text-white hover:bg-sky-500">
                {uploading ? '上传中…' : '上传书籍'}
                <input type="file" accept=".txt,.epub" onChange={handleUpload} disabled={uploading} className="hidden" />
              </label>
              <button
                type="button"
                onClick={() => void refreshBooks().catch((reason) => setError(reason instanceof Error ? reason.message : '刷新失败'))}
                className="rounded border border-neutral-700 px-3 py-2 text-xs text-neutral-300 hover:bg-neutral-800"
              >
                刷新
              </button>
            </div>

            {books.length === 0 ? (
              <div className="flex min-h-64 flex-col items-center justify-center rounded-lg border border-dashed border-neutral-800 text-center">
                <p className="text-sm text-neutral-400">书架还是空的</p>
                <p className="mt-2 max-w-sm text-xs leading-6 text-neutral-600">
                  先上传一本书。解析完成后，她会一路陪你读，并在书页上留下不剧透的划线批注。
                </p>
              </div>
            ) : (
              <ul className="grid gap-3 sm:grid-cols-2">
                {books.map((book) => (
                  <li key={book.id} className="rounded-lg border border-neutral-800 bg-neutral-950/50 p-4">
                    <div className="flex items-start gap-3">
                      <div className="min-w-0 flex-1">
                        <h4 className="truncate text-sm font-medium text-neutral-200">{book.title}</h4>
                        <p className="mt-1 text-xs text-neutral-500">
                          {book.author ?? '未知作者'} · {book.format.toUpperCase()} · {book.totalChunks} 段
                        </p>
                      </div>
                      <span className="shrink-0 rounded bg-neutral-800 px-2 py-0.5 text-[10px] text-neutral-400">
                        {STATUS_LABELS[book.status]}
                      </span>
                    </div>
                    <div className="mt-4 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleStart(book.id)}
                        disabled={book.status !== 'ready' || turning}
                        className="rounded bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-40"
                      >
                        {book.activeSessionId ? '继续共读' : '开始共读'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteBook(book)}
                        className={`ml-auto rounded px-2 py-1 text-xs ${
                          deleteArmedId === book.id
                            ? 'bg-red-900 text-red-200'
                            : 'text-neutral-500 hover:bg-neutral-800 hover:text-red-300'
                        }`}
                      >
                        {deleteArmedId === book.id ? '确认删除？' : '删除'}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>

      {activePopover && (activeAnnotation || activeNote) && (
        <div className="fixed inset-0 z-[70]" onClick={() => setActivePopover(null)}>
          <div
            className="absolute w-80 space-y-2 rounded-lg border border-neutral-700 bg-neutral-900 p-3 shadow-xl"
            style={{ top: activePopover.top, left: activePopover.left }}
            onClick={(event) => event.stopPropagation()}
          >
            {activeAnnotation ? (
              <>
                <p className="border-l-2 border-amber-500 pl-2 text-xs leading-5 text-neutral-400">
                  {activeAnnotation.quote}
                </p>
                <p className="text-sm leading-6 text-neutral-200">{activeAnnotation.content}</p>
                <p className="text-right text-[11px] text-neutral-600">Aiko 的批注</p>
              </>
            ) : activeNote ? (
              <>
                <p className="border-l-2 border-sky-500 pl-2 text-xs leading-5 text-neutral-400">{activeNote.quote}</p>
                {activeNote.note && <p className="text-sm leading-6 text-neutral-200">{activeNote.note}</p>}
                {activeNote.comment ? (
                  <p className="rounded bg-neutral-950/80 px-2 py-1.5 text-xs leading-5 text-amber-200/90">
                    Aiko：{activeNote.comment}
                  </p>
                ) : activeNote.commentStatus === 'pending' ? (
                  <p className="text-[11px] text-neutral-500">Aiko 正在想怎么回应…</p>
                ) : activeNote.commentStatus === 'failed' ? (
                  <p className="text-[11px] text-neutral-600">她没有想好怎么回应这条划线。</p>
                ) : null}
                <p className="text-right text-[11px] text-neutral-600">你的划线</p>
              </>
            ) : null}
          </div>
        </div>
      )}
      {picker && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="选择章节"
          onClick={(event) => {
            if (event.target === event.currentTarget) setPicker(null);
          }}
        >
          <section className="w-full max-w-md rounded-xl border border-neutral-700 bg-neutral-900 p-4 shadow-2xl">
            <h2 className="text-base font-semibold text-neutral-100">选择章节</h2>
            <p className="mt-0.5 text-xs text-neutral-500">
              {picker.mode === 'start'
                ? '从哪一章开始读？'
                : picker.mode === 'jump'
                  ? '跳到哪一章？'
                  : '重新读一遍，从哪一章开始？'}
            </p>
            <select
              className="mt-3 w-full rounded-lg border border-neutral-700 bg-neutral-950 px-3 py-2 text-sm text-neutral-200 outline-none focus:border-sky-500"
              value={picker.start}
              onChange={(event) => setPicker({ ...picker, start: Number(event.target.value) })}
            >
              {picker.chapters.map((chapter) => (
                <option key={chapter.startChunk} value={chapter.startChunk}>
                  {picker.mode === 'jump' && chapter.startChunk === picker.currentStart
                    ? `${chapter.title}（当前）`
                    : chapter.title}
                </option>
              ))}
            </select>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPicker(null)}
                className="rounded border border-neutral-700 px-3 py-2 text-xs text-neutral-300 hover:bg-neutral-800"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => confirmPicker(picker.start)}
                className="rounded bg-sky-600 px-3 py-2 text-xs font-medium text-white hover:bg-sky-500"
              >
                {picker.mode === 'start' ? '开始共读' : picker.mode === 'jump' ? '跳转' : '重新读'}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
