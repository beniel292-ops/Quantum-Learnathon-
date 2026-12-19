// The app: renderer + XR settings, one store, one source (mock or live), the views
// and the input. The scene is rebuilt when switching optimized <-> naive rendering.
// The camera is never moved in VR; on the desktop it is an orbit camera (mirror).
import { BillboardView, CityView } from './city/view';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { SceneStore } from './store/store';
import { NetManager, type NetConfig } from './net/manager';
import { BoardView } from './views/board';
import { RouteView } from './views/route';
import { BannerView, ExplainView, RingView, ScoreboardView, StatusView } from './views/hud';
import type { FrameInfo, RenderMode } from './views/common';
import { Interaction, Pointer } from './input/interaction';
import { BoardTarget } from './input/board';
import { CircuitButtons } from './input/buttons';
import { LinkMenu } from './input/linkMenu';
import { ControlPanel } from './input/controlPanel';
import { XrPointers } from './input/xr';
import { PerfHarness } from './perf/harness';
import { PerfMeter } from './perf/meter';
import { PerfOverlay } from './perf/overlay';
import { TABLE_Z } from './layout';

export interface AppConfig extends NetConfig {
  source: 'mock' | 'live';
  render: RenderMode;
  hz: number | null;
  /** Show the performance overlay (default on). */
  overlay?: boolean;
}

function pickTargetHz(supported: ArrayLike<number>, override: number | null): number | null {
  const wanted = override ?? (/Quest 2/i.test(navigator.userAgent) ? 72 : 90);
  let best: number | null = null;
  for (let i = 0; i < supported.length; i++) {
    const r = supported[i];
    if (r <= wanted && (best === null || r > best)) best = r;
  }
  return best;
}

export class App {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly store = new SceneStore();
  readonly net: NetManager;
  readonly perf: PerfHarness;
  /** Live frame stats for the overlay; kept across render-mode rebuilds. */
  readonly meter = new PerfMeter();
  private showOverlay: boolean;
  private controls: OrbitControls;
  private sun: THREE.DirectionalLight;
  private city!: CityView;
  /** Dev hook (demo recording): runs right after each frame is drawn. */
  afterRender: (() => void) | null = null;
  /** Set by the dev emulator (?emulate=1) so the overlay never labels laptop numbers as headset. */
  emulated = false;
  private billboard!: BillboardView;
  private root = new THREE.Group();
  private xr: XrPointers;
  private mouse = new Pointer('mouse');
  private mouseNdc = new THREE.Vector2(0, 0);
  private mouseInside = false;
  private raycaster = new THREE.Raycaster();
  mode: RenderMode;
  private pendingMode: RenderMode | null = null;
  private xrTargetHz = 0;
  private lastNow = -1;
  private frameInfo: FrameInfo = { dt: 0, now: 0, reach: null };
  private reach = new THREE.Vector3();

  // per-build
  private interaction = new Interaction();
  private board!: BoardView;
  private route!: RouteView;
  private score!: ScoreboardView;
  private explain!: ExplainView;
  private status!: StatusView;
  private ring!: RingView;
  private banner!: BannerView;
  private buttons!: CircuitButtons;
  private menu!: LinkMenu;
  private panel!: ControlPanel;
  private overlay!: PerfOverlay;
  private note = 'Aim at a link and pinch (or pull the trigger) to open its menu.';

  constructor(container: HTMLElement, cfg: AppConfig) {
    const r = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    r.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    r.setSize(window.innerWidth, window.innerHeight);
    r.xr.enabled = true;
    r.xr.setReferenceSpaceType('local-floor');
    r.xr.setFramebufferScaleFactor(1.0); // before the session starts
    r.xr.setFoveation(1);
    container.appendChild(r.domElement);
    this.renderer = r;

    r.xr.addEventListener('sessionstart', () => {
      const session = r.xr.getSession();
      if (!session) return;
      const rates = session.supportedFrameRates;
      if (rates && rates.length && typeof session.updateTargetFrameRate === 'function') {
        const hz = pickTargetHz(rates, cfg.hz);
        if (hz !== null) {
          session.updateTargetFrameRate(hz).then(
            () => {
              this.xrTargetHz = hz;
            },
            (err: unknown) => console.warn('updateTargetFrameRate failed', err),
          );
        }
      }
    });

    this.scene.background = new THREE.Color(0x020308);
    // Far plane reaches the sky dome around the city (city/view.ts).
    this.camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.05, 1500);
    this.camera.position.set(0, 1.78, 0.95);

    // Night on the roof: cool ambient (sky) plus one warm work light over the table.
    // The city itself is self-lit (city/material.ts). Shadows only in naive mode.
    this.scene.add(new THREE.AmbientLight(0xaab8ff, 0.5));
    this.sun = new THREE.DirectionalLight(0xffe6c8, 1.7);
    this.sun.position.set(1.2, 3.2, 1.4);
    this.sun.target.position.set(0, 0.8, TABLE_Z);
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    sc.left = -1.5; sc.right = 1.5; sc.top = 1.5; sc.bottom = -1.5; sc.near = 0.5; sc.far = 6;
    this.scene.add(this.sun, this.sun.target);
    this.scene.add(this.root);

