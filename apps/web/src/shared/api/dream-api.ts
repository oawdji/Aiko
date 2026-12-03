import {
  DreamDeleteResponseSchema,
  DreamDetailResponseSchema,
  DreamListResponseSchema,
  type DreamDeleteResponse,
  type DreamDetailResponse,
  type DreamListQuery,
  type DreamListResponse,
} from '@aiko/shared';
import { requestJson, type RequestOptions } from './client';

/**
 * 梦境领域函数（虚拟人内心生活：日记面板的「梦境」分区）。
 */

function qs(query: Partial<DreamListQuery>): string {
  const sp = new URLSearchParams();
  if (query.limit !== undefined) sp.set('limit', String(query.limit));
  if (query.offset !== undefined) sp.set('offset', String(query.offset));
  const s = sp.toString();
  return s ? `?${s}` : '';
}

export function fetchDreams(
  query: Partial<DreamListQuery> = {},
  options: RequestOptions = {},
): Promise<DreamListResponse> {
  return requestJson(`/dreams${qs(query)}`, DreamListResponseSchema, options);
}

/** 单条梦 + 溯源记忆（梦归本人：真实记录永久保留）。 */
export function fetchDream(
  id: string,
  options: RequestOptions = {},
): Promise<DreamDetailResponse> {
  return requestJson(`/dreams/${encodeURIComponent(id)}`, DreamDetailResponseSchema, options);
}

/** 删除单条梦（不可恢复，调用方需自行二次确认）。 */
export function deleteDream(
  id: string,
  options: RequestOptions = {},
): Promise<DreamDeleteResponse> {
  return requestJson(`/dreams/${encodeURIComponent(id)}`, DreamDeleteResponseSchema, {
    ...options,
    method: 'DELETE',
  });
}
