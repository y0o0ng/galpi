// 스케치북 시험(30초, 도입 줄 1~4): 펼친 스케치북 위에 잉크 선이 그려지고 수채가 번진다.
// 선은 굵게(주 선 8px), 그리기는 2프레임씩 끊어 손맛을 내고, 선 전체가 4프레임마다 미세하게 떨린다.
// 타이밍은 events.json 한 곳에서 정하고 효과음 스크립트도 같은 파일을 읽는다. 방향이 정해지면 정식 장면으로 옮긴다.
import React from 'react';
import { AbsoluteFill, Audio, Easing, Sequence, interpolate, staticFile, useCurrentFrame } from 'remotion';
import { loadFont as loadPen } from '@remotion/google-fonts/NanumPenScript';
import { loadFont as loadGaegu } from '@remotion/google-fonts/Gaegu';
import profile from '../../blender/bottle_profile.json';
import ev from './events.json';
import { caskDetail, caskOutline } from '../parts/shapes';
import { LINES } from '../episode01/timeline';
import { C } from '../style';

const pen = loadPen('normal', { weights: ['400'] }).fontFamily;
const gaegu = loadGaegu('normal', { weights: ['700'] }).fontFamily;

const INK = '#2A211B';
const AMBER = C.amber;
const BOURBON = '#C9822E';
const SHERRY = '#7E2E1F';
const PAPER = '#EDE3CC';
const WORLD_W = 3600;
const E = ev.events as Record<string, { from: number; to: number }>;

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
/** 이벤트 진행도(0~1). 끊어 그린 프레임 기준. */
const prog = (f: number, key: string) => clamp01((f - E[key].from) / (E[key].to - E[key].from));

// ── 병: 사진 실루엣에서 뽑은 높이별 반지름으로 외곽선을 만든다 ──
const B = { cx: 620, top: 130, h: 880 };
const prof = (profile.profile as { y: number; r: number }[]).filter((_, i) => i % 2 === 0);
const bx = (r: number, side: 1 | -1) => B.cx + side * r * B.h;
const by = (y: number) => B.top + y * B.h;
const BOTTLE_D = (() => {
  const right = prof.map((p) => `${bx(p.r, 1).toFixed(1)} ${by(p.y).toFixed(1)}`);
  const left = [...prof].reverse().map((p) => `${bx(p.r, -1).toFixed(1)} ${by(p.y).toFixed(1)}`);
  return `M ${right.join(' L ')} L ${left.join(' L ')} Z`;
})();
const CAP_Y = by(0.15);
const LABEL = { x0: B.cx - 130, x1: B.cx + 130, y0: by(0.56), y1: by(0.8) };

// ── 캐스크 두 개(오른쪽 페이지) ──
const K1 = { cx: 2240, cy: 700, w: 400, h: 520 };
const K2 = { cx: 3080, cy: 700, w: 400, h: 520 };
const FLOW = { p0: [2330, 440], c: [2660, 300], p2: [2990, 440] };
const flowAt = (t: number) => {
  const u = 1 - t;
  return [0, 1].map((i) => u * u * FLOW.p0[i] + 2 * u * t * FLOW.c[i] + t * t * FLOW.p2[i]);
};

/** 잉크 선 하나를 a→b 진행도만큼 그린다. */
const Ink: React.FC<{ d: string; p: number; w?: number; color?: string; opacity?: number }> = ({ d, p, w = 8, color = INK, opacity = 1 }) =>
  p <= 0 ? null : (
    <path d={d} pathLength={1} strokeDasharray="1 1" strokeDashoffset={1 - p} fill="none" stroke={color} strokeWidth={w}
      strokeLinecap="round" strokeLinejoin="round" opacity={opacity} />
  );

