import { generateText } from 'ai';
import type { AgentEmotionState } from '@aiko/shared';
import type { DbHandle } from '../db/client';
import { resolveEffectiveLlmSettings } from '../settings/service';
import { getChatModel } from '../llm/provider';
import { getPrompt } from '../prompts';
import type { PromptMessage } from './recent-window';

/**
 * 方案 1：聊天前小调用独立抽取情绪。
 * 与主对话分开调用（max_tokens≈50），不依赖回复内嵌标记，
 * 解决多轮历史无标记时协议被上下文模仿覆盖的问题。
 * 判定与状态解耦：LLM 标签直接作为判定权威；prompt 注入当前累积
 * PAD 状态让模型感知"情绪已经积累到什么程度"（渐进性由模型感知实现）。
 * 任何失败返回 null（不产生事件），不阻断聊天流程。
 */

/** 三维 → 中文情绪描述（供抽取 prompt 注入当前状态）。 */
function describeState(state: AgentEmotionState): string {
  const v = state.valence;
  const a = state.arousal;
  const valenceWord = v <= -0.4 ? '明显低落' : v <= -0.1 ? '有点低落' : v >= 0.4 ? '明显愉快' : v >= 0.1 ? '有点愉快' : '情绪平静';
  const arousalWord = a >= 0.4 ? '很激动' : a >= 0.1 ? '有点激动' : a <= -0.4 ? '很疲惫' : a <= -0.1 ? '有点疲惫' : '平静';
  return `valence ${v.toFixed(2)}（${valenceWord}），arousal ${a.toFixed(2)}（${arousalWord}）`;
}

function buildExtractUserPrompt(
  userMessage: string,
  recent: PromptMessage[],
  current: AgentEmotionState,
): string {
  const context = recent
    .slice(-6)
    .map((m) => `${m.role === 'assistant' ? '助手' : '用户'}: ${m.content}`)
    .join('\n');
  const stateLine =
    `你现在的情绪状态：${describeState(current)}（本条消息前的存量参考——最终判定以你对这条消息的反应为准，尤其当 TA 的情绪与你不同步时）。`;
  return context
    ? `${context}\n${stateLine}用户: ${userMessage}\n\n助手收到"用户: ${userMessage}"后的情绪是：`
    : `${stateLine}用户: ${userMessage}\n\n助手收到这条消息后的情绪是：`;
}

/** 宽松解析：标签|强度|原因；标签或强度非法返回 null。 */
function parseExtractionResponse(text: string): {
  tag: string;
  intensity: number;
  reason: string;
} | null {
  const line = text.trim().split('\n').pop() ?? '';
  const match = /^\s*(happy|calm|curious|neutral|low|tense)\s*\|\s*([1-5])\s*\|\s*(.{0,20})/.exec(line);
  if (!match) return null;
  return { tag: match[1]!, intensity: Number(match[2]!), reason: match[3]?.trim() || '情绪抽取' };
}

/**
 * 独立情绪抽取。返回 null = 本次不产生情绪事件（失败/引擎关/解析失败均降级）。
 */
export async function extractEmotionViaLlm(
  handle: DbHandle,
  userMessage: string,
  recent: PromptMessage[],
  current: AgentEmotionState,
): Promise<{ tag: string; intensity: number; reason: string } | null> {
  const settings = resolveEffectiveLlmSettings(handle);
  if (!settings.apiKey) return null;
  try {
    const { text } = await generateText({
      model: getChatModel({
        baseUrl: settings.baseUrl,
        model: settings.model,
        apiKey: settings.apiKey,
      }),
      system: getPrompt('emotion_extract_system'),
      prompt: buildExtractUserPrompt(userMessage, recent, current),
      maxOutputTokens: 500, // 推理模型（deepseek-flash）会先花 token 在 reasoning_content 上，50 不够导致 content 为空
    });
    return parseExtractionResponse(text);
  } catch {
    return null;
  }
}
