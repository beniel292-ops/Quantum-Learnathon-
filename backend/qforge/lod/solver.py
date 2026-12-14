"""Safe-bound level-of-detail (LOD) planning for the VR scene (stretch goal).

Pick one detail level per object to maximise visible quality while the GPU cost
fits the frame budget.  Costs interact through instancing: every (type, level)
group that is drawn at all pays a draw-call overhead once, plus a per-instance
cost.  That interaction is what makes plain additive methods inexact.

  value(i, l)  = importance_i * quality[type_i][l]
  cost         = sum per-instance gpu_ms + sum overhead_ms of the groups used
  constraint   cost <= budget_ms

Exact solver: depth-first branch-and-bound, one object per level (most important
first).  Proven ceiling: the LP relaxation of the multiple-choice knapsack over
the remaining objects with overheads dropped (dropping a cost can only raise the
optimum, so it never under-estimates).  Learned ceiling: a model of the best
remaining value, calibrated on best-route states (Beniel K's method, joint
version) so the plan is optimal with probability >= 1 - delta.
"""
from __future__ import annotations

import bisect
import math
import time
from dataclasses import dataclass, field
from typing import Callable, Optional

import numpy as np


@dataclass
class LodProblem:
    types: list[str]                     # type of each object
    importance: list[float]              # importance of each object
    quality: dict                        # type -> [q per level], last level = hidden (0)
    gpu_ms: dict                         # type -> [per-instance ms per level]
    overhead_ms: dict                    # type -> [draw-call overhead ms per level]
    budget_ms: float
    ids: list = field(default_factory=list)

    def __post_init__(self):
        n = len(self.types)
        if not self.ids:
            self.ids = list(range(n))
        # decide most important objects first (they matter most to the bound)
        self.order = sorted(range(n), key=lambda i: -self.importance[i])
        self.n = n
        self.opts = []      # per position in order: list of (level, value, cost)
        for i in self.order:
            t = self.types[i]
            w = self.importance[i]
            self.opts.append([(l, w * self.quality[t][l], self.gpu_ms[t][l]) for l in range(len(self.quality[t]))])
        self._build_suffix_bounds()

    # LP relaxation of the multiple-choice knapsack, per suffix ----------------
    def _hull_increments(self, opts):
        pts = sorted({(c, v) for _, v, c in opts} | {(0.0, 0.0)})
        hull = []
        for c, v in pts:  # upper concave hull starting at (0,0)
            if hull and v <= hull[-1][1]:
                continue
            while len(hull) >= 2:
                (c1, v1), (c2, v2) = hull[-2], hull[-1]
                if (v2 - v1) * (c - c1) <= (v - v1) * (c2 - c1):
                    hull.pop()
                else:
                    break
            hull.append((c, v))
        return [(hull[k + 1][0] - hull[k][0], hull[k + 1][1] - hull[k][1]) for k in range(len(hull) - 1)]

    def _build_suffix_bounds(self):
        incs = [self._hull_increments(o) for o in self.opts]
        self.suffix = []
        for k in range(self.n + 1):
            allinc = [x for j in range(k, self.n) for x in incs[j] if x[1] > 0]
            allinc.sort(key=lambda x: -(x[1] / x[0]) if x[0] > 0 else -math.inf)
            cc, vv = [0.0], [0.0]
            free = 0.0
            for dc, dv in allinc:
                if dc <= 0:
                    free += dv
                    continue
                cc.append(cc[-1] + dc)
                vv.append(vv[-1] + dv)
            self.suffix.append((cc, vv, [x for x in allinc if x[0] > 0], free))

    def lp_bound(self, k: int, budget: float) -> float:
        cc, vv, incs, free = self.suffix[k]
        if budget <= 0:
            return free
        j = bisect.bisect_right(cc, budget) - 1
        val = vv[j] + free
        if j < len(incs):
            dc, dv = incs[j]
            val += dv * (budget - cc[j]) / dc
        return val

    def plan_cost(self, levels: dict) -> float:
        cost = 0.0
        groups = set()
        for i, l in levels.items():
            t = self.types[i]
            cost += self.gpu_ms[t][l]
            if self.gpu_ms[t][l] > 0 or self.overhead_ms[t][l] > 0:
                groups.add((t, l))
        return cost + sum(self.overhead_ms[t][l] for t, l in groups)

    def plan_value(self, levels: dict) -> float:
        return sum(self.importance[i] * self.quality[self.types[i]][l] for i, l in levels.items())

    def hidden_level(self, t):
        return len(self.quality[t]) - 1


