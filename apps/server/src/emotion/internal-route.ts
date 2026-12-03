import { Hono } from 'hono';
import { getDb } from '../db';
import { applyChapterEmotion } from './apply';

/**
 * 内部路由（不经 /api 前缀，不对外文档化）：供书架等插件在进程内或经 HTTP 调用，
 * 单一实现保证阅读情绪与聊天情绪走完全相同的状态数学。
 * POST /internal/emotion/apply { agentId, tag, intensity, reason, coefficient? }
 */
export const emotionInternalRoute = new Hono().post('/emotion/apply', async (c) => {
  const body = await c.req.json().catch(() => null) as {
    agentId?: unknown;
    tag?: unknown;
    intensity?: unknown;
    reason?: unknown;
    coefficient?: unknown;
  } | null;
  const agentId = typeof body?.agentId === 'string' ? body.agentId : '';
  const tag = typeof body?.tag === 'string' ? body.tag : '';
  const intensity = Number(body?.intensity);
  const reason = typeof body?.reason === 'string' ? body.reason : '';
  if (!agentId || !tag || !Number.isFinite(intensity) || intensity < 1 || intensity > 5 || reason.length > 40) {
    return c.json({ ok: false, reason: 'invalid_input' }, 400);
  }
  try {
    const event = applyChapterEmotion(getDb(), {
      agentId,
      tag: tag as never,
      intensity,
      reason,
      coefficient: typeof body?.coefficient === 'number' ? body.coefficient : undefined,
    });
    return c.json({ ok: true, tag: event?.discreteTag ?? null });
  } catch {
    return c.json({ ok: false, reason: 'apply_failed' }, 500);
  }
});
