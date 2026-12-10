// 1편 도입 v3(주인 화면 지시, script.md 1번 구간): 숫자 1 → 그린 병 → 병의 라벨이 떼어져 펴짐 → 라벨 속으로 들어가
// 캐스크 아이콘이 굴러 나옴 → 캐스크가 병으로 모핑 → 병이 스코틀랜드로 모핑.
// 병·라벨은 사진이 아니라 그린 것이라 떼어내기가 끊기지 않는다. 장면마다 바탕 층(진열장·나뭇결·숙성고·바다 빗금)을
// 깔아 화면을 채우고, 선 굵기는 정보 위계로 나눈다(주인공 외곽선 8px, 세부 3~4px, 바탕 2px 안팎).
import React, { useMemo } from 'react';
import { AbsoluteFill, Audio, Sequence, interpolate, interpolateColors, staticFile, useCurrentFrame } from 'remotion';
import { geoMercator, geoPath } from 'd3-geo';
// @ts-expect-error flubber에는 타입 정의가 없다.
import { interpolate as morph } from 'flubber';
import { loadFont as loadPen } from '@remotion/google-fonts/NanumPenScript';
import britain from '../data/britain.json';
import profile from '../../blender/bottle_profile.json';
import { C, display, sans } from '../style';
import { caskDetail, caskOutline, ease } from '../parts/shapes';
import { LINES } from './timeline';

const pen = loadPen('normal', { weights: ['400'] }).fontFamily;
const INK = '#2A211B';
const PAPER = '#EDE3CC';
const BOURBON = '#C9822E';
const SHERRY = '#6E2A2A';
const LAND = '#E8D3A6';
const W = 1920;
const H = 1080;

const r = (f: number, a: number, b: number) =>
  interpolate(f, [a, b], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: ease });
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

const L = (n: number) => LINES[n - 1];
export const INTRO_SKETCH_FRAMES = L(7).to + 30;

/** 절대 좌표 경로의 (x, y) 짝을 (cx, cy) 기준으로 회전한다. */
function rotatePath(d: string, cx: number, cy: number, deg: number) {
  const a = (deg * Math.PI) / 180;
  const nums = (d.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
  const out: number[] = [];
  for (let k = 0; k < nums.length; k += 2) {
    const x = nums[k] - cx;
    const y = nums[k + 1] - cy;
    out.push(cx + x * Math.cos(a) - y * Math.sin(a), cy + x * Math.sin(a) + y * Math.cos(a));
  }
  let i = 0;
  return d.replace(/-?\d+(\.\d+)?/g, () => out[i++].toFixed(1));
}

// ── 병(그림). 실루엣은 사진에서 뽑은 반지름을 펴서 쓴다 ──
const BOT = { top: 60, h: 960 };
const raw = profile.profile as { y: number; r: number }[];
const prof = raw
  .map((p, i) => {
    const win = raw.slice(Math.max(0, i - 3), i + 4);
    return { y: p.y, r: i === 0 ? p.r : win.reduce((a, q) => a + q.r, 0) / win.length };
  })
  .filter((_, i) => i % 2 === 0);
const by = (y: number) => BOT.top + y * BOT.h;
const bottlePath = (cx: number) => {
  const right = prof.map((p) => `${(cx + p.r * BOT.h).toFixed(1)} ${by(p.y).toFixed(1)}`);
  const left = [...prof].reverse().map((p) => `${(cx - p.r * BOT.h).toFixed(1)} ${by(p.y).toFixed(1)}`);
  return `M ${right.join(' L ')} L ${left.join(' L ')} Z`;
};
const BOTTLE_D = bottlePath(W / 2);
const CORK_R = 0.066 * BOT.h;

// ── 라벨(라벨 좌표 1230×1717) ──
type Box = { x: number; y: number; w: number; h: number };
const LW = 1230;
const LH = 1717;
const ON_BOTTLE: Box = { x: W / 2 - 148, y: by(0.5), w: 296, h: (296 * LH) / LW };
const FLAT: Box = { x: W / 2 - (960 * LW) / LH / 2, y: 60, w: (960 * LW) / LH, h: 960 };
const zoomBox = (k: number, fx: number, fy: number): Box => ({ x: W / 2 - fx * k, y: H / 2 - fy * k, w: LW * k, h: LH * k });
const WORD = zoomBox(1.3, 615, 830); // DOUBLEWOOD 쪽으로
const CASKS = zoomBox(1.3, 600, 1180); // FIRST/SECOND CASK 쪽으로
const lerpBox = (a: Box, b: Box, t: number): Box => ({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), w: lerp(a.w, b.w, t), h: lerp(a.h, b.h, t) });
const ICON1_L = { x: 100, y: 1180, len: 90, rot: 0 };
const ICON2_L = { x: 605, y: 1195, len: 150, rot: 90 };