@dataclass
class LodResult:
    levels: dict
    value: float
    cost: float
    nodes: int
    ms: float
    complete: bool
    mode: str
    delta: Optional[float]
    best_route: list = field(default_factory=list)   # (k, budget_left, value_so_far, groups) per level


CeilFn = Callable[[LodProblem, int, float, frozenset, float], float]


def solve_lod(p: LodProblem, ceil_fn: Optional[CeilFn] = None, delta=None, time_limit=0.15,
              incumbent: Optional[dict] = None) -> LodResult:
    t0 = time.perf_counter()
    best = {"value": -1.0, "levels": None}
    if incumbent is not None and p.plan_cost(incumbent) <= p.budget_ms + 1e-9:
        best = {"value": p.plan_value(incumbent), "levels": dict(incumbent)}
    g = greedy_lod(p)
    if best["levels"] is None or g.value > best["value"]:
        best = {"value": g.value, "levels": g.levels}
    nodes = 0
    timed_out = False
    choice = [0] * p.n

    def dfs(k, budget, val, groups):
        nonlocal nodes, timed_out
        nodes += 1
        if nodes & 1023 == 0 and time.perf_counter() - t0 > time_limit:
            timed_out = True
        if timed_out:
            return
        if k == p.n:
            if val > best["value"] + 1e-12:
                best["value"] = val
                best["levels"] = {p.order[j]: choice[j] for j in range(p.n)}
            return
        i = p.order[k]
        t = p.types[i]
        kids = []
        for l, v, c in p.opts[k]:
            extra = 0.0 if (t, l) in groups or (c == 0 and p.overhead_ms[t][l] == 0) else p.overhead_ms[t][l]
            nb = budget - c - extra
            if nb < -1e-12:
                continue
            ng = groups if extra == 0 else groups | {(t, l)}
            ub = p.lp_bound(k + 1, nb)
            if ceil_fn is not None and k + 1 < p.n:
                ub = min(ub, ceil_fn(p, k + 1, nb, ng, ub))
            kids.append((val + v + ub, l, v, nb, ng))
        kids.sort(key=lambda x: -x[0])
        for ubt, l, v, nb, ng in kids:
            if ubt <= best["value"] + 1e-9:
                break
            choice[k] = l
            dfs(k + 1, nb, val + v, ng)
            if timed_out:
                return

    dfs(0, p.budget_ms, 0.0, frozenset())
    ms = (time.perf_counter() - t0) * 1000
    mode = "anytime" if timed_out else ("calibrated" if ceil_fn is not None else "proven")
    levels = best["levels"]
    res = LodResult(levels, best["value"], p.plan_cost(levels), nodes, ms, not timed_out, mode,
                    delta if mode == "calibrated" else (0.0 if mode == "proven" else None))
    # best-route states for calibration: (k, budget left, value so far, groups)
    route = []
    budget, val, groups = p.budget_ms, 0.0, frozenset()
    for k in range(p.n):
        route.append((k, budget, val, groups))
        i = p.order[k]
        t = p.types[i]
        l = levels[i]
        c = p.gpu_ms[t][l]
        extra = 0.0 if (t, l) in groups or (c == 0 and p.overhead_ms[t][l] == 0) else p.overhead_ms[t][l]
        budget -= c + extra
        val += p.importance[i] * p.quality[t][l]
        if extra:
            groups = groups | {(t, l)}
    res.best_route = route
    return res


