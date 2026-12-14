// Pointers (two XR controller rays, or the desktop mouse) and the targets they can
// hit. Hit tests are analytic (boxes, rectangles, spheres, segments) so nothing is
// allocated per frame and no triangle raycasts run.
import * as THREE from 'three';

export class Pointer {
  readonly ray = new THREE.Ray();
  active = false;
  pressed = false;
  justPressed = false;
  justReleased = false;
  hitDist = Infinity;
  readonly hitPoint = new THREE.Vector3();
  hover: Target | null = null;
  captured: Target | null = null;
  constructor(readonly name: string) {}

  press(): void {
    if (!this.pressed) this.justPressed = true;
    this.pressed = true;
  }
  release(): void {
    if (this.pressed) this.justReleased = true;
    this.pressed = false;
  }
}

export interface Target {
  name: string;
  /** Distance along the ray to a hit (writes the world hit point), or Infinity. */
  test(ray: THREE.Ray, point: THREE.Vector3): number;
  enabled?(): boolean;
  hover?(on: boolean, p: Pointer): void;
  press?(p: Pointer): void;
  /** Called every frame while a press that started on this target is held. */
  drag?(p: Pointer): void;
  release?(p: Pointer, inside: boolean): void;
  /** Called every frame while hovered (after this frame's test for that pointer). */
  hoverMove?(p: Pointer): void;
}

const _ray = new THREE.Ray();
const _inv = new THREE.Matrix4();
const _v = new THREE.Vector3();
const _n = new THREE.Vector3(0, 0, 1);
const _plane = new THREE.Plane();

/** Hit test against a local-space box of an object. */
export function boxTest(object: THREE.Object3D, box: THREE.Box3): (ray: THREE.Ray, point: THREE.Vector3) => number {
  return (ray, point) => {
    if (!object.visible) return Infinity;
    _inv.copy(object.matrixWorld).invert();
    _ray.copy(ray).applyMatrix4(_inv);
    if (!_ray.intersectBox(box, _v)) return Infinity;
    point.copy(_v).applyMatrix4(object.matrixWorld);
    return point.distanceTo(ray.origin);
  };
}

/** Intersect a ray with the local z = 0 plane of an object; writes the local hit. */
export function localPlaneHit(object: THREE.Object3D, ray: THREE.Ray, local: THREE.Vector3): boolean {
  _inv.copy(object.matrixWorld).invert();
  _ray.copy(ray).applyMatrix4(_inv);
  _plane.set(_n, 0);
  return _ray.intersectPlane(_plane, local) !== null;
}

/** Hit test against a rectangle [x0, x1] x [y0, y1] on the local z = 0 plane. */
export function rectTest(object: THREE.Object3D, x0: number, x1: number, y0: number, y1: number, isVisible: () => boolean = () => true): (ray: THREE.Ray, point: THREE.Vector3) => number {
  return (ray, point) => {
    if (!isVisible()) return Infinity;
    if (!localPlaneHit(object, ray, point)) return Infinity;
    if (point.x < x0 || point.x > x1 || point.y < y0 || point.y > y1) return Infinity;
    point.applyMatrix4(object.matrixWorld);
    return point.distanceTo(ray.origin);
  };
}

/** Closest distance between a ray and segment ab; writes the point on the ray. */
export function raySegmentGap(ray: THREE.Ray, a: THREE.Vector3, b: THREE.Vector3, pointOnRay: THREE.Vector3): number {
  return Math.sqrt(ray.distanceSqToSegment(a, b, pointOnRay, _v));
}

export class Interaction {
  readonly targets: Target[] = [];
  readonly pointers: Pointer[] = [];
  /** Called when a press hits nothing (closes menus, clears selection). */
  onPressNothing?: () => void;
  private _p = new THREE.Vector3();

  add(t: Target): void {
    this.targets.push(t);
  }

  update(): void {
    for (const p of this.pointers) {
      if (!p.active) {
        if (p.hover) {
          p.hover.hover?.(false, p);
          p.hover = null;
        }
        if (p.captured) {
          p.captured.release?.(p, false);
          p.captured = null;
        }
        p.justPressed = p.justReleased = false;
        continue;
      }
      // Nearest enabled target.
      let best: Target | null = null;
      let bestD = Infinity;
      for (const t of this.targets) {
        if (t.enabled && !t.enabled()) continue;
        const d = t.test(p.ray, this._p);
        if (d < bestD) {
          bestD = d;
          best = t;
          p.hitPoint.copy(this._p);
        }
      }
      p.hitDist = bestD;
      const under = best;
      if (p.captured) best = p.captured; // hover stays on the dragged target
      if (best !== p.hover) {
        p.hover?.hover?.(false, p);
        best?.hover?.(true, p);
        p.hover = best;
      }
      if (best === under) best?.hoverMove?.(p);
      if (p.justPressed) {
        if (under) {
          p.captured = under;
          under.press?.(p);
        } else {
          this.onPressNothing?.();
        }
      }
      if (p.captured && p.pressed) p.captured.drag?.(p);
      if (p.justReleased && p.captured) {
        p.captured.release?.(p, under === p.captured);
        p.captured = null;
      }
      p.justPressed = p.justReleased = false;
    }
  }

  /** True when the pointer is over an interactive target (desktop: blocks orbiting). */
  hitsSomething(p: Pointer): boolean {
    for (const t of this.targets) {
      if (t.enabled && !t.enabled()) continue;
      if (t.test(p.ray, this._p) < Infinity) return true;
    }
    return false;
  }
}
