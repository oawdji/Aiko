import type { AppUIMessage } from '../types';

/**
 * 从消息 parts 提取最新的立绘表情状态（服务端流式 data-agent-portrait-state）。
 * 取最后一条携带该 part 的消息里的最后一个状态——过程态 thinking →
 * searching → 最终态按流序到达，最后即当前态。
 */
export function extractPortraitState(messages: AppUIMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const parts = messages[i]?.parts ?? [];
    for (let j = parts.length - 1; j >= 0; j--) {
      const part = parts[j];
      if (part && part.type === 'data-agent-portrait-state') {
        return part.data.state;
      }
    }
  }
  return null;
}
