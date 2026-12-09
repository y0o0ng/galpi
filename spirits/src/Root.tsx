import React from 'react';
import { Composition } from 'remotion';
import { StyleFrame } from './StyleFrame';
import { Episode01 } from './episode01/Episode01';
import { TOTAL_FRAMES } from './episode01/timeline';

export const Root: React.FC = () => (
  <>
    <Composition id="StyleFrame" component={StyleFrame} durationInFrames={760} fps={30} width={1920} height={1080} />
    <Composition id="Episode01" component={Episode01} durationInFrames={TOTAL_FRAMES} fps={30} width={1920} height={1080} />
  </>
);
