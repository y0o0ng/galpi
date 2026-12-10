// 1편 도입 v2(주인 화면 지시, script.md 1번 구간): 숫자 1 → 병 → 라벨이 풀려 나옴 → 그린 라벨 → 캐스크가 굴러 나옴
// → 캐스크가 병으로 모핑 → 병이 스코틀랜드로 모핑. 전환은 뒤집기·모핑·그리기·페이드를 섞고, 선 굵기는 정보 위계로 나눈다
// (주인공 외곽선 8px, 세부 3~4px, 보조 2px 안팎).
import React, { useMemo } from 'react';
import { AbsoluteFill, Audio, Img, Sequence, interpolate, staticFile, useCurrentFrame } from 'remotion';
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
const W = 1920;
const H = 1080;

const r = (f: number, a: number, b: number) =>
  interpolate(f, [a, b], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: ease });
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

// 줄 시작 프레임(임시 음성 기준). 장면 타이밍은 전부 여기서 잰다.
const L = (n: number) => LINES[n - 1];
export const INTRO_SKETCH_FRAMES = L(7).to + 30;

// ── 병(사진 컷아웃과 같은 자리에 같은 크기) ──
const BOT = { top: 60, h: 960, w: (960 * 802) / 2276 };
// 실루엣 반지름의 잔물결을 이동 평균으로 펴서 모핑 때 울퉁불퉁하지 않게 한다.
const raw = profile.profile as { y: number; r: number }[];
const prof = raw
  .map((p, i) => {
    const win = raw.slice(Math.max(0, i - 3), i + 4);
    return { y: p.y, r: i === 0 ? p.r : win.reduce((a, q) => a + q.r, 0) / win.length };
  })
  .filter((_, i) => i % 2 === 0);
const BOTTLE_D = (() => {
  const px = (p: { r: number }, s: number) => (W / 2 + s * p.r * BOT.h).toFixed(1);
  const py = (p: { y: number }) => (BOT.top + p.y * BOT.h).toFixed(1);
  const right = prof.map((p) => `${px(p, 1)} ${py(p)}`);
  const left = [...prof].reverse().map((p) => `${px(p, -1)} ${py(p)}`);
  return `M ${right.join(' L ')} L ${left.join(' L ')} Z`;
})();

// ── 라벨: 사진(1230×1717)을 화면 가운데 높이 960으로 ──
const LB = { h: 960, w: (960 * 1230) / 1717 };
const LBX = W / 2 - LB.w / 2;
const LBY = 60;
const LK = LB.h / 1717; // 라벨 좌표 → 화면
const toScreen = (x: number, y: number) => [LBX + x * LK, LBY + y * LK];

// ── 캐스크: 원점 기준 높이 100짜리 하나를 변환해서 쓴다 ──
const CASK = caskOutline(0, 0, 77, 100);
const CASK_D = caskDetail(0, 0, 77, 100);
const ICON1 = { pos: toScreen(100, 1180), s: (90 * LK) / 100, rot: 0 };
const ICON2 = { pos: toScreen(605, 1195), s: (150 * LK) / 100, rot: 90 };
const BIG = 6.2;
const T1 = { pos: [560, 560], rot: -360 };
const T2 = { pos: [1360, 560], rot: 450 };
const FLOW = { p0: [760, 280], c: [960, 110], p2: [1160, 280] };

// ── 지도 ──
type Ring = [number, number][];
const units = (britain as unknown as { units: Record<string, Ring[]> }).units;
const DUFFTOWN: [number, number] = [-3.13, 57.447];

const Draw: React.FC<{ d: string; p: number; w: number; color?: string; opacity?: number }> = ({ d, p, w, color = INK, opacity = 1 }) =>
  p <= 0 ? null : (
    <path d={d} pathLength={1} strokeDasharray="1 1" strokeDashoffset={1 - p} fill="none" stroke={color} strokeWidth={w}
      strokeLinecap="round" strokeLinejoin="round" opacity={opacity} />
  );

/** 라벨 본문은 글 대신 가는 물결선으로(정보 위계상 읽을 필요가 없다). */
const scribble = (x0: number, x1: number, y: number, seed: number) => {
  const pts: string[] = [];
  for (let x = x0; x <= x1; x += 18) pts.push(`${x} ${(y + Math.sin(x * 0.11 + seed) * 5 + Math.sin(x * 0.037 + seed * 2) * 3).toFixed(1)}`);
  return `M ${pts.join(' L ')}`;
};

