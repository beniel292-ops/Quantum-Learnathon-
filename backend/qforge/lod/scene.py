"""Synthetic VR scenes for the LOD solver until the headset's measured cost table
(perf.costs) arrives.  The cost numbers are PLACEHOLDERS shaped like a Quest 3
scene; every result must be re-run with the measured table."""
from __future__ import annotations

import math
import random

from .solver import LodProblem

# levels: full (mesh + label), simple mesh, flat icon, hidden
PLACEHOLDER_COSTS = {
    #          quality per level            per-instance ms              draw-call overhead ms
    "qubit": ([1.0, 0.65, 0.3, 0.0], [0.060, 0.025, 0.008, 0.0], [0.20, 0.12, 0.06, 0.0]),
    "link":  ([1.0, 0.6, 0.0],       [0.040, 0.015, 0.0],        [0.15, 0.10, 0.0]),
    "arc":   ([1.0, 0.5, 0.0],       [0.090, 0.030, 0.0],        [0.25, 0.12, 0.0]),
    "token": ([1.0, 0.55, 0.0],      [0.050, 0.020, 0.0],        [0.18, 0.10, 0.0]),
    "label": ([1.0, 0.4, 0.0],       [0.070, 0.020, 0.0],        [0.22, 0.10, 0.0]),
    "panel": ([1.0, 0.7, 0.3, 0.0],  [0.400, 0.180, 0.060, 0.0], [0.30, 0.20, 0.10, 0.0]),
}
MIX = {"qubit": 7, "link": 6, "arc": (8, 20), "token": (4, 10), "label": (13, 30), "panel": 3}


def cost_table(costs=PLACEHOLDER_COSTS):
    q = {t: v[0] for t, v in costs.items()}
    g = {t: v[1] for t, v in costs.items()}
    o = {t: v[2] for t, v in costs.items()}
    return q, g, o


def random_scene(seed: int, budget_frac=None, costs=PLACEHOLDER_COSTS):
    rng = random.Random(seed)
    types, pos = [], []
    for t, m in MIX.items():
        k = m if isinstance(m, int) else rng.randint(*m)
        for _ in range(k):
            types.append(t)
            if t == "panel":
                pos.append((rng.uniform(-1.5, 1.5), rng.uniform(1.0, 2.0), rng.uniform(0.5, 1.5)))
            else:
                pos.append((rng.uniform(-0.5, 0.5), rng.uniform(0.8, 1.6), rng.uniform(0.4, 1.4)))
    head = (rng.uniform(-0.6, 0.6), 1.6, -rng.uniform(0.2, 1.2))
    ang = rng.uniform(-0.8, 0.8)
    fwd = (math.sin(ang), -0.3, math.cos(ang))
    route = set(rng.sample(range(len(types)), k=min(8, len(types))))
    selected = rng.randrange(len(types))
    imp, dist = importance(types, pos, head, fwd, route, {selected})
    q, g, o = cost_table(costs)
    full = sum(g[t][0] for t in types) + sum(o[t][0] for t in set(types))
    frac = budget_frac if budget_frac is not None else rng.uniform(0.35, 0.7)
    return LodProblem(types, imp, q, g, o, round(full * frac, 4)), dist


def importance(types, pos, head, fwd, route=(), selected=(), fov_deg=100):
    """Bigger when near, near the gaze direction, on the current route, or selected."""
    fn = math.sqrt(sum(f * f for f in fwd)) or 1.0
    imp, dist = [], []
    for i, p in enumerate(pos):
        d = [p[j] - head[j] for j in range(3)]
        r = math.sqrt(sum(x * x for x in d)) or 1e-6
        cosang = sum(d[j] * fwd[j] for j in range(3)) / (r * fn)
        ang = math.degrees(math.acos(max(-1.0, min(1.0, cosang))))
        in_view = 1.0 if ang <= fov_deg / 2 else 0.15
        gaze = math.exp(-(ang / 25.0) ** 2)
        w = in_view * (0.3 + gaze) / (0.5 + r)
        if i in route:
            w *= 1.6
        if i in selected:
            w *= 2.5
        imp.append(round(w, 5))
        dist.append(r)
    return imp, dist
