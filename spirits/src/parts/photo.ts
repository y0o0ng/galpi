// 사진을 화면의 창(window) 안에 놓고 카메라(초점·배율)로 움직인다.
// 주석은 사진 기준 비율 좌표(0~1)로 정하고 toScreen으로 화면 좌표로 옮긴다.
import type React from 'react';

export type Win = { x: number; y: number; w: number; h: number };
export type Img = { w: number; h: number };
/** nx, ny: 창 가운데에 올 사진 지점(0~1). zoom: 창을 덮는 크기 대비 배율. */
export type Cam = { nx: number; ny: number; zoom: number };

export function photoLayout(win: Win, img: Img, cam: Cam) {
  const cover = Math.max(win.w / img.w, win.h / img.h);
  const s = cover * cam.zoom;
  const dw = img.w * s;
  const dh = img.h * s;
  // 초점이 창 가운데에 오되, 사진 가장자리가 창 안으로 들어오지 않게 막는다
  const left = Math.min(0, Math.max(win.w - dw, win.w / 2 - cam.nx * dw));
  const top = Math.min(0, Math.max(win.h - dh, win.h / 2 - cam.ny * dh));
  const imgStyle: React.CSSProperties = { position: 'absolute', left, top, width: dw, height: dh, maxWidth: 'none' };
  const toScreen = (nx: number, ny: number) => [win.x + left + nx * dw, win.y + top + ny * dh] as const;
  return { imgStyle, toScreen, scale: s };
}

/** 두 카메라 사이를 t(0~1)로 섞는다. */
export const lerpCam = (a: Cam, b: Cam, t: number): Cam => ({
  nx: a.nx + (b.nx - a.nx) * t,
  ny: a.ny + (b.ny - a.ny) * t,
  zoom: a.zoom + (b.zoom - a.zoom) * t,
});

// 지면 톤에 맞춘 사진 보정: 채도를 낮추고 살짝 따뜻하게.
export const GRADE = 'saturate(0.7) sepia(0.15) contrast(0.97) brightness(1.02)';
