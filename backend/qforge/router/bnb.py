"""Depth-first branch-and-bound SWAP router with an honest certificate.

Pruning rule (minimisation): drop a node when  g + floor(node) >= incumbent.
`floor` is the proven floor, or max(proven, learned) when a calibrated learned
floor is supplied.  Whenever a node is dropped *only because of the learned
floor* we record g + proven_floor; the minimum of those numbers, together with
the final cost, is a lower bound on the optimum that is proven, whatever the
learned model did.  That is `proven_lower_bound` in the certificate.

Paper mapping (Beniel K, "Only the Best Route Matters"): level k = number of
SWAPs placed so far.  Only learned floors on the states of one optimal plan can
make the search lose the optimum, so the risk is the sum of per-level risks
along that plan (Theorem 1), and calibration is done on those states.
"""
from __future__ import annotations

import random
import time
from collections import deque
from dataclasses import dataclass, field
from typing import Callable, Optional

from .problem import INF, RoutingProblem

FloorFn = Callable[[RoutingProblem, tuple, tuple, int, int], int]
# floor_fn(problem, counts, l2p, depth, proven_floor) -> learned floor (int)


@dataclass
class RouteResult:
    feasible: bool
    cost: int = INF
    initial_layout: tuple = ()
    swaps: list = field(default_factory=list)          # physical edges, in order
    proven_lower_bound: int = 0
    complete: bool = False          # search finished before the time limit
    nodes: int = 0
    time_ms: float = 0.0
    mode: str = "proven"            # proven | calibrated
    delta: Optional[float] = None
    best_route: list = field(default_factory=list)  # [(counts, l2p)] states, one per level
    note: str = ""

    @property
    def proven_optimal(self) -> bool:
        return self.feasible and self.proven_lower_bound >= self.cost

    def certificate(self) -> dict:
        if not self.feasible:
            return {"mode": "infeasible"}
        if self.proven_optimal:
            return {"mode": "proven", "delta": 0.0}
        if self.mode == "calibrated" and self.complete:
            return {"mode": "calibrated", "delta": self.delta}
        return {"mode": "anytime", "delta": None}


# --------------------------------------------------------------------- greedy
def greedy_route(prob: RoutingProblem, l2p, counts=None, rng=None, max_steps=500):
    """Always-terminating upper bound: walk one front gate's qubit toward its partner.

    With rng, picks among the best swaps at random (for restarts)."""
    D = prob._dist_list
    if counts is None:
        counts = tuple([0] * prob.n_logical)
    counts, _ = prob.closure(counts, l2p)
    swaps = []
    steps = 0
    while not prob.is_done(counts):
        steps += 1
        if steps > max_steps:
            return None
        front = prob.front(counts)
        if not front:
            return None
        cand, p2l = prob.useful_swaps(counts, l2p)

        def score(e):
            nl = prob.apply_swap(l2p, p2l, e)
            s = 0
            for g in front:
                a, b = prob.gates[g]
                d = D[nl[a]][nl[b]]
                if d >= INF:
                    return INF
                s += d
            return s

        base = sum(D[l2p[prob.gates[g][0]]][l2p[prob.gates[g][1]]] for g in front)
        scored = sorted((score(e), e) for e in cand)
        best = [e for s, e in scored if s == scored[0][0]] if scored else []
        if scored and scored[0][0] < base:
            e = rng.choice(best) if rng else best[0]
        else:
            # deterministic progress: move first front gate's qubit one step
            g = front[0]
            a, b = prob.gates[g]
            pa, pb = l2p[a], l2p[b]
            if D[pa][pb] >= INF:
                return None
            nxt = min((v for v in prob.adj[pa]), key=lambda v: D[v][pb])
            e = (min(pa, nxt), max(pa, nxt))
        l2p = prob.apply_swap(l2p, p2l, e)
        swaps.append(e)
        counts, _ = prob.closure(counts, l2p)
    return swaps


