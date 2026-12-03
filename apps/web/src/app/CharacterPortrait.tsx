/**
 * 像素小表情（32×32 高清版，眼 + 嘴，无脸轮廓/腮红）：
 * - 单色樱粉 #ff9ec6，32×32：5×5~6×6 大圆眼（OvO）+ 小嘴 + 情绪符号；
 * - 表情随情绪标签（currentTag）切换：happy/calm/curious/low/tense/neutral；
 * - 眨眼：闭眼横线帧（同位置塌缩），闭眼 ~180ms；
 * - 网格由生成器程序化绘制（保证 32 列行长），无头像身体/图片/徽章；
 *   盒子保留渐变描边框 + 漂浮动画。
 */

import { useEffect, useState } from 'react';

/** 单色：全部像素一律樱粉。 */
const PINK = '#ff9ec6';

const SIZE = 32;

type EyeStyle = 'round' | 'arc' | 'flat' | 'droop';
type MouthStyle = 'small' | 'smile' | 'flat' | 'o';

/** 双眼区域：左眼 x=6-12，右眼 x=20-26（间距 7px），行 10-16。 */
const EYE_Y = 10;
const EYE_H = 7;
const LEFT_X = 6;
const RIGHT_X = 20;

function blankGrid(): string[] {
  return Array.from({ length: SIZE }, () => '.'.repeat(SIZE));
}

function setPixel(grid: string[], x: number, y: number, ch = 'D'): void {
  if (x < 0 || x >= SIZE || y < 0 || y >= SIZE) return;
  const row = grid[y]!.split('');
  row[x] = ch;
  grid[y] = row.join('');
}

function fillRect(grid: string[], x0: number, y0: number, w: number, h: number): void {
  for (let y = y0; y < y0 + h; y += 1) {
    for (let x = x0; x < x0 + w; x += 1) {
      setPixel(grid, x, y);
    }
  }
}

/** 画双眼（open=true 睁眼 / false 闭眼横线）。实心方形眼，无圆角。 */
function drawEyes(grid: string[], style: EyeStyle, open: boolean): void {
  for (const x of [LEFT_X, RIGHT_X]) {
    if (!open) {
      // 闭眼：1×7 横线（眼中心行），位置与睁眼一致
      fillRect(grid, x, EYE_Y + 3, 7, 1);
      continue;
    }
    if (style === 'round' || style === 'droop') {
      fillRect(grid, x, EYE_Y + (style === 'droop' ? 1 : 0), 7, 7);
    } else if (style === 'arc') {
      // 弯月眼 ^ ^：顶行收窄 5、第二行收窄 3
      fillRect(grid, x + 1, EYE_Y, 5, 1);
      fillRect(grid, x + 2, EYE_Y + 1, 3, 1);
      fillRect(grid, x, EYE_Y + 2, 7, EYE_H - 2);
    } else {
      // flat 细长眼：7×3
      fillRect(grid, x, EYE_Y + 2, 7, 3);
    }
  }
}

/** 画嘴（居中，行 ~22）。 */
function drawMouth(grid: string[], style: MouthStyle): void {
  if (style === 'small') fillRect(grid, 14, 22, 4, 1); // 平嘴（4×1 横线）
  else if (style === 'smile') fillRect(grid, 12, 22, 8, 1);
  else if (style === 'flat') fillRect(grid, 13, 22, 6, 1);
  else fillRect(grid, 14, 21, 3, 3); // o 嘴（3×3 小圆）
}

/** 情绪符号（其余透明）。 */
function drawSymbol(grid: string[], kind: 'star' | 'sweat' | 'tear'): void {
  if (kind === 'star') {
    // 右上星光（3×3 菱形）
    fillRect(grid, 27, 3, 1, 1);
    fillRect(grid, 26, 4, 3, 1);
    fillRect(grid, 27, 5, 1, 1);
  } else if (kind === 'sweat') {
    // 右上汗滴
    fillRect(grid, 27, 3, 2, 3);
  } else {
    // 左眼下方泪滴
    fillRect(grid, 8, 18, 2, 3);
  }
}

type ExpressionSpec = {
  eyes: EyeStyle;
  mouth: MouthStyle;
  symbol?: 'star' | 'sweat' | 'tear';
};

const SPECS: Record<string, ExpressionSpec> = {
  neutral: { eyes: 'round', mouth: 'small' },
  happy: { eyes: 'arc', mouth: 'smile' },
  calm: { eyes: 'flat', mouth: 'small' },
  curious: { eyes: 'round', mouth: 'o', symbol: 'star' },
  low: { eyes: 'droop', mouth: 'flat', symbol: 'tear' },
  tense: { eyes: 'flat', mouth: 'flat', symbol: 'sweat' },
};

/** 按情绪 + 睁/闭眼生成 32×32 网格。 */
function makeGrid(mood: string, open: boolean): string[] {
  const spec = SPECS[mood] ?? SPECS.neutral!;
  const grid = blankGrid();
  drawEyes(grid, spec.eyes, open);
  drawMouth(grid, spec.mouth);
  if (spec.symbol && open) drawSymbol(grid, spec.symbol);
  return grid;
}

function PixelGrid({ grid }: { grid: string[] }) {
  return (
    <svg
      viewBox={`0 0 ${SIZE} ${SIZE}`}
      className="h-full w-full"
      shapeRendering="crispEdges"
      aria-hidden
    >
      {grid.flatMap((row, y) =>
        [...row].map((ch, x) => {
          if (ch === '.') return null;
          return <rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} fill={PINK} />;
        }),
      )}
    </svg>
  );
}

export function CharacterPortrait({ mood = 'neutral' }: { mood?: string }) {
  const [blink, setBlink] = useState(false);

  useEffect(() => {
    // 眨眼：闭眼 ~180ms，睁眼 ~3.5s
    let timer: ReturnType<typeof setTimeout>;
    const cycle = () => {
      setBlink(true);
      timer = setTimeout(() => {
        setBlink(false);
        timer = setTimeout(cycle, 3500);
      }, 180);
    };
    timer = setTimeout(cycle, 3500);
    return () => clearTimeout(timer);
  }, []);

  const grid = makeGrid(mood, !blink);

  return (
    <section
      aria-label="Aiko 的像素表情"
      className="aiko-portrait-frame relative mx-auto w-full shrink-0 max-w-[9rem] sm:max-w-[11rem] overflow-hidden rounded-2xl"
    >
      <div className="aiko-portrait-float relative flex aspect-[3/4] items-center justify-center">
        <div className="h-[64%] w-[64%]">
          <PixelGrid grid={grid} />
        </div>
      </div>
    </section>
  );
}
