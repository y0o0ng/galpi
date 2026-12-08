// 스타일 시안: 병 실루엣 → 스코틀랜드 지도 모핑 → 스페이사이드 확대 → 연표.
// 색·글자·움직임 속도·모핑 품질을 판단하기 위한 15초 장면이다. 제작 계약이 아니다.
import React, { useMemo } from 'react';
import { AbsoluteFill, Easing, interpolate, useCurrentFrame } from 'remotion';
import { loadFont as loadSerif } from '@remotion/google-fonts/NotoSerifKR';
import { loadFont as loadSans } from '@remotion/google-fonts/NotoSansKR';
import { geoMercator, geoPath } from 'd3-geo';
// @ts-expect-error flubber에는 타입 정의가 없다.
import { interpolate as morph } from 'flubber';
import britain from './data/britain.json';

const serif = loadSerif('normal', { weights: ['500', '700'] }).fontFamily;
const sans = loadSans('normal', { weights: ['400', '500'] }).fontFamily;

const C = {
  paper: '#EEE8DC',
  ink: '#2A2824',
  faint: '#CBC2B2',
  muted: '#8A8172',
  amber: '#B0701E',
};

const W = 1920;
const H = 1080;
const ease = Easing.bezier(0.65, 0, 0.35, 1);
const DUFFTOWN: [number, number] = [-3.13, 57.447];

// 라벨 없는 일반 위스키 병(특정 브랜드 형태가 아니다).
const BOTTLE =
  'M 930 200 L 990 200 L 990 270 L 985 270 L 985 360 Q 985 420 1045 460 Q 1090 495 1090 560 L 1090 860 Q 1090 880 1070 880 L 850 880 Q 830 880 830 860 L 830 560 Q 830 495 875 460 Q 935 420 935 360 L 935 270 L 930 270 Z';

type Ring = [number, number][];
const units = (britain as unknown as { units: Record<string, Ring[]> }).units;

const ramp = (frame: number, a: number, b: number) =>
  interpolate(frame, [a, b], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: ease });

const useMap = () =>
  useMemo(() => {
        // 지도는 병과 같은 자리(화면 가운데, 높이 약 700px)에 오도록 맞춘다.
    const projection = geoMercator().fitExtent(
      [
        [W / 2 - 360, 170],
        [W / 2 + 360, 900],
      ],
      // 본토만 맞춘다(셰틀랜드까지 넣으면 본토가 작아져 병과 크기가 어긋난다).
      { type: 'Polygon', coordinates: [units.Scotland[0]] },
    );
    const path = geoPath(projection);
    const ringPath = (r: Ring) => path({ type: 'Polygon', coordinates: [r] }) ?? '';
    const mainland = ringPath(units.Scotland[0]);
    return {
      mainland,
      islands: units.Scotland.slice(1).map(ringPath),
      south: [...units.England, ...units.Wales].map(ringPath),
      dufftown: projection(DUFFTOWN) as [number, number],
      morph: morph(BOTTLE, mainland, { maxSegmentLength: 3 }) as (t: number) => string,
    };
  }, []);

const Grain: React.FC = () => (
  <svg width={W} height={H} style={{ position: 'absolute', inset: 0, opacity: 0.18, mixBlendMode: 'multiply' }}>
    <filter id="grain">
      <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves={2} seed={3} />
      <feColorMatrix type="saturate" values="0" />
    </filter>
    <rect width={W} height={H} filter="url(#grain)" />
  </svg>
);

