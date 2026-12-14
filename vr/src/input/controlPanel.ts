// Control panel on the left: switch mock/live, optimized/naive rendering, replay the
// recording, and run the scripted performance test. Shows the last perf summary
// computed on this device from its own frame log.
import * as THREE from 'three';
import type { Text } from 'troika-three-text';
import { PANEL_TEXT_Z, PILL_SIZE, buildPanel, buildPill } from '../models/panels';
import { CONTROLS } from '../layout';
import { makeText, makeTextGroup, setText } from '../text';
import { InstanceSet, S, assetMesh, material } from '../views/common';
import { rectTest, type Interaction } from './interaction';

export interface ControlItem {
  label: () => string;
  color: () => number;
  onPress: () => void;
}

const ROW_Y = [0.1, 0.03, -0.04, -0.11];

export class ControlPanel {
  readonly group = new THREE.Group();
  private pills: InstanceSet;
  private labels: Text[] = [];
  private note: Text;
  private hovered = -1;
  private c = new THREE.Color();

  constructor(private items: ControlItem[], interaction: Interaction, naive: boolean) {
    this.group.position.set(CONTROLS.pos[0], CONTROLS.pos[1], CONTROLS.pos[2]);
    this.group.rotation.y = CONTROLS.yaw;
    this.group.add(assetMesh((l) => buildPanel(l, CONTROLS.w, CONTROLS.h, 'controls'), material('controls'), naive));
    this.pills = new InstanceSet(buildPill(0).nodes[0].geometry, items.length, naive, 'control-pills', { roughness: 0.4 });
    this.pills.object.position.z = 0.004;
    this.group.add(this.pills.object);
    const texts = makeTextGroup(!naive);
    texts.position.z = PANEL_TEXT_Z + 0.004;
    this.group.add(texts);
    const title = makeText('Controls', { size: 0.026, bold: true });
    title.position.set(0, CONTROLS.h / 2 - 0.04, 0);
    texts.add(title);
    this.note = makeText('', { size: 0.014, color: 0xa9b8c9, maxWidth: CONTROLS.w - 0.05, anchorY: 'top' });
    this.note.position.set(0, -0.15, 0);
    texts.add(this.note);
    const { m, q, p, s } = S;
    items.forEach((item, i) => {
      p.set(0, ROW_Y[i], 0);
      m.compose(p, q.identity(), s.setScalar(1));
      this.pills.setMatrixAt(i, m);
      const t = makeText(item.label(), { size: 0.02, bold: true, color: 0xffffff });
      t.position.set(0, ROW_Y[i], 0.004);
      this.labels.push(t);
      texts.add(t);
      const hw = PILL_SIZE.w / 2, hh = PILL_SIZE.h / 2;
      const local = new THREE.Object3D();
      local.position.set(0, ROW_Y[i], 0.008);
      this.group.add(local);
      interaction.add({
        name: `control-${i}`,
        test: rectTest(local, -hw, hw, -hh, hh),
        hover: (on) => {
          this.hovered = on ? i : this.hovered === i ? -1 : this.hovered;
          this.refresh();
        },
        press: () => {
          item.onPress();
          this.refresh();
        },
      });
    });
    this.pills.count = items.length;
    this.refresh();
  }

  setNote(text: string): void {
    setText(this.note, text);
  }

  /** Cheap: labels only re-sync when their text changes. */
  refresh(): void {
    this.items.forEach((item, i) => {
      setText(this.labels[i], item.label());
      this.c.set(item.color());
      if (i === this.hovered) this.c.lerp(S.c2.setRGB(1, 1, 1), 0.25);
      this.pills.setColorAt(i, this.c);
    });
    this.pills.commit();
  }
}
