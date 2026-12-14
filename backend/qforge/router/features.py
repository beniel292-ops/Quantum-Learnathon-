"""Cheap state features for the learned SWAP floor (computed at every search node)."""
from __future__ import annotations

from .problem import INF, RoutingProblem

FEATURES = [
    "proven", "front_sum", "front_max", "n_front", "rem2q", "look_sum", "rem_nonadj",
    "rem_dist_sum", "rem_pairs", "max_rem_deg", "deg_excess", "n_logical", "n_edges", "depth",
]


def features(prob: RoutingProblem, counts, l2p, depth: int, proven: int) -> list[float]:
    D = prob._dist_list
    gates = prob.gates
    qg = prob.qgates
    n = prob.n_logical
    front_sum = 0
    front_max = 0
    n_front = 0
    look = 0
    rem = 0
    nonadj = 0
    dsum = 0
    pairs = set()
    seen_look = set()
    deg = [set() for _ in range(n)]
    for q in range(n):
        lst = qg[q]
        c = counts[q]
        for k in range(c, len(lst)):
            g = lst[k]
            a, b = gates[g]
            other = b if a == q else a
            deg[q].add(other)
            if other < q:
                continue
            # count each remaining gate once (from its smaller qubit)
            d = D[l2p[a]][l2p[b]]
            if d >= INF:
                d = 50
            rem += 1
            if d > 1:
                nonadj += 1
                dsum += d - 1
            pairs.add((a, b))
        # look-ahead: first two pending gates of this qubit
        for k in range(c, min(c + 2, len(lst))):
            g = lst[k]
            if g in seen_look:
                continue
            seen_look.add(g)
            a, b = gates[g]
            d = D[l2p[a]][l2p[b]]
            look += min(d, 50) - 1
    for g in prob.front(counts):
        a, b = gates[g]
        d = D[l2p[a]][l2p[b]] - 1
        front_sum += d
        front_max = max(front_max, d)
        n_front += 1
    physdeg = [len(prob.adj[p]) for p in range(prob.n_phys)]
    max_deg = max((len(s) for s in deg), default=0)
    excess = sum(max(0, len(deg[q]) - physdeg[l2p[q]]) for q in range(n))
    return [proven, front_sum, front_max, n_front, rem, look, nonadj, dsum, len(pairs),
            max_deg, excess, n, len(prob.edges), depth]
