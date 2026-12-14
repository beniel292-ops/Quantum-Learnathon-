// assets.html: shows every model at lod0, lod1 and lod2 side by side, loaded from
// the exported GLB files in public/models (falls back to building it live if the
// GLB is missing). Instanced assets are shown with a sample tint so the tinted
// parts are visible.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { ASSETS, type AssetEntry } from './models/index';
import { LODS, triCount, type Lod } from './models/kit';
import { createAssetMaterial } from './models/material';

const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
document.getElementById('app')!.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b0f16);
scene.add(new THREE.AmbientLight(0xffffff, 0.55));
const sun = new THREE.DirectionalLight(0xffffff, 1.6);
sun.position.set(1, 3, 2);
scene.add(sun);

const camera = new THREE.PerspectiveCamera(35, innerWidth / innerHeight, 0.001, 50);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;

const mat = createAssetMaterial();
const arcMat = createAssetMaterial({ arc: true });
const loader = new GLTFLoader();
const SAMPLE_TINT = new THREE.Color(0x5ad2ff);

const select = document.getElementById('asset') as HTMLSelectElement;
const info = document.getElementById('info')!;
const source = document.getElementById('source')!;
const spin = document.getElementById('spin') as HTMLInputElement;
for (const a of ASSETS) {
  const o = document.createElement('option');
  o.value = a.id;
  o.textContent = a.label;
  select.appendChild(o);
}

let stage = new THREE.Group();
scene.add(stage);
const labels: Array<{ el: HTMLDivElement; pos: THREE.Vector3 }> = [];

function clearStage(): void {
  scene.remove(stage);
  stage.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).geometry.dispose();
  });
  stage = new THREE.Group();
  scene.add(stage);
  for (const l of labels) l.el.remove();
  labels.length = 0;
}

function addLabel(text: string, pos: THREE.Vector3): void {
  const el = document.createElement('div');
  el.className = 'label';
  el.textContent = text;
  document.body.appendChild(el);
  labels.push({ el, pos });
}

/** GLTFLoader names custom attributes "_mask" / "_arct"; restore the names the material reads. */
function fixAttributes(g: THREE.BufferGeometry): void {
  const rename = (from: string, to: string) => {
    const a = g.getAttribute(from);
    if (a) {
      g.setAttribute(to, a);
      g.deleteAttribute(from);
    }
  };
  rename('_mask', 'mask');
  rename('_arct', 'arcT');
}

function meshFor(entry: AssetEntry, g: THREE.BufferGeometry): THREE.Mesh {
  if (entry.arc) {
    const n = g.attributes.position.count;
    g.setAttribute('aHeight', new THREE.BufferAttribute(new Float32Array(n).fill(0.25), 1));
    const m = new THREE.InstancedMesh(g, arcMat, 1);
    m.setMatrixAt(0, new THREE.Matrix4().makeScale(0.15, 1, 1));
    m.setColorAt(0, SAMPLE_TINT);
    return m;
  }
  if (entry.instanced) {
    const m = new THREE.InstancedMesh(g, mat, 1);
    m.setMatrixAt(0, new THREE.Matrix4());
    m.setColorAt(0, SAMPLE_TINT);
    return m;
  }
  return new THREE.Mesh(g, mat);
}

async function loadLod(entry: AssetEntry, lod: Lod): Promise<{ group: THREE.Group; tris: number; from: string }> {
  const group = new THREE.Group();
  let tris = 0;
  try {
    const gltf = await loader.loadAsync(`${import.meta.env.BASE_URL}models/${entry.id}_lod${lod}.glb`);
    gltf.scene.traverse((o) => {
      const src = o as THREE.Mesh;
      if (!src.isMesh) return;
      fixAttributes(src.geometry);
      const m = meshFor(entry, src.geometry);
      m.position.copy(src.getWorldPosition(new THREE.Vector3()));
      m.name = src.name;
      group.add(m);
      tris += triCount(src.geometry);
    });
    return { group, tris, from: 'GLB' };
  } catch {
    for (const n of entry.build(lod).nodes) {
      const m = meshFor(entry, n.geometry);
      m.position.set(...n.position);
      group.add(m);
      tris += triCount(n.geometry);
    }
    return { group, tris, from: 'live build (GLB missing: run npm run assets)' };
  }
}

