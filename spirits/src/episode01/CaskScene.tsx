// AI 그림 시험(2026-12-10, 주인 결정: 그림은 AI 이미지, 움직임은 코드): "캐스크를 두 번 쓴다" 구간(대본 줄 3~4).
// 그림마다 잉크 선 층을 따로 뽑아 두고, 선이 먼저 그려진 다음 수채가 번지듯 색이 찬다.
import React from 'react';
import { AbsoluteFill, Audio, Sequence, interpolate, staticFile, useCurrentFrame } from 'remotion';
import { C, sans, serif } from '../style';
import { ease } from '../parts/shapes';
import { LINES } from './timeline';

const W = 1920;
const H = 1080;
const INK = '#2A211B';
const PAPER = '#EDE3CC';
const L = (n: number) => LINES[n - 1];
const S0 = L(3).from - 30;
export const CASK_SCENE_FRAMES = L(4).to + 40 - S0;

const r = (f: number, a: number, b: number) =>
  interpolate(f, [a, b], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: ease });

/**
 * 잉크 선 → 수채 순서로 나타나는 그림. ink·wash는 0~1 진행도.
 * 가림막은 방향 그라디언트에 잡음을 섞어 문턱을 넘긴 곳만 보이게 한다(잡음이 많을수록 번지는 느낌).
 */
export const SketchReveal: React.FC<{ id: string; src: string; ink: string; w: number; h: number; inkP: number; washP: number; seed: number; dir?: 'x' | 'radial' }> = ({
  id, src, ink, w, h, inkP, washP, seed, dir = 'x',
}) => {
  const mask = (name: string, p: number, grad: number, noise: number, freq: number) => {
    const thr = p * (1 + 0.25) ; // 끝에서 다 보이게 살짝 넘긴다
    return (
      <>
        <filter id={`${name}-f`} x="0" y="0" width="100%" height="100%" filterUnits="userSpaceOnUse">
          <feTurbulence type="fractalNoise" baseFrequency={freq} numOctaves={3} seed={seed} result="n" />
          <feColorMatrix in="n" type="saturate" values="0" result="ng" />
          <feComposite in="SourceGraphic" in2="ng" operator="arithmetic" k1={0} k2={grad} k3={noise} k4={0} result="v" />
          <feComponentTransfer in="v">
            <feFuncR type="linear" slope={-14} intercept={14 * thr} />
            <feFuncG type="linear" slope={-14} intercept={14 * thr} />
            <feFuncB type="linear" slope={-14} intercept={14 * thr} />
            <feFuncA type="linear" slope={0} intercept={1} />
          </feComponentTransfer>
        </filter>
        <mask id={name} maskUnits="userSpaceOnUse" x={0} y={0} width={w} height={h}>
          <rect width={w} height={h} fill={`url(#${id}-g)`} filter={`url(#${name}-f)`} />
        </mask>
      </>
    );
  };
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} style={{ overflow: 'visible', display: 'block' }}>
      <defs>
        {dir === 'x' ? (
          <linearGradient id={`${id}-g`} x1="0" x2="1" y1="0" y2="0.3">
            <stop offset="0" stopColor="#000" />
            <stop offset="1" stopColor="#fff" />
          </linearGradient>
        ) : (
          <radialGradient id={`${id}-g`} cx="0.5" cy="0.55" r="0.75">
            <stop offset="0" stopColor="#000" />
            <stop offset="1" stopColor="#fff" />
          </radialGradient>
        )}
        {mask(`${id}-mi`, inkP, 0.75, 0.3, 0.02)}
        {mask(`${id}-mw`, washP, 0.45, 0.65, 0.008)}
      </defs>
      {inkP > 0 && <image href={staticFile(ink)} width={w} height={h} mask={`url(#${id}-mi)`} />}
      {washP > 0 && <image href={staticFile(src)} width={w} height={h} mask={`url(#${id}-mw)`} />}
    </svg>
  );
};

// 붓으로 그은 흐름선(살짝 떨린다)
const Flow: React.FC<{ p: number; f: number }> = ({ p, f }) => {
  if (p <= 0) return null;
  const d = 'M 470 320 C 640 60, 1300 40, 1475 310';
  return (
    <svg width={W} height={H} style={{ position: 'absolute', inset: 0, overflow: 'visible' }}>
      <defs>
        <filter id="flowWobble">
          <feTurbulence type="fractalNoise" baseFrequency="0.03" numOctaves={2} seed={Math.floor(f / 3) % 6} />
          <feDisplacementMap in="SourceGraphic" scale={6} />
        </filter>
      </defs>
      <g filter="url(#flowWobble)">
        <path d={d} pathLength={1} strokeDasharray="1 1" strokeDashoffset={1 - p} fill="none" stroke="#C9822E" strokeWidth={26}
          strokeLinecap="round" opacity={0.55} />
        <path d={d} pathLength={1} strokeDasharray="1 1" strokeDashoffset={1 - p} fill="none" stroke={INK} strokeWidth={5}
          strokeLinecap="round" />
        {p > 0.95 && <path d="M 1428 290 L 1475 310 L 1472 260" fill="none" stroke={INK} strokeWidth={6} strokeLinecap="round" strokeLinejoin="round" />}
      </g>
    </svg>
  );
};

