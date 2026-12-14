// Rebuild every model: runs the procedural builders in src/models for each detail
// level, exports GLB files to public/models, and prints a triangle count per asset
// plus the lod0 budget for the full visible scene.
//
//   npm run assets
//
// The app builds the same geometry in the browser from the same builders (no
// download, no loader); these GLB files are the reviewable, portable copies used
// by assets.html.
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ASSETS } from '../src/models/index';
import { LODS, triCount, type Lod } from '../src/models/kit';
import { buildingsPlan, carsPlan, lampsPlan } from '../src/city/plan';

// GLTFExporter uses FileReader, which Node does not have.
class NodeFileReader {
  result: ArrayBuffer | string | null = null;
  onloadend: (() => void) | null = null;
  readAsArrayBuffer(blob: Blob): void {
    void blob.arrayBuffer().then((buf) => {
      this.result = buf;
      this.onloadend?.();
    });
  }
  readAsDataURL(blob: Blob): void {
    void blob.arrayBuffer().then((buf) => {
      this.result = `data:${blob.type || 'application/octet-stream'};base64,${Buffer.from(buf).toString('base64')}`;
      this.onloadend?.();
    });
  }
}
(globalThis as unknown as { FileReader: unknown }).FileReader = NodeFileReader;

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'public', 'models');
mkdirSync(outDir, { recursive: true });

const exporter = new GLTFExporter();
const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.08 });

function exportGlb(scene: THREE.Object3D): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    exporter.parse(scene, (r) => resolve(r as ArrayBuffer), reject, { binary: true });
  });
}

interface Row { id: string; label: string; tris: Record<Lod, number>; nodes: string[]; bytes: Record<Lod, number> }
const rows: Row[] = [];

for (const a of ASSETS) {
  const row: Row = { id: a.id, label: a.label, tris: { 0: 0, 1: 0, 2: 0 }, nodes: [], bytes: { 0: 0, 1: 0, 2: 0 } };
  for (const lod of LODS) {
    const built = a.build(lod);
    const group = new THREE.Group();
    group.name = `${a.id}_lod${lod}`;
    for (const n of built.nodes) {
      const mesh = new THREE.Mesh(n.geometry, material);
      mesh.name = n.name;
      mesh.position.set(...n.position);
      group.add(mesh);
      row.tris[lod] += triCount(n.geometry);
    }
    row.nodes = built.nodes.map((n) => n.name);
    const glb = await exportGlb(group);
    writeFileSync(join(outDir, `${a.id}_lod${lod}.glb`), Buffer.from(glb));
    row.bytes[lod] = glb.byteLength;
    for (const n of built.nodes) n.geometry.dispose();
  }
  rows.push(row);
}

const pad = (s: string | number, n: number) => String(s).padStart(n);
console.log('\nAsset                          lod0     lod1    lod2   nodes');
console.log('-------------------------------------------------------------------');
for (const r of rows) {
  console.log(`${r.label.padEnd(28)} ${pad(r.tris[0], 7)} ${pad(r.tris[1], 8)} ${pad(r.tris[2], 7)}   ${r.nodes.join(', ')}`);
}

// Full visible scene at lod0: how many of each asset the app shows at once (worst case).
const COUNTS: Record<string, number> = {
  table: 1, board: 1, qubit: 7, link: 6, brokenLink: 1, arc: 40, token: 6,
  scoreboard: 1, explain: 1, pill: 8, controls: 1, perfPanel: 1, perfBar: 61, menu: 1, ring: 1, controller: 2, handBone: 54,
  'button-ghz': 1, 'button-qft': 1, 'button-qaoa': 1, 'button-bv': 1, 'button-optimal': 1,
};
let workspace = 0;
for (const r of rows) workspace += (COUNTS[r.id] ?? 0) * r.tris[0];

// The city as it is drawn: each building, lamp and car at the LOD fixed by its distance
// (the user never moves, so these never change), plus the rooftop, billboard, sky and ground.
const tri = (id: string, lod: Lod) => rows.find((r) => r.id === id)!.tris[lod];
let city = tri('rooftop', 1) + tri('billboard', 1) + 960 + 2;
const plan = buildingsPlan();
for (const b of plan) city += tri(b.arch, b.lod);
const lamps = lampsPlan();
for (const l of lamps) city += tri('streetlight', l.lod);
const cars = carsPlan();
city += cars.length * tri('car', 1);
const total = workspace + city;
console.log('-------------------------------------------------------------------');
console.log(`Workspace at lod0 (counts: ${JSON.stringify(COUNTS)}):`);
console.log(`  ${workspace} triangles`);
console.log(`City as drawn (${plan.length} buildings, ${lamps.length} lamps, ${cars.length} cars, rooftop, billboard, sky, ground):`);
console.log(`  ${city} triangles`);
console.log(`Visible scene: ${total} triangles (budget 150000, text not included)\n`);

writeFileSync(join(outDir, 'manifest.json'), JSON.stringify({ generated: new Date().toISOString(), sceneTriangles: total, workspaceLod0Triangles: workspace, cityTriangles: city, sceneCounts: COUNTS, assets: rows }, null, 2));
