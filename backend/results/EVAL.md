# Q-Forge router evaluation

## Summary (measured 2026-12-14, 4-core cloud container, Python 3.13)
1. **The learned floor keeps its promise and saves work.** At a promised risk of 5%, best-route
   per-depth calibration lost the optimum on 0.2% of 557 held-out circuits with 58% fewer search nodes
   (47% less time); the joint version lost 1.3% with 97% fewer nodes (83% less time). The raw model with no
   calibration lost the optimum 30.9% of the time, so calibration is doing real work.
2. **Honest caveat:** the usual per-node calibration also stayed inside the 5% promise here (2.0%), unlike
   in the paper (28%). On this routing task we can show that best-route calibration works, not that the
   usual recipe fails.
3. **Against LightSABRE:** on a 7-qubit chip, LightSABRE is already optimal on 91% of test circuits and used
   3.6% more SWAPs in total. Gains come from QAOA (62% optimal) and QFT. Demo highlights: QFT-5 4 vs 5 SWAPs,
   QFT-7 11 vs 12, QAOA-7 ring 8 vs 9; GHZ, BV and Heisenberg tie. LightSABRE never beat the exact optimum.
4. **Speed:** QFT-7 goes from 10.6 s (proven only) to 2.3 s (per-depth) and 0.13 s (joint), same answer.
5. **Warm re-route** after an outer-link cut always returned the optimum; when the old plan still met the old
   lower bound it needed zero search nodes.

Test set: 557 held-out instances from the same source as calibration (random GHZ/QFT/QAOA/BV/Heisenberg/random circuits, 4-7 qubits, 7-qubit H chip, 40% with one outer link cut). Target risk delta = 0.05. Ground truth = exact proven-floor search.

## Learned floor: promise kept? work saved?

| Calibration | best answer lost (95% CI) | nodes vs proven | time vs proven | median ms |
|---|---|---|---|---|
| proven | 0.0% [0.0, 0.7] | 1.00 | 1.00 | 25 |
| per_depth | 0.2% [0.0, 1.0] | 0.42 | 0.53 | 29 |
| joint | 1.3% [0.6, 2.6] | 0.03 | 0.17 | 24 |
| per_node | 2.0% [1.1, 3.5] | 0.03 | 0.16 | 23 |
| raw | 30.9% [27.2, 34.8] | 0.01 | 0.10 | 21 |

On the 168 hardest instances (proven search > 2,000 nodes):

| Calibration | lost | nodes vs proven | time vs proven |
|---|---|---|---|
| proven | 0/168 | 1.00 | 1.00 |
| per_depth | 1/168 | 0.42 | 0.50 |
| joint | 6/168 | 0.03 | 0.13 |
| per_node | 8/168 | 0.03 | 0.12 |
| raw | 82/168 | 0.01 | 0.06 |

## Exact optimum vs LightSABRE (test set)

- LightSABRE, Qiskit default (opt level 2, 1 seed): optimal on 91% of instances; extra SWAPs when not optimal: mean 1.02, max 2; total SWAPs 1423 vs optimum 1374 (3.6% more).
- LightSABRE, opt level 3, best of 5 seeds: optimal on 91% of instances; extra SWAPs when not optimal: mean 1.02, max 2; total SWAPs 1424 vs optimum 1374 (3.6% more).

| family | instances | LightSABRE default optimal | mean extra SWAPs (default) |
|---|---|---|---|
| bv | 75 | 100% | 0.00 |
| ghz | 64 | 100% | 0.00 |
| heisenberg | 76 | 100% | 0.00 |
| qaoa | 97 | 62% | 0.38 |
| qft | 80 | 92% | 0.07 |
| random | 165 | 97% | 0.04 |

## Demo circuits (intact chip)

| circuit | 2q gates | optimum SWAPs | LightSABRE default | LightSABRE L3 best-of-5 | CX ours / default | proven ms | calibrated (per-depth) ms | nodes proven -> per-depth |
|---|---|---|---|---|---|---|---|---|
| GHZ-5 star | 4 | 1 | 1 | 1 | 5 / 7 | 30 | 41 | 82 -> 82 |
| GHZ-7 star | 6 | 2 | 2 | 2 | 8 / 12 | 71 | 128 | 902 -> 326 |
| QFT-4 | 6 | 2 | 2 | 2 | 18 / 18 | 8 | 15 | 72 -> 59 |
| QFT-5 | 10 | 4 | 5 | 5 | 32 / 35 | 99 | 52 | 6107 -> 315 |
| QFT-6 | 15 | 8 | 8 | 8 | 54 / 54 | 1880 | 448 | 194897 -> 22328 |
| QFT-7 | 21 | 11 | 12 | 11 | 75 / 78 | 10645 | 2330 | 1203598 -> 192268 |
| Heisenberg-5 x2 | 24 | 0 | 0 | 0 | 48 / 48 | 17 | 16 | 0 -> 0 |
| Heisenberg-6 x2 | 30 | 2 | 2 | 2 | 66 / 66 | 38 | 45 | 92 -> 67 |
| Heisenberg-7 x2 | 36 | 4 | 4 | 4 | 84 / 84 | 136 | 104 | 3244 -> 262 |
| QAOA-6 random p1 | 9 | 4 | 4 | 4 | 30 / 28 | 132 | 96 | 6352 -> 302 |
| QAOA-7 ring p2 | 14 | 8 | 9 | 9 | 52 / 55 | 1416 | 140 | 156074 -> 1784 |
| BV-6 | 5 | 2 | 2 | 2 | 11 / 11 | 35 | 61 | 294 -> 270 |
| Known optimal (triangle) | 3 | 1 | 1 | 1 | 6 / 6 | 3 | 7 | 0 -> 0 |

