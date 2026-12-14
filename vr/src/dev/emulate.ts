// Dev only (?emulate=1): Meta's WebXR emulator (iwer, a local npm package, no network)
// stands in for a Quest 3 with tracked hands, so hand input can be tested on the laptop.
// ?demo=hands runs a scripted walk-through: far pinch on a link, pinch-and-hold on the
// slider, point-and-poke on Cut, then a look at the city. ?record=1 records the canvas
// to media/ (webm) and saves screenshots (png) through the dev server.
// Nothing here is loaded by the headset app (it is a dynamic import behind ?emulate=1).
import * as THREE from 'three';
import { XRDevice, metaQuest3 } from 'iwer';
import type { App } from '../app';

export function installEmulator(): XRDevice {
  const d = new XRDevice(metaQuest3);
  d.installRuntime({ forceInstall: true });
  d.primaryInputMode = 'hand';
  d.stereoEnabled = false;
  d.position.set(0, 1.62, 0.08);
  return d;
}

type Vec = { x: number; y: number; z: number };
const v = (p: THREE.Vector3): Vec => ({ x: p.x, y: p.y, z: p.z });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Quaternion whose -Z points from `from` to `to` (a target-ray orientation). */
function aim(from: THREE.Vector3, to: THREE.Vector3) {
  const m = new THREE.Matrix4().lookAt(from, to, new THREE.Vector3(0, 1, 0));
  const q = new THREE.Quaternion().setFromRotationMatrix(m);
  return { x: q.x, y: q.y, z: q.z, w: q.w };
}

interface Internals {
  store: { setMessage(t: string, k: 'info' | 'error'): void };
  net: { mock?: { waitingFor?: unknown; restart(): void } };
  board: { linkIndexOf(a: number, b: number): number; linkWorld(i: number, a: THREE.Vector3, b: THREE.Vector3): void };
  menu: { group: THREE.Object3D; nodes: Record<string, THREE.Object3D> };
}

class Recorder {
  private rec?: MediaRecorder;
  private chunks: Blob[] = [];
  constructor(private canvas: HTMLCanvasElement) {}
  start(): void {
    const stream = this.canvas.captureStream(30);
    const type = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t)) ?? '';
    this.rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 8_000_000 });
    this.rec.ondataavailable = (e) => {
      if (e.data.size) this.chunks.push(e.data);
    };
    this.rec.start(1000);
  }
  async stop(name: string): Promise<void> {
    const r = this.rec;
    if (!r) return;
    await new Promise<void>((res) => {
      r.onstop = () => res();
      r.stop();
    });
    await save(name, new Blob(this.chunks, { type: 'video/webm' }));
  }
}

async function save(name: string, blob: Blob): Promise<void> {
  await fetch(`/__media/save?name=${encodeURIComponent(name)}`, { method: 'POST', body: blob });
}

/** PNG of the next drawn frame (taken right after render, while the drawing buffer is valid). */
function shot(app: App, name: string): Promise<void> {
  return new Promise((resolve) => {
    app.afterRender = () => {
      app.afterRender = null;
      app.renderer.domElement.toBlob((b) => {
        if (b) void save(name, b).then(resolve);
        else resolve();
      }, 'image/png');
    };
  });
}

