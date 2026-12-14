# Q-Forge XR backend

Everything behind the headset: a digital twin of a 7-qubit IBM chip, an exact SWAP router
with a learned, calibrated lower bound (Beniel K's "Only the Best Route Matters" method),
Qiskit's LightSABRE as the baseline, an Aer noisy simulator, an exact verifier, warm
re-routing after a fault, and the WebSocket gateway the VR app talks to.
Runs on one laptop: CPU only, no cloud, no GPU, no LLM required.

## Run it (copy-paste)

Mac / Linux:
```bash
git clone https://github.com/beniel292-ops/Quantum-Learnathon-.git
cd Quantum-Learnathon-/backend
brew install libomp                          # Mac only: LightGBM needs it
python3.12 -m venv .venv && source .venv/bin/activate
pip install --only-binary :all: -r requirements.txt
python -m pytest -q                          # all tests, incl. a live gateway + contract check
uvicorn qforge.server:app --port 8000        # ws://localhost:8000/ws
# second terminal (activate the venv again):
python tools/contract_check.py               # 21 live contract checks against the running server
python tools/mock_client.py demo             # GHZ-5, cut a link, warm re-route
# browser: http://localhost:8000  (demo dashboard with ▶ Guided demo; old mock client at /mock)
```

Windows (PowerShell):
```powershell
git clone https://github.com/beniel292-ops/Quantum-Learnathon-.git
cd Quantum-Learnathon-\backend
py -3.12 -m venv .venv
.venv\Scripts\Activate.ps1                   # if blocked: Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
pip install --only-binary :all: -r requirements.txt
python -m pytest -q
uvicorn qforge.server:app --port 8000
# second window: .venv\Scripts\Activate.ps1 ; python tools\contract_check.py ; python tools\mock_client.py demo
```

Offline pipeline (trained models are already committed; run this only to retrain):
```bash
python training/pipeline.py --quick          # ~2 min smoke run
python training/pipeline.py --eval           # full: solve exactly -> train floor -> calibrate -> models/ + manifest (+ results/EVAL.md), ~10-15 min
python training/lod_pipeline.py              # LOD stretch: train + calibrate ceiling, compare with exact DP / greedy -> results/LOD_EVAL.md
```
The server loads `models/floor_model.py` + `models/calibration.json` at startup and reports `models/manifest.json` in `hello.model`.

Headset over USB: `adb reverse tcp:8000 tcp:8000`. First session with the VR teammate: [docs/FIRST_LIVE_SESSION.md](docs/FIRST_LIVE_SESSION.md). Complete workflow: [docs/complete-workflow.png](docs/complete-workflow.png). City room for the VR app: [docs/VR-Addendum-City-Room.pdf](docs/VR-Addendum-City-Room.pdf).

### Settings (environment variables)
| variable | default | meaning |
|---|---|---|
| `QFORGE_DB` | `qforge_events.sqlite` | SQLite event log + certified memory |
| `QFORGE_FRESH=1` | off | start from the calibration snapshot |
| `QFORGE_CALIBRATION` | `joint` | `joint`, `per_depth`, `per_node` |
| `QFORGE_PROVEN_ONLY=1` | off | exact search without the learned floor |
| `QFORGE_LLM` | `off` | `off` (templates), `ollama` (local), `openai` (any OpenAI-compatible free tier, e.g. Groq) |
| `QFORGE_LLM_URL` | Ollama `http://localhost:11434`, openai `https://api.groq.com/openai/v1` | endpoint |
| `QFORGE_LLM_MODEL` | `qwen2.5:3b` / `llama-3.1-8b-instant` | model name |
| `QFORGE_LLM_API_KEY` | none | key for the hosted option; set it in the shell, never commit it |
| `QFORGE_LLM_TIMEOUT_S` | 8 | after this, or on any bad answer, the template planner is used |

Local LLM example: `ollama pull qwen2.5:3b` then `QFORGE_LLM=ollama uvicorn qforge.server:app --port 8000`
(PowerShell: `$env:QFORGE_LLM="ollama"; uvicorn qforge.server:app --port 8000`).
The LLM only fills in a circuit spec (template + size) that is strictly validated; it never touches routing.

## Architecture diagram, box by box
| diagram box | code | test |
|---|---|---|
| Gateway + command handler | `qforge/server.py`, `qforge/contract.py` | `test_server.py`, `test_contract.py`, `test_live_e2e.py` |
| Event bus + SQLite log (replay, resume) | `qforge/bus.py` | `test_server.py` |
| Planner (templates, LLM optional) | `qforge/planner.py` | `test_planner.py` (LLM via mocked endpoint) |
| Orchestrator (thin LangGraph) | `qforge/orchestrator.py` | `test_server.py` |
| Explainer | `qforge/explain.py` | `test_server.py` |
| Digital twin | `qforge/twin.py` | `test_twin.py` |
| Certified router (exact B&B + learned floor) | `qforge/router/` | `test_router.py`, `test_learned.py` |
| Baselines: LightSABRE + Qiskit level 3 | `qforge/quantum.py` (`lightsabre`) | `test_quantum.py` |
| Simulator (Aer density matrix + noise) | `qforge/quantum.py` (`simulate`) | `test_quantum.py` |
| Certified memory (bounds kept after faults) | `qforge/memory.py` | `test_memory.py` |
| Verifier (equivalence, fidelity, parity) | `qforge/quantum.py` (`verify`, `simulate`) | `test_quantum.py` |
| Stretch: LOD solver | `qforge/lod/` | `test_lod.py` |
| City traffic-light twin (QUBO, QAOA, brute-force check) | `qforge/city.py` | `test_city.py` |
| Chip catalog + automatic chip choice (hardware analyst) | `qforge/chips.py` | `test_chips.py` |
| Offline: solve exactly, train floor, calibrate, model store | `training/pipeline.py`, `models/` | run it |
| Tests / eval | `tests/`, `training/evaluate.py`, `training/lod_pipeline.py`, `tools/contract_check.py` | |
Not built: the GNN floor marked "later" on the diagram.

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
| `training/` | `pipeline.py` (one command), `gen_data.py`, `train.py`, `evaluate.py`, `lod_pipeline.py` |
| `qforge/lod/` | stretch LOD planner: exact DP (used live), safe-bound B&B, greedy, learned ceiling |
| `qforge/city.py` | city twin: delay model, QUBO, QAOA angles, decode, brute-force check, city explanations |
| `qforge/memory.py` | certified memory: proven bounds and plans reused across link faults |
| `results/EVAL.md`, `results/LOD_EVAL.md` | measured results |

## Train and evaluate step by step (what `pipeline.py` runs)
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
- LLM planner tested only against mocked Ollama / OpenAI-style endpoints here; try it with a real model before the demo.
- Chip catalog: 7 fake IBM chips (5 and 7 qubits). Max circuit size is 7 qubits; the next fake IBM chips have
  15-16 qubits, beyond the exact router and a density-matrix simulation (2^32 numbers) on a laptop. The learned
  floor was trained on the 7-qubit H shape only, so 5-qubit chips are searched with proven floors (still exact).
  In practice the newer 7-qubit chips usually win the auto choice: their error rates are lower than the 5-qubit ones.
- The city twin is a toy: made-up flows and a simple delay model, not real traffic data. 128 plans are
  brute-forced instantly, so the quantum path demonstrates the pipeline; it is not faster. Both routers used
  9 SWAPs on it; our route's tie-break gave a slightly higher chance of sampling the best plan (27% vs 26%).
- LOD numbers use placeholder per-object costs until the headset sends measured `perf.costs`.
- Built and tested on Python 3.13 and 3.12. Do not use 3.14.
- Full project overview, PR history and every terminal command: the repository root README.
