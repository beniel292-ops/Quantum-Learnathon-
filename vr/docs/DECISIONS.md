# Decisions (headset app)

Short notes on choices that are not obvious from the code.

## 3D assets

- **Procedural three.js, not Blender** (Blender is not installed on this laptop). Every
  asset is modelled in code in `src/models/` from lathes, extrusions, tubes and bevelled
  slabs: no placeholder primitives, no downloaded models, no textures.
- **The runtime builds the same geometry**; `npm run assets` exports the same builders to
  `public/models/<asset>_lod{0,1,2}.glb` for review in `assets.html` and prints the
  triangle count of every asset and LOD, plus the full-scene budget at lod0.
- **One material per asset**: a `MeshStandardMaterial` with vertex colours, patched in
  `models/material.ts` to read a per-vertex mask (emissive amount, tint on/off, glow
  group). Instanced assets keep tinted parts white and are coloured with `setColorAt`.
  Metalness is low because there is no environment map.
- **Real-world metres, Y up.** Buttons, caps, menu buttons and the slider knob are their
  own nodes.

## Rendering

- **Optimized mode**: `InstancedMesh` for qubits, links, broken links, route arcs, SWAP
  tokens, pills, button bases and controller rays; troika `BatchedText` so each panel's
  text is one draw call; `THREE.LOD` for panels, table and ring; one directional light +
  ambient; no shadows; no transparency (the cut link "drops out" by scaling, not fading);
  instance buffers are uploaded only when something changed; no allocation in the frame
  loop (scratch objects in `views/common.ts`, text re-synced only when it changes).
- **Route arcs** are one straight tube bent into a parabola in the vertex shader by a
  per-instance height, so arcs can rise and settle with no geometry rebuilds.
- **Naive mode** (perf baseline, as the handbook asks): one mesh and one material per
  object, real-time shadows (2048 map), unbatched text, lod0 everywhere, and every
  `route.progress` event creates new arc meshes and geometry. The controller rays stay
  instanced in both modes (they are created once, outside the rebuilt scene).
- **XR settings**: `local-floor`, framebuffer scale 1.0, `setFoveation(1)`,
  `updateTargetFrameRate` (72 Hz on Quest 2, 90 Hz otherwise, `?hz=` to override),
  antialias on.
- **WebGL multiview** is not available in three's `WebGLRenderer` path, so each eye is a
  separate draw; the perf log counts draw calls for both eyes together.

## Data flow

- One store (`store/store.ts`); `apply(event)` is the single entry point and applies
  events in `seq` order. Views compare revision counters once per frame.
- Optimistic edits: the link changes in the store immediately (the next rendered
  frame shows it); `cmd.twin_edit` goes out right after that frame. A matching
  `twin.updated` confirms; an `error` rolls back and shows a short message.
- Mock mode replays a JSONL recording by `ts` differences into the same `apply`. It pauses
  at a recorded edit until the user makes the same edit (`?autoedit=1` to skip), so the
  demo follows the user's action. Edits the recording does not contain are acknowledged
  locally.

## The city

- The user stands on the roof of a 45 m tower in a life-size night city (an original
  city, procedurally laid out; no real place or game). The roof deck is the floor
  (`local-floor`, y = 0), so nothing about tracking changes. The workspace (table, chip,
  panels, ring, menus) is the same as before, standing on the roof.
- Around it: a street grid (60 m blocks, 16 m roads, sidewalks, lane markings,
  crossings), about 880 buildings in four procedural types (setback tower, office slab,
  octagonal tower, plain block), about 160 street lamps with pools of light on the road,
  about 140 cars driving the lanes, a night sky with a moon and stars, and a billboard on
  the roof across the street that shows the current run (data only, "—" when missing).
- **The user never moves, so each building's LOD is fixed once by its distance**
  (lod0 under 80 m, lod1 under 240 m, lod2 beyond). Instances are sorted near-to-far,
  so the GPU rejects hidden pixels early. The sky is drawn last for the same reason.
- **The city is self-lit**: one cheap shader with no lights. Windows are drawn
  procedurally on facades and fade to their average colour once a window is smaller
  than about a pixel, so distant facades do not shimmer. Lit windows never change
  (no flicker). Cars move in the vertex shader from lane, speed and phase: no CPU work
  per frame. Everything fades into the same horizon colour, so the city has no edge.
