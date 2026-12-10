// 4번 구간 "발베니가 직접 하는 다섯 가지 기술". 3번과 같은 보드 방식이다.
// 위쪽: 다섯 기술 인화지가 한 줄로 놓인다 → 아래쪽: 몰팅 플로어 묶음(바닥 · 뒤집기 · 가마 · 탑 지붕) → 다시 위로, 다섯 번째(몰트 마스터)로 들어간다.
import React from 'react';
import { AbsoluteFill, Audio, Img, Sequence, staticFile, useCurrentFrame } from 'remotion';
import { Hand, PrintCard, Tag, camera, r, type Print } from '../parts/board';
import { LINES } from './timeline';

const W = 1920;
const H = 1080;
const PAPER = '#EDE3CC';
const RED = '#8A2E1E';
const M = 'media/ep01';

const S4 = LINES.filter((l) => l.section.startsWith('4'));
const L = (i: number) => S4[i];
export const SECTION4_FROM = S4[0].from - 20;
export const SECTION4_FRAMES = S4[S4.length - 1].to + 30 - SECTION4_FROM;

// 다섯 기술(위쪽 줄)
const ROW_Y = 590;
const CRAFTS: { p: Print; label: string; line: number }[] = [
  { p: { x: 230, y: ROW_Y, w: 350, h: 460, rot: -2.5, src: 'barley-field.jpg' }, label: '농부', line: 1 },
  { p: { x: 595, y: ROW_Y + 20, w: 350, h: 460, rot: 1.5, src: 'malting-turning.jpg', pos: '60% 40%' }, label: '몰트 장인', line: 2 },
  { p: { x: 960, y: ROW_Y - 10, w: 350, h: 460, rot: -1, src: 'coppersmith.jpg', pos: '50% 60%' }, label: '코퍼 스미스', line: 3 },
  { p: { x: 1325, y: ROW_Y + 15, w: 350, h: 460, rot: 2, src: 'cooperage.jpg', pos: '78% 55%' }, label: '쿠퍼', line: 4 },
  { p: { x: 1690, y: ROW_Y, w: 350, h: 460, rot: -1.5, src: 'glencairn-two.jpg' }, label: '몰트 마스터', line: 5 },
];

// 몰팅 플로어 묶음(아래쪽)
const FLOOR: Print = { x: 620, y: 1600, w: 900, h: 600, rot: -1.5, src: 'malting-floor.jpg' };
const TURN: Print = { x: 1420, y: 1560, w: 560, h: 590, rot: 2, src: 'malting-turning.jpg' };
const KILN: Print = { x: 520, y: 2330, w: 760, h: 570, rot: 1.5, src: 'kiln-floor.jpg' };
const PAGODA: Print = { x: 1340, y: 2360, w: 840, h: 630, rot: -2, src: 'balvenie-distillery.jpg' };

