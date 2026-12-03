import { desc, eq } from 'drizzle-orm';
import { agents, conversations } from '../db/schema';
import type { DbHandle } from '../db/client';
import { applyStateEvent } from '../chat/service';
import { buildExtraction, computeTag } from '../chat/emotion-llm';
import type { EmotionTag } from '@aiko/shared';
import { computeDisplayState } from '../chat/emotion-decay';
import { buildEmotionPromptLine } from '../chat/emotion-prompt';

/**
 * 阅读 ↔ 情绪闭环的服务端实现（单一实现，聊天与书架插件共用同一套状态数学）：
 * - applyChapterEmotion：读完一章后按章节内容抽取情绪，走与聊天完全相同的状态事件管线
 *   （OU 读时回归 → delta → state_events + agents 快照），source='chapter_finished' 与聊天事件区分。
 * - getEmotionDisplayLine：读时回归后的展示态 + 与聊天逐字相同的情绪行，供批注等 prompt 注入。
 */

export type ApplyChapterEmotionInput = {
  agentId: string;
  tag: EmotionTag;
  /** 抽取强度 1~5；服务端按系数缩放（默认 0.6，克制：读书对情绪的影响弱于聊天）。 */
  intensity: number;
  reason: string;
  coefficient?: number;
};

/** 章节情绪强度系数：读书影响情绪，但弱于一次真实对话。 */
export const CHAPTER_EMOTION_COEFFICIENT = 0.6;

function isEmotionTag(value: unknown): value is EmotionTag {
  return value === 'happy' || value === 'calm' || value === 'curious' || value === 'neutral' || value === 'low' || value === 'tense';
}

/** 校验抽取结果；非法返回 null（不产生事件）。 */
export function parseChapterEmotion(raw: string): { tag: EmotionTag; intensity: number; reason: string } | null {
  const line = raw.trim().split('\n').pop() ?? '';
  const match = /^\s*(happy|calm|curious|neutral|low|tense)\s*\|\s*([1-5])\s*\|\s*(.{0,20})/.exec(line);
  if (!match) return null;
  return {
    tag: match[1] as EmotionTag,
    intensity: Number(match[2]),
    reason: match[3]?.trim() || '读完一章',
  };
}

/**
 * 章节情绪落库。返回状态事件；无可用会话（provenance 落点）时返回 null，不产生事件。
 * 任何异常向上抛，由调用方决定降级（静默）。
 */
export function applyChapterEmotion(
  handle: DbHandle,
  input: ApplyChapterEmotionInput,
): ReturnType<typeof applyStateEvent> | null {
  if (!isEmotionTag(input.tag) || !Number.isFinite(input.intensity)) return null;
  const conversation = handle.db
    .select({ id: conversations.id })
    .from(conversations)
    .where(eq(conversations.agentId, input.agentId))
    .orderBy(desc(conversations.updatedAt))
    .limit(1)
    .get();
  if (!conversation) return null; // 还没聊过天：无会话可挂事件，静默跳过
  const extraction = buildExtraction(
    input.tag,
    Math.min(5, Math.max(1, input.intensity)) * (input.coefficient ?? CHAPTER_EMOTION_COEFFICIENT),
    input.reason,
  );
  return applyStateEvent(handle, {
    agentId: input.agentId,
    conversationId: conversation.id,
    triggerMessageId: null,
    source: 'chapter_finished',
    extraction,
    now: new Date().toISOString(),
  });
}

/** 当前情绪展示行（与聊天注入逐字相同）；读取失败返回空串。 */
export function getEmotionDisplayLine(handle: DbHandle, agentId: string): string {
  try {
    const row = handle.db.select().from(agents).where(eq(agents.id, agentId)).get();
    if (!row) return '';
    const display = computeDisplayState(
      {
        currentValence: row.currentValence,
        currentArousal: row.currentArousal,
        currentDominance: row.currentDominance,
        baselineValence: row.baselineValence,
        baselineArousal: row.baselineArousal,
        baselineDominance: row.baselineDominance,
        decayHalfLifeHours: row.decayHalfLifeHours,
        stateUpdatedAt: row.stateUpdatedAt,
      },
      new Date().toISOString(),
    );
    return buildEmotionPromptLine(display, computeTag(display));
  } catch {
    return '';
  }
}