- To make room in the 150k triangle budget, lod0 of the workspace models now uses 20
  radial segments (was 32). `npm run assets` prints the workspace at lod0 plus the
  city as drawn: 148,325 triangles in total.
- Naive mode draws every building, lamp and car as its own mesh with its own material,
  at lod0, with shadows on: the baseline the perf test compares against.
- Comfort: looking down from a 45 m roof may bother some people. The rail is at
  1.1 m and the parapet hides the drop when looking straight ahead.

## Layout and comfort

- The user stands at the origin facing −Z. Chip on a round table at 0.815 m, 0.6 m
  away; scoreboard and explanation to the right angled toward the user; controls to the
  left; agent ring behind the board; status pills above the ring; the city billboard
  high above the ring (about 15° up). The camera is never moved in VR. No flashing:
  glows and arcs ease in and out; the aviation light on the mast is steady.
- Labels on the chip appear only within arm's reach (0.85 m from the head) or when the
  item is pointed at or selected. On the desktop mirror they are always shown.

## Hand tracking

- Gestures are computed from the 25 joints ourselves (`src/input/gesture.ts`), not from
  the system select events, so pinch has hysteresis (press under 1.8 cm, let go over
  3.2 cm) and cannot flicker at the threshold; Quest's hand select events are ignored to
  avoid double presses.
- Far input uses the system hand target ray, smoothed, and the press uses the ray from a
  few frames before the pinch closed: pinching moves the hand, which otherwise pulls the
  cursor off small targets such as links.
- Pointing switches to direct touch: the ray starts 5 cm behind the fingertip along the
  finger, so a touch is a hit at 5 cm; press within 6 mm of the surface, release beyond
  2.5 cm. It reuses the same hit tests as rays, so every target works with poke.
- Hands are an InstancedMesh of 27 rounded bones per hand (one draw call for both). The
  three.js hand mesh model is not used because it loads from a CDN.
- No per-frame allocations: joints go into preallocated Float32Arrays.
- `?emulate=1` installs Meta's iwer emulator from node_modules via a dynamic import, so
  the headset build never loads it. Screenshots and recordings from it come from the
  emulator on the laptop, not from the headset.
- Budget: the hand bones pushed the visible scene over 150k triangles, so the rooftop
  is drawn at its lod1 (same parts, fewer bevel and tube segments) and the bones use 6
  sides.

## Performance overlay

- World-locked above the control panel, not head-locked (a HUD that follows the head is
  uncomfortable and hides the scene). It is rebuilt with the scene on a mode switch, so
  naive mode draws it naively too; the meter (`src/perf/meter.ts`) lives in the app, so
  the readings and graph carry across the switch.
- FPS is frames over a 0.5 s window from the frame timestamps; a gap over 1 s (tab hidden,
  session start) starts a new window instead of showing as a slow frame. Draw calls and
  triangles are `renderer.info` for the last frame, which in VR without multiview covers
  both eyes (labelled). The overlay's own panel and graph are included in those counts.
- Text changes twice a second only (troika re-layout is not per frame); the graph is one
  InstancedMesh of 61 quads updated per frame, with no allocations.
- Triangle budget: the count script did not include the control panel or its four
  buttons. With them and the overlay counted, flat panels, pills, the link-menu backing
  and SWAP tokens are built one detail step lower (same shape at arm's length). Visible
  scene: 149,780 triangles, all of it counted.
- In the emulator (`?emulate=1`) the overlay read 100 draw calls per frame for both eyes
  in optimized mode: right at the 100 limit if the budget is per frame rather than per eye.
  Not measured on the headset yet.

## Perf harness

- Records frame interval, CPU time of the frame, `renderer.info.render` calls and
  triangles, every frame, into typed arrays. A dropped frame is an interval longer than
  1.5× the target frame time.
- The scripted run replays the GHZ-5 recording in optimized, then naive mode, and cuts
  link 0-1 one second after the recording reaches the cut. It writes CSV, a frame-time
  chart (PNG) and a JSON summary to `perf-logs/` on the laptop through the dev server.
- The app never claims a frame rate: the only performance numbers are the ones in
  those logs, measured on the device that ran them.
