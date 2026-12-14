// Pointing at the chip: qubits (sphere around the core) and links (capsule around
// the coupler). Hover highlights; select opens the link menu for that link or qubit.
import * as THREE from 'three';
import type { BoardView } from '../views/board';
import { raySegmentGap, type Pointer, type Target } from './interaction';

const QUBIT_R = 0.032;
const LINK_R = 0.02;

export class BoardTarget implements Target {
  readonly name = 'board';
  private kind: 'qubit' | 'link' | null = null;
  private index = -1;
  private a = new THREE.Vector3();
  private b = new THREE.Vector3();
  private c = new THREE.Vector3();
  private onRay = new THREE.Vector3();

  constructor(private board: BoardView, private onSelect: (kind: 'qubit' | 'link', index: number) => void) {}

  test(ray: THREE.Ray, point: THREE.Vector3): number {
    let best = Infinity;
    this.kind = null;
    this.index = -1;
    const n = this.board.qubitIds.length;
    for (let i = 0; i < n; i++) {
      this.board.qubitWorld(i, this.c);
      if (ray.distanceSqToPoint(this.c) > QUBIT_R * QUBIT_R) continue;
      ray.closestPointToPoint(this.c, this.onRay);
      const d = this.onRay.distanceTo(ray.origin);
      if (d < best && this.onRay.sub(ray.origin).dot(ray.direction) > 0) {
        best = d;
        this.kind = 'qubit';
        this.index = i;
        point.copy(this.c);
      }
    }
    for (let i = 0; i < this.board.linkPairs.length; i++) {
      this.board.linkWorld(i, this.a, this.b);
      // Shorten the segment so qubits win near the ends.
      this.c.copy(this.a).lerp(this.b, 0.2);
      this.b.lerp(this.a, 0.2);
      const gap = raySegmentGap(ray, this.c, this.b, this.onRay);
      if (gap > LINK_R) continue;
      const d = this.onRay.distanceTo(ray.origin);
      if (d < best) {
        best = d;
        this.kind = 'link';
        this.index = i;
        point.copy(this.onRay);
      }
    }
    return best;
  }

  hoverMove(): void {
    this.board.hoverQubit = this.kind === 'qubit' ? this.index : -1;
    this.board.hoverLink = this.kind === 'link' ? this.index : -1;
  }

  hover(on: boolean): void {
    if (!on) {
      this.board.hoverQubit = -1;
      this.board.hoverLink = -1;
    }
  }

  press(_p: Pointer): void {
    if (this.kind && this.index >= 0) this.onSelect(this.kind, this.index);
  }
}
