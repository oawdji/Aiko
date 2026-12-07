import { randomUUID } from 'node:crypto';
import { and, desc, eq, sql } from 'drizzle-orm';
import {
  type DreamDetailResponse,
  type DreamListQuery,
  type DreamListResponse,
} from '@aiko/shared';
import { LOCAL_USER_ID } from '@aiko/shared';
import type { DbHandle } from '../db/client';
import { composePersonaSystem } from '../persona/compose';
import { dreams, memories, stateEvents, messages } from '../db/schema';
import { publishEvent } from '../plugins/event-bus';
import { getDataGeneration, isDataGenerationCurrent } from '../data-control/generation';
import { getPrompt } from '../prompts';
import { createCompleteFn, type CompleteFn } from '../util/llm';
import { dayBounds, localDateString, yesterdayLocalDate } from '../util/date';

/**
 * 梦境（bookshelf-dream-design.md Phase C）：
 * - 惰性生成：次日首次 bootstrap 检查"昨晚"（昨天本地日期）——已有梦跳过、
 *   昨日消息 <5 条不做梦、服务端掷骰（基础 0.5，负面情绪日 +0.2）；
 * - 素材：真实记忆加权随机抽 2~4 条（权重 = strength × (1 + 唤醒度)），梦永远有真实出处；
 * - 生成：人格内核（composePersonaSystem，与聊天同源）+ 睡眠 prompt → 150~300 字；
 * - 落库：content + mood 快照 + source_memory_ids；LLM 失败不落库，下次 bootstrap 重试；
 * - 隔离不变量：dreams 不进 memories 检索/FTS/事实抽取/聊天注入（除梦痕 contributor）。
 */

export class DreamNotFoundError extends Error {
  constructor(id: string) {
    super(`dream not found: ${id}`);
    this.name = 'DreamNotFoundError';
  }
}

export type DreamCompleteFn = CompleteFn;

export type DreamGenerateDeps = {
  complete?: CompleteFn;
  /** 掷骰注入（测试用）；默认 Math.random。 */
  random?: () => number;
};

export type EnsureDreamResult = {
  created: boolean;
  dreamId: string | null;
  reason:
    | 'already-exists'
    | 'no-materials'
    | 'no-messages'
    | 'dice-skipped'
    | 'generated'
    | 'llm-failed'
    | 'data-reset';
};

function hasDreamForDate(handle: DbHandle, agentId: string, date: string): boolean {
  return !!handle.db
    .select({ id: dreams.id })
    .from(dreams)
    .where(and(eq(dreams.agentId, agentId), eq(dreams.dreamDate, date)))
    .get();
}

/** 昨日负面情绪事件占比（低落/焦虑日掷骰 +0.2）。 */
function negativeEmotionRatioOnDate(handle: DbHandle, agentId: string, date: string): number {
  const { startIso, endIso } = dayBounds(date);
  const rows = handle.db
    .select({ tag: stateEvents.discreteTag })
    .from(stateEvents)
    .where(
      sql`${stateEvents.agentId} = ${agentId} AND ${stateEvents.createdAt} >= ${startIso} AND ${stateEvents.createdAt} <= ${endIso}`,
    )
    .all();
  if (rows.length === 0) return 0;
  const negative = rows.filter((r) => r.tag === 'low' || r.tag === 'tense').length;
  return negative / rows.length;
}

/** 生成时 PAD 快照：昨日最后一条状态事件的 after（无事件回退基线 0/0/0）。 */
function moodSnapshotForDate(handle: DbHandle, agentId: string, date: string) {
  const { startIso, endIso } = dayBounds(date);
  const row = handle.db
    .select({
      valence: stateEvents.afterValence,
      arousal: stateEvents.afterArousal,
      dominance: stateEvents.afterDominance,
    })
    .from(stateEvents)
    .where(
      sql`${stateEvents.agentId} = ${agentId} AND ${stateEvents.createdAt} >= ${startIso} AND ${stateEvents.createdAt} <= ${endIso}`,
    )
    .orderBy(desc(stateEvents.createdAt), desc(stateEvents.id))
    .get();
  if (!row) return { v: 0, a: 0, d: 0 };
  return { v: row.valence, a: row.arousal, d: row.dominance };
}

/**
 * 素材抽取：真实记忆加权随机 2~4 条（权重 = strength × (1 + 唤醒度)）。
 * 记忆不足时有多少用多少；无 active 记忆 → 无梦可做。
 */
