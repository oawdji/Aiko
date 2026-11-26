import { randomUUID } from 'node:crypto';
import {
  InvalidMemoryTransitionError,
  type MemoryFactDTO,
  type MemoryListQuery,
  type MemoryPatchBody,
  type MemoryType,
} from '@aiko/shared';
import type { DbHandle } from '../db/client';
import type { MemoryOwner } from './repository';
import {
  countMemories,
  findMemoryById,
  insertMemory,
  listActiveByType,
  listMemories,
  markOutdated,
  toDto,
  updateMemoryRow,
} from './repository';

/**
 * memories service：状态流转与冲突处理的唯一入口（memory-emotion-design.md §4.5）。
 * route 层不得直写 status；检索/注入只认 service 返回的数据。
 */

export class MemoryNotFoundError extends Error {
  constructor(memoryId: string) {
    super(`Memory "${memoryId}" not found for this owner`);
    this.name = 'MemoryNotFoundError';
  }
}

const ACTIVE_THRESHOLD_CONFIDENCE = 0.7;
/** 低风险类型：高置信度冲突可自动 outdated 旧事实（F16 §4.5）。 */
const AUTO_OUTDATED_TYPES: ReadonlySet<MemoryType> = new Set(['fact', 'goal']);

const NEGATION_RE = /(不喜欢|不爱|不想|不要|没有|不是|不在|从未|绝不|无法|不能|没|无|非)/;
const normalizeMemoryContent = (content: string): string =>
  content
    .toLowerCase()
    .replace(/(正在|目前|现在|已经|曾经|之前|最近|在)/g, '')
    .replace(/[\s，。！？、；：“”‘’（）《》【】…—,.!?;:'"()<>{}[\]_-]/g, '');

function bigrams(text: string): Set<string> {
  const result = new Set<string>();
  for (let index = 0; index < text.length - 1; index += 1) result.add(text.slice(index, index + 2));
  return result;
}

function similarity(left: string, right: string): number {
  const a = bigrams(left);
  const b = bigrams(right);
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const token of a) if (b.has(token)) intersection += 1;
  return intersection / (a.size + b.size - intersection);
}

function areConflicting(left: string, right: string): boolean {
  const a = normalizeMemoryContent(left);
  const b = normalizeMemoryContent(right);
  if (!a || !b) return false;
  if (a === b) return true;
  const aNegated = NEGATION_RE.test(a);
  const bNegated = NEGATION_RE.test(b);
  if (aNegated === bNegated) return false;
  return similarity(a.replace(NEGATION_RE, ''), b.replace(NEGATION_RE, '')) >= 0.75;
}

export type CreateMemoryInput = {
  owner: MemoryOwner;
  type: MemoryType;
  content: string;
  sourceMessageId: string;
  confidence: number;
  memoryPad: { v: number; a: number; d: number };
  arousal: number;
  halfLifeHours: number;
  now: string;
};

export function createMemory(
  handle: DbHandle,
  input: CreateMemoryInput,
): { memory: MemoryFactDTO; outdatedIds: string[] } {
  const status =
    input.confidence >= ACTIVE_THRESHOLD_CONFIDENCE ? 'active' : 'candidate';

  const result = handle.sqlite.transaction(() => {
    let outdatedIds: string[] = [];
    if (status === 'active' && AUTO_OUTDATED_TYPES.has(input.type)) {
      outdatedIds = listActiveByType(handle, input.owner, input.type)
        .filter((memory) => areConflicting(memory.content, input.content))
        .map((memory) => memory.id);
    }

    const row = insertMemory(handle, {
      id: `mem_${randomUUID()}`,
      userId: input.owner.userId,
      agentId: input.owner.agentId,
      type: input.type,
      content: input.content,
      sourceMessageId: input.sourceMessageId,
      confidence: input.confidence,
      status,
      memoryPad: input.memoryPad,
      arousal: input.arousal,
      halfLifeHours: input.halfLifeHours,
      strength: 1,
      createdAt: input.now,
      updatedAt: input.now,
    });

    if (outdatedIds.length > 0) markOutdated(handle, outdatedIds, input.now);
    return { row, outdatedIds };
  })();

  return { memory: toDto(result.row), outdatedIds: result.outdatedIds };
}

function requireMemory(handle: DbHandle, owner: MemoryOwner, id: string) {
  const row = findMemoryById(handle, owner, id);
  if (!row) throw new MemoryNotFoundError(id);
  return row;
}

type MemoryStatusValue = MemoryFactDTO['status'];

function transition(
  handle: DbHandle,
  owner: MemoryOwner,
  id: string,
  to: MemoryStatusValue,
): MemoryFactDTO {
  const row = requireMemory(handle, owner, id);
  const from = row.status as MemoryStatusValue;
  const now = new Date().toISOString();

  const allowed: Record<MemoryStatusValue, readonly MemoryStatusValue[]> = {
    candidate: ['active', 'rejected', 'deleted'],
    active: ['outdated', 'deleted'],
    outdated: ['active', 'deleted'],
    rejected: ['deleted'],
    deleted: [],
  };
  if (!allowed[from].includes(to)) {
    throw new InvalidMemoryTransitionError(id, from, to);
  }

  return toDto(updateMemoryRow(handle, id, { status: to, updatedAt: now }));
}

/** 用户确认候选事实：candidate -> active。已 active 时幂等返回。 */
export function confirmMemory(
  handle: DbHandle,
  owner: MemoryOwner,
  id: string,
): MemoryFactDTO {
  const row = requireMemory(handle, owner, id);
  if (row.status === 'active') return toDto(row);
  return transition(handle, owner, id, 'active');
}

/** 用户拒绝候选事实：candidate -> rejected。已 rejected 时幂等返回。 */
export function rejectMemory(
  handle: DbHandle,
  owner: MemoryOwner,
  id: string,
): MemoryFactDTO {
  const row = requireMemory(handle, owner, id);
  if (row.status === 'rejected') return toDto(row);
  return transition(handle, owner, id, 'rejected');
}

/** 软删（F18）：任何非 deleted 状态 -> deleted；重复删除幂等返回。 */
export function deleteMemory(
  handle: DbHandle,
  owner: MemoryOwner,
  id: string,
): MemoryFactDTO {
  const row = requireMemory(handle, owner, id);
  if (row.status === 'deleted') return toDto(row);
  return transition(handle, owner, id, 'deleted');
}

/** 修正内容/类型（F17）。deleted/rejected 不可修正。 */
export function patchMemory(
  handle: DbHandle,
  owner: MemoryOwner,
  id: string,
  patch: MemoryPatchBody,
): MemoryFactDTO {
  const row = requireMemory(handle, owner, id);
  if (row.status === 'deleted' || row.status === 'rejected') {
    throw new InvalidMemoryTransitionError(id, row.status, row.status);
  }
  return toDto(
    updateMemoryRow(handle, id, {
      ...(patch.content !== undefined ? { content: patch.content } : {}),
      ...(patch.type !== undefined ? { type: patch.type } : {}),
      updatedAt: new Date().toISOString(),
    }),
  );
}

/** 恢复过时记忆：outdated -> active（F20 手动恢复入口）。 */
export function restoreMemory(
  handle: DbHandle,
  owner: MemoryOwner,
  id: string,
): MemoryFactDTO {
  return transition(handle, owner, id, 'active');
}

export function getMemories(
  handle: DbHandle,
  owner: MemoryOwner,
  query: MemoryListQuery,
): { memories: MemoryFactDTO[]; total: number } {
  return {
    memories: listMemories(handle, owner, query),
    total: countMemories(handle, owner, query),
  };
}

/**
 * 清空全部记忆（F18 数据控制）：owner 范围内硬删除 + FTS 索引同步，单事务。
 * 与单条软删除不同：批量清空是不可恢复操作，语义与 data-control 的全量清空一致。
 * 空库幂等，返回 count = 0。
 */
export function clearAllMemories(
  handle: DbHandle,
  owner: MemoryOwner,
): { clearedAt: string; count: number } {
  const clearedAt = new Date().toISOString();
  const count = (
    handle.sqlite
      .prepare(
        'SELECT COUNT(*) AS n FROM memories WHERE user_id = ? AND agent_id = ?',
      )
      .get(owner.userId, owner.agentId) as { n: number }
  ).n;

  const hasFts = !!handle.sqlite
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'memories_fts'")
    .get();
  handle.sqlite.transaction(() => {
    if (hasFts) {
      handle.sqlite
        .prepare(
          `DELETE FROM memories_fts WHERE memory_id IN (
             SELECT id FROM memories WHERE user_id = ? AND agent_id = ?
           )`,
        )
        .run(owner.userId, owner.agentId);
    }
    handle.sqlite
      .prepare('DELETE FROM memories WHERE user_id = ? AND agent_id = ?')
      .run(owner.userId, owner.agentId);
  })();

  return { clearedAt, count };
}