def greedy_lod(p: LodProblem) -> LodResult:
    """Baseline: start hidden, repeatedly take the upgrade with the best value gain per
    ms (counting a group's overhead the first time), while it fits."""
    t0 = time.perf_counter()
    lv = {i: p.hidden_level(p.types[i]) for i in range(p.n)}
    cost = p.plan_cost(lv)
    while True:
        best = None
        groups = {(p.types[i], l) for i, l in lv.items() if p.gpu_ms[p.types[i]][l] > 0 or p.overhead_ms[p.types[i]][l] > 0}
        for i in range(p.n):
            t = p.types[i]
            cur = lv[i]
            for l in range(len(p.quality[t])):
                dv = p.importance[i] * (p.quality[t][l] - p.quality[t][cur])
                if dv <= 0:
                    continue
                dc = p.gpu_ms[t][l] - p.gpu_ms[t][cur] + (0 if (t, l) in groups else p.overhead_ms[t][l])
                if cost + dc > p.budget_ms + 1e-12:
                    continue
                r = dv / max(dc, 1e-6)
                if best is None or r > best[0]:
                    best = (r, i, l)
        if best is None:
            break
        lv[best[1]] = best[2]
        cost = p.plan_cost(lv)
    return LodResult(lv, p.plan_value(lv), cost, 0, (time.perf_counter() - t0) * 1000, True, "greedy", None)


def distance_lod(p: LodProblem, distance: list, thresholds=(1.0, 2.5, 5.0)) -> LodResult:
    """Baseline the headset falls back to: level by distance only (ignores the budget)."""
    lv = {}
    for i in range(p.n):
        t = p.types[i]
        L = len(p.quality[t])
        lvl = bisect.bisect_right(list(thresholds), distance[i])
        lv[i] = min(lvl, L - 1)
    return LodResult(lv, p.plan_value(lv), p.plan_cost(lv), 0, 0.0, True, "distance", None)


# ----------------------------------------------------------- learned ceiling
LOD_FEATURES = ["lp", "budget_left", "k_frac", "rem_importance", "n_groups", "rem_n", "top_rem_imp"]


def lod_features(p: LodProblem, k: int, budget: float, groups, lp: float):
    rem = [p.importance[i] for i in p.order[k:]]
    return [lp, budget, k / max(p.n, 1), sum(rem), len(groups), len(rem), rem[0] if rem else 0.0]


class LearnedCeiling:
    """Joint calibration over depth buckets: ceiling = f(s) + q * sigma_bucket."""

    def __init__(self, predict_src: str, calib: dict):
        from ..router.learned import load_predict

        self.src = predict_src
        self.predict = load_predict(predict_src)
        self.calib = calib
        self.delta = calib["delta"]
        self.buckets = calib["buckets"]
        self.margin = [calib["joint_q"] * s for s in calib["sigma"]]

    def __call__(self, p, k, budget, groups, lp):
        b = min(int(k / max(p.n, 1) * self.buckets), self.buckets - 1)
        m = self.margin[b]
        if m == math.inf:
            return lp
        # the model predicts the fraction of the LP bound that is reachable
        return lp * self.predict(lod_features(p, k, budget, groups, lp)) + m * lp

    def save(self, d):
        import json

        d.mkdir(parents=True, exist_ok=True)
        (d / "lod_model.py").write_text(self.src)
        (d / "lod_calibration.json").write_text(json.dumps(self.calib, indent=2))

    @classmethod
    def load(cls, d):
        import json

        return cls((d / "lod_model.py").read_text(), json.loads((d / "lod_calibration.json").read_text()))


__all__ = ["LodProblem", "LodResult", "solve_lod", "greedy_lod", "distance_lod", "LearnedCeiling",
           "lod_features", "np"]


