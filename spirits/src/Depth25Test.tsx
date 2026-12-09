// 2.5D 시험(12초): 깊이 지도로 사진 속 공간을 카메라가 움직인다. 방향이 정해지면 지운다.
import React from 'react';
import { AbsoluteFill, Sequence, useCurrentFrame } from 'remotion';
import { DepthPhoto } from './parts/DepthPhoto';
import { ramp } from './parts/shapes';
import { C, display, sans, serif } from './style';

const M = 'media/ep01/';
const Fade: React.FC<{ children: React.ReactNode; dur: number }> = ({ children, dur }) => {
  const f = useCurrentFrame();
  return <AbsoluteFill style={{ opacity: ramp(f, 0, 10) * (1 - ramp(f, dur - 6, dur)) }}>{children}</AbsoluteFill>;
};

const SalesTag: React.FC = () => {
  const f = useCurrentFrame();
  const a = ramp(f, 15, 40);
  return (
    <div style={{ position: 'absolute', left: 980 - 70 * (f / 120), top: 190, opacity: a }}>
      <div style={{ fontFamily: sans, fontWeight: 500, fontSize: 24, letterSpacing: 8, color: C.glow }}>2026 · 가을</div>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 18 }}>
        <span style={{ fontFamily: serif, fontWeight: 700, fontSize: 64, color: C.paper, paddingBottom: 48, textShadow: '0 6px 30px rgba(0,0,0,0.6)' }}>판매</span>
        <span style={{ fontFamily: display, fontWeight: 700, fontSize: 320, lineHeight: 1, color: C.glow, textShadow: '0 10px 40px rgba(0,0,0,0.5)' }}>1</span>
        <span style={{ fontFamily: serif, fontWeight: 700, fontSize: 64, color: C.paper, paddingBottom: 48, textShadow: '0 6px 30px rgba(0,0,0,0.6)' }}>위</span>
      </div>
    </div>
  );
};

export const Depth25Test: React.FC = () => (
  <AbsoluteFill style={{ background: '#111' }}>
    <Sequence from={0} durationInFrames={126}>
      <Fade dur={126}>
        <DepthPhoto src={`${M}sherry-bodega.jpg`} depth={`${M}sherry-bodega.depth.png`} w={3840} h={2560} strength={3.5}
          from={{ x: 0, y: -0.3, z: 13, lx: 0, ly: 0 }} to={{ x: 0.3, y: 0.15, z: 8.5, lx: 0.2, ly: 0.3 }} />
      </Fade>
    </Sequence>
    <Sequence from={120} durationInFrames={126}>
      <Fade dur={126}>
        <DepthPhoto src={`${M}dufftown-clock.jpg`} depth={`${M}dufftown-clock.depth.png`} w={3840} h={2573} strength={3}
          from={{ x: -0.4, y: -0.5, z: 12.5, lx: 0, ly: -0.2 }} to={{ x: 0.2, y: 0, z: 8, lx: 0.1, ly: 0.3 }} />
      </Fade>
    </Sequence>
    <Sequence from={240} durationInFrames={120}>
      <Fade dur={126}>
        <DepthPhoto src={`${M}doublewood-set.jpg`} depth={`${M}doublewood-set.depth.png`} w={3840} h={2880} strength={2.5}
          from={{ x: -1.2, y: 0, z: 11.5, lx: 0.6, ly: 0 }} to={{ x: 1.2, y: 0.2, z: 10.5, lx: 0.6, ly: 0 }} />
        <SalesTag />
      </Fade>
    </Sequence>
  </AbsoluteFill>
);
