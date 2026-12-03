import { z } from 'zod';

export const BookFormatSchema = z.enum(['txt', 'epub']);
export const BookStatusSchema = z.enum(['processing', 'ready', 'failed']);
export const ReadingSessionStatusSchema = z.enum(['active', 'finished', 'abandoned']);
export const ReadingNoteAuthorSchema = z.enum(['user', 'aiko']);

export const BookDTOSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  title: z.string(),
  author: z.string().nullable(),
  format: BookFormatSchema,
  status: BookStatusSchema,
  totalChunks: z.number().int().nonnegative(),
  activeSessionId: z.string().nullable().optional(),
  chapters: z.array(z.object({ title: z.string(), startChunk: z.number().int().min(0) })).optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const BookChunkDTOSchema = z.object({
  index: z.number().int().nonnegative(),
  chapter: z.string().nullable(),
  content: z.string(),
});

export const ReadingSessionDTOSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  bookId: z.string(),
  status: ReadingSessionStatusSchema,
  chunkCursor: z.number().int().nonnegative(),
  autoAnnotations: z.boolean(),
  startedAt: z.string(),
  updatedAt: z.string(),
});

export const ReadingCommentStatusSchema = z.enum(['pending', 'ready', 'failed']);
export const ReadingAnnotationStatusSchema = z.enum(['pending', 'ready', 'failed']);

export const ReadingNoteDTOSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  bookId: z.string(),
  sessionId: z.string(),
  chunkIndex: z.number().int().nonnegative(),
  quote: z.string(),
  note: z.string().nullable(),
  author: ReadingNoteAuthorSchema,
  comment: z.string().nullable(),
  commentStatus: ReadingCommentStatusSchema.nullable(),
  createdAt: z.string(),
});

export const ReadingAnnotationDTOSchema = z.object({
  id: z.string(),
  bookId: z.string(),
  sessionId: z.string(),
  chunkIndex: z.number().int().nonnegative(),
  startOffset: z.number().int().nonnegative(),
  endOffset: z.number().int().nonnegative(),
  quote: z.string(),
  content: z.string(),
  createdAt: z.string(),
});

export const ReadingChapterDTOSchema = z.object({
  key: z.string(),
  title: z.string().nullable(),
  startChunk: z.number().int().nonnegative(),
  endChunk: z.number().int().nonnegative(),
  chunks: z.array(BookChunkDTOSchema),
});

export const ReadingProgressSchema = z.object({
  current: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  percent: z.number().int().min(0).max(100),
  chapterCurrent: z.number().int().nonnegative(),
  chapterTotal: z.number().int().nonnegative(),
});

export const ReadingViewDTOSchema = z.object({
  session: ReadingSessionDTOSchema,
  book: BookDTOSchema,
  chapter: ReadingChapterDTOSchema,
  annotations: z.array(ReadingAnnotationDTOSchema),
  annotationsStatus: ReadingAnnotationStatusSchema,
  notes: z.array(ReadingNoteDTOSchema),
  storySoFar: z.string(),
  storySoFarStatus: z.enum(['pending', 'ready', 'failed']),
  progress: ReadingProgressSchema,
});

export const BookListResponseSchema = z.object({ books: z.array(BookDTOSchema) });
export const BookResponseSchema = z.object({ book: BookDTOSchema });
export const BookUploadResponseSchema = z.object({ ok: z.literal(true), book: BookDTOSchema });
export const BookChunksResponseSchema = z.object({ chunks: z.array(BookChunkDTOSchema) });
export const BookDeleteResponseSchema = z.object({ ok: z.literal(true), deletedAt: z.string() });

export const ReadingStartResponseSchema = z.object({
  created: z.boolean(),
  view: ReadingViewDTOSchema,
});
export const ReadingViewResponseSchema = z.object({ view: ReadingViewDTOSchema });
export const ReadingActiveResponseSchema = z.object({ view: ReadingViewDTOSchema.nullable() });
export const ReadingNotesResponseSchema = z.object({ notes: z.array(ReadingNoteDTOSchema) });
export const ReadingNoteCreateResponseSchema = z.object({
  ok: z.literal(true),
  note: ReadingNoteDTOSchema,
});

export const ReadingNoteInputSchema = z.object({
  chunkIndex: z.number().int().nonnegative(),
  quote: z.string().trim().min(1).max(2000),
  note: z.string().trim().max(1000).optional(),
});

export type BookDTO = z.infer<typeof BookDTOSchema>;
export type BookChunkDTO = z.infer<typeof BookChunkDTOSchema>;
export type ReadingSessionDTO = z.infer<typeof ReadingSessionDTOSchema>;
export type ReadingNoteDTO = z.infer<typeof ReadingNoteDTOSchema>;
export type ReadingAnnotationDTO = z.infer<typeof ReadingAnnotationDTOSchema>;
export type ReadingChapterDTO = z.infer<typeof ReadingChapterDTOSchema>;
export type ReadingCommentStatus = z.infer<typeof ReadingCommentStatusSchema>;
export type ReadingAnnotationStatus = z.infer<typeof ReadingAnnotationStatusSchema>;
export type ReadingViewDTO = z.infer<typeof ReadingViewDTOSchema>;
export type ReadingNoteInput = z.infer<typeof ReadingNoteInputSchema>;
