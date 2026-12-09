// 1. 도입: 컷 목록 episodes/01-balvenie/shots-01-intro.md 그대로 18컷.
// 컷 시작은 "몇 번째 줄 시작에서 몇 초 뒤"로 묶어, 녹음이 바뀌어도 내레이션을 따라간다.
import React from 'react';
import { Sequence } from 'remotion';
import { DocumentShot, Marker, PhotoShot, QuoteCard, Tag, VideoShot, markerCircle, markerLine, type Pic } from '../parts/Shot';
import { ramp } from '../parts/shapes';
import { FPS, type Line } from './timeline';

const m = (file: string, w: number, h: number): Pic => ({ src: `media/${file}`, w, h });
const SET = m('ep01/doublewood-set.jpg', 3840, 2880);
const LABEL = m('ep01/doublewood-label.jpg', 1230, 1985);
const GLASS = m('ep01/glass-bar.jpg', 3840, 2560);
const TWO = m('ep01/glencairn-two.jpg', 3840, 3248);
const ROWS = m('ep01/barrels-rows.jpg', 2508, 1894);
const OAK = m('ep01/oak-barrels.jpg', 3840, 2880);
const BOURBON = m('ep01/bourbon-barrels.jpg', 3264, 1836);
const SHERRY = m('ep01/sherry-bodega.jpg', 3840, 2560);
const JURA = m('ep01/casks-jura.jpg', 3840, 2521);
const DIST = m('balvenie-geograph-8120531.jpg', 3840, 2880);
const STILLS = m('ep01/stills.jpg', 3200, 2400);
const SPEY = m('ep01/speyside.jpg', 1600, 956);
const CLOCK = m('ep01/dufftown-clock.jpg', 3840, 2573);

// 라벨을 액자로 띄우는 자리와 라벨 사진 속 위치(비율, 격자로 잼)
const DOC = { x: 650, y: 40, w: 620, h: 1000 };
const L = {
  word: { x0: 0.138, x1: 0.732, y: 0.51 },
  two: { x0: 0.102, x1: 0.777, y: 0.548 },
  first: { x0: 0.045, x1: 0.418, y0: 0.648, y1: 0.822 },
  second: { x0: 0.425, x1: 0.88, y0: 0.648, y1: 0.822 },
};

type ShotDef = { line: number; at: number; render: () => React.ReactNode };

