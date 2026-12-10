// 1편 도입 전체(대본 줄 1~7)를 AI 그림 방식으로(주인 결정 2026-12-10: 그림은 AI 이미지, 움직임은 코드).
// 흐름은 script.md 1번 구간의 화면 지시를 따른다: 1을 그림 → 1이 돌아 병이 됨 → 라벨이 떼어지고 병은 퇴장 →
// 라벨의 캐스크가 굴러 나와 숙성고의 두 캐스크가 됨 → 옮기기 → 왜? → 캐스크가 다시 병으로 → 병이 스코틀랜드로.
// 발베니 병·라벨은 AI로 만들지 않는다: 병은 라벨 없는 일반 병 그림이고, 라벨은 우리가 그린 라벨이다.
import React, { useMemo } from 'react';
import { AbsoluteFill, Audio, Img, Sequence, interpolate, staticFile, useCurrentFrame } from 'remotion';
import { geoMercator, geoPath } from 'd3-geo';
// @ts-expect-error flubber에는 타입 정의가 없다.
import { interpolate as morph } from 'flubber';
import britain from '../data/britain.json';
import { C, display, sans, serif } from '../style';
import { caskOutline, ease } from '../parts/shapes';
import { LINES } from './timeline';
import { SketchReveal } from './CaskScene';
import outline from './bottle-outline.json';
import caskOutlines from './cask-outlines.json';

const W = 1920;
const H = 1080;
const INK = '#2A211B';
const PAPER = '#EDE3CC';
const AI = 'media/ep01/ai';
const L = (n: number) => LINES[n - 1];
// 2번 타이틀(내레이션 없음)은 도입 마지막 줄과 3번 구간 첫 줄 사이에 같은 지도 위로 올린다
const SEC3 = LINES.find((l) => l.section.startsWith('3'))!;
const TITLE_A = L(7).to + 12;
export const INTRO_ILLUSTRATED_FRAMES = SEC3.from;

// 1은 세로로 길게(주인 지시: 좁고 길게)
const ONE_TF = 'translate(380 960) scale(0.92 1.36) translate(-380 -960)';

const r = (f: number, a: number, b: number) =>
  interpolate(f, [a, b], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: ease });
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

// ── 병(화면 좌표) ──
const BOT = { h: 820, top: 130 };
const BW = BOT.h * outline.aspect;
const BX = W / 2 - BW / 2;
const BOTTLE_D = `M ${outline.points.map(([x, y]) => `${(BX + x * BW).toFixed(1)} ${(BOT.top + y * BOT.h).toFixed(1)}`).join(' L ')} Z`;

// ── 라벨(라벨 좌표 1230×1717) ──
type Box = { x: number; y: number; w: number; h: number };
const LW = 1230;
const LH = 1717;
// 몸통(병 높이 0.46~0.94, 폭은 병 폭의 0.9 이상) 가운데에 맞춘다
const ON_BOTTLE: Box = { x: W / 2 - 130, y: BOT.top + 0.70 * BOT.h - 182, w: 260, h: (260 * LH) / LW };
const FLAT: Box = { x: W / 2 - (960 * LW) / LH / 2, y: 60, w: (960 * LW) / LH, h: 960 };
const zoomBox = (k: number, fx: number, fy: number): Box => ({ x: W / 2 - fx * k, y: H / 2 - fy * k, w: LW * k, h: LH * k });
const WORD = zoomBox(1.3, 615, 830);
const CASKS = zoomBox(1.3, 600, 1180);
const lerpBox = (a: Box, b: Box, t: number): Box => ({ x: mix(a.x, b.x, t), y: mix(a.y, b.y, t), w: mix(a.w, b.w, t), h: mix(a.h, b.h, t) });

// 라벨 위 캐스크 아이콘(라벨 좌표의 가운데·길이)과 숙성고 캐스크 그림의 최종 자리(화면)
const ICON1 = { x: 100, y: 1180, len: 90, rot: 0 };
const ICON2 = { x: 605, y: 1195, len: 150, rot: 90 };

