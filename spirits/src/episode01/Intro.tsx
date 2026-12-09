// 1. 도입: 병 → 라벨 '더블우드' → 캐스크 두 개 → 질문 두 개 → 캐스크가 작은 병으로 모여 타이틀로 넘어간다.
import React, { useMemo } from 'react';
import { AbsoluteFill, interpolate, useCurrentFrame } from 'remotion';
// @ts-expect-error flubber에는 타입 정의가 없다.
import { interpolate as morph } from 'flubber';
import { C, sans, serif } from '../style';
import { BOTTLE, caskDetail, caskOutline, ramp, scalePath } from '../parts/shapes';
import type { Line } from './timeline';

const AMBER = C.amber;
const OAK = '#D8BC8E'; // 첫 번째 캐스크: 밝은 참나무
const SHERRY = '#8A4A3A'; // 두 번째 캐스크: 셰리를 머금은 적갈색
const LABEL = { x: 856, y: 612, w: 208, h: 206 }; // 병 몸통 위 라벨 자리
const CASKS = [
  { cx: 690, cy: 590, fill: OAK, liquid: '#B0701E' },
  { cx: 1230, cy: 590, fill: SHERRY, liquid: '#E0A24A' },
];
const CW = 300;
const CH = 380;
export const TITLE_BOTTLE = scalePath(BOTTLE, 0.6); // 2. 타이틀이 이 병에서 시작한다

