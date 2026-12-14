// The night city around the user's rooftop, and the live billboard across the street.
//
// Optimized: one InstancedMesh per building type and LOD (LOD fixed by distance, since
// the user never moves), instanced lamps, cars moved in the vertex shader (no CPU work
// per frame), one sky, one ground. Naive (the perf baseline): one mesh and one material
// per building, lamp and car, every building at lod0.
import * as THREE from 'three';
import type { Text } from 'troika-three-text';
import { BILLBOARD, BILLBOARD_LEGS, STREET_Y } from '../layout';
import { createAssetMaterial } from '../models/material';
import type { Lod } from '../models/kit';
import type { SceneStore } from '../store/store';
import { makeText, makeTextGroup, setText } from '../text';
import { fmt } from '../protocol/parse';
import { ARCHES, BUILDERS, buildBillboardFrame, buildCar, buildRooftop, buildStreetlight, type Arch } from './models';
import { CAR_SPAN, buildingsPlan, carsPlan, lampsPlan, type Building } from './plan';
import { MOON_DIR, createCityMaterial, createGroundMaterial, createSkyMaterial, type CityMaterial } from './material';

const tmpM = new THREE.Matrix4();
const tmpQ = new THREE.Quaternion();
const tmpP = new THREE.Vector3();
const tmpS = new THREE.Vector3();
const tmpC = new THREE.Color();
const Y = new THREE.Vector3(0, 1, 0);

function buildingMatrix(b: Building, out: THREE.Matrix4): THREE.Matrix4 {
  tmpP.set(b.x, 0, b.z);
  tmpS.set(b.w, b.h, b.arch === 'octagon' ? b.w : b.d);
  return out.compose(tmpP, tmpQ.identity(), tmpS);
}

/** Things that must never cast or receive shadows, even in naive mode. */
export function markNoShadow(o: THREE.Object3D): void {
  o.userData.noShadow = true;
}

export class CityView {
  readonly group = new THREE.Group();
  private timed: CityMaterial[] = [];
  private t0 = -1;

  constructor(naive: boolean) {
    this.group.name = 'city';
    const city = new THREE.Group();
    city.position.y = STREET_Y;
    this.group.add(city);

    // Sky dome, drawn last so the GPU skips every pixel already covered.
    const sky = new THREE.Mesh(new THREE.SphereGeometry(1200, 32, 16), createSkyMaterial());
    sky.renderOrder = 10;
    sky.frustumCulled = false;
    markNoShadow(sky);
    this.group.add(sky, this.stars());

    // Streets.
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(2400, 2400).rotateX(-Math.PI / 2), createGroundMaterial());
    ground.renderOrder = 5;
    markNoShadow(ground);
    city.add(ground);

    // Buildings.
    const plan = buildingsPlan();
    const geos = new Map<string, THREE.BufferGeometry>();
    const geo = (arch: Arch, lod: Lod) => {
      const key = `${arch}${lod}`;
      let g = geos.get(key);
      if (!g) {
        g = BUILDERS[arch](lod).nodes[0].geometry;
        geos.set(key, g);
      }
      return g;
    };
    if (!naive) {
      const mat = createCityMaterial();
      for (const arch of ARCHES) {
        for (const lod of [0, 1, 2] as Lod[]) {
          const list = plan.filter((b) => b.arch === arch && b.lod === lod);
          if (list.length === 0) continue;
          const im = new THREE.InstancedMesh(geo(arch, lod), mat, list.length);
          const neon = new Float32Array(list.length * 3);
          list.forEach((b, i) => {
            im.setMatrixAt(i, buildingMatrix(b, tmpM));
            im.setColorAt(i, tmpC.setHex(b.facade));
            tmpC.setHex(b.neon).toArray(neon, i * 3);
          });
          im.geometry.setAttribute('aNeon', new THREE.InstancedBufferAttribute(neon, 3));
          im.computeBoundingSphere();
          im.name = `buildings-${arch}-lod${lod}`;
          city.add(im);
        }
      }
    } else {
      for (const b of plan) {
        const mat = createCityMaterial();
        mat.uniforms.uTint.value.setHex(b.facade);
        mat.uniforms.uNeon.value.setHex(b.neon);
        mat.uniforms.uSeed.value = ((b.x * 0.0137 + b.z * 0.0071) % 1 + 1) % 1 * 97;
        const m = new THREE.Mesh(geo(b.arch, b.arch === 'plain' ? 2 : 0), mat);
        buildingMatrix(b, m.matrix);
        m.matrix.decompose(m.position, m.quaternion, m.scale);
        city.add(m);
      }
    }