// ── 캐스크(원점 기준 높이 100) ──
const CASK = caskOutline(0, 0, 77, 100);
const CASK_D = caskDetail(0, 0, 77, 100);
const BIG = 8;
const T1 = { x: 520, y: 560, rot: -360 };
const T2 = { x: 1400, y: 560, rot: 450 };
const FLOW = { p0: [740, 200], c: [960, 30], p2: [1180, 250] };

// ── 지도 ──
type Ring = [number, number][];
const units = (britain as unknown as { units: Record<string, Ring[]> }).units;
const DUFFTOWN: [number, number] = [-3.13, 57.447];

const Draw: React.FC<{ d: string; p: number; w: number; color?: string; opacity?: number }> = ({ d, p, w, color = INK, opacity = 1 }) =>
  p <= 0 ? null : (
    <path d={d} pathLength={1} strokeDasharray="1 1" strokeDashoffset={1 - p} fill="none" stroke={color} strokeWidth={w}
      strokeLinecap="round" strokeLinejoin="round" opacity={opacity} />
  );

const scribble = (x0: number, x1: number, y: number, seed: number) => {
  const pts: string[] = [];
  for (let x = x0; x <= x1; x += 18) pts.push(`${x} ${(y + Math.sin(x * 0.11 + seed) * 5 + Math.sin(x * 0.037 + seed * 2) * 3).toFixed(1)}`);
  return `M ${pts.join(' L ')}`;
};

const CaskShape: React.FC<{ fill: string; ow: number; dw: number; scale: number }> = ({ fill, ow, dw, scale }) => (
  <g>
    <path d={CASK} fill={fill} opacity={0.8} />
    {[...CASK_D.hoops, ...CASK_D.staves].map((d, i) => (
      <path key={i} d={d} fill="none" stroke={INK} strokeWidth={dw / scale} strokeLinecap="round" />
    ))}
    <path d={CASK} fill="none" stroke={INK} strokeWidth={ow / scale} strokeLinejoin="round" />
  </g>
);

