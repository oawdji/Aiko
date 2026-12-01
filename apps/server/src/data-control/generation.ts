import path from 'node:path';
import type { DbHandle } from '../db/client';

/**
 * 数据代次：全量删除时递增，异步任务在发起 LLM 调用前捕获代次，
 * 写入前复核代次仍一致。进程内即可生效——仍在运行的后台任务不会跨进程存活。
 */
const generations = new Map<string, number>();

function keyFor(handle: DbHandle): string {
  return path.resolve(handle.databasePath);
}

export function getDataGeneration(handle: DbHandle): number {
  return generations.get(keyFor(handle)) ?? 0;
}

export function bumpDataGeneration(handle: DbHandle): number {
  const next = getDataGeneration(handle) + 1;
  generations.set(keyFor(handle), next);
  return next;
}

export function isDataGenerationCurrent(handle: DbHandle, generation: number): boolean {
  return getDataGeneration(handle) === generation;
}
