// Dev only (?emulate=1): Meta's WebXR emulator (iwer, a local npm package, no network)
// stands in for a Quest 3 with tracked hands, so hand input can be tested on the laptop.
// ?demo=hands runs a scripted walk-through (about 30 s, every head and hand move eased):
// city, far pinch on a link, pinch-and-hold on the slider, point-and-poke on Cut, the
// re-route on the scoreboard and billboard, then the performance overlay switched to
// naive and back. ?record=1 records the canvas (60 fps webm) to media/ through the dev
// server.
// Nothing here is loaded by the headset app (it is a dynamic import behind ?emulate=1).
import * as THREE from 'three';
import { XRDevice, metaQuest3 } from 'iwer';
import type { App } from '../app';
import { SWITCH_Y } from '../perf/overlay';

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
  overlay: { group: THREE.Object3D };
}

class Recorder {
  private rec?: MediaRecorder;
  private chunks: Blob[] = [];
  constructor(private canvas: HTMLCanvasElement) {}
  start(): void {
    const stream = this.canvas.captureStream(60);
    const type = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t)) ?? '';
    this.rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 14_000_000 });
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

const HEAD = new THREE.Vector3(0, 1.62, 0.08);
const EASE = 'minimum-jerk';

export async function runHandDemo(app: App, d: XRDevice, record: boolean): Promise<void> {
  const r = d.remote!;
  const call = (m: string, p: Record<string, unknown> = {}) => r.dispatch(m, p);
  /** Start a move and carry on: moves overlap, timing is set by the waits. */
  const go = (m: string, p: Record<string, unknown>) => {
    call(m, p).catch((e: unknown) => console.error('[demo]', m, e));
  };
  const a = app as unknown as Internals;
  const say = (t: string) => a.store.setMessage(t, 'info');
  const look = (target: THREE.Vector3, s: number) =>
    go('animate_to', { device: 'headset', position: v(HEAD), orientation: aim(HEAD, target), duration: s, easing: EASE });
  const ray = (hand: 'hand-left' | 'hand-right', from: THREE.Vector3, to: THREE.Vector3, s: number) =>
    go('animate_to', { device: hand, position: v(from), orientation: aim(from, to), anchor: 'target-ray', duration: s, easing: EASE });
  const rest = (hand: 'hand-left' | 'hand-right', s: number) =>
    go('animate_to', { device: hand, position: hand === 'hand-left' ? { x: -0.3, y: 0.82, z: -0.05 } : { x: 0.3, y: 0.82, z: -0.05 }, orientation: 'auto', duration: s, easing: EASE });
  const pinch = async (hand: 'hand-left' | 'hand-right', holdMs = 220) => {
    go('set_select_value', { device: hand, value: 1, duration: 0.15 });
    await wait(150 + holdMs);
    go('set_select_value', { device: hand, value: 0, duration: 0.15 });
    await wait(180);
  };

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

  // Setup, not recorded: enter VR, look out over the city, hands down.
  for (let i = 0; i < 50 && !d.sessionOffered; i++) await wait(100);
  await call('accept_session');
  await wait(1200);
  // A flat video needs a narrower view than the headset's (vertical degrees).
  await call('set_device_state', { state: { fov: 56 } });
  const CITY = new THREE.Vector3(0, 2.3, -6);
  const TABLE = new THREE.Vector3(0, 1.0, -0.72);
  await call('set_transform', { device: 'headset', position: v(HEAD), orientation: aim(HEAD, CITY) });
  await call('set_transform', { device: 'hand-left', position: { x: -0.3, y: 0.82, z: -0.05 }, orientation: 'auto' });
  await call('set_transform', { device: 'hand-right', position: { x: 0.3, y: 0.82, z: -0.05 }, orientation: 'auto' });
  for (let i = 0; i < 100 && !a.net.mock?.waitingFor; i++) await wait(200);
  await wait(1500); // let the meter and the city settle

  const rec = record ? new Recorder(app.renderer.domElement) : null;
  rec?.start();
  say('Q-Forge XR · hand tracking (Quest 3, emulated on a laptop)');
  await wait(1200);

  // 1. Down to the chip; the right hand comes up and aims at link 0-1. Pinch: link menu.
  const la = new THREE.Vector3();
  const lb = new THREE.Vector3();
  a.board.linkWorld(a.board.linkIndexOf(0, 1), la, lb);
  const link = la.add(lb).multiplyScalar(0.5);
  const right = new THREE.Vector3(0.19, 1.14, -0.1);
  look(TABLE, 1.5);
  await wait(400);
  ray('hand-right', right, link, 1.2);
  await wait(1300);
  say('Pinch a link to open its menu');
  await wait(300);
  await pinch('hand-right');
  await wait(450);

  // 2. Pinch and hold the slider knob, drag it, let go.
  a.menu.group.updateMatrixWorld(true);
  const knob = a.menu.nodes.knob.getWorldPosition(new THREE.Vector3());
  const track = a.menu.nodes.track.getWorldPosition(new THREE.Vector3());
  const along = new THREE.Vector3(1, 0, 0).transformDirection(a.menu.group.matrixWorld);
  say('Pinch and hold to drag the error slider');
  ray('hand-right', right, knob, 0.7);
  await wait(750);
  go('set_select_value', { device: 'hand-right', value: 1, duration: 0.15 });
  await wait(250);
  ray('hand-right', right, track.clone().addScaledVector(along, 0.09), 1.0);
  await wait(1050);
  go('set_select_value', { device: 'hand-right', value: 0, duration: 0.15 });
  await wait(350);

  // 3. Point and poke Cut with the index fingertip.
  say('Point and touch Cut');
  const cut = a.menu.nodes.cut.getWorldPosition(new THREE.Vector3());
  const into = cut.clone().sub(HEAD).normalize();
  const near = cut.clone().addScaledVector(into, -0.1);
  const pose = { fingers: { x: into.x, y: into.y, z: into.z }, palm: { x: 0, y: -1, z: 0 } };
  go('set_hand_pose', { device: 'hand-right', poseId: 'point', duration: 0.3 });
  go('animate_to', { device: 'hand-right', position: v(near), orientation: pose, anchor: 'index-tip', duration: 0.8, easing: EASE });
  await wait(850);
  go('animate_to', { device: 'hand-right', position: v(cut.clone().addScaledVector(into, 0.008)), orientation: pose, anchor: 'index-tip', duration: 0.35, easing: EASE });
  await wait(500);
  go('animate_to', { device: 'hand-right', position: v(near), orientation: pose, anchor: 'index-tip', duration: 0.3, easing: EASE });
  await wait(300);
  go('set_hand_pose', { device: 'hand-right', poseId: 'default', duration: 0.3 });
  rest('hand-right', 0.7);

  // 4. The re-route: scoreboard, then the billboard over the street.
  say('Re-routing around the cut link');
  look(new THREE.Vector3(0.62, 1.2, -0.62), 1.3);
  await wait(2900);
  look(new THREE.Vector3(0, 7.6, -6), 1.5);
  await wait(2700);

  // 5. Performance overlay: far pinch on its switch, naive and back to optimized.
  const sw = a.overlay.group.localToWorld(new THREE.Vector3(0, SWITCH_Y, 0.008));
  const left = new THREE.Vector3(-0.2, 1.16, -0.1);
  look(new THREE.Vector3(-0.6, 1.5, -0.62), 1.5);
  await wait(500);
  ray('hand-left', left, sw, 1.0);
  await wait(1300);
  say('Live performance overlay: optimized vs naive');
  await pinch('hand-left');
  await wait(2400);
  await pinch('hand-left');
  await wait(1600);

  // 6. Back to the chip with the city behind it.
  rest('hand-left', 0.8);
  look(new THREE.Vector3(0, 1.3, -1.6), 1.5);
  await wait(2000);
  await rec?.stop('demo.webm');
  say('Demo finished.');
  (window as unknown as { demoDone: boolean }).demoDone = true;
}
