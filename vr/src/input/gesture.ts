// Hand gestures from WebXR hand-tracking joints. Pure maths on 25 joint positions
// (WebXR order), with hysteresis so a gesture never flickers on and off at a threshold.
//
//   pinch:  thumb tip and index tip together (press under 1.8 cm, let go over 3.2 cm).
//           Pinch and hold is a drag (the error slider), like holding a trigger.
//   point:  index finger straight, at least two of middle/ring/pinky curled, thumb
//           away from the index. The fingertip then pokes buttons and panels directly.

/** WebXR hand joint names, in the order of XRHand. */
export const JOINTS = [
  'wrist',
  'thumb-metacarpal', 'thumb-phalanx-proximal', 'thumb-phalanx-distal', 'thumb-tip',
  'index-finger-metacarpal', 'index-finger-phalanx-proximal', 'index-finger-phalanx-intermediate', 'index-finger-phalanx-distal', 'index-finger-tip',
  'middle-finger-metacarpal', 'middle-finger-phalanx-proximal', 'middle-finger-phalanx-intermediate', 'middle-finger-phalanx-distal', 'middle-finger-tip',
  'ring-finger-metacarpal', 'ring-finger-phalanx-proximal', 'ring-finger-phalanx-intermediate', 'ring-finger-phalanx-distal', 'ring-finger-tip',
  'pinky-finger-metacarpal', 'pinky-finger-phalanx-proximal', 'pinky-finger-phalanx-intermediate', 'pinky-finger-phalanx-distal', 'pinky-finger-tip',
] as const;

export const J = {
  wrist: 0,
  thumbTip: 4,
  indexProx: 6,
  indexTip: 9,
  /** First joint (metacarpal) of index, middle, ring, pinky. */
  fingerBase: [5, 10, 15, 20] as const,
} as const;

export const PINCH_PRESS = 0.018;
export const PINCH_RELEASE = 0.032;
const POINT_ENTER_STRAIGHT = 0.92;
const POINT_EXIT_STRAIGHT = 0.84;
const CURLED_RATIO = 1.4;
const POINT_THUMB_GAP = 0.035;

function dist(p: ArrayLike<number>, a: number, b: number): number {
  const dx = p[a * 3] - p[b * 3];
  const dy = p[a * 3 + 1] - p[b * 3 + 1];
  const dz = p[a * 3 + 2] - p[b * 3 + 2];
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/** 1 for a straight finger, lower as it bends (proximal joint to tip). */
export function straightness(p: ArrayLike<number>, base: number): number {
  const prox = base + 1;
  const tip = base + 4;
  const len = dist(p, prox, prox + 1) + dist(p, prox + 1, prox + 2) + dist(p, prox + 2, tip);
  return len > 0 ? dist(p, prox, tip) / len : 0;
}

/** True when the fingertip is folded back toward the palm. */
export function curled(p: ArrayLike<number>, base: number): boolean {
  const toProx = dist(p, J.wrist, base + 1);
  return toProx > 0 && dist(p, J.wrist, base + 4) < toProx * CURLED_RATIO;
}

export class HandGesture {
  pinching = false;
  pointing = false;
  pinchDist = Infinity;
  /** 0 (open) to 1 (touching), for feedback while closing a pinch. */
  pinchAmount = 0;

  reset(): void {
    this.pinching = false;
    this.pointing = false;
    this.pinchDist = Infinity;
    this.pinchAmount = 0;
  }

  /** p: 25 joint positions (x, y, z), metres. */
  update(p: ArrayLike<number>): void {
    const d = dist(p, J.thumbTip, J.indexTip);
    this.pinchDist = d;
    this.pinchAmount = Math.min(1, Math.max(0, (0.06 - d) / (0.06 - PINCH_PRESS)));
    if (this.pinching) this.pinching = d < PINCH_RELEASE;
    else this.pinching = d < PINCH_PRESS && !this.pointing;

    const s = straightness(p, J.fingerBase[0]);
    let folded = 0;
    for (let f = 1; f < 4; f++) if (curled(p, J.fingerBase[f])) folded++;
    if (this.pointing) this.pointing = s > POINT_EXIT_STRAIGHT && folded >= 2 && d > PINCH_PRESS;
    else this.pointing = s > POINT_ENTER_STRAIGHT && folded >= 2 && d > POINT_THUMB_GAP && !this.pinching;
  }
}