function pickDreamMaterials(
  handle: DbHandle,
  agentId: string,
  random: () => number,
): Array<{ id: string; content: string }> {
  const rows = handle.db
    .select({ id: memories.id, content: memories.content, strength: memories.strength, pad: memories.memoryPad })
    .from(memories)
    .where(
      and(eq(memories.userId, LOCAL_USER_ID), eq(memories.agentId, agentId), eq(memories.status, 'active')),
    )
    .all();
  if (rows.length === 0) return [];
  const pool = rows.map((r) => ({
    id: r.id,
    content: r.content,
    weight: (r.strength ?? 1) * (1 + Math.abs(r.pad?.a ?? 0)),
  }));
  // Efraimidis-Spirakis 加权无放回抽样：random/weight 最大者先选中
  const picked: Array<{ id: string; content: string }> = [];
  const target = Math.min(4, Math.max(2, pool.length));
  for (let i = 0; i < target && pool.length > 0; i += 1) {
    let bestIdx = 0;
    let bestKey = -Infinity;
    for (let j = 0; j < pool.length; j += 1) {
      const key = random() / pool[j]!.weight;
      if (key > bestKey) {
        bestKey = key;
        bestIdx = j;
      }
    }
    const [item] = pool.splice(bestIdx, 1);
    if (item) picked.push({ id: item.id, content: item.content });
  }
  return picked;
}

/**
 * 惰性补写指定日期（默认昨天）的梦。幂等；掷骰未中返回 dice-skipped，
 * LLM 失败返回 llm-failed（不落库，下次 bootstrap 重试）。
 */
export async function ensureDreamForDate(
  handle: DbHandle,
  agentId: string,
  date: string,
  now: string,
  deps: DreamGenerateDeps = {},
): Promise<EnsureDreamResult> {
  const generation = getDataGeneration(handle);
  const random = deps.random ?? Math.random;
  if (hasDreamForDate(handle, agentId, date)) {
    return { created: false, dreamId: null, reason: 'already-exists' };
  }
  // 昨日消息 <5 条没有素材的日子不做梦
  const { startIso, endIso } = dayBounds(date);
  const messageRows = handle.db
    .select({ id: messages.id })
    .from(messages)
    .where(
      sql`${messages.agentId} = ${agentId} AND ${messages.createdAt} >= ${startIso} AND ${messages.createdAt} <= ${endIso}`,
    )
    .all();
  if (messageRows.length < 5) {
    return { created: false, dreamId: null, reason: 'no-messages' };
  }
  const materials = pickDreamMaterials(handle, agentId, random);
  if (materials.length === 0) {
    return { created: false, dreamId: null, reason: 'no-materials' };
  }
  // 掷骰：基础 0.5；负面情绪日 +0.2
  const probability = 0.5 + (negativeEmotionRatioOnDate(handle, agentId, date) >= 0.5 ? 0.2 : 0);
  if (random() >= probability) {
    return { created: false, dreamId: null, reason: 'dice-skipped' };
  }

  const mood = moodSnapshotForDate(handle, agentId, date);
  const complete = deps.complete ?? createCompleteFn(handle);
  let content: string;
  try {
    const raw = await complete({
      system: `${composePersonaSystem(handle, agentId)}\n\n${getPrompt('dream_system')}`,
      prompt: [
        `昨晚（${date}）你经历了一天，现在要"做梦"。`,
        '\n素材（只能使用这些元素：人、事、物、情绪）：',
        ...materials.map((m) => `- ${m.content}`),
      ].join('\n'),
    });
    content = raw.trim();
  } catch {
    return { created: false, dreamId: null, reason: 'llm-failed' };
  }
  if (!content) {
    return { created: false, dreamId: null, reason: 'llm-failed' };
  }

  const id = `dream_${randomUUID()}`;
  const inserted = handle.sqlite.transaction(() => {
    if (!isDataGenerationCurrent(handle, generation)) return false;
    if (hasDreamForDate(handle, agentId, date)) return false;
    handle.db
      .insert(dreams)
      .values({
        id,
        agentId,
        dreamDate: date,
        content,
        mood,
        sourceMemoryIds: JSON.stringify(materials.map((m) => m.id)),
        surfacedAt: null,
        createdAt: now,
      })
      .run();
    return true;
  })();
  if (!inserted) {
    return { created: false, dreamId: null, reason: 'data-reset' };
  }
  void publishEvent('dream_created', { agentId, dreamId: id, date });
  return { created: true, dreamId: id, reason: 'generated' };
}

/** bootstrap 补写窗口（天）：最近 N 天内消息 ≥5 条但没梦的日子都补写。 */
export const DREAM_BACKFILL_WINDOW_DAYS = 7;

/** 某天的消息数。 */
function messagesCountOnDate(handle: DbHandle, agentId: string, date: string): number {
  const { startIso, endIso } = dayBounds(date);
  const row = handle.db
    .select({ n: sql<number>`COUNT(*)` })
    .from(messages)
    .where(
      sql`${messages.agentId} = ${agentId} AND ${messages.createdAt} >= ${startIso} AND ${messages.createdAt} <= ${endIso}`,
    )
    .get();
  return row?.n ?? 0;
}