def best_greedy(prob: RoutingProblem, roots, tries=30, seed=0):
    rng = random.Random(seed)
    best = None
    for i, (_, counts, l2p) in enumerate(roots[:tries]):
        for r in (None, rng):
            sw = greedy_route(prob, l2p, counts, rng=r)
            if sw is not None and (best is None or len(sw) < len(best[1])):
                best = (l2p, sw)
    return best


def replay_plan(prob: RoutingProblem, l2p, swaps):
    """Check a plan on (possibly new) graph. Returns list of states or None."""
    counts, _ = prob.closure(tuple([0] * prob.n_logical), l2p)
    states = [(counts, l2p)]
    for e in swaps:
        if (min(e), max(e)) not in prob.edge_set:
            return None
        _, p2l = prob.useful_swaps(counts, l2p)
        l2p = prob.apply_swap(l2p, p2l, e)
        counts, _ = prob.closure(counts, l2p)
        states.append((counts, l2p))
    if not prob.is_done(counts):
        return None
    return states


# ----------------------------------------------------------------------- B&B
def solve(
    prob: RoutingProblem,
    floor_fn: Optional[FloorFn] = None,
    delta: Optional[float] = None,
    time_limit: float = 2.0,
    incumbent: Optional[tuple] = None,       # (l2p, swaps) known valid plan
    lower_bound_hint: int = 0,               # e.g. old optimum after a link cut
    progress_cb: Optional[Callable[[dict], None]] = None,
    progress_every: float = 0.1,
    fixed_layout: Optional[tuple] = None,
    fixed_counts: Optional[tuple] = None,
    max_nodes: Optional[int] = None,
) -> RouteResult:
    t0 = time.perf_counter()
    mode = "calibrated" if floor_fn is not None else "proven"
    if fixed_layout is not None:
        c0 = fixed_counts if fixed_counts is not None else tuple([0] * prob.n_logical)
        c, _ = prob.closure(c0, fixed_layout)
        f = prob.proven_floor(c, fixed_layout)
        roots = [(f, c, tuple(fixed_layout))] if f < INF else []
    else:
        if not prob.feasible():
            return RouteResult(False, note="circuit does not fit in any connected part of the chip", mode=mode)
        roots = prob.initial_states()
    if not roots:
        return RouteResult(False, note="no layout can run every gate", mode=mode)

    best_l2p, best_swaps = None, None
    if incumbent is not None and fixed_layout is None:
        if replay_plan(prob, incumbent[0], incumbent[1]) is not None:
            best_l2p, best_swaps = tuple(incumbent[0]), list(incumbent[1])
    g0 = best_greedy(prob, roots) if fixed_layout is None else None
    if fixed_layout is not None:
        sw = greedy_route(prob, roots[0][2], roots[0][1])
        g0 = (roots[0][2], sw) if sw is not None else None
    if g0 is not None and (best_swaps is None or len(g0[1]) < len(best_swaps)):
        best_l2p, best_swaps = g0
    U = len(best_swaps) if best_swaps is not None else INF

    root_floor = min(r[0] for r in roots)
    lb_hint = max(lower_bound_hint, 0)
    if U < INF and U <= lb_hint:
        # warm start already meets a proven lower bound: optimal with zero search
        res = RouteResult(True, cost=U, initial_layout=tuple(best_l2p), swaps=[tuple(e) for e in best_swaps],
                          proven_lower_bound=U, complete=True, nodes=0, mode=mode, delta=delta,
                          time_ms=(time.perf_counter() - t0) * 1000, note="warm start met the lower bound")
        res.best_route = replay_plan(prob, res.initial_layout, res.swaps) or []
        if progress_cb:
            progress_cb({"candidates": [{"path": [list(e) for e in res.swaps], "cost": U}], "nodes": 0, "best": U})
        return res
    pruned_lb = INF        # min g+proven over nodes dropped only by the learned floor
    tt: dict = {}
    nodes = 0
    path: list = []
    recent = deque(maxlen=20)
    last_emit = t0
    timed_out = False

    state_ref = {"U": U, "l2p": best_l2p, "swaps": best_swaps}

    def emit(force=False):
        nonlocal last_emit
        now = time.perf_counter()
        if progress_cb and (force or now - last_emit >= progress_every):
            last_emit = now
            progress_cb({
                "candidates": [{"path": [list(e) for e in p], "cost": c} for p, c in list(recent)],
                "nodes": nodes,
                "best": None if state_ref["U"] >= INF else state_ref["U"],
            })

    def dfs(counts, l2p, g):
        nonlocal nodes, pruned_lb, timed_out
        if timed_out:
            return
        nodes += 1
        if nodes & 255 == 0:
            if time.perf_counter() - t0 > time_limit or (max_nodes and nodes > max_nodes):
                timed_out = True
                return
            emit()
        if prob.is_done(counts):
            if g < state_ref["U"]:
                state_ref["U"] = g
                state_ref["swaps"] = list(path)
                state_ref["l2p"] = cur_root[0]
                recent.append((tuple(path), g))
                emit(force=True)
            return
        key = (counts, l2p)
        prev = tt.get(key)
        if prev is not None and prev <= g:
            return
        tt[key] = g
        cand, p2l = prob.useful_swaps(counts, l2p)
        kids = []
        for e in cand:
            nl = prob.apply_swap(l2p, p2l, e)
            nc, _ = prob.closure(counts, nl)
            if prob.is_done(nc):
                pf = 0
                lf = 0
            else:
                pf = prob.proven_floor(nc, nl)
                if pf >= INF:
                    continue
                lf = floor_fn(prob, nc, nl, g + 1, pf) if floor_fn else pf
                lf = max(lf, pf)
            kids.append((lf, pf, e, nc, nl))
        kids.sort(key=lambda k: (k[0], k[1]))
        for lf, pf, e, nc, nl in kids:
            U = state_ref["U"]
            if g + 1 + pf >= U:
                continue  # proven prune
            if g + 1 + lf >= U:
                # dropped only because of the learned floor
                if g + 1 + pf < pruned_lb:
                    pruned_lb = g + 1 + pf
                continue
            path.append(e)
            if nodes & 63 == 0:
                recent.append((tuple(path), g + 1 + lf))
            dfs(nc, nl, g + 1)
            path.pop()
            if timed_out:
                return

    for f, counts, l2p in roots:
        if timed_out:
            break
        U = state_ref["U"]
        if f >= U:
            continue
        lf = f
        if floor_fn is not None and not prob.is_done(counts):
            lf = max(f, floor_fn(prob, counts, l2p, 0, f))
        if lf >= U:
            pruned_lb = min(pruned_lb, f)
            continue
        cur_root = (l2p,)
        dfs(counts, l2p, 0)

    U = state_ref["U"]
    res = RouteResult(True, mode=mode, delta=delta)
    res.nodes = nodes
    res.time_ms = (time.perf_counter() - t0) * 1000
    if U >= INF:
        return RouteResult(False, nodes=nodes, time_ms=res.time_ms, mode=mode,
                           note="no plan found within the time limit")
    res.cost = U
    res.initial_layout = tuple(state_ref["l2p"])
    res.swaps = [tuple(e) for e in state_ref["swaps"]]
    res.complete = not timed_out
    if timed_out:
        lb = max(root_floor, lb_hint)
    else:
        lb = max(min(U, pruned_lb), lb_hint)
    res.proven_lower_bound = int(min(lb, U))
    res.best_route = replay_plan(prob, res.initial_layout, res.swaps) or []
    emit(force=True)
    return res


