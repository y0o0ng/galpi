// 그린 라벨을 그대로 한 장의 그림으로 뽑는다(3D 라벨 텍스처용, public/media/ep01/label-drawn.png).
import React from 'react';
import { AbsoluteFill } from 'remotion';
import { LabelArt } from './IntroSketch';

export const LabelTexture: React.FC<{ icons?: boolean }> = ({ icons = true }) => (
  <AbsoluteFill style={{ background: '#F4ECDA' }}>
    <svg width={1230} height={1717} viewBox="0 0 1230 1717">
      <LabelArt id="tex" icons={icons} marker={0} scale={1} />
    </svg>
  </AbsoluteFill>
);
