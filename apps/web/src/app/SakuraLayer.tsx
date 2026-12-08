import type { CSSProperties } from 'react';

type Petal = {
  left: string;
  /** 动画延迟（秒），错开花瓣节奏 */
  delay: number;
  /** 单次飘落时长（秒） */
  duration: number;
  /** 花瓣尺寸（px） */
  size: number;
  /** 横向漂移幅度（px），经由 --drift 注入关键帧 */
  drift: number;
};

const PETALS: readonly Petal[] = [
  { left: '4%', delay: 0, duration: 15, size: 11, drift: 46 },
  { left: '16%', delay: 3.5, duration: 18, size: 8, drift: -34 },
  { left: '27%', delay: 8, duration: 13, size: 12, drift: 38 },
  { left: '39%', delay: 1.8, duration: 17, size: 7, drift: -42 },
  { left: '52%', delay: 6, duration: 14, size: 10, drift: 30 },
  { left: '64%', delay: 11, duration: 19, size: 8, drift: -36 },
  { left: '76%', delay: 4.5, duration: 16, size: 12, drift: 44 },
  { left: '89%', delay: 9, duration: 13, size: 9, drift: -30 },
];

/**
 * 全屏樱花粒子层：固定定位在内容层之下（z-[1]，夜空层 body::before 为 z-0）、
 * 内容之上，pointer-events-none 不挡交互；prefers-reduced-motion 时整体隐藏。
 */
export function SakuraLayer() {
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 z-[1] overflow-hidden">
      {PETALS.map((petal, index) => (
        <span
          key={index}
          className="aiko-petal"
          style={
            {
              left: petal.left,
              width: petal.size,
              height: petal.size,
              animationDelay: `${petal.delay}s`,
              animationDuration: `${petal.duration}s`,
              '--drift': `${petal.drift}px`,
            } as CSSProperties
          }
        />
      ))}
    </div>
  );
}
