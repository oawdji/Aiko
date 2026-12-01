import type { AppUIMessage } from '../types';

const roleLabel: Record<string, string> = {
  user: '你',
  assistant: 'Aiko',
  system: '系统',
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
      <div className="break-words text-sm whitespace-pre-wrap">
        {message.parts.map((part, index) =>
          part.type === 'text' ? <span key={index}>{part.text}</span> : null,
        )}
      </div>
    </div>
  );
}