// 1. 도입 앞 20초(줄 0~2) 시험 v2: 컷 없이 이어지는 모션그래픽, 화면을 채우는 층 구성.
// 바탕: 따뜻한 먹색 + 숙성고 사진을 흐리게 + 아주 옅은 대형 숫자. 주인공(병, 캐스크)은 화면 높이의 70~90%.
import React, { useMemo } from 'react';
import { AbsoluteFill, Img, interpolate, staticFile, useCurrentFrame } from 'remotion';
// @ts-expect-error flubber에는 타입 정의가 없다.
import { interpolate as morph } from 'flubber';
import { C, display, sans, serif } from '../style';
import { caskDetail, caskOutline, ramp } from '../parts/shapes';
import { GRADE } from '../parts/photo';
import type { Line } from './timeline';

// 곧게 세운 병(802×2276). 라벨 위치는 병 사진 기준 비율(격자로 잼).
const B = { w: 802, h: 2276, dispH: 1000, cx: 640, top: 40 };
const BS = B.dispH / B.h;
const BW = B.w * BS;
const at01 = (nx: number, ny: number) => ({ x: B.cx - BW / 2 + nx * BW, y: B.top + ny * B.dispH });
const WORD = at01(0.54, 0.703);
const EST = at01(0.9, 0.555);
const AGED = at01(0.52, 0.76);

// DOUBLEWOOD(170px Playfair)을 가운데 놓을 때 낱말 중심(렌더로 확인해 맞춘다)
// 갈라진 장면에서 잰 폭: DOUBLE ≈ 720, WOOD ≈ 570(합 1290)
const DOUBLE_C = 960 - 645 + 360;
const WOOD_C = 960 - 645 + 720 + 285;
const WORD_Y = 470; // 글자 윗선
const DOUBLE_AT = 520; // 갈라진 DOUBLE 중심
const CASK_W = 380;
const CASK_H = 520;
const WOOD_AT = { cx: WOOD_C, cy: 560 };
const CASK_A = { cx: 700, cy: 560 };
const CASK_B = { cx: 1220, cy: 560 };

const rectPath = (cx: number, cy: number, w: number, h: number) =>
  `M ${cx - w / 2} ${cy - h / 2} L ${cx + w / 2} ${cy - h / 2} L ${cx + w / 2} ${cy + h / 2} L ${cx - w / 2} ${cy + h / 2} Z`;

const Leader: React.FC<{ from: { x: number; y: number }; to: { x: number; y: number }; a: number }> = ({ from, to, a }) => (
  <g opacity={a}>
    <circle cx={from.x} cy={from.y} r={6} fill={C.glow} />
    <path d={`M ${from.x} ${from.y} L ${from.x + (to.x - from.x) * 0.35} ${to.y} L ${to.x} ${to.y}`} fill="none" stroke={C.glow} strokeWidth={2}
      pathLength={1} strokeDasharray="1" strokeDashoffset={1 - a} />
  </g>
);

