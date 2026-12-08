/**
 * 万圣节猫猫（按作者用法驱动 @aora-bot/engine）：
 * - 安装万圣节主题 + ascii/ansi 画风 + cute 点眼脸（眼+嘴）；
 * - 角色：Coal / 煤球（作者万圣节系列的 nightcat 形状——圆滚滚小黑猫，
 *   尖耳朵，身后竖尾巴），ink 用 rgb(62, 56, 116)；
 * - ascii 系列每帧把角色光栅化成字符网格（明暗映射字符），脸部是像素画，
 *   眼睛/嘴会随状态 morph 变形；cols+braille 提高符号密度（作者示例同款）；
 *   入场特效（entryEffects）与 antics 小动作照常；
 * - 注意：--aora-eye / --aora-rim 的樱粉覆盖对 ascii 与 vector 渲染器均有效
 *   （两套渲染器都读 var(--aora-eye) CSS 变量），眼睛/嘴随状态 morph；
 * - 表情状态优先级：服务端流驱动（thinking/searching/最终态）> 情绪标签。
 */

import { useEffect, useRef, type CSSProperties } from 'react';
import {
  createCharacter,
  installTheme,
  isCharacterState,
  type CharacterController,
  type CharacterState,
} from '@aora-bot/engine';
import { HALLOWEEN } from '@aora-bot/engine/themes/halloween';

// 万圣节主题（含煤球 nightcat 等角色形状）安装一次，主题形状才能注册。
installTheme(HALLOWEEN);

/** 我们的情绪标签 → 作者引擎状态（与 ChatView 主动消息标签映射共用同源）。 */
export const STATE_BY_MOOD: Record<string, CharacterState> = {
  neutral: 'idle',
  happy: 'happy',
  calm: 'humming',
  curious: 'curious',
  low: 'sad',
  tense: 'alerting',
};

/** 樱粉（眼睛颜色覆盖；ascii 渲染器眼睛走 var(--aora-eye) CSS 变量）。 */
const SAKURA = '#ff9ec6';

export function CharacterPortrait({
  mood = 'neutral',
  state,
}: {
  mood?: string;
  /** 服务端流驱动的引擎状态（thinking/searching/最终态）。 */
  state?: string | null;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<CharacterController | null>(null);

  // 挂载引擎角色（自带 rAF 弹簧循环）
  useEffect(() => {
    if (!hostRef.current) return;
    const controller = createCharacter(hostRef.current, {
      shape: 'nightcat', // 煤球 Coal（作者万圣节系列的黑猫）
      style: 'ascii', // ASCII 系列：每帧光栅化→字符网格（ANSI 24-bit 色）
      variant: 'ansi', // ANSI 彩色（作者 ascii 系列默认 variant）
      styleOptions: { cols: 40, charset: 'braille' }, // 提高符号密度（作者示例同款：braille 2×4 子格合成一字符，密度翻倍）
      ink: { flat: 'rgb(62, 56, 116)' }, // 猫猫身体色
      face: 'cute', // 作者默认脸（DEFAULT_FACE）：点眼 + 嘴，无鼻子
      state: STATE_BY_MOOD[mood] ?? 'idle',
      autoPause: true, // 页面隐藏/视口外自动停帧
      entryEffects: true, // 作者默认：状态切换的入场特效（旋转/弹跳/彩纸）
      antics: true, // 无人时偶尔小跳/自转（idle/happy/proud）——"灵动"来源
    });
    controllerRef.current = controller;
    return () => {
      controller.destroy();
      controllerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 状态变化（服务端流 state 优先，其次情绪标签）时切引擎状态
  const effectiveState = state ?? STATE_BY_MOOD[mood] ?? 'idle';
  useEffect(() => {
    controllerRef.current?.update({
      state: isCharacterState(effectiveState) ? effectiveState : ('idle' as CharacterState),
    });
  }, [effectiveState]);

  return (
    <section
      aria-label="Aiko 的万圣节猫猫"
      className="aiko-portrait-frame relative mx-auto w-full shrink-0 max-w-[14rem] sm:max-w-[16rem] overflow-hidden rounded-2xl"
    >
      <div className="aiko-portrait-float relative flex h-[9rem] items-center justify-center overflow-hidden px-2 sm:h-[10.8rem]">
        {/* ascii 渲染器眼睛颜色走 var(--aora-eye) CSS 变量（源码确认：eyeToken(FEATURE_TOKEN) = var(--aora-eye, ...)） */}
        <div
          ref={hostRef}
          className="w-full"
          style={{ '--aora-eye': SAKURA } as CSSProperties}
        />
      </div>
    </section>
  );
}
