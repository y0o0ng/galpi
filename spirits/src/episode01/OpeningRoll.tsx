// 도입 첫 15초 시험(주인 지시 2026-12-10): 숫자 1을 잉크로 천천히 그리고 → 1이 돌아서 3D 병이 되고 →
// 병이 뒤로 넘어져 굴러가면, 떨어진 라벨이 탁자에 남는다 → 카메라가 라벨 위로 내려간다.
// 스케치북 느낌은 1(떨리는 잉크선·붓 채우기)과 3D의 만화 명암·잉크 외곽선으로 섞는다.
import React, { useEffect, useMemo, useState } from 'react';
import { AbsoluteFill, Audio, Sequence, continueRender, delayRender, interpolate, staticFile, useCurrentFrame } from 'remotion';
import { ThreeCanvas } from '@remotion/three';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import profile from '../../blender/bottle_profile.json';
import { C, display, sans, serif } from '../style';
import { ease } from '../parts/shapes';
import { LINES } from './timeline';

const W = 1920;
const H = 1080;
const INK = '#2A211B';
const PAPER = '#EDE3CC';
export const OPENING_ROLL_FRAMES = 450;

const r = (f: number, a: number, b: number) =>
  interpolate(f, [a, b], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: ease });
const lin = (f: number, a: number, b: number) => interpolate(f, [a, b], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

// ── 타이밍 ──
const T = {
  drawA: 6, drawB: 110, // 1 외곽선
  fillA: 92, fillB: 140, // 붓 채우기
  headA: 120, headB: 150, // 옆 제목
  flipA: 200, flipB: 226, // 1이 돌아 나감
  spinA: 214, spinB: 256, // 병이 돌아 들어옴
  nameA: 262, nameB: 286,
  tipA: 292, tipB: 322, // 뒤로 넘어짐
  rollA: 326, rollB: 420, // 굴러감
  peelA: 330, peelB: 392, // 라벨이 내려앉음
  camA: 290, camB: 340, // 위로 올라감
  downA: 372, downB: 448, // 라벨 위로 내려감
};

// ── 병 치수(병 높이 1) ──
const raw = profile.profile as { y: number; r: number }[];
const PROF = raw
  .map((p, i) => {
    const win = raw.slice(Math.max(0, i - 3), i + 4);
    return { y: 1 - p.y, r: i === 0 ? p.r : win.reduce((a, q) => a + q.r, 0) / win.length };
  })
  .reverse(); // 아래(y=0)에서 위로
const R = 0.1756; // 몸통 반지름
const LABEL = { y0: 0.07, y1: 0.5, w: 0.308 };
const PIVOT = new THREE.Vector3(0, 0, -R);

/** 병의 세계 행렬: 서 있다가 뒤로 넘어지고(β), 오른쪽으로 구른다(θ). */
function bottleMatrix(spin: number, tip: number, roll: number) {
  const m = new THREE.Matrix4();
  const tmp = new THREE.Matrix4();
  // 굴리기: 축(넘어진 뒤 z축 방향, 높이 R) 기준 시계 방향 회전 + 이동
  m.makeTranslation(R * roll, R, 0);
  m.multiply(tmp.makeRotationZ(-roll));
  m.multiply(tmp.makeTranslation(0, -R, 0));
  // 넘어뜨리기: 뒤쪽 바닥 모서리 기준
  m.multiply(tmp.makeTranslation(PIVOT.x, PIVOT.y, PIVOT.z));
  m.multiply(tmp.makeRotationX(-tip * (Math.PI / 2)));
  m.multiply(tmp.makeTranslation(-PIVOT.x, -PIVOT.y, -PIVOT.z));
  // 제자리 돌기(라벨이 돌아 들어옴)
  m.multiply(tmp.makeRotationY(spin));
  return m;
}

function useTex(src: string) {
  const [tex, setTex] = useState<THREE.Texture | null>(null);
  const [h] = useState(() => delayRender(`tex ${src}`));
  useEffect(() => {
    new THREE.TextureLoader().load(staticFile(src), (t) => {
      t.flipY = true;
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 8;
      setTex(t);
    }, undefined, (e) => { console.error('texture failed', src, e); continueRender(h); });
  }, [src]);
  // 텍스처가 실제로 그려진 다음에 렌더를 풀어 준다
  useEffect(() => {
    if (tex) requestAnimationFrame(() => requestAnimationFrame(() => continueRender(h)));
  }, [tex, h]);
  return tex;
}

// 만화 명암 3단
const GRADIENT = (() => {
  const t = new THREE.DataTexture(new Uint8Array([90, 170, 255]), 3, 1, THREE.RedFormat);
  t.minFilter = THREE.NearestFilter;
  t.magFilter = THREE.NearestFilter;
  t.needsUpdate = true;
  return t;
})();

const SEG_U = 60;
const SEG_V = 12;

const Scene: React.FC<{ f: number; labelTex: THREE.Texture | null }> = ({ f, labelTex }) => {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;

  const spin = mix(-Math.PI / 2, 0, r(f, T.spinA, T.spinB));
  const tip = r(f, T.tipA, T.tipB);
  // 구르기는 천천히 시작해서 굴러 나간다
  const rollT = lin(f, T.rollA, T.rollB);
  const roll = rollT * rollT * 7.5;
  const M = useMemo(() => bottleMatrix(spin, tip, roll), [spin, tip, roll]);

  // ── 병 ──
  const geo = useMemo(() => {
    const pts = [{ r: 0, y: 0 }, ...PROF, { r: 0, y: PROF[PROF.length - 1].y }];
    const body = new THREE.LatheGeometry(pts.map((p) => new THREE.Vector2(Math.max(p.r, 0.0005), p.y)), 96);
    const hull = new THREE.LatheGeometry(pts.map((p, i) => new THREE.Vector2(i === 0 || i === pts.length - 1 ? 0.0005 : p.r + 0.007, p.y + (i === 0 ? -0.006 : i === pts.length - 1 ? 0.006 : 0))), 96);
    const col = new Float32Array(body.attributes.position.count * 3);
    const c = new THREE.Color();
    for (let i = 0; i < body.attributes.position.count; i++) {
      const y = body.attributes.position.getY(i);
      if (y > 0.85) c.set('#8A5A33'); // 코르크
      else if (y > 0.73) c.set('#E9E0CC'); // 위스키 위 빈 유리
      else c.set('#B8692A');
      col.set([c.r, c.g, c.b], i * 3);
    }
    body.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return { body, hull };
  }, []);

  // ── 라벨 ──
  const labelGeo = useMemo(() => {
    const g = new THREE.BufferGeometry();
    const n = (SEG_U + 1) * (SEG_V + 1);
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    const uv = new Float32Array(n * 2);
    const idx: number[] = [];
    for (let j = 0; j <= SEG_V; j++)
      for (let i = 0; i <= SEG_U; i++) {
        uv.set([i / SEG_U, j / SEG_V], (j * (SEG_U + 1) + i) * 2);
        if (i < SEG_U && j < SEG_V) {
          const a = j * (SEG_U + 1) + i;
          const b = a + 1;
          const c2 = a + SEG_U + 1;
          const d = c2 + 1;
          idx.push(a, b, d, a, d, c2);
        }
      }
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(idx);
    return g;
  }, []);

  // 라벨이 떨어지는 순간의 병 자세(이후 라벨은 병과 따로 움직인다)
  const M0 = useMemo(() => bottleMatrix(0, 1, 0), []);
  const peel = f < T.peelA ? 0 : 1;
  const pos = labelGeo.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let j = 0; j <= SEG_V; j++)
    for (let i = 0; i <= SEG_U; i++) {
      const s = (i / SEG_U - 0.5) * LABEL.w; // 라벨 가로(오른쪽 +)
      const y = mix(LABEL.y0, LABEL.y1, j / SEG_V);
      const a = s / (R + 0.004);
      v.set((R + 0.004) * Math.sin(a), y, (R + 0.004) * Math.cos(a));
      if (!peel) {
        v.applyMatrix4(M);
      } else {
        // 넘어진 병 위에 붙어 있던 자리에서 탁자로 내려앉는다. 가장자리가 먼저, 가운데가 나중에.
        v.applyMatrix4(M0);
        const flatX = s;
        const flatZ = -R - y;
        const delay = 0.35 * (1 - Math.abs(s) / (LABEL.w / 2));
        const t = ease(Math.min(1, Math.max(0, (lin(f, T.peelA, T.peelB) - delay * 0.5) / (1 - delay * 0.5))));
        const flutter = Math.sin(t * Math.PI) * 0.03 * Math.sin(s * 30 + f * 0.2);
        v.set(mix(v.x, flatX, t), mix(v.y, 0.002, t) + flutter, mix(v.z, flatZ, t));
      }
      pos.setXYZ(j * (SEG_U + 1) + i, v.x, v.y, v.z);
    }
  pos.needsUpdate = true;
  labelGeo.computeVertexNormals();

  // ── 카메라 ──
  const up = r(f, T.camA, T.camB);
  const down = r(f, T.downA, T.downB);
  const labelC = new THREE.Vector3(0, 0, -R - (LABEL.y0 + LABEL.y1) / 2);
  const front = { p: new THREE.Vector3(0, 0.52, 2.6), l: new THREE.Vector3(0, 0.48, 0) };
  const high = { p: new THREE.Vector3(-0.75, 2.0, 0.55), l: new THREE.Vector3(0.25, 0.02, -0.55) };
  const top = { p: new THREE.Vector3(0, 0.78, labelC.z + 0.001), l: labelC };
  const p = front.p.clone().lerp(high.p, up).lerp(top.p, down);
  const l = front.l.clone().lerp(high.l, up).lerp(top.l, down);
  camera.up.set(0, 1, 0).lerp(new THREE.Vector3(0, 0, -1), down).normalize();
  camera.position.copy(p);
  camera.lookAt(l);
  camera.fov = 30;
  camera.updateProjectionMatrix();

  const visible = f >= T.spinA - 2;
  return (
    <>
      <color attach="background" args={[PAPER]} />
      <ambientLight intensity={0.9} />
      <directionalLight position={[-2.5, 4, 3]} intensity={2.2} castShadow shadow-mapSize={[2048, 2048]}
        shadow-camera-left={-3} shadow-camera-right={3} shadow-camera-top={3} shadow-camera-bottom={-3} shadow-bias={-0.0005} />
      <mesh rotation-x={-Math.PI / 2} receiveShadow>
        <planeGeometry args={[30, 30]} />
        <shadowMaterial opacity={0.22} />
      </mesh>
      {visible && (
        <group matrixAutoUpdate={false} matrix={M}>
          <mesh geometry={geo.body} castShadow>
            <meshToonMaterial vertexColors gradientMap={GRADIENT} />
          </mesh>
          <mesh geometry={geo.hull}>
            <meshBasicMaterial color={INK} side={THREE.BackSide} />
          </mesh>
        </group>
      )}
      {labelTex && visible && (
        <mesh geometry={labelGeo} castShadow receiveShadow frustumCulled={false}>
          <meshToonMaterial map={labelTex} side={THREE.DoubleSide} gradientMap={GRADIENT} />
        </mesh>
      )}
    </>
  );
};

