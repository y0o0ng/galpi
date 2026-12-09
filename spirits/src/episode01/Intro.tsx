// 1. 도입: 실제 더블우드 사진 → 라벨 사진 카드 위에 이름과 두 캐스크를 주석으로 읽는다 → 캐스크 더미 위 질문 → 타이틀의 작은 병.
// 사진이 화면을 채우고, 그래픽은 그 위의 얇은 주석 층이다(Vox Darkroom 방식).
import React from 'react';
import { AbsoluteFill, Img, staticFile, useCurrentFrame } from 'remotion';
import { C, sans, serif } from '../style';
import { BOTTLE, ramp, scalePath } from '../parts/shapes';
import { GRADE, lerpCam, photoLayout, type Win } from '../parts/photo';
import type { Line } from './timeline';

export const TITLE_BOTTLE = scalePath(BOTTLE, 0.6); // 2. 타이틀이 이 병에서 시작한다

const FULL: Win = { x: 0, y: 0, w: 1920, h: 1080 };
const SET = { src: 'media/ep01/doublewood-set.jpg', w: 3840, h: 2880 };
const LABEL = { src: 'media/ep01/doublewood-label.jpg', w: 1230, h: 1985 };
const CASKS = { src: 'media/ep01/casks-jura.jpg', w: 3840, h: 2521 };
const CARD: Win = { x: 150, y: 60, w: 760, h: 960 };
const COL = 1010; // 오른쪽 풀이 단의 왼쪽 끝

// 라벨 사진 속 위치(비율). doublewood-label.jpg를 격자로 재서 정했다.
const L = {
  word: { x0: 0.138, mid: 0.44, x1: 0.732, y: 0.478, under: 0.508 },
  two: { x0: 0.102, x1: 0.777, y: 0.531, under: 0.546 },
  first: { x0: 0.045, x1: 0.418, y0: 0.648, y1: 0.822 },
  second: { x0: 0.425, x1: 0.88, y0: 0.648, y1: 0.822 },
};

const Chip: React.FC<{ style: React.CSSProperties; children: React.ReactNode }> = ({ style, children }) => (
  <div style={{ position: 'absolute', background: C.paper, padding: '18px 26px', boxShadow: '0 10px 30px rgba(42,40,36,0.18)', ...style }}>{children}</div>
);

