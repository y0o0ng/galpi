import React from 'react';
import { Composition } from 'remotion';
import { LabelTexture } from './episode01/LabelTexture';
import { INTRO_ILLUSTRATED_FRAMES, IntroIllustrated } from './episode01/IntroIllustrated';
import { SECTION3_FRAMES, Section3 } from './episode01/Section3';
import { SECTION4_FRAMES, Section4 } from './episode01/Section4';
import { CASK_SCENE_FRAMES, CaskScene } from './episode01/CaskScene';
import { OPENING_ROLL_FRAMES, OpeningRoll } from './episode01/OpeningRoll';
import { StyleFrame } from './StyleFrame';
import { Depth25Test } from './Depth25Test';
import { SketchTest } from './sketch/SketchTest';
import { IntroSketch, INTRO_SKETCH_FRAMES } from './episode01/IntroSketch';
import { Episode01 } from './episode01/Episode01';
import { TOTAL_FRAMES } from './episode01/timeline';

export const Root: React.FC = () => (
  <>
    <Composition id="Section4" component={Section4} durationInFrames={SECTION4_FRAMES} fps={30} width={1920} height={1080} />
    <Composition id="Section3" component={Section3} durationInFrames={SECTION3_FRAMES} fps={30} width={1920} height={1080} />
    <Composition id="IntroIllustrated" component={IntroIllustrated} durationInFrames={INTRO_ILLUSTRATED_FRAMES} fps={30} width={1920} height={1080} />
    <Composition id="CaskScene" component={CaskScene} durationInFrames={CASK_SCENE_FRAMES} fps={30} width={1920} height={1080} />
    <Composition id="OpeningRoll" component={OpeningRoll} durationInFrames={OPENING_ROLL_FRAMES} fps={30} width={1920} height={1080} />
    <Composition id="LabelTexture" component={LabelTexture} durationInFrames={1} fps={30} width={1230} height={1717} />
    <Composition id="LabelTextureBare" component={LabelTexture} defaultProps={{ icons: false }} durationInFrames={1} fps={30} width={1230} height={1717} />
    <Composition id="IntroSketch" component={IntroSketch} durationInFrames={INTRO_SKETCH_FRAMES} fps={30} width={1920} height={1080} />
    <Composition id="SketchTest" component={SketchTest} durationInFrames={900} fps={30} width={1920} height={1080} />
    <Composition id="Depth25Test" component={Depth25Test} durationInFrames={360} fps={30} width={1920} height={1080} />
    <Composition id="StyleFrame" component={StyleFrame} durationInFrames={760} fps={30} width={1920} height={1080} />
    <Composition id="Episode01" component={Episode01} durationInFrames={TOTAL_FRAMES} fps={30} width={1920} height={1080} />
  </>
);
