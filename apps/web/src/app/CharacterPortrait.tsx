import { useState } from 'react';

/** 立绘图片路径：把图片放到 apps/web/public/portrait.png 即可生效。 */
const PORTRAIT_SRC = '/portrait.png';

/** 占位剪影：抽象的二次元少女侧影（双马尾 + 呆毛 + 星光），纯 SVG 无外部资源。 */
function Silhouette() {
  return (
    <svg viewBox="0 0 160 200" className="w-3/5" aria-hidden>
      <defs>
        <linearGradient id="aiko-silhouette" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ff9ec6" stopOpacity="0.85" />
          <stop offset="0.55" stopColor="#b8a6ff" stopOpacity="0.8" />
          <stop offset="1" stopColor="#7ee9f5" stopOpacity="0.8" />
        </linearGradient>
        <radialGradient id="aiko-glow" cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stopColor="#b8a6ff" stopOpacity="0.45" />
          <stop offset="1" stopColor="#b8a6ff" stopOpacity="0" />
        </radialGradient>
      </defs>
      <ellipse cx="80" cy="98" rx="74" ry="82" fill="url(#aiko-glow)" />
      <ellipse
        cx="30"
        cy="112"
        rx="14"
        ry="34"
        fill="url(#aiko-silhouette)"
        transform="rotate(-14 30 112)"
      />
      <ellipse
        cx="130"
        cy="112"
        rx="14"
        ry="34"
        fill="url(#aiko-silhouette)"
        transform="rotate(14 130 112)"
      />
      <circle cx="80" cy="72" r="34" fill="url(#aiko-silhouette)" />
      <path
        d="M28 200 C28 152 50 130 80 130 C110 130 132 152 132 200 Z"
        fill="url(#aiko-silhouette)"
      />
      <path
        d="M80 38 C76 26 84 16 96 12"
        stroke="url(#aiko-silhouette)"
        strokeWidth="4"
        fill="none"
        strokeLinecap="round"
      />
      <path d="M118 40 l3 7 7 3 -7 3 -3 7 -3 -7 -7 -3 7 -3 Z" fill="#ffd3e6" />
      <path
        d="M36 58 l2.5 5.5 5.5 2.5 -5.5 2.5 -2.5 5.5 -2.5 -5.5 -5.5 -2.5 5.5 -2.5 Z"
        fill="#aef3fb"
      />
    </svg>
  );
}

/**
 * 立绘占位区：优先显示 public/portrait.png；
 * 图片缺失/加载失败时优雅降级为剪影占位 + 摆放提示。
 */
export function CharacterPortrait({ displayName }: { displayName: string }) {
  const [failed, setFailed] = useState(false);

  return (
    <section
      aria-label={`${displayName}的立绘`}
      className="aiko-portrait-frame relative mx-auto w-full max-w-[15rem] overflow-hidden rounded-2xl"
    >
      <div className="aiko-portrait-float relative flex aspect-[3/4] items-center justify-center">
        {failed ? (
          <Silhouette />
        ) : (
          <img
            src={PORTRAIT_SRC}
            alt=""
            onError={() => setFailed(true)}
            className="h-full w-full object-cover"
          />
        )}
        <div className="absolute inset-x-3 bottom-3 flex items-center justify-center gap-1 rounded-full border border-sky-400/40 bg-neutral-950/70 px-3 py-1 text-xs font-semibold text-sky-300 backdrop-blur">
          ✦ {displayName}
        </div>
      </div>
      {failed && (
        <p className="px-4 pb-3 pt-1 text-center text-[11px] leading-5 text-neutral-500">
          立绘占位 · 将图片放到{' '}
          <code className="text-neutral-400">apps/web/public/portrait.png</code> 即可点亮
        </p>
      )}
    </section>
  );
}
