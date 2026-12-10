// 4번 구간 "발베니가 직접 하는 다섯 가지 기술".
// 3번(종이 보드)과 다른 문법을 섞는다: 장 제목 카드 → 다섯 칸 분할 → 꽉 찬 사진 + 도해 → 빨간 외곽선 → 인용 카드 → 다시 분할에서 다섯 번째 칸이 화면을 채운다.
import React from 'react';
import { AbsoluteFill, Audio, Img, Sequence, interpolate, staticFile, useCurrentFrame } from 'remotion';
import { display, serif } from '../style';
import { mix, pen, r } from '../parts/board';
import { AMBER, ChapterCard, DARK, FullPhoto, PAPER, Outline, NameTag } from '../parts/grammar';
import { LINES } from './timeline';

const W = 1920;
const H = 1080;
const M = 'media/ep01';

const S4 = LINES.filter((l) => l.section.startsWith('4'));
const L = (i: number) => S4[i];
export const SECTION4_FROM = S4[0].from - 20;
export const SECTION4_FRAMES = S4[S4.length - 1].to + 30 - SECTION4_FROM;

const CRAFTS = [
  { src: 'barley-field.jpg', pos: '40% 50%', label: '농부', en: 'FARMER', line: 1 },
  { src: 'malting-turning.jpg', pos: '62% 40%', label: '몰트 장인', en: 'MALTMAN', line: 2 },
  { src: 'coppersmith.jpg', pos: '45% 55%', label: '코퍼 스미스', en: 'COPPERSMITH', line: 3 },
  { src: 'cooperage.jpg', pos: '78% 55%', label: '쿠퍼', en: 'COOPER', line: 4 },
  { src: 'glencairn-two.jpg', pos: '50% 60%', label: '몰트 마스터', en: 'MALT MASTER', line: 5 },
];
const PW = W / 5;

/** 다섯 칸 분할. open[i]: 칸이 아래에서 위로 채워지는 정도, grow: 한 칸이 화면 전체로 커지는 정도. */
const Panels: React.FC<{ f: number; open: number[]; dim: number[]; grow?: { i: number; t: number; center?: boolean } }> = ({ f, open, dim, grow }) => (
  <AbsoluteFill style={{ background: DARK }}>
    {CRAFTS.map((c, i) => {
      const g = grow && grow.i === i ? grow.t : 0;
      const others = grow && grow.i !== i ? grow.t : 0;
      // 가운데로 옮겨 가는 이름(center일 때): 사라지지 않고 커지며 화면 가운데에 선다
      const c2 = grow?.center ? g : 0;
      const drift = interpolate(f, [L(c.line).from, L(c.line).from + 600], [1.12, 1.0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
      return (
        <div key={c.label} style={{ position: 'absolute', left: mix(i * PW, 0, g), top: 0, width: mix(PW, W, g), height: H, overflow: 'hidden', zIndex: g > 0 ? 2 : 1,
          clipPath: `inset(${(1 - open[i]) * 100}% 0 0 0)`, opacity: 1 - others, borderRight: g > 0 ? 'none' : `2px solid ${DARK}` }}>
          <Img src={staticFile(`${M}/${c.src}`)} style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: c.pos, transform: `scale(${drift})`,
            filter: `grayscale(${dim[i]}) brightness(${1 - 0.55 * dim[i]})` }} />
          <div style={{ position: 'absolute', inset: 0, background: 'linear-gradient(180deg, rgba(23,18,14,0.55) 0%, rgba(23,18,14,0) 28%, rgba(23,18,14,0) 62%, rgba(23,18,14,0.85) 100%)', opacity: 1 - g }} />
          <div style={{ position: 'absolute', left: 28, top: 26, fontFamily: display, fontWeight: 700, fontSize: 64, color: AMBER, opacity: (1 - g) * r(f, L(c.line).from + 6, L(c.line).from + 18) }}>{i + 1}</div>
          {c2 > 0 && <div style={{ position: 'absolute', inset: 0, background: `rgba(23,18,14,${0.45 * c2})` }} />}
          <div style={{ position: 'absolute', left: mix(28, mix(PW, W, g) / 2, c2), bottom: mix(40, H / 2 - 90, c2), transform: `translateX(${-50 * c2}%)`,
            textAlign: c2 > 0.5 ? 'center' : 'left', opacity: (grow?.center ? 1 : 1 - g) * r(f, L(c.line).from + 8, L(c.line).from + 22) }}>
            <div style={{ fontFamily: display, fontWeight: 700, fontSize: mix(24, 40, c2), letterSpacing: mix(6, 16, c2), color: AMBER }}>{c.en}</div>
            <div style={{ fontFamily: serif, fontWeight: 700, fontSize: mix(48, 140, c2), color: PAPER, marginTop: mix(6, 14, c2), whiteSpace: 'nowrap',
              textShadow: `0 8px 40px rgba(0,0,0,${0.6 * c2})` }}>{c.label}</div>
          </div>
        </div>
      );
    })}
  </AbsoluteFill>
);