const SHOTS: ShotDef[] = [
  { line: 0, at: 0, render: () => <VideoShot src="media/mixkit-5145.mp4" w={1080} h={1920} startFrom={30} /> },
  { line: 0, at: 2.6, render: () => <PhotoShot pic={GLASS} from={{ nx: 0.68, ny: 0.55, zoom: 1.35 }} to={{ nx: 0.74, ny: 0.55, zoom: 1.4 }} /> },
  {
    line: 0, at: 5.0, render: () => (
      <>
        <PhotoShot pic={SET} from={{ nx: 0.6, ny: 0.52, zoom: 1.0 }} to={{ nx: 0.68, ny: 0.52, zoom: 1.12 }} />
        <Tag text="2026년 가을 · 판매 1위" note="한 온라인 주류 판매처 기준 · 2026.8.19–11.17" />
      </>
    ),
  },
  { line: 1, at: 0, render: () => <PhotoShot pic={SET} from={{ nx: 0.72, ny: 0.6, zoom: 1.6 }} to={{ nx: 0.73, ny: 0.63, zoom: 1.95 }} /> },
  {
    line: 1, at: 2.1, render: () => (
      <DocumentShot pic={LABEL} bg={SET} win={DOC} from={{ nx: 0.44, ny: 0.49, zoom: 1.45 }} to={{ nx: 0.44, ny: 0.5, zoom: 1.55 }}
        overlay={(P, f) => {
          const [x0, y] = P(L.word.x0, L.word.y);
          const [x1] = P(L.word.x1, L.word.y);
          return <Marker d={markerLine(x0, y, x1, 3)} progress={ramp(f, 12, 32)} />;
        }}
      />
    ),
  },
  { line: 2, at: 0, render: () => <PhotoShot pic={TWO} from={{ nx: 0.5, ny: 0.62, zoom: 1.0 }} to={{ nx: 0.5, ny: 0.64, zoom: 1.1 }} /> },
  {
    line: 2, at: 2.55, render: () => (
      <>
        <DocumentShot pic={LABEL} bg={SET} win={DOC} from={{ nx: 0.4, ny: 0.53, zoom: 1.5 }} to={{ nx: 0.48, ny: 0.53, zoom: 1.5 }}
          overlay={(P, f) => {
            const [x0, y] = P(L.two.x0, L.two.y);
            const [x1] = P(L.two.x1, L.two.y);
            return <Marker d={markerLine(x0, y, x1, 7)} progress={ramp(f, 8, 30)} />;
          }}
        />
        <Tag text="두 개의 캐스크에서 숙성" note="MATURED IN TWO DISTINCT CASKS" delay={24} />
      </>
    ),
  },
  {
    line: 2, at: 4.95, render: () => (
      <>
        <PhotoShot pic={ROWS} from={{ nx: 0.35, ny: 0.6, zoom: 1.12 }} to={{ nx: 0.62, ny: 0.6, zoom: 1.12 }} />
        <Tag text="CASK · 캐스크" />
      </>
    ),
  },
  { line: 2, at: 6.95, render: () => <PhotoShot pic={OAK} from={{ nx: 0.5, ny: 0.7, zoom: 1.05 }} to={{ nx: 0.5, ny: 0.6, zoom: 1.12 }} /> },
  {
    line: 3, at: 0, render: () => (
      <>
        <PhotoShot pic={BOURBON} from={{ nx: 0.5, ny: 0.5, zoom: 1.0 }} to={{ nx: 0.45, ny: 0.48, zoom: 1.15 }} />
        <Tag text="① 첫 번째 캐스크" />
      </>
    ),
  },
  {
    line: 3, at: 2.3, render: () => (
      <>
        <PhotoShot pic={SHERRY} from={{ nx: 0.5, ny: 0.55, zoom: 1.0 }} to={{ nx: 0.5, ny: 0.55, zoom: 1.2 }} />
        <Tag text="② 두 번째 캐스크 · 셰리" />
      </>
    ),
  },
  {
    line: 3, at: 4.6, render: () => (
      <DocumentShot pic={LABEL} bg={SET} win={DOC} from={{ nx: 0.46, ny: 0.735, zoom: 1.3 }} to={{ nx: 0.46, ny: 0.74, zoom: 1.35 }}
        overlay={(P, f) => {
          const box = (b: typeof L.first) => {
            const [x0, y0] = P(b.x0, b.y0);
            const [x1, y1] = P(b.x1, b.y1);
            return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, rx: (x1 - x0) / 2 + 18, ry: (y1 - y0) / 2 + 22, bottom: y1 };
          };
          const a = box(L.first);
          const b = box(L.second);
          const arrow = `M ${a.cx} ${a.bottom + 34} Q ${(a.cx + b.cx) / 2} ${a.bottom + 110} ${b.cx} ${b.bottom + 34}`;
          return (
            <>
              <Marker d={markerCircle(a.cx, a.cy, a.rx, a.ry, 2)} progress={ramp(f, 4, 22)} width={6} />
              <Marker d={markerCircle(b.cx, b.cy, b.rx, b.ry, 5)} progress={ramp(f, 16, 34)} width={6} />
              <Marker d={arrow} progress={ramp(f, 34, 58)} width={6} />
            </>
          );
        }}
      />
    ),
  },
  { line: 4, at: 0, render: () => <PhotoShot pic={JURA} from={{ nx: 0.5, ny: 0.6, zoom: 1.0 }} to={{ nx: 0.48, ny: 0.62, zoom: 1.12 }} dark={0.35} /> },
  { line: 4, at: 3.05, render: () => <QuoteCard text="왜 굳이 옮길까?" /> },
  { line: 5, at: 0, render: () => <PhotoShot pic={DIST} from={{ nx: 0.45, ny: 0.5, zoom: 1.0 }} to={{ nx: 0.42, ny: 0.48, zoom: 1.12 }} dark={0.3} /> },
  { line: 5, at: 2.45, render: () => <PhotoShot pic={STILLS} from={{ nx: 0.5, ny: 0.5, zoom: 1.05 }} to={{ nx: 0.5, ny: 0.45, zoom: 1.18 }} dark={0.15} /> },
  { line: 6, at: 0, render: () => <PhotoShot pic={SPEY} from={{ nx: 0.42, ny: 0.5, zoom: 1.02 }} to={{ nx: 0.56, ny: 0.5, zoom: 1.02 }} /> },
  {
    line: 6, at: 2.45, render: () => (
      <>
        <PhotoShot pic={CLOCK} from={{ nx: 0.5, ny: 0.55, zoom: 1.0 }} to={{ nx: 0.5, ny: 0.5, zoom: 1.15 }} />
        <Tag text="DUFFTOWN · 더프타운" />
      </>
    ),
  },
];

export const Intro: React.FC<{ lines: Line[]; end: number }> = ({ lines, end }) => {
  const starts = SHOTS.map((s) => lines[s.line].from + Math.round(s.at * FPS));
  return (
    <>
      {SHOTS.map((s, i) => {
        const from = starts[i];
        const to = i + 1 < SHOTS.length ? starts[i + 1] + 5 : end; // 다음 컷이 디졸브로 덮을 만큼 겹친다
        return (
          <Sequence key={i} from={from} durationInFrames={Math.max(1, to - from)}>
            {s.render()}
          </Sequence>
        );
      })}
    </>
  );
};
