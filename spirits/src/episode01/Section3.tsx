// 3번 구간 "동생으로 태어난 증류소".
// 지도와 사진 인화지를 큰 종이(보드) 한 장 위에 놓고, 카메라가 그 위를 움직인다.
// 사진은 화면을 채우는 슬라이드가 아니라 떨어져 놓이는 물건이고, 카메라가 그 안으로 들어가거나 물러나며 이어진다.
import React, { useMemo } from 'react';
import { AbsoluteFill, Audio, Img, Sequence, staticFile, useCurrentFrame } from 'remotion';
import { geoMercator, geoPath } from 'd3-geo';
import britain from '../data/britain.json';
import { sans } from '../style';
import { Hand, PrintCard, Tag, Wobble, camera, mix, pen, r, type Print } from '../parts/board';
import { DARK, FullPhoto, RedOutline, RedTag } from '../parts/grammar';
import { display } from '../style';
import { LINES } from './timeline';

const W = 1920;
const H = 1080;
const INK = '#2A211B';
const PAPER = '#EDE3CC';
const RED = '#8A2E1E';
const M = 'media/ep01';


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
const P = {
  duff: { x: 1650, y: 430, w: 640, h: 430, rot: -2, src: 'dufftown-clock.jpg' },
  glen: { x: 2600, y: 400, w: 700, h: 470, rot: 2, src: 'glenfiddich.jpg' },
  balv: { x: 3480, y: 440, w: 760, h: 510, rot: -1.5, src: 'balvenie-distillery.jpg', pos: '50% 62%' },
  house: { x: 3330, y: 1180, w: 700, h: 470, rot: 2.5, src: 'balvenie-rooftops.jpg' },
  still: { x: 2420, y: 1180, w: 700, h: 525, rot: -2, src: 'stills.jpg', pos: '50% 40%' },
} satisfies Record<string, Print>;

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


      {/* 보드에서 잠시 벗어나는 대목(같은 문법이 길게 이어지지 않게) */}
      {/* 옛 저택: 발베니 사진이 꽉 찬 세피아로 */}
      {f >= L(3).from - 6 && f < L(4).from + 14 && (
        <AbsoluteFill style={{ opacity: r(f, L(3).from - 6, L(3).from + 10) }}>
          <FullPhoto src="balvenie-distillery.jpg" f={f} a={L(3).from - 6} b={L(4).from + 14} z={[1.35, 1.12]} origin="60% 55%"
            filter={`sepia(${r(f, L(3).from + 10, L(3).from + 70) * 0.9}) contrast(1.05)`} />
          <RedTag f={f} at={L(3).from + 60} out={L(4).from + 6} text="BALVENIE NEW HOUSE" sub="18세기에 지은 저택" x={110} y={760} />
        </AbsoluteFill>
      )}
      {/* 연표: 넘어가는 달력 */}
      {f >= L(4).from - 4 && f < L(5).from + 14 && (() => {
        const a = L(4).from - 4;
        const flip = r(f, L(4).from + 70, L(4).from + 150);
        const n = flip === 0 ? 0 : Math.max(1, Math.min(15, Math.ceil(flip * 15)));
        // 착공 월은 확인되지 않았으므로 달 이름 대신 지난 개월 수만 넘긴다
        const done = n === 15;
        const head = flip === 0 ? '1892' : done ? '1893' : '공사 중';
        const sub = f - Math.floor(f / 4) * 4;
        const tilt = flip > 0 && flip < 1 ? (sub / 4) * 40 : 0;
        return (
          <AbsoluteFill style={{ background: DARK, opacity: r(f, a, a + 12) * (1 - r(f, L(5).from, L(5).from + 14)), alignItems: 'center', justifyContent: 'center' }}>
            <div style={{ position: 'relative', width: 640, height: 640, background: '#F3EBDA', borderRadius: 14, boxShadow: '0 30px 80px rgba(0,0,0,0.6)',
              transform: `perspective(1600px) rotateX(${tilt}deg)`, transformOrigin: '50% 0%' }}>
              <div style={{ height: 110, background: '#8A2E1E', borderRadius: '14px 14px 0 0', display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontFamily: display, fontWeight: 700, fontSize: 70, color: '#F3EBDA', letterSpacing: 8 }}>{head}</div>
              <div style={{ textAlign: 'center', fontFamily: display, fontWeight: 700, fontSize: done ? 300 : flip === 0 ? 220 : 330, lineHeight: 1.25, color: '#2A211B', marginTop: 10 }}>{done ? '5·1' : flip === 0 ? '착공' : n}</div>
              <div style={{ textAlign: 'center', fontFamily: pen, fontSize: 72, color: '#8A2E1E', marginTop: -10 }}>{flip === 0 ? '공사 시작' : done ? '첫 증류' : '개월'}</div>
            </div>
          </AbsoluteFill>
        );
      })()}
      {/* 증류기: 어두운 바탕, 한 대만 빨간 외곽선 */}
      {f >= L(5).from - 4 && f < L(6).from + 14 && (
        <AbsoluteFill style={{ opacity: r(f, L(5).from - 4, L(5).from + 10) * (1 - r(f, L(6).from - 6, L(6).from + 12)) }}>
          <FullPhoto src="stills.jpg" f={f} a={L(5).from - 4} b={L(6).from + 14} z={[1.0, 1.08]} origin="20% 80%"
            filter={`brightness(${1 - 0.5 * r(f, L(5).from + 20, L(5).from + 50)})`} />
          <RedOutline f={f} a={L(5).from + 40} b={L(5).from + 80}
            d="M 290 560 C 270 470, 340 420, 370 380 L 390 300 C 420 260, 460 270, 470 300 L 485 380 C 520 430, 600 480, 580 600 C 640 680, 660 860, 600 1000 L 180 1000 C 120 860, 160 680, 290 560 Z" />
          <RedTag f={f} at={L(5).from + 60} out={L(6).from - 4} text="STILL" sub="증류기 · 증류소의 심장" x={1180} y={760} />
        </AbsoluteFill>
      )}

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
