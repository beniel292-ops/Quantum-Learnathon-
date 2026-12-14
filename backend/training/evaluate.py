"""Evaluation on held-out test instances and on the demo circuits.
    python training/evaluate.py            -> results/eval.json + results/EVAL.md"""
import json
import math
import sys
import time
import warnings
from multiprocessing import Pool
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
warnings.filterwarnings("ignore")

from qforge import quantum as Q  # noqa: E402
from qforge.circuits import CircuitSpec, build, two_qubit_gates  # noqa: E402
from qforge.router.bnb import solve  # noqa: E402
from qforge.router.dataset import H_EDGES, LEAF_CUTS, problem_of  # noqa: E402
from qforge.router.learned import LearnedFloor  # noqa: E402
from qforge.router.problem import RoutingProblem  # noqa: E402

MODES = ["proven", "per_depth", "joint", "per_node", "raw"]
TL = 60.0
_LF = {}


def floor(mode):
    if mode == "proven":
        return None
    if mode not in _LF:
        _LF[mode] = LearnedFloor.load(ROOT / "models", mode)
    f = _LF[mode]
    f.reset()
    return f


def wilson(k, n, z=1.96):
    if n == 0:
        return (0, 0, 0)
    p = k / n
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return (p, max(0, c - h), min(1, c + h))


def instance_circuit(inst):
    """The instance's real circuit (all gates, same qubit relabelling as the router saw)."""
    import random

    from qiskit import QuantumCircuit

    from qforge.circuits import sample_spec

    rng = random.Random(inst["seed"])
    spec = sample_spec(rng)
    qc = build(spec)
    perm = list(range(qc.num_qubits))
    rng.shuffle(perm)
    out = QuantumCircuit(qc.num_qubits)
    out.compose(Q.strip(qc), qubits=perm, inplace=True)
    assert [tuple(g) for g in two_qubit_gates(out)] == [tuple(g) for g in inst["gates"]]
    return out


def sabre_swaps(inst, edges, level=2, seeds=(7,)):
    qc = instance_circuit(inst)
    best = None
    for s in seeds:
        r = Q.lightsabre(qc, 7, edges, seed=s, optimization_level=level)
        best = r.swaps if best is None else min(best, r.swaps)
    return best


def eval_instance(inst):
    out = {"seed": inst["seed"], "spec": inst["spec"], "opt": inst["opt"], "cut": inst["cut"], "n": inst["n"]}
    for mode in MODES:
        prob = problem_of(inst)
        f = floor(mode)
        t = time.perf_counter()
        r = solve(prob, floor_fn=f, delta=0.05, time_limit=TL)
        out[mode] = {"cost": r.cost, "nodes": r.nodes, "ms": (time.perf_counter() - t) * 1000,
                     "complete": r.complete, "plb": r.proven_lower_bound}
    edges = [tuple(e) for e in inst["edges"]]
    gates = [tuple(g) for g in inst["gates"]]
    out["sabre2"] = sabre_swaps(inst, edges, 2)
    out["sabre3_best5"] = sabre_swaps(inst, edges, 3, seeds=(1, 2, 3, 4, 5))
    return out


DEMO = [
    ("GHZ-5 star", CircuitSpec("ghz", {"n": 5, "shape": "star"})),
    ("GHZ-7 star", CircuitSpec("ghz", {"n": 7, "shape": "star"})),
    ("QFT-4", CircuitSpec("qft", {"n": 4})),
    ("QFT-5", CircuitSpec("qft", {"n": 5})),
    ("QFT-6", CircuitSpec("qft", {"n": 6})),
    ("QFT-7", CircuitSpec("qft", {"n": 7})),
    ("Heisenberg-5 x2", CircuitSpec("heisenberg", {"n": 5, "steps": 2})),
    ("Heisenberg-6 x2", CircuitSpec("heisenberg", {"n": 6, "steps": 2})),
    ("Heisenberg-7 x2", CircuitSpec("heisenberg", {"n": 7, "steps": 2})),
    ("QAOA-6 random p1", CircuitSpec("qaoa", {"n": 6, "graph": "random", "seed": 3})),
    ("QAOA-7 ring p2", CircuitSpec("qaoa", {"n": 7, "graph": "ring", "p": 2})),
    ("BV-6", CircuitSpec("bv", {"n": 6})),
    ("Known optimal (triangle)", CircuitSpec("known_optimal", {})),
]


