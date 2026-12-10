// 3번 구간 "동생으로 태어난 증류소": 사진 위주로 전개한다.
// 지도(도입 끝과 같은 지도) → 더프타운 점이 사진으로 열림 → 글렌피딕 → 발베니 → 옛 저택 → 연표 → 증류기 → 다시 지도에서 증류기의 출처.
import React, { useMemo } from 'react';
import { AbsoluteFill, Audio, Img, Sequence, interpolate, staticFile, useCurrentFrame } from 'remotion';
import { geoMercator, geoPath } from 'd3-geo';
import britain from '../data/britain.json';
import { display, sans } from '../style';
import { ease } from '../parts/shapes';
import { LINES } from './timeline';

const W = 1920;
const H = 1080;
const INK = '#2A211B';
const PAPER = '#EDE3CC';
const GLOW = '#E2A85A';
const M = 'media/ep01';

const r = (f: number, a: number, b: number) =>
  interpolate(f, [a, b], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: ease });
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

type Ring = [number, number][];
const units = (britain as unknown as { units: Record<string, Ring[]> }).units;

const S3 = LINES.filter((l) => l.section.startsWith('3'));
const L = (i: number) => S3[i]; // 0: 더프타운 … 6: 라가불린·글렌 앨빈
export const SECTION3_FROM = S3[0].from;
export const SECTION3_FRAMES = S3[S3.length - 1].to + 45 - SECTION3_FROM;

const DUFFTOWN: [number, number] = [-3.13, 57.447];
const LAGAVULIN: [number, number] = [-6.126, 55.636];
const GLEN_ALBYN: [number, number] = [-4.24, 57.477]; // 인버네스

const Wobble: React.FC<{ id: string; f: number; scale?: number }> = ({ id, f, scale = 4 }) => (
  <filter id={id}>
    <feTurbulence type="fractalNoise" baseFrequency="0.03" numOctaves={2} seed={Math.floor(f / 3) % 6} />
    <feDisplacementMap in="SourceGraphic" scale={scale} />
  </filter>
);

