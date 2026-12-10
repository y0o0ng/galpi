// 보드 말고 섞어 쓰는 화면 문법들(Vox·Veritasium 분석, 2026-12-10).
// 같은 문법이 20~30초 넘게 이어지지 않게, 대목마다 바꿔 쓴다.
import React from 'react';
import { AbsoluteFill, Img, interpolate, staticFile } from 'remotion';
import { display, sans, serif } from '../style';
import { mix, r } from './board';

const M = 'media/ep01';
export const DARK = '#17120E';
export const PAPER = '#EDE3CC';
export const AMBER = '#E2A85A';
export const INK = '#2A211B';

/** 꽉 찬 사진. 늘 천천히 움직인다. */
export const FullPhoto: React.FC<{ src: string; f: number; a: number; b: number; z?: [number, number]; x?: [number, number]; origin?: string; filter?: string; pos?: string }> = ({
  src, f, a, b, z = [1.04, 1.12], x = [0, 0], origin = '50% 50%', filter, pos = '50% 50%',
}) => {
  const t = interpolate(f, [a, b], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  return (
    <AbsoluteFill style={{ overflow: 'hidden', background: DARK }}>
      <Img src={staticFile(`${M}/${src}`)} style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: pos, transformOrigin: origin,
        transform: `translateX(${mix(x[0], x[1], t)}px) scale(${mix(z[0], z[1], t)})`, filter }} />
    </AbsoluteFill>
  );
};

/** 사진 위 작은 이름표(인물·장소 소개). */
export const NameTag: React.FC<{ f: number; at: number; out: number; text: string; sub?: string; x: number; y: number }> = ({ f, at, out, text, sub, x, y }) => {
  const p = r(f, at, at + 14) * (1 - r(f, out - 10, out));
  return (
    <div style={{ position: 'absolute', left: x, top: y, opacity: p }}>
      <div style={{ display: 'inline-block', background: 'rgba(237,227,204,0.95)', color: INK, fontFamily: sans, fontWeight: 500, fontSize: 40, letterSpacing: 3, padding: '6px 16px', borderRadius: 10,
        clipPath: `inset(0 ${100 - r(f, at, at + 14) * 100}% 0 0)` }}>{text}</div>
      {sub && <div style={{ marginTop: 6, fontFamily: sans, fontWeight: 500, fontSize: 30, color: '#FFF4E6', textShadow: '0 2px 10px rgba(0,0,0,0.8)', opacity: r(f, at + 10, at + 22) }}>{sub}</div>}
    </div>
  );
};

/** 어두운 바탕 인용 카드. hi에 든 낱말만 호박색으로 짙어진다. */
export const QuoteCard: React.FC<{ f: number; a: number; out: number; words: string[]; hi: number[]; size?: number }> = ({ f, a, out, words, hi, size = 84 }) => {
  const o = r(f, a, a + 12) * (1 - r(f, out - 12, out));
  return (
    <AbsoluteFill style={{ background: DARK, opacity: o, alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ maxWidth: 1400, textAlign: 'center', wordBreak: 'keep-all', fontFamily: serif, fontWeight: 500, fontSize: size, lineHeight: 1.45, color: 'rgba(237,227,204,0.55)' }}>
        {words.map((w, i) => {
          const on = hi.includes(i) ? r(f, a + 30 + i * 4, a + 50 + i * 4) : 0;
          return (
            <span key={i} style={{ color: on ? `rgba(226,168,90,${0.55 + 0.45 * on})` : undefined, fontWeight: on ? 700 : 500,
              opacity: r(f, a + 4 + i * 3, a + 14 + i * 3) }}>{w} </span>
          );
        })}
      </div>
    </AbsoluteFill>
  );
};

/** 사진 속 대상을 따라 그리는 호박색 외곽선(닫힌 경로, 흔들림). */
export const Outline: React.FC<{ f: number; a: number; b: number; d: string; width?: number }> = ({ f, a, b, d, width = 7 }) => (
  <svg width={1920} height={1080} style={{ position: 'absolute', inset: 0 }}>
    <filter id="outlineWob">
      <feTurbulence type="fractalNoise" baseFrequency="0.02" numOctaves={2} seed={Math.floor(f / 3) % 6} />
      <feDisplacementMap in="SourceGraphic" scale={6} />
    </filter>
    <path d={d} fill="none" stroke={AMBER} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" pathLength={1}
      strokeDasharray={`${r(f, a, b)} 1`} filter="url(#outlineWob)" />
  </svg>
);

/** 장 제목 카드(어두운 바탕, 영문 작은 글자 + 큰 한글). */
export const ChapterCard: React.FC<{ f: number; a: number; out: number; kicker: string; title: string }> = ({ f, a, out, kicker, title }) => {
  const o = r(f, a, a + 12) * (1 - r(f, out - 14, out));
  return (
    <AbsoluteFill style={{ background: DARK, opacity: o, alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ fontFamily: display, fontWeight: 700, fontSize: 40, letterSpacing: 18, color: AMBER, opacity: r(f, a + 6, a + 22), paddingLeft: 18 }}>{kicker}</div>
      <div style={{ fontFamily: serif, fontWeight: 700, fontSize: 120, color: PAPER, marginTop: 24, clipPath: `inset(-20% ${100 - r(f, a + 14, a + 44) * 100}% -20% 0)` }}>{title}</div>
      <div style={{ width: 520 * r(f, a + 36, a + 60), height: 3, background: AMBER, marginTop: 34 }} />
    </AbsoluteFill>
  );
};
