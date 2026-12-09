// 1편 발베니 전체 컴포지션. 줄별 임시 음성을 타임라인 위치에 깔고, 구간 장면을 이어 붙인다.
import React from 'react';
import { AbsoluteFill, Audio, Sequence, staticFile } from 'remotion';
import { C } from '../style';
import { Grain } from '../parts/Grain';
import { LINES, sectionSpan } from './timeline';
import { Intro } from './Intro';

export const Episode01: React.FC = () => {
  const s1 = sectionSpan('1');
  const s3 = sectionSpan('3');
  return (
    <AbsoluteFill style={{ background: C.paper }}>
      {LINES.map((l) => (
        <Sequence key={l.n} from={l.from} durationInFrames={l.to - l.from + 6} layout="none">
          <Audio src={staticFile(l.file)} />
        </Sequence>
      ))}
      {/* 1. 도입: 2. 타이틀이 시작될 때까지 */}
      <Sequence from={0} durationInFrames={s3.from}>
        <Intro lines={s1.lines} />
      </Sequence>
      <Grain />
    </AbsoluteFill>
  );
};
