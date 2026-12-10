import React from 'react';
import { Composition } from 'remotion';
import { StyleFrame } from './StyleFrame';
import { Depth25Test } from './Depth25Test';
import { SketchTest } from './sketch/SketchTest';
import { IntroSketch, INTRO_SKETCH_FRAMES } from './episode01/IntroSketch';
import { Episode01 } from './episode01/Episode01';
import { TOTAL_FRAMES } from './episode01/timeline';

export const Root: React.FC = () => (
  <>
    <Composition id="IntroSketch" component={IntroSketch} durationInFrames={INTRO_SKETCH_FRAMES} fps={30} width={1920} height={1080} />
    <Composition id="SketchTest" component={SketchTest} durationInFrames={900} fps={30} width={1920} height={1080} />
    <Composition id="Depth25Test" component={Depth25Test} durationInFrames={360} fps={30} width={1920} height={1080} />
    <Composition id="StyleFrame" component={StyleFrame} durationInFrames={760} fps={30} width={1920} height={1080} />
    <Composition id="Episode01" component={Episode01} durationInFrames={TOTAL_FRAMES} fps={30} width={1920} height={1080} />
  </>
);
