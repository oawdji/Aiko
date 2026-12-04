import type { ProactiveConfig } from './config';
import type { AgentEmotionState } from '@aiko/shared';

export type ProactivePolicyInput = {
  config: ProactiveConfig;
  /** 评估时刻的 epoch 毫秒（服务端时钟；DB 时间同为 UTC，间隔比较无时区问题） */
  nowMs: number;
  /** 客户端本地当天的分钟数（0–1439，前端由其本地时钟计算）——免打扰窗口判断 */
  localMinutesOfDay: number;
  /** 用户最后一条消息的 epoch 毫秒（无任何消息时为 null） */
  lastUserMessageAtMs: number | null;
  /** 上一次主动消息的 epoch 毫秒 */
  lastProactiveAtMs: number | null;
  /** 滚动 24h 内已发送的主动消息数 */
  proactiveCount24h: number;
  /** 当前累积 PAD 状态（valence 决定漂移速率，arousal 是漂移起点） */
  currentPad: AgentEmotionState;
};

export type ProactivePolicyReason =
  | 'ok'
  | 'disabled'
  | 'daily_cap'
  | 'cooldown'
  | 'quiet_hours'
  | 'arousal_low';

export type ProactivePolicyResult = {
  allow: boolean;
  reason: ProactivePolicyReason;
};

function parseHHMM(v: string): number | null {
  const m = v.match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** 是否处于免打扰窗口；start === end 视为无窗口。支持跨午夜（如 22:00–08:00）。 */
export function inQuietWindow(minutesOfDay: number, start: string, end: string): boolean {
  const s = parseHHMM(start);
  const e = parseHHMM(end);
  if (s === null || e === null || s === e) return false;
  if (s < e) return minutesOfDay >= s && minutesOfDay < e;
  return minutesOfDay >= s || minutesOfDay < e;
}

/**
 * 唤醒度漂移速率 θ（由当前 valence 决定）：
 * tense（烦躁）→ 快（半衰期 15min）；low（低落）→ 中（30min）；
 * happy/curious → 中（30min）；calm/neutral → 慢（60min）。
 */
function driftTheta(valence: number, arousal: number): number {
  if (valence <= -0.2 && arousal > 0.1) return Math.LN2 / 0.25; // tense：15min 半衰期
  if (valence <= -0.2) return Math.LN2 / 0.5; // low：30min
  if (Math.abs(valence) < 0.1 && arousal > 0.3) return Math.LN2 / 0.5; // curious
  if (valence >= 0.1) return Math.LN2 / 0.5; // happy：想分享
  return Math.LN2 / 1; // calm/neutral：60min
}

/**
 * 长时间无消息时 arousal 向上漂移（OU 式渐近 1）：
 * drifted = arousal + (1 - arousal) × (1 - e^(-θ·Δt)）
 * Δt = 距用户最后消息的时长；θ 由当前情绪决定（不同情绪不同速率）。
 */
export function driftArousal(
  arousal: number,
  valence: number,
  idleMs: number,
): number {
  if (idleMs <= 0) return arousal;
  const theta = driftTheta(valence, arousal);
  const dtHours = idleMs / 3_600_000;
  return arousal + (1 - arousal) * (1 - Math.exp(-theta * dtHours));
}

/**
 * 时机守门员（纯函数，无 IO）：判断此刻是否允许主动发消息。
 * 唤醒度驱动：长时间无消息 → arousal 漂移 → 越过阈值触发。
 * 判定顺序即 reason 优先级：disabled → daily_cap → cooldown → quiet_hours → arousal_low → ok。
 */
export function shouldProactive(input: ProactivePolicyInput): ProactivePolicyResult {
  const { config } = input;
  if (!config.enabled) {
    return { allow: false, reason: 'disabled' };
  }
  if (input.proactiveCount24h >= config.maxPer24h) {
    return { allow: false, reason: 'daily_cap' };
  }
  if (
    input.lastProactiveAtMs !== null &&
    input.nowMs - input.lastProactiveAtMs < config.minIntervalMinutes * 60000
  ) {
    return { allow: false, reason: 'cooldown' };
  }
  if (inQuietWindow(input.localMinutesOfDay, config.quietStart, config.quietEnd)) {
    return { allow: false, reason: 'quiet_hours' };
  }
  // 唤醒度驱动：arousal 随时间向上漂移，越过阈值才触发
  // 无用户消息记录（fresh install）跳过检查——没有"等"的概念
  if (input.lastUserMessageAtMs !== null) {
    const idleMs = input.nowMs - input.lastUserMessageAtMs;
    const driftedArousal = driftArousal(
      input.currentPad.arousal,
      input.currentPad.valence,
      idleMs,
    );
    if (driftedArousal < config.arousalThreshold) {
      return { allow: false, reason: 'arousal_low' };
    }
  }
  return { allow: true, reason: 'ok' };
}