    // Street lamps.
    const lamps = lampsPlan();
    if (!naive) {
      const mat = createCityMaterial();
      for (const lod of [0, 1, 2] as Lod[]) {
        const list = lamps.filter((l) => l.lod === lod);
        if (list.length === 0) continue;
        const g = buildStreetlight(lod).nodes[0].geometry;
        g.setAttribute('aNeon', new THREE.InstancedBufferAttribute(new Float32Array(list.length * 3), 3));
        const im = new THREE.InstancedMesh(g, mat, list.length);
        list.forEach((l, i) => im.setMatrixAt(i, tmpM.compose(tmpP.set(l.x, 0, l.z), tmpQ.setFromAxisAngle(Y, l.rot), tmpS.set(1, 1, 1))));
        im.computeBoundingSphere();
        im.name = `lamps-lod${lod}`;
        city.add(im);
      }
    } else {
      const g = buildStreetlight(0).nodes[0].geometry;
      for (const l of lamps) {
        const m = new THREE.Mesh(g, createCityMaterial());
        m.position.set(l.x, 0, l.z);
        m.rotation.y = l.rot;
        city.add(m);
      }
    }

    // Cars: animated on the GPU from lane, speed and phase.
    const cars = carsPlan();
    if (!naive) {
      const mat = createCityMaterial({ car: true });
      mat.uniforms.uSpan.value = CAR_SPAN;
      this.timed.push(mat);
      const g = buildCar(1).nodes[0].geometry;
      const lane = new Float32Array(cars.length * 4);
      const phase = new Float32Array(cars.length);
      const neon = new Float32Array(cars.length * 3);
      const im = new THREE.InstancedMesh(g, mat, cars.length);
      cars.forEach((c, i) => {
        lane.set([c.lane.axis, c.lane.coord, c.lane.dir, c.speed], i * 4);
        phase[i] = c.phase;
        im.setColorAt(i, tmpC.setHex(c.color));
      });
      g.setAttribute('aLane', new THREE.InstancedBufferAttribute(lane, 4));
      g.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phase, 1));
      g.setAttribute('aNeon', new THREE.InstancedBufferAttribute(neon, 3));
      im.frustumCulled = false;
      im.name = 'cars';
      markNoShadow(im);
      city.add(im);
    } else {
      const g = buildCar(0).nodes[0].geometry;
      for (const c of cars) {
        const mat = createCityMaterial({ car: true });
        mat.uniforms.uSpan.value = CAR_SPAN;
        mat.uniforms.uLane.value.set(c.lane.axis, c.lane.coord, c.lane.dir, c.speed);
        mat.uniforms.uPhase.value = c.phase;
        mat.uniforms.uTint.value.setHex(c.color);
        this.timed.push(mat);
        const m = new THREE.Mesh(g, mat);
        m.frustumCulled = false;
        markNoShadow(m);
        city.add(m);
      }
    }

    // Our roof, lit by the scene lights like the rest of the workspace.
    // One fixed detail level: the user stands on it, and an LOD switch at head height
    // would pop. lod1 keeps every part (only fewer bevel and tube segments).
    const roof = new THREE.Mesh(buildRooftop(naive ? 0 : 1).nodes[0].geometry, createAssetMaterial({ name: 'rooftop', roughness: 0.8 }));
    roof.name = 'rooftop';
    this.group.add(roof);
  }

  private stars(): THREE.Points {
    const n = 700;
    const pos = new Float32Array(n * 3);
    const col = new Float32Array(n * 3);
    let s = 12345;
    const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < n; i++) {
      const y = 0.08 + Math.pow(rnd(), 0.7) * 0.92;
      const a = rnd() * Math.PI * 2;
      const r = Math.sqrt(1 - y * y);
      const v = tmpP.set(Math.cos(a) * r, y, Math.sin(a) * r);
      if (v.dot(MOON_DIR) > 0.985) continue;
      v.multiplyScalar(1100).toArray(pos, i * 3);
      const b = 0.25 + rnd() * 0.75 * y;
      tmpC.setRGB(b * 0.9, b * 0.95, b).toArray(col, i * 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const p = new THREE.Points(g, new THREE.PointsMaterial({ size: 2, sizeAttenuation: false, vertexColors: true, depthWrite: false }));
    p.renderOrder = 11;
    p.frustumCulled = false;
    markNoShadow(p);
    return p;
  }

  update(nowMs: number): void {
    if (this.t0 < 0) this.t0 = nowMs;
    const t = (nowMs - this.t0) / 1000;
    for (const m of this.timed) m.uniforms.uTime.value = t;
  }
}