export async function runHandDemo(app: App, d: XRDevice, record: boolean): Promise<void> {
  const r = d.remote!;
  const call = (m: string, p: Record<string, unknown> = {}) => r.dispatch(m, p);
  const a = app as unknown as Internals;
  const say = (t: string) => a.store.setMessage(t, 'info');
  // Log of presses with the hand mode at that moment, to check which gesture did what.
  const log: string[] = ((window as unknown as { demoLog: string[] }).demoLog = []);
  const xr = (app as unknown as { xr: { pointers: Array<{ press(): void; hover: unknown }>; hands: Array<{ mode: string }> } }).xr;
  xr.pointers.forEach((ptr, i) => {
    const press = ptr.press.bind(ptr);
    ptr.press = () => {
      log.push(`${i}:${xr.hands[i].mode}:${ptr.hover ? 'target' : 'nothing'}@${Math.round(performance.now())}`);
      press();
    };
  });

  // The VR button offers a session; accept it like a user pressing Enter VR.
  for (let i = 0; i < 50 && !d.sessionOffered; i++) await wait(100);
  await call('accept_session');
  await wait(1500);
  await call('set_transform', { device: 'headset', position: { x: 0, y: 1.62, z: 0.08 } });
  await call('look_at', { device: 'headset', target: { x: 0, y: 1.0, z: -0.75 } });
  await call('set_transform', { device: 'hand-left', position: { x: -0.32, y: 0.95, z: -0.12 }, orientation: 'auto' });
  await call('set_transform', { device: 'hand-right', position: { x: 0.24, y: 1.05, z: -0.15 }, orientation: 'auto' });
  // Wait for the mock replay to pause at the recorded cut.
  for (let i = 0; i < 100 && !a.net.mock?.waitingFor; i++) await wait(200);

  const rec = record ? new Recorder(app.renderer.domElement) : null;
  rec?.start();
  say('Hand tracking: pinch to select, pinch and hold to drag, point to poke.');
  await wait(2500);

  // 1. Far ray + pinch on link 0-1: opens the link menu.
  const la = new THREE.Vector3();
  const lb = new THREE.Vector3();
  a.board.linkWorld(a.board.linkIndexOf(0, 1), la, lb);
  const link = la.clone().add(lb).multiplyScalar(0.5);
  const rayFrom = new THREE.Vector3(0.2, 1.16, -0.1);
  await call('animate_to', { device: 'hand-right', position: v(rayFrom), orientation: aim(rayFrom, link), anchor: 'target-ray', duration: 1.4, easing: 'minimum-jerk' });
  say('Aim the hand ray at a link, then pinch.');
  await wait(1200);
  if (record) await shot(app, 'hands-1-aim.png');
  await call('set_select_value', { device: 'hand-right', value: 1, duration: 0.25 });
  await wait(450);
  await call('set_select_value', { device: 'hand-right', value: 0, duration: 0.25 });
  await wait(1200);

  // 2. Pinch and hold on the slider knob, drag it along the track, let go.
  a.menu.group.updateMatrixWorld(true);
  const knob = a.menu.nodes.knob.getWorldPosition(new THREE.Vector3());
  const track = a.menu.nodes.track.getWorldPosition(new THREE.Vector3());
  const along = new THREE.Vector3(1, 0, 0).transformDirection(a.menu.group.matrixWorld);
  say('Pinch and hold the slider knob, move, then let go.');
  await call('animate_to', { device: 'hand-right', position: v(rayFrom), orientation: aim(rayFrom, knob), anchor: 'target-ray', duration: 1.0, easing: 'minimum-jerk' });
  await wait(600);
  await call('set_select_value', { device: 'hand-right', value: 1, duration: 0.25 });
  await wait(400);
  const end = track.clone().addScaledVector(along, 0.09);
  await call('animate_to', { device: 'hand-right', position: v(rayFrom), orientation: aim(rayFrom, end), anchor: 'target-ray', duration: 1.6, easing: 'minimum-jerk' });
  if (record) await shot(app, 'hands-2-drag.png');
  await wait(300);
  await call('set_select_value', { device: 'hand-right', value: 0, duration: 0.25 });
  await wait(1800);

  // 3. Point and poke the Cut button with the index fingertip.
  say('Point with the index finger and touch Cut.');
  const cut = a.menu.nodes.cut.getWorldPosition(new THREE.Vector3());
  const head = new THREE.Vector3(0, 1.62, 0.08);
  const into = cut.clone().sub(head).normalize();
  const near = cut.clone().addScaledVector(into, -0.12);
  const fingers = { x: into.x, y: into.y, z: into.z };
  const palm = { x: 0, y: -1, z: 0 };
  await call('set_hand_pose', { device: 'hand-right', poseId: 'point', duration: 0.35 });
  await call('animate_to', { device: 'hand-right', position: v(near), orientation: { fingers, palm }, anchor: 'index-tip', duration: 1.4, easing: 'minimum-jerk' });
  await wait(500);
  await call('animate_to', { device: 'hand-right', position: v(cut.clone().addScaledVector(into, 0.008)), orientation: { fingers, palm }, anchor: 'index-tip', duration: 0.6, easing: 'minimum-jerk' });
  if (record) await shot(app, 'hands-3-poke.png');
  await wait(250);
  await call('animate_to', { device: 'hand-right', position: v(near), orientation: { fingers, palm }, anchor: 'index-tip', duration: 0.6, easing: 'minimum-jerk' });
  await call('set_hand_pose', { device: 'hand-right', poseId: 'default', duration: 0.4 });
  await call('animate_to', { device: 'hand-right', position: { x: 0.26, y: 0.98, z: -0.1 }, orientation: 'auto', duration: 1.0 });
  await wait(3500);
  if (record) await shot(app, 'hands-4-rerouted.png');

  // 4. Look up at the billboard and around the city, slowly.
  await call('look_at', { device: 'headset', target: { x: 0, y: 7.7, z: -6 } });
  await wait(2500);
  if (record) await shot(app, 'city-billboard.png');
  await call('look_at', { device: 'headset', target: { x: -5, y: 1.2, z: -5 } });
  await wait(2200);
  await call('look_at', { device: 'headset', target: { x: 0, y: 1.0, z: -0.75 } });
  await wait(1500);
  await rec?.stop('hands-demo.webm');
  say('Demo finished.');
  (window as unknown as { demoDone: boolean }).demoDone = true;
}
