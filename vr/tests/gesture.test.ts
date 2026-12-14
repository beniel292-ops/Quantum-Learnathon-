import { describe, expect, it } from 'vitest';
import { HandGesture, J, curled, straightness } from '../src/input/gesture';

/** A synthetic right hand: wrist at the origin, fingers along -Z, palm down. bend: radians per joint. */
function hand(bend: [number, number, number, number], thumbTip?: [number, number, number]): Float32Array {
  const p = new Float32Array(25 * 3);
  const set = (i: number, x: number, y: number, z: number) => p.set([x, y, z], i * 3);
  set(0, 0, 0, 0);
  // Thumb, off to the side.
  set(1, 0.03, 0, -0.02);
  set(2, 0.05, 0, -0.04);
  set(3, 0.065, 0, -0.065);
  set(4, ...(thumbTip ?? [0.075, 0, -0.09]));
  const xs = [0.02, 0, -0.02, -0.04];
  const lens = [0.04, 0.025, 0.02];
  for (let f = 0; f < 4; f++) {
    const b = J.fingerBase[f];
    set(b, xs[f], 0, -0.02);
    set(b + 1, xs[f], 0, -0.09);
    let y = 0;
    let z = -0.09;
    let a = 0;
    for (let k = 0; k < 3; k++) {
      a += bend[f];
      y -= Math.sin(a) * lens[k];
      z -= Math.cos(a) * lens[k];
      set(b + 2 + k, xs[f], y, z);
    }
  }
  return p;
}

const OPEN = hand([0.05, 0.05, 0.05, 0.05]);
const FIST = hand([1.4, 1.4, 1.4, 1.4]);
const POINT = hand([0.03, 1.4, 1.4, 1.4]);
const indexTip = (p: Float32Array): [number, number, number] => [p[J.indexTip * 3], p[J.indexTip * 3 + 1], p[J.indexTip * 3 + 2]];

describe('finger measures', () => {
  it('a straight finger is ~1, a curled one much lower', () => {
    expect(straightness(OPEN, J.fingerBase[0])).toBeGreaterThan(0.95);
    expect(straightness(FIST, J.fingerBase[0])).toBeLessThan(0.75);
  });
  it('detects curled fingers', () => {
    expect(curled(FIST, J.fingerBase[1])).toBe(true);
    expect(curled(OPEN, J.fingerBase[1])).toBe(false);
  });
});

describe('HandGesture', () => {
  it('open hand: no pinch, no point', () => {
    const g = new HandGesture();
    g.update(OPEN);
    expect(g.pinching).toBe(false);
    expect(g.pointing).toBe(false);
  });

  it('pointing pose is a point, not a pinch', () => {
    const g = new HandGesture();
    g.update(POINT);
    expect(g.pointing).toBe(true);
    expect(g.pinching).toBe(false);
  });

  it('a fist is not a point', () => {
    const g = new HandGesture();
    g.update(FIST);
    expect(g.pointing).toBe(false);
  });

  it('pinch presses under 1.8 cm and holds until over 3.2 cm (hysteresis)', () => {
    const g = new HandGesture();
    const base = hand([0.4, 0.3, 0.3, 0.3]);
    const tip = indexTip(base);
    const at = (gap: number) => hand([0.4, 0.3, 0.3, 0.3], [tip[0] + gap, tip[1], tip[2]]);
    g.update(at(0.025));
    expect(g.pinching).toBe(false);
    g.update(at(0.012));
    expect(g.pinching).toBe(true);
    // Hold: opening a little does not let go (no flicker at the threshold).
    g.update(at(0.025));
    expect(g.pinching).toBe(true);
    g.update(at(0.04));
    expect(g.pinching).toBe(false);
    expect(g.pinchAmount).toBeLessThan(1);
  });

  it('pinching ends pointing, and a pinch cannot start while pointing', () => {
    const g = new HandGesture();
    g.update(POINT);
    expect(g.pointing).toBe(true);
    const tip = indexTip(POINT);
    g.update(hand([0.03, 1.4, 1.4, 1.4], [tip[0] + 0.01, tip[1], tip[2]]));
    expect(g.pointing).toBe(false);
    expect(g.pinching).toBe(false);
    g.update(hand([0.03, 1.4, 1.4, 1.4], [tip[0] + 0.01, tip[1], tip[2]]));
    expect(g.pinching).toBe(true);
  });
});