const CaskShape: React.FC<{ fill: string; fillOp: number; ow: number; dw: number; scale: number }> = ({ fill, fillOp, ow, dw, scale }) => (
  <g>
    <path d={CASK} fill={fill} opacity={fillOp} filter="url(#wash)" />
    {[...CASK_D.hoops, ...CASK_D.staves].map((d, i) => (
      <path key={i} d={d} fill="none" stroke={INK} strokeWidth={dw / scale} strokeLinecap="round" />
    ))}
    <path d={CASK} fill="none" stroke={INK} strokeWidth={ow / scale} strokeLinejoin="round" />
  </g>
);

export const IntroSketch: React.FC = () => {
  const f = useCurrentFrame();

  const map = useMemo(() => {
    const projection = geoMercator().fitExtent([[W / 2 - 380, 60], [W / 2 + 380, 1020]], { type: 'Polygon', coordinates: [units.Scotland[0]] });
    const path = geoPath(projection);
    const ring = (x: Ring) => path({ type: 'Polygon', coordinates: [x] }) ?? '';
    const mainland = ring(units.Scotland[0]);
    const big = (k: number) => {
      const [x, y] = k === 1 ? T1.pos : T2.pos;
      return caskOutline(x, y, 77 * BIG, 100 * BIG);
    };
    return {
      mainland,
      islands: units.Scotland.slice(1).map(ring),
      south: [...units.England, ...units.Wales].map(ring),
      dufftown: projection(DUFFTOWN) as [number, number],
      cask1ToBottle: morph(big(1), BOTTLE_D, { maxSegmentLength: 4 }) as (t: number) => string,
      cask2ToBottle: morph(big(2), BOTTLE_D, { maxSegmentLength: 4 }) as (t: number) => string,
      bottleToMap: morph(BOTTLE_D, mainland, { maxSegmentLength: 3 }) as (t: number) => string,
    };
  }, []);

  // ── 타이밍 ──
  const flipA = L(1).to - 70; // "발베니 12년이었습니다"쯤 1이 뒤집혀 병이 된다
  const unA = L(2).from + 20; // 라벨이 풀려 나옴
  const unB = unA + 50;
  const drawA = L(3).from + 20; // 사진 라벨 → 그린 라벨
  const rollA = L(3).from + 130; // "캐스크를 두 번" 즈음 굴러 나옴
  const rollB = rollA + 55;
  const flowA = L(4).from + 20;
  const whyA = L(5).from + 30;
  const toBotA = L(5).to - 15; // 캐스크 → 병
  const toBotB = L(6).from + 25;
  const toMapA = L(6).to - 10; // 병 → 지도
  const toMapB = L(7).from + 45;

  // 1 → 병 뒤집기
  const flip = r(f, flipA, flipA + 24);
  const oneRot = flip < 0.5 ? flip * 2 * 90 : 90;
  const botRot = flip < 0.5 ? -90 : -90 + (flip - 0.5) * 2 * 90;
  const oneIn = r(f, 4, 26);

  // 병: 라벨이 풀리면 아래로 퇴장, 캐스크에서 다시 모핑돼 돌아오면 사진으로 바뀐다
  const unwrap = r(f, unA, unB);
  const botExit = r(f, unA + 10, unB + 15);
  const botBack = r(f, toBotB - 8, toBotB + 12);
  const botLeave = r(f, toMapA, toMapA + 14);
  const showBottle1 = f >= flipA + 12 && f < unB + 20;
  const showBottle2 = f >= toBotB - 8 && f < toMapA + 14;
  const push = 1 + 0.03 * r(f, flipA, unA) + 0.04 * r(f, toBotB, toMapA);

  // 라벨 사진 → 그린 라벨
  const labelPhotoOp = f < unA ? 0 : f < drawA ? 1 : 1 - r(f, drawA, drawA + 45);
  const labelGone = r(f, rollA, rollA + 30); // 굴러 나올 때 라벨은 페이드 아웃
  const drawP = (a: number, b: number) => r(f, drawA + a, drawA + b);

  // 캐스크 굴러 나오기
  const roll = r(f, rollA, rollB);
  const caskPos = (ic: typeof ICON1, t: typeof T1) => ({
    x: lerp(ic.pos[0], t.pos[0], roll),
    y: lerp(ic.pos[1], t.pos[1], roll) - Math.sin(roll * Math.PI) * 120,
    s: lerp(ic.s, BIG, roll),
    rot: lerp(ic.rot, t.rot, roll),
  });
  const c1 = caskPos(ICON1, T1);
  const c2 = caskPos(ICON2, T2);
  const caskVisible = f >= drawA + 20 && f < toBotA + 4;
  const caskOp = r(f, drawA + 20, drawA + 45) * (1 - r(f, toBotA - 10, toBotA + 4));

  // 흐름·왜?
  const flowP = r(f, flowA, flowA + 45);
  const drops = r(f, flowA + 30, flowA + 140);
  const why = r(f, whyA, whyA + 22) * (1 - r(f, toBotA - 20, toBotA));
  const flowOp = 1 - r(f, toBotA - 20, toBotA);

  // 캐스크 → 병 모핑, 병 → 지도 모핑
  const m1 = r(f, toBotA, toBotB);
  const showMorph1 = f >= toBotA && f < toBotB + 12;
  const m2 = r(f, toMapA, toMapB);
  const showMap = f >= toMapA;
  const mapExtra = r(f, toMapB - 5, toMapB + 25);
  const dot = r(f, toMapB + 15, toMapB + 30);
  const town = r(f, toMapB + 25, toMapB + 50);
  const zoom = r(f, toMapB + 20, INTRO_SKETCH_FRAMES);
  const [dx, dy] = map.dufftown;
  const zs = 1 + 0.5 * zoom;
  const mapTf = `translate(${(W / 2 - dx * zs) * zoom} ${(H / 2 - dy * zs) * zoom}) scale(${zs})`;

  return (
    <AbsoluteFill style={{ background: PAPER, overflow: 'hidden' }}>
      {LINES.slice(0, 7).map((l) => (
        <Sequence key={l.n} from={l.from} durationInFrames={l.to - l.from + 6} layout="none">
          <Audio src={staticFile(l.file)} />
        </Sequence>
      ))}

      {/* 바탕: 종이 위 아주 옅은 지난 장면 흔적이 아니라, 따뜻한 빛 하나 */}
      <AbsoluteFill style={{ background: 'radial-gradient(ellipse at 50% 55%, rgba(201,130,46,0.16), rgba(0,0,0,0) 60%)' }} />

      {/* 1. 숫자 1 → 병 (y축 뒤집기) */}
      <AbsoluteFill style={{ perspective: 1800 }}>
        {flip < 0.5 && f < flipA + 24 && (
          <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center', opacity: oneIn, transform: `rotateY(${oneRot}deg) scale(${0.96 + 0.04 * oneIn})` }}>
            <div style={{ fontFamily: sans, fontWeight: 500, fontSize: 40, letterSpacing: 14, color: C.amber, marginBottom: -40 }}>2026 가을 · 판매</div>
            <div style={{ fontFamily: display, fontWeight: 700, fontSize: 860, lineHeight: 1, color: INK }}>1</div>
          </AbsoluteFill>
        )}
        {(showBottle1 || showBottle2) && (
          <Img src={staticFile('media/ep01/bottle-cutout.png')}
            style={{
              position: 'absolute', left: W / 2 - BOT.w / 2, top: BOT.top, height: BOT.h,
              transformOrigin: '50% 60%',
              opacity: showBottle1 ? 1 - botExit * 0.6 : botBack * (1 - botLeave),
              transform: showBottle1
                ? `rotateY(${botRot}deg) translateY(${botExit * 1150}px) rotate(${botExit * 8}deg) scale(${push})`
                : `scale(${push})`,
              filter: 'drop-shadow(0 30px 40px rgba(40,25,10,0.35))',
            }} />
        )}
      </AbsoluteFill>

      {/* 2. 라벨 사진이 병에서 풀려 나와 가운데로 */}
      {labelPhotoOp > 0 && labelGone < 1 && (
        <AbsoluteFill style={{ perspective: 1600 }}>
          <Img src={staticFile('media/ep01/label-texture.jpg')}
            style={{
              position: 'absolute',
              left: lerp(W / 2 - 118, LBX, unwrap), top: lerp(BOT.top + 0.55 * BOT.h, LBY, unwrap),
              width: lerp(236, LB.w, unwrap), height: lerp(330, LB.h, unwrap),
              opacity: labelPhotoOp * r(f, unA - 4, unA + 4),
              transform: `rotateY(${(1 - unwrap) * 55}deg) rotate(${(1 - unwrap) * -4}deg)`,
              boxShadow: `0 ${20 * unwrap}px ${50 * unwrap}px rgba(40,25,10,${0.3 * unwrap})`,
              filter: 'saturate(0.75) sepia(0.12)',
            }} />
        </AbsoluteFill>
      )}

      {/* 3. 그린 라벨(라벨 좌표계) + DOUBLEWOOD 강조 */}
      {f >= unB && labelGone < 1 && (
        <svg width={W} height={H} style={{ position: 'absolute', inset: 0, opacity: 1 - labelGone }}>
          <defs>
            <path id="arc" d="M 90 340 A 900 900 0 0 1 1140 340" />
          </defs>
          <g transform={`translate(${LBX} ${LBY}) scale(${LK})`}>
            <rect x={0} y={0} width={1230} height={1717} rx={24} fill={PAPER} opacity={drawP(10, 45)} />
            <Draw d="M 24 0 L 1206 0 Q 1230 0 1230 24 L 1230 1693 Q 1230 1717 1206 1717 L 24 1717 Q 0 1717 0 1693 L 0 24 Q 0 0 24 0 Z" p={drawP(0, 40)} w={14} />
            <g fill={INK} opacity={drawP(15, 40)}>
              <text x={1080} y={80} fontFamily={display} fontSize={52} textAnchor="end">EST. 1892</text>
              <text fontFamily={display} fontSize={62} letterSpacing={3}><textPath href="#arc" startOffset="50%" textAnchor="middle">SINGLE MALT SCOTCH WHISKY</textPath></text>
              <text x={760} y={318} fontFamily={display} fontStyle="italic" fontSize={76} textAnchor="middle">Distilled at</text>
            </g>
            <g fill={INK} opacity={drawP(20, 45)}>
              <text x={115} y={490} fontFamily={display} fontWeight={700} fontSize={176} textLength={1000} lengthAdjust="spacingAndGlyphs">THE BALVENIE</text>
              <text x={640} y={610} fontFamily={display} fontStyle="italic" fontSize={82} textAnchor="middle">Distillery, Banffshire</text>
              <text x={1080} y={685} fontFamily={display} fontSize={52} textAnchor="end">SCOTLAND</text>
            </g>
            <g fill={INK} opacity={drawP(25, 50)}>
              <text x={235} y={815} fontFamily={display} fontWeight={700} fontSize={150} textLength={760} lengthAdjust="spacingAndGlyphs">DOUBLEWOOD</text>
              <text x={205} y={900} fontFamily={display} fontSize={54} textLength={820} lengthAdjust="spacingAndGlyphs">MATURED IN TWO DISTINCT CASKS</text>
              <text x={360} y={1000} fontFamily={display} fontSize={60}>AGED</text>
              <text x={505} y={1020} fontFamily={display} fontWeight={700} fontSize={150} fill="#6B4A36">12</text>
              <text x={660} y={1000} fontFamily={display} fontSize={60}>YEARS</text>
              <text x={330} y={1125} fontFamily={display} fontSize={48} textAnchor="middle">FIRST CASK</text>
              <text x={820} y={1125} fontFamily={display} fontSize={48} textAnchor="middle">SECOND CASK</text>
            </g>
            {/* 보조 선은 가늘게 */}
            {[
              'M 70 1112 L 170 1112', 'M 490 1112 L 525 1112', 'M 560 1112 L 650 1112', 'M 990 1112 L 1160 1112',
              'M 260 1480 L 1000 1480',
            ].map((d, i) => <Draw key={i} d={d} p={drawP(30, 55)} w={4} />)}
            {[0, 1, 2, 3, 4, 5].map((i) => <Draw key={`l${i}`} d={scribble(i < 2 ? 160 : 70, 500, 1175 + i * 50, i)} p={drawP(32 + i * 2, 60 + i * 2)} w={4} opacity={0.55} />)}
            {[0, 1, 2, 3, 4, 5].map((i) => <Draw key={`r${i}`} d={scribble(i < 2 ? 700 : 540, 1070, 1175 + i * 50, i + 9)} p={drawP(34 + i * 2, 62 + i * 2)} w={4} opacity={0.55} />)}
            {[0, 1, 2].map((i) => <Draw key={`b${i}`} d={scribble(300, 760, 1560 + i * 45, i + 20)} p={drawP(40, 70)} w={4} opacity={0.45} />)}
            {/* DOUBLEWOOD 강조: 굵은 마커 */}
            <Draw d="M 225 848 Q 610 833 1010 852" p={r(f, L(2).to - 40, L(2).to - 10)} w={22} color={C.amber} opacity={0.85} />
          </g>
        </svg>
      )}

      {/* 4. 캐스크: 라벨의 아이콘 자리에서 굴러 나와 크게 */}
      {caskVisible && (
        <svg width={W} height={H} style={{ position: 'absolute', inset: 0, opacity: caskOp }}>
          <defs>
            <filter id="wash" x="-10%" y="-10%" width="120%" height="120%">
              <feTurbulence type="fractalNoise" baseFrequency="0.08" numOctaves={2} seed={7} result="n" />
              <feDisplacementMap in="SourceGraphic" in2="n" scale={2.2} xChannelSelector="R" yChannelSelector="G" />
            </filter>
          </defs>
          {[{ c: c1, fill: BOURBON }, { c: c2, fill: SHERRY }].map(({ c, fill }, i) => (
            <g key={i} transform={`translate(${c.x} ${c.y}) rotate(${c.rot}) scale(${c.s})`}>
              <CaskShape fill={fill} fillOp={0.55 + 0.15 * roll} ow={lerp(3, 8, roll)} dw={lerp(1.2, 3.5, roll)} scale={c.s} />
            </g>
          ))}
          {/* 이름표는 작게(위계: 캐스크 > 이름) */}
          <g opacity={r(f, rollB, rollB + 20)} fontFamily={pen} fontSize={64} fill={INK} textAnchor="middle">
            <text x={T1.pos[0]} y={T1.pos[1] + 380}>첫 번째 캐스크</text>
            <text x={T2.pos[0]} y={T2.pos[1] + 380}>두 번째 캐스크</text>
          </g>
          <g opacity={flowOp}>
            <Draw d={`M ${FLOW.p0[0]} ${FLOW.p0[1]} Q ${FLOW.c[0]} ${FLOW.c[1]} ${FLOW.p2[0]} ${FLOW.p2[1]}`} p={flowP} w={9} color={C.amber} />
            <Draw d={`M ${FLOW.p2[0] - 44} ${FLOW.p2[1] - 22} L ${FLOW.p2[0]} ${FLOW.p2[1]} L ${FLOW.p2[0] - 20} ${FLOW.p2[1] - 46}`} p={r(f, flowA + 38, flowA + 48)} w={9} color={C.amber} />
            {drops > 0 && drops < 1 && [0, 0.15, 0.3].map((o) => {
              const t = Math.min(1, Math.max(0, drops * 1.45 - o));
              if (t <= 0 || t >= 1) return null;
              const u = 1 - t;
              const x = u * u * FLOW.p0[0] + 2 * u * t * FLOW.c[0] + t * t * FLOW.p2[0];
              const y = u * u * FLOW.p0[1] + 2 * u * t * FLOW.c[1] + t * t * FLOW.p2[1];
              return <circle key={o} cx={x} cy={y - 16} r={12} fill={BOURBON} />;
            })}
            <text x={924} y={650} fontFamily={pen} fontSize={170} fill={C.amber} textAnchor="middle" opacity={why}>왜?</text>
          </g>
        </svg>
      )}

      {/* 5. 캐스크 두 개가 병 하나로 모핑 */}
      {showMorph1 && (
        <svg width={W} height={H} style={{ position: 'absolute', inset: 0, opacity: 1 - r(f, toBotB - 4, toBotB + 12) }}>
          {[map.cask1ToBottle, map.cask2ToBottle].map((fn, i) => (
            <path key={i} d={fn(m1)} fill={i === 0 ? BOURBON : SHERRY} fillOpacity={0.35 * (1 - m1) + 0.2} stroke={INK} strokeWidth={8} strokeLinejoin="round" />
          ))}
        </svg>
      )}

      {/* 6. 병이 스코틀랜드로 모핑, 더프타운 */}
      {showMap && (
        <svg width={W} height={H} style={{ position: 'absolute', inset: 0 }}>
          <g transform={mapTf}>
            <g opacity={mapExtra} fill="none" stroke={INK} strokeLinejoin="round">
              {map.south.map((d, i) => <path key={`s${i}`} d={d} strokeWidth={2 / zs} opacity={0.35} />)}
              {map.islands.map((d, i) => <path key={`i${i}`} d={d} strokeWidth={3 / zs} opacity={0.7} />)}
            </g>
            <path d={map.bottleToMap(m2)} fill={BOURBON} fillOpacity={0.18 + 0.1 * (1 - m2)} stroke={INK} strokeWidth={8 / zs} strokeLinejoin="round"
              opacity={r(f, toMapA - 2, toMapA + 10)} />
            <circle cx={dx} cy={dy} r={(10 + 30 * (1 - dot)) / zs} fill={C.amber} opacity={dot} />
            <text x={dx + 26 / zs} y={dy + 14 / zs} fontFamily={pen} fontSize={64 / zs} fill={INK} opacity={town}>더프타운</text>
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
