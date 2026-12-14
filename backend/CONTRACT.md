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
| `hello` | `protocol`, `server`, `twin` (full snapshot), `last_seq`, `templates`, `router_mode` (`calibrated`/`proven-only`), `delta`, `model` (which calibrated model is loaded, or null), `city` (city layout, same shape as `city.layout`), `chips` (catalog: `chip`, `label`, `n_qubits`, `shape`, `mean_cx_err`, `mean_readout_err`), `chip_select`: "auto" |
| `twin.updated` | `version`, `base_version`, `edit` {op,target,value?}, `kind` (`topology_down`/`topology_up`/`noise`), `components` (connected parts), `split`, `twin` (full snapshot) |
| `run.started` | `template`, `params`, `prompt?`, `n_qubits`, `gates_2q`, `routers`, `twin_version`, `mode`; on a re-route also `reroute_of`, `reason`; `chip`; for the city template also `city_version` |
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

Error codes: `too_big` (needs more qubits than the chosen or largest chip), `bad_message`, `bad_version`, `bad_request`, `unknown_type`, `stale_version`, `unknown_link`, `already_cut`, `bad_op`, `bad_target`, `bad_value`, `infeasible`, `no_plan`, `baseline_failed`, `internal`.

## Headset -> server
| type | payload |
|---|---|
| `cmd.run` | `template` + `params`, or `prompt`; optional `router_mode` ("calibrated" default, "proven-only"), `time_limit_s` (default 2), `chip` ("auto" default, or a catalog name such as "FakePerth") |
| `cmd.twin_edit` | `base_version`, `op` (`cut_link`, `set_link_err`, `set_qubit_err`, `restore`), `target` ({a,b} or {q}; `{}` with restore = restore all), `value` |
| `cmd.resume` | `last_seq` |
| `ping` / `pong` | `{}` |

Templates: `ghz` {n, shape: star|chain}, `qft` {n}, `qaoa` {n, p, graph: ring|random, seed}, `bv` {n, secret}, `known_optimal` {}, `heisenberg` {n, steps}, `random` {n, m, seed}, `city` {p: 1-3, default 2}.
After a topology or noise edit the backend re-routes the last circuit automatically (a new run with `reroute_of`).

## Chip catalog and automatic chip choice
The backend holds 7 fake IBM chips with real calibration data: Manila (5, line), Quito (5, T), Yorktown (5, bow-tie),
Perth, Lagos, Nairobi, Jakarta (7, H). **The maximum is 7 qubits**: the next fake IBM chips have 15-16 qubits, too big for
the exact router and the density-matrix simulator on one laptop.

On every new `cmd.run` (not on re-routes) the server sends **`chip.selected`** right after `status(generate)` and before
`run.started`: `chosen`, `label`, `needed_qubits`, `max_qubits`, `reason` (one plain sentence), `mode` ("auto" or the
requested chip), `switched`, `kept_current`, `router_floor` ("calibrated" only on the 7-qubit H shape the floor was
trained on, else "proven-only"), `candidates` [{`chip`, `label`, `n_qubits`, `shape`, `mean_cx_err`, `mean_readout_err`,
`fits`, `est_success`, `greedy_swaps`, `why`}], `twin` (full snapshot of the chip now in use), `time_ms`.

Rule for "auto": among chips that fit, take the highest estimated success (quick greedy route on that chip's own error
rates); within 2 points, the smaller chip wins. If the user has edited the current chip (cut link, error change), auto keeps
it so the fault test happens on that chip; if it no longer fits, `error` `infeasible` says to restore a link.
**When `switched` is true, rebuild the chip view from `twin`** (qubit count, positions, links; `twin_id` changes and the
twin `version` goes up by 1, so edits for the old chip get `stale_version`). Positions are in chip units like before.
Fixtures: `fixtures/chips_catalog.json` (every chip's twin), `fixtures/run_ghz3_autochip.jsonl`.

## City traffic-light twin (implemented)
A toy 7-junction city. The question "where should the police add traffic lights?" becomes a QUBO, then a
QAOA circuit (junction i = logical qubit i, open road = one RZZ gate), routed, simulated and decoded by the
normal agent loop. Every answer is also checked by brute force (128 plans); no quantum speed-up is claimed.

| direction | type | payload |
|---|---|---|
| headset -> server | `cmd.run` | `{"template": "city", "params": {"p": 2}}` or a prompt like "where should the police add traffic lights?" |
| headset -> server | `cmd.city_edit` | `base_version`, `op`: `set_flow` (`a`, `b` junctions of a road, `value` cars/hour, 0 closes it), `set_light` (`junction`, `value` 1/0 = a light exists today), `restore`. If the last run was the city, it is planned again automatically |
| server -> headset | `city.layout` | `city_id`, `version`, `junctions` [{`id`, `name`, `pos` [x,y] metres, `light`, `load_vph`, `qubit`, `wait_no_light_s`}], `roads` [{`a`, `b`, `flow_vph`, `open`}], `model` (delay-model constants), `encoding`. Sent on every city edit and at the start of each city run |
| server -> headset | `city.strategy` | `city_version`, `lights` (junction ids with a light in the plan), `add`, `remove`, `names`, `matches_exact`, `exact` {`lights`, `cost`, `method`, `time_ms`}, `qaoa` {`p`, `gammas`, `betas`, `p_optimal_ideal`, `approx_ratio_ideal`}, `quantum` {router: {`p_optimal`, `found_optimal`, `best_sample`, `approx_ratio`, `shots`}}, `metric` {`before`, `after` (each `avg_wait_s`, `total_delay_car_h_per_h`, `lights`, `per_junction_wait_s`, `double_stops_cars_per_h`), `saved_pct`}, `per_junction` [{`id`, `name`, `load_vph`, `light_before`, `light_after`, `wait_before_s`, `wait_after_s`}], `note` |

Order in a city run: `status(plan)`, `city.layout`, `run.started`, routing events, `sim.done` ×3, `city.strategy`,
`verify.done` ×3, `explain.done` (city sentences first, then the routing story).
City error codes: `stale_version`, `bad_target`, `bad_request`.
Fixtures: `fixtures/city_toy7.json` (layout), `fixtures/run_city_traffic.jsonl` (plan, then Harbour Bridge traffic doubles: the light moves from Riverside to Harbour Bridge).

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
