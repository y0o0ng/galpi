// 보드 방식(종이 한 장 위 인화지 + 카메라 이동)의 공용 부품. 3번 구간에서 처음 만들었다.
import React from 'react';
import { Img, interpolate, staticFile } from 'remotion';
import { loadFont as loadPen } from '@remotion/google-fonts/NanumPenScript';
import { display, sans } from '../style';
import { ease } from './shapes';

export const pen = loadPen('normal', { weights: ['400'] }).fontFamily;
const INK = '#2A211B';
const PAPER = '#EDE3CC';
const M = 'media/ep01';

export const r = (f: number, a: number, b: number) =>
  interpolate(f, [a, b], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: ease });
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;

export type Print = { x: number; y: number; w: number; h: number; rot: number; src: string; pos?: string };

export const Wobble: React.FC<{ id: string; f: number; scale?: number }> = ({ id, f, scale = 4 }) => (
  <filter id={id}>
    <feTurbulence type="fractalNoise" baseFrequency="0.03" numOctaves={2} seed={Math.floor(f / 3) % 6} />
    <feDisplacementMap in="SourceGraphic" scale={scale} />
  </filter>
);

/** 인화지 한 장: 흰 테두리, 그림자, 떨어져 놓이는 움직임. old=true면 오래된 인화지(누런 테·얼룩·세피아). */
export const PrintCard: React.FC<{ p: Print; f: number; drop: number; old?: boolean; children?: React.ReactNode }> = ({ p, f, drop, old, children }) => {
  const t = r(f, drop, drop + 16);
  if (t <= 0) return null;
  const inner = interpolate(f, [drop, drop + 400], [1.08, 1.0], { extrapolateRight: 'clamp' });
  return (
    <div style={{ position: 'absolute', left: p.x - p.w / 2, top: p.y - p.h / 2, width: p.w, height: p.h, opacity: t,
      transform: `rotate(${p.rot + (1 - t) * 4}deg) scale(${mix(1.18, 1, t)})`,
      background: old ? '#E6D6B2' : '#F7F2E6', padding: old ? 22 : 14, boxSizing: 'border-box',
      boxShadow: `0 ${mix(40, 10, t)}px ${mix(60, 24, t)}px rgba(40,22,8,${mix(0.15, 0.4, t)})` }}>
      <div style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden' }}>
        <Img src={staticFile(`${M}/${p.src}`)} style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: p.pos ?? '50% 50%',
          transform: `scale(${inner})`, filter: old ? 'sepia(0.85) contrast(1.05) brightness(0.95)' : undefined }} />
        {old && <Img src={staticFile(`${M}/ai/wash.png`)} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', mixBlendMode: 'multiply', opacity: 0.45 }} />}
        {children}
      </div>
    </div>
  );
};

/** 화면 위 이름표(카메라가 인화지 안에 들어가 있을 때). */
export const Tag: React.FC<{ f: number; at: number; out: number; big: string; small?: string; top?: boolean }> = ({ f, at, out, big, small, top }) => {
  const p = r(f, at, at + 18) * (1 - r(f, out - 12, out));
  return (
    <div style={{ position: 'absolute', left: 130, [top ? 'top' : 'bottom']: top ? 110 : 120, opacity: p, transform: `translateY(${(1 - p) * 16}px)` }}>
      <div style={{ fontFamily: display, fontWeight: 700, fontSize: 92, lineHeight: 1, color: PAPER, letterSpacing: 6, textShadow: '0 6px 30px rgba(0,0,0,0.7)' }}>{big}</div>
      {small && (
        <div style={{ display: 'inline-block', marginTop: 14, padding: '6px 16px', background: 'rgba(237,227,204,0.95)', borderRadius: 10,
          fontFamily: sans, fontWeight: 500, fontSize: 34, color: INK, clipPath: `inset(0 ${100 - r(f, at + 8, at + 26) * 100}% 0 0)` }}>{small}</div>
      )}
    </div>
  );
};

/** 손으로 쓰는 글씨(왼쪽부터 드러난다). */
export const Hand: React.FC<{ x: number; y: number; f: number; a: number; b: number; size: number; color?: string; children: React.ReactNode; rot?: number }> = ({
  x, y, f, a, b, size, color = INK, children, rot = 0,
}) => (
  <div style={{ position: 'absolute', left: x, top: y, fontFamily: pen, fontSize: size, lineHeight: 1, color, whiteSpace: 'nowrap',
    transform: `rotate(${rot}deg)`, clipPath: `inset(-20% ${100 - r(f, a, b) * 100}% -20% -5%)` }}>{children}</div>
);

// 카메라 키: 보드의 어느 점(x, y)을 화면 가운데에 두고 몇 배(s)로 볼지
type Key = { f: number; x: number; y: number; s: number };
export function camera(f: number, keys: Key[]) {
  if (f <= keys[0].f) return keys[0];
  for (let i = 1; i < keys.length; i++) {
    const a = keys[i - 1];
    const b = keys[i];
    if (f <= b.f) {
      const t = r(f, a.f, b.f);
      // 배율은 로그 공간에서 섞어야 줌 속도가 고르다
      return { f, x: mix(a.x, b.x, t), y: mix(a.y, b.y, t), s: Math.exp(mix(Math.log(a.s), Math.log(b.s), t)) };
    }
  }
  return keys[keys.length - 1];
}
