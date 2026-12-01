import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_AGENT_ID } from '@aiko/shared';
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
      complete: async (input: { system: string; prompt: string }) => {
        llmPrompts.push(input);
        return JSON.stringify({ shouldReact: true, reaction: '这一刻很安静，我也有点舍不得翻页。' });
      },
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

async function startReading(bookId: string) {
  const response = await app.request('/api/reading/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ agentId: DEFAULT_AGENT_ID, bookId }),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as {
    created: boolean;
    view: {
      session: { id: string; chunkCursor: number };
      chunk: { index: number; content: string } | null;
      progress: { current: number; total: number; percent: number };
    };
  };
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
  it('创建会话、恢复进度，并且未读片段不会进入聊天上下文', async () => {
    const markers = ['已读开头标记', '当前片段标记', '未来剧透标记'];
    const bookId = await uploadBook(markers);
    const started = await startReading(bookId);
    expect(started.view.session.chunkCursor).toBe(0);
    expect(started.view.progress).toEqual({ current: 1, total: 3, percent: 33 });

    const resumed = await app.request(`/api/reading/sessions/active?agentId=${DEFAULT_AGENT_ID}&bookId=${bookId}`);
    expect(resumed.status).toBe(200);
    const resumedBody = (await resumed.json()) as { view: { session: { id: string } } };
    expect(resumedBody.view.session.id).toBe(started.view.session.id);

    const prompt = readingPrompt();
    expect(prompt).toContain('已读开头标记');
    expect(prompt).toContain('严格剧透边界');
    expect(prompt).not.toContain('当前片段标记');
    expect(prompt).not.toContain('未来剧透标记');
  });

  it('翻页生成关键段反应，AI 输入不包含后续片段', async () => {
    const markers = ['第一段标记', '第二段关键标记', '第三段未来标记'];
    const bookId = await uploadBook(markers);
    const started = await startReading(bookId);
    const before = llmPrompts.length;
    const response = await app.request(`/api/reading/sessions/${started.view.session.id}/next?agentId=${DEFAULT_AGENT_ID}`, {
      method: 'POST',
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      view: {
        session: { chunkCursor: number };
        chunk: { index: number; content: string };
        reaction: { content: string; chunkIndex: number } | null;
        progress: { current: number; total: number; percent: number };
      };
    };
    expect(body.view.session.chunkCursor).toBe(1);
    expect(body.view.chunk.content).toContain('第二段关键标记');
    expect(body.view.reaction?.chunkIndex).toBe(1);
    expect(body.view.reaction?.content).toContain('舍不得翻页');
    expect(body.view.progress.percent).toBe(67);
    expect(llmPrompts.length).toBe(before + 1);
    expect(llmPrompts.at(-1)?.prompt).toContain('第二段关键标记');
    expect(llmPrompts.at(-1)?.prompt).not.toContain('第三段未来标记');

    const prompt = readingPrompt();
    expect(prompt).toContain('第二段关键标记');
    expect(prompt).toContain('舍不得翻页');
    expect(prompt).not.toContain('第三段未来标记');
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

  it('保存划线、回到上一段，并在删除书籍时清理 FTS', async () => {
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
    const notes = (await (await app.request(`/api/reading/sessions/${sessionId}/notes?agentId=${DEFAULT_AGENT_ID}`)).json()) as {
      notes: Array<{ quote: string; note: string }>;
    };
    expect(notes.notes[0]).toMatchObject({ quote: '可划线片段', note: '这里让我想到上次聊天。' });

    await app.request(`/api/reading/sessions/${sessionId}/next?agentId=${DEFAULT_AGENT_ID}`, { method: 'POST' });
    const previous = await app.request(`/api/reading/sessions/${sessionId}/previous?agentId=${DEFAULT_AGENT_ID}`, { method: 'POST' });
    const previousBody = (await previous.json()) as { view: { session: { chunkCursor: number } } };
    expect(previousBody.view.session.chunkCursor).toBe(0);

    const ftsBefore = handle.sqlite.prepare('SELECT COUNT(*) AS n FROM book_chunks_fts WHERE book_id = ?').get(bookId) as { n: number };
    expect(ftsBefore.n).toBe(2);
    const deleted = await app.request(`/api/books/${bookId}?agentId=${DEFAULT_AGENT_ID}`, { method: 'DELETE' });
    expect(deleted.status).toBe(200);
    const ftsAfter = handle.sqlite.prepare('SELECT COUNT(*) AS n FROM book_chunks_fts WHERE book_id = ?').get(bookId) as { n: number };
    expect(ftsAfter.n).toBe(0);
  });
});
