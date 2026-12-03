/**
 * 颜文字球球（直接使用作者引擎 @aora-bot/engine，kaomoji/plain 画风）：
 * - dot 角色 + kaomoji 画风（纯颜文字，无气泡）+ 樱粉 ink 覆盖；
 * - 弹簧物理 / 眨眼 / 呼吸 / 注视全由引擎驱动（作者同款"灵动"来源）；
 * - 表情随情绪标签（currentTag）映射到引擎状态；底部测试按钮手动覆盖；
 * - 盒子保留渐变描边框 + 漂浮动画。
 */

import { useEffect, useRef, useState } from 'react';
import {
  createCharacter,
  type CharacterController,
  type CharacterState,
} from '@aora-bot/engine';

/** 我们的情绪标签 → 作者引擎状态。 */
const STATE_BY_MOOD: Record<string, CharacterState> = {
  neutral: 'idle',
  happy: 'happy',
  calm: 'humming',
  curious: 'curious',
  low: 'sad',
  tense: 'alerting',
};

/** 测试按钮顺序（与情绪标签一致）。 */
const TEST_MOODS = ['neutral', 'happy', 'calm', 'curious', 'low', 'tense'];

export function CharacterPortrait({ mood = 'neutral' }: { mood?: string }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<CharacterController | null>(null);
  // 测试按钮：override 手动覆盖情绪（null = 恢复跟随 currentTag）
  const [override, setOverride] = useState<string | null>(null);

  // 挂载引擎角色（自带 rAF 弹簧循环）
  useEffect(() => {
    if (!hostRef.current) return;
    const controller = createCharacter(hostRef.current, {
      shape: 'circle', // 球球（dot 角色的形状）
      style: 'kaomoji',
      variant: 'plain',
      ink: { flat: '#ff9ec6' }, // 樱粉
      state: STATE_BY_MOOD[mood] ?? 'idle',
      autoPause: true, // 页面隐藏/视口外自动停帧
    });
    controllerRef.current = controller;
    return () => {
      controller.destroy();
      controllerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 情绪（手动覆盖优先）变化时切引擎状态
  const effectiveMood = override ?? mood;
  useEffect(() => {
    controllerRef.current?.update({ state: STATE_BY_MOOD[effectiveMood] ?? 'idle' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveMood]);

  return (
    <section
      aria-label="Aiko 的颜文字球球"
      className="aiko-portrait-frame relative mx-auto w-full shrink-0 max-w-[11rem] sm:max-w-[13rem] overflow-hidden rounded-2xl"
    >
      <div className="aiko-portrait-float relative flex aspect-[3/4] items-center justify-center px-2">
        <div ref={hostRef} className="h-full w-full" />
      </div>
      {/* 测试按钮（不影响正常情绪驱动逻辑） */}
      <div className="flex flex-wrap justify-center gap-1 border-t border-neutral-800 px-2 pb-2 pt-1.5">
        {TEST_MOODS.map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => setOverride(key)}
            aria-label={`测试情绪 ${key}`}
            className={`rounded px-1.5 py-0.5 text-[10px] ${
              override === key ? 'bg-sky-600 text-white' : 'bg-neutral-800 text-neutral-400 hover:bg-neutral-700'
            }`}
          >
            {key}
          </button>
        ))}
        <button
          type="button"
          onClick={() => setOverride(null)}
          aria-label="恢复自动"
          className={`rounded px-1.5 py-0.5 text-[10px] ${
            override === null ? 'bg-sky-600 text-white' : 'bg-neutral-800 text-neutral-400 hover:bg-neutral-700'
          }`}
        >
          自动
        </button>
      </div>
    </section>
  );
}