/** 라벨 위 캐스크 아이콘의 외곽선을 화면 좌표로(아이콘 → 그림 외곽선 모핑의 출발점). */
function iconOnScreen(ic: typeof ICON1, box: { x: number; y: number; w: number }) {
  const k = box.w / 1230;
  const a = (ic.rot * Math.PI) / 180;
  const sc = ic.len / 100;
  const nums = (caskOutline(0, 0, 77, 100).match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
  let i = 0;
  const out: number[] = [];
  for (let j = 0; j < nums.length; j += 2) {
    const x = nums[j] * sc;
    const y = nums[j + 1] * sc;
    const lx = ic.x + x * Math.cos(a) - y * Math.sin(a);
    const ly = ic.y + x * Math.sin(a) + y * Math.cos(a);
    out.push(box.x + lx * k, box.y + ly * k);
  }
  return caskOutline(0, 0, 77, 100).replace(/-?\d+(\.\d+)?/g, () => out[i++].toFixed(1));
}
const CASK1 = { x: 150, y: 330, w: 680, h: 531 };
const CASK2 = { x: 1060, y: 320, w: 760, h: 571 };

// ── 지도 ──
type Ring = [number, number][];
const units = (britain as unknown as { units: Record<string, Ring[]> }).units;
const DUFFTOWN: [number, number] = [-3.13, 57.447];

const Wobble: React.FC<{ id: string; f: number; scale?: number }> = ({ id, f, scale = 6 }) => (
  <filter id={id}>
    <feTurbulence type="fractalNoise" baseFrequency="0.03" numOctaves={2} seed={Math.floor(f / 3) % 6} />
    <feDisplacementMap in="SourceGraphic" scale={scale} />
  </filter>
);

/** 병에 붙은 라벨(둥근 면의 명암을 얹는다). */
const LabelOnGlass: React.FC<{ curve: number; bare?: boolean }> = ({ curve, bare }) => (
  <div style={{ position: 'absolute', inset: 0 }}>
    <Img src={staticFile(bare ? 'media/ep01/label-drawn-bare.png' : 'media/ep01/label-drawn.png')}
      style={{ width: '100%', height: '100%', display: 'block', filter: 'url(#labelInk) sepia(0.3) contrast(0.92)' }} />
    <div style={{ position: 'absolute', inset: 0, opacity: curve,
      background: 'linear-gradient(90deg, rgba(40,20,8,0.55), rgba(40,20,8,0) 28%, rgba(255,245,225,0.18) 45%, rgba(40,20,8,0) 62%, rgba(40,20,8,0.6))' }} />
    <Img src={staticFile(`${AI}/wash.png`)} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', mixBlendMode: 'multiply', opacity: 0.32 }} />
    <div style={{ position: 'absolute', inset: 0, boxShadow: 'inset 0 0 36px rgba(110,60,20,0.45)' }} />
  </div>
);

export const IntroIllustrated: React.FC = () => {
  const f = useCurrentFrame();

  // ── 타이밍 ──
  const oneDraw = r(f, 6, 145); // 4.6초
  const oneFill = r(f, 120, 175);
  const head = r(f, 150, 180) * (1 - r(f, L(1).to - 70, L(1).to - 52));
  const flipA = L(1).to - 50;
  const flip = r(f, flipA, flipA + 40);
  const toCenter = r(f, L(1).to - 80, L(1).to - 52); // 1이 가운데로 온 뒤 돈다
  const peelA = L(2).from + 12;
  const peel = r(f, peelA, peelA + 55);
  const botExit = r(f, peelA + 8, peelA + 60);
  const firstInk = r(f, flipA + 16, flipA + 32);
  const firstWash = r(f, flipA + 30, flipA + 50);
  const name = r(f, flipA + 18, flipA + 42) * (1 - r(f, peelA - 8, peelA + 8));
  const wordA = peelA + 58;
  const wordB = L(2).to - 20;
  const castA = L(3).from + 10;
  const rollA = L(3).from + 70;
  const rollB = rollA + 60;
  const whOp = r(f, rollA + 10, rollA + 50);
  const card = r(f, L(3).from + 175, L(3).from + 200) * (1 - r(f, L(4).from - 10, L(4).from + 10));
  const flow = r(f, L(4).from + 20, L(4).from + 75);
  const tags = r(f, L(4).from + 5, L(4).from + 30) * (1 - r(f, L(5).to - 30, L(5).to - 10));
  const why = r(f, L(5).from + 35, L(5).from + 60) * (1 - r(f, L(5).to - 20, L(5).to));
  // 캐스크 → 병: 색이 빠지고, 잉크 외곽선이 병으로 모핑하고, 병에 다시 색이 번진다
  const drain = r(f, L(5).to - 15, L(6).from + 10);
  const caskMorph = r(f, L(6).from + 8, L(6).from + 40);
  const morphStroke = r(f, L(6).from + 4, L(6).from + 14) * (1 - r(f, L(6).from + 42, L(6).from + 58));
  const caskInkOp = 1 - r(f, L(6).from + 6, L(6).from + 22);
  const backInk = r(f, L(6).from + 32, L(6).from + 46);
  const toMapA = L(7).from - 10;
  const toMapB = L(7).from + 45;
  const backWash = r(f, L(6).from + 44, L(6).from + 62);
  const m2 = r(f, toMapA, toMapB);
  const mapExtra = r(f, toMapB - 5, toMapB + 30);
  const dot = r(f, toMapB + 15, toMapB + 32);
  const town = r(f, toMapB + 25, toMapB + 50) * (1 - r(f, L(7).to + 12, L(7).to + 30));
  // 다음 타이틀이 같은 지도 위에 올라가므로 확대하지 않고, 아주 느리게만 다가간다
  const zoom = 0;
  const drift = r(f, toMapA, INTRO_ILLUSTRATED_FRAMES);

  // 바(병 장면의 배경): 1을 그릴 때 선만 옅게, 병이 나오며 색이 번지고, 라벨이 커지면 물러난다
  // 배경은 선 단계 없이 색 있는 채로 들어오고 나간다
  const barOp = f < L(6).from ? r(f, flipA + 10, flipA + 40) * (1 - r(f, rollA + 10, rollA + 45)) : r(f, L(6).from + 15, L(6).from + 45) * (1 - r(f, toMapA, toMapA + 25));
  const barShow = f < rollA + 45 || (f > L(6).from && f < toMapA + 30);
  const barBlur = r(f, peelA, peelA + 50) * (1 - r(f, L(6).from, L(6).from + 30));

  // 라벨 상자
  let box = lerpBox(ON_BOTTLE, FLAT, peel);
  if (f > wordA) box = lerpBox(FLAT, WORD, r(f, wordA, wordB));
  if (f > castA) box = lerpBox(WORD, CASKS, r(f, castA, rollA));
  const labelOn = f >= flipA + 13 && f < rollA + 40;
  const labelFade = r(f, rollA + 5, rollA + 40);
  const marker = r(f, wordB - 30, wordB);

  // 캐스크: 라벨 위 아이콘 외곽선이 그림 외곽선으로 모핑해 자리를 잡고, 그 안에 그림이 채워진다
  const roll = r(f, rollA, rollB);
  const caskShow = r(f, rollB - 22, rollB);
  const silhouette = 1 - r(f, rollB - 8, rollB + 14);
  const morphLine = r(f, rollA, rollA + 6) * (1 - r(f, rollB + 4, rollB + 26));
  const casksOn = f >= rollB - 22 && f < L(6).from + 24;
  const caskWash = r(f, rollB - 8, rollB + 16);

  // 지도
  const map = useMemo(() => {
    const projection = geoMercator().fitExtent([[W / 2 - 520, 30], [W / 2 + 520, 1050]], { type: 'Polygon', coordinates: [units.Scotland[0]] });
    const path = geoPath(projection);
    const ring = (x: Ring) => path({ type: 'Polygon', coordinates: [x] }) ?? '';
    const mainland = ring(units.Scotland[0]);
    return {
      islands: units.Scotland.slice(1).map(ring),
      south: [...units.England, ...units.Wales].map(ring),
      dufftown: projection(DUFFTOWN) as [number, number],
      toMap: morph(BOTTLE_D, mainland, { maxSegmentLength: 3 }) as (t: number) => string,
      caskToBottle: [
        { o: caskOutlines.bourbon, c: CASK1 },
        { o: caskOutlines.sherry, c: CASK2 },
      ].map(({ o, c }) => morph(`M ${o.points.map(([x, y]) => `${(c.x + x * c.w).toFixed(1)} ${(c.y + y * c.h).toFixed(1)}`).join(' L ')} Z`, BOTTLE_D, { maxSegmentLength: 4 }) as (t: number) => string),
      iconToCask: [
        { ic: ICON1, o: caskOutlines.bourbon, c: CASK1 },
        { ic: ICON2, o: caskOutlines.sherry, c: CASK2 },
      ].map(({ ic, o, c }) => morph(iconOnScreen(ic, CASKS), `M ${o.points.map(([x, y]) => `${(c.x + x * c.w).toFixed(1)} ${(c.y + y * c.h).toFixed(1)}`).join(' L ')} Z`, { maxSegmentLength: 4 }) as (t: number) => string),
    };
  }, []);
  const [dx, dy] = map.dufftown;
  const zs = 1 + 0.7 * zoom;
  const mapTf = `translate(${(W / 2) * (1 - (1 + 0.03 * drift))} ${(H / 2) * (1 - (1 + 0.03 * drift))}) scale(${1 + 0.03 * drift})`;

  // 병(두 번 나온다: 1에서 뒤집혀 들어올 때, 캐스크가 모여 다시 될 때)
  const firstBottle = f >= flipA + 13 && f < peelA + 62;
  const botRot = flip < 0.5 ? 90 : 90 - (flip - 0.5) * 180;
  const secondBottle = f >= L(6).from && f < toMapA + 12;

  return (
    <AbsoluteFill style={{ background: PAPER, overflow: 'hidden' }}>
      {LINES.slice(0, 7).map((l) => (
        <Sequence key={l.n} from={l.from} durationInFrames={l.to - l.from + 6} layout="none">
          <Audio src={staticFile(l.file)} />
        </Sequence>
      ))}

      {/* 바 */}
      {barShow && (
        <div style={{ position: 'absolute', left: -60, top: -140, width: 2040, height: 1360,
          opacity: barOp,
          filter: `blur(${3 * barBlur}px) brightness(${1 - 0.25 * barBlur})`, transform: `scale(${1 + 0.04 * r(f, 0, L(2).to)})` }}>
          <SketchReveal id="bar" src={`${AI}/bar.png`} ink={`${AI}/bar-ink.png`} w={2040} h={1360} inkP={1} washP={1} seed={3} dir="radial" />
        </div>
      )}

      {/* 숙성고 */}
      {f >= rollA && f < L(6).from + 60 && (
        <div style={{ position: 'absolute', left: W / 2 - 900, top: H / 2 - 600, width: 1800, height: 1200,
          opacity: whOp * (1 - r(f, L(6).from + 5, L(6).from + 40)),
          transform: `scale(${1 + 0.05 * r(f, rollA, L(6).from)})`,
          filter: `brightness(${1 - 0.22 * roll - 0.25 * why}) blur(${2 * roll}px)` }}>
          <SketchReveal id="wh" src={`${AI}/warehouse.png`} ink={`${AI}/warehouse-ink.png`} w={1800} h={1200} inkP={1} washP={1} seed={4} dir="radial" />
        </div>
      )}

      {/* 1: 잉크로 그리고 물감으로 채운다 */}
      {flip < 0.5 && (
        <div style={{ position: 'absolute', left: 300, top: 0, width: 760, height: H,
          transform: `perspective(1400px) translateX(${280 * toCenter}px) rotateY(${Math.min(90, flip * 180)}deg)` }}>
          <svg width={760} height={H} style={{ overflow: 'visible' }}>
            <defs>
              <Wobble id="oneWob" f={f} scale={8} />
              <clipPath id="oneClip"><text x={380} y={960} transform={ONE_TF} textAnchor="middle" fontFamily={display} fontWeight={700} fontSize={820}>1</text></clipPath>
              <filter id="oneMaskF" x="0" y="0" width="100%" height="100%" filterUnits="userSpaceOnUse">
                <feTurbulence type="fractalNoise" baseFrequency={0.01} numOctaves={3} seed={9} result="n" />
                <feColorMatrix in="n" type="saturate" values="0" result="ng" />
                <feComposite in="SourceGraphic" in2="ng" operator="arithmetic" k1={0} k2={0.55} k3={0.45} k4={0} result="v" />
                <feComponentTransfer in="v">
                  <feFuncR type="linear" slope={-14} intercept={14 * oneFill * 1.25} />
                  <feFuncG type="linear" slope={-14} intercept={14 * oneFill * 1.25} />
                  <feFuncB type="linear" slope={-14} intercept={14 * oneFill * 1.25} />
                  <feFuncA type="linear" slope={0} intercept={1} />
                </feComponentTransfer>
              </filter>
              <linearGradient id="oneG" x1="0" x2="0" y1="1" y2="0"><stop offset="0" stopColor="#000" /><stop offset="1" stopColor="#fff" /></linearGradient>
              <mask id="oneMask" maskUnits="userSpaceOnUse" x={0} y={0} width={760} height={H}>
                <rect width={760} height={H} fill="url(#oneG)" filter="url(#oneMaskF)" />
              </mask>
            </defs>
            <g filter="url(#oneWob)">
              <g clipPath="url(#oneClip)" mask="url(#oneMask)">
                <image href={staticFile(`${AI}/wash.png`)} x={-200} y={0} width={1200} height={H} preserveAspectRatio="xMidYMid slice"
                  style={{ filter: 'brightness(0.38) contrast(1.3) saturate(0.8)' }} />
              </g>
              <text x={380} y={960} transform={ONE_TF} textAnchor="middle" fontFamily={display} fontWeight={700} fontSize={820} fill="none"
                stroke={INK} strokeWidth={9} strokeLinejoin="round" strokeLinecap="round"
                strokeDasharray="4600" strokeDashoffset={4600 * (1 - oneDraw)}>1</text>
            </g>
          </svg>
        </div>
      )}
      <div style={{ position: 'absolute', left: 1080, top: 330, opacity: head, transform: `translateX(${(1 - head) * 40}px)` }}>
        <div style={{ fontFamily: sans, fontWeight: 500, fontSize: 40, letterSpacing: 6, color: C.amber }}>2026 가을</div>
        <div style={{ fontFamily: serif, fontWeight: 700, fontSize: 116, lineHeight: 1.12, color: INK, marginTop: 18 }}>가장 많이<br />팔린 위스키</div>
      </div>

      {/* 병 뒤에 크게 깔리는 이름(병이 글씨 위에 선다) */}
      <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center', opacity: name, transform: `scale(${0.94 + 0.06 * name})` }}>
        <div style={{ fontFamily: serif, fontWeight: 700, fontSize: 330, lineHeight: 1, color: PAPER, letterSpacing: -4,
          textShadow: '0 8px 40px rgba(20,10,4,0.55)', whiteSpace: 'nowrap', marginTop: -60 }}>발베니 12년</div>
        <div style={{ fontFamily: display, fontWeight: 700, fontSize: 64, letterSpacing: 40, color: C.glow, marginTop: 10,
          textShadow: '0 4px 20px rgba(20,10,4,0.6)' }}>DOUBLEWOOD</div>
      </AbsoluteFill>

      {/* 첫 병: 돌아 들어오고, 라벨을 남기고 오른쪽으로 나간다 */}
      {firstBottle && (
        <div style={{ position: 'absolute', left: BX, top: BOT.top, width: BW, height: BOT.h,
          transform: `perspective(1400px) translateX(${botExit * 1250}px) rotate(${botExit * 9}deg) rotateY(${botRot}deg)`,
          filter: `drop-shadow(0 20px 30px rgba(30,15,5,${0.4 * firstWash}))` }}>
          <SketchReveal id="b1" src={`${AI}/bottle.png`} ink={`${AI}/bottle-ink.png`} w={BW} h={BOT.h} inkP={firstInk} washP={firstWash} seed={6} />
        </div>
      )}

      {/* 라벨 */}
      {labelOn && (
        <div style={{ position: 'absolute', left: box.x, top: box.y, width: box.w, height: box.h, opacity: (1 - labelFade) * (f < peelA ? firstWash : 1),
          transform: `perspective(1400px) rotateY(${f < peelA ? botRot : Math.sin(peel * Math.PI) * -14}deg) scaleX(${mix(0.9, 1, peel)})`,
          boxShadow: `0 ${8 + 22 * peel}px ${14 + 40 * peel}px rgba(30,15,5,${0.25 + 0.2 * peel})`, borderRadius: 6, overflow: 'hidden' }}>
          <LabelOnGlass curve={1 - peel} bare={f >= rollA} />
          <svg viewBox={`0 0 ${LW} ${LH}`} preserveAspectRatio="none" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', overflow: 'visible' }}>
            <defs><Wobble id="mkWob" f={f} scale={5} /></defs>
            {marker > 0 && (
              <path d="M 225 848 Q 610 833 1010 852" pathLength={1} strokeDasharray="1 1" strokeDashoffset={1 - marker} fill="none"
                stroke={C.amber} strokeWidth={24} strokeLinecap="round" opacity={0.8} filter="url(#mkWob)" />
            )}
          </svg>
        </div>
      )}

      {/* 캐스크 두 개 */}
      {casksOn && [
        { c: CASK1, src: 'cask-bourbon', id: 'k1' },
        { c: CASK2, src: 'cask-sherry', id: 'k2' },
      ].map(({ c, src, id }) => (
        <div key={id} style={{ position: 'absolute', left: c.x, top: c.y, width: c.w, height: c.h, opacity: caskShow * caskInkOp,
          filter: `drop-shadow(0 ${24 * caskWash}px ${30 * caskWash}px rgba(30,15,5,0.45))` }}>
          <SketchReveal id={id} src={`${AI}/${src}.png`} ink={`${AI}/${src}-ink.png`} w={c.w} h={c.h} inkP={1} washP={caskWash} seed={id === 'k1' ? 7 : 11} />
        </div>
      ))}
      {f >= rollA && f < rollB + 30 && (
        <svg width={W} height={H} style={{ position: 'absolute', inset: 0 }}>
          <defs><Wobble id="icWob" f={f} scale={4} /></defs>
          {map.iconToCask.map((fn, i) => (
            <g key={i}>
              <path d={fn(roll)} fill={i === 0 ? "#C9822E" : "#6E2A2A"} opacity={0.7 * silhouette} style={{ mixBlendMode: "multiply" }} />
              <path d={fn(roll)} fill="none" stroke={INK} strokeWidth={mix(3, 6, roll)} strokeLinejoin="round" opacity={morphLine} filter="url(#icWob)" />
            </g>
          ))}
        </svg>
      )}
      {morphStroke > 0 && (
        <svg width={W} height={H} style={{ position: 'absolute', inset: 0, opacity: morphStroke }}>
          <defs><Wobble id="cmWob" f={f} scale={5} /></defs>
          {map.caskToBottle.map((fn, i) => (
            <path key={i} d={fn(caskMorph)} fill="none" stroke={INK} strokeWidth={5} strokeLinejoin="round" filter="url(#cmWob)" />
          ))}
        </svg>
      )}

      {/* 옮기기 */}
      {flow > 0 && f < L(6).from && (
        <svg width={W} height={H} style={{ position: 'absolute', inset: 0, overflow: 'visible', opacity: 1 - drain }}>
          <defs><Wobble id="flowWob" f={f} /></defs>
          <g filter="url(#flowWob)">
            <path d="M 400 330 C 600 60, 1280 40, 1440 300" pathLength={1} strokeDasharray="1 1" strokeDashoffset={1 - flow} fill="none" stroke="#C9822E" strokeWidth={26} strokeLinecap="round" opacity={0.6} />
            <path d="M 400 330 C 600 60, 1280 40, 1440 300" pathLength={1} strokeDasharray="1 1" strokeDashoffset={1 - flow} fill="none" stroke={INK} strokeWidth={5} strokeLinecap="round" />
            {flow > 0.95 && <path d="M 1394 280 L 1440 300 L 1438 250" fill="none" stroke={INK} strokeWidth={6} strokeLinecap="round" strokeLinejoin="round" />}
          </g>
        </svg>
      )}
      {[{ x: 300, y: 930, t: '첫 번째 캐스크', s: '버번', c: C.amber }, { x: 1250, y: 950, t: '두 번째 캐스크', s: '셰리', c: '#7A2E2E' }].map((g) => (
        <div key={g.t} style={{ position: 'absolute', left: g.x, top: g.y, opacity: tags, background: 'rgba(237,227,204,0.94)', padding: '10px 22px', borderRadius: 10,
          boxShadow: '0 6px 18px rgba(40,25,10,0.25)', fontFamily: sans, fontWeight: 500, fontSize: 40, color: INK }}>
          {g.t} <span style={{ color: g.c }}>· {g.s}</span>
        </div>
      ))}
      <div style={{ position: 'absolute', left: 120, top: 90, opacity: card, transform: `translateY(${(1 - card) * 16}px)`,
        background: 'rgba(237,227,204,0.92)', padding: '22px 34px', borderRadius: 12, boxShadow: '0 10px 30px rgba(40,25,10,0.25)' }}>
        <div style={{ fontFamily: serif, fontWeight: 700, fontSize: 92, color: INK, lineHeight: 1 }}>캐스크</div>
        <div style={{ fontFamily: sans, fontWeight: 400, fontSize: 34, color: C.muted, marginTop: 10 }}>CASK · 위스키를 익히는 나무 통</div>
      </div>
      <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center', opacity: why }}>
        <div style={{ fontFamily: serif, fontWeight: 700, fontSize: 150, color: PAPER, textShadow: '0 6px 30px rgba(0,0,0,0.7)', transform: `scale(${0.96 + 0.04 * why})` }}>왜 굳이?</div>
      </AbsoluteFill>

      {/* 두 번째 병: 캐스크가 모인 자리에서 선부터 그려진다 */}
      {secondBottle && (
        <div style={{ position: 'absolute', left: BX, top: BOT.top, width: BW, height: BOT.h, opacity: 1 - r(f, toMapA - 2, toMapA + 16),
          filter: `drop-shadow(0 20px 30px rgba(30,15,5,${0.4 * backWash}))` }}>
          <SketchReveal id="b2" src={`${AI}/bottle.png`} ink={`${AI}/bottle-ink.png`} w={BW} h={BOT.h} inkP={backInk} washP={backWash} seed={6} />
          <div style={{ position: 'absolute', left: ON_BOTTLE.x - BX, top: ON_BOTTLE.y - BOT.top, width: ON_BOTTLE.w, height: ON_BOTTLE.h, opacity: backWash }}>
            <LabelOnGlass curve={1} />
          </div>
        </div>
      )}

      {/* 병 → 스코틀랜드 */}
      {f >= toMapA && (
        <svg width={W} height={H} style={{ position: 'absolute', inset: 0 }}>
          <defs>
            <Wobble id="mapWob" f={f} scale={4} />
            <clipPath id="landClip"><path d={map.toMap(m2)} /></clipPath>
          </defs>
          <g transform={mapTf}>
            <g opacity={mapExtra}>
              {[...map.south, ...map.islands].map((d, i) => (
                <path key={i} d={d} fill="#D9B984" fillOpacity={0.45} stroke={INK} strokeWidth={2.5 / zs} strokeLinejoin="round" opacity={0.85} />
              ))}
            </g>
            <g clipPath="url(#landClip)" opacity={r(f, toMapA - 6, toMapA + 6)}>
              <image href={staticFile(`${AI}/wash.png`)} x={W / 2 - 700} y={0} width={1400} height={H} preserveAspectRatio="xMidYMid slice"
                style={{ filter: `brightness(${mix(0.75, 1.1, m2)}) saturate(${mix(1.1, 0.7, m2)})` }} />
            </g>
            <path d={map.toMap(m2)} fill="none" stroke={INK} strokeWidth={6 / zs} strokeLinejoin="round" filter="url(#mapWob)" />
            <circle cx={dx} cy={dy} r={(13 + 40 * (1 - dot)) / zs} fill="#8A2E1E" opacity={dot} stroke={PAPER} strokeWidth={4 / zs} />
          </g>
        </svg>
      )}
      {f >= toMapA && (
        <div style={{ position: 'absolute', left: W / 2 + (dx - W / 2) * (1 + 0.03 * drift) + 40, top: H / 2 + (dy - H / 2) * (1 + 0.03 * drift) - 32, opacity: town,
          background: 'rgba(237,227,204,0.94)', padding: '8px 20px', borderRadius: 10, boxShadow: '0 6px 18px rgba(40,25,10,0.25)',
          fontFamily: sans, fontWeight: 500, fontSize: 42, color: INK }}>더프타운</div>
      )}

      <svg width={0} height={0} style={{ position: 'absolute' }}>
        <filter id="labelInk">
          <feTurbulence type="fractalNoise" baseFrequency="0.045" numOctaves={2} seed={2} />
          <feDisplacementMap in="SourceGraphic" scale={3.5} />
        </filter>
      </svg>

      {/* 2. 타이틀: 지도가 어두워지며 물러나고 그 위에 이름이 그려진다 */}
      {f >= TITLE_A && (() => {
        const dim = r(f, TITLE_A, TITLE_A + 30);
        const the = r(f, TITLE_A + 14, TITLE_A + 34);
        const word = r(f, TITLE_A + 20, TITLE_A + 62);
        const rule = r(f, TITLE_A + 50, TITLE_A + 80);
        const sub = r(f, TITLE_A + 62, TITLE_A + 86);
        const out = r(f, INTRO_ILLUSTRATED_FRAMES - 18, INTRO_ILLUSTRATED_FRAMES);
        return (
          <>
            <AbsoluteFill style={{ background: `rgba(34,18,6,${0.6 * dim})`, backdropFilter: `blur(${2.5 * dim}px)` }} />
            <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center', opacity: 1 - out, transform: `scale(${1 + 0.02 * r(f, TITLE_A, INTRO_ILLUSTRATED_FRAMES)})` }}>
              <div style={{ fontFamily: display, fontWeight: 700, fontSize: 58, letterSpacing: 30, color: C.glow, opacity: the, marginBottom: -6, paddingLeft: 30 }}>THE</div>
              <div style={{ fontFamily: display, fontWeight: 700, fontSize: 230, letterSpacing: 22, color: PAPER, lineHeight: 1.05, paddingLeft: 22,
                clipPath: `inset(-20% ${100 - word * 100}% -20% 0)`, textShadow: '0 10px 50px rgba(0,0,0,0.6)' }}>BALVENIE</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 28, marginTop: 18 }}>
                <div style={{ width: 220 * rule, height: 3, background: C.glow, opacity: 0.9 }} />
                <div style={{ fontFamily: sans, fontWeight: 500, fontSize: 40, letterSpacing: 12, color: PAPER, opacity: sub }}>DUFFTOWN · SPEYSIDE · 1892</div>
                <div style={{ width: 220 * rule, height: 3, background: C.glow, opacity: 0.9 }} />
              </div>
            </AbsoluteFill>
          </>
        );
      })()}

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
