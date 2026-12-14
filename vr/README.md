# Q-Forge XR — headset app

The VR part of Q-Forge XR (Track 08, Agentic AI in Quantum Computing). It runs in the
**Meta Quest Browser** on a standalone Quest 2 or Quest 3 and talks to the laptop backend
over one WebSocket (`ws://localhost:8000/ws`). The spec is
`docs/Q-Forge-XR-VR-Teammate-Handbook.pdf`; open contract questions are in
`docs/CONTRACT_QUESTIONS.md`, design choices in `docs/DECISIONS.md`.

Stack: three.js + WebXR, Vite, TypeScript (no framework), troika-three-text. **Fully
offline**: the font (Inter, OFL) is in `public/fonts`, all models are built in code, no CDN.

## Install

```powershell
npm install
```

## Run on the headset (USB, no Link / Air Link)

1. Headset in developer mode, USB debugging allowed, plugged in with USB-C.
2. Start the dev server on the laptop:

```powershell
npm run dev -- --host --port 5173
```

3. In a second terminal, forward the ports. `adb` ships with Meta VR Developer Hub on this laptop:

```powershell
& "C:\Program Files\Meta VR Developer Hub\resources\bin\adb.exe" devices
```

```powershell
& "C:\Program Files\Meta VR Developer Hub\resources\bin\adb.exe" reverse tcp:5173 tcp:5173
```

```powershell
& "C:\Program Files\Meta VR Developer Hub\resources\bin\adb.exe" reverse tcp:8000 tcp:8000
```

