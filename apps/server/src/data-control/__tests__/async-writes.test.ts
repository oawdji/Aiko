import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createUIMessageStream } from 'ai';
import type { ChatRequestBody } from '@aiko/shared';
import { DEFAULT_AGENT_ID, LOCAL_USER_ID } from '@aiko/shared';
import { createDb, type DbHandle } from '../../db/client';
import { runMigrations } from '../../db/migrate';
import { seedDefaultData } from '../../db/seed';
import { conversations, messages } from '../../db/schema';
import { deleteAllData } from '../service';
import { extractAndStoreFacts } from '../../extraction/pipeline';
import { ensureDiaryForDate } from '../../diary/service';
import { maybeEvaluateRelationship } from '../../relationship/classify';
import { maybeTriggerSummary, runSummaryTask } from '../../memories/lifecycle';
import { evaluateProactive } from '../../proactive/service';
import { createChatResponse, runChatPipeline, type LlmStreamHandle } from '../../chat/service';

const migrationsFolder = path.resolve(import.meta.dirname, '../../../drizzle');
const NOW = '2026-11-19T10:00:00.000Z';
const CONV_ID = 'conv_race';

function createTestDb(): DbHandle {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'aiko-async-writes-'));
  process.env.DATA_DIR = dataDir;
  const handle = createDb(path.join(dataDir, 'agent.sqlite'));
  runMigrations(handle, migrationsFolder);
  seedDefaultData(handle, NOW);
  handle.db
    .insert(conversations)
    .values({
      id: CONV_ID,
      userId: LOCAL_USER_ID,
      agentId: DEFAULT_AGENT_ID,
      title: null,
      lastMessageAt: null,
      isArchived: 0,
      createdAt: NOW,
      updatedAt: NOW,
    })
    .run();
  return handle;
}

