# Q-Forge XR message contract, v1 (frozen)

One WebSocket: `ws://localhost:8000/ws` (over USB with `adb reverse tcp:8000 tcp:8000`).
Code: `qforge/contract.py` (pydantic models, `validate_message`). Recorded examples: `fixtures/`.

## Rules
- Every message, both directions: `{"v":1, "seq":N, "type":"...", "ts":ms, "run_id":"r-0001"|null, "payload":{...}}`.
- Server `seq` is global and gap-free; it is the event log key. `hello` is not logged: its `seq` equals `last_seq`.
  Heartbeat `ping`/`pong` are not logged either (they repeat the current seq). Client `seq` is ignored.
- `ts`: Unix epoch ms live; ms since start of recording in fixtures.
- Client applies events in `seq` order and drops any event whose `seq` it already applied (replay can overlap live events).
- Adding an optional payload field is allowed in v1. Renaming/removing/changing a field means `v: 2` and new fixtures, agreed by both of us.

## Server -> headset
| type | payload |
|---|---|
| `hello` | `protocol`, `server`, `twin` (full snapshot), `last_seq`, `templates`, `router_mode` (`calibrated`/`proven-only`), `delta`, `model` (which calibrated model is loaded, or null) |
| `twin.updated` | `version`, `base_version`, `edit` {op,target,value?}, `kind` (`topology_down`/`topology_up`/`noise`), `components` (connected parts), `split`, `twin` (full snapshot) |
| `run.started` | `template`, `params`, `prompt?`, `n_qubits`, `gates_2q`, `routers`, `twin_version`, `mode`; on a re-route also `reroute_of`, `reason` |
| `route.progress` | `router`, `candidates` (≤20 × {`path`: [[a,b],...] SWAP links, `cost`}), `nodes`, `best` (null until a plan exists) |
| `route.done` | `router`:"certified", `cost` (SWAPs), `proven_lower_bound`, `guarantee` {`mode`: proven/calibrated/anytime, `delta`}, `initial_layout`, `swaps`, `final_layout`, `cx`, `depth`, `nodes`, `time_ms`, `reroute`, `previous_cost`, `warm`, `tie_break`, `memory` {`lower_bound`, `plan_reused`, `entries`} |
| `baseline.done` | `router`: "lightsabre" (Qiskit default, level 2) or "qiskit-l3" (level 3), `label`, `cost`, `initial_layout`, `swaps`, `final_layout`, `cx`, `depth`, `time_ms`. Two events per run; a two-column scoreboard can ignore `qiskit-l3` |
| `sim.done` | `router`, `fidelity` (Hellinger, sampled counts incl. readout noise), `state_fidelity` (Aer density matrix vs ideal state), `success_estimate`, `parity` {`ideal`, `measured`}, `shots`, `method` (one event per router) |
| `verify.done` | `router`, `equivalent` (exact unitary check), `adjacency_ok`, `fidelity`, `state_fidelity`, `parity`, `parity_ok` (one event per router) |
| `explain.done` | `sentences` [str], `source`:"trace" |
| `status` | `stage` (plan/generate/simulate/analyze/refine/idle, drives the agent-loop ring), `labels` (e.g. "proven-only", "using template", "chip split"), `mode?`, `planner?`, `text?` |
| `error` | `code`, `message`, `command` (the rejected message, or null) |

`initial_layout[i]` = physical qubit holding logical qubit i at the start; `final_layout` the same at the end.
Guarantee modes: `proven` (delta 0, optimum proven), `calibrated` (optimal with probability ≥ 1−delta on circuits like the calibration set; `proven_lower_bound` is still a hard bound), `anytime` (time limit hit; best plan so far plus a proven lower bound).

Error codes: `bad_message`, `bad_version`, `bad_request`, `unknown_type`, `stale_version`, `unknown_link`, `already_cut`, `bad_op`, `bad_target`, `bad_value`, `infeasible`, `no_plan`, `baseline_failed`, `internal`.

## Headset -> server
| type | payload |
|---|---|
| `cmd.run` | `template` + `params`, or `prompt`; optional `router_mode` ("calibrated" default, "proven-only"), `time_limit_s` (default 2) |
| `cmd.twin_edit` | `base_version`, `op` (`cut_link`, `set_link_err`, `set_qubit_err`, `restore`), `target` ({a,b} or {q}; `{}` with restore = restore all), `value` |
| `cmd.resume` | `last_seq` |
| `ping` / `pong` | `{}` |

Templates: `ghz` {n, shape: star|chain}, `qft` {n}, `qaoa` {n, p, graph: ring|random, seed}, `bv` {n, secret}, `known_optimal` {}, `heisenberg` {n, steps}, `random` {n, m, seed}.
After a topology or noise edit the backend re-routes the last circuit automatically (a new run with `reroute_of`).

## LOD stretch goal (implemented)
| direction | type | payload |
|---|---|---|
| headset -> server | `perf.costs` | `types` {type: [{`quality`, `gpu_ms`, `overhead_ms`} per level, full -> hidden]}, `budget_ms?`. Send once after measuring. A hidden level is added if missing |
| headset -> server | `cmd.pose` | `pos` [x,y,z], `forward` [x,y,z], `fov_deg`, `objects?` [{`id`, `type`, `pos`, `route?`, `selected?`}] (send objects once and when the scene changes), `budget_ms?`. 5 per second |
| server -> headset | `lod.plan` | `plan_id`, `levels` {id: level}, `predicted_ms`, `budget_ms`, `quality`, `solver` (`exact-dp`, or `greedy` above 200 objects), `guarantee`, `solve_ms`, `costs` (`measured`/`placeholder`) |

`lod.plan` goes only to the headset that sent the pose and is not logged (its `seq` repeats the current seq).
While a plan is being computed, newer poses are dropped. If no plan arrives for 500 ms, use distance-based detail.
Example messages: `fixtures/lod_example.json`.

## Important chip fact
The 7-qubit chip is a tree. Cutting a middle link (1–3 or 3–5) splits it into parts of 3 and 4 qubits, so circuits on 5+ qubits get `error` code `infeasible`. Use an outer link (0–1, 1–2, 4–5, 5–6) for the demo cut.
