// City shaders. Everything far away is self-lit and cheap: no lights, no textures.
//   cityMaterial: buildings, lamps, cars. Windows are drawn procedurally on facades
//     (group 1), fading to their average colour once a window is smaller than about a
//     pixel, so distant facades never shimmer. Lit windows never change: no flicker.
//   skyMaterial: night gradient, city glow on the horizon, a moon.
//   groundMaterial: streets, sidewalks, lane markings, crossings, pools of lamp light.
// All of them fade to the same horizon colour with distance.
import * as THREE from 'three';
import { BLOCK, ROAD, ROAD_X0, ROAD_Z0, SIDEWALK } from '../layout';
import { LAMP_OFFSET, LAMP_RADIUS, LAMP_SPACING } from './plan';

/** Linear colours shared by sky and fog so the horizon has no seam. */
const ZENITH = new THREE.Color(0.0035, 0.005, 0.016);
const HORIZON = new THREE.Color(0.055, 0.035, 0.075);
const GLOW = new THREE.Color(0.2, 0.085, 0.045);
export const FOG = new THREE.Color().copy(HORIZON).add(GLOW.clone().multiplyScalar(0.75));
export const FOG_NEAR = 160;
export const FOG_FAR = 820;
export const MOON_DIR = new THREE.Vector3(-0.45, 0.4, -0.8).normalize();

const FOG_GLSL = /* glsl */ `
uniform vec3 uFog;
uniform vec2 uFogRange;
vec3 applyFog(vec3 c, vec3 world) {
  float d = distance(world, cameraPosition);
  return mix(c, uFog, smoothstep(uFogRange.x, uFogRange.y, d));
}`;

function fogUniforms() {
  return { uFog: { value: FOG.clone() }, uFogRange: { value: new THREE.Vector2(FOG_NEAR, FOG_FAR) } };
}

export interface CityMaterialOptions {
  /** Cars: position comes from lane attributes and time, not from instanceMatrix. */
  car?: boolean;
}

export type CityMaterial = THREE.ShaderMaterial & {
  uniforms: {
    uTime: { value: number };
    uTint: { value: THREE.Color };
    uNeon: { value: THREE.Color };
    uSeed: { value: number };
    uLane: { value: THREE.Vector4 };
    uPhase: { value: number };
    uSpan: { value: number };
    uFog: { value: THREE.Color };
    uFogRange: { value: THREE.Vector2 };
  };
};