/** 最近 N 天内消息 ≥5 条但没梦的日子（从旧到新）。 */
function missingDreamDates(handle: DbHandle, agentId: string, now: string): string[] {
  const today = localDateString(now);
  const dates: string[] = [];
  for (let i = 1; i <= DREAM_BACKFILL_WINDOW_DAYS; i += 1) {
    const date = localDateString(
      new Date(Date.parse(now) - i * 24 * 3600_000).toISOString(),
    );
    if (date >= today) continue;
    if (hasDreamForDate(handle, agentId, date)) continue;
    if (messagesCountOnDate(handle, agentId, date) < 5) continue;
    dates.push(date);
  }
  return dates;
}

/**
 * bootstrap 惰性入口：补写最近 7 天内所有缺失的梦（fire-and-forget）。
 * 幂等：已有梦的日子跳过；从旧到新补写；掷骰/LLM 失败静默跳过。
 */
export async function ensureMissingDreams(
  handle: DbHandle,
  agentId: string,
  now: string,
  deps: DreamGenerateDeps = {},
): Promise<void> {
  for (const date of missingDreamDates(handle, agentId, now)) {
    await ensureDreamForDate(handle, agentId, date, now, deps).catch(() => undefined);
  }
}

/** bootstrap 惰性入口：补写昨天的梦（fire-and-forget，失败仅日志）。 */
export async function ensureYesterdayDream(
  handle: DbHandle,
  agentId: string,
  nowIso: string,
  deps: DreamGenerateDeps = {},
): Promise<EnsureDreamResult> {
  const yesterday = yesterdayLocalDate(nowIso);
  try {
    const result = await ensureDreamForDate(handle, agentId, yesterday, nowIso, deps);
    if (result.created) {
      console.log(`[dream] generated dream for ${yesterday}`);
    }
    return result;
  } catch (error) {
    console.warn('[dream] yesterday dream generation failed, will retry next bootstrap:', error instanceof Error ? error.message : error);
    return { created: false, dreamId: null, reason: 'llm-failed' };
  }
}

type DreamRow = {
  id: string;
  agentId: string;
  dreamDate: string;
  content: string;
  mood: { v: number; a: number; d: number } | null;
  sourceMemoryIds: string;
  surfacedAt: string | null;
  createdAt: string;
};

function serializeDream(row: DreamRow) {
  let ids: string[] = [];
  try {
    ids = JSON.parse(row.sourceMemoryIds) as string[];
  } catch {
    ids = [];
  }
  return {
    id: row.id,
    agentId: row.agentId,
    dreamDate: row.dreamDate,
    content: row.content,
    mood: row.mood
      ? { valence: row.mood.v, arousal: row.mood.a, dominance: row.mood.d }
      : null,
    sourceMemoryIds: ids,
    surfacedAt: row.surfacedAt,
    createdAt: row.createdAt,
  };
}

/** 梦境列表（倒序）。 */
export function listDreams(handle: DbHandle, agentId: string, query: DreamListQuery): DreamListResponse {
  const rows = handle.db
    .select()
    .from(dreams)
    .where(eq(dreams.agentId, agentId))
    .orderBy(desc(dreams.dreamDate), desc(dreams.createdAt))
    .limit(query.limit)
    .offset(query.offset)
    .all();
  const total =
    handle.db.select({ count: sql<number>`count(*)` }).from(dreams).where(eq(dreams.agentId, agentId)).get()?.count ?? 0;
  return { items: rows.map(serializeDream), total };
}

/** 单条梦 + 溯源记忆内容（梦归本人：真实记录永久保留）。 */
export function getDreamDetail(handle: DbHandle, agentId: string, id: string): DreamDetailResponse {
  const row = handle.db
    .select()
    .from(dreams)
    .where(and(eq(dreams.id, id), eq(dreams.agentId, agentId)))
    .get() as DreamRow | undefined;
  if (!row) throw new DreamNotFoundError(id);
  const ids: string[] = (() => {
    try {
      return JSON.parse(row.sourceMemoryIds) as string[];
    } catch {
      return [];
    }
  })();
  const sources =
    ids.length === 0
      ? []
      : handle.db
          .select({ id: memories.id, content: memories.content })
          .from(memories)
          .where(sql`${memories.id} IN (${sql.raw(ids.map((i) => `'${i.replace(/'/g, "''")}'`).join(','))})`)
          .all();
  return { dream: serializeDream(row), sources };
}

/** 删除单条梦（梦归本人，用户有权删除）。 */
export function deleteDream(handle: DbHandle, id: string) {
  const row = handle.db.select().from(dreams).where(eq(dreams.id, id)).get();
  if (!row) throw new DreamNotFoundError(id);
  handle.db.delete(dreams).where(eq(dreams.id, id)).run();
  return { ok: true as const, deletedAt: new Date().toISOString() };
}