export const Intro: React.FC<{ lines: Line[] }> = ({ lines }) => {
  const f = useCurrentFrame();
  const at = (i: number) => lines[i].from;
  const end = (i: number) => lines[i].to;

  // 병: 그려지고 → 라벨로 다가간 뒤 → 사라진다
  const draw = ramp(f, 0, 45);
  const liquidIn = ramp(f, 25, 70);
  const zoom = ramp(f, at(1), at(1) + 45);
  const underline = ramp(f, at(1) + 35, at(1) + 60);
  const bottleOut = ramp(f, at(2) + 40, at(2) + 70);
  const sales = ramp(f, 20, 45) * (1 - ramp(f, at(1), at(1) + 20));
  const scale = 1 + 1.25 * zoom;
  const focusY = interpolate(zoom, [0, 1], [540, LABEL.y + LABEL.h / 2]);

  // '더블우드' 풀이: 두 낱말이 화면에 커지고, 각각 뜻이 붙는다
  const words = ramp(f, at(2) + 45, at(2) + 75) * (1 - ramp(f, at(3) - 15, at(3) + 5));
  const gloss1 = ramp(f, at(2) + 150, at(2) + 170);
  const gloss2 = ramp(f, at(2) + 175, at(2) + 195);

  // 캐스크 두 개와 옮겨 담기
  const casksIn = ramp(f, at(3) - 5, at(3) + 25);
  const transfer = ramp(f, at(3) + 45, end(3));
  const flow = transfer > 0 && transfer < 1 ? 1 : 0;
  const q1 = ramp(f, at(4) + 10, at(4) + 30);
  const q2 = ramp(f, at(5) + 5, at(5) + 25);
  const qOut = ramp(f, at(6), at(6) + 15);

  // 마지막: 캐스크 둘이 가운데 작은 병 하나로 모인다
  const gather = ramp(f, at(6) + 25, at(6) + 85);
  const morphs = useMemo(
    () => CASKS.map((c) => morph(caskOutline(c.cx, c.cy, CW, CH), TITLE_BOTTLE, { maxSegmentLength: 4 }) as (t: number) => string),
    [],
  );

  const levels = [interpolate(transfer, [0, 1], [0.78, 0.18]), interpolate(transfer, [0, 1], [0, 0.62])];

  return (
    <AbsoluteFill>
      <svg width={1920} height={1080} style={{ position: 'absolute', inset: 0 }}>
        <defs>
          <clipPath id="bottleClip">
            <path d={BOTTLE} />
          </clipPath>
          {CASKS.map((c, i) => (
            <clipPath key={i} id={`caskClip${i}`}>
              <path d={caskOutline(c.cx, c.cy, CW, CH)} />
            </clipPath>
          ))}
        </defs>

        {/* 병 */}
        {bottleOut < 1 && (
          <g opacity={1 - bottleOut} transform={`translate(960 540) scale(${scale}) translate(-960 ${-focusY})`}>
            <rect x={800} y={470} width={320} height={420} fill={AMBER} opacity={0.42 * liquidIn} clipPath="url(#bottleClip)" />
            <path d={BOTTLE} fill={C.ink} fillOpacity={0.05} stroke={C.ink} strokeWidth={2.2 / scale} strokeDasharray={2600} strokeDashoffset={2600 * (1 - draw)} />
            <g opacity={liquidIn}>
              <rect x={LABEL.x} y={LABEL.y} width={LABEL.w} height={LABEL.h} fill="#F4EEE2" stroke={C.ink} strokeWidth={1.2 / scale} />
              <text x={960} y={LABEL.y + 46} textAnchor="middle" fontFamily={serif} fontWeight={500} fontSize={17} letterSpacing={3} fill={C.ink}>THE BALVENIE</text>
              <text x={960} y={LABEL.y + 110} textAnchor="middle" fontFamily={serif} fontWeight={700} fontSize={25} fill={C.ink}>DOUBLEWOOD</text>
              <line x1={960 - 76 * underline} x2={960 + 76 * underline} y1={LABEL.y + 122} y2={LABEL.y + 122} stroke={AMBER} strokeWidth={3 / scale} />
              <text x={960} y={LABEL.y + 160} textAnchor="middle" fontFamily={sans} fontSize={12} letterSpacing={2} fill={C.muted}>AGED 12 YEARS</text>
            </g>
          </g>
        )}

        {/* 캐스크 두 개: 처음엔 위로 떠오르고, 끝에 병 하나로 모인다 */}
        {casksIn > 0 &&
          CASKS.map((c, i) => {
            const outline = gather > 0 ? morphs[i](gather) : caskOutline(c.cx, c.cy, CW, CH);
            const { hoops, staves } = caskDetail(c.cx, c.cy, CW, CH);
            const detailOpacity = 1 - ramp(f, at(6) + 15, at(6) + 35);
            const lift = (1 - casksIn) * 30;
            const top = c.cy + CH / 2 - levels[i] * CH;
            return (
              <g key={i} opacity={casksIn} transform={`translate(0 ${lift})`}>
                <path d={outline} fill={c.fill} fillOpacity={1 - gather} stroke={C.ink} strokeWidth={2.2} />
                <g opacity={detailOpacity}>
                  <rect x={c.cx - CW} y={top} width={CW * 2} height={CH} fill={c.liquid} opacity={0.5} clipPath={`url(#caskClip${i})`} />
                  {staves.map((d, k) => (
                    <path key={`s${k}`} d={d} fill="none" stroke={C.ink} strokeOpacity={0.25} strokeWidth={1.4} />
                  ))}
                  {hoops.map((d, k) => (
                    <path key={`h${k}`} d={d} fill="none" stroke={C.ink} strokeWidth={5} strokeOpacity={0.75} />
                  ))}
                </g>
              </g>
            );
          })}

        {/* 옮겨 담기: 첫 번째 캐스크 위에서 두 번째 캐스크 위로 흐르는 호 */}
        {flow > 0 && (
          <path d="M 790 370 Q 960 230 1130 370" fill="none" stroke={AMBER} strokeWidth={5} strokeLinecap="round" strokeDasharray="2 16" strokeDashoffset={-f * 1.6} opacity={0.9} />
        )}
      </svg>

      {/* 판매 1위 꼬리표 */}
      <div style={{ position: 'absolute', left: 1180, top: 330, opacity: sales }}>
        <div style={{ fontFamily: sans, fontSize: 18, letterSpacing: 4, color: AMBER }}>2026년 가을</div>
        <div style={{ fontFamily: serif, fontWeight: 700, fontSize: 40, color: C.ink, marginTop: 6 }}>위스키 판매 1위</div>
        <div style={{ fontFamily: sans, fontSize: 15, color: C.muted, marginTop: 10 }}>한 온라인 주류 판매처 기준 · 2026.8.19–11.17</div>
      </div>

      {/* '더블우드' 풀이 */}
      <div style={{ position: 'absolute', top: 400, width: '100%', display: 'flex', justifyContent: 'center', gap: 80, opacity: words }}>
        {[
          { w: 'DOUBLE', g: '두 번', a: gloss1 },
          { w: 'WOOD', g: '캐스크', a: gloss2 },
        ].map((x) => (
          <div key={x.w} style={{ textAlign: 'center' }}>
            <div style={{ fontFamily: serif, fontWeight: 700, fontSize: 120, letterSpacing: 6, color: C.ink }}>{x.w}</div>
            <div style={{ height: 3, background: AMBER, width: `${x.a * 100}%`, margin: '6px auto 0' }} />
            <div style={{ fontFamily: serif, fontWeight: 500, fontSize: 44, color: AMBER, marginTop: 18, opacity: x.a, transform: `translateY(${(1 - x.a) * 10}px)` }}>{x.g}</div>
          </div>
        ))}
      </div>

      {/* 캐스크 이름표 */}
      <div style={{ position: 'absolute', top: 820, width: '100%', opacity: casksIn * (1 - ramp(f, at(6) + 10, at(6) + 30)) }}>
        {CASKS.map((c, i) => (
          <div key={i} style={{ position: 'absolute', left: c.cx - 150, width: 300, textAlign: 'center', fontFamily: serif, fontWeight: 700, fontSize: 32, color: C.ink }}>
            {i === 0 ? '① 익히고' : '② 마무리'}
          </div>
        ))}
      </div>

      {/* 질문 두 개 */}
      <div style={{ position: 'absolute', top: 120, width: '100%', textAlign: 'center', opacity: 1 - qOut }}>
        <div style={{ fontFamily: serif, fontWeight: 700, fontSize: 54, color: C.ink, opacity: q1, transform: `translateY(${(1 - q1) * 12}px)` }}>왜 굳이 옮길까?</div>
        <div style={{ fontFamily: serif, fontWeight: 500, fontSize: 40, color: C.muted, marginTop: 14, opacity: q2, transform: `translateY(${(1 - q2) * 12}px)` }}>처음 생각한 사람은 누구였을까?</div>
      </div>
    </AbsoluteFill>
  );
};
