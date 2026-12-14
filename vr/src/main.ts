// Entry point: read URL options, start the app, add the Enter VR button.
//   ?source=mock|live      event source (default mock)
//   ?ws=ws://host:8000/ws  backend URL for live mode (default ws://localhost:8000/ws)
//   ?fixture=name.jsonl    mock recording in public/fixtures (default run_ghz5_cut.jsonl)
//   ?speed=1               mock replay speed
//   ?autoedit=1            mock replay does not wait for you to make the recorded cut
//   ?render=naive          start in naive render mode (perf baseline)
//   ?hz=72|90|120          target refresh rate in VR
//   ?overlay=0             hide the performance overlay (key o toggles it on the desktop)
//   ?emulate=1             dev only: emulated Quest 3 with tracked hands (iwer); ?demo=hands&record=1
import { VRButton } from 'three/examples/jsm/webxr/VRButton.js';
import { preloadFont } from 'troika-three-text';
import { App } from './app';
import { FONT_BOLD, FONT_REGULAR } from './text';

const q = new URLSearchParams(location.search);
// Dev only: the emulator must be installed before three.js and the VR button look for WebXR.
const emu = q.get('emulate') === '1' ? await import('./dev/emulate') : null;
const device = emu?.installEmulator() ?? null;
const base = import.meta.env.BASE_URL;
const fixture = (q.get('fixture') ?? 'run_ghz5_cut.jsonl').replace(/[^\w.-]/g, '');
const hz = Number(q.get('hz'));

for (const font of [FONT_REGULAR, FONT_BOLD]) preloadFont({ font, characters: 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.,:;-%·…>()' }, () => {});

const app = new App(document.getElementById('app')!, {
  source: q.get('source') === 'live' ? 'live' : 'mock',
  render: q.get('render') === 'naive' ? 'naive' : 'optimized',
  hz: hz > 0 ? hz : null,
  wsUrl: q.get('ws') ?? 'ws://localhost:8000/ws',
  fixtureUrl: `${base}fixtures/${fixture}`,
  speed: Number(q.get('speed')) > 0 ? Number(q.get('speed')) : 1,
  autoEdit: q.get('autoedit') === '1',
  overlay: q.get('overlay') !== '0',
});

document.body.appendChild(VRButton.createButton(app.renderer, { optionalFeatures: ['local-floor', 'hand-tracking'] }));

const dl = document.getElementById('download-perf');
dl?.addEventListener('click', () => app.perf.download());

// For debugging from chrome://inspect (read-only use).
(window as unknown as { qforge: App }).qforge = app;

if (device) app.emulated = true;
if (emu && device && q.get('demo') === 'hands') void emu.runHandDemo(app, device, q.get('record') === '1');