function sizeOf(o: THREE.Object3D): { center: THREE.Vector3; radius: number } {
  const box = new THREE.Box3().setFromObject(o);
  if (o.children.some((c) => (c as THREE.Mesh).isMesh && (c as THREE.Mesh).name === 'arc')) box.expandByPoint(new THREE.Vector3(0, 0.3, 0));
  const s = box.getBoundingSphere(new THREE.Sphere());
  return { center: s.center, radius: Math.max(s.radius, 0.01) };
}

async function showAsset(id: string): Promise<void> {
  clearStage();
  const entry = ASSETS.find((a) => a.id === id)!;
  const results = await Promise.all(LODS.map((l) => loadLod(entry, l)));
  const { radius } = sizeOf(results[0].group);
  const gap = radius * 2.4;
  results.forEach((r, i) => {
    const holder = new THREE.Group();
    const { center } = sizeOf(r.group);
    r.group.position.sub(center);
    holder.add(r.group);
    holder.position.set((i - 1) * gap, 0, 0);
    holder.userData.spin = true;
    stage.add(holder);
    addLabel(`lod${i} · ${r.tris.toLocaleString()} tris`, new THREE.Vector3((i - 1) * gap, -radius * 1.15, 0));
  });
  camera.position.set(0, radius * 3.4, radius * 6.6);
  controls.target.set(0, 0, 0);
  source.textContent = `source: ${results[0].from}`;
  info.textContent =
    `${entry.label}\n` +
    `lod0 ${results[0].tris} · lod1 ${results[1].tris} · lod2 ${results[2].tris} triangles\n` +
    `nodes: ${results[0].group.children.map((c) => c.name).join(', ')}\n` +
    `bounding radius ${radius.toFixed(3)} m (real-world scale)`;
}

async function showSheet(): Promise<void> {
  clearStage();
  const cols = 6;
  const cell = 1;
  let total = 0;
  const loaded = await Promise.all(ASSETS.map((a) => loadLod(a, 0)));
  loaded.forEach((r, i) => {
    const { center, radius } = sizeOf(r.group);
    const holder = new THREE.Group();
    r.group.position.sub(center);
    holder.add(r.group);
    holder.scale.setScalar((cell * 0.42) / radius);
    const x = (i % cols) - (cols - 1) / 2;
    const y = -Math.floor(i / cols) + 1;
    holder.position.set(x * cell, y * cell, 0);
    holder.rotation.x = 0.45;
    holder.userData.spin = true;
    stage.add(holder);
    addLabel(`${ASSETS[i].label}\n${r.tris.toLocaleString()} tris`, new THREE.Vector3(x * cell, y * cell - 0.5, 0));
    total += r.tris;
  });
  camera.position.set(0, 0, 6.2);
  controls.target.set(0, 0, 0);
  info.textContent = `Contact sheet, lod0, each model scaled to fit its cell.\nSum of one of each: ${total.toLocaleString()} triangles`;
  source.textContent = `source: ${loaded[0].from}`;
}

select.addEventListener('change', () => void showAsset(select.value));
document.getElementById('sheet')!.addEventListener('click', () => void showSheet());

const params = new URLSearchParams(location.search);
if (params.has('sheet')) void showSheet();
else {
  const id = params.get('asset');
  if (id && ASSETS.some((a) => a.id === id)) select.value = id;
  void showAsset(select.value);
}
if (params.has('nospin')) spin.checked = false;

const v = new THREE.Vector3();
renderer.setAnimationLoop((t) => {
  if (spin.checked) for (const c of stage.children) if (c.userData.spin) c.rotation.y = t * 0.0004;
  controls.update();
  renderer.render(scene, camera);
  for (const l of labels) {
    v.copy(l.pos).project(camera);
    l.el.style.left = `${(v.x * 0.5 + 0.5) * innerWidth}px`;
    l.el.style.top = `${(-v.y * 0.5 + 0.5) * innerHeight}px`;
    l.el.style.whiteSpace = 'pre';
  }
});

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});
