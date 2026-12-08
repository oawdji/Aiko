import { getPrompt, renderTemplate } from '../prompts';

/** 主动消息生成指令（追加在人格锚点 + 风格段之后）。 */
export function proactiveInstructions(): string {
  return getPrompt('proactive_instructions');
}

export function buildEmotionCarePrompt(evidence: string): string {
  return renderTemplate('templates_emotion_care', { evidence });
}

export function buildMemoryRecallPrompt(memoryContent: string): string {
  return renderTemplate('templates_memory_recall', { memory: memoryContent });
}

export function buildCuriousPrompt(recentTopicHint: string): string {
  return renderTemplate('templates_curious', { topic: recentTopicHint });
}
