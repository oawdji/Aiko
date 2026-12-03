import { Hono } from 'hono';
import { DEFAULT_AGENT_ID, DreamListQuerySchema, type ApiError } from '@aiko/shared';
import { getDb } from '../db';
import { DreamNotFoundError, deleteDream, getDreamDetail, listDreams } from './service';

/**
 * GET /api/dreams（梦境列表，倒序）
 * GET /api/dreams/:id（单条 + 溯源记忆）
 * DELETE /api/dreams/:id（梦归本人：用户有权删除）
 */
export const dreamRoute = new Hono()
  .get('/dreams', (c) => {
    const sp = new URL(c.req.url).searchParams;
    const parsed = DreamListQuerySchema.safeParse({
      limit: sp.get('limit') === null ? undefined : Number(sp.get('limit')),
      offset: sp.get('offset') === null ? undefined : Number(sp.get('offset')),
    });
    if (!parsed.success) {
      const body: ApiError = {
        code: 'INVALID_REQUEST',
        message: 'Validation failed',
        details: parsed.error.flatten().fieldErrors,
      };
      return c.json(body, 400);
    }
    return c.json(listDreams(getDb(), DEFAULT_AGENT_ID, parsed.data));
  })
  .get('/dreams/:id', (c) => {
    try {
      return c.json(getDreamDetail(getDb(), DEFAULT_AGENT_ID, c.req.param('id')));
    } catch (error) {
      if (error instanceof DreamNotFoundError) {
        const body: ApiError = {
          code: 'DREAM_NOT_FOUND',
          message: error.message,
        };
        return c.json(body, 404);
      }
      throw error;
    }
  })
  .delete('/dreams/:id', (c) => {
    try {
      return c.json(deleteDream(getDb(), c.req.param('id')));
    } catch (error) {
      if (error instanceof DreamNotFoundError) {
        const body: ApiError = {
          code: 'DREAM_NOT_FOUND',
          message: error.message,
        };
        return c.json(body, 404);
      }
      throw error;
    }
  });