def eval_demo(item):
    name, spec = item
    qc = build(spec)
    gates = two_qubit_gates(qc)
    out = {"name": name, "spec": spec.to_dict(), "n": qc.num_qubits, "gates_2q": len(gates)}
    for mode in ("proven", "per_depth", "joint"):
        prob = RoutingProblem(qc.num_qubits, gates, 7, H_EDGES)
        t = time.perf_counter()
        r = solve(prob, floor_fn=floor(mode), delta=0.05, time_limit=120)
        ms = (time.perf_counter() - t) * 1000
        routed = Q.build_routed(qc, 7, H_EDGES, r.initial_layout, r.swaps)
        m = Q.metrics(routed)
        out[mode] = {"cost": r.cost, "nodes": r.nodes, "ms": ms, "complete": r.complete,
                     "plb": r.proven_lower_bound, "cx": m["cx"], "depth": m["depth"]}
    for lvl, seeds in ((2, (7,)), (3, (1, 2, 3, 4, 5))):
        best = None
        for s in seeds:
            sab = Q.lightsabre(qc, 7, H_EDGES, seed=s, optimization_level=lvl)
            m = Q.metrics(sab)
            if best is None or (m["swaps"], m["cx"]) < (best["swaps"], best["cx"]):
                best = m
        out[f"sabre{lvl}"] = best
    return out


def eval_reroute(item):
    """Cold vs warm re-route after cutting each outer link (intact chip first)."""
    name, spec = item
    qc = build(spec)
    gates = two_qubit_gates(qc)
    base = solve(RoutingProblem(qc.num_qubits, gates, 7, H_EDGES), time_limit=120)
    rows = []
    for cut in LEAF_CUTS:
        edges = [e for e in H_EDGES if e != cut]
        p = RoutingProblem(qc.num_qubits, gates, 7, edges)
        if not p.feasible():
            continue
        t = time.perf_counter()
        cold = solve(p, time_limit=120)
        tc = (time.perf_counter() - t) * 1000
        p = RoutingProblem(qc.num_qubits, gates, 7, edges)
        t = time.perf_counter()
        warm = solve(p, time_limit=120, incumbent=(base.initial_layout, base.swaps),
                     lower_bound_hint=base.proven_lower_bound)
        tw = (time.perf_counter() - t) * 1000
        rows.append({"name": name, "cut": cut, "before": base.cost, "after": cold.cost, "warm_cost": warm.cost,
                     "cold_ms": tc, "warm_ms": tw, "cold_nodes": cold.nodes, "warm_nodes": warm.nodes})
    return rows


def main():
    insts = [i for i in json.loads((ROOT / "data" / "test_instances.json").read_text()) if i["ok"]]
    t = time.time()
    with Pool(4) as pool:
        res = pool.map(eval_instance, insts, chunksize=2)
        demo = pool.map(eval_demo, DEMO)
        rr = [r for lst in pool.map(eval_reroute, [d for d in DEMO if d[0] != "QFT-7"]) for r in lst]
    print(f"evaluated {len(res)} test instances in {time.time()-t:.0f}s")
    (ROOT / "results" / "eval.json").write_text(json.dumps({"test": res, "demo": demo, "reroute": rr}, indent=1))
    report(res, demo, rr)


