// 여러 장면에서 쓰는 벡터 도형. 모핑할 수 있게 전부 SVG 경로 문자열로 둔다.
import { Easing, interpolate } from 'remotion';

export const ease = Easing.bezier(0.65, 0, 0.35, 1);

/** a~b 프레임 사이를 0→1로 부드럽게. 범위 밖은 고정. */
export const ramp = (f: number, a: number, b: number) =>
  interpolate(f, [a, b], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: ease });

// 라벨 없는 일반 위스키 병(특정 브랜드 형태가 아니다). 화면 가운데, 높이 약 680px.
export const BOTTLE =
  'M 930 200 L 990 200 L 990 270 L 985 270 L 985 360 Q 985 420 1045 460 Q 1090 495 1090 560 L 1090 860 Q 1090 880 1070 880 L 850 880 Q 830 880 830 860 L 830 560 Q 830 495 875 460 Q 935 420 935 360 L 935 270 L 930 270 Z';

/** 세워 둔 캐스크의 옆모습 외곽선. 가운데가 불룩하다. */
export function caskOutline(cx: number, cy: number, w: number, h: number) {
  const x0 = cx - w * 0.42;
  const x1 = cx + w * 0.42;
  const bulge = w * 0.08;
  return `M ${x0} ${cy - h / 2} Q ${x0 - bulge * 2} ${cy} ${x0} ${cy + h / 2} L ${x1} ${cy + h / 2} Q ${x1 + bulge * 2} ${cy} ${x1} ${cy - h / 2} Z`;
}

/** 캐스크의 쇠테(가로)와 통널(세로) 선. 외곽선의 불룩함을 따라 휜다. */
export function caskDetail(cx: number, cy: number, w: number, h: number) {
  const half = w * 0.42;
  const bulge = w * 0.08;
  // y 위치에서의 반폭: 위아래 끝은 half, 가운데는 half + bulge
  const halfAt = (y: number) => half + bulge * (1 - ((y - cy) / (h / 2)) ** 2);
  const hoops = [-0.4, -0.3, 0.3, 0.4].map((k) => {
    const y = cy + k * h;
    const hw = halfAt(y);
    return `M ${cx - hw} ${y} Q ${cx} ${y + (k < 0 ? -6 : 6)} ${cx + hw} ${y}`;
  });
  const staves = [-0.55, -0.18, 0.18, 0.55].map((k) => {
    const top = cy - h / 2;
    const bot = cy + h / 2;
    return `M ${cx + k * half} ${top} Q ${cx + k * (half + bulge * 2)} ${cy} ${cx + k * half} ${bot}`;
  });
  return { hoops, staves };
}

/** 절대 좌표 경로(M/L/Q/Z, 숫자는 x y 짝)를 (cx, cy) 기준으로 k배 한다. 모핑 목표를 같은 좌표계에 두려고 쓴다. */
export function scalePath(d: string, k: number, cx = 960, cy = 540) {
  let i = 0;
  return d.replace(/-?\d+(\.\d+)?/g, (n) => {
    const v = Number(n);
    const out = i % 2 === 0 ? cx + (v - cx) * k : cy + (v - cy) * k;
    i += 1;
    return out.toFixed(1);
  });
}
