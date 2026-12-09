// 실사 시안: 지도의 호박색 점이 증류소 사진으로 열리고, 사진이 옆으로 물러나며 위스키 클립과 문장이 나온다.
// 실사는 종이 위에 붙인 사진처럼 다루고, 색을 바래게 보정해 지면 톤과 맞춘다.
import React from 'react';
import { AbsoluteFill, Easing, Img, OffthreadVideo, Sequence, interpolate, staticFile, useCurrentFrame } from 'remotion';
import { C, H, W, sans, serif } from './style';

const ease = Easing.bezier(0.65, 0, 0.35, 1);
const ramp = (f: number, a: number, b: number) =>
  interpolate(f, [a, b], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: ease });

// 지면 톤에 맞춘 사진 보정: 채도를 낮추고 살짝 따뜻하게.
const GRADE = 'saturate(0.62) sepia(0.18) contrast(0.96) brightness(1.02)';

const Credit: React.FC<{ children: React.ReactNode; opacity: number }> = ({ children, opacity }) => (
  <div style={{ fontFamily: sans, fontSize: 15, color: C.muted, opacity, marginTop: 10 }}>{children}</div>
);

/** from: 이 장면이 시작하는 프레임(지도의 점 위치에서 열린다). */
export const LiveScenes: React.FC<{ from: number; dot: [number, number] }> = ({ from, dot }) => {
  const f = useCurrentFrame() - from;
  if (f < 0) return null;

  // 0–45 점에서 원형으로 사진이 열린다 / 45–150 사진에 천천히 다가간다 / 70–100 주석
  // 150–200 사진이 왼쪽 작은 카드로 물러나고 클립 카드와 문장이 들어온다
  const open = ramp(f, 0, 45);
  const settle = ramp(f, 150, 200);
  const clipIn = ramp(f, 170, 215);
  const headline = ramp(f, 205, 240);
  const note = ramp(f, 75, 100) * (1 - settle);

  // 사진 카드: 전면(가로 1280)에서 왼쪽 작은 카드(가로 620)로.
  const cardW = interpolate(settle, [0, 1], [1280, 620]);
  const cardH = cardW * 0.75;
  const cardX = interpolate(settle, [0, 1], [(W - 1280) / 2, 150]);
  const cardY = interpolate(settle, [0, 1], [(H - 960) / 2 - 10, 250]);
  const kenBurns = 1 + 0.06 * ramp(f, 0, 240);

  // 원형 열림: 지도 점 위치에서 반지름이 화면 대각선까지 커진다.
  const radius = interpolate(open, [0, 1], [0, 1300]);
  const clip = open < 1 ? `circle(${radius}px at ${dot[0]}px ${dot[1]}px)` : undefined;
  // 열리는 초반에 원이 작으면 사진의 어두운 부분만 보여 점이 갈색 얼룩처럼 바뀐다.
  // 그래서 사진은 원이 충분히 커진 뒤 나타나고, 호박색 점은 그 위에 남아 있다가 사라진다.
  const photoIn = ramp(f, 10, 34);
  const dotOut = 1 - ramp(f, 26, 46);

  return (
    <AbsoluteFill style={{ clipPath: clip, background: C.paper }}>
      {/* 사진 카드 */}
      <div style={{ position: 'absolute', left: cardX, top: cardY, width: cardW }}>
        <div style={{ width: cardW, height: cardH, overflow: 'hidden', background: C.paper, boxShadow: '0 18px 40px rgba(42,40,36,0.16)' }}>
          <Img
            src={staticFile('media/balvenie-geograph-8120531.jpg')}
            style={{ width: '100%', height: '100%', objectFit: 'cover', filter: GRADE, transform: `scale(${kenBurns})`, transformOrigin: '30% 55%', opacity: photoIn }}
          />
        </div>
        <Credit opacity={ramp(f, 40, 70)}>사진: Colin Smith, Geograph (CC BY-SA 2.0)</Credit>
      </div>

      {/* 지도에서 이어지는 호박색 점: 사진 위에 남아 있다가 사라진다 */}
      {dotOut > 0 && (
        <svg width={W} height={H} style={{ position: 'absolute', inset: 0, opacity: dotOut }}>
          <circle cx={dot[0]} cy={dot[1]} r={26} fill={C.amber} opacity={0.18} />
          <circle cx={dot[0]} cy={dot[1]} r={7} fill={C.amber} />
        </svg>
      )}

      {/* 주석: 탑 지붕에 원을 두르고, 지시선 끝의 종이색 라벨에 먹색 글자를 쓴다(사진 위 흰 글자는 하늘·풀밭에서 안 읽힌다). */}
      <svg width={W} height={H} style={{ position: 'absolute', inset: 0, opacity: note }}>
        {(() => {
          const px = cardX + cardW * 0.29 * kenBurns - cardW * 0.3 * (kenBurns - 1);
          const py = cardY + cardH * 0.43 * kenBurns - cardH * 0.55 * (kenBurns - 1);
          const lx = px - 60;
          const ly = py - 170;
          return (
            <>
              <circle cx={px} cy={py} r={34} fill="none" stroke={C.paper} strokeWidth={3} />
              <line x1={px - 14} y1={py - 32} x2={lx} y2={ly} stroke={C.paper} strokeWidth={2.5} />
              <rect x={lx - 170} y={ly - 58} width={340} height={58} fill={C.paper} />
              <text x={lx} y={ly - 17} textAnchor="middle" fontFamily={serif} fontWeight={700} fontSize={30} fill={C.ink}>
                몰트 가마의 탑 지붕
              </text>
            </>
          );
        })()}
      </svg>

      {/* 위치 라벨(전면 사진일 때) */}
      <div style={{ position: 'absolute', left: cardX, top: cardY + cardH - 116, opacity: ramp(f, 45, 75) * (1 - settle), background: C.paper, padding: '18px 28px 16px' }}>
        <div style={{ fontFamily: serif, fontWeight: 700, fontSize: 40, color: C.ink }}>발베니 증류소</div>
        <div style={{ fontFamily: sans, fontSize: 19, color: C.muted, marginTop: 2 }}>더프타운, 스페이사이드</div>
      </div>

      {/* 클립 카드: 세로 영상을 오른쪽 위 카드로 */}
      <div style={{ position: 'absolute', left: 850, top: 150, opacity: clipIn, transform: `translateY(${(1 - clipIn) * 24}px)` }}>
        <div style={{ width: 400, height: 640, overflow: 'hidden', boxShadow: '0 18px 40px rgba(42,40,36,0.16)' }}>
          {/* Sequence로 감싸야 클립이 이 장면에서 0초부터 재생된다(아니면 영상 전체 시각 기준으로 재생된다). */}
          <Sequence from={from + 160} layout="none">
            <OffthreadVideo
              src={staticFile('media/mixkit-5145.mp4')}
              muted
              style={{ width: '100%', height: '100%', objectFit: 'cover', filter: GRADE }}
            />
          </Sequence>
        </div>
      </div>

      {/* 문장 */}
      <div style={{ position: 'absolute', left: 1320, top: 300, width: 480, opacity: headline, transform: `translateY(${(1 - headline) * 16}px)` }}>
        <div style={{ fontFamily: sans, fontSize: 18, letterSpacing: 4, color: C.amber, marginBottom: 18 }}>THE BALVENIE · 12</div>
        <div style={{ fontFamily: serif, fontWeight: 700, fontSize: 52, lineHeight: 1.3, color: C.ink }}>꿀 같은 단맛은
          <br />어디서 올까</div>
        <div style={{ fontFamily: sans, fontSize: 22, lineHeight: 1.7, color: C.muted, marginTop: 22 }}>
          버번 통에서 시작해
          <br />셰리 통에서 마무리하는 숙성
        </div>
      </div>
    </AbsoluteFill>
  );
};