export const Intro: React.FC<{ lines: Line[] }> = ({ lines }) => {
  const f = useCurrentFrame();
  const at = (i: number) => lines[i].from;
  const end = (i: number) => lines[i].to;

  // 장면 A: 실제 병 사진, 병 쪽으로 천천히 다가간다
  const setIn = ramp(f, 0, 25);
  const setOut = ramp(f, at(1) - 5, at(1) + 20);
  const setCam = lerpCam({ nx: 0.55, ny: 0.5, zoom: 1 }, { nx: 0.7, ny: 0.52, zoom: 1.18 }, ramp(f, 0, at(1) + 20));
  const set = photoLayout(FULL, SET, setCam);
  const sales = ramp(f, 30, 55) * (1 - setOut);

  // 장면 B: 라벨 사진 카드
  const cardIn = ramp(f, at(1) - 5, at(1) + 20);
  const cardOut = ramp(f, at(4) - 10, at(4) + 15);
  const camWord = { nx: 0.44, ny: 0.5, zoom: 1.15 };
  const camPanels = { nx: 0.46, ny: 0.735, zoom: 1.2 };
  const card = photoLayout(CARD, LABEL, lerpCam(camWord, camPanels, ramp(f, at(3) - 10, at(3) + 30)));
  const wordLine = ramp(f, at(1) + 20, at(1) + 45);
  const gDouble = ramp(f, at(2) + 20, at(2) + 40);
  const gWood = ramp(f, at(2) + 45, at(2) + 65);
  const twoLine = ramp(f, at(2) + 150, at(2) + 175);
  const gTwo = ramp(f, at(2) + 165, at(2) + 190);
  const glossOut = ramp(f, at(3) - 15, at(3) + 5);
  const boxes = ramp(f, at(3) + 25, at(3) + 50);
  const arrow = ramp(f, at(3) + 70, at(3) + 110);
  const g1 = ramp(f, at(3) + 35, at(3) + 55);
  const g2 = ramp(f, at(3) + 85, at(3) + 105);

  // 장면 C: 캐스크 더미 위 질문
  const casksIn = ramp(f, at(4) - 10, at(4) + 15);
  const casksOut = ramp(f, at(6) + 5, at(6) + 35);
  const casks = photoLayout(FULL, CASKS, lerpCam({ nx: 0.5, ny: 0.6, zoom: 1.0 }, { nx: 0.5, ny: 0.62, zoom: 1.1 }, ramp(f, at(4), end(6))));
  const q1 = ramp(f, at(4) + 10, at(4) + 30);
  const q2 = ramp(f, at(5) + 5, at(5) + 25);
  const qOut = ramp(f, at(6), at(6) + 15);

  // 장면 D: 타이틀로 넘어갈 작은 병
  const bottle = ramp(f, at(6) + 25, at(6) + 75);

  // 라벨 위 주석 좌표
  const P = card.toScreen;
  const [wx0, wy] = P(L.word.x0, L.word.under);
  const [wx1] = P(L.word.x1, L.word.under);
  const [wmid] = P(L.word.mid, L.word.under);
  const [tx0, ty] = P(L.two.x0, L.two.under);
  const [tx1] = P(L.two.x1, L.two.under);
  const box = (b: typeof L.first) => {
    const [x0, y0] = P(b.x0, b.y0);
    const [x1, y1] = P(b.x1, b.y1);
    return { x0, y0, x1, y1 };
  };
  const b1 = box(L.first);
  const b2 = box(L.second);
  const rowY = [360, 520, 680];

  return (
    <AbsoluteFill style={{ background: C.paper }}>
      {/* A. 병 사진 */}
      {setOut < 1 && (
        <AbsoluteFill style={{ overflow: 'hidden', opacity: setIn * (1 - setOut) }}>
          <Img src={staticFile(SET.src)} style={{ ...set.imgStyle, filter: GRADE }} />
        </AbsoluteFill>
      )}
      <Chip style={{ left: 90, top: 790, opacity: sales, transform: `translateY(${(1 - sales) * 10}px)` }}>
        <div style={{ fontFamily: sans, fontSize: 17, letterSpacing: 4, color: C.amber }}>2026년 가을</div>
        <div style={{ fontFamily: serif, fontWeight: 700, fontSize: 40, color: C.ink, marginTop: 4 }}>위스키 판매 1위</div>
        <div style={{ fontFamily: sans, fontSize: 15, color: C.muted, marginTop: 8 }}>한 온라인 주류 판매처 기준 · 2026.8.19–11.17</div>
      </Chip>

      {/* B. 라벨 사진 카드 */}
      {cardIn > 0 && cardOut < 1 && (
        <>
          <div style={{ position: 'absolute', left: CARD.x, top: CARD.y, width: CARD.w, height: CARD.h, overflow: 'hidden', opacity: cardIn * (1 - cardOut), boxShadow: '0 18px 44px rgba(42,40,36,0.2)' }}>
            <Img src={staticFile(LABEL.src)} style={{ ...card.imgStyle, filter: GRADE }} />
          </div>
          <svg width={1920} height={1080} style={{ position: 'absolute', inset: 0, opacity: cardIn * (1 - cardOut) }}>
            {/* DOUBLEWOOD: 이름 전체 → DOUBLE·WOOD 따로 밑줄. 지시선 없이 오른쪽 풀이와 순서로 짝짓는다 */}
            <line x1={wx0} y1={wy} x2={wx0 + (wx1 - wx0) * wordLine} y2={wy} stroke={C.amber} strokeWidth={4} opacity={(1 - gDouble) * (1 - glossOut)} />
            <line x1={wx0} y1={wy} x2={wx0 + (wmid - 6 - wx0) * gDouble} y2={wy} stroke={C.amber} strokeWidth={5} opacity={1 - glossOut} />
            <line x1={wmid + 6} y1={wy} x2={wmid + 6 + (wx1 - wmid - 6) * gWood} y2={wy} stroke={C.amber} strokeWidth={5} opacity={1 - glossOut} />
            {/* MATURED IN TWO DISTINCT CASKS */}
            <line x1={tx0} y1={ty} x2={tx0 + (tx1 - tx0) * twoLine} y2={ty} stroke={C.amber} strokeWidth={4} opacity={1 - glossOut} />
            {/* 첫 번째·두 번째 캐스크 칸 */}
            {[b1, b2].map((b, i) => (
              <rect key={i} x={b.x0 - 6} y={b.y0 - 6} width={(b.x1 - b.x0 + 12) * boxes} height={b.y1 - b.y0 + 12} fill="none" stroke={C.amber} strokeWidth={4} rx={4} />
            ))}
            {[b1, b2].map((b, i) => (
              <g key={`n${i}`} opacity={boxes}>
                <circle cx={b.x0 + 8} cy={b.y0 - 8} r={22} fill={C.amber} />
                <text x={b.x0 + 8} y={b.y0} textAnchor="middle" fontFamily={serif} fontWeight={700} fontSize={26} fill={C.paper}>{i + 1}</text>
              </g>
            ))}
            {arrow > 0 && (
              <path
                d={`M ${(b1.x0 + b1.x1) / 2} ${b1.y1 + 14} Q ${(b1.x1 + b2.x0) / 2} ${b1.y1 + 90} ${(b2.x0 + b2.x1) / 2} ${b2.y1 + 14}`}
                fill="none" stroke={C.amber} strokeWidth={4} strokeLinecap="round" pathLength={1} strokeDasharray="1" strokeDashoffset={1 - arrow}
              />
            )}
          </svg>

          {/* 오른쪽 풀이 단 */}
          <div style={{ position: 'absolute', left: COL, top: 150, opacity: cardIn * (1 - glossOut) }}>
            <div style={{ fontFamily: sans, fontSize: 18, letterSpacing: 5, color: C.amber }}>라벨 위의 이름</div>
            <div style={{ fontFamily: serif, fontWeight: 700, fontSize: 64, color: C.ink, marginTop: 8 }}>DOUBLEWOOD</div>
          </div>
          {[
            { y: rowY[0], a: gDouble, k: 'DOUBLE', v: '두 번' },
            { y: rowY[1], a: gWood, k: 'WOOD', v: '나무 통, 캐스크' },
            { y: rowY[2], a: gTwo, k: 'MATURED IN TWO DISTINCT CASKS', v: '서로 다른 두 캐스크에서 숙성' },
          ].map((r) => (
            <div key={r.k} style={{ position: 'absolute', left: COL, top: r.y - 34, opacity: r.a * (1 - glossOut), transform: `translateX(${(1 - r.a) * 14}px)` }}>
              <div style={{ fontFamily: sans, fontSize: 17, letterSpacing: 3, color: C.muted }}>{r.k}</div>
              <div style={{ fontFamily: serif, fontWeight: 700, fontSize: 44, color: C.ink, marginTop: 4 }}>{r.v}</div>
            </div>
          ))}
          {[
            { y: 420, a: g1, n: '①', k: 'FIRST CASK', v: '첫 번째 캐스크에서 익히고' },
            { y: 600, a: g2, n: '②', k: 'SECOND CASK', v: '두 번째 캐스크에서 마무리' },
          ].map((r) => (
            <div key={r.k} style={{ position: 'absolute', left: COL, top: r.y, opacity: r.a * (1 - cardOut), transform: `translateX(${(1 - r.a) * 14}px)` }}>
              <div style={{ fontFamily: sans, fontSize: 17, letterSpacing: 3, color: C.muted }}>{r.n} {r.k}</div>
              <div style={{ fontFamily: serif, fontWeight: 700, fontSize: 48, color: C.ink, marginTop: 6 }}>{r.v}</div>
            </div>
          ))}
        </>
      )}

      {/* C. 캐스크 더미 위 질문 */}
      {casksIn > 0 && casksOut < 1 && (
        <AbsoluteFill style={{ overflow: 'hidden', opacity: casksIn * (1 - casksOut) }}>
          <Img src={staticFile(CASKS.src)} style={{ ...casks.imgStyle, filter: `${GRADE} brightness(0.5)` }} />
          <div style={{ position: 'absolute', top: 360, width: '100%', textAlign: 'center', opacity: 1 - qOut }}>
            <div style={{ fontFamily: serif, fontWeight: 700, fontSize: 72, color: C.paper, opacity: q1, transform: `translateY(${(1 - q1) * 14}px)` }}>왜 굳이 옮길까?</div>
            <div style={{ fontFamily: serif, fontWeight: 500, fontSize: 48, color: C.paper, marginTop: 24, opacity: q2 * 0.85, transform: `translateY(${(1 - q2) * 14}px)` }}>
              처음 생각한 사람은 누구였을까?
            </div>
          </div>
        </AbsoluteFill>
      )}

      {/* D. 타이틀로 넘어갈 작은 병 */}
      {bottle > 0 && (
        <svg width={1920} height={1080} style={{ position: 'absolute', inset: 0 }}>
          <path d={TITLE_BOTTLE} fill={C.ink} fillOpacity={0.05 * bottle} stroke={C.ink} strokeWidth={2.2} pathLength={1} strokeDasharray="1" strokeDashoffset={1 - bottle} />
        </svg>
      )}
    </AbsoluteFill>
  );
};
