# Q-Forge XR

**Track 08: Agentic AI in Quantum Computing (Quantum Learnathon).**
An AI agent takes a request in plain English, builds the quantum circuit, picks a real IBM chip for it, fits the
circuit onto that chip with as few SWAP gates as possible, proves how good that fit is, simulates it with the chip's
real noise, checks the result, and explains every step. When you break the hardware (cut a link, add noise), the
agent re-plans on the spot. All of this is shown in a VR lab on a Meta Quest (headset app in [PR #5](https://github.com/beniel292-ops/Quantum-Learnathon-/pull/5), merged) and in a browser dashboard.

Everything runs on one laptop: CPU only, no cloud, no GPU, and no LLM required.

![Complete workflow](backend/docs/complete-workflow.png)

---

## Contents
1. [The idea in simple words](#1-the-idea-in-simple-words)
2. [What happens on one request](#2-what-happens-on-one-request)
3. [Architecture](#3-architecture)
4. [What each pull request added, and how](#4-what-each-pull-request-added-and-how)
5. [Measured results](#5-measured-results)
6. [Honest limits](#6-honest-limits)
7. [The VR side: what exists and what is still to build](#7-the-vr-side-what-exists-and-what-is-still-to-build)
8. [Setup](#8-setup)
9. [Run it: every terminal, copy-paste](#9-run-it-every-terminal-copy-paste)
10. [Recording the demo video](#10-recording-the-demo-video)
11. [Troubleshooting](#11-troubleshooting)
12. [Repository layout](#12-repository-layout)

---

## 1. The idea in simple words

Think of a quantum chip as a **small town of 7 houses** (qubits) joined by **roads** (links). A quantum program is a
list of conversations: "house A must talk to house D". Two houses can only talk if a road joins them. When they are
not neighbours, people **swap houses** with a neighbour, step by step, until they sit side by side. Each swap is a
**SWAP gate**, and each one is a little risky: noise can scramble the message. So the best plan uses the
**fewest, safest swaps**.

- **Digital twin:** an exact copy of the town, using real calibration data from IBM chips: which roads exist and how
  bumpy each one is.
- **Our router:** a maps app for messengers. It searches for the plan with the fewest swaps and says how sure it is,
  for example: "no shorter plan exists" (proven), or "at least 95% sure no shorter plan exists" (calibrated).
- **Beni's paper ("Only the Best Route Matters"):** the trick that keeps that search fast *and* safe. A learned model
  guesses how many swaps are still needed. That guess is **calibrated only on the states along the best route**, so
  the risk of throwing away the best plan stays below a promised level (5%).
- **What-if engineering:** cut a road or make it bumpy, and the agent re-plans from its last answer in milliseconds.
- **City room:** the same pipeline answers a real-sounding question. Where should the police put traffic lights in a
  7-junction city? Each junction becomes a qubit and each road becomes a gate.

## 2. What happens on one request

| # | Stage (agent loop) | What the code does |
|---|---|---|
| 1 | **Plan** | Turns "create a 5-qubit GHZ state" into a circuit spec. Templates by default; optional local or free LLM (strictly checked). |
| 2 | **Pick a chip** | Tries a quick route on every IBM chip that fits and estimates success from each chip's own error rates, then picks the best one. |
| 3 | **Generate** | Exact branch-and-bound SWAP search with the calibrated learned floor, plus a certificate. Certified memory reuses proven bounds after faults. |
| 4 | **Baselines** | Qiskit's LightSABRE (level 2) and Qiskit level 3 route the same circuit on the same chip. |
| 5 | **Simulate** | Qiskit Aer density-matrix simulation with the chip's real noise, for every router. |
| 6 | **Verify** | Exact equivalence check (same result as the original circuit), state fidelity, parity. |
| 7 | **Explain** | Plain sentences built from the search trace (no invented facts). |
| 8 | **Refine** | If the search hit its time limit, search again. After a hardware change, warm re-route from the old plan. |

## 3. Architecture

```
 VR headset (three.js WebXR, to be built)      Browser dashboard (built, for the video)
                 \                                  /
                  one WebSocket  ws://localhost:8000/ws   (versioned JSON events, replay after reconnect)
                                  |
   FastAPI gateway + command handler + event bus + SQLite event log
                                  |
   Agent loop (LangGraph stages, deterministic tools):
     Planner -> Chip picker -> Certified router -> Baselines -> Aer simulator -> Verifier -> Explainer -> Refine
     Digital twins: chip twin (7 IBM chips), city twin (7 junctions)      Certified memory      LOD planner (stretch)
                                  |
   Offline (before the event): solve small instances exactly -> train floor (LightGBM) -> calibrate -> model files
```

More diagrams are in `backend/docs/` and in the project files. The message contract is in
[`backend/CONTRACT.md`](backend/CONTRACT.md).

## 4. What each pull request added, and how

| PR | What it added | How it was done |
|---|---|---|
| [#1](https://github.com/beniel292-ops/Quantum-Learnathon-/pull/1) **Backend foundation** | Digital twin of IBM Perth (7 qubits). Exact SWAP router with learned floor and certificate. LightSABRE baseline. Aer noisy simulator and exact verifier. Warm re-route after a cut. FastAPI WebSocket gateway with event log and replay. Agent loop. Explanations. Fixtures for the VR app. | The twin is built from Qiskit's `FakePerth` calibration. The router is a depth-first branch-and-bound with a proven floor and symmetry pruning; a LightGBM floor is compiled to plain Python and calibrated with the paper's best-route conformal method (per-depth, joint and per-node variants measured). Training data comes from instances solved exactly. |
| [#2](https://github.com/beniel292-ops/Quantum-Learnathon-/pull/2) **Every diagram box + steps 2, 3, 5** | Qiskit level 3 baseline. Density-matrix simulation with state fidelity and parity. Certified memory. One-command offline pipeline. Optional LLM planner (Ollama or a free OpenAI-compatible API) with template fallback. Live 21-check contract test. First-live-session checklist. Stretch LOD planner. | Memory stores proven bounds (valid on any chip with fewer links) and plans (valid on any chip with more links) in SQLite. The LLM only fills a JSON spec that is strictly checked. The LOD planner is a multiple-choice knapsack solved exactly by dynamic programming, compared with the paper's safe-bound B&B, greedy and distance-only. |
| [#3](https://github.com/beniel292-ops/Quantum-Learnathon-/pull/3) **City traffic lights** | Toy 7-junction city twin; "where should lights go?" becomes a QUBO, then a QAOA circuit, which is routed, simulated, decoded and checked against brute force. City edits re-plan automatically. Workflow diagram and VR addendum PDF. | Delay model: queues grow with traffic squared; a light gives a fixed wait; two lights on one road add a double stop; new lights cost money. Junction = qubit, road = RZZ gate. QAOA angles (p = 2) are optimised on the laptop with an exact state-vector. All 128 plans are also brute-forced. |
| [#4](https://github.com/beniel292-ops/Quantum-Learnathon-/pull/4) **Automatic chip choice** | Catalog of 7 IBM fake chips (5 and 7 qubits). The agent picks the chip per request. Clear "too big" error above 7 qubits. | Quick greedy route on every chip, success estimated from that chip's own error rates; the smaller chip wins within 2 points. An edited chip is kept so fault tests stay meaningful. The learned floor is used only on the 7-qubit H shape it was trained on. |
| [#5](https://github.com/beniel292-ops/Quantum-Learnathon-/pull/5) **VR headset app** (by the VR teammate, merged) | The `vr/` client: rooftop scene in a night city, chip table, scoreboard, explanation, agent-loop ring, status pills, controls, billboard with live SWAPs. Input by controllers, hand tracking (pinch, poke) and mouse. Optimistic twin edits with rollback. Optimised vs naive rendering with a live performance overlay. Fully offline. | three.js + WebXR + Vite + TypeScript, runs in the Quest Browser over USB (`adb reverse`), live mode `?source=live` talks to this backend. Checked here: `npm test` 26 passed, type check clean, and `?source=live` connects to this backend's WebSocket. Not yet tried on a real headset with the newest backend messages. |
| [#6](https://github.com/beniel292-ops/Quantum-Learnathon-/pull/6) **Demo dashboard + this README** | Redesigned browser dashboard with a one-click guided demo and captions, favicon, and this README. | One HTML file, no build step, no dependencies: plain JavaScript + SVG talking to the same WebSocket the VR app will use. The old mock client is still at `/mock`. |

## 5. Measured results

**Router vs Qiskit (557 test circuits on the 7-qubit chip, promised risk 5%).**

| Search mode | Best plan missed | Search nodes (vs proven) | Time (vs proven) |
|---|---|---|---|
| Proven only | 0% | 1.00 | 1.00 |
| Per-depth calibration (paper) | 0.2% | 0.42 | 0.53 |
| **Joint calibration (live default)** | **1.3%** | **0.03** | **0.17** |
| Per-node calibration | 2.0% | 0.03 | 0.16 |
| Raw model, no calibration | 30.9% | n/a | n/a |

- LightSABRE was already optimal on 91% of these circuits and used 3.6% more SWAPs in total. Our gains are on QFT and
  QAOA circuits: QFT-5 4 vs 5 SWAPs, QFT-7 11 vs 12, QAOA-7 ring 3 vs 4.
- **Does fewer SWAPs give a better simulated result?** Yes, when we actually save SWAPs (exact noisy fidelity on
  Perth): QFT-5 **0.80 vs 0.67**, QAOA-7 0.77 vs 0.73, QFT-7 0.55 vs 0.54. When both use the same number of SWAPs the
  results are about equal (GHZ-5 identical; Heisenberg-7 0.384 vs 0.390, slightly worse for us).
- Warm re-route after a link cut: tens of milliseconds, always optimal in our tests.

**City traffic lights (toy numbers).** The best plan puts lights at Market Square, Station Road and Riverside. The
average wait goes from 23.5 s to 16.1 s (31% less). If Harbour Bridge traffic doubles, the light moves from Riverside
to Harbour Bridge (33.6 s → 19.1 s). The quantum answer matched brute force in both cases. On the noisy chip, the best
plan came up in 27% of shots with our route, 26% with LightSABRE's, and 52% noise-free.

**LOD planner (stretch, 200 scenes, placeholder costs).** The exact DP was optimal on every scene (median 104 ms) and is
what the server uses. Greedy reached 96% of optimal in 4 ms. The paper's learned ceiling kept its 5% promise (2.6%
misses) but was slower than the proven one at this depth, so it is not used live.

Full tables: [`backend/results/EVAL.md`](backend/results/EVAL.md), [`backend/results/LOD_EVAL.md`](backend/results/LOD_EVAL.md).

## 6. Honest limits

- **Max 7 qubits.** The next IBM fake chips have 15–16 qubits; a density-matrix simulation of 16 qubits needs about
  64 GB of memory, and the exact search grows far beyond a laptop. Bigger chips are future work (and would use the
  cloud).
- On 7 qubits LightSABRE is already very good. Our clear wins are the **certificate**, the **speed-up from the
  calibrated floor**, and **fast warm re-routing**, plus 1–2 fewer SWAPs on QFT/QAOA.
- The calibrated promise (≤ 5% risk) holds for circuits like the calibration set, on the 7-qubit H shape. On other
  chip shapes the router uses proven floors only (still exact, just slower).
- The city is a toy: made-up traffic and a simple delay model. With 7 junctions, a laptop checks all 128 plans in about
  2 ms, so this shows the pipeline working, not a quantum speed-up.
- The LLM planner is optional and was tested against mocked endpoints. Try a real model before relying on it in the demo.
- LOD numbers use placeholder costs until the headset measures real ones.

## 7. The VR side: what exists and what is still to build

**The headset app exists in [PR #5](https://github.com/beniel292-ops/Quantum-Learnathon-/pull/5) (folder `vr/`, now
merged).** It was built against the first version of the contract. The backend has grown since then, so a few
newer messages are not shown in VR yet.

| In the backend (this repo, merged) | In the VR app (PR #5) | Still to do in VR |
|---|---|---|
| WebSocket contract v1, checked live by `tools/contract_check.py` (21 checks) | Live mode (`?source=live`) and mock replay | Run the 21-check list from `docs/FIRST_LIVE_SESSION.md` against the real backend |
| Chip twin, cut/noise/restore edits, warm re-route | Chip table, link menu (cut, restore, error slider), optimistic edits with rollback | — |
| Agent loop `status.stage`, scoreboard events, certificate, explanation | Agent-loop ring, scoreboard, explanation, billboard | Show the third router (`qiskit-l3`) |
| Recorded fixtures in `backend/fixtures/` (real backend output) | Uses placeholder fixtures in `vr/public/fixtures/` | Copy the real fixtures over (`run_ghz5_cut.jsonl`, `run_city_traffic.jsonl`, `run_ghz3_autochip.jsonl`, ...) |
| Automatic chip choice: `chip.selected` with the new twin (5- or 7-qubit chips) | 7-qubit H chip | Rebuild the chip table when `switched` is true |
| City twin: `city.layout`, `city.strategy`, `cmd.city_edit` | — | City room as a tabletop (see `backend/docs/VR-Addendum-City-Room.pdf`) |
| LOD planner: `cmd.pose` → `lod.plan`, `perf.costs` | Own optimised vs naive render modes + live perf overlay | Optionally send `perf.costs` / `cmd.pose` to use the backend's exact LOD plan |
| Browser dashboard at http://localhost:8000 (monitor mirror, video) | — | — |

Guides for the VR teammate: [`backend/CONTRACT.md`](backend/CONTRACT.md),
[`backend/docs/FIRST_LIVE_SESSION.md`](backend/docs/FIRST_LIVE_SESSION.md),
[`backend/docs/VR-Addendum-City-Room.pdf`](backend/docs/VR-Addendum-City-Room.pdf) and the handbook PDF.

## 8. Setup (from zero, copy-paste)

You need **Python 3.12** (3.13 also works; **not 3.14**, some pinned packages have no wheels for it yet), git,
Node.js 20 or newer (only for the VR app), and about 2 GB of disk. Run the blocks below once, in order.

### Mac (Terminal)
```bash
# 1. Tools (skip any you already have)
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"   # Homebrew
brew install git uv libomp node android-platform-tools   # libomp is required by LightGBM; adb comes with platform-tools

# 2. Get the code
cd ~
git clone https://github.com/beniel292-ops/Quantum-Learnathon-.git
cd Quantum-Learnathon-/backend

# 3. Python 3.12 environment + packages
uv venv --python 3.12 .venv
source .venv/bin/activate
uv pip install --only-binary :all: -r requirements.txt   # wheels only, nothing to compile

# 4. Check it works (should end with "120 passed")
python -m pytest -q

# 5. VR app packages and its own tests (should end with "26 passed")
cd ../vr
npm install
npm test
```

### Windows (PowerShell)
```powershell
# 1. Tools (skip any you already have)
winget install --id Git.Git -e
winget install --id Python.Python.3.12 -e
winget install --id OpenJS.NodeJS.LTS -e
winget install --id Google.PlatformTools -e      # adb (or use the one inside Meta Quest Developer Hub)
# close and reopen PowerShell so the new tools are on PATH
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned   # lets you activate the venv; answer Y

# 2. Get the code
cd ~
git clone https://github.com/beniel292-ops/Quantum-Learnathon-.git
cd Quantum-Learnathon-\backend

# 3. Python 3.12 environment + packages
py -3.12 -m venv .venv
.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
pip install --only-binary :all: -r requirements.txt

# 4. Check it works (should end with "120 passed")
python -m pytest -q

# 5. VR app packages and its own tests (should end with "26 passed")
cd ..\vr
npm install
npm test
```

The trained models are already in `backend/models/`; you only need the offline pipeline to retrain.
To get updates later: `cd ~/Quantum-Learnathon- && git pull`, then repeat step 3 (packages) and `npm install` in `vr/`.

## 9. Run it: every terminal, copy-paste

Each block is one terminal window. Start Terminal 1 first and leave it running.

### Mac
```bash
# Terminal 1: backend server (leave running; Ctrl+C stops it)
cd ~/Quantum-Learnathon-/backend && source .venv/bin/activate
QFORGE_FRESH=1 uvicorn qforge.server:app --host 127.0.0.1 --port 8000   # QFORGE_FRESH=1 = clean start, drop old edits

# Terminal 2: browser dashboard (for the monitor and the video)
open "http://localhost:8000/#guided"      # #guided starts the guided demo; plain http://localhost:8000 to click yourself

# Terminal 3: live contract check (21 checks, should print "21/21 checks passed")
cd ~/Quantum-Learnathon-/backend && source .venv/bin/activate
python tools/contract_check.py

# Terminal 4 (optional): command-line demo: GHZ run, cut a link, warm re-route
cd ~/Quantum-Learnathon-/backend && source .venv/bin/activate
python tools/mock_client.py demo

# Terminal 5: VR app dev server (leave running)
cd ~/Quantum-Learnathon-/vr
npm run dev -- --host --port 5173

# Terminal 6: connect the Quest over USB (run again after unplugging or headset sleep)
adb devices                    # the Quest must be listed as "device"; accept "Allow USB debugging" inside the headset
adb reverse tcp:8000 tcp:8000  # headset -> backend
adb reverse tcp:5173 tcp:5173  # headset -> VR app
# In the Quest Browser open:  http://localhost:5173/?source=live   then press "Enter VR"
# Test without a headset in a laptop browser:  open "http://localhost:5173/?source=live"
```

### Windows (PowerShell)
```powershell
# Terminal 1: backend server (leave running; Ctrl+C stops it)
cd ~\Quantum-Learnathon-\backend; .venv\Scripts\Activate.ps1
$env:QFORGE_FRESH="1"; uvicorn qforge.server:app --host 127.0.0.1 --port 8000

# Terminal 2: browser dashboard
start "http://localhost:8000/#guided"

# Terminal 3: live contract check (should print "21/21 checks passed")
cd ~\Quantum-Learnathon-\backend; .venv\Scripts\Activate.ps1
python tools\contract_check.py

# Terminal 4 (optional): command-line demo
cd ~\Quantum-Learnathon-\backend; .venv\Scripts\Activate.ps1
python tools\mock_client.py demo

# Terminal 5: VR app dev server (leave running)
cd ~\Quantum-Learnathon-\vr
npm run dev -- --host --port 5173

# Terminal 6: connect the Quest over USB
adb devices
adb reverse tcp:8000 tcp:8000
adb reverse tcp:5173 tcp:5173
# if "adb" is not found, use Meta Quest Developer Hub's copy:
#   & "C:\Program Files\Meta VR Developer Hub\resources\bin\adb.exe" reverse tcp:8000 tcp:8000   (and tcp:5173)
# In the Quest Browser open:  http://localhost:5173/?source=live   then press "Enter VR"
```

Other useful addresses: `http://localhost:8000/mock` (old simple mock client), `http://localhost:5173` (VR app replaying
its recording, no backend needed), `http://localhost:5173/?source=live&emulate=1` (emulated Quest 3 with hands in a
laptop browser).

**Optional: local LLM planner (Ollama).** Install Ollama from https://ollama.com, then:
```bash
ollama pull qwen2.5:3b
QFORGE_LLM=ollama uvicorn qforge.server:app --port 8000                     # Mac, in Terminal 1 instead
$env:QFORGE_LLM="ollama"; uvicorn qforge.server:app --port 8000             # Windows, in Terminal 1 instead
```
A free hosted model works too: `QFORGE_LLM=openai`, `QFORGE_LLM_URL=https://api.groq.com/openai/v1`,
`QFORGE_LLM_API_KEY=<your key>` (set it in the shell; never commit it). If the LLM is slow or wrong, the templates answer.

**Retrain (optional, offline, ~10–15 min):**
```bash
python training/pipeline.py --quick      # 2-minute smoke run
python training/pipeline.py --eval       # full: solve exactly -> train floor -> calibrate -> evaluate
python training/lod_pipeline.py          # LOD stretch evaluation
python tools/make_fixtures.py            # re-record fixtures for the VR app
```

## 10. Recording the demo video

1. Start the server fresh: `QFORGE_FRESH=1 uvicorn qforge.server:app --port 8000`.
2. Open http://localhost:8000 in a browser window about 1600 × 1000, and zoom to 90% if needed.
3. Start screen recording, then press **▶ Guided demo**. It runs for about 2 minutes with captions:
   ask → chip choice → route + certificate → scoreboard → cut a link → re-plan → repair → city lights → traffic change → summary.
4. Or click through steps 1–6 on the left yourself and narrate. Every button sends the same messages the VR app will send.

## 11. Troubleshooting

| Problem | Fix |
|---|---|
| `pip install` fails, or odd import errors | Check `python --version` inside the venv: use 3.12 or 3.13, not 3.14 (`python3.12 -m venv .venv`, or `uv venv --python 3.12`). |
| `Library not loaded: libomp.dylib` (Mac, LightGBM) | `brew install libomp` |
| `Failed to build cryptography` / `maturin ... cargo rustc` errors, then `No module named pytest` | You have an old copy of `requirements.txt`. Run `git pull`: the app no longer needs `qiskit-ibm-runtime` (which pulled in `cryptography`, with no wheel for Intel Macs or Rosetta Python). Then `uv pip install --only-binary :all: -r requirements.txt` (or `pip install --only-binary :all: -r requirements.txt`) so nothing is ever compiled. |
| Port 8000 already in use | Stop the other server, or run on `--port 8001` and open http://localhost:8001 |
| Browser says "reconnecting…" | The server is not running, or it crashed. Check terminal 1. |
| `stale_version` error | The twin or city changed since your last view. The dashboard refreshes itself, so press the button again. |
| `infeasible` after cutting 1–3 or 3–5 | That cut splits the 7-qubit chip in two. Restore the chip. |
| `too_big` | More than 7 qubits, which no chip in the catalog can run. |
| Old state shows up | Start with `QFORGE_FRESH=1`, or delete `backend/qforge_events.sqlite`. |
| Windows: script activation blocked | `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` |

## 12. Repository layout

```
vr/                  headset app (PR #5): three.js + WebXR + Vite + TypeScript
backend/
  qforge/            server.py (gateway), orchestrator.py (agent loop), planner.py, chips.py, twin.py, city.py,
                     router/ (exact search, learned floor, calibration), quantum.py (routing, Aer, verifier),
                     memory.py, explain.py, lod/ (stretch), contract.py (message models)
  tools/             demo.html (dashboard), mock_client.html (/mock), mock_client.py, contract_check.py, make_fixtures.py
  training/          pipeline.py, gen_data.py, train.py, evaluate.py, lod_pipeline.py
  models/            trained floor + calibration + manifest (loaded at startup)
  fixtures/          recorded messages for the VR app
  results/           EVAL.md, LOD_EVAL.md
  docs/              complete-workflow.png, VR-Addendum-City-Room.pdf, FIRST_LIVE_SESSION.md
  tests/             120 tests incl. a live server + contract check
  CONTRACT.md        the WebSocket contract (v1)
  README.md          backend reference (env vars, module table)
```