/** 병에 붙은 라벨 그림. 아이콘은 굴러 나오기 전까지만 라벨 안에 그린다. */
const LabelArt: React.FC<{ icons: boolean; marker: number; scale: number; id: string }> = ({ icons, marker, scale, id }) => {
  const iconAt = (ic: typeof ICON1_L, fill: string) => (
    <g transform={`translate(${ic.x} ${ic.y}) rotate(${ic.rot}) scale(${ic.len / 100})`}>
      <CaskShape fill={fill} ow={3 / scale} dw={1.4 / scale} scale={ic.len / 100} />
    </g>
  );
  return (
    <g>
      <defs>
        <path id={`arc-${id}`} d="M 90 340 A 900 900 0 0 1 1140 340" />
      </defs>
      <rect x={0} y={0} width={LW} height={LH} rx={24} fill="#F4ECDA" />
      <path d="M 24 0 L 1206 0 Q 1230 0 1230 24 L 1230 1693 Q 1230 1717 1206 1717 L 24 1717 Q 0 1717 0 1693 L 0 24 Q 0 0 24 0 Z"
        fill="none" stroke={INK} strokeWidth={Math.max(6, 5 / scale)} />
      <g fill={INK}>
        <text x={1080} y={80} fontFamily={display} fontSize={52} textAnchor="end">EST. 1892</text>
        <text fontFamily={display} fontSize={62} letterSpacing={3}><textPath href={`#arc-${id}`} startOffset="50%" textAnchor="middle">SINGLE MALT SCOTCH WHISKY</textPath></text>
        <text x={760} y={318} fontFamily={display} fontStyle="italic" fontSize={76} textAnchor="middle">Distilled at</text>
        <text x={115} y={490} fontFamily={display} fontWeight={700} fontSize={176} textLength={1000} lengthAdjust="spacingAndGlyphs">THE BALVENIE</text>
        <text x={640} y={610} fontFamily={display} fontStyle="italic" fontSize={82} textAnchor="middle">Distillery, Banffshire</text>
        <text x={1080} y={685} fontFamily={display} fontSize={52} textAnchor="end">SCOTLAND</text>
        <text x={235} y={815} fontFamily={display} fontWeight={700} fontSize={150} textLength={760} lengthAdjust="spacingAndGlyphs">DOUBLEWOOD</text>
        <text x={205} y={900} fontFamily={display} fontSize={54} textLength={820} lengthAdjust="spacingAndGlyphs">MATURED IN TWO DISTINCT CASKS</text>
        <text x={360} y={1000} fontFamily={display} fontSize={60}>AGED</text>
        <text x={505} y={1020} fontFamily={display} fontWeight={700} fontSize={150} fill="#6B4A36">12</text>
        <text x={660} y={1000} fontFamily={display} fontSize={60}>YEARS</text>
        <text x={330} y={1125} fontFamily={display} fontSize={48} textAnchor="middle">FIRST CASK</text>
        <text x={820} y={1125} fontFamily={display} fontSize={48} textAnchor="middle">SECOND CASK</text>
      </g>
      <g fill="none" stroke={INK} strokeLinecap="round" strokeWidth={Math.max(3, 2 / scale)}>
        {['M 70 1112 L 170 1112', 'M 490 1112 L 525 1112', 'M 560 1112 L 650 1112', 'M 990 1112 L 1160 1112', 'M 260 1480 L 1000 1480'].map((d) => <path key={d} d={d} />)}
        <g opacity={0.5}>
          {[0, 1, 2, 3, 4, 5].map((i) => <path key={`l${i}`} d={scribble(i < 2 ? 160 : 70, 500, 1175 + i * 50, i)} />)}
          {[0, 1, 2, 3, 4, 5].map((i) => <path key={`r${i}`} d={scribble(i < 2 ? 700 : 540, 1070, 1175 + i * 50, i + 9)} />)}
          {[0, 1, 2].map((i) => <path key={`b${i}`} d={scribble(300, 760, 1560 + i * 45, i + 20)} />)}
        </g>
      </g>
      {icons && iconAt(ICON1_L, BOURBON)}
      {icons && iconAt(ICON2_L, SHERRY)}
      <Draw d="M 225 848 Q 610 833 1010 852" p={marker} w={22} color={C.amber} opacity={0.85} />
    </g>
  );
};

