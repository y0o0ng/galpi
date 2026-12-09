// 채널 공통 스타일 값. 정본 설명은 README의 스타일 절이다.
import { loadFont as loadSerif } from '@remotion/google-fonts/Hahmlet';
import { loadFont as loadDisplay } from '@remotion/google-fonts/PlayfairDisplay';
import { loadFont as loadSans } from '@remotion/google-fonts/IBMPlexSansKR';

// 한글 제목, 영문 제목, 작은 글자(주인 선택 B, 2026-12-09). 굵기를 좁혀 불러와야 렌더가 시간 초과하지 않는다.
export const serif = loadSerif('normal', { weights: ['500', '700'] }).fontFamily;
export const display = loadDisplay('normal', { weights: ['700'], subsets: ['latin'] }).fontFamily;
export const sans = loadSans('normal', { weights: ['400', '500'] }).fontFamily;

export const C = {
  paper: '#EEE8DC',
  ink: '#2A2824',
  faint: '#CBC2B2',
  muted: '#8A8172',
  amber: '#B0701E',
  // 어두운 바탕: 숙성고 같은 따뜻한 먹색
  night: '#17120E',
  night2: '#2A1F17',
  glow: '#E0A24A',
};

export const W = 1920;
export const H = 1080;