    this.net = new NetManager(this.store, cfg, cfg.source);
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const app = this;
    this.perf = new PerfHarness(
      {
        setMode: (m) => app.setMode(m),
        get targetHz() {
          return app.targetHz;
        },
        get presenting() {
          return app.renderer.xr.isPresenting;
        },
        note: (t) => app.setNote(t),
      },
      this.net,
      this.store,
    );
    this.net.onEdit = () => this.perf.markCut();

    this.xr = new XrPointers(r, this.scene, false);
    this.scene.add(this.xr.group);
    this.setupMouse();
    this.controls = new OrbitControls(this.camera, r.domElement);
    this.controls.target.set(0, 1.08, TABLE_Z - 0.15);
    this.controls.enableDamping = true;
    // Stay on the roof: orbit around the table, never fly into the city.
    this.controls.maxDistance = 9;
    this.controls.minDistance = 0.4;
    this.controls.update();

    this.mode = cfg.render;
    this.showOverlay = cfg.overlay !== false;
    r.xr.addEventListener('sessionstart', () => this.meter.reset());
    r.xr.addEventListener('sessionend', () => this.meter.reset());
    this.build();
    this.net.start();

    window.addEventListener('resize', () => {
      this.camera.aspect = window.innerWidth / window.innerHeight;
      this.camera.updateProjectionMatrix();
      r.setSize(window.innerWidth, window.innerHeight);
    });
    r.setAnimationLoop((t) => this.frame(t));
  }

  get targetHz(): number {
    return this.renderer.xr.isPresenting ? this.xrTargetHz || 72 : 60;
  }

  /** Switch rendering mode; applied at the start of the next frame. */
  setMode(m: RenderMode): void {
    this.pendingMode = m;
  }

  setNote(t: string): void {
    this.note = t;
    this.panel?.setNote(t);
  }

  // ---------------------------------------------------------------- build

  private build(): void {
    const naive = this.mode === 'naive';
    this.disposeRoot();
    this.renderer.shadowMap.enabled = naive;
    this.sun.castShadow = naive;

    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const app = this;
    const ia = new Interaction();
    ia.pointers.push(...this.xr.pointers, this.mouse);
    this.interaction = ia;

    this.city = new CityView(naive);
    this.billboard = new BillboardView(this.store, naive);
    this.board = new BoardView(this.store, naive);
    this.route = new RouteView(this.store, this.board, naive);
    this.score = new ScoreboardView(this.store, naive);
    this.explain = new ExplainView(this.store, naive);
    this.status = new StatusView(this.store, naive);
    this.ring = new RingView(this.store, naive);
    this.banner = new BannerView(this.store, naive);
    this.menu = new LinkMenu(this.store, this.net, this.board, ia, naive);
    this.buttons = new CircuitButtons(this.store, this.net, ia, naive);
    ia.add(new BoardTarget(this.board, (kind, index) => this.menu.toggle(kind, index)));
    ia.onPressNothing = () => this.menu.close();
    this.panel = new ControlPanel(
      [
        {
          label: () => (this.net.mode === 'mock' ? 'Source: mock replay' : 'Source: live backend'),
          color: () => (this.net.mode === 'mock' ? 0x2f6fd6 : 0x23995a),
          onPress: () => this.net.switchTo(this.net.mode === 'mock' ? 'live' : 'mock'),
        },
        {
          label: () => (this.mode === 'naive' ? 'Render: naive' : 'Render: optimized'),
          color: () => (this.mode === 'naive' ? 0xb5483f : 0x2b8a9e),
          onPress: () => this.setMode(this.mode === 'naive' ? 'optimized' : 'naive'),
        },
        {
          label: () => (this.net.mode === 'mock' ? 'Replay recording' : 'Replay (switches to mock)'),
          color: () => 0x4a5566,
          onPress: () => {
            if (this.net.mode === 'mock') this.net.mock?.restart();
            else this.net.switchTo('mock');
          },
        },
        {
          label: () => (this.perf.running ? 'Perf test running…' : 'Run perf test'),
          color: () => (this.perf.running ? 0x8a6d1f : 0x6b4fb8),
          onPress: () => this.perf.start(),
        },
      ],
      ia,
      naive,
    );
    this.panel.setNote(this.note);
    this.overlay = new PerfOverlay(
      this.meter,
      {
        get mode() {
          return app.mode;
        },
        get targetHz() {
          return app.targetHz;
        },
        get presenting() {
          return app.renderer.xr.isPresenting;
        },
        get device() {
          return app.renderer.xr.isPresenting ? (app.emulated ? 'emulator' : 'headset') : 'desktop';
        },
        setMode: (m) => app.setMode(m),
      },
      ia,
      naive,
    );
    this.overlay.group.visible = this.showOverlay;

    for (const v of [this.city, this.billboard, this.board, this.route, this.score, this.explain, this.status, this.ring, this.banner, this.menu, this.buttons, this.panel, this.overlay]) {
      this.root.add(v.group);
    }
    if (naive) {
      this.root.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh && !m.userData.noShadow) {
          m.castShadow = true;
          m.receiveShadow = true;
        }
      });
    }
    this.renderer.compile(this.scene, this.camera);
  }

  private disposeRoot(): void {
    const geos = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    this.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        geos.add(m.geometry);
        const mm = m.material;
        if (Array.isArray(mm)) mm.forEach((x) => mats.add(x));
        else mats.add(mm);
      }
      const d = (o as unknown as { dispose?: () => void }).dispose;
      if (typeof d === 'function' && o !== this.root) {
        try {
          d.call(o);
        } catch {
          /* ignore */
        }
      }
    });
    geos.forEach((g) => g.dispose());
    mats.forEach((m) => m.dispose());
    this.root.clear();
  }

  // ---------------------------------------------------------------- input

  private setupMouse(): void {
    const el = this.renderer.domElement;
    const setNdc = (e: PointerEvent) => {
      const rect = el.getBoundingClientRect();
      this.mouseNdc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      this.raycaster.setFromCamera(this.mouseNdc, this.camera);
      this.mouse.ray.copy(this.raycaster.ray);
    };
    // Registered before OrbitControls so a press on a control disables orbiting first.
    el.addEventListener('pointermove', (e) => {
      setNdc(e);
      this.mouseInside = true;
    });
    el.addEventListener('pointerleave', () => {
      this.mouseInside = false;
    });
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      setNdc(e);
      this.mouseInside = true;
      if (this.interaction.hitsSomething(this.mouse)) {
        this.controls.enabled = false;
        this.mouse.press();
      }
    });
    window.addEventListener('pointerup', () => {
      this.mouse.release();
      this.controls.enabled = true;
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'p') this.perf.start();
      if (e.key === 'd') this.perf.download();
      if (e.key === 'n') this.setMode(this.mode === 'naive' ? 'optimized' : 'naive');
      if (e.key === 'm') this.net.switchTo(this.net.mode === 'mock' ? 'live' : 'mock');
      if (e.key === 'r') this.net.mock?.restart();
      if (e.key === 'o') {
        this.showOverlay = !this.showOverlay;
        this.overlay.group.visible = this.showOverlay;
      }
    });
  }

  // ---------------------------------------------------------------- frame

  private frame(t: number): void {
    const cpuStart = performance.now();
    if (this.pendingMode && this.pendingMode !== this.mode) {
      this.mode = this.pendingMode;
      this.build();
    }
    this.pendingMode = null;
    const now = cpuStart;
    const dt = this.lastNow < 0 ? 0 : Math.min(0.1, (now - this.lastNow) / 1000);
    this.lastNow = now;
    const presenting = this.renderer.xr.isPresenting;

    // 1. events in
    this.net.update(now);

    // 2. input
    this.mouse.active = !presenting && this.mouseInside;
    if (this.mouse.active) {
      this.raycaster.setFromCamera(this.mouseNdc, this.camera);
      this.mouse.ray.copy(this.raycaster.ray);
    }
    this.xr.updateRays();
    this.interaction.update();
    this.renderer.domElement.style.cursor = this.mouse.hover ? 'pointer' : '';

    // 3. views
    const f = this.frameInfo;
    f.dt = dt;
    f.now = now;
    if (presenting) {
      this.reach.setFromMatrixPosition(this.renderer.xr.getCamera().matrixWorld);
      f.reach = this.reach;
    } else {
      f.reach = null;
    }
    this.status.fakeData = !!this.net.mock?.fake;
    this.city.update(now);
    this.billboard.update();
    this.board.update(f);
    this.route.update(f);
    this.score.update();
    this.explain.update();
    this.status.update();
    this.ring.update(f);
    this.banner.update(f);
    this.menu.update(dt);
    this.buttons.update(dt);
    if (this.showOverlay) this.overlay.update();
    this.xr.updateVisuals();
    if (!presenting) this.controls.update();

    // 4. render, then send queued commands (an optimistic edit is on screen first)
    this.renderer.render(this.scene, this.camera);
    this.afterRender?.();
    this.net.flushAfterRender();

    const info = this.renderer.info.render;
    const cpuMs = performance.now() - cpuStart;
    this.perf.record(t > 0 ? t : now, cpuMs, info.calls, info.triangles);
    this.meter.frame(t > 0 ? t : now, cpuMs, info.calls, info.triangles);
  }
}