/** 손글씨: 왼쪽부터 써지듯 드러난다. */
let clipN = 0;
const Hand: React.FC<{ text: string; x: number; y: number; size: number; p: number; font?: string; color?: string; anchor?: 'start' | 'middle' }> = ({
  text, x, y, size, p, font = pen, color = INK, anchor = 'start',
}) => {
  if (p <= 0) return null;
  const w = text.length * size * 0.62;
  const x0 = anchor === 'middle' ? x - w / 2 : x;
  const id = `hand-${clipN++}`;
  return (
    <g>
      <clipPath id={id}><rect x={x0 - 10} y={y - size * 1.1} width={(w + 20) * p} height={size * 1.5} /></clipPath>
      <text x={x} y={y} fontFamily={font} fontSize={size} fill={color} textAnchor={anchor} clipPath={`url(#${id})`}>{text}</text>
    </g>
  );
};

/** 수채 번짐: 모양 안을 아래에서 위로(또는 왼쪽에서) 채운다. */
const Wash: React.FC<{ d: string; p: number; color: string; box: [number, number, number, number]; opacity?: number; id: string }> = ({ d, p, color, box, opacity = 0.55, id }) => {
  if (p <= 0) return null;
  const [x, y, w, h] = box;
  return (
    <g filter="url(#wash)" style={{ mixBlendMode: 'multiply' }}>
      <clipPath id={id}><rect x={x - 40} y={y + h * (1 - p) - 20} width={w + 80} height={h * p + 60} /></clipPath>
      <g clipPath={`url(#${id})`}>
        <path d={d} fill={color} opacity={opacity} />
        <path d={d} fill="none" stroke={color} strokeWidth={10} opacity={opacity * 0.6} />
      </g>
    </g>
  );
};

const Paper: React.FC = () => (
  <g>
    <rect x={0} y={0} width={WORLD_W} height={1080} fill={PAPER} />
    {/* 가운데 접힌 곳 그림자 */}
    <defs>
      <linearGradient id="gutter" x1="0" x2="1">
        <stop offset="0" stopColor="#000" stopOpacity={0} />
        <stop offset="0.5" stopColor="#3B2A1A" stopOpacity={0.22} />
        <stop offset="1" stopColor="#000" stopOpacity={0} />
      </linearGradient>
    </defs>
    <rect x={1740} y={0} width={120} height={1080} fill="url(#gutter)" />
    {/* 커피 자국·테이프·옅게 남은 앞 스케치(화면을 비우지 않는 바탕 층) */}
    <g filter="url(#wash)" opacity={0.16}>
      <circle cx={1560} cy={190} r={105} fill="none" stroke="#7A4A22" strokeWidth={12} />
      <circle cx={3420} cy={900} r={80} fill="none" stroke="#7A4A22" strokeWidth={9} />
    </g>
    <g opacity={0.32} filter="url(#boil)">
      {/* 보리 이삭 */}
      <path d="M 210 1050 Q 220 900 255 760" fill="none" stroke={INK} strokeWidth={5} strokeLinecap="round" />
      {[0, 1, 2, 3, 4, 5].map((i) => {
        const y = 790 + i * 38;
        const x = 250 - i * 6;
        return (
          <g key={i}>
            <ellipse cx={x - 22} cy={y} rx={22} ry={11} transform={`rotate(-35 ${x - 22} ${y})`} fill="none" stroke={INK} strokeWidth={4} />
            <ellipse cx={x + 20} cy={y + 14} rx={22} ry={11} transform={`rotate(35 ${x + 20} ${y + 14})`} fill="none" stroke={INK} strokeWidth={4} />
          </g>
        );
      })}
      {/* 글렌캐런 잔 */}
      <path d="M 1500 800 Q 1470 900 1525 965 L 1535 1000 Q 1490 1010 1490 1022 L 1640 1022 Q 1640 1010 1595 1000 L 1605 965 Q 1660 900 1630 800"
        fill="none" stroke={INK} strokeWidth={5} strokeLinecap="round" />
      <text x={130} y={90} fontFamily={pen} fontSize={44} fill={INK}>p. 12</text>
      <text x={3380} y={90} fontFamily={pen} fontSize={44} fill={INK}>p. 13</text>
    </g>
  </g>
);

