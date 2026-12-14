// The five circuit buttons on the front of the table. Pressing one sends cmd.run.
// The cap glows on hover and travels down on press; the base's light strip shows
// which circuit is running (green while searching, cyan when done).
import * as THREE from 'three';
import { BUTTON_BASE_H, BUTTON_TRAVEL, CIRCUIT_KINDS, buildButtonBase, buildButtonCap, capGroup, type CircuitKind } from '../models/buttons';
import { setGroupGlow } from '../models/material';
import { BUTTON_ARC, TABLE_TOP_Y, TABLE_Z } from '../layout';
import type { SceneStore } from '../store/store';
import type { NetManager } from '../net/manager';
import { makeText, makeTextGroup } from '../text';
import { InstanceSet, S, material } from '../views/common';
import { boxTest, type Interaction } from './interaction';

const LABELS: Record<CircuitKind, string> = { ghz: 'GHZ-5', qft: 'QFT', qaoa: 'QAOA', bv: 'BV', optimal: 'Optimal test' };
const IDLE = new THREE.Color(0x39424d);
const RUNNING = new THREE.Color(0x3ddc84);
const DONE = new THREE.Color(0x5ad2ff);

export class CircuitButtons {
  readonly group = new THREE.Group();
  private bases: InstanceSet;
  private caps: THREE.Mesh[] = [];
  private holders: THREE.Group[] = [];
  private capMat = material('button-caps', { roughness: 0.4 });
  private press = new Float32Array(5);
  private held = new Uint8Array(5);
  private runRev = -1;

  constructor(private store: SceneStore, private net: NetManager, interaction: Interaction, naive: boolean) {
    this.group.name = 'circuit-buttons';
    this.bases = new InstanceSet(buildButtonBase(0), 5, naive, 'button-bases', { roughness: 0.5 });
    this.group.add(this.bases.object);
    const texts = makeTextGroup(!naive);
    this.group.add(texts);
    const span = THREE.MathUtils.degToRad(BUTTON_ARC.spanDeg);
    const { m } = S;
    CIRCUIT_KINDS.forEach((kind, i) => {
      const a = -span / 2 + (span * i) / (CIRCUIT_KINDS.length - 1);
      const holder = new THREE.Group();
      holder.position.set(Math.sin(a) * BUTTON_ARC.radius, TABLE_TOP_Y, TABLE_Z + Math.cos(a) * BUTTON_ARC.radius);
      holder.rotation.y = a;
      this.group.add(holder);
      this.holders.push(holder);
      holder.updateMatrix();
      m.copy(holder.matrix);
      this.bases.setMatrixAt(i, m);
      this.bases.setColorAt(i, IDLE);
      const cap = new THREE.Mesh(buildButtonCap(0, kind), this.capMat);
      cap.position.y = BUTTON_BASE_H;
      cap.castShadow = naive;
      holder.add(cap);
      this.caps.push(cap);
      const label = makeText(LABELS[kind], { size: 0.02, bold: true, color: 0xdfe8f2 });
      label.position.set(Math.sin(a) * (BUTTON_ARC.radius + 0.058), TABLE_TOP_Y + 0.002, TABLE_Z + Math.cos(a) * (BUTTON_ARC.radius + 0.058));
      label.rotation.set(-Math.PI / 2 + 0.35, 0, 0, 'YXZ');
      label.rotation.y = a;
      texts.add(label);

      interaction.add({
        name: `button-${kind}`,
        test: boxTest(holder, new THREE.Box3(new THREE.Vector3(-0.04, 0, -0.04), new THREE.Vector3(0.04, 0.032, 0.04))),
        hover: (on) => setGroupGlow(this.capMat, capGroup(kind), on ? 3.5 : 1),
        press: () => {
          this.held[i] = 1;
          this.net.run(kind);
        },
        release: () => {
          this.held[i] = 0;
        },
      });
    });
    this.bases.count = 5;
    this.bases.commit();
  }

  update(dt: number): void {
    for (let i = 0; i < 5; i++) {
      const target = this.held[i] ? 1 : 0;
      const v = this.press[i];
      if (v !== target) {
        this.press[i] = target > v ? Math.min(1, v + dt / 0.06) : Math.max(0, v - dt / 0.15);
        this.caps[i].position.y = BUTTON_BASE_H - BUTTON_TRAVEL * this.press[i];
      }
    }
    if (this.store.rev.run !== this.runRev) {
      this.runRev = this.store.rev.run;
      const run = this.store.run;
      CIRCUIT_KINDS.forEach((kind, i) => {
        const on = run && run.template === kind;
        this.bases.setColorAt(i, on ? (run.done ? DONE : RUNNING) : IDLE);
      });
      this.bases.commit();
    }
  }
}
