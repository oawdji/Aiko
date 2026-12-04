import { useEffect, useState, useRef } from 'react';
import { agentStateStore, useAgentStateStore } from '../../shared/stores/agent-state-store';
import { fetchRelationship, resetAgentState } from '../../shared/api/state-api';
import type { RelationshipState } from '@aiko/shared';
import { EmotionBars } from './EmotionBars';

/** 漂移速率 θ（由 valence 决定，与服务端 policy.ts 同公式）。 */
function driftTheta(valence: number, arousal: number): number {
  if (valence <= -0.2 && arousal > 0.1) return Math.LN2 / 0.25; // tense：15min
  if (valence <= -0.2) return Math.LN2 / 0.5; // low：30min
  if (Math.abs(valence) < 0.1 && arousal > 0.3) return Math.LN2 / 0.5; // curious
  if (valence >= 0.1) return Math.LN2 / 0.5; // happy
  return Math.LN2 / 1; // calm/neutral：60min
}

/** 长时间无消息时 arousal 向上漂移（与服务端 policy.ts 同公式）。 */
function driftArousal(arousal: number, valence: number, idleMs: number): number {
  if (idleMs <= 0) return arousal;
  const theta = driftTheta(valence, arousal);
  const dtHours = idleMs / 3_600_000;
  return arousal + (1 - arousal) * (1 - Math.exp(-theta * dtHours));
}

/**
 * 状态面板：只订阅 AgentStateStore（react-architecture.md §12.1），
 * 不接收消息流；支持手动重置回气质基线（写入 manual 事件，可追溯）。
 */
export function StatusPanel({
  agentId,
  conversationId,
}: {
  agentId: string;
  conversationId: string;
}) {
  const latestEvent = useAgentStateStore((s) => s.latestEvent);
  const receivedCount = useAgentStateStore((s) => s.receivedCount);
  const state = useAgentStateStore((s) => s.state);
  const discreteTag = useAgentStateStore((s) => s.discreteTag);
  const [resetArmed, setResetArmed] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const [relationship, setRelationship] = useState<RelationshipState | null>(null);
  const [driftedArousal, setDriftedArousal] = useState(0);
  const lastEventTimeRef = useRef<number | null>(null);

  useEffect(() => {
    fetchRelationship(agentId)
      .then((r) => setRelationship(r))
      .catch(() => setRelationship(null));
  }, [agentId]);

  // 定时刷新漂移 arousal（每 10 秒重算，进度条实时移动）
  useEffect(() => {
    const compute = () => {
      const s = agentStateStore.getState();
      const arousal = s.state?.arousal ?? 0;
      const valence = s.state?.valence ?? 0;
      // 用最新事件时间近似"距用户最后消息的时长"
      const lastMs = s.latestEvent?.createdAt ? Date.parse(s.latestEvent.createdAt) : null;
      const idleMs = lastMs !== null ? Date.now() - lastMs : 0;
      setDriftedArousal(driftArousal(arousal, valence, idleMs));
    };
    compute();
    const timer = window.setInterval(compute, 10_000);
    return () => window.clearInterval(timer);
  }, []);

  const handleReset = () => {
    if (!resetArmed) {
      setResetArmed(true);
      return;
    }
    setResetArmed(false);
    setResetting(true);
    setResetError(null);
    resetAgentState(agentId, conversationId)
      .then((res) => {
        agentStateStore.applyStateEvent(res.event);
      })
      .catch((e) => {
        setResetError(e instanceof Error ? e.message : '重置失败');
      })
      .finally(() => setResetting(false));
  };

  return (
    <div className="rounded-xl border border-neutral-800 bg-neutral-900 p-4">
      <h2 className="mb-3 text-sm font-semibold">Agent 状态</h2>
      <div className="space-y-3 text-xs text-neutral-300">
        {relationship && (
          <p className="text-neutral-400">
            关系：{relationship.stageLabel} · 认识第 {relationship.daysKnown + 1} 天 ·{' '}
            {relationship.totalTurns} 轮对话
          </p>
        )}
        <EmotionBars state={state} />
        {/* 主动对话进度：漂移后 arousal 离阈值（0.5）多远 */}
        <div className="space-y-1">
          <div className="flex items-baseline justify-between">
            <span className="text-neutral-300">主动对话进度</span>
            <span className="font-medium tabular-nums text-amber-400">
              {Math.round(Math.min(100, Math.max(0, driftedArousal / 0.5 * 100)))}%
            </span>
          </div>
          <div className="relative h-2 rounded-full bg-neutral-800">
            {/* 阈值线（arousal=0.5 = 条满 = 触发） */}
            <span
              aria-hidden
              className="absolute inset-y-[-3px] right-0 w-px bg-amber-600"
            />
            {/* 填充：arousal 向 0.5 漂移的进度（满 = 触发） */}
            <span
              aria-hidden
              className="absolute inset-y-0 rounded-full bg-amber-400"
              style={{
                left: 0,
                width: `${Math.min(100, Math.max(0, driftedArousal / 0.5 * 100))}%`,
              }}
            />
          </div>
          <span className="text-[10px] text-neutral-600">
            arousal 随时间向 0.5 漂移，条满（100%）触发主动对话
          </span>
        </div>
        <p>
          tag：<span className="text-emerald-400">{discreteTag}</span>
        </p>
        {latestEvent ? (
          <>
            <p className="text-neutral-400">原因：{latestEvent.reason}</p>
            <p className="text-neutral-500">
              事件计数（含 bootstrap 恢复）：{receivedCount}
            </p>
          </>
        ) : (
          <p className="text-neutral-500">尚未收到状态事件。</p>
        )}
        <div className="flex items-center gap-2 border-t border-neutral-800 pt-2">
          <button
            type="button"
            onClick={handleReset}
            disabled={resetting}
            aria-label={resetArmed ? '确认重置回基线' : '重置情绪回基线'}
            className={
              resetArmed
                ? 'rounded border border-amber-600 bg-amber-950 px-2 py-1 text-amber-300 hover:bg-amber-900 disabled:opacity-50'
                : 'rounded border border-neutral-700 px-2 py-1 text-neutral-400 hover:bg-neutral-800 disabled:opacity-50'
            }
          >
            {resetting ? '重置中…' : resetArmed ? '确认重置？' : '↺ 重置回基线'}
          </button>
          <span className="text-[10px] text-neutral-600">写入 manual 事件，可追溯</span>
        </div>
        {resetError && (
          <p role="alert" className="text-[10px] text-red-400">{resetError}</p>
        )}
      </div>
    </div>
  );
}