export const CaskScene: React.FC = () => {
  const f = useCurrentFrame();
  const a3 = L(3).from - S0;
  const a4 = L(4).from - S0;

  // 배경 숙성고: 선 → 수채
  const bgInk = r(f, 0, 55);
  const bgWash = r(f, 25, 95);
  // 캐스크 두 개
  const c1Ink = r(f, a3 + 60, a3 + 95);
  const c1Wash = r(f, a3 + 85, a3 + 130);
  const c2Ink = r(f, a3 + 140, a3 + 175);
  const c2Wash = r(f, a3 + 165, a3 + 210);
  const flow = r(f, a4 + 20, a4 + 75);
  const title = r(f, a3 + 35, a3 + 60) * (1 - r(f, a4 - 10, a4 + 10));
  const tags = r(f, a4 + 5, a4 + 30);
  // 캐스크가 나오면 뒤를 눌러 깊이를 만든다
  const back = Math.max(c1Wash * 0.6, 0) + c2Wash * 0.4;
  const push = r(f, 0, CASK_SCENE_FRAMES);
  const pan = r(f, a4, CASK_SCENE_FRAMES);

  return (
    <AbsoluteFill style={{ background: PAPER, overflow: 'hidden' }}>
      {[3, 4].map((n) => (
        <Sequence key={n} from={L(n).from - S0} durationInFrames={L(n).to - L(n).from + 6} layout="none">
          <Audio src={staticFile(L(n).file)} />
        </Sequence>
      ))}

      {/* 숙성고(뒤): 천천히 다가가고, 캐스크가 나오면 흐려지며 물러난다 */}
      <div style={{ position: 'absolute', left: W / 2 - 900, top: H / 2 - 600, width: 1800, height: 1200,
        transform: `scale(${1 + 0.06 * push}) translateX(${-30 * pan}px)`,
        filter: `brightness(${1 - 0.22 * back}) blur(${2.2 * back}px) saturate(${1 - 0.25 * back})` }}>
        <SketchReveal id="wh" src="media/ep01/ai/warehouse.png" ink="media/ep01/ai/warehouse-ink.png" w={1800} h={1200}
          inkP={bgInk} washP={bgWash} seed={4} dir="radial" />
      </div>

      {/* 캐스크(앞): 바닥 그림자 + 그림, 뒤보다 빨리 움직여 시차가 생긴다 */}
      <div style={{ position: 'absolute', inset: 0, transform: `translateX(${-70 * pan}px) scale(${1 + 0.03 * push})` }}>
        <div style={{ position: 'absolute', left: 170, top: 840, width: 640, height: 70, borderRadius: '50%',
          background: 'radial-gradient(closest-side, rgba(40,25,10,0.45), rgba(40,25,10,0))', opacity: c1Wash }} />
        <div style={{ position: 'absolute', left: 150, top: 330, transform: `translateY(${(1 - c1Ink) * 30}px)` }}>
          <SketchReveal id="c1" src="media/ep01/ai/cask-bourbon.png" ink="media/ep01/ai/cask-bourbon-ink.png" w={680} h={531}
            inkP={c1Ink} washP={c1Wash} seed={7} />
        </div>
        <div style={{ position: 'absolute', left: 1080, top: 860, width: 720, height: 80, borderRadius: '50%',
          background: 'radial-gradient(closest-side, rgba(40,25,10,0.45), rgba(40,25,10,0))', opacity: c2Wash }} />
        <div style={{ position: 'absolute', left: 1060, top: 320, transform: `translateY(${(1 - c2Ink) * 30}px)` }}>
          <SketchReveal id="c2" src="media/ep01/ai/cask-sherry.png" ink="media/ep01/ai/cask-sherry-ink.png" w={760} h={571}
            inkP={c2Ink} washP={c2Wash} seed={11} />
        </div>
        <Flow p={flow} f={f} />
        <div style={{ position: 'absolute', left: 300, top: 930, opacity: tags, background: 'rgba(237,227,204,0.94)', padding: '10px 22px', borderRadius: 10, boxShadow: '0 6px 18px rgba(40,25,10,0.25)', fontFamily: sans, fontWeight: 500, fontSize: 40, color: INK }}>
          첫 번째 캐스크 <span style={{ color: C.amber }}>· 버번</span>
        </div>
        <div style={{ position: 'absolute', left: 1250, top: 950, opacity: tags, background: 'rgba(237,227,204,0.94)', padding: '10px 22px', borderRadius: 10, boxShadow: '0 6px 18px rgba(40,25,10,0.25)', fontFamily: sans, fontWeight: 500, fontSize: 40, color: INK }}>
          두 번째 캐스크 <span style={{ color: '#7A2E2E' }}>· 셰리</span>
        </div>
      </div>

      {/* 용어 카드 */}
      <div style={{ position: 'absolute', left: 120, top: 90, opacity: title, transform: `translateY(${(1 - title) * 16}px)`,
        background: 'rgba(237,227,204,0.92)', padding: '22px 34px', borderRadius: 12, boxShadow: '0 10px 30px rgba(40,25,10,0.25)' }}>
        <div style={{ fontFamily: serif, fontWeight: 700, fontSize: 92, color: INK, lineHeight: 1 }}>캐스크</div>
        <div style={{ fontFamily: sans, fontWeight: 400, fontSize: 34, color: C.muted, marginTop: 10 }}>CASK · 위스키를 익히는 나무 통</div>
      </div>

      {/* 종이 결 */}
      <svg width={W} height={H} style={{ position: 'absolute', inset: 0, opacity: 0.18, mixBlendMode: 'multiply' }}>
        <filter id="paperGrain">
          <feTurbulence type="fractalNoise" baseFrequency="0.75" numOctaves={3} seed={5} />
          <feColorMatrix type="saturate" values="0" />
        </filter>
        <rect width={W} height={H} filter="url(#paperGrain)" />
      </svg>
      <AbsoluteFill style={{ boxShadow: 'inset 0 0 220px rgba(40,25,10,0.32)' }} />
    </AbsoluteFill>
  );
};
