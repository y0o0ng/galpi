// 채널 공통 스타일 값. 정본 설명은 README의 스타일 절이다.
import { loadFont as loadSerif } from '@remotion/google-fonts/NotoSerifKR';
import { loadFont as loadSans } from '@remotion/google-fonts/NotoSansKR';

export const serif = loadSerif('normal', { weights: ['500', '700'] }).fontFamily;
export const sans = loadSans('normal', { weights: ['400', '500'] }).fontFamily;

export const C = {
  paper: '#EEE8DC',
  ink: '#2A2824',
  faint: '#CBC2B2',
  muted: '#8A8172',
  amber: '#B0701E',
};

export const W = 1920;
export const H = 1080;