4. In the Quest Browser open `http://localhost:5173` (mock replay) or
   `http://localhost:5173/?source=live` (Beni's backend on port 8000) and press **Enter VR**.
   `localhost` counts as secure for WebXR, so no certificate is needed.

`adb reverse` is lost when the cable is unplugged or the headset sleeps; run step 3 again.

## Demo video

[docs/demo/demo.webm](docs/demo/demo.webm): 23 s at 1920×1080, recorded with `?emulate=1&demo=hands&record=1`
in the WebXR emulator on a laptop (not the headset). It shows a pinch on a link, a pinch-and-hold on
the slider, a poke on Cut, the re-route on the scoreboard and billboard, and the performance
overlay switched to naive and back. The numbers on the overlay are the laptop's, labelled "emulator".

## Using it

You stand on a rooftop in a life-size night city; the chip is on a table an arm's length
in front of you. Stand where you started the session (the roof deck is the floor).

- **Circuit buttons** (front of the table): GHZ-5, QFT, QAOA, BV, Optimal test → `cmd.run`.
- **Aim at a link or qubit and pinch (hands) or pull the trigger (controllers)** → link
  menu: **Cut**, **Restore**, **Set error** (pinch and hold the slider knob, move, let go
  to apply). The chip changes on the next frame,
  then `cmd.twin_edit` is sent; if the backend refuses, the change is undone with a short message.
- **Scoreboard** (right): SWAPs, CX, depth, success estimate, fidelity, verification, for the
  certified router and LightSABRE; certificate text from `guarantee`; the re-route row
  (before / after SWAPs and re-route time) after an edit.
- **Explanation** (below the scoreboard), **agent loop ring** (behind the board),
  **status pills** (above the ring: live / mock / reconnecting, proven-only, using template).
- **Controls** (left): mock ↔ live, optimized ↔ naive rendering, replay the recording, run
  the perf test.
- **Performance overlay** (above the controls): live frames per second against the target
  refresh rate (green at 95% of it or more, amber from 80%, red below), draw calls and
  triangles of the last frame (both eyes in VR), CPU time per frame, the slowest frame in
  the last half second, a graph of the last 60 frame times with the frame-budget line, and
  a switch between optimized and naive rendering. Numbers change twice a second. All
  values are measured live on the device; `o` hides it on the desktop, `?overlay=0` at start.
- **Billboard** across the street (look up, over the ring): the current run's SWAPs, ours
  vs LightSABRE, and the re-route time. Every menu works the same in both render modes.

### Hand tracking

Put the controllers down and Quest switches to hands (enable hand tracking in the
headset settings). Two gestures, both work on every menu:

- **Pinch** (thumb and index tips together) along the hand ray: pinch to press, **pinch and
  hold** to drag the error slider, open the fingers to let go. The cursor shrinks as the
  fingers close, so you see the press coming; the press uses where the ray pointed just
  before the pinch, so the small motion of pinching does not miss small targets.
- **Point** (index straight, other fingers curled): the far ray goes away and the fingertip
  **pokes** what it touches: buttons, links, the menu and the control panel. A short guide
  line and ring show where the finger will land when it is within 30 cm.

The hands are drawn as a light skeleton of rounded bones (no hand model download); the
pinching fingertips turn amber and the pointing finger turns blue.

In mock mode the recording pauses where it cuts link 0-1 until you cut that link
yourself. The fixture files are **FAKE placeholders** (see below); the status pill says so.

### URL options

| Option | Meaning |
|---|---|
| `?source=live` | Use the backend WebSocket (default: mock replay) |
| `?ws=ws://localhost:8000/ws` | Backend URL |
| `?fixture=run_ghz5_cut13.jsonl` | Mock recording in `public/fixtures/` (this one cuts 1-3: no route possible) |
| `?speed=2` | Mock replay speed |
| `?autoedit=1` | Mock replay does not wait for you to make the recorded cut |
| `?render=naive` | Start in naive render mode |
| `?hz=72` / `90` / `120` | Target refresh rate in VR (default 72 on Quest 2, 90 otherwise) |
| `?overlay=0` | Start with the performance overlay hidden (`o` toggles it on the desktop) |
| `?emulate=1` | Dev only: emulated Quest 3 with tracked hands on the laptop (Meta's iwer, local npm package) |
| `?emulate=1&demo=hands` | Scripted demo, about 23 s with eased head and hand moves: pinch a link, pinch-and-hold the slider, poke Cut, re-route on the scoreboard and billboard, overlay switched to naive and back |
| `&record=1` | With the demo: saves `media/demo.webm` (60 fps; size of the browser window, e.g. 1920×1080) through the dev server |

## Desktop mirror

Open `http://localhost:5173` (add `?source=live` for the backend) in a laptop browser:
drag to orbit, scroll to zoom, click links/qubits/buttons like in VR. Keys: `m` mock/live,
`n` naive/optimized, `r` replay, `p` perf test, `d` download perf logs.

## Performance test

1. In VR, press **Run perf test** on the control panel (or `p` on the desktop).
2. It replays the same GHZ-5 recording in **optimized** then **naive** mode, cutting link 0-1
   one second after the replay reaches the cut. Takes about 35 s.
3. Results: `perf-logs/perf-<time>.csv` (every frame: interval, CPU time, dropped, draw calls,
   triangles, events), `.png` (frame-time chart) and `.json` (summary), written on the laptop
   through the dev server. A summary is also shown on the control panel.

Frame-rate figures only ever come from these logs (or OVR Metrics Tool on the headset).
The live overlay is for watching the effect of the switch on the spot; quote the logs.
Run it with the headset **on battery** (unplugged from USB-C power where possible), since
charging raises clock limits on Quest 3.

## 3D assets

All models are built in code (`src/models/`, `src/city/`), one material per asset, vertex
colours, LOD 0/1/2. To export them and print triangle counts per asset and LOD, plus the
whole visible scene (workspace at lod0 + the city as drawn) against the 150k budget:

```powershell
npm run assets
```

Then view them at `http://localhost:5173/assets.html` (`?asset=qubit`, `?sheet` for all).

## Code map

| Folder | What is in it |
|---|---|
| `src/protocol/` | All message types and parsing (`types.ts`, `parse.ts`) |
| `src/store/` | The one store: `apply(event)` in seq order, optimistic edits, rollback |
| `src/net/` | Live WebSocket (reconnect, `cmd.resume`, ping/pong 2 s), mock JSONL replay, manager |
| `src/views/` | Chip board, route arcs and SWAP tokens, scoreboard, explanation, pills, ring, banners |
| `src/input/` | Controller and hand rays, hand gestures (pinch, point, poke), mouse, link menu, circuit buttons, control panel |
| `src/dev/` | Dev only, never loaded on the headset: WebXR emulator hook and the hand demo |
| `src/perf/` | Perf harness (frame log, scripted run, CSV and chart export), live meter and overlay |
| `src/models/` | Procedural 3D assets (workspace) |
| `src/city/` | The city: models, layout plan, self-lit shaders, city and billboard views |
| `public/fixtures/` | FAKE placeholder twin and recordings (`npm run fixtures` regenerates them) |
| `tests/` | Unit tests for `apply(event)` (ordering, duplicates, resume, rollback, no-route) and hand gestures |

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Dev server (also saves perf logs posted by the headset) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run build` | Type check, then production build into `dist/` |
| `npm test` | Unit tests (Vitest) |
| `npm run assets` | Export GLBs and print triangle counts |
| `npm run fixtures` | Regenerate the FAKE placeholder fixtures |

## Debugging

- Console and profiler: `chrome://inspect/#devices` in Chrome on the laptop, with the
  headset plugged in. `window.qforge` is the app object.
- Frame rate and GPU load inside the headset: Meta's OVR Metrics Tool overlay.