export const Section4: React.FC<{ withVoice?: boolean }> = ({ withVoice = true }) => {
  const f = useCurrentFrame() + SECTION4_FROM;

  const splitA = L(1).from - 6;
  const expandA = L(6).from - 8;
  const floorA = L(7).from - 4;
  const floorPunch = L(7).from + 90;
  const sproutA = L(8).from - 4;
  const turnA = L(8).from + 100;
  const kilnA = L(9).from - 4;
  const pagodaA = L(9).from + 120;
  const quoteA = L(10).from - 6;
  const split2A = L(11).from - 6;
  // 탑 지붕: 외곽선이 있는 동안은 거의 멈추고, 그 뒤 물러나 증류소 전체를 보여 준다
  const pagodaZ = mix(1.6, 1.66, interpolate(f, [pagodaA, quoteA], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' })) * mix(1, 0.75, r(f, quoteA, split2A));
  const expA = L(12).from + 40;
  const finalGrow = r(f, L(13).from - 6, L(13).from + 30);

  const open = CRAFTS.map((c, i) => (f >= split2A ? r(f, split2A + i * 5, split2A + i * 5 + 12) : r(f, L(c.line).from - 4, L(c.line).from + 12)));
  const dim1 = CRAFTS.map(() => 0);
  const dim2 = CRAFTS.map((_, i) => (i === 4 ? 0 : r(f, L(11).from + 70, L(11).from + 100)));

  return (
    <AbsoluteFill style={{ background: DARK }}>
      {/* 1) 장 제목 */}
      <ChapterCard f={f} a={SECTION4_FROM} out={L(0).from + 95} kicker="FIVE RARE CRAFTS" title="다섯 가지 기술" />
      {/* 소개 문장의 남은 시간: 다섯 사진이 빠르게 한 번씩 스친다 */}
      {f >= L(0).from + 82 && f < splitA + 6 && (() => {
        const a = L(0).from + 82;
        const seg = (splitA + 6 - a) / CRAFTS.length;
        const k = Math.min(CRAFTS.length - 1, Math.floor((f - a) / seg));
        const c = CRAFTS[k];
        return (
          <AbsoluteFill style={{ opacity: r(f, a, a + 8) * (1 - r(f, splitA - 2, splitA + 6)) }}>
            <FullPhoto src={c.src} f={f} a={a + k * seg} b={a + (k + 1) * seg} z={[1.18, 1.08]} pos={c.pos} />
          </AbsoluteFill>
        );
      })()}

      {/* 2) 다섯 칸이 한 칸씩 채워지고, 몰트 장인 칸이 화면을 채운다 */}
      {f >= splitA && f < floorA + 14 && <Panels f={f} open={open} dim={dim1} grow={{ i: 1, t: r(f, expandA, expandA + 34) }} />}

      {/* 3) 몰팅 플로어: 꽉 찬 사진 + 이름표 */}
      {f >= floorA && f < sproutA + 14 && (
        <AbsoluteFill style={{ opacity: r(f, floorA, floorA + 14) }}>
          {f < floorPunch
            ? <FullPhoto src="malting-floor.jpg" f={f} a={floorA} b={floorPunch} z={[1.02, 1.1]} origin="50% 70%" />
            : <FullPhoto src="malting-floor.jpg" f={f} a={floorPunch} b={sproutA + 14} z={[1.5, 1.58]} origin="45% 82%" />}
          <NameTag f={f} at={L(7).from + 30} out={floorPunch + 2} text="MALTING FLOOR" sub="몰팅 플로어 · 보리를 펼쳐 싹을 틔운다" x={110} y={110} />
        </AbsoluteFill>
      )}

      {/* 3b) 싹 틔우기: 싹 난 보리 낟알 */}
      {f >= sproutA && f < turnA + 14 && (
        <AbsoluteFill style={{ opacity: r(f, sproutA, sproutA + 10) }}>
          <FullPhoto src="sprouting-barley.jpg" f={f} a={sproutA} b={turnA + 14} z={[1.25, 1.05]} origin="50% 40%" />
          <NameTag f={f} at={sproutA + 16} out={turnA + 4} text="GERMINATION" sub="싹 틔우기" x={110} y={110} />
        </AbsoluteFill>
      )}

      {/* 4) 뒤집기: 사진 위 도해(뒤집는 화살표, 하루 최대 네 번) */}
      {f >= turnA && f < kilnA + 14 && (
        <AbsoluteFill style={{ opacity: r(f, turnA, turnA + 12) }}>
          <FullPhoto src="malting-turning.jpg" f={f} a={turnA} b={kilnA + 14} z={[1.0, 1.08]} pos="50% 35%" />
          <AbsoluteFill style={{ background: 'linear-gradient(90deg, rgba(23,18,14,0) 45%, rgba(23,18,14,0.7) 100%)' }} />
          <svg width={W} height={H} style={{ position: 'absolute', inset: 0 }}>
            <path d="M 760 760 C 860 560, 1100 520, 1200 640" fill="none" stroke={AMBER} strokeWidth={8} strokeLinecap="round" pathLength={1} strokeDasharray={`${r(f, turnA + 14, turnA + 40)} 1`} />
            <path d="M 1170 600 L 1204 646 L 1150 650" fill="none" stroke={AMBER} strokeWidth={8} strokeLinecap="round" strokeLinejoin="round" opacity={r(f, turnA + 38, turnA + 42)} />
            {[0, 1, 2, 3].map((i) => (
              <path key={i} d={`M ${1480 + i * 52} 560 L ${1468 + i * 52} 680`} stroke={AMBER} strokeWidth={14} strokeLinecap="round" pathLength={1}
                strokeDasharray={`${r(f, turnA + 50 + i * 12, turnA + 60 + i * 12)} 1`} />
            ))}
          </svg>
          <div style={{ position: 'absolute', left: 1460, top: 440, fontFamily: pen, fontSize: 96, color: PAPER, clipPath: `inset(-20% ${100 - r(f, turnA + 40, turnA + 56) * 100}% -20% 0)` }}>하루 최대</div>
          <div style={{ position: 'absolute', left: 1460, top: 710, fontFamily: pen, fontSize: 80, color: PAPER, opacity: r(f, turnA + 100, turnA + 114) }}>매일, 손으로</div>
        </AbsoluteFill>
      )}

      {/* 5) 가마 → 탑 지붕(빨간 외곽선) */}
      {f >= kilnA && f < split2A + 14 && (
        <AbsoluteFill style={{ opacity: r(f, kilnA, kilnA + 12) }}>
          <FullPhoto src="kiln-floor.jpg" f={f} a={kilnA} b={pagodaA + 10} z={[1.15, 1.02]} />
          <NameTag f={f} at={L(9).from + 30} out={pagodaA} text="KILN" sub="가마 · 무연탄과 피트로 말린다" x={110} y={110} />
          {f >= pagodaA && (
            <AbsoluteFill style={{ opacity: r(f, pagodaA, pagodaA + 12) }}>
              <FullPhoto src="balvenie-distillery.jpg" f={f} a={pagodaA} b={pagodaA + 1} z={[pagodaZ, pagodaZ]} origin="29% 45%"
                filter={`brightness(${1 - 0.45 * (r(f, pagodaA + 20, pagodaA + 40) - r(f, quoteA, quoteA + 24))})`} />
              <AbsoluteFill style={{ opacity: 1 - r(f, quoteA, quoteA + 16) }}>
              <Outline f={f} a={pagodaA + 24} b={pagodaA + 56}
                d="M 515 395 L 560 352 L 605 395 L 625 450 L 705 615 L 660 655 L 455 655 L 410 615 L 495 450 Z" />
              </AbsoluteFill>
              <AbsoluteFill style={{ background: 'linear-gradient(180deg, rgba(23,18,14,0) 55%, rgba(23,18,14,0.75) 100%)', opacity: r(f, quoteA, quoteA + 20) }} />
              <div style={{ position: 'absolute', left: 110, bottom: 100, fontFamily: pen, fontSize: 96, color: PAPER,
                clipPath: `inset(-20% ${100 - r(f, quoteA + 24, quoteA + 56) * 100}% -20% 0)` }}>스코틀랜드에서 몇 곳뿐</div>
              <div style={{ position: 'absolute', left: 800, top: 260, opacity: 1 - r(f, quoteA, quoteA + 20), fontFamily: pen, fontSize: 104, color: PAPER, clipPath: `inset(-20% ${100 - r(f, pagodaA + 50, pagodaA + 74) * 100}% -20% 0)` }}>가마의 지붕</div>
            </AbsoluteFill>
          )}
        </AbsoluteFill>
      )}


      {/* 7) 다시 다섯 칸, 다섯 번째(몰트 마스터)만 남아 화면을 채운다 */}
      {f >= split2A && (
        <AbsoluteFill style={{ transform: `scale(${mix(1, 1.08, r(f, L(13).from + 30, L(13).to + 30))})` }}>
          <Panels f={f} open={open} dim={dim2} grow={{ i: 4, t: finalGrow, center: true }} />
        </AbsoluteFill>
      )}

      {/* 8) "한 사람의 실험": 버번 캐스크에서 셰리 캐스크로 위스키가 옮겨 간다(도입부 그림 재사용) */}
      {f >= expA && f < L(13).from + 4 && (() => {
        const o = r(f, expA, expA + 12) * (1 - r(f, L(13).from - 12, L(13).from + 4));
        const flow = r(f, expA + 40, expA + 110);
        return (
          <AbsoluteFill style={{ background: '#EDE3CC', opacity: o }}>
            <Img src={staticFile(`${M}/ai/wash.png`)} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', opacity: 0.5, mixBlendMode: 'multiply' }} />
            <div style={{ position: 'absolute', inset: 0, transform: `scale(${mix(1.06, 1.0, r(f, expA, L(13).from))})` }}>
              <Img src={staticFile(`${M}/ai/cask-bourbon.png`)} style={{ position: 'absolute', left: 170, top: 300, width: 680 }} />
              <Img src={staticFile(`${M}/ai/cask-sherry.png`)} style={{ position: 'absolute', left: 1070, top: 300, width: 680 }} />
              <svg width={W} height={H} style={{ position: 'absolute', inset: 0 }}>
                <path d="M 700 470 C 860 300, 1060 300, 1200 450" fill="none" stroke={AMBER} strokeWidth={10} strokeLinecap="round" pathLength={1} strokeDasharray={`${flow} 1`} />
                <path d="M 1166 418 L 1204 456 L 1150 464" fill="none" stroke={AMBER} strokeWidth={10} strokeLinecap="round" strokeLinejoin="round" opacity={r(f, expA + 106, expA + 112)} />
              </svg>
              <div style={{ position: 'absolute', left: 0, right: 0, top: 120, textAlign: 'center', fontFamily: pen, fontSize: 110, color: '#2A211B',
                clipPath: `inset(-20% ${100 - r(f, expA + 20, expA + 50) * 100}% -20% 0)` }}>한 사람의 실험</div>
            </div>
          </AbsoluteFill>
        );
      })()}

      {withVoice && S4.map((l) => (
        <Sequence key={l.n} from={l.from - SECTION4_FROM} durationInFrames={l.to - l.from + 2}>
          <Audio src={staticFile(l.file)} />
        </Sequence>
      ))}
    </AbsoluteFill>
  );
};
