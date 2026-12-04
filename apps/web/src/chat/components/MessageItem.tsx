import type { AppUIMessage } from '../types';

const roleLabel: Record<string, string> = {
  user: '你',
  assistant: 'Aiko',
  system: '系统',
};

/** 工具名 → 中文标签。 */
const toolLabel: Record<string, string> = {
  set_alarm: '闹钟',
  get_current_time: '日期时间',
  calculator: '计算器',
  get_weather: '天气',
  web_search: '搜索',
};

export function MessageItem({ message }: { message: AppUIMessage }) {
  return (
    <div
      className={
        message.role === 'user'
          ? 'aiko-bubble-user aiko-rise ml-auto w-fit max-w-[85%] px-3.5 py-2.5 sm:max-w-[70%]'
          : 'aiko-bubble-aiko aiko-rise mr-auto w-fit max-w-[85%] px-3.5 py-2.5 sm:max-w-[70%]'
      }
    >
      <div
        className={`mb-1 text-[11px] font-medium ${
          message.role === 'user' ? 'text-sky-300' : 'text-amber-300'
        }`}
      >
        {roleLabel[message.role] ?? message.role}
      </div>
      <div className="space-y-2 break-words text-sm">
        {message.parts.map((part, index) => {
          if (part.type === 'text') {
            return <span key={index} className="whitespace-pre-wrap">{part.text}</span>;
          }
          // 工具调用卡片
          if (part.type === 'tool-input-available') {
            const name = (part as { toolName?: string }).toolName ?? '工具';
            return (
              <div
                key={index}
                className="flex items-center gap-1.5 rounded-md border border-amber-700/40 bg-amber-950/30 px-2.5 py-1.5 text-xs text-amber-400"
              >
                <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-amber-500/30 border-t-amber-400" />
                <span>调用 {toolLabel[name] ?? name}…</span>
              </div>
            );
          }
          if (part.type === 'tool-output-available') {
            const name = (part as { toolName?: string }).toolName ?? '工具';
            const output = (part as { output?: string }).output ?? '';
            return (
              <div
                key={index}
                className="rounded-md border border-neutral-700 bg-neutral-800/60 px-2.5 py-1.5 text-xs text-neutral-300"
              >
                <span className="text-amber-400">{toolLabel[name] ?? name} · </span>
                <span className="whitespace-pre-wrap">{output}</span>
              </div>
            );
          }
          return null;
        })}
      </div>
    </div>
  );
}
