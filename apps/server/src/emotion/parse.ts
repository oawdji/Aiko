import type { EmotionTag } from '@aiko/shared';

/**
 * 「标签|强度|原因」单行抽取结果解析（聊天抽取与章节情绪共用）。
 * 取最后一行匹配；标签或强度非法返回 null。
 */
export function parseEmotionLine(raw: string): {
  tag: EmotionTag;
  intensity: number;
  reason: string;
} | null {
  const line = raw.trim().split('\n').pop() ?? '';
  const match = /^\s*(happy|calm|curious|neutral|low|tense)\s*\|\s*([1-5])\s*\|\s*(.{0,20})/.exec(line);
  if (!match) return null;
  return {
    tag: match[1] as EmotionTag,
    intensity: Number(match[2]),
    reason: match[3]?.trim() || '情绪抽取',
  };
}