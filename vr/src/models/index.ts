// Registry of every asset, used by the app, the assets.html viewer and the GLB export.
import { type AssetBuild, type Lod } from './kit';
import { buildTable } from './table';
import { buildBoard, type BoardLayout } from './board';
import { buildQubit } from './qubit';
import { buildBrokenLink, buildLink } from './link';
import { buildArc, buildToken } from './route';
import { EXPLAIN_SIZE, SCOREBOARD_SIZE, buildBar, buildPanel, buildPill } from './panels';
import { single } from './kit';
import { CIRCUIT_KINDS, buildCircuitButton } from './buttons';
import { buildLinkMenu } from './menu';
import { buildRing } from './ring';
import { buildController, buildHand } from './controller';
import { BILLBOARD, BILLBOARD_LEGS, CONTROLS, PERF_PANEL, QUBIT_SPACING } from '../layout';
import { buildBillboardFrame, buildCar, buildOctagon, buildPlain, buildRooftop, buildSlab, buildStreetlight, buildTower } from '../city/models';

export interface AssetEntry {
  id: string;
  label: string;
  build: (lod: Lod) => AssetBuild;
  /** Instanced assets keep tinted parts white/grey and are drawn with setColorAt. */
  instanced?: boolean;
  arc?: boolean;
}

/** Board layout from twin grid positions: pos [x, y] -> [x, z] metres, centred. */
export function boardLayout(qubits: Array<{ pos: [number, number] }>, links: Array<{ a: number; b: number }>, ids: number[]): BoardLayout {
  if (qubits.length === 0) return { qubits: [], links: [] };
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const q of qubits) {
    minX = Math.min(minX, q.pos[0]); maxX = Math.max(maxX, q.pos[0]);
    minY = Math.min(minY, q.pos[1]); maxY = Math.max(maxY, q.pos[1]);
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const index = new Map(ids.map((id, i) => [id, i] as const));
  return {
    qubits: qubits.map((q) => [(q.pos[0] - cx) * QUBIT_SPACING, (q.pos[1] - cy) * QUBIT_SPACING]),
    links: links
      .map((l) => [index.get(l.a), index.get(l.b)] as const)
      .filter((p): p is readonly [number, number] => p[0] !== undefined && p[1] !== undefined)
      .map(([a, b]) => [a, b]),
  };
}

/** The placeholder H-shaped chip, used by the viewer and the GLB export. */
export const H7_LAYOUT = boardLayout(
  [[0, 0], [1, 0], [2, 0], [1, 1], [0, 2], [1, 2], [2, 2]].map((p) => ({ pos: p as [number, number] })),
  [[0, 1], [1, 2], [1, 3], [3, 5], [4, 5], [5, 6]].map(([a, b]) => ({ a, b })),
  [0, 1, 2, 3, 4, 5, 6],
);

const BUTTON_LABEL: Record<string, string> = {
  ghz: 'GHZ-5',
  qft: 'QFT',
  qaoa: 'QAOA',
  bv: 'Bernstein-Vazirani',
  optimal: 'Known-optimal test',
};

export const ASSETS: AssetEntry[] = [
  { id: 'table', label: 'Table', build: buildTable },
  { id: 'board', label: 'Chip board (H7 layout)', build: (l) => buildBoard(l, H7_LAYOUT) },
  { id: 'qubit', label: 'Qubit', build: buildQubit, instanced: true },
  { id: 'link', label: 'Link', build: (l) => buildLink(l), instanced: true },
  { id: 'brokenLink', label: 'Broken link', build: (l) => buildBrokenLink(l), instanced: true },
  { id: 'arc', label: 'Route arc', build: buildArc, instanced: true, arc: true },
  { id: 'token', label: 'SWAP token', build: buildToken, instanced: true },
  { id: 'scoreboard', label: 'Scoreboard panel', build: (l) => buildPanel(l, SCOREBOARD_SIZE.w, SCOREBOARD_SIZE.h, 'scoreboard') },
  { id: 'explain', label: 'Explanation panel', build: (l) => buildPanel(l, EXPLAIN_SIZE.w, EXPLAIN_SIZE.h, 'explain') },
  { id: 'pill', label: 'Pill (status, controls, overlay switch)', build: buildPill, instanced: true },
  { id: 'controls', label: 'Control panel', build: (l) => buildPanel(l, CONTROLS.w, CONTROLS.h, 'controls') },
  { id: 'perfPanel', label: 'Performance overlay panel', build: (l) => buildPanel(l, PERF_PANEL.w, PERF_PANEL.h, 'perf') },
  { id: 'perfBar', label: 'Overlay graph bar (60)', build: () => single('bar', buildBar()), instanced: true },
  ...CIRCUIT_KINDS.map((k) => ({ id: `button-${k}`, label: `Button: ${BUTTON_LABEL[k]}`, build: (l: Lod) => buildCircuitButton(l, k) })),
  { id: 'menu', label: 'Link menu', build: buildLinkMenu },
  { id: 'ring', label: 'Agent loop ring', build: (l) => buildRing(l) },
  { id: 'controller', label: 'Controller ray', build: buildController },
  { id: 'handBone', label: 'Hand bone (27 per tracked hand)', build: buildHand, instanced: true },
  // City (city/models.ts). Buildings are unit-sized and scaled per instance.
  { id: 'rooftop', label: 'City: our rooftop', build: buildRooftop },
  { id: 'billboard', label: 'City: billboard frame', build: (l) => buildBillboardFrame(l, BILLBOARD.w, BILLBOARD.h, BILLBOARD_LEGS) },
  { id: 'tower', label: 'City: setback tower (unit)', build: buildTower, instanced: true },
  { id: 'slab', label: 'City: office slab (unit)', build: buildSlab, instanced: true },
  { id: 'octagon', label: 'City: octagonal tower (unit)', build: buildOctagon, instanced: true },
  { id: 'plain', label: 'City: plain block (unit)', build: buildPlain, instanced: true },
  { id: 'streetlight', label: 'City: street lamp', build: buildStreetlight, instanced: true },
  { id: 'car', label: 'City: car', build: buildCar, instanced: true },
];