/** 그린 병. 라벨은 따로 얹는다. */
const BottleArt: React.FC<{ id: string }> = ({ id }) => (
  <g>
    <defs>
      <clipPath id={`bclip-${id}`}><path d={BOTTLE_D} /></clipPath>
      <linearGradient id={`liquid-${id}`} x1="0" x2="1">
        <stop offset="0" stopColor="#7A3E16" />
        <stop offset="0.35" stopColor="#B8692A" />
        <stop offset="0.7" stopColor="#A35A22" />
        <stop offset="1" stopColor="#6A3412" />
      </linearGradient>
    </defs>
    <ellipse cx={W / 2} cy={by(0.995)} rx={190} ry={22} fill="#3B2A1A" opacity={0.22} />
    <g clipPath={`url(#bclip-${id})`}>
      <path d={BOTTLE_D} fill="#F6F1E6" opacity={0.55} />
      <rect x={W / 2 - 220} y={by(0.27)} width={440} height={BOT.h} fill={`url(#liquid-${id})`} opacity={0.92} />
      <path d={`M ${W / 2 - 200} ${by(0.27)} Q ${W / 2} ${by(0.285)} ${W / 2 + 200} ${by(0.27)}`} stroke="#E0A24A" strokeWidth={6} fill="none" opacity={0.8} />
      <rect x={W / 2 - CORK_R} y={by(0)} width={CORK_R * 2} height={by(0.15) - by(0)} fill="#8A5A33" />
      <path d={`M ${W / 2 - 0.125 * BOT.h} ${by(0.47)} Q ${W / 2 - 0.14 * BOT.h} ${by(0.7)} ${W / 2 - 0.125 * BOT.h} ${by(0.93)}`} stroke="#FFF7E6" strokeWidth={14} fill="none" opacity={0.35} strokeLinecap="round" />
      <path d={`M ${W / 2 + 0.13 * BOT.h} ${by(0.5)} L ${W / 2 + 0.13 * BOT.h} ${by(0.92)}`} stroke="#2A140A" strokeWidth={18} opacity={0.25} strokeLinecap="round" />
    </g>
    <path d={`M ${W / 2 - CORK_R} ${by(0.15)} L ${W / 2 + CORK_R} ${by(0.15)}`} stroke={INK} strokeWidth={4} />
    <path d={BOTTLE_D} fill="none" stroke={INK} strokeWidth={8} strokeLinejoin="round" />
  </g>
);

// ── 바탕 층들(가늘고 옅게) ──
const SHELF_BOTTLES = [-40, 230, 500, 1420, 1690, 1960].map((x) => bottlePath(x));
const Shelf: React.FC<{ op: number; drift: number }> = ({ op, drift }) => (
  <g opacity={op}>
    <g transform={`translate(${drift} ${H * 0.18}) scale(1 0.8)`}>
      {SHELF_BOTTLES.map((d, i) => <path key={i} d={d} fill={INK} fillOpacity={0.05} stroke={INK} strokeWidth={3} opacity={0.5} />)}
    </g>
    <path d={`M -100 ${by(0.995) + 4} L ${W + 100} ${by(0.995) + 4}`} stroke={INK} strokeWidth={3} opacity={0.4} />
    <path d={`M -100 ${by(0.995) + 22} L ${W + 100} ${by(0.995) + 22}`} stroke={INK} strokeWidth={2} opacity={0.25} />
  </g>
);
const GRAIN_LINES = Array.from({ length: 22 }, (_, i) => {
  const y = 30 + i * 50;
  const pts: string[] = [];
  for (let x = -200; x <= W + 400; x += 40) pts.push(`${x} ${(y + Math.sin(x * 0.004 + i * 0.7) * 18 + Math.sin(x * 0.013 + i) * 5).toFixed(1)}`);
  return `M ${pts.join(' L ')}`;
});
const Grain: React.FC<{ op: number; drift: number }> = ({ op, drift }) => (
  <g opacity={op} transform={`translate(${drift} 0)`} fill="none" stroke="#6B4A2E" strokeWidth={2.5}>
    {GRAIN_LINES.map((d, i) => <path key={i} d={d} opacity={0.5 + 0.5 * Math.sin(i * 1.7)} />)}
    <ellipse cx={1650} cy={300} rx={60} ry={22} />
    <ellipse cx={1650} cy={300} rx={34} ry={12} />
    <ellipse cx={240} cy={820} rx={70} ry={26} />
  </g>
);
const Warehouse: React.FC<{ op: number; drift: number }> = ({ op, drift }) => (
  <g opacity={op} transform={`translate(${drift} 0)`} fill="none" stroke={INK}>
    {[0, 1, 2].map((row) =>
      Array.from({ length: 14 }, (_, i) => {
        const x = -80 + i * 170 + (row % 2) * 85;
        const y = 150 + row * 170;
        return (
          <g key={`${row}-${i}`} strokeWidth={2.5}>
            <circle cx={x} cy={y} r={80} />
            <circle cx={x} cy={y} r={62} strokeWidth={1.5} />
            <circle cx={x + 22} cy={y - 8} r={6} strokeWidth={1.5} />
          </g>
        );
      }),
    )}
    <path d={`M -100 ${H - 120} L ${W + 300} ${H - 120}`} strokeWidth={3} />
  </g>
);
const Sea: React.FC<{ op: number }> = ({ op }) => (
  <g opacity={op} stroke="#4A6A7A" strokeWidth={2} strokeLinecap="round">
    {Array.from({ length: 36 }, (_, row) =>
      Array.from({ length: 30 }, (_, i) => {
        const x = i * 70 + (row % 2) * 35 - 20;
        const y = row * 32 + 10;
        return <path key={`${row}-${i}`} d={`M ${x} ${y} L ${x + 28} ${y}`} />;
      }),
    )}
  </g>
);

