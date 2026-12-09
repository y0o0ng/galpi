import React from 'react';
import { Composition } from 'remotion';
import { StyleFrame } from './StyleFrame';

export const Root: React.FC = () => (
  <Composition id="StyleFrame" component={StyleFrame} durationInFrames={760} fps={30} width={1920} height={1080} />
);
