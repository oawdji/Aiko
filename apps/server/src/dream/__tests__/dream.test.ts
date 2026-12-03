import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { DEFAULT_AGENT_ID, LOCAL_USER_ID } from '@aiko/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { createDb, type DbHandle } from '../../db/client';
import { runMigrations } from '../../db/migrate';
import { seedDefaultData } from '../../db/seed';
import {
  conversations,
  dreams,
  memories,
  messages,
  relationshipDimensions,
  stateEvents,
} from '../../db/schema';
import { getDimensionState } from '../../relationship/dimensions';
import { contextContributorRegistry } from '../../plugins/context-contributors';
import { dreamRoute } from '../route';
import {
  DreamNotFoundError,
  deleteDream,
  ensureDreamForDate,
  ensureYesterdayDream,
  getDreamDetail,
  listDreams,
  type DreamCompleteFn,
} from '../service';

const migrationsFolder = path.resolve(import.meta.dirname, '../../../drizzle');
const YESTERDAY = '2026-11-18';
const NOW = '2026-11-19T10:00:00.000Z';

let handle: DbHandle;

function insertMessage(
  id: string,
  createdAt: string,
  role: 'user' | 'assistant',
  content: string,
  agentId: string = DEFAULT_AGENT_ID,
): void {
  handle.db.insert(messages).values({
    id,
    conversationId: 'conv_dream',
    agentId,
    userId: LOCAL_USER_ID,
    role,
    content,
    status: 'complete',
    clientMessageId: role === 'user' ? 'client_' + id : null,
    errorCode: null,
    metadataJson: null,
    createdAt,
    updatedAt: createdAt,
  }).run();
}

/** 为指定日期补 n 条用户消息（满足"昨日消息 ≥5 条"门槛）。 */
function seedMessagesFor(date: string, n: number, agentId: string = DEFAULT_AGENT_ID): void {
  for (let i = 1; i <= n; i += 1) {
    insertMessage(`s_${date}_${i}`, `${date}T09:0${i}:00.000Z`, 'user', `第 ${i} 条消息`, agentId);
  }
}

function insertMemory(id: string, content: string, strength: number, arousal: number): void {
  handle.db.insert(memories).values({
    id,
    userId: LOCAL_USER_ID,
    agentId: DEFAULT_AGENT_ID,
    type: 'episode',
    content,
    sourceMessageId: null,
    confidence: 0.9,
    status: 'active',
    memoryPad: { v: 0.1, a: arousal, d: 0 },
    arousal,
    halfLifeHours: 24,
    strength,
    isCore: false,
    createdAt: YESTERDAY + 'T09:00:00.000Z',
    updatedAt: YESTERDAY + 'T09:00:00.000Z',
  }).run();
}

function dreamComplete(reply: string): DreamCompleteFn {
  return async () => reply;
}

beforeAll(() => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'aiko-dream-'));
  process.env.DATA_DIR = dataDir;
  handle = createDb(path.join(dataDir, 'agent.sqlite'));
  runMigrations(handle, migrationsFolder);
  seedDefaultData(handle, NOW);
  handle.db.insert(conversations).values({
    id: 'conv_dream',
    userId: LOCAL_USER_ID,
    agentId: DEFAULT_AGENT_ID,
    title: null,
    lastMessageAt: null,
    isArchived: 0,
    createdAt: YESTERDAY + 'T08:00:00.000Z',
    updatedAt: NOW,
  }).run();
  // 昨天的 5 条消息（满足"昨日消息 ≥5 条"门槛）
  for (let i = 1; i <= 5; i += 1) {
    insertMessage(`y_u${i}`, `${YESTERDAY}T09:0${i}:00.000Z`, 'user', `第 ${i} 条消息`);
  }
  // 素材记忆
  insertMemory('mem_kitchen', '用户在学做饭，厨房里有口大锅', 0.9, 0.3);
  insertMemory('mem_cat', '用户养了一只叫团子的橘猫', 0.8, 0.6);
  // 昨天有情绪事件（供 mood 快照）
  handle.db.insert(stateEvents).values({
    id: 'state_d1',
    agentId: DEFAULT_AGENT_ID,
    conversationId: 'conv_dream',
    triggerMessageId: 'y_u1',
    source: 'user_message',
    ruleVersion: 'emotion-llm-v2',
    beforeValence: 0,
    beforeArousal: 0,
    beforeDominance: 0,
    deltaValence: 0.3,
    deltaArousal: 0.1,
    deltaDominance: 0,
    afterValence: 0.3,
    afterArousal: 0.1,
    afterDominance: 0,
    discreteTag: 'happy',
    reason: '聊做饭很开心',
    evidenceText: '学做饭',
    confidence: 0.9,
    createdAt: YESTERDAY + 'T09:00:30.000Z',
  }).run();
  // 关系维度默认值（trust 0.2 / closeness 0.15 → 梦不浮出）
});

