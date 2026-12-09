// 임시 내레이션: 대본(script.md)의 읽는 줄을 OpenAI TTS로 한 줄씩 합성하고,
// 줄 사이 쉼을 넣어 하나로 이은 뒤 줄별 시작·끝 시각을 timing.json에 남긴다.
// 최종 녹음 전에 길이·리듬을 듣고, 장면 타이밍의 임시 기준으로 쓴다.
//
// 사용: node spirits/scripts/temp-voice.mjs spirits/episodes/01-balvenie/script.md spirits/public/voice/01-balvenie-temp
// 키: 저장소 루트 .env의 OPENAI_API_KEY (값은 출력하지 않는다)
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const MODEL = 'gpt-4o-mini-tts';
const VOICE = 'onyx';
const INSTRUCTIONS = '차분하고 지적인 다큐멘터리 내레이션. 존댓말로, 과장하거나 들뜨지 않게, 또렷하고 담담하게 읽어 주세요.';
const SPEED = 1.0;
const PAUSE_LINE = 0.45; // 같은 구간 안 줄 사이
const PAUSE_SECTION = 1.2; // 구간(##) 사이
const PAUSE_HOLD = 2.5; // 〔화면: 내레이션을 멈추고…〕
const CONCURRENCY = 4;
const RATE = 24000; // OpenAI wav 출력

const [, , scriptPath, outDir] = process.argv;
if (!scriptPath || !outDir) {
  console.error('사용: node temp-voice.mjs <script.md> <출력 폴더>');
  process.exit(1);
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const envLine = readFileSync(join(root, '.env'), 'utf8').split('\n').find((l) => l.startsWith('OPENAI_API_KEY='));
const apiKey = envLine?.slice('OPENAI_API_KEY='.length).trim().replace(/^["']|["']$/g, '');
if (!apiKey) throw new Error('OPENAI_API_KEY가 .env에 없다');

// 읽는 줄만 뽑는다. 근거 표시 [..]는 떼고, 구간 경계와 멈춤 표시는 쉼으로 바꾼다.
const body = readFileSync(scriptPath, 'utf8').split(/^---$/m)[1] ?? '';
const items = []; // { kind: 'line', section, text } | { kind: 'pause', seconds }
let section = '';
for (const raw of body.split('\n')) {
  const line = raw.trim();
  if (!line) continue;
  if (line.startsWith('## ')) {
    if (items.length) items.push({ kind: 'pause', seconds: PAUSE_SECTION });
    section = line.slice(3);
    continue;
  }
  if (line.startsWith('〔')) {
    if (line.includes('내레이션을 멈추고')) items.push({ kind: 'pause', seconds: PAUSE_HOLD });
    continue;
  }
  const text = line.replace(/\s*\[[^\]]*\]\s*$/, '').trim();
  if (text) items.push({ kind: 'line', section, text });
}

mkdirSync(outDir, { recursive: true });
const lines = items.filter((i) => i.kind === 'line');
lines.forEach((l, i) => (l.file = join(outDir, `line-${String(i + 1).padStart(3, '0')}.wav`)));

async function synth(l) {
  if (existsSync(l.file)) return; // 다시 돌릴 때 이미 만든 줄은 건너뛴다
  const res = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: MODEL, voice: VOICE, input: l.text, instructions: INSTRUCTIONS, speed: SPEED, response_format: 'wav' }),
  });
  if (!res.ok) throw new Error(`TTS HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  writeFileSync(l.file, Buffer.from(await res.arrayBuffer()));
}

let next = 0;
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    while (next < lines.length) await synth(lines[next++]);
  }),
);

const duration = (f) => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString());

// 쉼은 무음 wav로 만들어 이어 붙인다. 시각은 실제 길이를 더해서 잰다.
const silence = (sec) => {
  const f = join(outDir, `silence-${sec}.wav`);
  if (!existsSync(f)) execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `anullsrc=r=${RATE}:cl=mono`, '-t', String(sec), f]);
  return f;
};
const parts = [];
const timing = [];
let t = 0;
items.forEach((it, i) => {
  if (it.kind === 'pause') {
    parts.push(silence(it.seconds));
    t += it.seconds;
    return;
  }
  const d = duration(it.file);
  timing.push({ section: it.section, text: it.text, start: +t.toFixed(2), end: +(t + d).toFixed(2) });
  parts.push(it.file);
  t += d;
  if (items[i + 1]?.kind === 'line') {
    parts.push(silence(PAUSE_LINE));
    t += PAUSE_LINE;
  }
});

const list = join(outDir, 'concat.txt');
writeFileSync(list, parts.map((p) => `file '${resolve(p)}'`).join('\n'));
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c:a', 'libmp3lame', '-q:a', '3', join(outDir, 'narration.mp3')]);
writeFileSync(join(outDir, 'timing.json'), JSON.stringify({ model: MODEL, voice: VOICE, speed: SPEED, total: +t.toFixed(2), lines: timing }, null, 2));
console.log(JSON.stringify({ lines: lines.length, totalSeconds: +t.toFixed(1), chars: lines.reduce((n, l) => n + l.text.length, 0) }));
