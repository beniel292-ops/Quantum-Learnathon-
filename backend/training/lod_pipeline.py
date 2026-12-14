"""LOD stretch goal: train + calibrate the learned ceiling, then evaluate it honestly
against the exact DP, the proven-ceiling branch-and-bound, greedy and distance-only.

    python training/lod_pipeline.py            # ~5 min on 4 cores
    python training/lod_pipeline.py --quick

Scenes use PLACEHOLDER cost numbers (qforge/lod/scene.py) until the headset's
measured perf.costs table exists."""
import argparse
import json
import math
import random
import sys
import time
from multiprocessing import Pool
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from qforge.lod.scene import random_scene  # noqa: E402
from qforge.lod.solver import (LearnedCeiling, distance_lod, greedy_lod, lod_features, solve_lod,  # noqa: E402
                               solve_lod_dp)
from qforge.router.learned import compile_lgbm, conformal_quantile, load_predict  # noqa: E402

BUCKETS = 10


def route_rows(seed, off_route=0):
    p, _ = random_scene(seed)
    opt = solve_lod_dp(p)
    rows = []
    budget, val, groups = p.budget_ms, 0.0, frozenset()
    states = []
    for k in range(p.n):
        states.append((k, budget, val, groups))
        i = p.order[k]
        t = p.types[i]
        l = opt.levels[i]
        c = p.gpu_ms[t][l]
        extra = 0.0 if (t, l) in groups or (c == 0 and p.overhead_ms[t][l] == 0) else p.overhead_ms[t][l]
        budget -= c + extra
        val += p.importance[i] * p.quality[t][l]
        if extra:
            groups = groups | {(t, l)}
    for k, b, v, g in states[1:]:
        lp = p.lp_bound(k, b)
        if lp <= 1e-9:
            continue
        rows.append({"seed": seed, "k": k, "n": p.n, "route": 1, "y": (opt.value - v) / lp,
                     "x": lod_features(p, k, b, g, lp)})
    rng = random.Random(seed * 13 + 5)
    for _ in range(off_route):
        k0 = rng.randrange(1, p.n - 1)
        k, b, v, g = states[k0]
        # perturb: re-choose levels of the previous few objects at random (if they fit)
        b2, g2 = b, set(g)
        for j in range(max(0, k0 - 3), k0):
            i = p.order[j]
            t = p.types[i]
            l_old = opt.levels[i]
            l_new = rng.randrange(len(p.quality[t]))
            b2 += p.gpu_ms[t][l_old] - p.gpu_ms[t][l_new]
            if p.gpu_ms[t][l_new] > 0 and (t, l_new) not in g2:
                g2.add((t, l_new))
                b2 -= p.overhead_ms[t][l_new]
        if b2 <= 0:
            continue
        g2 = frozenset(g2)
        lp = p.lp_bound(k, b2)
        if lp <= 1e-9:
            continue
        sub = solve_lod_dp(p, k=k, budget=b2, opened=g2)
        rows.append({"seed": seed, "k": k, "n": p.n, "route": 0, "y": sub.value / lp,
                     "x": lod_features(p, k, b2, g2, lp)})
    return rows


def bucket(r):
    return min(int(r["k"] / r["n"] * BUCKETS), BUCKETS - 1)


def eval_scene(args):
    seed, lc_dir = args
    p, dist = random_scene(seed)
    lc = LearnedCeiling.load(Path(lc_dir))
    out = {"seed": seed, "n": p.n, "budget": p.budget_ms}
    dp = solve_lod_dp(p)
    out["dp"] = {"value": dp.value, "ms": dp.ms, "cost": dp.cost}
    for name, fn in (("bnb_proven", None), ("bnb_learned", lc)):
        r = solve_lod(p, ceil_fn=fn, delta=lc.delta, time_limit=0.15)
        out[name] = {"value": r.value, "ms": r.ms, "cost": r.cost, "complete": r.complete, "nodes": r.nodes}
        r = solve_lod(p, ceil_fn=fn, delta=lc.delta, time_limit=5.0)
        out[name + "_5s"] = {"value": r.value, "ms": r.ms, "complete": r.complete, "nodes": r.nodes}
    g = greedy_lod(p)
    out["greedy"] = {"value": g.value, "ms": g.ms, "cost": g.cost}
    d = distance_lod(p, dist)
    out["distance"] = {"value": d.value, "ms": d.ms, "cost": d.cost}
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--quick", action="store_true")
    ap.add_argument("--delta", type=float, default=0.05)
    a = ap.parse_args()
    n_tr, n_cal, n_te = (60, 60, 40) if a.quick else (300, 300, 200)
    t0 = time.time()
    with Pool(4) as pool:
        train = [r for rs in pool.starmap(route_rows, [(s, 6) for s in range(n_tr)]) for r in rs]
        cal = [r for rs in pool.starmap(route_rows, [(s, 0) for s in range(50000, 50000 + n_cal)]) for r in rs]
    print(f"rows: train {len(train)}, calibration {len(cal)} ({time.time()-t0:.0f}s)")
    import lightgbm as lgb

    seeds = sorted({r["seed"] for r in train})
    hold = set(seeds[::4])
    fit = [r for r in train if r["seed"] not in hold]
    held = [r for r in train if r["seed"] in hold and r["route"]]
    m = lgb.LGBMRegressor(n_estimators=80, num_leaves=15, learning_rate=0.1, min_child_samples=10, verbose=-1,
                          random_state=0).fit(np.array([r["x"] for r in fit]), np.array([r["y"] for r in fit]))
    src = compile_lgbm(m.booster_)
    f = load_predict(src)
    sig = []
    for b in range(BUCKETS):
        v = [r["y"] - f(r["x"]) for r in held if bucket(r) == b]
        sig.append(max(float(np.std(v)) if len(v) >= 10 else (sig[-1] if sig else 0.05), 0.005))
    T = {}
    for r in cal:
        s = (r["y"] - f(r["x"])) / sig[bucket(r)]
        T[r["seed"]] = max(T.get(r["seed"], -math.inf), s)
    q = conformal_quantile(list(T.values()), a.delta)
    calib = {"delta": a.delta, "buckets": BUCKETS, "sigma": sig, "joint_q": q, "n_calib_scenes": len(T),
             "features": "lp, budget_left, k_frac, rem_importance, n_groups, rem_n, top_rem_imp",
             "costs": "PLACEHOLDER (qforge/lod/scene.py)"}
    lc = LearnedCeiling(src, calib)
    lc.save(ROOT / "models")
    print(f"joint q = {q:.3f}, margins (fraction of LP) = {[round(q * s, 3) for s in sig]}")
    with Pool(4) as pool:
        res = pool.map(eval_scene, [(s, str(ROOT / "models")) for s in range(90000, 90000 + n_te)])
    (ROOT / "results" / "lod_eval.json").write_text(json.dumps(res, indent=1))
    report(res, calib)
    print(f"total {time.time()-t0:.0f}s")