/** 떨리는 잉크로 그리는 1. 외곽선이 먼저, 그다음 붓이 왼쪽에서 오른쪽으로 채운다. */
const SketchOne: React.FC<{ f: number }> = ({ f }) => {
  const seed = Math.floor(f / 3) % 7; // 선이 미세하게 끓는다
  const draw = r(f, T.drawA, T.drawB);
  const fill = r(f, T.fillA, T.fillB);
  return (
    <svg width={760} height={H} style={{ overflow: 'visible' }}>
      <defs>
        <filter id="wobble" x="-10%" y="-10%" width="120%" height="120%">
          <feTurbulence type="fractalNoise" baseFrequency="0.018" numOctaves={2} seed={seed} />
          <feDisplacementMap in="SourceGraphic" scale={9} />
        </filter>
        <clipPath id="sweep"><rect x={-40} y={0} width={840 * fill} height={H} /></clipPath>
      </defs>
      <g filter="url(#wobble)">
        <g clipPath="url(#sweep)">
          <text x={380} y={900} textAnchor="middle" fontFamily={display} fontWeight={700} fontSize={1040} fill={INK}>1</text>
        </g>
        <text x={380} y={900} textAnchor="middle" fontFamily={display} fontWeight={700} fontSize={1040} fill="none"
          stroke={INK} strokeWidth={10} strokeLinejoin="round" strokeLinecap="round"
          strokeDasharray="5200" strokeDashoffset={5200 * (1 - draw)}>1</text>
      </g>
    </svg>
  );
};

