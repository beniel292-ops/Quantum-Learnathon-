# Contract questions for Beni

The headset app follows the WebSocket contract in the handbook (section 8) and does
not change it. Where the contract does not pin something down, the app makes the
smallest assumption, keeps all parsing in `src/protocol/parse.ts`, and never crashes
on a missing or unknown field (it shows "—"). Each assumption is listed here with the
code that depends on it. A one-line answer per question is enough; anything that
differs is a change in `parse.ts` only.

| # | Question | What the app assumes now | Code |
|---|----------|--------------------------|------|
| Q1 | **hello and seq.** Does `hello` carry its own `seq` in the same counter as every other event? Is `payload.last_seq` the server's latest seq at the time of the hello? | Yes to both. A first hello (or one with `last_seq` lower than ours, i.e. a restarted server) starts a new stream from the hello's seq. A hello on reconnect keeps our position, and we send `cmd.resume` if `last_seq` is ahead of us. | `store/store.ts` `applyHello` |
| Q2 | **Resume.** After `cmd.resume {"last_seq": N}`, does the server replay every event with seq > N, in order, with their original seq numbers? | Yes. Events at or below our last applied seq are dropped as duplicates; a gap waits up to 1.5 s, then is skipped and we ask to resume again. | `store/store.ts` `apply`, `tick`; `net/live.ts` |
| Q3 | **Candidates.** Is each `route.progress` candidate `{"path": [[a,b], ...], "cost": n}`, with `path` the links the candidate uses? At most 20 per batch? | Yes. Links may also be `{"a":..,"b":..}`. Candidates beyond 20 are ignored. `best` may be `null` until a route is found. | `protocol/parse.ts` `parseCandidates` |
| Q4 | **Edit targets.** Link edits use `{"a":1,"b":3}` (handbook sample). What is the target of `set_qubit_err`? | `{"qubit": 3}`. When reading we also accept `{"q": 3}`, `{"id": 3}` or a bare number. We always send `{"qubit": n}`. | `protocol/parse.ts` `parseTarget`; `input/linkMenu.ts` |
| Q5 | **set_qubit_err.** Which field does it change, and is `value` absolute (0.031), not a percent? | `readout_err`, absolute. Likewise `set_link_err` sets `cx_err`, absolute. | `store/twin.ts` `applyEdit` |
| Q6 | **Route result fields.** In `route.done` / `baseline.done`, is `cost` the SWAP count? Is `swaps` a count or the list of links swapped on? Names for CX count, depth, elapsed time and the final path? | `cost` = SWAP count when `swaps` is absent. `swaps` may be a number or a list of `[a,b]` (the list places the SWAP tokens; `swap_links` also accepted). CX: `cx` or `cx_count`. Depth: `depth`. Time: `elapsed_ms` or `time_ms`. Path: `path` or `links`. No route: `feasible: false` + optional `reason`. Lower bound: `proven_lower_bound`. | `protocol/parse.ts` `parseResult` |
| Q7 | **sim.done / verify.done.** Field names for fidelity and success estimate, and how do we know which router each belongs to? | `fidelity`; success from `success_est`, `success_estimate` or `success` (0..1). `router` picks the column: a name containing "sabre", "baseline" or "qiskit" goes to the LightSABRE column, anything else to ours. `verify.done` has `equivalent: true/false`. | `protocol/parse.ts` `toEvent`; `store/store.ts` |
| Q8 | **cmd.run params.** What `template` names and `params` does each circuit take? | `ghz` `{"n":5,"shape":"star"}` (handbook sample), `qft` `{"n":5}`, `qaoa` `{"n":5,"p":1}`, `bv` `{"n":5}`, `optimal` `{}`. | `net/manager.ts` `RUN_PARAMS` |
| Q9 | **status shape.** How does `status` report proven-only mode, using-template and backend reconnecting? | Any of `{"mode":"proven_only","active":true}`, `{"modes":["proven_only"]}`, `{"labels":[...]}` or `{"proven_only":true}`. Names: `proven_only` / `proven`, `using_template` / `template`, `reconnecting`. An optional `text` is shown as a message. | `protocol/parse.ts` `parseStatus` |
| Q10 | **error → command.** How does an `error` point at the command it rejects? | `payload.command.seq` (or `command_seq` / `cmd_seq`), `payload.command.type`, optionally `payload.command.payload`. If an error names neither seq nor payload, the oldest pending edit is rolled back. A rejected `cmd.run` rolls back nothing. | `protocol/parse.ts`; `store/store.ts` `onError` |
| Q11 | **Agent loop stages.** There is no stage field, so the ring is derived from event types. OK? | `run.started` → Plan, `route.progress` → Generate, `route.done` / `baseline.done` → Simulate, `sim.done` / `verify.done` / `explain.done` → Analyze, `twin.updated` → Refine. | `store/store.ts` `stageFor` |
| Q12 | **explain.done format.** | `sentences: [...]` (or `lines` / `explanations`), or one `text` string that we split into sentences. | `protocol/parse.ts` `sentences` |
| Q13 | **Handbook sample cut.** Section 8's `twin.updated` sample cuts link 1-3. On the H chip, cutting 1-3 (or 3-5) leaves no connected group of 5 qubits, so GHZ-5 cannot be routed. Is that meant as the "no route possible" case, and does the backend then send `route.done` with `feasible: false`, or an `error`? | The recorded demo (`run_ghz5_cut.jsonl`) cuts **0-1**, which still routes. A second fixture cuts 1-3 and shows "No route possible". The headset also detects this from the twin (largest connected group smaller than the qubits needed). | `store/store.ts` `noRouteReason` |
| Q14 | **Cut link look.** Section 5 says grey/hidden; section 9 says red, then drops out. | Both: the link turns red, drops out over ~300 ms, and the broken-link model appears in dark grey. | `views/board.ts` |
| Q15 | **Re-route time.** Is there a field for it, or should the headset measure it? | `elapsed_ms` of the `route.done` that follows the edit, else `route.done.ts − twin.updated.ts`. | `store/store.ts` |
| Q16 | **twin.updated payload.** Full twin, the edit only, or both? | Either. A full `twin` replaces ours; otherwise the `edit` is applied to our copy; `version` is taken when present. A matching pending local edit is confirmed. | `store/store.ts` `onTwinUpdated` |
| Q17 | **Protocol version.** Is `v` always 1, and does `hello` carry `protocol`? | Yes. A mismatch shows a message; nothing is refused. | `net/live.ts` |
| Q18 | **cmd.twin_edit envelope.** We send `{"v":1,"seq":<our own counter>,"type":"cmd.twin_edit","ts":<ms>,"payload":{"base_version":12,"op":"cut_link","target":{"a":0,"b":1}}}`. Is a separate outgoing seq counter right? | Yes: outgoing `seq` counts our commands only; `error` refers to it (Q10). | `net/live.ts` `send` |

## Placeholder data

`public/fixtures/twin_h7.json`, `run_ghz5_cut.jsonl` and `run_ghz5_cut13.jsonl` are
**FAKE**. They are generated by `npm run fixtures` (`tools/make-fake-fixtures.ts`), every
number in them is made up to exercise the views, and the files say so. Replace them
with real recordings (same file names) when they exist.