/** The big screen across the street: a city-scale summary of the current run. Data only. */
export class BillboardView {
  readonly group = new THREE.Group();
  private title: Text;
  private line: Text;
  private sub: Text;
  private rev = -1;

  constructor(private store: SceneStore, naive: boolean) {
    const { x, y, z, w, h } = BILLBOARD;
    this.group.position.set(x, y, z);
    this.group.name = 'billboard';
    const mat = createAssetMaterial({ name: 'billboard', roughness: 0.7, glow: 2.2 });
    // ~30 m away: lod1 is plenty (naive mode uses lod0 everywhere).
    const frame = new THREE.Mesh(buildBillboardFrame(naive ? 0 : 1, w, h, BILLBOARD_LEGS).nodes[0].geometry, mat);
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: 0x03060c }));
    screen.position.z = 0.02;
    markNoShadow(screen);
    this.group.add(frame, screen);
    const texts = makeTextGroup(!naive);
    texts.position.z = 0.06;
    this.group.add(texts);
    this.title = makeText('Q-FORGE XR  ·  live routing', { size: 1.1, bold: true, color: 0x7fe0ff, anchorY: 'top', maxWidth: w - 1.2 });
    this.title.position.set(0, h / 2 - 0.6, 0);
    this.line = makeText('', { size: 2.0, bold: true, color: 0xffffff, maxWidth: w - 1.2 });
    this.line.position.set(0, -0.25, 0);
    this.sub = makeText('', { size: 0.7, color: 0xc9d3e0, anchorY: 'bottom', maxWidth: w - 1.2 });
    this.sub.position.set(0, -h / 2 + 0.6, 0);
    texts.add(this.title, this.line, this.sub);
  }

  update(): void {
    const st = this.store;
    const key = st.rev.run * 1e6 + st.rev.score * 1e3 + st.rev.conn;
    if (key === this.rev) return;
    this.rev = key;
    const run = st.run;
    if (!run) {
      setText(this.line, 'Press a circuit button to start a run');
      setText(this.sub, st.conn === 'live' ? 'Connected to the backend' : st.conn === 'mock' ? 'Mock replay (placeholder data)' : 'Waiting for the backend');
      return;
    }
    const name = (run.template ?? '—').toUpperCase();
    const ours = run.ours.swaps ?? run.ours.cost;
    const base = run.baseline.swaps ?? run.baseline.cost;
    setText(this.line, `SWAPs  ${fmt(ours)}  vs  ${fmt(base)}`);
    const rr = st.reroute;
    let state: string;
    if (rr && rr.ms !== undefined) state = `re-routed in ${fmt(rr.ms / 1000, 2)} s`;
    else if (!run.done) state = `searching, ${run.progressCount} batches`;
    else state = run.ours.feasible === false ? 'no route possible' : 'route found';
    setText(this.sub, `${name}  ·  ours vs LightSABRE  ·  ${state}`);
  }
}