## Re-route after cutting an outer link: cold vs warm

| circuit | cut | SWAPs before -> after | cold ms | warm ms | cold nodes | warm nodes |
|---|---|---|---|---|---|---|
| GHZ-5 star | 0-1 | 1 -> 1 | 8 | 8 | 43 | 43 |
| GHZ-5 star | 1-2 | 1 -> 1 | 8 | 8 | 55 | 55 |
| GHZ-5 star | 4-5 | 1 -> 1 | 8 | 7 | 62 | 0 |
| GHZ-5 star | 5-6 | 1 -> 1 | 8 | 7 | 62 | 0 |
| QFT-4 | 0-1 | 2 -> 2 | 14 | 11 | 229 | 229 |
| QFT-4 | 1-2 | 2 -> 2 | 10 | 10 | 310 | 310 |
| QFT-4 | 4-5 | 2 -> 2 | 7 | 5 | 103 | 0 |
| QFT-4 | 5-6 | 2 -> 2 | 7 | 5 | 103 | 0 |
| QFT-5 | 0-1 | 4 -> 4 | 94 | 76 | 6266 | 6266 |
| QFT-5 | 1-2 | 4 -> 4 | 82 | 80 | 6690 | 6690 |
| QFT-5 | 4-5 | 4 -> 4 | 58 | 12 | 4160 | 0 |
| QFT-5 | 5-6 | 4 -> 4 | 59 | 11 | 4263 | 0 |
| QFT-6 | 0-1 | 8 -> 8 | 415 | 450 | 48664 | 48664 |
| QFT-6 | 1-2 | 8 -> 8 | 549 | 456 | 52695 | 52695 |
| QFT-6 | 4-5 | 8 -> 8 | 442 | 398 | 42972 | 42972 |
| QFT-6 | 5-6 | 8 -> 8 | 405 | 20 | 45588 | 0 |
| Heisenberg-5 x2 | 0-1 | 0 -> 0 | 10 | 10 | 0 | 0 |
| Heisenberg-5 x2 | 1-2 | 0 -> 0 | 10 | 10 | 0 | 0 |
| Heisenberg-5 x2 | 4-5 | 0 -> 0 | 10 | 10 | 0 | 0 |
| Heisenberg-5 x2 | 5-6 | 0 -> 0 | 10 | 10 | 0 | 0 |
| Heisenberg-6 x2 | 0-1 | 2 -> 2 | 17 | 15 | 44 | 0 |
| Heisenberg-6 x2 | 1-2 | 2 -> 2 | 17 | 16 | 44 | 0 |
| Heisenberg-6 x2 | 4-5 | 2 -> 2 | 18 | 15 | 44 | 0 |
| Heisenberg-6 x2 | 5-6 | 2 -> 2 | 17 | 15 | 44 | 0 |
| QAOA-6 random p1 | 0-1 | 4 -> 4 | 57 | 57 | 3316 | 3316 |
| QAOA-6 random p1 | 1-2 | 4 -> 4 | 55 | 53 | 3176 | 3176 |
| QAOA-6 random p1 | 4-5 | 4 -> 4 | 50 | 51 | 2840 | 2840 |
| QAOA-6 random p1 | 5-6 | 4 -> 4 | 48 | 15 | 2785 | 0 |
| BV-6 | 0-1 | 2 -> 2 | 16 | 13 | 185 | 0 |
| BV-6 | 1-2 | 2 -> 2 | 16 | 11 | 185 | 0 |
| BV-6 | 4-5 | 2 -> 2 | 16 | 13 | 185 | 0 |
| BV-6 | 5-6 | 2 -> 2 | 16 | 12 | 185 | 0 |
| Known optimal (triangle) | 0-1 | 1 -> 1 | 2 | 2 | 0 | 0 |
| Known optimal (triangle) | 1-2 | 1 -> 1 | 2 | 2 | 0 | 0 |
| Known optimal (triangle) | 4-5 | 1 -> 1 | 2 | 2 | 0 | 0 |
| Known optimal (triangle) | 5-6 | 1 -> 1 | 2 | 2 | 0 | 0 |

Warm re-route returned the optimum in every case: True.
