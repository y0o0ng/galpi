// 1편 타임라인: 줄별 음성 길이(lines.json)에 우리가 정한 쉼을 넣어 줄마다 시작 프레임을 정한다.
// 임시 TTS를 최종 녹음으로 바꾸면 lines.json의 dur만 다시 재면 된다.
import data from './lines.json';

export const FPS = 30;
const LEAD_IN = 0.8; // 첫 줄 전
const GAP_LINE = 0.45; // 같은 구간 안
const GAP_SECTION = 1.2; // 구간 사이
// 구간 앞에 더 두는 시간(초). 2번 타이틀은 내레이션이 없어서 3번 앞에 자리를 만든다.
const EXTRA_BEFORE_SECTION: Record<string, number> = { '3': 4.5 };
const TAIL = 3; // 마지막 줄 뒤

export type Line = { n: number; section: string; text: string; dur: number; from: number; to: number; file: string };

const raw = data.lines as { n: number; section: string; text: string; dur: number; holdBefore: number }[];

export const LINES: Line[] = (() => {
  const out: Line[] = [];
  let t = LEAD_IN;
  raw.forEach((l, i) => {
    if (i > 0) {
      const prev = raw[i - 1];
      t += prev.section === l.section ? (l.holdBefore || GAP_LINE) : GAP_SECTION + (EXTRA_BEFORE_SECTION[l.section] ?? 0);
    }
    out.push({
      ...l,
      from: Math.round(t * FPS),
      to: Math.round((t + l.dur) * FPS),
      file: `${data.voiceDir}/line-${String(l.n).padStart(3, '0')}.wav`,
    });
    t += l.dur;
  });
  return out;
})();

export const TOTAL_FRAMES = LINES[LINES.length - 1].to + TAIL * FPS;

/** 구간의 첫 줄 시작 ~ 마지막 줄 끝(프레임). */
export function sectionSpan(section: string) {
  const ls = LINES.filter((l) => l.section === section);
  return { from: ls[0].from, to: ls[ls.length - 1].to, lines: ls };
}