function addMessage(
  handle: DbHandle,
  id: string,
  role: 'user' | 'assistant',
  createdAt: string,
  content = `内容 ${id}`,
): void {
  handle.db
    .insert(messages)
    .values({
      id,
      conversationId: CONV_ID,
      agentId: DEFAULT_AGENT_ID,
      userId: LOCAL_USER_ID,
      role,
      content,
      status: 'complete',
      clientMessageId: role === 'user' ? `cm_${id}` : null,
      createdAt,
      updatedAt: createdAt,
    })
    .run();
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function count(handle: DbHandle, table: string): number {
  return (handle.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

function fakeLlm(reply: string): LlmStreamHandle {
  const stream = createUIMessageStream({
    execute: ({ writer }) => {
      writer.write({ type: 'text-start', id: 'fake' });
      writer.write({ type: 'text-delta', id: 'fake', delta: reply });
      writer.write({ type: 'text-end', id: 'fake' });
    },
  });
  return { text: Promise.resolve(reply), toUimessageStream: () => stream as never };
}

async function readSse(response: Response): Promise<string> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  return text;
}

describe('全量删除与后台写入竞态', () => {
  it('删除前开始的抽取任务不会在删除后写入记忆', async () => {
    const handle = createTestDb();
    addMessage(handle, 'msg_fact', 'user', '2026-11-19T09:00:00.000Z', '我在学做饭');
    const gate = deferred<string>();
    const task = extractAndStoreFacts(
      handle,
      {
        owner: { userId: LOCAL_USER_ID, agentId: DEFAULT_AGENT_ID },
        sourceMessageId: 'msg_fact',
        userText: '我在学做饭',
        pad: null,
        now: NOW,
      },
      async () => gate.promise,
    );

    await deleteAllData(handle);
    gate.resolve(JSON.stringify({ facts: [{ type: 'fact', content: '用户在学做饭', confidence: 0.9 }] }));

    await expect(task).resolves.toBe(0);
    expect(count(handle, 'memories')).toBe(0);
  });

  it('日记生成在删除后不会重新落库', async () => {
    const handle = createTestDb();
    const date = '2026-11-18';
    addMessage(handle, 'msg_diary', 'user', `${date}T09:00:00.000Z`, '昨天聊了很多');
    const gate = deferred<string>();
    const task = ensureDiaryForDate(handle, DEFAULT_AGENT_ID, date, NOW, {
      complete: async () => gate.promise,
    });

    await deleteAllData(handle);
    gate.resolve('这是一篇迟到的日记');

    await expect(task).resolves.toMatchObject({
      created: false,
      diaryId: null,
      reason: 'data-reset',
    });
    expect(count(handle, 'diary_entries')).toBe(0);
  });

  it('关系自省在删除后不会重新写入关系维度', async () => {
    const handle = createTestDb();
    for (let index = 0; index < 10; index += 1) {
      addMessage(handle, `msg_rel_${index}`, 'user', `2026-11-19T09:0${index}:00.000Z`);
    }
    const gate = deferred<string>();
    const task = maybeEvaluateRelationship(
      handle,
      DEFAULT_AGENT_ID,
      CONV_ID,
      NOW,
      async () => gate.promise,
    );

    await deleteAllData(handle);
    gate.resolve(
      JSON.stringify({ events: ['deep_share'], impression: '这是一个迟到的印象' }),
    );

    await expect(task).resolves.toMatchObject({
      ran: false,
      events: [],
      skipped: 'data-reset',
    });
    expect(count(handle, 'relationship_dimensions')).toBe(0);
  });

  it('摘要任务在删除后不会写回摘要内容', async () => {
    const handle = createTestDb();
    for (let index = 0; index < 30; index += 1) {
      addMessage(handle, `msg_sum_${index}`, 'user', `2026-11-19T09:${String(index).padStart(2, '0')}:00.000Z`);
    }
    const triggered = maybeTriggerSummary(handle, CONV_ID, DEFAULT_AGENT_ID, NOW);
    expect(triggered.triggered).toBe(true);
    const gate = deferred<string>();
    const task = runSummaryTask(
      handle,
      triggered.summaryId!,
      async () => gate.promise,
      NOW,
    );

    await deleteAllData(handle);
    gate.resolve('这是一段迟到的摘要');

    await expect(task).resolves.toBe('failed');
    expect(count(handle, 'conversation_summaries')).toBe(0);
  });

  it('主动消息生成在删除后不会写入消息或审计记录', async () => {
    const handle = createTestDb();
    handle.sqlite
      .prepare("UPDATE app_settings SET value_json = 'true' WHERE key = 'proactive_enabled'")
      .run();
    addMessage(handle, 'msg_pro', 'user', '2026-11-17T10:00:00.000Z');
    const gate = deferred<string>();
    const task = evaluateProactive(
      handle,
      {
        agentId: DEFAULT_AGENT_ID,
        conversationId: CONV_ID,
        localMinutesOfDay: 20 * 60,
        now: '2026-11-17T12:00:00.000Z',
      },
      async () => gate.promise,
    );

    await deleteAllData(handle);
    gate.resolve('这是一条迟到的主动消息');

    await expect(task).resolves.toMatchObject({ send: false, reason: 'data_reset' });
    expect(count(handle, 'messages')).toBe(0);
    expect(count(handle, 'proactive_messages')).toBe(0);
  });

  it('聊天流在删除结束后不会落库 assistant 回复', async () => {
    const handle = createTestDb();
    const body: ChatRequestBody = {
      agentId: DEFAULT_AGENT_ID,
      conversationId: CONV_ID,
      message: '还在吗',
      clientMessageId: 'cm_chat_race',
    };
    const pipeline = await runChatPipeline(
      handle,
      body,
      NOW,
      () => fakeLlm('迟到的回复'),
      async () => JSON.stringify({ facts: [] }),
      async () => null,
      null,
    );

    await deleteAllData(handle);
    await readSse(createChatResponse(handle, pipeline, NOW));

    expect(count(handle, 'messages')).toBe(0);
  });
});