# ------------------------------------------------------ exact DP (baseline)
def solve_lod_dp(p: LodProblem, k: int = 0, budget: Optional[float] = None, opened=frozenset(),
                 grid: float = 0.001) -> LodResult:
    """Exact pseudo-polynomial DP on a cost grid (costs given to 1e-3 ms are exact).

    Per type: DP over its objects with the set of opened levels as state, then pay
    each opened level's overhead once; across types: max-plus combination."""
    t0 = time.perf_counter()
    budget = p.budget_ms if budget is None else budget
    B = int(math.floor(budget / grid + 1e-9))
    NEG = -1e18
    objs = p.order[k:]
    by_type: dict = {}
    for i in objs:
        by_type.setdefault(p.types[i], []).append(i)
    type_best, type_trace = {}, {}
    for t, items in by_type.items():
        L = len(p.quality[t])
        vis = [l for l in range(L) if p.gpu_ms[t][l] > 0 or p.overhead_ms[t][l] > 0]
        bit = {l: 1 << j for j, l in enumerate(vis)}
        M = 1 << len(vis)
        cost = [int(round(p.gpu_ms[t][l] / grid)) for l in range(L)]
        dp = np.full((M, B + 1), NEG)
        dp[0, :] = 0.0
        trace = []
        for i in items:
            w = p.importance[i]
            new = np.full_like(dp, NEG)
            choice = np.full((M, B + 1), -1, dtype=np.int16)
            for m in range(M):
                row = dp[m]
                if row.max() <= NEG / 2:
                    continue
                for l in range(L):
                    c = cost[l]
                    if c > B:
                        continue
                    m2 = m | bit.get(l, 0)
                    cand = np.full(B + 1, NEG)
                    cand[c:] = row[:B + 1 - c] + w * p.quality[t][l]
                    better = cand > new[m2]
                    new[m2][better] = cand[better]
                    choice[m2][better] = l * 64 + m
            dp = new
            trace.append(choice)
        best = np.full(B + 1, NEG)
        bestm = np.full(B + 1, -1, dtype=np.int32)
        for m in range(M):
            oh = sum(p.overhead_ms[t][l] for l in vis if m & bit[l] and (t, l) not in opened)
            oc = int(round(oh / grid))
            if oc > B:
                continue
            cand = np.full(B + 1, NEG)
            cand[oc:] = dp[m][:B + 1 - oc]
            better = cand > best
            best[better] = cand[better]
            bestm[better] = m
        best = np.maximum.accumulate(best)  # "at most b" budget
        type_best[t] = best
        type_trace[t] = (trace, bestm, items, vis, bit, cost, oc)
    # combine types (max-plus convolution), remember splits
    types = list(by_type)
    acc = np.zeros(B + 1)
    splits = []
    for t in types:
        f = type_best[t]
        new = np.full(B + 1, NEG)
        arg = np.zeros(B + 1, dtype=np.int32)
        for b in range(B + 1):
            s = acc[: b + 1][::-1] + f[: b + 1]   # acc[b-x] + f[x]
            x = int(np.argmax(s))
            new[b], arg[b] = s[x], x
        splits.append(arg)
        acc = new
    # reconstruct
    levels = {}
    b = B
    for t, arg in reversed(list(zip(types, splits))):
        x = int(arg[b])
        levels.update(_reconstruct_type(p, t, type_best[t], type_trace[t], x, opened, grid))
        b -= x
    for i in range(p.n):
        if i not in objs:
            continue
        levels.setdefault(i, p.hidden_level(p.types[i]))
    val = sum(p.importance[i] * p.quality[p.types[i]][l] for i, l in levels.items())
    return LodResult(levels, val, p.plan_cost(levels), 0, (time.perf_counter() - t0) * 1000, True, "dp", 0.0)


def _reconstruct_type(p, t, best, tr, x, opened, grid):
    trace, bestm, items, vis, bit, cost, _ = tr
    # find the smallest budget <= x that reaches best[x]
    target = best[x]
    b = int(np.argmax(best[: x + 1] >= target - 1e-9))
    m = int(bestm_at(p, t, trace, bestm, vis, bit, b, target, opened, grid))
    oh = sum(p.overhead_ms[t][l] for l in vis if m & bit[l] and (t, l) not in opened)
    b -= int(round(oh / grid))
    out = {}
    for j in range(len(items) - 1, -1, -1):
        code = int(trace[j][m][b])
        l, pm = divmod(code, 64)
        out[items[j]] = l
        b -= cost[l]
        m = pm
    return out


def bestm_at(p, t, trace, bestm, vis, bit, b, target, opened, grid):
    return bestm[b]
