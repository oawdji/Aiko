import { PERSONA_ANCHORS, type PersonaEvolvable } from '@aiko/shared';

/** propose 的用户侧 prompt：当前配置快照 + 用户原话。 */
export function buildProposeUserPrompt(requestText: string, current: PersonaEvolvable): string {
  const a = PERSONA_ANCHORS;
  return [
    `当前配置：${a.verbosity.label}=${current.verbosity}, ${a.warmth.label}=${current.warmth}, ${a.humor.label}=${current.humor}, ${a.proactiveQuestions.label}=${current.proactiveQuestions}`,
    `用户请求：${requestText}`,
  ].join('\n');
}