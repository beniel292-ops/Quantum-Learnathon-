// XR input: controllers and tracked hands, one Pointer per input source.
//
// Controllers: target ray + trigger (select events), drawn as a beam and a cursor.
//
// Hands (Quest hand tracking), two gestures (see gesture.ts):
//   - Pinch and hold, far: the system hand ray (target ray space), smoothed; a pinch
//     presses, holding drags (the error slider), opening the pinch lets go. The press
//     uses the ray from a few frames before the pinch closed, so the motion of pinching
//     does not pull the cursor off a small target.
//   - Point, near: index straight, other fingers curled. The fingertip pokes buttons,
//     links and panels directly: touching a surface presses, pulling back lets go.
// Pinches are detected from the joints with hysteresis, so the select events Quest
// sends for hands are ignored (no double presses). Hands are drawn as an instanced
// skeleton of rounded bones: one draw call for both hands.
import * as THREE from 'three';
import { buildBeam, buildCursor, buildHandBone } from '../models/controller';
import { InstanceSet, S } from '../views/common';
import { Pointer } from './interaction';
import { HandGesture, JOINTS } from './gesture';

const MAX_LEN = 2.0;
const IDLE = new THREE.Color(0x5ad2ff);
const HOT = new THREE.Color(0xffffff);
const Z = new THREE.Vector3(0, 0, 1);
const UP = new THREE.Vector3(0, 1, 0);

/** Poke: the ray starts this far behind the fingertip, so a touch is a hit at this distance. */
const POKE_BACK = 0.05;
const POKE_PRESS = 0.006;
const POKE_RELEASE = 0.025;
const POKE_SHOW = 0.3;
/** Pinch press uses the ray from this many frames before the pinch closed. */
const HISTORY = 8;
const PRE_PINCH = 4;
const SMOOTH = 0.55;

/** Bones drawn for a hand: joint index pairs. Fingers plus a knuckle line across the palm. */
const BONES: Array<[number, number]> = [];
for (const [a, b] of [[1, 2], [2, 3], [3, 4]]) BONES.push([a, b]);
for (const base of [5, 10, 15, 20]) for (let k = 0; k < 4; k++) BONES.push([base + k, base + k + 1]);
BONES.push([0, 1], [6, 11], [11, 16], [16, 21]);
const BONE_COLOR = new THREE.Color(0xc9d6e6);
const POINT_COLOR = new THREE.Color(0x5ad2ff);
const PINCH_COLOR = new THREE.Color(0xffc857);

type HandMode = 'off' | 'ray' | 'poke';

class HandState {
  isHand = false;
  mode: HandMode = 'off';
  readonly joints = new Float32Array(25 * 3);
  readonly radii = new Float32Array(25);
  readonly gesture = new HandGesture();
  readonly histO = new Float32Array(HISTORY * 3);
  readonly histD = new Float32Array(HISTORY * 3);
  histN = 0;
  histHead = 0;
  readonly origin = new THREE.Vector3();
  readonly dir = new THREE.Vector3(0, 0, -1);
  constructor(readonly space: THREE.Group) {}
}

