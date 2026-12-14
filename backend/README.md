# Q-Forge XR backend

Everything behind the headset: a digital twin of a 7-qubit IBM chip, an exact SWAP router
with a learned, calibrated lower bound (Beniel K's "Only the Best Route Matters" method),
Qiskit's LightSABRE as the baseline, an Aer noisy simulator, an exact verifier, warm
re-routing after a fault, and the WebSocket gateway the VR app talks to.
Runs on one laptop: CPU only, no cloud, no GPU, no LLM required.

## Run it

```bash
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
uvicorn qforge.server:app --port 8000          # ws://localhost:8000/ws
# open http://localhost:8000 for the desktop mock client (buttons, chip, scoreboard)
python tools/mock_client.py demo                # GHZ-5, cut link 5-6, warm re-route
python -m pytest -q                             # 73 tests
```

Headset over USB: `adb reverse tcp:8000 tcp:8000`.
Env vars: `QFORGE_DB` (SQLite event log path), `QFORGE_FRESH=1` (start from the calibration snapshot),
`QFORGE_PROVEN_ONLY=1` (no learned floor), `QFORGE_CALIBRATION=joint|per_depth` (default joint: fastest that kept the 5% promise),
`QFORGE_OLLAMA_URL` / `QFORGE_OLLAMA_MODEL` (optional local LLM planner; templates work without it).

## For the VR teammate
- Contract: [CONTRACT.md](CONTRACT.md) (code: `qforge/contract.py`).
- Fixtures recorded from the real backend: `fixtures/twin_h7.json`, `fixtures/run_ghz5_cut.jsonl`
  (GHZ-5, cut link 0-1 at 8.8 s, warm re-route), `fixtures/run_qft6_cut.jsonl` (longer search with ~20
  `route.progress` batches for the arc animation). Regenerate with `python tools/make_fixtures.py`.

## Layout
| path | what |
|---|---|
| `qforge/twin.py` | twin from `FakePerth` calibration data; edits, versions, stale-version checks |
| `qforge/router/problem.py` | routing state, closure, proven SWAP floor, layouts (deduplicated by chip symmetry) |
| `qforge/router/bnb.py` | depth-first branch-and-bound, certificate (proven lower bound), warm start, fidelity tie-break |
| `qforge/router/features.py`, `learned.py` | learned floor (LightGBM compiled to Python) + per-depth / joint / per-node calibration |
| `qforge/quantum.py` | routed-circuit builder, LightSABRE baseline, Aer noise model + simulation, exact verifier |
| `qforge/orchestrator.py` | agent loop Plan, Generate, Simulate, Analyze, Refine (LangGraph, plain-Python fallback) |
| `qforge/planner.py`, `explain.py` | template planner (LLM optional), explanations from the search trace |
| `qforge/bus.py`, `server.py` | event bus, SQLite event log, FastAPI WebSocket gateway, replay |
| `training/` | `gen_data.py` (solved instances), `train.py` (fit + calibrate), `evaluate.py` |
| `results/EVAL.md` | measured results |

## Train and evaluate again
```bash
python training/gen_data.py train 0 800 8
python training/gen_data.py calib 10000 1200 0
python training/gen_data.py test 20000 600 0
python training/train.py 0.05 10
python training/evaluate.py
```
About 10 minutes on 4 CPU cores.

## Known limits (honest list)
- The 7-qubit chip is a tree: cutting link 1-3 or 3-5 splits it and 5+ qubit circuits become impossible
  (reported as `error: infeasible`). Outer-link cuts usually change the route but not the SWAP count.
- On 7 qubits LightSABRE is already optimal on ~91% of test circuits; the exact router saves 1-2 SWAPs on
  the rest (mostly QAOA and QFT). The bigger, cleaner win is the speed-up from the learned floor.
- The calibrated guarantee holds for circuits like the calibration set (same instance source). The
  proven lower bound in calibrated mode is often weak (it equals the cost in about 44% of test runs).
- Qiskit's Sabre crashes (Rust panic) on a disconnected coupling map, so the baseline runs on the
  largest connected part of the chip.
- Noise model: depolarizing CX/SX errors + readout error from the twin; no T1/T2 relaxation.
- Built and tested on Python 3.13; the pinned packages also support 3.12.