# ------------------------------------------------- fidelity tie-break (exact)
def best_fidelity_plan(prob: RoutingProblem, cost: int, link_err: dict, time_limit: float = 0.3,
                       incumbent: Optional[tuple] = None, gate_cx: Optional[list] = None):
    """Among plans with exactly `cost` SWAPs (the proven optimum), find the one with
    the highest estimated success probability: minimise sum of -log(1 - err) over
    every CX it runs (a SWAP is 3 CX).  Pruned only with proven floors, so there is
    no risk; stops at the time limit and keeps the best plan seen (anytime).
    Returns (l2p, swaps, log_cost, complete)."""
    import math

    w = {}
    for (a, b), e in link_err.items():
        w[(min(a, b), max(a, b))] = -math.log(max(1e-9, 1 - min(e, 0.999)))
    wmin = min(w.get(e, 1.0) for e in prob.edges) if prob.edges else 0.0
    gcx = gate_cx or [1] * len(prob.gates)
    D = prob._dist_list
    t0 = time.perf_counter()

    def gate_cost(executed, l2p):
        s = 0.0
        for g in executed:
            a, b = prob.gates[g]
            pa, pb = l2p[a], l2p[b]
            s += gcx[g] * w.get((min(pa, pb), max(pa, pb)), 1.0)
        return s

    rem_cx_total = sum(gcx)
    best = {"cost": math.inf, "l2p": None, "swaps": None}
    if incumbent is not None:
        st = replay_plan(prob, incumbent[0], incumbent[1])
        if st is not None and len(incumbent[1]) == cost:
            best.update(cost=plan_log_cost(prob, incumbent[0], incumbent[1], w, gcx),
                        l2p=tuple(incumbent[0]), swaps=list(incumbent[1]))
    timed_out = False
    path = []
    n_nodes = 0

    def dfs(counts, l2p, g, acc, done_cx, root):
        nonlocal timed_out, n_nodes
        n_nodes += 1
        if n_nodes & 127 == 0 and time.perf_counter() - t0 > time_limit:
            timed_out = True
        if timed_out:
            return
        if acc + (rem_cx_total - done_cx) * wmin >= best["cost"]:
            return
        if prob.is_done(counts):
            best.update(cost=acc, l2p=root, swaps=list(path))
            return
        if g >= cost:
            return
        cand, p2l = prob.useful_swaps(counts, l2p)
        kids = []
        for e in cand:
            nl = prob.apply_swap(l2p, p2l, e)
            nc, ex = prob.closure(counts, nl)
            pf = 0 if prob.is_done(nc) else prob.proven_floor(nc, nl)
            if g + 1 + pf > cost:
                continue
            add = 3 * w.get(e, 1.0) + gate_cost(ex, nl)
            kids.append((add, e, nc, nl, sum(gcx[x] for x in ex)))
        kids.sort(key=lambda k: k[0])
        for add, e, nc, nl, dcx in kids:
            path.append(e)
            dfs(nc, nl, g + 1, acc + add, done_cx + dcx, root)
            path.pop()
            if timed_out:
                return

    zero = tuple([0] * prob.n_logical)
    roots = []
    for l2p in prob.layouts_all() if hasattr(prob, "layouts_all") else _all_layouts(prob):
        if any(D[l2p[a]][l2p[b]] >= INF for a, b in prob.gates):
            continue
        c, ex = prob.closure(zero, l2p)
        f = 0 if prob.is_done(c) else prob.proven_floor(c, l2p)
        if f > cost:
            continue
        roots.append((gate_cost(ex, l2p), c, l2p, sum(gcx[x] for x in ex)))
    roots.sort(key=lambda r: r[0])
    for acc, c, l2p, dcx in roots:
        if timed_out:
            break
        dfs(c, l2p, 0, acc, dcx, tuple(l2p))
    if best["l2p"] is None:
        return None
    return best["l2p"], best["swaps"], best["cost"], not timed_out


def _all_layouts(prob):
    from itertools import permutations

    return permutations(range(prob.n_phys), prob.n_logical)


def plan_log_cost(prob, l2p, swaps, w, gcx):
    counts, ex = prob.closure(tuple([0] * prob.n_logical), l2p)

    def gc(executed, m):
        s = 0.0
        for g in executed:
            a, b = prob.gates[g]
            pa, pb = m[a], m[b]
            s += gcx[g] * w.get((min(pa, pb), max(pa, pb)), 1.0)
        return s

    total = gc(ex, l2p)
    for e in swaps:
        _, p2l = prob.useful_swaps(counts, l2p)
        l2p = prob.apply_swap(l2p, p2l, e)
        counts, ex = prob.closure(counts, l2p)
        total += 3 * w.get((min(e), max(e)), 1.0) + gc(ex, l2p)
    return total
