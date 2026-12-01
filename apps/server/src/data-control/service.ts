import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { eq, ne } from 'drizzle-orm';
import type { DbHandle } from '../db/client';
import {
  agents,
  appSettings,
  conversationSummaries,
  conversations,
  diaryEntries,
  memories,
  messages,
  personaProposals,
  personaVersions,
  proactiveMessages,
  promptSnapshots,
  relationshipDimensions,
  stateEvents,
} from '../db/schema';
import { getSharedMemoryClient } from '../chat/memory-client';
import { bumpDataGeneration } from './generation';

function tableExists(handle: DbHandle, table: string): boolean {
  return !!handle.sqlite
    .prepare("SELECT 1 FROM sqlite_master WHERE type IN ('table', 'view') AND name = ?")
    .get(table);
}

function selectOptionalTable(handle: DbHandle, table: string): unknown[] {
  return tableExists(handle, table) ? handle.sqlite.prepare(`SELECT * FROM ${table}`).all() : [];
}

function countTable(handle: DbHandle, table: string): number {
  if (!tableExists(handle, table)) return 0;
  return (handle.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

export function exportAllData(handle: DbHandle): Record<string, unknown> {
  const activeMemories = handle.db
    .select()
    .from(memories)
    .where(ne(memories.status, 'deleted'))
    .all();
  const deletedAudit = handle.db
    .select({ id: memories.id, status: memories.status, updatedAt: memories.updatedAt })
    .from(memories)
    .where(eq(memories.status, 'deleted'))
    .all();
  const safeSettings = handle.db
    .select()
    .from(appSettings)
    .all()
    .filter((row) => row.key !== 'llm_api_key')
    .map((row) => ({
      key: row.key,
      valueJson: row.valueJson,
      updatedAt: row.updatedAt,
    }));

  return {
    exportedAt: new Date().toISOString(),
    format: 'aiko-export-v1',
    agents: handle.db.select().from(agents).all(),
    personaVersions: handle.db.select().from(personaVersions).all(),
    appSettings: safeSettings,
    conversations: handle.db.select().from(conversations).all(),
    messages: handle.db.select().from(messages).all(),
    stateEvents: handle.db.select().from(stateEvents).all(),
    conversationSummaries: handle.db.select().from(conversationSummaries).all(),
    promptSnapshots: handle.db.select().from(promptSnapshots).all(),
    memories: activeMemories,
    deletedMemoriesAudit: deletedAudit,
    diaryEntries: handle.db.select().from(diaryEntries).all(),
    relationshipDimensions: handle.db.select().from(relationshipDimensions).all(),
    personaProposals: handle.db.select().from(personaProposals).all(),
    proactiveMessages: handle.db.select().from(proactiveMessages).all(),
    books: selectOptionalTable(handle, 'books'),
    bookChunks: selectOptionalTable(handle, 'book_chunks'),
    readingSessions: selectOptionalTable(handle, 'reading_sessions'),
    readingNotes: selectOptionalTable(handle, 'reading_notes'),
    readingReactions: selectOptionalTable(handle, 'reading_reactions'),
    bookAnnotations: selectOptionalTable(handle, 'book_annotations'),
    readingChapterRuns: selectOptionalTable(handle, 'reading_chapter_runs'),
    readingNoteComments: selectOptionalTable(handle, 'reading_note_comments'),
    readingRecaps: selectOptionalTable(handle, 'reading_recaps'),
  };
}

export class DataCleanupError extends Error {
  constructor(detail: string) {
    super(`data cleanup failed: ${detail}`);
    this.name = 'DataCleanupError';
  }
}

export type DeleteDataResult = {
  ok: true;
  deletedAt: string;
  counts: {
    messages: number;
    conversations: number;
    stateEvents: number;
    memories: number;
    summaries: number;
    promptSnapshots: number;
    diaries: number;
    relationships: number;
    personaProposals: number;
    proactiveMessages: number;
    books: number;
    readingSessions: number;
    readingNotes: number;
  };
  derivedDataPolicy: string[];
};

/** 清空用户数据；保留人格锚点和非敏感设置，API Key 必须清除。 */
export async function deleteAllData(handle: DbHandle): Promise<DeleteDataResult> {
  bumpDataGeneration(handle);

  const countsBefore = {
    messages: countTable(handle, 'messages'),
    conversations: countTable(handle, 'conversations'),
    stateEvents: countTable(handle, 'state_events'),
    memories: countTable(handle, 'memories'),
    summaries: countTable(handle, 'conversation_summaries'),
    promptSnapshots: countTable(handle, 'prompt_snapshots'),
    diaries: countTable(handle, 'diary_entries'),
    relationships: countTable(handle, 'relationship_dimensions'),
    personaProposals: countTable(handle, 'persona_proposals'),
    proactiveMessages: countTable(handle, 'proactive_messages'),
    books: countTable(handle, 'books'),
    readingSessions: countTable(handle, 'reading_sessions'),
    readingNotes: countTable(handle, 'reading_notes'),
  };

  handle.sqlite.transaction(() => {
    for (const table of [
      'reading_recaps',
      'reading_note_comments',
      'book_annotations',
      'reading_chapter_runs',
      'reading_reactions',
      'reading_notes',
      'reading_sessions',
      'book_chunks_fts',
      'book_chunks',
      'books',
      'proactive_messages',
      'persona_proposals',
      'diary_entries',
      'relationship_dimensions',
      'prompt_snapshots',
      'conversation_summaries',
      'memories_fts',
      'memories',
      'state_events',
      'messages',
      'conversations',
    ]) {
      if (tableExists(handle, table)) {
        handle.sqlite.exec(`DELETE FROM ${table};`);
      }
    }
    handle.sqlite.prepare("DELETE FROM app_settings WHERE key = 'llm_api_key'").run();
    handle.sqlite
      .prepare(
        "UPDATE agents SET current_valence = baseline_valence, current_arousal = baseline_arousal, current_dominance = baseline_dominance, current_tag = 'neutral', state_updated_at = ?",
      )
      .run(new Date().toISOString());
  })();

  const dataDir = path.dirname(handle.databasePath);
  const vectorDbPath = process.env.MEMORY_DB_PATH
    ? path.resolve(process.env.MEMORY_DB_PATH)
    : path.join(dataDir, 'memory-vectors.db');
  if (existsSync(vectorDbPath)) {
    try {
      const client = getSharedMemoryClient();
      if (client.clearVectorsStrict) await client.clearVectorsStrict();
      else await client.clearVectors();
    } catch (error) {
      throw new DataCleanupError(error instanceof Error ? error.message : 'vector cleanup failed');
    }
  }

  try {
    rmSync(path.join(dataDir, 'books'), { recursive: true, force: true });
  } catch (error) {
    throw new DataCleanupError(error instanceof Error ? error.message : 'book files cleanup failed');
  }

  return {
    ok: true,
    deletedAt: new Date().toISOString(),
    counts: countsBefore,
    derivedDataPolicy: [
      '情绪状态已重置为角色基线',
      '长期记忆、日记、关系、共读与插件数据已清空',
      '会话摘要与 Prompt 快照已清空',
      '语义向量库与书籍文件已清空',
      'LLM API Key 已清除，人格锚点与其他设置已保留',
    ],
  };
}
