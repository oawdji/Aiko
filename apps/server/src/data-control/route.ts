import { Hono } from 'hono';
import type { ApiError } from '@aiko/shared';
import { getDb } from '../db';
import { DataCleanupError, deleteAllData, exportAllData } from './service';

/**
 * 数据控制接口（api-contract §6.7）：
 * GET /api/export / DELETE /api/data。
 * 本地单用户无鉴权；DELETE 是破坏性操作，前端必须显式确认。
 */
export const dataControlRoute = new Hono()
  .get('/export', (c) => c.json(exportAllData(getDb())))
  .delete('/data', async (c) => {
    try {
      return c.json(await deleteAllData(getDb()));
    } catch (error) {
      if (error instanceof DataCleanupError) {
        const body: ApiError = {
          code: 'DATA_CLEANUP_FAILED',
          message: error.message,
        };
        return c.json(body, 500);
      }
      throw error;
    }
  });
