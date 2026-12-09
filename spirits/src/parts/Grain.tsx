import React from 'react';
import { H, W } from '../style';

/** 종이 질감: 아주 옅은 노이즈를 곱하기로 깐다. */
export const Grain: React.FC = () => (
  <svg width={W} height={H} style={{ position: 'absolute', inset: 0, opacity: 0.18, mixBlendMode: 'multiply' }}>
    <filter id="grain">
      <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves={2} seed={3} />
      <feColorMatrix type="saturate" values="0" />
    </filter>
    <rect width={W} height={H} filter="url(#grain)" />
  </svg>
);