export const SketchTest: React.FC = () => {
  clipN = 0;
  const frame = useCurrentFrame();
  const f = Math.floor(frame / 2) * 2; // 2프레임씩 끊어 그린다
  const boilSeed = Math.floor(frame / 4) % 3;

  const pan = interpolate(frame, [E.pan.from, E.pan.to], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.bezier(0.65, 0, 0.35, 1) });
  const camX = pan * 1680;
  const z = 1.02 + 0.035 * (frame / ev.total);
  const transform = `translate(${960 - (camX + 960) * z}px, ${540 - 540 * z}px) scale(${z})`;

  // 원 표시: 라벨의 DOUBLEWOOD를 두 바퀴 감는다
  const circleD = (() => {
    const pts: string[] = [];
    for (let i = 0; i <= 80; i++) {
      const a = -Math.PI * 0.9 + (i / 80) * Math.PI * 3.8;
      const k = 1 + 0.06 * Math.sin(i * 0.7);
      pts.push(`${(B.cx + Math.cos(a) * 165 * k).toFixed(1)} ${(722 + Math.sin(a) * 52 * k + i * 0.15).toFixed(1)}`);
    }
    return `M ${pts.join(' L ')}`;
  })();

  const k1 = caskOutline(K1.cx, K1.cy, K1.w, K1.h);
  const k2 = caskOutline(K2.cx, K2.cy, K2.w, K2.h);
  const k1d = caskDetail(K1.cx, K1.cy, K1.w, K1.h);
  const k2d = caskDetail(K2.cx, K2.cy, K2.w, K2.h);
  const pC1 = prog(f, 'cask1');
  const pC2 = prog(f, 'cask2');
  const hatch = Array.from({ length: 9 }, (_, i) => {
    const x = B.cx + 40 + i * 16;
    return `M ${x} ${by(0.47)} L ${x + 60} ${by(0.97)}`;
  });
  const photoP = prog(frame, 'photo');
  const photoS = 1 + 0.15 * (1 - photoP);

  return (
    <AbsoluteFill style={{ background: '#2B2118' }}>
      {LINES.slice(0, 4).map((l) => (
        <Sequence key={l.n} from={l.from} durationInFrames={l.to - l.from + 6} layout="none">
          <Audio src={staticFile(l.file)} />
        </Sequence>
      ))}
      <Audio src={staticFile('sfx/sketch-test.wav')} />
      <div style={{ position: 'absolute', left: 0, top: 0, width: WORLD_W, height: 1080, transformOrigin: '0 0', transform }}>
        <svg width={WORLD_W} height={1080}>
          <defs>
            <filter id="boil" x="-5%" y="-5%" width="110%" height="110%">
              <feTurbulence type="fractalNoise" baseFrequency="0.018" numOctaves={2} seed={boilSeed} result="n" />
              <feDisplacementMap in="SourceGraphic" in2="n" scale={5} xChannelSelector="R" yChannelSelector="G" />
            </filter>
            <filter id="wash" x="-10%" y="-10%" width="120%" height="120%">
              <feTurbulence type="fractalNoise" baseFrequency="0.011" numOctaves={3} seed={7} result="n" />
              <feDisplacementMap in="SourceGraphic" in2="n" scale={24} xChannelSelector="R" yChannelSelector="G" result="d" />
              <feTurbulence type="fractalNoise" baseFrequency="0.09" numOctaves={2} seed={2} result="g" />
              <feColorMatrix in="g" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -0.45 1.15" result="gm" />
              <feComposite in="d" in2="gm" operator="in" />
            </filter>
            <clipPath id="bottleClip"><path d={BOTTLE_D} /></clipPath>
          </defs>
          <Paper />

          {/* ── 왼쪽 페이지: 병과 판매 1위 ── */}
          <Wash id="liq" d={BOTTLE_D} p={prog(f, 'liquid')} color={BOURBON} box={[B.cx - 160, by(0.3), 320, by(0.99) - by(0.3)]} opacity={0.75} />
          <g filter="url(#boil)">
            <Ink d={BOTTLE_D} p={prog(f, 'bottle')} />
            <g transform="translate(3 2)"><Ink d={BOTTLE_D} p={prog(f, 'bottle2')} w={3.5} opacity={0.55} /></g>
            <Ink d={`M ${bx(0.07, -1)} ${CAP_Y} L ${bx(0.07, 1)} ${CAP_Y}`} p={prog(f, 'bottle2')} w={6} />
            <g clipPath="url(#bottleClip)">
              {hatch.map((d, i) => <Ink key={i} d={d} p={clamp01(prog(f, 'hatch') * 9 - i)} w={3.5} opacity={0.6} />)}
            </g>
            {/* 라벨 */}
            <Ink d={`M ${LABEL.x0} ${LABEL.y0} Q ${B.cx} ${LABEL.y0 + 14} ${LABEL.x1} ${LABEL.y0} L ${LABEL.x1} ${LABEL.y1} Q ${B.cx} ${LABEL.y1 + 14} ${LABEL.x0} ${LABEL.y1} Z`}
              p={prog(f, 'label')} w={6} />
            <Hand text="THE BALVENIE" x={B.cx} y={668} size={30} p={prog(f, 'labelText') * 3} font={gaegu} anchor="middle" />
            <Hand text="DOUBLEWOOD" x={B.cx} y={738} size={44} p={prog(f, 'labelText') * 3 - 1} font={gaegu} anchor="middle" />
            <Hand text="12 years" x={B.cx} y={806} size={40} p={prog(f, 'labelText') * 3 - 2} font={gaegu} anchor="middle" />

            <Hand text="2026 · 가을" x={990} y={330} size={78} p={prog(f, 'noteYear')} />
            <Hand text="판매 1위" x={970} y={580} size={250} p={prog(f, 'noteRank')} />
            <Ink d="M 980 625 Q 1300 600 1660 640" p={prog(f, 'rankLine')} w={11} color={AMBER} />
            <Hand text="한 온라인 주류 판매처 기준" x={990} y={730} size={68} p={prog(f, 'noteSource')} color="#5A4A3C" />
          </g>
          <Ink d={circleD} p={prog(f, 'circle')} w={10} color={AMBER} opacity={0.9} />

          {/* ── 페이지를 건너가는 화살표 ── */}
          <g filter="url(#boil)">
            <Ink d="M 800 690 C 1150 620, 1500 420, 1900 300" p={prog(f, 'arrow')} w={7} />
            <Ink d="M 1860 268 L 1902 300 L 1852 318" p={clamp01(prog(f, 'arrow') * 4 - 3)} w={7} />
          </g>

          {/* ── 오른쪽 페이지: 맛 → 방법, 캐스크 두 개 ── */}
          <Wash id="w1" d={k1} p={prog(f, 'wash1')} color={BOURBON} box={[K1.cx - 220, K1.cy - 260, 440, 520]} opacity={0.7} />
          <Wash id="w2" d={k2} p={prog(f, 'wash2')} color={SHERRY} box={[K2.cx - 220, K2.cy - 260, 440, 520]} opacity={0.72} />
          <g filter="url(#boil)">
            <Hand text="맛의 이름?" x={1990} y={220} size={96} p={prog(f, 'taste')} color="#5A4A3C" />
            <Hand text="방법의 이름" x={2560} y={220} size={128} p={prog(f, 'method')} />
            <Ink d="M 2560 252 Q 2850 236 3180 262" p={prog(f, 'methodLine')} w={10} color={AMBER} />

            <Ink d={k1} p={pC1} />
            {[...k1d.hoops, ...k1d.staves].map((d, i) => <Ink key={`a${i}`} d={d} p={clamp01(((pC1 - 0.4) / 0.6) * 1.7 - i * 0.1)} w={5} />)}
            <Ink d={k2} p={pC2} />
            {[...k2d.hoops, ...k2d.staves].map((d, i) => <Ink key={`b${i}`} d={d} p={clamp01(((pC2 - 0.4) / 0.6) * 1.7 - i * 0.1)} w={5} />)}
            <Hand text="① 첫 번째 캐스크" x={K1.cx} y={1040} size={66} p={prog(f, 'num') * 2} anchor="middle" />
            <Hand text="② 두 번째 캐스크" x={K2.cx} y={1040} size={66} p={prog(f, 'num') * 2 - 1} anchor="middle" />

            <Hand text="버번 캐스크" x={1745} y={700} size={56} p={prog(f, 'photoNote')} color="#5A4A3C" />
            <Ink d={`M ${FLOW.p0[0]} ${FLOW.p0[1]} Q ${FLOW.c[0]} ${FLOW.c[1]} ${FLOW.p2[0]} ${FLOW.p2[1]}`} p={prog(f, 'flow')} w={8} color={AMBER} />
            <Ink d="M 2950 420 L 2992 442 L 2962 478" p={clamp01(prog(f, 'flow') * 4 - 3)} w={8} color={AMBER} />
            <Hand text="옮겨서 마무리" x={2660} y={640} size={86} p={prog(f, 'finish') * 2} anchor="middle" />
            <Hand text="= finish" x={2660} y={740} size={86} p={prog(f, 'finish') * 2 - 1} anchor="middle" color={AMBER} />
          </g>
          <Ink d="M 1980 192 Q 2200 210 2450 196" p={prog(f, 'strike')} w={9} color={AMBER} />

          {/* 흘러가는 위스키 방울 */}
          {prog(f, 'drops') > 0 && prog(f, 'drops') < 1 &&
            [0, 0.12, 0.24, 0.36].map((o) => {
              const t = clamp01(prog(f, 'drops') * 1.4 - o);
              if (t <= 0 || t >= 1) return null;
              const [x, y] = flowAt(t);
              return <circle key={o} cx={x} cy={y - 18} r={13} fill={BOURBON} opacity={0.85} filter="url(#boil)" />;
            })}

          {/* 테이프로 붙인 사진 */}
          {photoP > 0 && (
            <g transform={`translate(1880 520) rotate(-5) scale(${photoS}) translate(-1880 -520)`} opacity={photoP}>
              <rect x={1762} y={418} width={250} height={200} fill="#000" opacity={0.18} transform="translate(8 10)" />
              <rect x={1752} y={408} width={260} height={210} fill="#F6F0E2" />
              <image href={staticFile('media/ep01/bourbon-barrels.jpg')} x={1764} y={420} width={236} height={186} preserveAspectRatio="xMidYMid slice"
                style={{ filter: 'grayscale(0.45) sepia(0.35) contrast(1.05)' }} />
              <rect x={1720} y={396} width={110} height={34} fill="#E8DDBF" opacity={0.85} transform="rotate(-18 1775 413)" />
              <rect x={1940} y={598} width={110} height={34} fill="#E8DDBF" opacity={0.85} transform="rotate(-14 1995 615)" />
            </g>
          )}
        </svg>
      </div>
      {/* 종이 결 */}
      <svg width={1920} height={1080} style={{ position: 'absolute', inset: 0, opacity: 0.22, mixBlendMode: 'multiply' }}>
        <filter id="paperGrain">
          <feTurbulence type="fractalNoise" baseFrequency="0.75" numOctaves={3} seed={5} />
          <feColorMatrix type="saturate" values="0" />
        </filter>
        <rect width={1920} height={1080} filter="url(#paperGrain)" />
      </svg>
      <AbsoluteFill style={{ boxShadow: 'inset 0 0 180px rgba(40,25,10,0.35)' }} />
    </AbsoluteFill>
  );
};
