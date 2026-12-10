// 3번 구간 "동생으로 태어난 증류소".
// 지도와 사진 인화지를 큰 종이(보드) 한 장 위에 놓고, 카메라가 그 위를 움직인다.
// 사진은 화면을 채우는 슬라이드가 아니라 떨어져 놓이는 물건이고, 카메라가 그 안으로 들어가거나 물러나며 이어진다.
import React, { useMemo } from 'react';
import { AbsoluteFill, Audio, Img, Sequence, interpolate, staticFile, useCurrentFrame } from 'remotion';
import { geoMercator, geoPath } from 'd3-geo';
import { loadFont as loadPen } from '@remotion/google-fonts/NanumPenScript';
import britain from '../data/britain.json';
import { display, sans } from '../style';
import { ease } from '../parts/shapes';
import { LINES } from './timeline';

const pen = loadPen('normal', { weights: ['400'] }).fontFamily;

const W = 1920;
const H = 1080;
const INK = '#2A211B';
const PAPER = '#EDE3CC';
const RED = '#8A2E1E';
const M = 'media/ep01';

const r = (f: number, a: number, b: number) =>
  interpolate(f, [a, b], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: ease });
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

type Ring = [number, number][];
const units = (britain as unknown as { units: Record<string, Ring[]> }).units;

const S3 = LINES.filter((l) => l.section.startsWith('3'));
const L = (i: number) => S3[i]; // 0 더프타운 · 1 글렌피딕 · 2 발베니 · 3 저택 · 4 연표 · 5 증류기 · 6 출처
export const SECTION3_FROM = S3[0].from;
export const SECTION3_FRAMES = S3[S3.length - 1].to + 45 - SECTION3_FROM;

const DUFFTOWN: [number, number] = [-3.13, 57.447];
const LAGAVULIN: [number, number] = [-6.126, 55.636];
const GLEN_ALBYN: [number, number] = [-4.24, 57.477];

// ── 보드 위 인화지 자리(보드 좌표. 지도는 0..1920 × 0..1080에 있다) ──
type Print = { x: number; y: number; w: number; h: number; rot: number; src: string; pos?: string };
const P = {
  duff: { x: 1650, y: 430, w: 640, h: 430, rot: -2, src: 'dufftown-clock.jpg' },
  glen: { x: 2600, y: 400, w: 700, h: 470, rot: 2, src: 'glenfiddich.jpg' },
  balv: { x: 3480, y: 440, w: 760, h: 510, rot: -1.5, src: 'balvenie-distillery.jpg', pos: '50% 62%' },
  house: { x: 3330, y: 1180, w: 700, h: 470, rot: 2.5, src: 'balvenie-rooftops.jpg' },
  still: { x: 2420, y: 1180, w: 700, h: 525, rot: -2, src: 'stills.jpg', pos: '50% 40%' },
} satisfies Record<string, Print>;

const Wobble: React.FC<{ id: string; f: number; scale?: number }> = ({ id, f, scale = 4 }) => (
  <filter id={id}>
    <feTurbulence type="fractalNoise" baseFrequency="0.03" numOctaves={2} seed={Math.floor(f / 3) % 6} />
    <feDisplacementMap in="SourceGraphic" scale={scale} />
  </filter>
);