/** 화면을 채우는 사진. 늘 천천히 움직인다(from → to 사이 확대·이동). */
const Photo: React.FC<{ src: string; f: number; a: number; b: number; z?: [number, number]; x?: [number, number]; y?: [number, number]; filter?: string; origin?: string }> = ({
  src, f, a, b, z = [1.04, 1.14], x = [0, 0], y = [0, 0], filter, origin = '50% 50%',
}) => {
  const t = interpolate(f, [a, b], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  return (
    <AbsoluteFill style={{ overflow: 'hidden' }}>
      <Img src={staticFile(`${M}/${src}`)} style={{ width: '100%', height: '100%', objectFit: 'cover', transformOrigin: origin,
        transform: `translate(${mix(x[0], x[1], t)}px, ${mix(y[0], y[1], t)}px) scale(${mix(z[0], z[1], t)})`, filter }} />
    </AbsoluteFill>
  );
};

/** 사진 위 이름표: 위계가 있는 두 줄(큰 이름 + 작은 설명). */
const Tag: React.FC<{ f: number; at: number; out: number; big: string; small?: string; x?: number; y?: number; align?: 'left' | 'right' }> = ({
  f, at, out, big, small, x = 110, y = 820, align = 'left',
}) => {
  const p = r(f, at, at + 18) * (1 - r(f, out - 12, out));
  return (
    <div style={{ position: 'absolute', [align]: x, top: y, opacity: p, transform: `translateY(${(1 - p) * 16}px)`, textAlign: align }}>
      <div style={{ fontFamily: display, fontWeight: 700, fontSize: 92, lineHeight: 1, color: PAPER, letterSpacing: 6, textShadow: '0 6px 30px rgba(0,0,0,0.65)' }}>{big}</div>
      {small && (
        <div style={{ display: 'inline-block', marginTop: 14, padding: '6px 16px', background: 'rgba(237,227,204,0.94)', borderRadius: 10,
          fontFamily: sans, fontWeight: 500, fontSize: 34, color: INK, clipPath: `inset(0 ${100 - r(f, at + 8, at + 26) * 100}% 0 0)` }}>{small}</div>
      )}
    </div>
  );
};

const Grain: React.FC = () => (
  <AbsoluteFill style={{ pointerEvents: 'none', mixBlendMode: 'multiply', opacity: 0.16 }}>
    <svg width={W} height={H}>
      <filter id="s3grain"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves={2} /><feColorMatrix values="0 0 0 0 0.45  0 0 0 0 0.35  0 0 0 0 0.25  0 0 0 0.6 0" /></filter>
      <rect width={W} height={H} filter="url(#s3grain)" />
    </svg>
  </AbsoluteFill>
);

const Vignette: React.FC<{ k?: number }> = ({ k = 0.55 }) => (
  <AbsoluteFill style={{ background: `radial-gradient(ellipse at 50% 45%, rgba(0,0,0,0) 45%, rgba(20,10,4,${k}) 100%)` }} />
);

export const Section3: React.FC<{ withVoice?: boolean }> = ({ withVoice = true }) => {
  const f = useCurrentFrame() + SECTION3_FROM; // 에피소드 전체 프레임으로 맞춘다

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

  // ── 1) 지도: 도입 끝의 어두운 막이 걷히고 더프타운으로 다가간 뒤, 점이 사진으로 열린다 ──
  const undim = r(f, SECTION3_FROM, SECTION3_FROM + 15);
  const zoomIn = r(f, L(0).from + 5, L(0).from + 70);
  const open1 = r(f, L(0).from + 62, L(0).from + 92);
  // ── 7) 다시 지도: 증류기 사진이 더프타운 점으로 닫히고, 두 출처에서 선이 그려진다 ──
  const close2 = r(f, L(6).from - 18, L(6).from + 10);
  const zoomOut = r(f, L(6).from - 18, L(6).from + 20);
  const mapZoom = f < L(5).from ? zoomIn : 1 - zoomOut;
  const zs = 1 + 2.2 * mapZoom;
  const mapTf = `translate(${(W / 2 - dx) * mapZoom} ${(H / 2 - dy) * mapZoom}) translate(${dx} ${dy}) scale(${zs}) translate(${-dx} ${-dy})`;
  const showMap = f < L(0).from + 95 || f >= L(6).from - 20;

  const laga = r(f, L(6).from + 20, L(6).from + 45);
  const lagaLine = r(f, L(6).from + 45, L(6).from + 110);
  const albyn = r(f, L(6).from + 120, L(6).from + 140);
  const albynLine = r(f, L(6).from + 140, L(6).from + 195);
  const lagaPhoto = r(f, L(6).from + 28, L(6).from + 52);

  // 점이 열리는 원(화면 좌표)
  const dotScreen: [number, number] = [mix(dx, W / 2, mapZoom), mix(dy, H / 2, mapZoom)];
  const R = Math.hypot(W, H);

  // ── 사진 구간 경계 ──
  const toGlen = L(1).from - 4;
  const toBalv = L(2).from - 6;
  const toHouse = L(3).from - 4;
  const toYears = L(4).from - 4;
  const toStill = L(5).from - 6;

  return (
    <AbsoluteFill style={{ background: PAPER }}>
      {/* 지도 */}
      {showMap && (
        <AbsoluteFill>
          <svg width={W} height={H}>
            <defs>
              <Wobble id="s3wob" f={f} />
              <clipPath id="s3land"><path d={map.mainland} /></clipPath>
            </defs>
            <g transform={mapTf}>
              {[...map.south, ...map.islands].map((d, i) => (
                <path key={i} d={d} fill="#D9B984" fillOpacity={0.45} stroke={INK} strokeWidth={2.5 / zs} strokeLinejoin="round" opacity={0.85} />
              ))}
              <g clipPath="url(#s3land)">
                <image href={staticFile(`${M}/ai/wash.png`)} x={W / 2 - 700} y={0} width={1400} height={H} preserveAspectRatio="xMidYMid slice"
                  style={{ filter: 'brightness(1.1) saturate(0.7)' }} />
              </g>
              <path d={map.mainland} fill="none" stroke={INK} strokeWidth={6 / zs} strokeLinejoin="round" filter="url(#s3wob)" />
              {/* 증류기의 출처 두 곳 → 더프타운 */}
              {[{ p: map.laga, s: laga, l: lagaLine }, { p: map.albyn, s: albyn, l: albynLine }].map(({ p, s, l }, i) => {
                const [x0, y0] = p;
                const cx = (x0 + dx) / 2 + (i === 0 ? -60 : 0);
                const cy = Math.min(y0, dy) - (i === 0 ? 160 : 90);
                return (
                  <g key={i} opacity={s}>
                    <path d={`M ${x0} ${y0} Q ${cx} ${cy} ${dx} ${dy}`} fill="none" stroke="#8A2E1E" strokeWidth={6} strokeLinecap="round"
                      strokeDasharray="1 0" pathLength={1} style={{ strokeDasharray: `${l} 1` }} filter="url(#s3wob)" />
                    <circle cx={x0} cy={y0} r={12} fill="#8A2E1E" stroke={PAPER} strokeWidth={4} />
                  </g>
                );
              })}
              <circle cx={dx} cy={dy} r={13 / zs} fill="#8A2E1E" stroke={PAPER} strokeWidth={4 / zs} />
            </g>
          </svg>
          {/* 지도 이름표 */}
          {[
            { p: map.laga, s: laga, t: '라가불린', sub: '아일라 섬', dx: -330, dy: 40 },
            { p: map.albyn, s: albyn, t: '글렌 앨빈', sub: '인버네스', dx: -330, dy: -70 },
            { p: map.duff, s: f >= L(6).from ? r(f, L(6).from + 10, L(6).from + 30) : r(f, L(0).from + 20, L(0).from + 40) * (1 - r(f, L(0).from + 55, L(0).from + 65)), t: '더프타운', sub: '스페이사이드', dx: 34, dy: -40 },
          ].map(({ p, s, t, sub, dx: ox, dy: oy }) => {
            const sx = f < L(5).from ? mix(p[0], W / 2 + (p[0] - dx) * zs, mapZoom) : mix(p[0], W / 2 + (p[0] - dx) * zs, mapZoom);
            const sy = f < L(5).from ? mix(p[1], H / 2 + (p[1] - dy) * zs, mapZoom) : mix(p[1], H / 2 + (p[1] - dy) * zs, mapZoom);
            return (
              <div key={t} style={{ position: 'absolute', left: sx + ox, top: sy + oy, opacity: s, background: 'rgba(237,227,204,0.95)', padding: '8px 18px', borderRadius: 10,
                boxShadow: '0 6px 18px rgba(40,25,10,0.25)', minWidth: 260 }}>
                <div style={{ fontFamily: sans, fontWeight: 650, fontSize: 40, color: INK }}>{t}</div>
                <div style={{ fontFamily: sans, fontWeight: 500, fontSize: 26, color: '#6B5540' }}>{sub}</div>
              </div>
            );
          })}
          {/* 라가불린 사진: 출처 점 옆 둥근 창 */}
          {f >= L(6).from && (
            <div style={{ position: 'absolute', left: map.laga[0] - 360, top: map.laga[1] - 330, width: 260, height: 260, borderRadius: '50%', overflow: 'hidden',
              border: `6px solid ${PAPER}`, boxShadow: '0 12px 30px rgba(30,15,5,0.4)', opacity: lagaPhoto, transform: `scale(${0.8 + 0.2 * lagaPhoto})` }}>
              <Img src={staticFile(`${M}/lagavulin.jpg`)} style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: '62% 40%', transform: 'scale(1.6)' }} />
            </div>
          )}
          <AbsoluteFill style={{ background: `rgba(34,18,6,${0.6 * (1 - undim)})` }} />
        </AbsoluteFill>
      )}

      {/* 사진 구간: 더프타운 점에서 원으로 열리고, 마지막엔 같은 점으로 닫힌다 */}
      {f >= L(0).from + 62 && f < L(6).from + 12 && (
        <AbsoluteFill style={{ clipPath: `circle(${f < L(5).from ? open1 * R : (1 - close2) * R}px at ${dotScreen[0]}px ${dotScreen[1]}px)` }}>
          {/* 더프타운 */}
          {f < toGlen + 20 && <Photo src="dufftown-clock.jpg" f={f} a={L(0).from + 62} b={toGlen + 20} z={[1.2, 1.08]} />}
          {/* 글렌피딕: 오른쪽에서 밀고 들어온다 */}
          {f >= toGlen && f < toBalv + 24 && (
            <AbsoluteFill style={{ transform: `translateX(${(1 - r(f, toGlen, toGlen + 22)) * W}px)`, boxShadow: '-30px 0 60px rgba(0,0,0,0.4)' }}>
              <Photo src="glenfiddich.jpg" f={f} a={toGlen} b={toBalv + 24} z={[1.06, 1.0]} x={[0, -60]} />
            </AbsoluteFill>
          )}
          {/* 발베니: 바로 옆이라 같은 방향으로 이어서 밀어 낸다 */}
          {f >= toBalv && f < toHouse + 20 && (
            <AbsoluteFill style={{ transform: `translateX(${(1 - r(f, toBalv, toBalv + 24)) * W}px)`, boxShadow: '-30px 0 60px rgba(0,0,0,0.4)' }}>
              <Photo src="balvenie-distillery.jpg" f={f} a={toBalv} b={toHouse + 20} z={[1.05, 1.5]} origin="58% 58%" />
            </AbsoluteFill>
          )}
          {/* 옛 저택: 색이 바래며 과거로 */}
          {f >= toHouse && f < toYears + 20 && (
            <AbsoluteFill style={{ opacity: r(f, toHouse, toHouse + 20) }}>
              <Photo src="balvenie-rooftops.jpg" f={f} a={toHouse} b={toYears + 20} z={[1.08, 1.18]}
                filter={`sepia(${r(f, toHouse + 10, toHouse + 60) * 0.85}) contrast(1.05) brightness(${1 - 0.35 * r(f, toYears - 10, toYears + 15)})`} />
            </AbsoluteFill>
          )}
          {/* 연표 바탕: 발베니 전경을 어둡게 */}
          {f >= toYears && f < toStill + 20 && (
            <AbsoluteFill style={{ opacity: r(f, toYears, toYears + 20) }}>
              <Photo src="balvenie-distillery.jpg" f={f} a={toYears} b={toStill + 20} z={[1.25, 1.12]} filter="sepia(0.5) brightness(0.42)" />
            </AbsoluteFill>
          )}
          {/* 증류기 */}
          {f >= toStill && (
            <AbsoluteFill style={{ opacity: r(f, toStill, toStill + 14), transform: `scale(${mix(1.12, 1, r(f, toStill, toStill + 30))})` }}>
              <Photo src="stills.jpg" f={f} a={toStill} b={L(6).from + 12} z={[1.0, 1.1]} origin="50% 35%" />
            </AbsoluteFill>
          )}
          <Vignette />

          <Tag f={f} at={L(0).from + 85} out={toGlen + 4} big="DUFFTOWN" small="스코틀랜드 북동쪽, 스페이사이드" />
          <Tag f={f} at={L(1).from + 20} out={toBalv + 4} big="GLENFIDDICH" small="윌리엄 그랜트의 첫 번째 증류소" />
          <Tag f={f} at={L(2).from + 10} out={toHouse + 2} big="THE BALVENIE" small="두 번째 증류소" x={110} y={110} />
          <Tag f={f} at={L(3).from + 60} out={toYears + 2} big="BALVENIE NEW HOUSE" small="18세기 저택을 고쳐 증류소로" />
          <Tag f={f} at={L(5).from + 30} out={L(6).from - 16} big="STILL" small="증류기 · 증류소의 심장" align="right" x={110} />

          {/* 연표: 1892 —(15개월)→ 1893. 5. 1 */}
          {f >= toYears && f < toStill + 10 && (() => {
            const a = r(f, L(4).from + 5, L(4).from + 25);
            const line = r(f, L(4).from + 70, L(4).from + 140);
            const b = r(f, L(4).from + 150, L(4).from + 175);
            const out = r(f, toStill - 6, toStill + 8);
            return (
              <AbsoluteFill style={{ opacity: 1 - out }}>
                <div style={{ position: 'absolute', left: 170, top: 380, opacity: a, transform: `translateY(${(1 - a) * 20}px)` }}>
                  <div style={{ fontFamily: display, fontWeight: 700, fontSize: 200, color: PAPER, lineHeight: 1 }}>1892</div>
                  <div style={{ fontFamily: sans, fontWeight: 500, fontSize: 40, color: GLOW, marginTop: 10 }}>공사 시작</div>
                </div>
                <svg width={W} height={H} style={{ position: 'absolute', inset: 0 }}>
                  <path d="M 720 500 L 1180 500" stroke={GLOW} strokeWidth={6} strokeLinecap="round" pathLength={1} strokeDasharray={`${line} 1`} />
                  <path d="M 1160 480 L 1185 500 L 1160 520" stroke={GLOW} strokeWidth={6} fill="none" strokeLinecap="round" strokeLinejoin="round" opacity={line > 0.97 ? 1 : 0} />
                </svg>
                <div style={{ position: 'absolute', left: 840, top: 420, opacity: line, fontFamily: sans, fontWeight: 650, fontSize: 46, color: PAPER }}>15개월</div>
                <div style={{ position: 'absolute', left: 1230, top: 380, opacity: b, transform: `translateY(${(1 - b) * 20}px)` }}>
                  <div style={{ fontFamily: display, fontWeight: 700, fontSize: 130, color: PAPER, lineHeight: 1.25 }}>1893. 5. 1</div>
                  <div style={{ fontFamily: sans, fontWeight: 500, fontSize: 40, color: GLOW, marginTop: 10 }}>첫 증류</div>
                </div>
              </AbsoluteFill>
            );
          })()}
        </AbsoluteFill>
      )}

      <Grain />
      {withVoice && S3.map((l) => (
        <Sequence key={l.n} from={l.from - SECTION3_FROM} durationInFrames={l.to - l.from + 2}>
          <Audio src={staticFile(l.file)} />
        </Sequence>
      ))}
    </AbsoluteFill>
  );
};
