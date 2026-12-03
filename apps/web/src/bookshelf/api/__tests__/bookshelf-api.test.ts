import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BookListResponseSchema,
  ReadingStartResponseSchema,
  ReadingViewResponseSchema,
} from '@aiko/shared';
import {
  fetchBooks,
  nextReading,
  startReading,
  uploadBook,
} from '../bookshelf-api';

const book = {
  id: 'book_1',
  agentId: 'agent-default',
  title: '测试书',
  author: null,
  format: 'txt',
  status: 'ready',
  totalChunks: 3,
  activeSessionId: null,
  createdAt: '2026-11-20T00:00:00.000Z',
  updatedAt: '2026-11-20T00:00:00.000Z',
};

const view = {
  session: {
    id: 'rsess_1',
    agentId: 'agent-default',
    bookId: 'book_1',
    status: 'active',
    chunkCursor: 0,
    autoAnnotations: true,
    startedAt: '2026-11-20T00:00:00.000Z',
    updatedAt: '2026-11-20T00:00:00.000Z',
  },
  book,
  chapter: {
    key: 'chapter:第一章',
    title: '第一章',
    startChunk: 0,
    endChunk: 0,
    chunks: [{ index: 0, chapter: '第一章', content: '已读内容' }],
  },
  annotations: [],
  annotationsStatus: 'ready',
  notes: [],
  storySoFar: '',
  storySoFarStatus: 'ready',
  progress: { current: 1, total: 3, percent: 33, chapterCurrent: 1, chapterTotal: 1 },
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('bookshelf-api', () => {
  it('fetches books for the current agent', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(BookListResponseSchema.parse({ books: [book] })));
    vi.stubGlobal('fetch', fetchMock);
    const response = await fetchBooks('agent-default');
    expect(response.books).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/books?agentId=agent-default',
      expect.objectContaining({ method: 'GET' }),
    );
  });

  it('starts and advances a reading session through dedicated routes', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(ReadingStartResponseSchema.parse({ created: true, view })))
      .mockResolvedValueOnce(jsonResponse(ReadingViewResponseSchema.parse({ view })));
    vi.stubGlobal('fetch', fetchMock);

    await startReading('agent-default', 'book_1');
    await nextReading('rsess_1', 'agent-default', { timeoutMs: 20_000 });

    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/reading/sessions');
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/reading/sessions/rsess_1/next?agentId=agent-default');
  });

  it('uploads multipart files without forcing a JSON content type', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true, book }, 201));
    vi.stubGlobal('fetch', fetchMock);
    const file = new File(['正文'], '测试书.txt', { type: 'text/plain' });

    await uploadBook('agent-default', file);

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(init.method).toBe('POST');
    expect(init.body).toBeInstanceOf(FormData);
    expect(new Headers(init.headers).has('Content-Type')).toBe(false);
  });
});
