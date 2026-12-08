import type { UIMessage } from 'ai';

export type PromptMessage = {
  role: 'user' | 'assistant';
  content: string;
};

export const DEFAULT_MAX_CONTEXT_MESSAGES = 30;

function textOf(message: UIMessage): string {
  return message.parts
    .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
    .map((part) => part.text)
    .join('');
}

/**
 * 近期窗口提取（Phase 0 遗留原型）：
 * 从前端 transport 携带的历史消息中提取 user/assistant 文本，
 * 只保留最近 maxContextMessages 条。**仅 dev/mock-chat 与测试使用**——
 * 生产路径是 chat/service.ts 的 loadRecentWindow（数据库查询）。
 */
export function toPromptWindow(
  messages: UIMessage[],
  maxContextMessages: number = DEFAULT_MAX_CONTEXT_MESSAGES,
): PromptMessage[] {
  return messages
    .filter(
      (m): m is UIMessage & { role: 'user' | 'assistant' } =>
        m.role === 'user' || m.role === 'assistant',
    )
    .map((m) => ({ role: m.role, content: textOf(m) }))
    .filter((m) => m.content.trim().length > 0)
    .slice(-maxContextMessages);
}