import { useState } from 'react';

type Props = {
  onSend: (text: string) => void;
  onStop?: () => void;
  isBusy: boolean;
};

/**
 * 草稿由本组件独立管理（react-architecture.md §13.2），
 * 提交时通过 onSend(text) 上抛。
 */
export function MessageComposer({ onSend, onStop, isBusy }: Props) {
  const [draft, setDraft] = useState('');

  const send = () => {
    const text = draft.trim();
    if (!text || isBusy) return;
    setDraft('');
    onSend(text);
  };

  return (
    <footer className="flex items-end gap-2">
      <input
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            send();
          }
        }}
        placeholder="试试：我刚才说了什么？（含“409”可测冲突）"
        className="min-w-0 flex-1 rounded-2xl border border-neutral-700 bg-neutral-900/80 px-3 py-2.5 text-base outline-none transition focus:border-sky-500 focus:shadow-[0_0_0_3px_rgb(255_126_182/0.15)] sm:text-sm"
      />
      <button
        type="button"
        onClick={send}
        disabled={!draft.trim() || isBusy}
        className="shrink-0 rounded-2xl bg-sky-700 px-4 py-2.5 text-sm font-medium text-white shadow-[0_0_14px_rgb(255_92_157/0.25)] transition disabled:cursor-not-allowed disabled:opacity-40 hover:bg-sky-600"
      >
        {isBusy ? '生成中…' : '发送'}
      </button>
      {isBusy && onStop && (
        <button
          type="button"
          onClick={onStop}
          className="shrink-0 rounded-2xl bg-neutral-700 px-4 py-2.5 text-sm font-medium hover:bg-neutral-600"
        >
          停止
        </button>
      )}
    </footer>
  );
}