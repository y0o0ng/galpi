// 2.5D 사진: 사진을 깊이 지도(가까울수록 밝음)만큼 앞으로 밀어낸 판에 얹고, 카메라를 움직인다.
// 깊이 지도는 spirits/blender/../scripts 가 아니라 Depth Anything V2 small로 미리 만든다(<사진>.depth.png).
import React, { useEffect, useMemo, useState } from 'react';
import { ThreeCanvas } from '@remotion/three';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { continueRender, delayRender, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { ease } from './shapes';

export type DepthCam = { x: number; y: number; z: number; lx: number; ly: number };

function useTexture(src: string) {
  const [tex, setTex] = useState<THREE.Texture | null>(null);
  const [handle] = useState(() => delayRender(`texture ${src}`));
  useEffect(() => {
    new THREE.TextureLoader().load(staticFile(src), (t) => {
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 8;
      setTex(t);
      continueRender(handle);
    });
  }, [src, handle]);
  return tex;
}

const vert = /* glsl */ `
  uniform sampler2D depthMap;
  uniform float strength;
  varying vec2 vUv;
  void main() {
    vUv = uv;
    float d = texture2D(depthMap, uv).r;
    vec3 p = position + vec3(0.0, 0.0, d * strength);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`;
// 채도를 조금 낮추고 따뜻하게(사진 보정 GRADE와 비슷하게)
const frag = /* glsl */ `
  uniform sampler2D map;
  uniform float dark;
  varying vec2 vUv;
  void main() {
    vec3 c = texture2D(map, vUv).rgb;
    float g = dot(c, vec3(0.299, 0.587, 0.114));
    c = mix(vec3(g), c, 0.72);
    c *= vec3(1.04, 1.0, 0.92);
    c *= (1.0 - dark);
    gl_FragColor = vec4(c, 1.0);
  }
`;

const Scene: React.FC<{ src: string; depth: string; aspect: number; strength: number; from: DepthCam; to: DepthCam; dark: number }> = ({ src, depth, aspect, strength, from, to, dark }) => {
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  const map = useTexture(src);
  const depthMap = useTexture(depth);
  const camera = useThree((s) => s.camera);
  const t = ease(Math.min(1, frame / Math.max(1, durationInFrames - 1)));
  const c = {
    x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t, z: from.z + (to.z - from.z) * t,
    lx: from.lx + (to.lx - from.lx) * t, ly: from.ly + (to.ly - from.ly) * t,
  };
  camera.position.set(c.x, c.y, c.z);
  camera.lookAt(c.lx, c.ly, 0);
  const uniforms = useMemo(() => ({ map: { value: null as THREE.Texture | null }, depthMap: { value: null as THREE.Texture | null }, strength: { value: strength }, dark: { value: dark } }), [strength, dark]);
  uniforms.map.value = map;
  uniforms.depthMap.value = depthMap;
  if (!map || !depthMap) return null;
  const h = 10;
  return (
    <mesh>
      <planeGeometry args={[h * aspect, h, 384, 256]} />
      <shaderMaterial vertexShader={vert} fragmentShader={frag} uniforms={uniforms} />
    </mesh>
  );
};

/** 사진 한 장을 2.5D로. 판 높이는 10, 카메라 z가 작을수록 가깝다. */
export const DepthPhoto: React.FC<{ src: string; depth: string; w: number; h: number; strength?: number; from: DepthCam; to: DepthCam; dark?: number; fov?: number }> = ({
  src, depth, w, h, strength = 3, from, to, dark = 0, fov = 30,
}) => (
  <ThreeCanvas width={1920} height={1080} camera={{ fov, near: 0.1, far: 100, position: [from.x, from.y, from.z] }} style={{ background: '#111' }}>
    <Scene src={src} depth={depth} aspect={w / h} strength={strength} from={from} to={to} dark={dark} />
  </ThreeCanvas>
);
