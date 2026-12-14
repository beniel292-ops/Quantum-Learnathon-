# First live session: backend + VR app (about 1 hour)

Goal: the headset app, which so far ran on the recorded fixtures, works against the live backend over USB.
The backend side is already checked by `tools/contract_check.py` (21 checks, plays the headset's part).

## Before you meet
- [ ] Beni: `python -m pytest -q` passes and `python tools/contract_check.py` prints 21/21 on the laptop.
- [ ] VR teammate: mock mode plays `fixtures/run_ghz5_cut.jsonl` and `run_qft6_cut.jsonl` without errors.
- [ ] Both: same `CONTRACT.md` (protocol v1). Any field you need that is missing: agree it now, bump nothing yet.
- [ ] Headset charged, developer mode on, USB-C data cable, `adb devices` shows the headset.

## On the day (in this order)
1. Laptop: start the backend: `uvicorn qforge.server:app --port 8000` (fresh twin: set `QFORGE_FRESH=1`).
2. Laptop: `adb reverse tcp:5173 tcp:5173` and `adb reverse tcp:8000 tcp:8000`.
3. Open `http://localhost:8000` on the laptop (mock client). Keep it open: it is the second client and the backup.
4. Headset: open the app, switch from mock to live (`ws://localhost:8000/ws`).
5. Check each row; tick it only when both the headset and the mock page agree.

| # | Do | Expect |
|---|---|---|
| 1 | Connect | `hello`: chip drawn from `payload.twin`, 7 qubits, 6 links, colours by `cx_err` |
| 2 | Press GHZ-5 | ring lights plan → generate → simulate → analyze → refine; arcs from `route.progress`; scoreboard fills for `certified`, `lightsabre` (and `qiskit-l3` if shown) |
| 3 | Read the scoreboard | SWAPs, CX, depth, fidelity, success estimate, certificate text from `guarantee` |
| 4 | Cut link 0-1 | link turns red on the next frame (optimistic), `twin.updated` within 0.5 s, new `route.done` with `reroute: true` within 2 s |
| 5 | Send an edit with an old `base_version` (or two quick edits) | `error` `stale_version`; the app undoes its optimistic change |
| 6 | Cut link 1-3 then press GHZ-5 | `error` `infeasible`, label "chip split", app does not hang |
| 7 | Restore all | every link back, re-route runs |
| 8 | Unplug the USB cable for 5 s, plug back in, rerun `adb reverse` | app shows "reconnecting", then sends `cmd.resume` with its last `seq` and catches up, no duplicate arcs |
| 9 | Say or type "make a five qubit GHZ" | runs; label "using template" unless an LLM is configured |
| 10 | Leave it idle 10 s | `ping` every 2 s, app answers `pong`, no disconnect |
| 11 | Run the scripted performance pass (GHZ-5, cut, re-route) | 0 dropped frames, frame time inside budget; record the numbers |
| 12 | QFT-6 run | long `route.progress` stream animates smoothly (events ~every 100 ms) |

## If something fails
- Nothing arrives: `curl http://localhost:8000/health` on the laptop; rerun the two `adb reverse` lines.
- A message is rejected: the `error` event echoes the exact command; compare it with `CONTRACT.md`.
- Replay everything a run sent: `http://localhost:8000/runs/r-0001` (or `/events?since=0`).
- Fall back to mock mode with the fixtures; the demo must never depend on the cable.

## Write down at the end
- Frame time, draw calls, dropped frames for the scripted run (naive and optimized).
- Any contract change you agreed (then: bump `v`, regenerate fixtures with `python tools/make_fixtures.py`).
- The measured GPU cost table (`perf.costs`) for the LOD stretch goal.
