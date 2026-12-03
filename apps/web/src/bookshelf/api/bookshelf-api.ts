import {
  BookChunksResponseSchema,
  BookDeleteResponseSchema,
  BookListResponseSchema,
  BookResponseSchema,
  BookUploadResponseSchema,
  ReadingActiveResponseSchema,
  ReadingNoteCreateResponseSchema,
  ReadingNotesResponseSchema,
  ReadingStartResponseSchema,
  ReadingViewResponseSchema,
  type BookDTO,
  type BookChunkDTO,
  type ReadingNoteDTO,
  type ReadingNoteInput,
  type ReadingViewDTO,
} from '@aiko/shared';
import { requestJson, type RequestOptions } from '../../shared/api/client';

const agentQuery = (agentId: string) => `agentId=${encodeURIComponent(agentId)}`;
const sessionPath = (sessionId: string, agentId: string, action = '') =>
  `/reading/sessions/${encodeURIComponent(sessionId)}${action ? `/${action}` : ''}?${agentQuery(agentId)}`;

export function fetchBooks(agentId: string, options: RequestOptions = {}) {
  return requestJson(`/books?${agentQuery(agentId)}`, BookListResponseSchema, options);
}

export function uploadBook(agentId: string, file: File, options: RequestOptions = {}) {
  const body = new FormData();
  body.append('agentId', agentId);
  body.append('file', file);
  return requestJson('/books/upload', BookUploadResponseSchema, { ...options, method: 'POST', body });
}

export function fetchBook(bookId: string, agentId: string, options: RequestOptions = {}) {
  return requestJson(
    `/books/${encodeURIComponent(bookId)}?${agentQuery(agentId)}`,
    BookResponseSchema,
    options,
  );
}

export function fetchBookChunks(
  bookId: string,
  agentId: string,
  query: { limit?: number; offset?: number } = {},
  options: RequestOptions = {},
) {
  const params = new URLSearchParams({ agentId });
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.offset !== undefined) params.set('offset', String(query.offset));
  return requestJson(
    `/books/${encodeURIComponent(bookId)}/chunks?${params}`,
    BookChunksResponseSchema,
    options,
  );
}

export function deleteBook(bookId: string, agentId: string, options: RequestOptions = {}) {
  return requestJson(
    `/books/${encodeURIComponent(bookId)}?${agentQuery(agentId)}`,
    BookDeleteResponseSchema,
    { ...options, method: 'DELETE' },
  );
}

export function fetchActiveReading(agentId: string, options: RequestOptions = {}): Promise<ReadingViewDTO | null> {
  return requestJson(`/reading/sessions/active?${agentQuery(agentId)}`, ReadingActiveResponseSchema, options)
    .then((response) => response.view);
}

export function startReading(
  agentId: string,
  bookId: string,
  options: { startChunk?: number } = {},
  requestOptions: RequestOptions = {},
): Promise<{ created: boolean; view: ReadingViewDTO }> {
  return requestJson('/reading/sessions', ReadingStartResponseSchema, {
    ...requestOptions,
    method: 'POST',
    body: { agentId, bookId, ...(options.startChunk !== undefined ? { startChunk: options.startChunk } : {}) },
  });
}

export function fetchReadingSession(
  sessionId: string,
  agentId: string,
  options: RequestOptions = {},
): Promise<ReadingViewDTO> {
  return requestJson(sessionPath(sessionId, agentId), ReadingViewResponseSchema, options)
    .then((response) => response.view);
}

export function nextReading(
  sessionId: string,
  agentId: string,
  options: RequestOptions = {},
): Promise<ReadingViewDTO> {
  return requestJson(sessionPath(sessionId, agentId, 'next'), ReadingViewResponseSchema, {
    ...options,
    method: 'POST',
  }).then((response) => response.view);
}

export function previousReading(
  sessionId: string,
  agentId: string,
  options: RequestOptions = {},
): Promise<ReadingViewDTO> {
  return requestJson(sessionPath(sessionId, agentId, 'previous'), ReadingViewResponseSchema, {
    ...options,
    method: 'POST',
  }).then((response) => response.view);
}

export function jumpReading(
  sessionId: string,
  agentId: string,
  options: { startChunk?: number } = {},
  requestOptions: RequestOptions = {},
): Promise<ReadingViewDTO> {
  return requestJson(sessionPath(sessionId, agentId, 'jump'), ReadingViewResponseSchema, {
    ...requestOptions,
    method: 'POST',
    body: { agentId, ...(options.startChunk !== undefined ? { startChunk: options.startChunk } : {}) },
  }).then((response) => response.view);
}

export function retryReadingAnnotations(
  sessionId: string,
  agentId: string,
  options: RequestOptions = {},
): Promise<ReadingViewDTO> {
  return requestJson(sessionPath(sessionId, agentId, 'annotations/retry'), ReadingViewResponseSchema, {
    ...options,
    method: 'POST',
  }).then((response) => response.view);
}

export function finishReading(
  sessionId: string,
  agentId: string,
  options: RequestOptions = {},
): Promise<ReadingViewDTO> {
  return requestJson(sessionPath(sessionId, agentId, 'finish'), ReadingViewResponseSchema, {
    ...options,
    method: 'POST',
  }).then((response) => response.view);
}

export function resetReading(
  sessionId: string,
  agentId: string,
  options: { startChunk?: number } = {},
  requestOptions: RequestOptions = {},
): Promise<{ created: boolean; view: ReadingViewDTO }> {
  return requestJson(sessionPath(sessionId, agentId, 'reset'), ReadingStartResponseSchema, {
    ...requestOptions,
    method: 'POST',
    body: { agentId, ...(options.startChunk !== undefined ? { startChunk: options.startChunk } : {}) },
  });
}

export function setAutoAnnotations(
  sessionId: string,
  agentId: string,
  enabled: boolean,
  options: RequestOptions = {},
): Promise<ReadingViewDTO> {
  return requestJson(sessionPath(sessionId, agentId, 'auto-annotations'), ReadingViewResponseSchema, {
    ...options,
    method: 'POST',
    body: { agentId, enabled },
  }).then((response) => response.view);
}

export function addReadingNote(
  sessionId: string,
  agentId: string,
  input: ReadingNoteInput,
  options: RequestOptions = {},
): Promise<ReadingNoteDTO> {
  return requestJson(sessionPath(sessionId, agentId, 'notes'), ReadingNoteCreateResponseSchema, {
    ...options,
    method: 'POST',
    body: { ...input, agentId },
  }).then((response) => response.note);
}

export function fetchReadingNotes(
  sessionId: string,
  agentId: string,
  options: RequestOptions = {},
): Promise<ReadingNoteDTO[]> {
  return requestJson(sessionPath(sessionId, agentId, 'notes'), ReadingNotesResponseSchema, options)
    .then((response) => response.notes);
}

export type { BookDTO, BookChunkDTO, ReadingNoteDTO, ReadingViewDTO };