export class XrPointers {
  readonly pointers: Pointer[] = [];
  readonly group = new THREE.Group();
  private controllers: THREE.Group[] = [];
  private hands: HandState[] = [];
  private beams: InstanceSet;
  private cursors: InstanceSet;
  private bones: InstanceSet;
  private readonly tmpA = new THREE.Vector3();
  private readonly tmpB = new THREE.Vector3();

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, naive: boolean) {
    this.beams = new InstanceSet(buildBeam(0), 2, naive, 'ray-beams', { roughness: 0.3 });
    this.cursors = new InstanceSet(buildCursor(0), 2, naive, 'ray-cursors', { roughness: 0.3 });
    this.bones = new InstanceSet(buildHandBone(0), BONES.length * 2, naive, 'hand-bones', { roughness: 0.6, metalness: 0.05 });
    this.group.add(this.beams.object, this.cursors.object, this.bones.object);
    for (let i = 0; i < 2; i++) {
      const c = renderer.xr.getController(i);
      const handSpace = renderer.xr.getHand(i);
      const p = new Pointer(`xr-${i}`);
      const h = new HandState(handSpace);
      c.addEventListener('connected', (e) => {
        const src = (e as unknown as { data?: XRInputSource }).data;
        h.isHand = !!src?.hand;
        h.gesture.reset();
        h.mode = 'off';
        h.histN = 0;
        p.active = !src || src.targetRayMode !== 'gaze';
      });
      c.addEventListener('disconnected', () => {
        p.active = false;
        p.release();
        h.isHand = false;
        h.mode = 'off';
      });
      c.addEventListener('selectstart', () => {
        if (!h.isHand) p.press();
      });
      c.addEventListener('selectend', () => {
        if (!h.isHand) p.release();
      });
      scene.add(c, handSpace);
      this.controllers.push(c);
      this.pointers.push(p);
      this.hands.push(h);
    }
  }

  /** Before interaction: rays from controller poses, or gestures from hand joints. */
  updateRays(): void {
    for (let i = 0; i < 2; i++) {
      const c = this.controllers[i];
      const p = this.pointers[i];
      const h = this.hands[i];
      if (h.isHand) {
        this.updateHand(c, p, h);
        continue;
      }
      if (!p.active) continue;
      c.updateMatrixWorld();
      p.ray.origin.setFromMatrixPosition(c.matrixWorld);
      p.ray.direction.set(0, 0, -1).transformDirection(c.matrixWorld);
    }
  }

  private readJoints(h: HandState): boolean {
    const joints = (h.space as unknown as { joints: Record<string, THREE.Object3D & { jointRadius?: number }> }).joints;
    h.space.updateMatrixWorld(true);
    for (let k = 0; k < 25; k++) {
      const j = joints[JOINTS[k]];
      if (!j || !j.visible) return false;
      const e = j.matrixWorld.elements;
      h.joints[k * 3] = e[12];
      h.joints[k * 3 + 1] = e[13];
      h.joints[k * 3 + 2] = e[14];
      h.radii[k] = j.jointRadius ?? 0.008;
    }
    return true;
  }

  private updateHand(c: THREE.Group, p: Pointer, h: HandState): void {
    if (!this.readJoints(h)) {
      if (p.pressed) p.release();
      p.active = false;
      h.mode = 'off';
      h.gesture.reset();
      return;
    }
    p.active = true;
    const g = h.gesture;
    const was = h.mode;
    g.update(h.joints);
    const J = h.joints;

    if (g.pointing) {
      // Ray along the last two index joints, starting behind the fingertip.
      const tip = this.tmpA.fromArray(J, 9 * 3);
      const dir = this.tmpB.fromArray(J, 7 * 3);
      dir.subVectors(tip, dir).normalize();
      if (was === 'ray' && p.pressed) p.release();
      p.ray.direction.copy(dir);
      p.ray.origin.copy(tip).addScaledVector(dir, -POKE_BACK);
      // Touch from last frame's hit along this ray (one frame of latency, no extra tests).
      if (was === 'poke') {
        const depth = p.hitDist - POKE_BACK;
        if (!p.pressed && depth < POKE_PRESS) p.press();
        else if (p.pressed && !(depth < POKE_RELEASE)) p.release();
      }
      h.mode = 'poke';
      h.histN = 0;
      return;
    }

    if (was === 'poke' && p.pressed) p.release();
    // Far ray: the system's hand target ray, smoothed against tracking jitter.
    c.updateMatrixWorld();
    const o = this.tmpA.setFromMatrixPosition(c.matrixWorld);
    const d = this.tmpB.set(0, 0, -1).transformDirection(c.matrixWorld);
    if (was !== 'ray') {
      h.origin.copy(o);
      h.dir.copy(d);
    } else {
      h.origin.lerp(o, SMOOTH);
      h.dir.lerp(d, SMOOTH).normalize();
    }
    h.mode = 'ray';
    const k = h.histHead;
    h.origin.toArray(h.histO, k * 3);
    h.dir.toArray(h.histD, k * 3);
    h.histHead = (k + 1) % HISTORY;
    h.histN = Math.min(HISTORY, h.histN + 1);

    if (g.pinching && !p.pressed) {
      // Aim from before the fingers started closing.
      const back = Math.min(PRE_PINCH, h.histN - 1);
      const idx = ((k - back) % HISTORY + HISTORY) % HISTORY;
      p.ray.origin.fromArray(h.histO, idx * 3);
      p.ray.direction.fromArray(h.histD, idx * 3);
      p.press();
      return;
    }
    if (!g.pinching && p.pressed) p.release();
    p.ray.origin.copy(h.origin);
    p.ray.direction.copy(h.dir);
  }

  /** After interaction: beams, cursors and hands. */
  updateVisuals(): void {
    const { m, q, p, s } = S;
    let n = 0;
    for (let i = 0; i < 2; i++) {
      const ptr = this.pointers[i];
      const h = this.hands[i];
      if (!ptr.active) continue;
      const hot = ptr.hitDist < Infinity;
      if (h.isHand && h.mode === 'poke') {
        // Near: a short guide from the fingertip to the surface, only when close.
        const gap = ptr.hitDist - POKE_BACK;
        if (!hot || gap > POKE_SHOW) continue;
        const len = Math.max(0.001, gap);
        q.setFromUnitVectors(Z, S.v.copy(ptr.ray.direction).negate());
        p.copy(ptr.ray.origin).addScaledVector(ptr.ray.direction, POKE_BACK);
        m.compose(p, q, s.set(1, 1, len));
        this.beams.setMatrixAt(n, m);
        this.beams.setColorAt(n, ptr.pressed ? PINCH_COLOR : IDLE);
        p.copy(ptr.hitPoint).addScaledVector(ptr.ray.direction, -0.002);
        m.compose(p, q, s.setScalar(ptr.pressed ? 0.5 : 0.55 + Math.min(1, gap / POKE_SHOW) * 0.6));
        this.cursors.setMatrixAt(n, m);
        this.cursors.setColorAt(n, ptr.pressed ? PINCH_COLOR : HOT);
        n++;
        continue;
      }
      const len = Math.min(ptr.hitDist, MAX_LEN);
      q.setFromUnitVectors(Z, S.v.copy(ptr.ray.direction).negate()); // beam runs along -Z
      s.set(1, 1, len);
      m.compose(ptr.ray.origin, q, s);
      this.beams.setMatrixAt(n, m);
      const color = ptr.pressed ? PINCH_COLOR : hot ? HOT : IDLE;
      this.beams.setColorAt(n, color);
      // Cursor at the hit (or the end of the beam), facing back along the ray.
      // With a hand, it closes as the pinch closes: feedback before the press.
      p.copy(ptr.ray.origin).addScaledVector(ptr.ray.direction, len - 0.002);
      const close = h.isHand ? 1 - 0.45 * h.gesture.pinchAmount : 1;
      s.setScalar((hot ? 1 : 0.6) * (ptr.pressed ? 0.55 : close));
      m.compose(p, q, s);
      this.cursors.setMatrixAt(n, m);
      this.cursors.setColorAt(n, color);
      n++;
    }
    this.beams.count = n;
    this.cursors.count = n;
    this.beams.commit();
    this.cursors.commit();
    this.drawHands();
  }

  private drawHands(): void {
    const { m, q, s } = S;
    const a = this.tmpA;
    const b = this.tmpB;
    let n = 0;
    for (let i = 0; i < 2; i++) {
      const h = this.hands[i];
      if (!h.isHand || h.mode === 'off') continue;
      const pinch = h.gesture.pinching || (this.pointers[i].pressed && h.mode === 'ray');
      for (let k = 0; k < BONES.length; k++) {
        const [ja, jb] = BONES[k];
        a.fromArray(h.joints, ja * 3);
        b.fromArray(h.joints, jb * 3);
        const len = a.distanceTo(b);
        if (len < 1e-4) continue;
        b.sub(a).divideScalar(len);
        q.setFromUnitVectors(UP, b);
        const r = Math.max(0.0045, Math.min(h.radii[ja], h.radii[jb]) * 0.85);
        m.compose(a, q, s.set(r, len, r));
        this.bones.setMatrixAt(n, m);
        const index = ja >= 5 && jb <= 9 && ja !== 0;
        const tipBone = jb === 4 || jb === 9;
        this.bones.setColorAt(n, pinch && tipBone ? PINCH_COLOR : h.mode === 'poke' && index ? POINT_COLOR : BONE_COLOR);
        n++;
      }
    }
    this.bones.count = n;
    this.bones.commit();
  }
}
