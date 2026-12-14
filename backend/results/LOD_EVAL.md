# LOD stretch goal: safe-bound detail planning, honest check

200 synthetic test scenes (50-75 objects: qubits, links, arcs, tokens, labels, panels), budget 35-70% of the full-detail cost, **placeholder cost numbers** until the headset's measured `perf.costs` table exists. Promised risk delta = 0.05 (joint best-route calibration over 10 depth buckets, 300 calibration scenes). Ground truth = exact DP.

| method | optimal plans | mean quality vs optimum | worst | over budget | median ms | 95th pct ms |
|---|---|---|---|---|---|---|
| exact DP | 100% | 1.0000 | 1.0000 | 0% | 104 | 188 |
| B&B, proven LP ceiling (150 ms cap) | 48% | 0.9801 | 0.8599 | 0% | 151 | 153 |
| B&B, calibrated learned ceiling (150 ms cap) | 16% | 0.9698 | 0.8599 | 0% | 167 | 194 |
| B&B, proven ceiling (5 s cap) | 86% | 0.9935 | 0.8644 | n/a | 222 | 5002 |
| B&B, learned ceiling (5 s cap) | 62% | 0.9848 | 0.8599 | n/a | 2636 | 5040 |
| greedy value-per-ms | 2% | 0.9619 | 0.8599 | 0% | 4 | 8 |
| distance only (fallback) | 0% | 0.6714 | 0.4679 | 26% | 0 | 0 |

bnb_proven_5s: finished on 172/200 scenes; on finished scenes the optimum was missed 0 times (0.0%, promise 5% for the learned one).

bnb_learned_5s: finished on 117/200 scenes; on finished scenes the optimum was missed 3 times (2.6%, promise 5% for the learned one).

## Reading this honestly
- The exact DP solves every scene and is the right production choice if its time fits the pose rate (5 per second = 200 ms per plan; median 104 ms, 95th percentile 188 ms here).
- Branch-and-bound with the LP ceiling is slow on some scenes because draw-call overheads make the LP loose. In theory the learned ceiling should cut that; measured here it did not: a plan is about 60 decisions deep, the 5% risk is spread over all of them, so the calibrated margins stay wide and the learned search ends up slower and less often optimal than the proven one. The paper's method kept its promise (misses stayed under 5%) but does not earn its place for LOD; the exact DP does.
- Distance-only ignores the budget, so it can go over the frame budget; greedy never does and is close.
- Re-run with the measured cost table before claiming anything about the real headset.