export function createCityMaterial(o: CityMaterialOptions = {}): CityMaterial {
  const mat = new THREE.ShaderMaterial({
    name: o.car ? 'city-car' : 'city',
    vertexColors: true,
    defines: o.car ? { CAR: '' } : {},
    uniforms: {
      uTime: { value: 0 },
      uTint: { value: new THREE.Color(1, 1, 1) },
      uNeon: { value: new THREE.Color(0, 0, 0) },
      uSeed: { value: 0 },
      uLane: { value: new THREE.Vector4() },
      uPhase: { value: 0 },
      uSpan: { value: 1 },
      ...fogUniforms(),
    },
    vertexShader: /* glsl */ `
attribute vec3 mask;
#ifdef USE_INSTANCING
attribute vec3 aNeon;
#endif
#ifdef CAR
#ifdef USE_INSTANCING
attribute vec4 aLane;
attribute float aPhase;
#else
uniform vec4 uLane;
uniform float uPhase;
#endif
uniform float uTime;
uniform float uSpan;
#endif
uniform vec3 uTint;
uniform vec3 uNeon;
uniform float uSeed;
varying vec3 vWorld;
varying vec3 vNormal;
varying vec3 vColor;
varying vec3 vMask;
varying vec3 vNeon;
varying float vSeed;

void main() {
  vec3 p = position;
  vec3 n = normal;
  vec3 tint = uTint;
  vNeon = uNeon;
  vSeed = uSeed;
#ifdef USE_INSTANCING_COLOR
  tint = instanceColor;
#endif
#ifdef CAR
#ifdef USE_INSTANCING
  vec4 lane = aLane;
  float phase = aPhase;
#else
  vec4 lane = uLane;
  float phase = uPhase;
#endif
  float s = (mod(phase + uTime * lane.w, uSpan) - 0.5 * uSpan) * lane.z;
  p.xz *= lane.z;
  n.xz *= lane.z;
  if (lane.x > 0.5) {
    p = vec3(-p.z, p.y, p.x);
    n = vec3(-n.z, n.y, n.x);
    p += vec3(lane.y, 0.0, s);
  } else {
    p += vec3(s, 0.0, lane.y);
  }
#else
#ifdef USE_INSTANCING
  mat3 im = mat3(instanceMatrix);
  n = im * (n / vec3(dot(im[0], im[0]), dot(im[1], im[1]), dot(im[2], im[2])));
  p = (instanceMatrix * vec4(p, 1.0)).xyz;
  vNeon = aNeon;
  vSeed = fract(instanceMatrix[3].x * 0.0137 + instanceMatrix[3].z * 0.0071) * 97.0;
#endif
#endif
  vec4 w = modelMatrix * vec4(p, 1.0);
  vWorld = w.xyz;
  vNormal = normalize(mat3(modelMatrix) * n);
  vColor = color * mix(vec3(1.0), tint, mask.y);
  vMask = mask;
  gl_Position = projectionMatrix * viewMatrix * w;
}`,
    fragmentShader: /* glsl */ `
${FOG_GLSL}
varying vec3 vWorld;
varying vec3 vNormal;
varying vec3 vColor;
varying vec3 vMask;
varying vec3 vNeon;
varying float vSeed;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec3 n = normalize(vNormal);
  float up = 0.5 + 0.5 * n.y;
  float moon = max(dot(n, normalize(vec3(-0.45, 0.4, -0.8))), 0.0);
  // Moonlit sky from above, warm street glow from below.
  vec3 light = vec3(0.10, 0.11, 0.17) * up + vec3(0.07, 0.045, 0.03) * (1.0 - up) + vec3(0.05, 0.055, 0.08) * moon;
  vec3 c = vColor * light;
  float group = floor(vMask.z + 0.5);
  if (group == 1.0 && abs(n.y) < 0.4) {
    vec2 t = normalize(vec2(-n.z, n.x) + 1e-5);
    vec2 cell = vec2(dot(vWorld.xz, t), vWorld.y) / vec2(1.8, 3.4);
    vec2 id = floor(cell);
    vec2 f = fract(cell);
    float h = hash12(id + vec2(vSeed * 13.0, n.x * 5.0 + n.z * 11.0));
    float lit = step(0.64, h);
    vec3 warm = vec3(1.0, 0.68, 0.36);
    vec3 cool = vec3(0.55, 0.75, 1.0);
    vec3 wc = mix(warm, cool, step(0.9, h)) * (0.25 + 0.55 * fract(h * 37.0)) * lit;
    vec3 glass = vec3(0.012, 0.016, 0.026) + vColor * 0.03;
    vec2 fw = fwidth(cell);
    vec2 lo = vec2(0.14, 0.24);
    vec2 hi = vec2(0.86, 0.78);
    vec2 m = smoothstep(lo - fw, lo + fw, f) * (1.0 - smoothstep(hi - fw, hi + fw, f));
    float win = m.x * m.y;
    vec3 nearC = mix(c, glass + wc, win);
    vec3 farC = mix(c, glass + vec3(0.68, 0.5, 0.34) * 0.19, 0.39);
    c = mix(nearC, farC, smoothstep(0.2, 0.65, max(fw.x, fw.y)));
  }
  if (group == 2.0) c = vNeon * 1.8;
  else c += vColor * vMask.x * 1.4;
  gl_FragColor = vec4(applyFog(c, vWorld), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
  }) as CityMaterial;
  return mat;
}

export function createSkyMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    name: 'sky',
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uZenith: { value: ZENITH },
      uHorizon: { value: HORIZON },
      uGlow: { value: GLOW },
      uMoon: { value: MOON_DIR },
    },
    vertexShader: /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 w = modelMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * viewMatrix * w;
}`,
    fragmentShader: /* glsl */ `
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uGlow;
uniform vec3 uMoon;
varying vec3 vDir;
void main() {
  vec3 d = normalize(vDir);
  float h = max(d.y, 0.0);
  vec3 c = mix(uHorizon, uZenith, smoothstep(0.0, 0.5, h));
  c += uGlow * exp(-h * 12.0) * 0.75;
  float m = dot(d, uMoon);
  float disk = smoothstep(0.99955, 0.9997, m);
  // Soft darker patches on the moon (no texture).
  vec3 q = d - uMoon;
  float maria = 0.82 + 0.18 * smoothstep(0.004, 0.012, length(q + vec3(0.006, -0.004, 0.0))) ;
  c += vec3(1.0, 0.97, 0.9) * disk * 1.6 * maria;
  c += vec3(0.35, 0.4, 0.55) * pow(max(m, 0.0), 300.0) * 0.35;
  c += vec3(0.12, 0.14, 0.2) * pow(max(m, 0.0), 24.0) * 0.12;
  gl_FragColor = vec4(c, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
  });
}

export function createGroundMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    name: 'ground',
    uniforms: {
      ...fogUniforms(),
      uGrid: { value: new THREE.Vector4(ROAD_X0, ROAD_Z0, BLOCK, ROAD) },
      uLamp: { value: new THREE.Vector4(LAMP_OFFSET, LAMP_SPACING, LAMP_RADIUS, SIDEWALK) },
    },
    vertexShader: /* glsl */ `
varying vec3 vWorld;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`,
    fragmentShader: /* glsl */ `
${FOG_GLSL}
uniform vec4 uGrid;
uniform vec4 uLamp;
varying vec3 vWorld;

// 1 inside a stripe of half-width hw around 0, antialiased; fades out when too fine to draw.
float line(float x, float hw) {
  float fw = fwidth(x);
  return (1.0 - smoothstep(hw - fw, hw + fw, abs(x))) * (1.0 - smoothstep(0.3, 1.2, fw / hw));
}
float dashes(float s, float period, float duty) {
  float fw = fwidth(s) / period;
  float f = fract(s / period);
  float on = smoothstep(0.0, fw, f) * (1.0 - smoothstep(duty - fw, duty, f));
  return mix(on, duty, smoothstep(0.2, 0.6, fw));
}

void main() {
  float B = uGrid.z;
  float R = uGrid.w * 0.5;
  float SW = uLamp.w;
  vec2 p = vWorld.xz;
  float dz = mod(p.y - uGrid.y + 0.5 * B, B) - 0.5 * B;
  float dx = mod(p.x - uGrid.x + 0.5 * B, B) - 0.5 * B;
  float adz = abs(dz);
  float adx = abs(dx);
  bool xr = adz < R;
  bool zr = adx < R;

  vec3 asphalt = vec3(0.016, 0.017, 0.02);
  vec3 walk = vec3(0.05, 0.05, 0.054);
  vec3 lot = vec3(0.028, 0.03, 0.033);
  vec3 c = lot;
  if (adz < R + SW || adx < R + SW) c = walk;
  if (xr || zr) c = asphalt;
  vec3 white = vec3(0.32, 0.32, 0.3);
  vec3 yellow = vec3(0.4, 0.28, 0.06);
  float mark = 0.0;
  vec3 markC = white;
  if (xr && !zr) {
    float y = line(adz - 0.18, 0.07);
    float lane = line(adz - 4.0, 0.07) * dashes(p.x, 6.0, 0.5);
    c = mix(c, yellow, y);
    mark = lane;
    if (adx < R + 4.0) mark = line(adz, R - 0.6) * dashes(p.y, 1.0, 0.5) * step(R + 0.8, adx);
  }
  if (zr && !xr) {
    float y = line(adx - 0.18, 0.07);
    float lane = line(adx - 4.0, 0.07) * dashes(p.y, 6.0, 0.5);
    c = mix(c, yellow, y);
    mark = lane;
    if (adz < R + 4.0) mark = line(adx, R - 0.6) * dashes(p.x, 1.0, 0.5) * step(R + 0.8, adz);
  }
  c = mix(c, markC, mark);

  // Pools of warm light under the street lamps (same spacing as city/plan.ts).
  float off = uLamp.x;
  float sp = uLamp.y;
  float lx = mod(p.x - uGrid.x - off + 0.5 * sp, sp) - 0.5 * sp;
  float lz = mod(p.y - uGrid.y - off + 0.5 * sp, sp) - 0.5 * sp;
  float reach = R + 0.6 - 1.75;
  float a = exp(-(lx * lx + (adz - reach) * (adz - reach)) / 30.0);
  float b = exp(-(lz * lz + (adx - reach) * (adx - reach)) / 30.0);
  float pool = max(a, b) * (1.0 - smoothstep(uLamp.z - 10.0, uLamp.z + 10.0, length(p)));
  c += vec3(0.5, 0.33, 0.16) * pool * (0.35 + c * 4.0);
  gl_FragColor = vec4(applyFog(c, vWorld), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
  });
}
