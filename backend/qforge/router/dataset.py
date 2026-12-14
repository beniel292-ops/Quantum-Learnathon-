"""Instance source: random demo-family circuits on the 7-qubit H chip, intact or
with one link cut.  Training, calibration and test sets are disjoint seed ranges
of this same source (the paper's guarantee is for new instances from the source
used for calibration)."""
from __future__ import annotations

import random
import time

from ..circuits import build, relabel, sample_spec, two_qubit_gates
from .bnb import solve
from .features import features
from .problem import INF, RoutingProblem

H_EDGES = [(0, 1), (1, 2), (1, 3), (3, 5), (4, 5), (5, 6)]
LEAF_CUTS = [(0, 1), (1, 2), (4, 5), (5, 6)]


def sample_instance(seed: int):
    rng = random.Random(seed)
    spec = sample_spec(rng)
    qc = build(spec)
    gates = relabel(two_qubit_gates(qc), qc.num_qubits, rng)
    edges = list(H_EDGES)
    cut = None
    if rng.random() < 0.4:
        cut = rng.choice(LEAF_CUTS)
        edges.remove(cut)
    return {"seed": seed, "spec": spec.to_dict(), "n": qc.num_qubits, "gates": gates,
            "edges": edges, "cut": cut}


def problem_of(inst) -> RoutingProblem:
    return RoutingProblem(inst["n"], [tuple(g) for g in inst["gates"]], 7, [tuple(e) for e in inst["edges"]])


def solve_instance(seed: int, time_limit=60.0, off_route=0):
    inst = sample_instance(seed)
    prob = problem_of(inst)
    t = time.perf_counter()
    r = solve(prob, time_limit=time_limit)
    inst["proven_ms"] = (time.perf_counter() - t) * 1000
    inst["proven_nodes"] = r.nodes
    if not r.feasible or not r.complete:
        inst["ok"] = False
        return inst, []
    inst["ok"] = True
    inst["opt"] = r.cost
    H = r.cost
    rows = []
    route = r.best_route
    for k, (c, l2p) in enumerate(route[:-1] if len(route) > 1 else []):
        pf = prob.proven_floor(c, l2p)
        rows.append({"seed": seed, "level": k, "on_route": 1, "label": H - k,
                     "x": features(prob, c, l2p, k, pf), "H": H})
    if off_route:
        rng = random.Random(seed * 7 + 1)
        roots = prob.initial_states()
        picks = []
        for _ in range(off_route // 2):
            f, c, l2p = rng.choice(roots)
            picks.append((c, l2p, 0))
        for _ in range(off_route - off_route // 2):
            if not route:
                break
            k = rng.randrange(len(route))
            c, l2p = route[k]
            depth = k
            for _ in range(rng.randint(1, 2)):
                if prob.is_done(c):
                    break
                cand, p2l = prob.useful_swaps(c, l2p)
                e = rng.choice(cand)
                l2p = prob.apply_swap(l2p, p2l, e)
                c, _ = prob.closure(c, l2p)
                depth += 1
            picks.append((c, l2p, depth))
        for c, l2p, depth in picks:
            if prob.is_done(c):
                continue
            pf = prob.proven_floor(c, l2p)
            if pf >= INF:
                continue
            s = solve(prob, time_limit=20.0, fixed_layout=l2p, fixed_counts=c)
            if not s.feasible or not s.complete:
                continue
            rows.append({"seed": seed, "level": depth, "on_route": 0, "label": s.cost,
                         "x": features(prob, c, l2p, depth, pf), "H": H})
    return inst, rows