def report(res, demo, rr):
    L = []
    n = len(res)
    L.append(f"# Q-Forge router evaluation\n\nTest set: {n} held-out instances from the same source as calibration "
             f"(random GHZ/QFT/QAOA/BV/Heisenberg/random circuits, 4-7 qubits, 7-qubit H chip, 40% with one outer link cut). "
             f"Target risk delta = 0.05. Ground truth = exact proven-floor search.\n")
    L.append("## Learned floor: promise kept? work saved?\n")
    L.append("| Calibration | best answer lost (95% CI) | nodes vs proven | time vs proven | median ms |")
    L.append("|---|---|---|---|---|")
    pn = np.array([r["proven"]["nodes"] for r in res], float)
    pt = np.array([r["proven"]["ms"] for r in res], float)
    for mode in MODES:
        miss = sum(r[mode]["cost"] > r["opt"] for r in res)
        p, lo, hi = wilson(miss, n)
        nodes = np.array([r[mode]["nodes"] for r in res], float)
        ms = np.array([r[mode]["ms"] for r in res], float)
        L.append(f"| {mode} | {100*p:.1f}% [{100*lo:.1f}, {100*hi:.1f}] | {nodes.sum()/pn.sum():.2f} | "
                 f"{ms.sum()/pt.sum():.2f} | {np.median(ms):.0f} |")
    hard = [r for r in res if r["proven"]["nodes"] > 2000]
    if hard:
        L.append(f"\nOn the {len(hard)} hardest instances (proven search > 2,000 nodes):\n")
        L.append("| Calibration | lost | nodes vs proven | time vs proven |")
        L.append("|---|---|---|---|")
        hn = sum(r["proven"]["nodes"] for r in hard)
        ht = sum(r["proven"]["ms"] for r in hard)
        for mode in MODES:
            miss = sum(r[mode]["cost"] > r["opt"] for r in hard)
            L.append(f"| {mode} | {miss}/{len(hard)} | {sum(r[mode]['nodes'] for r in hard)/hn:.2f} | "
                     f"{sum(r[mode]['ms'] for r in hard)/ht:.2f} |")
    L.append("\n## Exact optimum vs LightSABRE (test set)\n")
    for key, label in (("sabre2", "LightSABRE, Qiskit default (opt level 2, 1 seed)"),
                       ("sabre3_best5", "LightSABRE, opt level 3, best of 5 seeds")):
        gap = np.array([r[key] - r["opt"] for r in res])
        tot_s = sum(r[key] for r in res)
        tot_o = sum(r["opt"] for r in res)
        L.append(f"- {label}: optimal on {np.mean(gap == 0):.0%} of instances; extra SWAPs when not optimal: "
                 f"mean {gap[gap > 0].mean() if (gap > 0).any() else 0:.2f}, max {gap.max()}; "
                 f"total SWAPs {tot_s} vs optimum {tot_o} ({100*(tot_s-tot_o)/max(tot_o,1):.1f}% more).")
    fams = sorted({r["spec"]["template"] for r in res})
    L.append("\n| family | instances | LightSABRE default optimal | mean extra SWAPs (default) |")
    L.append("|---|---|---|---|")
    for f in fams:
        rs = [r for r in res if r["spec"]["template"] == f]
        g = np.array([r["sabre2"] - r["opt"] for r in rs])
        L.append(f"| {f} | {len(rs)} | {np.mean(g == 0):.0%} | {g.mean():.2f} |")
    L.append("\n## Demo circuits (intact chip)\n")
    L.append("| circuit | 2q gates | optimum SWAPs | LightSABRE default | LightSABRE L3 best-of-5 | CX ours / default | "
             "proven ms | calibrated (per-depth) ms | nodes proven -> per-depth |")
    L.append("|---|---|---|---|---|---|---|---|---|")
    for d in demo:
        L.append(f"| {d['name']} | {d['gates_2q']} | {d['proven']['cost']} | {d['sabre2']['swaps']} | "
                 f"{d['sabre3']['swaps']} | {d['proven']['cx']} / {d['sabre2']['cx']} | {d['proven']['ms']:.0f} | "
                 f"{d['per_depth']['ms']:.0f} | {d['proven']['nodes']} -> {d['per_depth']['nodes']} |")
    L.append("\n## Re-route after cutting an outer link: cold vs warm\n")
    L.append("| circuit | cut | SWAPs before -> after | cold ms | warm ms | cold nodes | warm nodes |")
    L.append("|---|---|---|---|---|---|---|")
    for r in rr:
        L.append(f"| {r['name']} | {r['cut'][0]}-{r['cut'][1]} | {r['before']} -> {r['after']} | {r['cold_ms']:.0f} | "
                 f"{r['warm_ms']:.0f} | {r['cold_nodes']} | {r['warm_nodes']} |")
    ok = all(r["warm_cost"] == r["after"] for r in rr)
    L.append(f"\nWarm re-route returned the optimum in every case: {ok}.")
    (ROOT / "results" / "EVAL.md").write_text("\n".join(L) + "\n")
    print("\n".join(L))


def redo_sabre(r_inst):
    r, inst = r_inst
    edges = [tuple(e) for e in inst["edges"]]
    r["sabre2"] = sabre_swaps(inst, edges, 2)
    r["sabre3_best5"] = sabre_swaps(inst, edges, 3, seeds=(1, 2, 3, 4, 5))
    return r


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "sabre":
        d = json.loads((ROOT / "results" / "eval.json").read_text())
        insts = {i["seed"]: i for i in json.loads((ROOT / "data" / "test_instances.json").read_text())}
        with Pool(4) as pool:
            d["test"] = pool.map(redo_sabre, [(r, insts[r["seed"]]) for r in d["test"]])
        (ROOT / "results" / "eval.json").write_text(json.dumps(d, indent=1))
        report(d["test"], d["demo"], d["reroute"])
    elif len(sys.argv) > 1 and sys.argv[1] == "report":
        d = json.loads((ROOT / "results" / "eval.json").read_text())
        report(d["test"], d["demo"], d["reroute"])
    else:
        main()
