// Link menu: opens over the selected link (or qubit). Cut, Restore and Set error
// change the twin locally on the next frame, then send cmd.twin_edit; if the backend
// answers with error, the store rolls the change back and shows a short message.
import * as THREE from 'three';
import type { Text } from 'troika-three-text';
import { KNOB_GROUP, MENU_BUTTONS, MENU_SIZE, MENU_TRACK_W, buildLinkMenu } from '../models/menu';
import { PANEL_TEXT_Z } from '../models/panels';
import { setGroupGlow } from '../models/material';
import type { SceneStore } from '../store/store';
import type { NetManager } from '../net/manager';
import type { BoardView } from '../views/board';
import type { TwinEdit } from '../protocol/types';
import { makeText, makeTextGroup, setText } from '../text';
import { assetNodes, material, pct } from '../views/common';
import { localPlaneHit, rectTest, type Interaction } from './interaction';

type Sel = { kind: 'link' | 'qubit'; index: number } | null;

// Slider ranges (log scale) for cx_err and readout_err.
const RANGE = { link: [0.001, 0.05], qubit: [0.005, 0.2] } as const;

export class LinkMenu {
  readonly group = new THREE.Group();
  private nodes: Record<string, THREE.Mesh>;
  private mat = material('link-menu', { roughness: 0.45 });
  private title: Text;
  private info: Text;
  private valueText: Text;
  private btnText: Record<string, Text> = {};
  private sel: Sel = null;
  private slider = 0.5;
  private dragging = false;
  private rev = -1;
  private pressT: Record<string, number> = { cut: 0, restore: 0, set: 0 };
  private local = new THREE.Vector3();

  constructor(private store: SceneStore, private net: NetManager, private board: BoardView, interaction: Interaction, naive: boolean) {
    this.group.name = 'link-menu';
    this.group.visible = false;
    this.nodes = assetNodes(buildLinkMenu(0), this.mat, naive);
    for (const n of Object.values(this.nodes)) this.group.add(n);
    this.mat.userData.tint.value.set(0xffc24b); // knob colour
    const texts = makeTextGroup(!naive);
    texts.position.z = PANEL_TEXT_Z + 0.01;
    this.group.add(texts);
    const { w, h } = MENU_SIZE;
    this.title = makeText('', { size: 0.022, bold: true, anchorX: 'left' });
    this.title.position.set(-w / 2 + 0.022, h / 2 - 0.03, 0);
    this.info = makeText('', { size: 0.016, color: 0xa9b8c9, anchorX: 'left' });
    this.info.position.set(-w / 2 + 0.022, h / 2 - 0.058, 0);
    this.valueText = makeText('', { size: 0.016, color: 0xffd98a });
    this.valueText.position.set(0, -h / 2 + 0.022, 0);
    texts.add(this.title, this.info, this.valueText);
    const names: Record<string, string> = { cut: 'Cut', restore: 'Restore', set: 'Set error' };
    for (const b of MENU_BUTTONS) {
      const t = makeText(names[b.name], { size: 0.015, bold: true, color: 0x10161d });
      const node = this.nodes[b.name];
      t.position.set(node.position.x, node.position.y, 0.006);
      this.btnText[b.name] = t;
      texts.add(t);
    }

    const visible = () => this.group.visible;
    // The panel itself swallows presses so they do not close the menu.
    interaction.add({ name: 'menu-panel', test: rectTest(this.nodes.panel, -w / 2, w / 2, -h / 2, h / 2, visible) });
    for (const b of MENU_BUTTONS) {
      const node = this.nodes[b.name];
      interaction.add({
        name: `menu-${b.name}`,
        test: rectTest(node, -0.037, 0.037, -0.018, 0.018, () => visible() && this.allowed(b.name)),
        hover: (on) => setGroupGlow(this.mat, b.group, on ? 3.5 : 1),
        press: () => {
          this.pressT[b.name] = 1;
          this.apply(b.name as 'cut' | 'restore' | 'set');
        },
      });
    }
    const track = this.nodes.track;
    interaction.add({
      name: 'menu-slider',
      test: rectTest(track, -MENU_TRACK_W / 2 - 0.018, MENU_TRACK_W / 2 + 0.018, -0.02, 0.02, visible),
      hover: (on) => setGroupGlow(this.mat, KNOB_GROUP, on ? 2.5 : 1),
      press: () => {
        this.dragging = true;
      },
      drag: (p) => {
        if (localPlaneHit(track, p.ray, this.local)) {
          this.slider = THREE.MathUtils.clamp(this.local.x / MENU_TRACK_W + 0.5, 0, 1);
          this.placeKnob();
        }
      },
      release: () => {
        if (this.dragging) this.apply('set');
        this.dragging = false;
      },
    });
  }

  get isOpen(): boolean {
    return this.sel !== null;
  }

