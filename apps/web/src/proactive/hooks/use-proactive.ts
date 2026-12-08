import { useEffect, useRef } from 'react';
import type { ProactiveMessageInfo } from '@aiko/shared';
import { evaluateProactive } from '../api/proactive-api';

type Params = {
  conversationId: string;
  /** 流式回复/会话切换期间暂停触发 */
  isBusy: boolean;
  /** 收到主动消息时由调用方注入聊天流 */
  onMessage: (message: ProactiveMessageInfo) => void;
  /** 主动消息到达时驱动立绘表情态 */
  onPortraitState?: (tag: string | undefined) => void;
};

const POLL_INTERVAL_MS = 10 * 1000; // 每 10 秒评估一次（服务端算 arousal 漂移）
const ATTEMPT_BACKOFF_MS = 30 * 1000; // 被抑制后 30 秒退避
const DISABLED_BACKOFF_MS = 55 * 60000;

/**
 * 主动消息 hook（唤醒度驱动，页面存活期间）：
 * - 每 10 秒 tick 一次 evaluate（服务端算 arousal 漂移），实际调用受 30s 退避限制；
 * - 唤醒度由服务端计算（valence 决定漂移速率，长时间无消息 → arousal 向上漂移）；
 * - 被抑制不补发；disabled 状态低频探测；页面刷新/关闭即停止。
 */
export function useProactive({
  conversationId,
  isBusy,
  onMessage,
  onPortraitState,
}: Params) {
  const lastAttemptRef = useRef(0);
  const busyRef = useRef(isBusy);
  busyRef.current = isBusy;
  const convRef = useRef(conversationId);
  convRef.current = conversationId;
  const onMessageRef = useRef(onMessage);
  onMessageRef.current = onMessage;
  const onPortraitStateRef = useRef(onPortraitState);
  onPortraitStateRef.current = onPortraitState;

  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (busyRef.current) return;
      const now = Date.now();
      if (now - lastAttemptRef.current < ATTEMPT_BACKOFF_MS) return;
      lastAttemptRef.current = now;
      const d = new Date();
      const localMinutesOfDay = d.getHours() * 60 + d.getMinutes();
      void evaluateProactive({ conversationId: convRef.current, localMinutesOfDay })
        .then((r) => {
          if (r.send && r.message) {
            onMessageRef.current(r.message);
            onPortraitStateRef.current?.(r.message.tag);
          } else if (r.reason === 'disabled') {
            lastAttemptRef.current = now + DISABLED_BACKOFF_MS;
          }
        })
        .catch(() => {});
    }, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, []);
}
