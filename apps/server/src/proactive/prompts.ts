import { PERSONA_ANCHORS, type PersonaEvolvable } from '@aiko/shared';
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

/** 风格段渲染所需的最小说明（供 service 组装 system 时引用，保持词表一致）。 */
export function styleHint(e: PersonaEvolvable): string {
  return renderTemplate('templates_style_hint', {
    warmth: e.warmth,
    humor: e.humor,
    verbosity: e.verbosity,
    verbosity_label: PERSONA_ANCHORS.verbosity.values[e.verbosity],
  });
}