describe('ensureDreamForDate（惰性生成）', () => {
  it('掷骰命中：从真实记忆素材生成梦，落库 mood 快照 + 溯源', async () => {
    const result = await ensureDreamForDate(handle, DEFAULT_AGENT_ID, YESTERDAY, NOW, {
      complete: dreamComplete('梦里有一口大锅，团子在锅边打盹。'),
      random: () => 0.1, // 命中（< 0.5）
    });
    expect(result.created).toBe(true);
    expect(result.dreamId).not.toBeNull();
    const row = handle.db.select().from(dreams).where(eq(dreams.id, result.dreamId!)).get()!;
    expect(row.dreamDate).toBe(YESTERDAY);
    expect(row.content).toContain('大锅');
    expect(row.surfacedAt).toBeNull();
    expect(JSON.parse(row.sourceMemoryIds)).toContain('mem_kitchen');
    expect(row.mood).toEqual({ v: 0.3, a: 0.1, d: 0 });
  });

  it('掷骰未中 → dice-skipped，不落库', async () => {
    seedMessagesFor('2026-11-17', 5);
    const result = await ensureDreamForDate(handle, DEFAULT_AGENT_ID, '2026-11-17', NOW, {
      complete: dreamComplete('不该被调用'),
      random: () => 0.9,
    });
    expect(result.created).toBe(false);
    expect(result.reason).toBe('dice-skipped');
  });

  it('幂等：已有梦不再生成', async () => {
    const result = await ensureDreamForDate(handle, DEFAULT_AGENT_ID, YESTERDAY, NOW, {
      complete: dreamComplete('不该被调用'),
      random: () => 0.1,
    });
    expect(result.created).toBe(false);
    expect(result.reason).toBe('already-exists');
  });

  it('昨日消息 <5 条 → no-messages，不调 LLM', async () => {
    const result = await ensureDreamForDate(handle, DEFAULT_AGENT_ID, '2026-11-10', NOW, {
      complete: async () => {
        throw new Error('llm 不该被调用');
      },
      random: () => 0,
    });
    expect(result.reason).toBe('no-messages');
  });

  it('无 active 记忆 → no-materials', async () => {
    seedMessagesFor('2026-11-16', 5);
    handle.db.update(memories).set({ status: 'outdated' }).where(eq(memories.agentId, DEFAULT_AGENT_ID)).run();
    const result = await ensureDreamForDate(handle, DEFAULT_AGENT_ID, '2026-11-16', NOW, {
      complete: dreamComplete('不该被调用'),
      random: () => 0,
    });
    expect(result.reason).toBe('no-materials');
    handle.db.update(memories).set({ status: 'active' }).where(eq(memories.agentId, DEFAULT_AGENT_ID)).run();
  });

  it('LLM 失败 → llm-failed，不落库（下次 bootstrap 重试）', async () => {
    seedMessagesFor('2026-11-15', 5);
    const result = await ensureDreamForDate(handle, DEFAULT_AGENT_ID, '2026-11-15', NOW, {
      complete: async () => {
        throw new Error('no key');
      },
      random: () => 0,
    });
    expect(result.created).toBe(false);
    expect(result.reason).toBe('llm-failed');
    expect(handle.db.select().from(dreams).all().some((r) => r.dreamDate === '2026-11-15')).toBe(false);
  });

  it('ensureYesterdayDream 以 now 为基准取昨天', async () => {
    const result = await ensureYesterdayDream(handle, DEFAULT_AGENT_ID, NOW, {
      complete: dreamComplete('x'),
      random: () => 0.9, // 已存在 → already-exists
    });
    expect(result.reason).toBe('already-exists');
  });
});