export const IntroMotion: React.FC<{ lines: Line[] }> = ({ lines }) => {
  const f = useCurrentFrame();
  const at = (i: number) => lines[i].from;
  const total = lines[2].to;

  // 바탕 층(전체 구간 천천히)
  const drift = f / total;

  // 줄 0
  const bottleIn = ramp(f, 0, 28);
  const kicker = ramp(f, at(0) + 15, at(0) + 35);
  const big = ramp(f, at(0) + 90, at(0) + 120);
  const source = ramp(f, at(0) + 125, at(0) + 145);
  const call1 = ramp(f, at(0) + 150, at(0) + 175);
  const call2 = ramp(f, at(0) + 170, at(0) + 195);
  const rightOut = ramp(f, at(1) - 12, at(1) + 8);

  // 줄 1: 라벨로 다가가고 DOUBLEWOOD가 떨어져 나온다
  const zoom = ramp(f, at(1), at(1) + 70);
  const lift = ramp(f, at(1) + 62, at(1) + 100);
  const bottleBack = ramp(f, at(1) + 70, at(1) + 110);
  const camScale = 1 + 1.4 * zoom;
  const camX = interpolate(zoom, [0, 1], [960, WORD.x]);
  const camY = interpolate(zoom, [0, 1], [540, WORD.y]);
  const camera = `translate(960px, 540px) scale(${camScale}) translate(${-camX}px, ${-camY}px)`;
  const bgScale = 1.05 + 0.12 * zoom + 0.04 * drift; // 바탕은 카메라보다 느리게

  // 줄 2
  const split = ramp(f, at(2) + 70, at(2) + 100);
  const twice = ramp(f, at(2) + 90, at(2) + 110);
  const toCask = ramp(f, at(2) + 145, at(2) + 185);
  const dup = ramp(f, at(2) + 200, at(2) + 235);
  const fill1 = ramp(f, at(2) + 215, at(2) + 250);
  const fill2 = ramp(f, at(2) + 235, at(2) + 270);

  const caskMorph = useMemo(
    () => morph(rectPath(WOOD_AT.cx, WOOD_AT.cy, 470, 150), caskOutline(WOOD_AT.cx, WOOD_AT.cy, CASK_W, CASK_H), { maxSegmentLength: 4 }) as (t: number) => string,
    [],
  );

  const wordSize = interpolate(lift, [0, 1], [64, 170]);
  const k = wordSize / 170;
  const doubleCx = interpolate(split, [0, 1], [960 + (DOUBLE_C - 960) * k, DOUBLE_AT]);
  const woodCx = 960 + (WOOD_C - 960) * k;
  const wordTop = interpolate(lift, [0, 1], [560, WORD_Y]);

  const c1 = { cx: interpolate(dup, [0, 1], [WOOD_AT.cx, CASK_A.cx]), cy: WOOD_AT.cy };
  const c2 = { cx: interpolate(dup, [0, 1], [WOOD_AT.cx, CASK_B.cx]), cy: WOOD_AT.cy };

  const Cask: React.FC<{ c: { cx: number; cy: number }; fill: number; photo: string; id: string; n: string; show: number }> = ({ c, fill, photo, id, n, show }) => {
    const outline = caskOutline(c.cx, c.cy, CASK_W, CASK_H);
    const { hoops, staves } = caskDetail(c.cx, c.cy, CASK_W, CASK_H);
    const top = c.cy + CASK_H / 2 - fill * CASK_H;
    return (
      <g opacity={show}>
        <defs>
          <clipPath id={`clip-${id}`}><path d={outline} /></clipPath>
          <clipPath id={`rise-${id}`}><rect x={c.cx - CASK_W} y={top} width={CASK_W * 2} height={CASK_H} /></clipPath>
        </defs>
        <path d={outline} fill="#3A2C22" />
        <g clipPath={`url(#clip-${id})`}>
          <g clipPath={`url(#rise-${id})`}>
            <image href={staticFile(photo)} x={c.cx - CASK_W * 0.66} y={c.cy - CASK_H / 2} width={CASK_W * 1.32} height={CASK_H} preserveAspectRatio="xMidYMid slice" style={{ filter: GRADE }} />
          </g>
        </g>
        {staves.map((d, i) => <path key={`s${i}`} d={d} fill="none" stroke="#000" strokeOpacity={0.35} strokeWidth={1.6} />)}
        {hoops.map((d, i) => <path key={`h${i}`} d={d} fill="none" stroke="#1A1410" strokeWidth={7} strokeOpacity={0.9} />)}
        <path d={outline} fill="none" stroke={C.glow} strokeOpacity={0.6} strokeWidth={2.4} />
        <g opacity={fill}>
          <circle cx={c.cx} cy={c.cy - CASK_H / 2 - 50} r={28} fill={C.amber} />
          <text x={c.cx} y={c.cy - CASK_H / 2 - 40} textAnchor="middle" fontFamily={display} fontWeight={700} fontSize={30} fill={C.paper}>{n}</text>
        </g>
      </g>
    );
  };

  return (
    <AbsoluteFill style={{ background: `linear-gradient(160deg, ${C.night2}, ${C.night})`, overflow: 'hidden' }}>
      {/* 바탕 층 1: 숙성고 사진을 흐리고 어둡게 */}
      <Img src={staticFile('media/ep01/sherry-bodega.jpg')} style={{ position: 'absolute', left: -80, top: -60, width: 2080, height: 1200, objectFit: 'cover', opacity: 0.22, filter: 'blur(14px) saturate(0.6) brightness(0.7)', transform: `scale(${bgScale}) translateX(${-30 * drift}px)` }} />
      {/* 바탕 층 2: 병 뒤 빛 */}
      <AbsoluteFill style={{ background: `radial-gradient(circle at ${B.cx}px 520px, rgba(224,162,74,${0.32 * bottleIn * (1 - bottleBack * 0.7)}) 0%, rgba(224,162,74,0) 42%)` }} />
      {/* 바탕 층 3: 아주 옅은 대형 숫자 12 */}
      <div style={{ position: 'absolute', right: -60 + 40 * drift, top: -200, fontFamily: display, fontWeight: 700, fontSize: 1350, lineHeight: 1, color: 'transparent', WebkitTextStroke: `3px rgba(238,232,220,${0.07 * (1 - split)})` }}>12</div>

      {/* 주인공: 병(카메라가 움직이는 층) */}
      <AbsoluteFill style={{ transform: camera, transformOrigin: '0 0' }}>
        <Img src={staticFile('media/ep01/bottle-cutout.png')} style={{
          position: 'absolute', left: B.cx - BW / 2, top: B.top + (1 - bottleIn) * 70, height: B.dispH,
          opacity: bottleIn * (1 - 0.75 * bottleBack), filter: `${GRADE} drop-shadow(0 40px 40px rgba(0,0,0,0.55)) blur(${bottleBack * 7}px)`,
        }} />
      </AbsoluteFill>

      {/* 오른쪽: 판매 1위 + 라벨 정보 블록 */}
      <div style={{ position: 'absolute', left: 1040, top: 150, opacity: 1 - rightOut }}>
        <div style={{ fontFamily: sans, fontWeight: 500, fontSize: 26, letterSpacing: 8, color: C.glow, opacity: kicker, transform: `translateY(${(1 - kicker) * 10}px)` }}>2026 · 가을</div>
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 22, marginTop: 6, opacity: big }}>
          <div style={{ fontFamily: serif, fontWeight: 700, fontSize: 72, color: C.paper, paddingBottom: 60 }}>판매</div>
          <div style={{ fontFamily: display, fontWeight: 700, fontSize: 400, lineHeight: 1, color: C.glow, transform: `scale(${0.85 + 0.15 * big})`, transformOrigin: 'bottom left' }}>1</div>
          <div style={{ fontFamily: serif, fontWeight: 700, fontSize: 72, color: C.paper, paddingBottom: 60 }}>위</div>
        </div>
        <div style={{ fontFamily: sans, fontSize: 20, color: 'rgba(238,232,220,0.6)', marginTop: 10, opacity: source }}>한 온라인 주류 판매처 기준 · 2026.8.19–11.17</div>
      </div>
      <svg width={1920} height={1080} style={{ position: 'absolute', inset: 0, opacity: 1 - rightOut }}>
        <Leader from={EST} to={{ x: 1040, y: 760 }} a={call1} />
        <Leader from={AGED} to={{ x: 1040, y: 880 }} a={call2} />
      </svg>
      {[
        { y: 760, a: call1, k: 'EST. 1892', v: '1892년 세워진 증류소' },
        { y: 880, a: call2, k: 'AGED 12 YEARS', v: '12년 숙성' },
      ].map((r) => (
        <div key={r.k} style={{ position: 'absolute', left: 1060, top: r.y - 44, opacity: r.a * (1 - rightOut), transform: `translateX(${(1 - r.a) * 14}px)` }}>
          <div style={{ fontFamily: sans, fontSize: 18, letterSpacing: 4, color: 'rgba(238,232,220,0.55)' }}>{r.k}</div>
          <div style={{ fontFamily: serif, fontWeight: 700, fontSize: 40, color: C.paper, marginTop: 2 }}>{r.v}</div>
        </div>
      ))}

      {/* 떨어져 나온 DOUBLEWOOD → DOUBLE / WOOD */}
      {lift > 0 && [
        { t: 'DOUBLE', cx: doubleCx, o: 1 - dup },
        { t: 'WOOD', cx: woodCx, o: 1 - toCask },
      ].map((w) => (
        <div key={w.t} style={{ position: 'absolute', left: w.cx - 700, width: 1400, top: wordTop, textAlign: 'center', fontFamily: display, fontWeight: 700, fontSize: wordSize, letterSpacing: 4, color: C.paper, opacity: lift * w.o, textShadow: '0 10px 40px rgba(0,0,0,0.5)' }}>
          {w.t}
        </div>
      ))}
      <div style={{ position: 'absolute', left: DOUBLE_AT - 300, top: WORD_Y + 230, width: 600, textAlign: 'center', fontFamily: serif, fontWeight: 700, fontSize: 64, color: C.glow, opacity: twice * (1 - dup), transform: `translateY(${(1 - twice) * 12}px)` }}>
        두 번
      </div>

      {/* WOOD → 캐스크 → 둘 */}
      <svg width={1920} height={1080} style={{ position: 'absolute', inset: 0 }}>
        {toCask > 0 && dup === 0 && <path d={caskMorph(toCask)} fill="none" stroke={C.glow} strokeWidth={3} />}
        {dup > 0 && (
          <>
            <Cask c={c2} fill={fill2} photo="media/ep01/sherry-bodega.jpg" id="b" n="2" show={dup} />
            <Cask c={c1} fill={fill1} photo="media/ep01/bourbon-barrels.jpg" id="a" n="1" show={1} />
          </>
        )}
      </svg>
      <div style={{ position: 'absolute', left: WOOD_AT.cx - 200, top: WOOD_AT.cy + CASK_H / 2 + 26, width: 400, textAlign: 'center', fontFamily: serif, fontWeight: 700, fontSize: 52, color: C.paper, opacity: toCask * (1 - dup) }}>
        캐스크
      </div>
      {[
        { cx: CASK_A.cx, t: '첫 번째 캐스크', o: fill1 },
        { cx: CASK_B.cx, t: '두 번째 캐스크', o: fill2 },
      ].map((l) => (
        <div key={l.t} style={{ position: 'absolute', left: l.cx - 220, width: 440, top: CASK_A.cy + CASK_H / 2 + 24, textAlign: 'center', fontFamily: serif, fontWeight: 700, fontSize: 40, color: C.paper, opacity: l.o }}>{l.t}</div>
      ))}
    </AbsoluteFill>
  );
};