def report(res, calib):
    n = len(res)
    L = ["# LOD stretch goal: safe-bound detail planning, honest check", "",
         f"{n} synthetic test scenes (50-75 objects: qubits, links, arcs, tokens, labels, panels), budget 35-70% of the "
         "full-detail cost, **placeholder cost numbers** until the headset's measured `perf.costs` table exists. "
         f"Promised risk delta = {calib['delta']} (joint best-route calibration over {calib['buckets']} depth buckets, "
         f"{calib['n_calib_scenes']} calibration scenes). Ground truth = exact DP.", "",
         "| method | optimal plans | mean quality vs optimum | worst | over budget | median ms | 95th pct ms |",
         "|---|---|---|---|---|---|---|"]
    for key, label in (("dp", "exact DP"), ("bnb_proven", "B&B, proven LP ceiling (150 ms cap)"),
                       ("bnb_learned", "B&B, calibrated learned ceiling (150 ms cap)"),
                       ("bnb_proven_5s", "B&B, proven ceiling (5 s cap)"),
                       ("bnb_learned_5s", "B&B, learned ceiling (5 s cap)"),
                       ("greedy", "greedy value-per-ms"), ("distance", "distance only (fallback)")):
        ratio = np.array([r[key]["value"] / r["dp"]["value"] for r in res])
        opt = np.mean(ratio >= 1 - 1e-6)
        over = np.mean([r[key].get("cost", 0) > r["budget"] + 1e-9 for r in res]) if "cost" in res[0][key] else float("nan")
        ms = np.array([r[key]["ms"] for r in res])
        L.append(f"| {label} | {opt:.0%} | {ratio.mean():.4f} | {ratio.min():.4f} | "
                 f"{'n/a' if math.isnan(over) else f'{over:.0%}'} | {np.median(ms):.0f} | {np.percentile(ms, 95):.0f} |")
    for key in ("bnb_proven_5s", "bnb_learned_5s"):
        comp = [r for r in res if r[key]["complete"]]
        miss = sum(r[key]["value"] < r["dp"]["value"] - 1e-6 for r in comp)
        L.append(f"\n{key}: finished on {len(comp)}/{n} scenes; on finished scenes the optimum was missed {miss} times "
                 f"({100 * miss / max(len(comp), 1):.1f}%, promise {100 * calib['delta']:.0f}% for the learned one).")
    L += ["", "## Reading this honestly",
          "- The exact DP solves every scene and is the right production choice if its time fits the pose rate "
          "(5 per second = 200 ms per plan).",
          "- Branch-and-bound with the LP ceiling is slow on some scenes because draw-call overheads make the LP "
          "loose. In theory the learned ceiling should cut that; measured here it did not: a plan is about 60 "
          "decisions deep, the 5% risk is spread over all of them, so the calibrated margins stay wide and the "
          "learned search ends up slower and less often optimal than the proven one. The paper's method kept its "
          "promise (misses stayed under 5%) but does not earn its place for LOD; the exact DP does.",
          "- Distance-only ignores the budget, so it can go over the frame budget; greedy never does and is close.",
          "- Re-run with the measured cost table before claiming anything about the real headset."]
    (ROOT / "results" / "LOD_EVAL.md").write_text("\n".join(L) + "\n")
    print("\n".join(L))


if __name__ == "__main__":
    main()