  /** Select a link or qubit; selecting the same one again closes the menu. */
  toggle(kind: 'link' | 'qubit', index: number): void {
    if (this.sel && this.sel.kind === kind && this.sel.index === index) {
      this.close();
      return;
    }
    this.sel = { kind, index };
    this.board.selectedLink = kind === 'link' ? index : -1;
    this.board.selectedQubit = kind === 'qubit' ? index : -1;
    this.place();
    this.slider = this.sliderFromValue(this.currentValue());
    this.placeKnob();
    this.rev = -1;
    this.group.visible = true;
  }

  close(): void {
    this.sel = null;
    this.board.selectedLink = -1;
    this.board.selectedQubit = -1;
    this.group.visible = false;
  }

  private range(): readonly [number, number] {
    return this.sel?.kind === 'qubit' ? RANGE.qubit : RANGE.link;
  }

  private sliderValue(): number {
    const [lo, hi] = this.range();
    return lo * Math.pow(hi / lo, this.slider);
  }

  private sliderFromValue(v: number | undefined): number {
    const [lo, hi] = this.range();
    if (v === undefined || !(v > 0)) return 0.5;
    return THREE.MathUtils.clamp(Math.log(v / lo) / Math.log(hi / lo), 0, 1);
  }

  private currentValue(): number | undefined {
    const t = this.store.view;
    if (!t || !this.sel) return undefined;
    return this.sel.kind === 'link' ? t.links[this.sel.index]?.cx_err : t.qubits[this.sel.index]?.readout_err;
  }

  private allowed(name: string): boolean {
    const t = this.store.view;
    if (!t || !this.sel) return false;
    if (this.sel.kind === 'qubit') return name === 'set';
    const link = t.links[this.sel.index];
    if (!link) return false;
    if (name === 'cut') return link.up;
    if (name === 'restore') return !link.up;
    return true;
  }

  private place(): void {
    const v = this.local;
    if (!this.sel) return;
    if (this.sel.kind === 'qubit') {
      this.board.qubitWorld(this.sel.index, v);
    } else {
      const a = new THREE.Vector3();
      const b = new THREE.Vector3();
      this.board.linkWorld(this.sel.index, a, b);
      v.copy(a).add(b).multiplyScalar(0.5);
    }
    // Float above the target, a little toward the user, facing the user.
    this.group.position.set(v.x, v.y + 0.2, v.z + 0.06);
    this.group.rotation.set(-0.35, Math.atan2(-this.group.position.x, -this.group.position.z), 0, 'YXZ');
  }

  private placeKnob(): void {
    this.nodes.knob.position.x = (this.slider - 0.5) * MENU_TRACK_W;
    setText(this.valueText, `Error: ${pct(this.sliderValue(), 2)}  (drag, release to apply)`);
  }

  private target(): TwinEdit['target'] | undefined {
    const t = this.store.view;
    if (!t || !this.sel) return undefined;
    if (this.sel.kind === 'qubit') {
      const q = t.qubits[this.sel.index];
      return q ? { qubit: q.id } : undefined;
    }
    const l = t.links[this.sel.index];
    return l ? { a: l.a, b: l.b } : undefined;
  }

  private apply(action: 'cut' | 'restore' | 'set'): void {
    if (!this.allowed(action)) return;
    const target = this.target();
    if (!target) return;
    if (action === 'cut') this.net.edit({ op: 'cut_link', target });
    else if (action === 'restore') this.net.edit({ op: 'restore', target });
    else this.net.edit({ op: this.sel!.kind === 'qubit' ? 'set_qubit_err' : 'set_link_err', target, value: Number(this.sliderValue().toPrecision(3)) });
  }

  update(dt: number): void {
    if (!this.sel) return;
    for (const b of MENU_BUTTONS) {
      const node = this.nodes[b.name];
      if (this.pressT[b.name] > 0) this.pressT[b.name] = Math.max(0, this.pressT[b.name] - dt / 0.18);
      node.position.z = 0.004 - 0.004 * this.pressT[b.name];
      const ok = this.allowed(b.name);
      node.scale.setScalar(ok ? 1 : 0.92);
      this.btnText[b.name].visible = ok;
      if (!ok) setGroupGlow(this.mat, b.group, 0.05);
      else if (this.mat.userData.groupGlow.value[b.group] < 0.5) setGroupGlow(this.mat, b.group, 1);
    }
    if (this.store.rev.twin === this.rev) return;
    this.rev = this.store.rev.twin;
    const t = this.store.view;
    if (!t) return this.close();
    if (this.sel.kind === 'link') {
      const l = t.links[this.sel.index];
      if (!l) return this.close();
      setText(this.title, `Link ${l.a}-${l.b}`);
      setText(this.info, `${l.up ? 'up' : 'CUT'} · CX error ${pct(l.cx_err)} · CX ${l.cx_ns ?? '—'} ns`);
    } else {
      const q = t.qubits[this.sel.index];
      if (!q) return this.close();
      setText(this.title, `Qubit ${q.id}`);
      setText(this.info, `T1 ${q.t1_us !== undefined ? q.t1_us.toFixed(1) : '—'} us · readout error ${pct(q.readout_err)}`);
    }
    if (!this.dragging) {
      this.slider = this.sliderFromValue(this.currentValue());
      this.placeKnob();
    }
  }
}