describe('listDreams / getDreamDetail / deleteDream（服务层）', () => {
  it('倒序列表 + 溯源详情', () => {
    const all = listDreams(handle, DEFAULT_AGENT_ID, { limit: 50, offset: 0 });
    expect(all.total).toBeGreaterThanOrEqual(1);
    const first = all.items[0]!;
    const detail = getDreamDetail(handle, DEFAULT_AGENT_ID, first.id);
    expect(detail.dream.id).toBe(first.id);
    expect(detail.sources.length).toBeGreaterThan(0);
    expect(detail.sources.some((s) => s.id === 'mem_kitchen')).toBe(true);
  });

  it('删除 + 不存在 404 语义', () => {
    const created = listDreams(handle, DEFAULT_AGENT_ID, { limit: 50, offset: 0 }).items[0]!;
    expect(deleteDream(handle, created.id).ok).toBe(true);
    expect(() => deleteDream(handle, created.id)).toThrow(DreamNotFoundError);
    expect(() => getDreamDetail(handle, DEFAULT_AGENT_ID, created.id)).toThrow(DreamNotFoundError);
  });
});

describe('路由：GET/DELETE /api/dreams', () => {
  it('列表与 404', async () => {
    const res = await dreamRoute.request('/dreams?limit=10');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: unknown[]; total: number };
    expect(body.total).toBeGreaterThanOrEqual(0);
    const missing = await dreamRoute.request('/dreams/dream_none', { method: 'DELETE' });
    expect(missing.status).toBe(404);
  });
});