export const Section4: React.FC<{ withVoice?: boolean }> = ({ withVoice = true }) => {
  const f = useCurrentFrame() + SECTION4_FROM;

  const cam = camera(f, [
    { f: SECTION4_FROM, x: 960, y: 500, s: 1.15 },
    { f: L(0).from + 60, x: 960, y: 500, s: 1.06 },
    { f: L(5).to, x: 960, y: 520, s: 1.04 },
    // "가장 눈에 띄는 건 몰트" → 몰트 장인 인화지로
    { f: L(6).from + 30, x: CRAFTS[1].p.x, y: CRAFTS[1].p.y, s: 2.2 },
    { f: L(6).to, x: CRAFTS[1].p.x, y: CRAFTS[1].p.y, s: 2.3 },
    // 몰팅 플로어
    { f: L(7).from + 34, x: FLOOR.x, y: FLOOR.y, s: 1.95 },
    { f: L(7).to, x: FLOOR.x, y: FLOOR.y, s: 2.0 },
    // 펼쳐 싹 틔우고 → 뒤집기
    { f: L(8).from + 90, x: FLOOR.x + 120, y: FLOOR.y, s: 2.0 },
    { f: L(8).from + 125, x: TURN.x + 60, y: TURN.y + 10, s: 1.6 },
    { f: L(8).to, x: TURN.x + 60, y: TURN.y + 10, s: 1.65 },
    // 가마 → 탑 지붕
    { f: L(9).from + 30, x: KILN.x, y: KILN.y, s: 2.2 },
    { f: L(9).from + 120, x: KILN.x, y: KILN.y, s: 2.25 },
    { f: L(9).from + 150, x: PAGODA.x, y: PAGODA.y, s: 2.0 },
    { f: L(9).to + 6, x: PAGODA.x - 60, y: PAGODA.y - 90, s: 2.3 },
    // 몇 곳 남지 않았다: 묶음 전체
    { f: L(10).from + 34, x: 990, y: 2010, s: 0.69 },
    { f: L(10).to, x: 990, y: 2010, s: 0.68 },
    // 다섯 가지 기술이 남아 있다: 다시 위 줄
    { f: L(11).from + 40, x: 960, y: 520, s: 1.04 },
    { f: L(12).from + 40, x: 960, y: 520, s: 1.06 },
    // 다섯 번째 기술, 몰트 마스터 안으로
    { f: L(13).to, x: CRAFTS[4].p.x, y: CRAFTS[4].p.y, s: 3.0 },
  ]);
  const boardTf = `translate(${W / 2}px, ${H / 2}px) scale(${cam.s}) translate(${-cam.x}px, ${-cam.y}px)`;

  // 위 줄: 끝 무렵 다른 네 장은 빛이 빠지고 다섯 번째만 남는다
  const dimOthers = r(f, L(12).from + 20, L(12).from + 70);
  // 하루 최대 네 번: 획이 하나씩
  const tally = (i: number) => r(f, L(8).from + 140 + i * 12, L(8).from + 150 + i * 12);
  const pagodaRing = r(f, L(9).from + 165, L(9).from + 195);
  const pagodaNote = [L(9).from + 190, L(9).from + 215] as const;

  return (
    <AbsoluteFill style={{ background: PAPER, overflow: 'hidden' }}>
      <div style={{ position: 'absolute', left: 0, top: 0, width: 2000, height: 3000, transformOrigin: '0 0', transform: boardTf }}>
        <div style={{ position: 'absolute', left: -3000, top: -3000, width: 9000, height: 9000, background: PAPER }} />
        <Img src={staticFile(`${M}/ai/wash.png`)} style={{ position: 'absolute', left: -400, top: -300, width: 2800, height: 3300, objectFit: 'cover', opacity: 0.16, mixBlendMode: 'multiply' }} />

        {/* 제목 */}
        <Hand x={560} y={150} f={f} a={L(0).from + 10} b={L(0).from + 70} size={120}>발베니의 다섯 가지 기술</Hand>
        <svg width={2000} height={3000} style={{ position: 'absolute', left: 0, top: 0, overflow: 'visible' }}>
          <path d="M 560 300 Q 960 285 1370 300" fill="none" stroke="#E2A85A" strokeWidth={10} strokeLinecap="round" pathLength={1}
            strokeDasharray={`${r(f, L(0).from + 70, L(0).from + 100)} 1`} />
        </svg>

        {/* 다섯 기술 */}
        {CRAFTS.map(({ p, label, line }, i) => {
          const dim = i === 4 ? 0 : dimOthers;
          return (
            <div key={label} style={{ opacity: 1 - 0.65 * dim, filter: `grayscale(${dim})` }}>
              <PrintCard p={p} f={f} drop={L(line).from - 4} />
              <Hand x={p.x - 140} y={p.y + p.h / 2 + 34} f={f} a={L(line).from + 8} b={L(line).from + 34} size={74}>
                <span style={{ color: RED, marginRight: 14 }}>{i + 1}</span>{label}
              </Hand>
            </div>
          );
        })}

        {/* 몰팅 플로어 묶음 */}
        <PrintCard p={FLOOR} f={f} drop={L(7).from + 6} />
        <Hand x={FLOOR.x - 440} y={FLOOR.y + 320} f={f} a={L(7).from + 40} b={L(7).from + 80} size={80}>몰팅 플로어</Hand>
        <PrintCard p={TURN} f={f} drop={L(8).from + 100} />
        <Hand x={TURN.x - 300} y={TURN.y + 320} f={f} a={L(8).from + 132} b={L(8).from + 150} size={72} color={RED}>하루 최대</Hand>
        <svg width={2000} height={3000} style={{ position: 'absolute', left: 0, top: 0, overflow: 'visible' }}>
          {[0, 1, 2, 3].map((i) => (
            <path key={i} d={`M ${1460 + i * 34} ${1880} L ${1452 + i * 34} ${1950}`} stroke={RED} strokeWidth={9} strokeLinecap="round" pathLength={1} strokeDasharray={`${tally(i)} 1`} />
          ))}
        </svg>
        <PrintCard p={KILN} f={f} drop={L(9).from + 4} />
        <Hand x={KILN.x - 380} y={KILN.y + 305} f={f} a={L(9).from + 50} b={L(9).from + 100} size={70}>가마 · 무연탄과 피트</Hand>
        <PrintCard p={PAGODA} f={f} drop={L(9).from + 130}>
          {/* 탑 지붕에 원과 지시선 */}
          <svg viewBox="0 0 100 75" preserveAspectRatio="none" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', overflow: 'visible' }}>
            <ellipse cx={28.5} cy={37} rx={6.5} ry={7.5} fill="none" stroke={RED} strokeWidth={0.9} pathLength={1} strokeDasharray={`${pagodaRing} 1`} transform="rotate(-8 28.5 37)" />
            <path d="M 34.5 33 Q 46 20 58 16" fill="none" stroke={RED} strokeWidth={0.7} strokeLinecap="round" pathLength={1} strokeDasharray={`${r(f, pagodaNote[0] - 8, pagodaNote[0] + 6)} 1`} />
          </svg>
        </PrintCard>
        <Hand x={1415} y={2085} f={f} a={pagodaNote[0]} b={pagodaNote[1]} size={58} color={RED}>가마의 지붕</Hand>
        <Hand x={1000} y={2690} f={f} a={L(10).from + 40} b={L(10).from + 90} size={96} color={RED}>스코틀랜드에서 몇 곳뿐</Hand>
      </div>

      <Tag f={f} at={L(7).from + 40} out={L(7).to + 10} big="MALTING FLOOR" small="보리를 바닥에 펼쳐 싹을 틔우는 곳" />
      <Tag f={f} at={L(9).from + 34} out={L(9).from + 128} big="KILN" small="가마 · 싹 튼 보리를 말린다" />

      <AbsoluteFill style={{ pointerEvents: 'none', background: 'radial-gradient(ellipse at 50% 45%, rgba(0,0,0,0) 55%, rgba(40,22,8,0.35) 100%)' }} />
      {withVoice && S4.map((l) => (
        <Sequence key={l.n} from={l.from - SECTION4_FROM} durationInFrames={l.to - l.from + 2}>
          <Audio src={staticFile(l.file)} />
        </Sequence>
      ))}
    </AbsoluteFill>
  );
};