export const IntroSketch: React.FC = () => {
  const f = useCurrentFrame();

  // ── 타이밍(임시 음성 기준) ──
  const flipA = L(1).to - 70;
  const unA = L(2).from + 20;
  const unB = unA + 45;
  const wordA = unB + 5;
  const wordB = L(2).to - 30;
  const castA = L(3).from + 50;
  const rollA = L(3).from + 130;
  const rollB = rollA + 55;
  const flowA = L(4).from + 20;
  const whyA = L(5).from + 30;
  const toBotA = L(5).to - 15;
  const toBotB = L(6).from + 25;
  const toMapA = L(6).to - 10;
  const toMapB = L(7).from + 45;

  const map = useMemo(() => {
    const projection = geoMercator().fitExtent([[W / 2 - 520, 20], [W / 2 + 520, 1060]], { type: 'Polygon', coordinates: [units.Scotland[0]] });
    const path = geoPath(projection);
    const ring = (x: Ring) => path({ type: 'Polygon', coordinates: [x] }) ?? '';
    const mainland = ring(units.Scotland[0]);
    const big1 = caskOutline(T1.x, T1.y, 77 * BIG, 100 * BIG);
    const big2 = rotatePath(caskOutline(T2.x, T2.y, 77 * BIG, 100 * BIG), T2.x, T2.y, T2.rot % 360);
    return {
      mainland,
      islands: units.Scotland.slice(1).map(ring),
      south: [...units.England, ...units.Wales].map(ring),
      dufftown: projection(DUFFTOWN) as [number, number],
      c1: morph(big1, BOTTLE_D, { maxSegmentLength: 4 }) as (t: number) => string,
      c2: morph(big2, BOTTLE_D, { maxSegmentLength: 4 }) as (t: number) => string,
      toMap: morph(BOTTLE_D, mainland, { maxSegmentLength: 3 }) as (t: number) => string,
    };
  }, []);

  // 1 → 병
  const flip = r(f, flipA, flipA + 24);
  const oneIn = r(f, 4, 26);
  const oneRot = Math.min(90, flip * 180);
  const botRot = flip < 0.5 ? -90 : -90 + (flip - 0.5) * 180;

  // 라벨 상자: 병 위 → 펴짐 → DOUBLEWOOD → 캐스크 아이콘 쪽
  const unwrap = r(f, unA, unB);
  let box = lerpBox(ON_BOTTLE, FLAT, unwrap);
  if (f > wordA) box = lerpBox(FLAT, WORD, r(f, wordA, wordB));
  if (f > castA) box = lerpBox(WORD, CASKS, r(f, castA, rollA));
  const labelScale = box.w / LW;
  const labelGone = r(f, rollA + 5, rollA + 35);
  const botExit = r(f, unA + 8, unB + 18);

  // 캐스크 굴러 나오기(아이콘 화면 위치는 굴러 나오는 순간의 라벨 상자에서)
  const roll = r(f, rollA, rollB);
  const k = CASKS.w / LW;
  const cask = (ic: typeof ICON1_L, t: typeof T1) => {
    const ax = CASKS.x + ic.x * k;
    const ay = CASKS.y + ic.y * k;
    const as = (ic.len * k) / 100;
    return { x: lerp(ax, t.x, roll), y: lerp(ay, t.y, roll) - Math.sin(roll * Math.PI) * 140, s: lerp(as, BIG, roll), rot: lerp(ic.rot, t.rot, roll) };
  };
  const c1 = cask(ICON1_L, T1);
  const c2 = cask(ICON2_L, T2);
  const showCasks = f >= rollA && f < toBotA + 2;
  const flowP = r(f, flowA, flowA + 45);
  const drops = r(f, flowA + 30, flowA + 140);
  const why = r(f, whyA, whyA + 22) * (1 - r(f, toBotA - 20, toBotA));
  const flowOp = 1 - r(f, toBotA - 20, toBotA);

  // 캐스크 → 병, 병 → 지도
  const m1 = r(f, toBotA, toBotB);
  const botBack = r(f, toBotB - 6, toBotB + 14);
  const m2 = r(f, toMapA, toMapB);
  const mapExtra = r(f, toMapB - 5, toMapB + 25);
  const dot = r(f, toMapB + 15, toMapB + 30);
  const town = r(f, toMapB + 25, toMapB + 50);
  const zoom = r(f, toMapB + 20, INTRO_SKETCH_FRAMES);
  const [dx, dy] = map.dufftown;
  const zs = 1 + 0.6 * zoom;
  const mapTf = `translate(${(W / 2 - dx * zs) * zoom} ${(H / 2 - dy * zs) * zoom}) scale(${zs})`;

  // 바탕 층 투명도(장면에 맞춰 교대)
  const shelfOp = 0.55 * (r(f, flipA, flipA + 30) * (1 - r(f, unA, unB)) + r(f, toBotB - 10, toBotB + 20) * (1 - r(f, toMapA, toMapA + 20)));
  const grainOp = 0.32 * r(f, unA, unB + 10) * (1 - r(f, rollA, rollB));
  const whOp = 0.3 * r(f, rollA + 10, rollB + 10) * (1 - r(f, toBotA, toBotB));
  const seaOp = 0.35 * r(f, toMapA + 10, toMapB + 10);
  const drift = -f * 0.25;

  return (
    <AbsoluteFill style={{ background: PAPER, overflow: 'hidden' }}>
      {LINES.slice(0, 7).map((l) => (
        <Sequence key={l.n} from={l.from} durationInFrames={l.to - l.from + 6} layout="none">
          <Audio src={staticFile(l.file)} />
        </Sequence>
      ))}
      <AbsoluteFill style={{ background: 'radial-gradient(ellipse at 50% 55%, rgba(201,130,46,0.18), rgba(0,0,0,0) 62%)' }} />

      {/* 바탕 층 */}
      <svg width={W} height={H} style={{ position: 'absolute', inset: 0 }}>
        {seaOp > 0 && <Sea op={seaOp} />}
        {shelfOp > 0 && <Shelf op={shelfOp} drift={drift} />}
        {grainOp > 0 && <Grain op={grainOp} drift={drift} />}
        {whOp > 0 && <Warehouse op={whOp} drift={drift} />}
        {f < flipA + 20 && (
          <g opacity={0.08 * oneIn * (1 - flip)} fontFamily={display} fontWeight={700} fontSize={420} fill={INK}>
            <text x={-120 + drift} y={420}>2026 2026 2026</text>
            <text x={-420 - drift} y={900}>2026 2026 2026</text>
          </g>
        )}
      </svg>

      {/* 숫자 1 → 병(뒤집기) */}
      <AbsoluteFill style={{ perspective: 1800 }}>
        {flip < 0.5 && (
          <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center', opacity: oneIn, transform: `rotateY(${oneRot}deg) scale(${0.96 + 0.04 * oneIn})` }}>
            <div style={{ fontFamily: sans, fontWeight: 500, fontSize: 46, letterSpacing: 16, color: C.amber, marginBottom: -30 }}>2026 가을 · 판매</div>
            <div style={{ fontFamily: display, fontWeight: 700, fontSize: 1000, lineHeight: 0.9, color: INK }}>1</div>
          </AbsoluteFill>
        )}
        {f >= flipA + 12 && f < unB + 25 && (
          <svg width={W} height={H} style={{ position: 'absolute', inset: 0, transformOrigin: '50% 60%',
            transform: `rotateY(${botRot}deg) translateY(${botExit * 1150}px) rotate(${botExit * 8}deg)`, opacity: 1 - botExit * 0.5 }}>
            <BottleArt id="a" />
          </svg>
        )}
      </AbsoluteFill>

      {/* 라벨: 병에 붙어 있다가 떼어져 펴지고, 카메라가 라벨 안으로 들어간다 */}
      {f >= flipA + 12 && labelGone < 1 && (
        <AbsoluteFill style={{ perspective: 1600, opacity: 1 - labelGone }}>
          <svg viewBox={`0 0 ${LW} ${LH}`} preserveAspectRatio="none"
            style={{
              position: 'absolute', left: box.x, top: box.y, width: box.w, height: box.h, overflow: 'visible',
              transform: f < unA ? `rotateY(${botRot}deg)` : `rotateY(${(1 - unwrap) * 50}deg) rotate(${(1 - unwrap) * -5}deg)`,
              transformOrigin: f < unA ? `${W / 2 - box.x}px ${H * 0.6 - box.y}px` : '50% 50%',
              filter: `drop-shadow(0 ${24 * unwrap}px ${40 * unwrap}px rgba(40,25,10,${0.3 * unwrap}))`,
            }}>
            <LabelArt id="main" icons={f < rollA} marker={r(f, L(2).to - 45, L(2).to - 15)} scale={labelScale} />
            <defs>
              <linearGradient id="wrapShade" x1="0" x2="1">
                <stop offset="0" stopColor="#2A140A" stopOpacity={0.45} />
                <stop offset="0.25" stopColor="#2A140A" stopOpacity={0} />
                <stop offset="0.7" stopColor="#2A140A" stopOpacity={0} />
                <stop offset="1" stopColor="#2A140A" stopOpacity={0.5} />
              </linearGradient>
            </defs>
            <rect x={0} y={0} width={LW} height={LH} rx={24} fill="url(#wrapShade)" opacity={1 - unwrap} />
          </svg>
        </AbsoluteFill>
      )}

      {/* 캐스크: 굴러 나와 크게, 흐름, 왜? */}
      {showCasks && (
        <svg width={W} height={H} style={{ position: 'absolute', inset: 0, opacity: 1 - r(f, toBotA - 8, toBotA + 2) }}>
          <ellipse cx={T1.x} cy={T1.y + 410} rx={300 * roll} ry={26} fill="#3B2A1A" opacity={0.2} />
          <ellipse cx={T2.x} cy={T2.y + 330} rx={420 * roll} ry={26} fill="#3B2A1A" opacity={0.2} />
          {[{ c: c1, fill: BOURBON }, { c: c2, fill: SHERRY }].map(({ c, fill }, i) => (
            <g key={i} transform={`translate(${c.x} ${c.y}) rotate(${c.rot}) scale(${c.s})`}>
              <CaskShape fill={fill} ow={lerp(3, 8, roll)} dw={lerp(1.4, 3.5, roll)} scale={c.s} />
            </g>
          ))}
          <g opacity={r(f, rollB, rollB + 20) * (1 - r(f, whyA - 10, whyA + 10))} fontFamily={pen} fontSize={70} fill={INK} textAnchor="middle">
            <text x={T1.x} y={1040}>첫 번째 캐스크</text>
            <text x={T2.x} y={960}>두 번째 캐스크</text>
          </g>
          <g opacity={flowOp}>
            <Draw d={`M ${FLOW.p0[0]} ${FLOW.p0[1]} Q ${FLOW.c[0]} ${FLOW.c[1]} ${FLOW.p2[0]} ${FLOW.p2[1]}`} p={flowP} w={10} color={C.amber} />
            <Draw d={`M ${FLOW.p2[0] - 46} ${FLOW.p2[1] - 18} L ${FLOW.p2[0]} ${FLOW.p2[1]} L ${FLOW.p2[0] - 26} ${FLOW.p2[1] - 46}`} p={r(f, flowA + 38, flowA + 48)} w={10} color={C.amber} />
            {drops > 0 && drops < 1 && [0, 0.15, 0.3].map((o) => {
              const t = Math.min(1, Math.max(0, drops * 1.45 - o));
              if (t <= 0 || t >= 1) return null;
              const u = 1 - t;
              const x = u * u * FLOW.p0[0] + 2 * u * t * FLOW.c[0] + t * t * FLOW.p2[0];
              const y = u * u * FLOW.p0[1] + 2 * u * t * FLOW.c[1] + t * t * FLOW.p2[1];
              return <circle key={o} cx={x} cy={y - 16} r={14} fill={BOURBON} />;
            })}
            <text x={960} y={1040} fontFamily={pen} fontSize={170} fill={C.amber} textAnchor="middle" opacity={why}
              stroke={PAPER} strokeWidth={14} paintOrder="stroke">왜 굳이?</text>
          </g>
        </svg>
      )}

      {/* 캐스크 두 개 → 병 하나, 그다음 그린 병 */}
      {f >= toBotA && f < toMapA + 16 && (
        <svg width={W} height={H} style={{ position: 'absolute', inset: 0 }}>
          {f < toBotB + 14 && [map.c1, map.c2].map((fn, i) => (
            <path key={i} d={fn(m1)} fill={i === 0 ? BOURBON : SHERRY} fillOpacity={0.6} stroke={INK} strokeWidth={8} strokeLinejoin="round" opacity={1 - botBack} />
          ))}
          <g opacity={botBack * (1 - r(f, toMapA, toMapA + 14))}>
            <BottleArt id="b" />
            <svg x={ON_BOTTLE.x} y={ON_BOTTLE.y} width={ON_BOTTLE.w} height={ON_BOTTLE.h} viewBox={`0 0 ${LW} ${LH}`} preserveAspectRatio="none">
              <LabelArt id="back" icons marker={0} scale={ON_BOTTLE.w / LW} />
            </svg>
          </g>
        </svg>
      )}

      {/* 병 → 스코틀랜드, 더프타운 */}
      {f >= toMapA && (
        <svg width={W} height={H} style={{ position: 'absolute', inset: 0 }}>
          <g transform={mapTf}>
            <g opacity={mapExtra} stroke={INK} strokeLinejoin="round">
              {map.south.map((d, i) => <path key={`s${i}`} d={d} strokeWidth={2.5 / zs} fill={LAND} fillOpacity={0.5} opacity={0.7} />)}
              {map.islands.map((d, i) => <path key={`i${i}`} d={d} strokeWidth={3 / zs} fill={LAND} opacity={0.9} />)}
            </g>
            <path d={map.toMap(m2)} fill={interpolateColors(m2, [0, 1], ['#A35A22', LAND])} stroke={INK} strokeWidth={8 / zs} strokeLinejoin="round" />
            <circle cx={dx} cy={dy} r={(12 + 36 * (1 - dot)) / zs} fill={C.amber} opacity={dot} />
            <text x={dx + 28 / zs} y={dy + 16 / zs} fontFamily={pen} fontSize={70 / zs} fill={INK} opacity={town} stroke={LAND} strokeWidth={8 / zs} paintOrder="stroke">더프타운</text>
          </g>
        </svg>
      )}

      {/* 종이 결 */}
      <svg width={W} height={H} style={{ position: 'absolute', inset: 0, opacity: 0.2, mixBlendMode: 'multiply' }}>
        <filter id="paperGrain">
          <feTurbulence type="fractalNoise" baseFrequency="0.75" numOctaves={3} seed={5} />
          <feColorMatrix type="saturate" values="0" />
        </filter>
        <rect width={W} height={H} filter="url(#paperGrain)" />
      </svg>
      <AbsoluteFill style={{ boxShadow: 'inset 0 0 200px rgba(40,25,10,0.3)' }} />
    </AbsoluteFill>
  );
};