/** 인화지 한 장: 흰 테두리, 그림자, 떨어져 놓이는 움직임. old=true면 오래된 인화지(누런 테·얼룩·세피아). */
const PrintCard: React.FC<{ p: Print; f: number; drop: number; old?: boolean; children?: React.ReactNode }> = ({ p, f, drop, old, children }) => {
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
const Tag: React.FC<{ f: number; at: number; out: number; big: string; small?: string; top?: boolean }> = ({ f, at, out, big, small, top }) => {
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
const Hand: React.FC<{ x: number; y: number; f: number; a: number; b: number; size: number; color?: string; children: React.ReactNode; rot?: number }> = ({
  x, y, f, a, b, size, color = INK, children, rot = 0,
}) => (
  <div style={{ position: 'absolute', left: x, top: y, fontFamily: pen, fontSize: size, lineHeight: 1, color, whiteSpace: 'nowrap',
    transform: `rotate(${rot}deg)`, clipPath: `inset(-20% ${100 - r(f, a, b) * 100}% -20% -5%)` }}>{children}</div>
);

// 카메라 키: 보드의 어느 점(x, y)을 화면 가운데에 두고 몇 배(s)로 볼지
type Key = { f: number; x: number; y: number; s: number };
function camera(f: number, keys: Key[]) {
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

const potStill = (x: number, y: number, k: number) =>
  `M ${x - 14 * k} ${y + 18 * k} Q ${x - 22 * k} ${y} ${x - 10 * k} ${y - 8 * k} L ${x - 4 * k} ${y - 22 * k} L ${x + 16 * k} ${y - 30 * k} L ${x + 17 * k} ${y - 26 * k} L ${x + 3 * k} ${y - 18 * k} L ${x + 10 * k} ${y - 8 * k} Q ${x + 22 * k} ${y} ${x + 14 * k} ${y + 18 * k} Z`;

export const Section3: React.FC<{ withVoice?: boolean }> = ({ withVoice = true }) => {
  const f = useCurrentFrame() + SECTION3_FROM;

  const map = useMemo(() => {
    const projection = geoMercator().fitExtent([[W / 2 - 520, 30], [W / 2 + 520, 1050]], { type: 'Polygon', coordinates: [units.Scotland[0]] });
    const path = geoPath(projection);
    const ring = (x: Ring) => path({ type: 'Polygon', coordinates: [x] }) ?? '';
    return {
      mainland: ring(units.Scotland[0]),
      islands: units.Scotland.slice(1).map(ring),
      south: [...units.England, ...units.Wales].map(ring),
      duff: projection(DUFFTOWN) as [number, number],
      laga: projection(LAGAVULIN) as [number, number],
      albyn: projection(GLEN_ALBYN) as [number, number],
    };
  }, []);
  const [dx, dy] = map.duff;

  const cam = camera(f, [
    { f: SECTION3_FROM, x: W / 2, y: H / 2, s: 1 },
    { f: L(0).from + 5, x: W / 2, y: H / 2, s: 1 },
    { f: L(0).from + 45, x: dx + 280, y: dy + 70, s: 1.6 },
    { f: L(0).from + 68, x: dx + 280, y: dy + 70, s: 1.6 },
    { f: L(0).from + 100, x: P.duff.x, y: P.duff.y, s: 2.75 },
    { f: L(1).from - 2, x: P.duff.x, y: P.duff.y, s: 2.75 },
    { f: L(1).from + 32, x: P.glen.x, y: P.glen.y, s: 2.5 },
    { f: L(1).from + 140, x: P.glen.x, y: P.glen.y, s: 2.5 },
    { f: L(1).from + 175, x: 3040, y: 430, s: 1.05 },
    { f: L(2).from - 4, x: 3040, y: 430, s: 1.05 },
    { f: L(2).from + 24, x: P.balv.x, y: P.balv.y + 40, s: 2.5 },
    { f: L(3).from - 4, x: P.balv.x, y: P.balv.y + 40, s: 2.6 },
    { f: L(3).from + 32, x: P.house.x, y: P.house.y, s: 2.5 },
    { f: L(3).from + 150, x: P.house.x, y: P.house.y, s: 2.4 },
    { f: L(3).from + 190, x: P.house.x + 120, y: P.house.y + 60, s: 1.5 },
    { f: L(4).from - 2, x: P.house.x + 150, y: P.house.y + 60, s: 1.5 },
    { f: L(4).from + 30, x: 3880, y: 1170, s: 1.45 },
    { f: L(5).from - 6, x: 3880, y: 1170, s: 1.45 },
    { f: L(5).from + 26, x: P.still.x, y: P.still.y, s: 2.6 },
    { f: L(6).from - 16, x: P.still.x, y: P.still.y, s: 2.7 },
    { f: L(6).from + 34, x: W / 2, y: H / 2, s: 1 },
  ]);
  const boardTf = `translate(${W / 2}px, ${H / 2}px) scale(${cam.s}) translate(${-cam.x}px, ${-cam.y}px)`;
  const undim = r(f, SECTION3_FROM, SECTION3_FROM + 15);

  // 끝: 두 출처에서 선과 증류기가 더프타운으로 온다
  const laga = r(f, L(6).from + 34, L(6).from + 54);
  const lagaLine = r(f, L(6).from + 54, L(6).from + 130);
  const albyn = r(f, L(6).from + 130, L(6).from + 148);
  const albynLine = r(f, L(6).from + 148, L(6).from + 210);
  const routes = [
    { p: map.laga, s: laga, l: lagaLine, bend: [-60, -160] },
    { p: map.albyn, s: albyn, l: albynLine, bend: [0, -90] },
  ].map(({ p, s, l, bend }) => {
    const [x0, y0] = p;
    const cx = (x0 + dx) / 2 + bend[0];
    const cy = Math.min(y0, dy) + bend[1];
    const q = (t: number) => [(1 - t) ** 2 * x0 + 2 * (1 - t) * t * cx + t * t * dx, (1 - t) ** 2 * y0 + 2 * (1 - t) * t * cy + t * t * dy];
    return { x0, y0, cx, cy, s, l, tip: q(l) };
  });

  return (
    <AbsoluteFill style={{ background: PAPER, overflow: 'hidden' }}>
      <div style={{ position: 'absolute', left: 0, top: 0, width: 5000, height: 2000, transformOrigin: '0 0', transform: boardTf }}>
        {/* 종이 보드 */}
        <div style={{ position: 'absolute', left: -2000, top: -2000, width: 9000, height: 6000, background: PAPER }} />
        <Img src={staticFile(`${M}/ai/wash.png`)} style={{ position: 'absolute', left: 1900, top: -200, width: 3200, height: 2200, objectFit: 'cover', opacity: 0.18, mixBlendMode: 'multiply' }} />

        {/* 지도 */}
        <svg width={W} height={H} style={{ position: 'absolute', left: 0, top: 0, overflow: 'visible' }}>
          <defs>
            <Wobble id="s3wob" f={f} />
            <clipPath id="s3land"><path d={map.mainland} /></clipPath>
          </defs>
          {[...map.south, ...map.islands].map((d, i) => (
            <path key={i} d={d} fill="#D9B984" fillOpacity={0.45} stroke={INK} strokeWidth={2.5} strokeLinejoin="round" opacity={0.85} />
          ))}
          <g clipPath="url(#s3land)">
            <image href={staticFile(`${M}/ai/wash.png`)} x={W / 2 - 700} y={0} width={1400} height={H} preserveAspectRatio="xMidYMid slice" style={{ filter: 'brightness(1.1) saturate(0.7)' }} />
          </g>
          <path d={map.mainland} fill="none" stroke={INK} strokeWidth={6} strokeLinejoin="round" filter="url(#s3wob)" />
          {routes.map(({ x0, y0, cx, cy, s, l, tip }, i) => (
            <g key={i} opacity={s}>
              <path d={`M ${x0} ${y0} Q ${cx} ${cy} ${dx} ${dy}`} fill="none" stroke={RED} strokeWidth={6} strokeLinecap="round" pathLength={1}
                strokeDasharray={`${l} 1`} filter="url(#s3wob)" />
              <circle cx={x0} cy={y0} r={12} fill={RED} stroke={PAPER} strokeWidth={4} />
              {l > 0 && l < 1 && <path d={potStill(tip[0], tip[1] - 26, 1.3)} fill="#B8762E" stroke={INK} strokeWidth={3} strokeLinejoin="round" />}
            </g>
          ))}
          <circle cx={dx} cy={dy} r={13} fill={RED} stroke={PAPER} strokeWidth={4} />
          {/* 더프타운에서 인화지로 가는 점선 */}
          <path d={`M ${dx} ${dy} Q ${dx + 160} ${dy - 40} ${P.duff.x - P.duff.w / 2 + 10} ${P.duff.y - 60}`} fill="none" stroke={INK} strokeWidth={2.5}
            strokeDasharray="8 8" opacity={r(f, L(0).from + 30, L(0).from + 45) * (1 - r(f, L(6).from + 10, L(6).from + 30))} />
        </svg>

        {/* 지도 이름표 */}
        {[
          { p: map.duff, s: r(f, L(0).from + 15, L(0).from + 35) * (1 - r(f, L(0).from + 70, L(0).from + 85)) + r(f, L(6).from + 25, L(6).from + 45), t: '더프타운', sub: '스페이사이드', ox: -110, oy: 34 },
          { p: map.laga, s: laga, t: '라가불린', sub: '아일라 섬', ox: -330, oy: 40 },
          { p: map.albyn, s: albyn, t: '글렌 앨빈', sub: '인버네스', ox: -300, oy: -150 },
        ].map(({ p, s, t, sub, ox, oy }) => (
          <div key={t} style={{ position: 'absolute', left: p[0] + ox, top: p[1] + oy, opacity: Math.min(1, s), background: 'rgba(237,227,204,0.95)', padding: '8px 18px', borderRadius: 10,
            boxShadow: '0 6px 18px rgba(40,25,10,0.25)', minWidth: 230 }}>
            <div style={{ fontFamily: sans, fontWeight: 500, fontSize: 40, color: INK }}>{t}</div>
            <div style={{ fontFamily: sans, fontWeight: 400, fontSize: 26, color: '#6B5540' }}>{sub}</div>
          </div>
        ))}
        {f >= L(6).from && (
          <div style={{ position: 'absolute', left: map.laga[0] - 360, top: map.laga[1] - 330, width: 260, height: 260, borderRadius: '50%', overflow: 'hidden',
            border: `6px solid ${PAPER}`, boxShadow: '0 12px 30px rgba(30,15,5,0.4)', opacity: r(f, L(6).from + 40, L(6).from + 60) }}>
            <Img src={staticFile(`${M}/lagavulin.jpg`)} style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: '62% 40%', transform: 'scale(1.6)' }} />
          </div>
        )}

        {/* 인화지들 */}
        <PrintCard p={P.duff} f={f} drop={L(0).from + 38} />
        <PrintCard p={P.glen} f={f} drop={L(1).from + 4} />
        <PrintCard p={P.balv} f={f} drop={L(1).from + 150}>
          {/* 지붕 글자에 마커 밑줄 */}
          <div style={{ position: 'absolute', left: '41%', top: '62%', height: 12, width: `${25 * r(f, L(2).from + 30, L(2).from + 55)}%`, borderRadius: 6,
            background: '#E2A85A', transform: 'rotate(-1.2deg)', opacity: 0.9 }} />
        </PrintCard>
        <PrintCard p={P.house} f={f} drop={L(3).from + 12} old />
        <PrintCard p={P.still} f={f} drop={L(5).from + 6} />

        {/* 글렌피딕 → 발베니 화살표, 연표 화살표 */}
        <svg width={5000} height={2000} style={{ position: 'absolute', left: 0, top: 0, overflow: 'visible' }}>
          <path d="M 2980 190 Q 3040 120 3110 190" fill="none" stroke={RED} strokeWidth={6} strokeLinecap="round" pathLength={1}
            strokeDasharray={`${r(f, L(1).from + 165, L(1).from + 190)} 1`} />
          <path d="M 3088 168 L 3112 192 L 3082 198" fill="none" stroke={RED} strokeWidth={6} strokeLinecap="round" strokeLinejoin="round" opacity={r(f, L(1).from + 188, L(1).from + 192)} />
          <path d="M 3800 1110 L 3800 1260" fill="none" stroke={INK} strokeWidth={5} strokeLinecap="round" pathLength={1}
            strokeDasharray={`${r(f, L(4).from + 70, L(4).from + 140)} 1`} />
          <path d="M 3782 1240 L 3800 1262 L 3818 1240" fill="none" stroke={INK} strokeWidth={5} strokeLinecap="round" strokeLinejoin="round" opacity={r(f, L(4).from + 138, L(4).from + 142)} />
        </svg>
        <Hand x={2975} y={40} f={f} a={L(1).from + 180} b={L(1).from + 200} size={84} color={RED}>바로 옆</Hand>
        <Hand x={2990} y={1440} f={f} a={L(3).from + 120} b={L(3).from + 175} size={72} rot={2}>18세기 저택 → 증류소</Hand>
        <Hand x={3740} y={930} f={f} a={L(4).from + 5} b={L(4).from + 30} size={160}>1892</Hand>
        <Hand x={4040} y={985} f={f} a={L(4).from + 25} b={L(4).from + 45} size={70} color="#6B5540">공사 시작</Hand>
        <Hand x={3830} y={1155} f={f} a={L(4).from + 90} b={L(4).from + 120} size={76} color={RED}>15개월</Hand>
        <Hand x={3700} y={1275} f={f} a={L(4).from + 150} b={L(4).from + 185} size={160}>1893. 5. 1</Hand>
        <Hand x={3740} y={1430} f={f} a={L(4).from + 185} b={L(4).from + 205} size={70} color="#6B5540">첫 증류</Hand>
      </div>

      {/* 카메라가 인화지 안에 있을 때의 이름표 */}
      <Tag f={f} at={L(0).from + 100} out={L(1).from + 2} big="DUFFTOWN" small="스코틀랜드 북동쪽, 스페이사이드" />
      <Tag f={f} at={L(1).from + 34} out={L(1).from + 145} big="GLENFIDDICH" small="윌리엄 그랜트의 첫 번째 증류소" />
      <Tag f={f} at={L(2).from + 22} out={L(3).from + 2} big="THE BALVENIE" small="두 번째 증류소" top />
      <Tag f={f} at={L(3).from + 36} out={L(3).from + 150} big="BALVENIE NEW HOUSE" small="18세기에 지은 저택" />
      <Tag f={f} at={L(5).from + 30} out={L(6).from - 14} big="STILL" small="증류기 · 증류소의 심장" />

      <AbsoluteFill style={{ background: `rgba(34,18,6,${0.6 * (1 - undim)})`, pointerEvents: 'none' }} />
      <AbsoluteFill style={{ pointerEvents: 'none', background: 'radial-gradient(ellipse at 50% 45%, rgba(0,0,0,0) 55%, rgba(40,22,8,0.35) 100%)' }} />

      {withVoice && S3.map((l) => (
        <Sequence key={l.n} from={l.from - SECTION3_FROM} durationInFrames={l.to - l.from + 2}>
          <Audio src={staticFile(l.file)} />
        </Sequence>
      ))}
    </AbsoluteFill>
  );
};