export const OpeningRoll: React.FC = () => {
  const f = useCurrentFrame();
  const labelTex = useTex('media/ep01/label-drawn.png');
  const flip = r(f, T.flipA, T.flipB);
  const head = r(f, T.headA, T.headB) * (1 - r(f, T.flipA - 10, T.flipA + 8));
  const name = r(f, T.nameA, T.nameB) * (1 - r(f, T.tipA, T.tipA + 14));
  return (
    <AbsoluteFill style={{ background: PAPER, overflow: 'hidden' }}>
      {LINES.slice(0, 2).map((l) => (
        <Sequence key={l.n} from={l.from} durationInFrames={l.to - l.from + 6} layout="none">
          <Audio src={staticFile(l.file)} />
        </Sequence>
      ))}
      <AbsoluteFill style={{ opacity: f >= T.spinA - 2 ? 1 : 0 }}>
        <ThreeCanvas width={W} height={H} shadows gl={{ antialias: true }}>
          <Scene f={f} labelTex={labelTex} />
        </ThreeCanvas>
      </AbsoluteFill>

      {flip < 1 && (
        <AbsoluteFill style={{ perspective: 1800 }}>
          <div style={{ position: 'absolute', left: 340, top: 0, height: H, display: 'flex', alignItems: 'center',
            transform: `rotateY(${flip * 90}deg)`, transformOrigin: '720px 50%' }}>
            <SketchOne f={f} />
          </div>
        </AbsoluteFill>
      )}
      <div style={{ position: 'absolute', left: 1120, top: 340, opacity: head, transform: `translateX(${(1 - head) * 40}px)` }}>
        <div style={{ fontFamily: sans, fontWeight: 500, fontSize: 40, letterSpacing: 6, color: C.amber }}>2026 가을</div>
        <div style={{ fontFamily: serif, fontWeight: 700, fontSize: 116, lineHeight: 1.12, color: INK, marginTop: 18 }}>가장 많이<br />팔린 위스키</div>
      </div>
      <div style={{ position: 'absolute', left: 1240, top: 420, opacity: name, transform: `translateX(${(1 - name) * 30}px)` }}>
        <div style={{ fontFamily: serif, fontWeight: 700, fontSize: 104, color: INK }}>발베니 12년</div>
        <div style={{ fontFamily: display, fontWeight: 700, fontSize: 46, letterSpacing: 10, color: C.amber, marginTop: 6 }}>DOUBLEWOOD</div>
      </div>

      {/* 종이 결 */}
      <svg width={W} height={H} style={{ position: 'absolute', inset: 0, opacity: 0.22, mixBlendMode: 'multiply' }}>
        <filter id="paperGrain">
          <feTurbulence type="fractalNoise" baseFrequency="0.75" numOctaves={3} seed={5} />
          <feColorMatrix type="saturate" values="0" />
        </filter>
        <rect width={W} height={H} filter="url(#paperGrain)" />
      </svg>
      <AbsoluteFill style={{ boxShadow: 'inset 0 0 200px rgba(40,25,10,0.28)' }} />
    </AbsoluteFill>
  );
};