describe('梦痕 contributor（隔离不变量）', () => {
  it('梦不进 memories 检索/FTS：dreams 表独立于 memories', () => {
    // 结构隔离：检索只查 memories；dreams 是独立表
    const table = handle.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'dreams'")
      .get() as { name: string } | undefined;
    expect(table?.name).toBe('dreams');
    const memoryRows = handle.db.select().from(memories).all();
    expect(memoryRows.length).toBeGreaterThan(0);
    expect(memoryRows.every((m) => !m.content.includes('梦里'))).toBe(true);
  });

  it('用户主动问梦：讲述原文 + 溯源，surfaced_at 标记', async () => {
    const contributor = contextContributorRegistry.get('builtin.dream-echo');
    expect(contributor).toBeDefined();
    seedMessagesFor('2026-11-14', 5);
    // 先生成一个梦（掷骰命中）
    await ensureDreamForDate(handle, DEFAULT_AGENT_ID, '2026-11-14', NOW, {
      complete: dreamComplete('梦里有一口大锅，团子在锅边打盹。'),
      random: () => 0.1,
    });
    const block = await contributor!.contribute({
      handle,
      agentId: DEFAULT_AGENT_ID,
      conversationId: 'conv_dream',
      userText: '你昨晚做梦了吗？梦到什么了',
      now: NOW,
      emotion: null,
      memoryHits: [],
      semanticHits: [],
    });
    expect(block).toContain('梦里有一口大锅，团子在锅边打盹。');
    expect(block).toContain('真实记着的事');
    expect(block).toContain('的梦】');
    const row = handle.db.select().from(dreams).limit(1).get()!;
    expect(row.surfacedAt).not.toBeNull();
  });

  it('没有做梦记录 + 用户问梦 → 诚实锚点（坦白没做，不编造）', async () => {
    const contributor = contextContributorRegistry.get('builtin.dream-echo');
    expect(contributor).toBeDefined();
    handle.db.delete(dreams).run(); // 清空前序用例生成的梦
    const block = await contributor!.contribute({
      handle,
      agentId: DEFAULT_AGENT_ID,
      conversationId: 'conv_dream',
      userText: '你昨晚做梦了吗',
      now: NOW,
      emotion: null,
      memoryHits: [],
      semanticHits: [],
    });
    expect(block).toContain('没有做梦');
    expect(block).toContain('不要编');
  });

  it('梦痕浮出掷骰可注入：命中浮出并标记，未中不浮出', async () => {
    const contributor = contextContributorRegistry.get('builtin.dream-echo');
    expect(contributor).toBeDefined();
    // 关系达标（trust 0.6 ≥ 0.5）→ 进入掷骰分支
    // 关系达标（trust 0.6 ≥ 0.5）→ 进入掷骰分支（relationship_dimensions 行惰性创建，直接插入）
    handle.db
      .insert(relationshipDimensions)
      .values({
        agentId: DEFAULT_AGENT_ID,
        trust: 0.6,
        familiarity: 0.3,
        closeness: 0.4,
        fun: 0.3,
        dependency: 0.1,
        tension: 0,
        grudge: 0,
        impression: '',
        reason: '',
        evalMessageCount: 0,
        dailyChangesJson: '{}',
        updatedAt: NOW,
      })
      .run();
    seedMessagesFor('2026-11-12', 5);
    await ensureDreamForDate(handle, DEFAULT_AGENT_ID, '2026-11-12', NOW, {
      complete: dreamComplete('一个还没讲过的梦，锅里冒着热气。'),
      random: () => 0.1,
    });

    // 掷骰未中（0.9 ≥ 0.7）：不浮出，surfaced_at 保持 null
    const miss = await contributor!.contribute({
      handle,
      agentId: DEFAULT_AGENT_ID,
      conversationId: 'conv_dream',
      userText: '今天天气不错',
      now: NOW,
      emotion: null,
      memoryHits: [],
      semanticHits: [],
      random: () => 0.9,
    });
    expect(miss).toBeNull();
    expect(
      handle.db.select().from(dreams).where(eq(dreams.dreamDate, '2026-11-12')).get()!.surfacedAt,
    ).toBeNull();

    // 掷骰命中（0.5 < 0.7）：浮出一句话，surfaced_at 标记
    const hit = await contributor!.contribute({
      handle,
      agentId: DEFAULT_AGENT_ID,
      conversationId: 'conv_dream',
      userText: '今天天气不错',
      now: NOW,
      emotion: null,
      memoryHits: [],
      semanticHits: [],
      random: () => 0.5,
    });
    expect(hit).toContain('【昨晚的梦】');
    expect(hit).toContain('热气');
    expect(
      handle.db.select().from(dreams).where(eq(dreams.dreamDate, '2026-11-12')).get()!.surfacedAt,
    ).not.toBeNull();
    // 恢复维度默认状态（无行 = 回退默认），避免影响后续用例
    handle.db.delete(relationshipDimensions).run();
  });

  it('关系维度未达阈值：不浮出（surfaced_at 保持 null）', async () => {
    const dims = getDimensionState(handle, DEFAULT_AGENT_ID);
    // trust 0.2 / closeness 0.15（seed 默认）→ 不满足浮出条件
    expect(dims.trust).toBeLessThan(0.5);
    expect(dims.closeness).toBeLessThan(0.6);
    seedMessagesFor('2026-11-13', 5);
    const result = await ensureDreamForDate(handle, DEFAULT_AGENT_ID, '2026-11-13', NOW, {
      complete: dreamComplete('另一个没讲过的梦。'),
      random: () => 0.1,
    });
    expect(result.created).toBe(true);
    const row = handle.db.select().from(dreams).where(eq(dreams.dreamDate, '2026-11-13')).get()!;
    expect(row.surfacedAt).toBeNull();
  });
});
