// 컷 부품: 화면을 꽉 채우는 사진 컷, 저해상도 사진을 액자처럼 띄우는 문서 컷, 영상 컷, 인용 카드,
// 그리고 그 위에 얹는 이름표와 손으로 그은 듯한 마커. README "화면 규칙"을 따른다.
import React from 'react';
import { AbsoluteFill, Img, OffthreadVideo, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { C, sans, serif } from '../style';
import { ramp } from './shapes';
import { GRADE, lerpCam, photoLayout, type Cam, type Img as ImgSize, type Win } from './photo';

export type Pic = ImgSize & { src: string };
const FULL: Win = { x: 0, y: 0, w: 1920, h: 1080 };
const FADE = 5; // 컷 사이 짧은 디졸브(프레임)

/** 컷 안에서의 진행도 0~1과 들어오는 디졸브 */
function useShot() {
  const f = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  return { f, t: Math.min(1, f / Math.max(1, durationInFrames - 1)), fadeIn: ramp(f, 0, FADE) };
}

const Vignette: React.FC<{ strength?: number }> = ({ strength = 0.45 }) => (
  <AbsoluteFill style={{ background: `radial-gradient(ellipse at center, rgba(0,0,0,0) 55%, rgba(0,0,0,${strength}) 100%)` }} />
);

export type Overlay = (toScreen: (nx: number, ny: number) => readonly [number, number], f: number) => React.ReactNode;

/** 화면을 꽉 채우는 사진. from→to 카메라로 천천히 움직인다. */
export const PhotoShot: React.FC<{ pic: Pic; from: Cam; to: Cam; dark?: number; overlay?: Overlay }> = ({ pic, from, to, dark = 0, overlay }) => {
  const { f, t, fadeIn } = useShot();
  const lay = photoLayout(FULL, pic, lerpCam(from, to, t));
  return (
    <AbsoluteFill style={{ overflow: 'hidden', opacity: fadeIn, background: '#111' }}>
      <Img src={staticFile(pic.src)} style={{ ...lay.imgStyle, filter: `${GRADE} brightness(${1 - dark})` }} />
      <Vignette />
      {overlay && <svg width={1920} height={1080} style={{ position: 'absolute', inset: 0 }}>{overlay(lay.toScreen, f)}</svg>}
    </AbsoluteFill>
  );
};

/** 해상도가 낮은 사진(라벨 등)을 액자처럼 띄운다. 뒤는 다른 사진을 흐리고 어둡게 깔아 화면을 채운다. */
export const DocumentShot: React.FC<{ pic: Pic; bg: Pic; win: Win; from: Cam; to: Cam; overlay?: Overlay }> = ({ pic, bg, win, from, to, overlay }) => {
  const { f, t, fadeIn } = useShot();
  const back = photoLayout(FULL, bg, { nx: 0.5, ny: 0.5, zoom: 1.05 + 0.03 * t });
  const lay = photoLayout(win, pic, lerpCam(from, to, t));
  return (
    <AbsoluteFill style={{ overflow: 'hidden', opacity: fadeIn, background: '#111' }}>
      <Img src={staticFile(bg.src)} style={{ ...back.imgStyle, filter: `${GRADE} blur(18px) brightness(0.4)` }} />
      <div style={{ position: 'absolute', left: win.x, top: win.y, width: win.w, height: win.h, overflow: 'hidden', boxShadow: '0 30px 80px rgba(0,0,0,0.55)' }}>
        <Img src={staticFile(pic.src)} style={{ ...lay.imgStyle, filter: GRADE }} />
      </div>
      <Vignette strength={0.5} />
      {overlay && <svg width={1920} height={1080} style={{ position: 'absolute', inset: 0 }}>{overlay(lay.toScreen, f)}</svg>}
    </AbsoluteFill>
  );
};

/** 영상 컷: 화면을 덮게 자른다. */
export const VideoShot: React.FC<{ src: string; w: number; h: number; startFrom?: number }> = ({ src, w, h, startFrom = 0 }) => {
  const { fadeIn } = useShot();
  const s = Math.max(1920 / w, 1080 / h);
  return (
    <AbsoluteFill style={{ overflow: 'hidden', opacity: fadeIn, background: '#111' }}>
      <OffthreadVideo src={staticFile(src)} muted startFrom={startFrom}
        style={{ position: 'absolute', width: w * s, height: h * s, left: (1920 - w * s) / 2, top: (1080 - h * s) / 2, maxWidth: 'none', filter: GRADE }} />
      <Vignette />
    </AbsoluteFill>
  );
};

/** 인용 카드: 어두운 바탕에 큰 명조 한 줄. */
export const QuoteCard: React.FC<{ text: string; sub?: string }> = ({ text, sub }) => {
  const { f, fadeIn } = useShot();
  const a = ramp(f, 4, 20);
  return (
    <AbsoluteFill style={{ background: '#1D1A17', opacity: fadeIn, alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ fontFamily: serif, fontWeight: 700, fontSize: 104, color: C.paper, opacity: a, transform: `translateY(${(1 - a) * 12}px)` }}>{text}</div>
      {sub && <div style={{ fontFamily: sans, fontSize: 24, letterSpacing: 4, color: C.amber, marginTop: 28, opacity: a }}>{sub}</div>}
      <Vignette strength={0.6} />
    </AbsoluteFill>
  );
};

/** 이름표: 먹색 띠에 종이색 글자, 앞에 호박색 막대. */
export const Tag: React.FC<{ text: string; note?: string; x?: number; y?: number; delay?: number }> = ({ text, note, x = 90, y = 900, delay = 6 }) => {
  const f = useCurrentFrame();
  const a = ramp(f, delay, delay + 12);
  return (
    <div style={{ position: 'absolute', left: x, top: y, opacity: a, transform: `translateX(${(1 - a) * -16}px)` }}>
      <div style={{ display: 'flex', alignItems: 'stretch' }}>
        <div style={{ width: 8, background: C.amber }} />
        <div style={{ background: 'rgba(29,26,23,0.92)', color: C.paper, fontFamily: sans, fontWeight: 500, fontSize: 30, letterSpacing: 2, padding: '10px 20px' }}>{text}</div>
      </div>
      {note && <div style={{ fontFamily: sans, fontSize: 16, color: 'rgba(238,232,220,0.85)', marginTop: 8, marginLeft: 8, textShadow: '0 1px 6px rgba(0,0,0,0.6)' }}>{note}</div>}
    </div>
  );
};

// ---------- 손으로 그은 듯한 마커 ----------
// 같은 seed면 같은 떨림이 나온다(프레임마다 흔들리지 않게).
const jitter = (seed: number, i: number) => {
  const x = Math.sin(seed * 127.1 + i * 311.7) * 43758.5453;
  return x - Math.floor(x) - 0.5;
};

/** 밑줄: x0→x1, 살짝 휘고 떨린다. */
export function markerLine(x0: number, y: number, x1: number, seed = 1) {
  const n = 10;
  const pts = Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n;
    return `${(x0 + (x1 - x0) * t).toFixed(1)} ${(y + jitter(seed, i) * 4 - Math.sin(t * Math.PI) * 3).toFixed(1)}`;
  });
  return `M ${pts.join(' L ')}`;
}

/** 동그라미: 한 바퀴 조금 넘게 돌고, 반지름이 흔들린다. */
export function markerCircle(cx: number, cy: number, rx: number, ry: number, seed = 1) {
  const n = 40;
  const pts = Array.from({ length: n + 1 }, (_, i) => {
    const a = -Math.PI * 0.75 + (i / n) * Math.PI * 2.15;
    const k = 1 + jitter(seed, i) * 0.06 + (i / n) * 0.05;
    return `${(cx + Math.cos(a) * rx * k).toFixed(1)} ${(cy + Math.sin(a) * ry * k).toFixed(1)}`;
  });
  return `M ${pts.join(' L ')}`;
}

/** 마커 획: progress(0~1)만큼 그려진다. */
export const Marker: React.FC<{ d: string; progress: number; width?: number }> = ({ d, progress, width = 7 }) => (
  <path d={d} fill="none" stroke={C.amber} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" opacity={0.92}
    pathLength={1} strokeDasharray="1" strokeDashoffset={1 - progress} />
);