export const StyleFrame: React.FC = () => {
  const f = useCurrentFrame();
  const m = useMap();

  // 0–50 병이 그려진다 / 70–140 병 → 스코틀랜드 / 140–175 섬·남쪽 / 190–270 스페이사이드 확대 / 250–420 연표
  const draw = ramp(f, 0, 50);
  const t = ramp(f, 70, 140);
  const ctx = ramp(f, 140, 175);
  const zoom = ramp(f, 190, 270);
  const dot = ramp(f, 255, 285);
  const line = ramp(f, 290, 360);
  const ev1 = ramp(f, 320, 345);
  const ev2 = ramp(f, 350, 375);
  // 연표가 나오면 지도는 뒤로 물러난다(한 번에 하나만 읽히게).
  const recede = 1 - 0.6 * ramp(f, 285, 330);

  const scale = 1 + zoom * 1.6;
  const [dx, dy] = m.dufftown;
  // 확대 중심을 화면 가운데 약간 위로 옮긴다(아래 연표 자리를 비운다).
  const tx = interpolate(zoom, [0, 1], [0, W / 2 - 140 - dx * scale]);
  const ty = interpolate(zoom, [0, 1], [0, H / 2 - 80 - dy * scale]);
  const mapTransform = zoom > 0 ? `translate(${tx} ${ty}) scale(${scale})` : undefined;
  const stroke = 2.2 / scale;

  const bottleLen = 2600;
  const kicker = interpolate(f, [10, 40, 60, 80], [0, 1, 1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const placeLabel = ramp(f, 275, 300);

  return (
    <AbsoluteFill style={{ background: C.paper }}>
      <svg width={W} height={H} style={{ position: 'absolute', inset: 0 }}>
        <g transform={mapTransform} opacity={recede}>
          {m.south.map((d, i) => (
            <path key={`s${i}`} d={d} fill="none" stroke={C.faint} strokeWidth={stroke} opacity={ctx} />
          ))}
          {m.islands.map((d, i) => (
            <path key={`i${i}`} d={d} fill={C.ink} fillOpacity={0.06 * ctx} stroke={C.ink} strokeWidth={stroke} opacity={ctx} />
          ))}
          {f < 70 ? (
            <path
              d={BOTTLE}
              fill={C.ink}
              fillOpacity={0.06 * ramp(f, 30, 60)}
              stroke={C.ink}
              strokeWidth={2.2}
              strokeDasharray={bottleLen}
              strokeDashoffset={bottleLen * (1 - draw)}
            />
          ) : (
            <path d={m.morph(t)} fill={C.ink} fillOpacity={0.06} stroke={C.ink} strokeWidth={stroke} />
          )}
        </g>
        {/* 점은 지도가 물러나도 선명하게 남는다 */}
        <g transform={mapTransform}>
          {dot > 0 && (
            <>
              <circle cx={dx} cy={dy} r={(26 * dot) / scale} fill={C.amber} opacity={0.18 * dot} />
              <circle cx={dx} cy={dy} r={(7 * dot) / scale} fill={C.amber} />
            </>
          )}
        </g>
      </svg>

      {/* 첫 화면 키커 */}
      <div style={{ position: 'absolute', top: 92, width: '100%', textAlign: 'center', opacity: kicker }}>
        <div style={{ fontFamily: sans, fontSize: 22, letterSpacing: 6, color: C.muted }}>SINGLE MALT · SCOTLAND</div>
      </div>

      {/* 장소 라벨: 점에서 오른쪽으로 짧은 지시선 */}
      <div
        style={{
          position: 'absolute',
          left: W / 2 - 140 + 34,
          top: H / 2 - 80 - 44,
          opacity: placeLabel,
          transform: `translateX(${(1 - placeLabel) * -12}px)`,
        }}
      >
        <div style={{ fontFamily: serif, fontWeight: 700, fontSize: 46, color: C.ink }}>더프타운</div>
        <div style={{ fontFamily: sans, fontSize: 20, color: C.muted, marginTop: 4 }}>스페이사이드, 스코틀랜드</div>
      </div>

      {/* 연표: 아래쪽을 종이색으로 덮어 지도 선과 겹치지 않게 한다 */}
      <svg width={W} height={H} style={{ position: 'absolute', inset: 0 }}>
        <defs>
          <linearGradient id="band" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={C.paper} stopOpacity={0} />
            <stop offset="0.35" stopColor={C.paper} stopOpacity={0.92} />
          </linearGradient>
        </defs>
        <rect x={0} y={780} width={W} height={300} fill="url(#band)" opacity={line > 0 ? ramp(f, 285, 320) : 0} />
        <line x1={360} y1={930} x2={360 + 1200 * line} y2={930} stroke={C.ink} strokeWidth={1.5} />
        {[
          { x: 600, year: '1887', text: '글렌피딕 증류 시작', a: ev1, color: C.muted },
          { x: 1000, year: '1892', text: '발베니 증류소 건설', a: ev2, color: C.amber },
        ].map((e) => (
          <g key={e.year} opacity={e.a}>
            <line x1={e.x} y1={930} x2={e.x} y2={930 - 18 * e.a} stroke={e.color} strokeWidth={2} />
            <circle cx={e.x} cy={930} r={5} fill={e.color} />
            <text x={e.x} y={890 - 10 * (1 - e.a)} textAnchor="middle" fontFamily={serif} fontWeight={700} fontSize={34} fill={C.ink}>
              {e.year}
            </text>
            <text x={e.x} y={972} textAnchor="middle" fontFamily={sans} fontSize={20} fill={C.muted}>
              {e.text}
            </text>
          </g>
        ))}
      </svg>
      <Grain />
    </AbsoluteFill>
  );
};
