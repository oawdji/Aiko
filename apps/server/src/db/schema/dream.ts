import { sqliteTable, text, index, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { agents } from './agents';

/**
 * 梦境（虚拟人内心生活，bookshelf-dream-design.md Phase C）：
 * - 惰性生成：次日首次 bootstrap 掷骰，素材来自真实记忆（溯源）；
 * - 隔离不变量：dreams 不进 memories 检索/FTS/事实抽取，只经梦痕 contributor 浮出；
 * - 梦归本人：surfaced_at 标记单次消费；记录永久保留，用户可删。
 */
export const dreams = sqliteTable(
  'dreams',
  {
    id: text('id').primaryKey(),
    agentId: text('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    /** 梦所属的"夜"（本地 YYYY-MM-DD，即素材所在日）。 */
    dreamDate: text('dream_date').notNull(),
    content: text('content').notNull(),
    /** 生成时 PAD 快照 {v,a,d}。 */
    mood: text('mood', { mode: 'json' }).notNull().$type<{ v: number; a: number; d: number }>(),
    /** 素材记忆 id（溯源）。 */
    sourceMemoryIds: text('source_memory_ids').notNull().default('[]'),
    /** 梦痕浮出时间；NULL = 从未讲过（单次消费）。 */
    surfacedAt: text('surfaced_at'),
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('dreams_agent_date_unique').on(t.agentId, t.dreamDate),
    index('dreams_agent_date_idx').on(t.agentId, t.dreamDate),
  ],
);

export type Dream = typeof dreams.$inferSelect;
export type NewDream = typeof dreams.$inferInsert;
