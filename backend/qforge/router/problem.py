"""Routing problem: logical two-qubit gates on a coupling graph.

State = (counts, l2p)
  counts[q] = how many of logical qubit q's two-qubit gates are already executed
  l2p[q]    = physical qubit currently holding logical qubit q

Executed gates always form a down-set of the gate DAG, and a down-set is fully
described by the per-qubit counts, so this state is exact.  After every SWAP we
execute every gate that has become executable ("closure"); executing a gate is
free and never hurts, and the closure is unique.
"""
from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field
from itertools import permutations

import numpy as np

INF = 10**9


def all_pairs_dist(n_phys: int, edges: list[tuple[int, int]]) -> np.ndarray:
    d = np.full((n_phys, n_phys), INF, dtype=np.int64)
    adj = [[] for _ in range(n_phys)]
    for a, b in edges:
        adj[a].append(b)
        adj[b].append(a)
    for s in range(n_phys):
        d[s, s] = 0
        dq = deque([s])
        while dq:
            u = dq.popleft()
            for v in adj[u]:
                if d[s, v] == INF:
                    d[s, v] = d[s, u] + 1
                    dq.append(v)
    return d


@dataclass
class RoutingProblem:
    n_logical: int
    gates: list[tuple[int, int]]          # logical 2q gates, program order
    n_phys: int
    edges: list[tuple[int, int]]          # undirected, usable links only
    dist: np.ndarray = field(init=False)
    qgates: list[list[int]] = field(init=False)   # per logical qubit, gate ids in order
    edge_set: set = field(init=False)

    def __post_init__(self):
        self.edges = sorted({(min(a, b), max(a, b)) for a, b in self.edges if a != b})
        self.edge_set = set(self.edges)
        self.dist = all_pairs_dist(self.n_phys, self.edges)
        self.qgates = [[] for _ in range(self.n_logical)]
        for gi, (a, b) in enumerate(self.gates):
            if a == b:
                raise ValueError("two-qubit gate on one qubit")
            self.qgates[a].append(gi)
            self.qgates[b].append(gi)
        self.adj = [[] for _ in range(self.n_phys)]
        for a, b in self.edges:
            self.adj[a].append(b)
            self.adj[b].append(a)
        self._dist_list = self.dist.tolist()

    # ------------------------------------------------------------------ state
    def adjacent(self, p: int, q: int) -> bool:
        return self._dist_list[p][q] == 1

    def next_gate(self, counts, q):
        c = counts[q]
        lst = self.qgates[q]
        return lst[c] if c < len(lst) else -1

    def closure(self, counts, l2p):
        """Execute every executable gate. Returns (new_counts tuple, executed list)."""
        counts = list(counts)
        executed = []
        changed = True
        D = self._dist_list
        while changed:
            changed = False
            for q in range(self.n_logical):
                g = self.next_gate(counts, q)
                if g < 0:
                    continue
                a, b = self.gates[g]
                other = b if a == q else a
                if other < q:
                    continue  # handled from the smaller qubit
                if self.next_gate(counts, other) == g and D[l2p[a]][l2p[b]] == 1:
                    counts[a] += 1
                    counts[b] += 1
                    executed.append(g)
                    changed = True
        return tuple(counts), executed

    def is_done(self, counts) -> bool:
        return all(counts[q] == len(self.qgates[q]) for q in range(self.n_logical))

    def front(self, counts):
        out = []
        for q in range(self.n_logical):
            g = self.next_gate(counts, q)
            if g < 0:
                continue
            a, b = self.gates[g]
            other = b if a == q else a
            if other > q and self.next_gate(counts, other) == g:
                out.append(g)
        return out

    def proven_floor(self, counts, l2p) -> int:
        """Admissible lower bound on remaining SWAPs.

        Front gates touch disjoint qubits. A SWAP moves two qubits one step each,
        so it can shorten at most two front gates by one step each.  Every front
        gate (a,b) needs dist-1 steps of shortening before it can run.
        """
        D = self._dist_list
        s = 0
        m = 0
        for g in self.front(counts):
            a, b = self.gates[g]
            d = D[l2p[a]][l2p[b]]
            if d >= INF:
                return INF
            d -= 1
            s += d
            if d > m:
                m = d
        return max(m, (s + 1) // 2)

    def useful_swaps(self, counts, l2p):
        """Edges whose SWAP moves at least one logical qubit with work left."""
        p2l = [-1] * self.n_phys
        for q, p in enumerate(l2p):
            p2l[p] = q
        out = []
        for a, b in self.edges:
            qa, qb = p2l[a], p2l[b]
            ua = qa >= 0 and counts[qa] < len(self.qgates[qa])
            ub = qb >= 0 and counts[qb] < len(self.qgates[qb])
            if ua or ub:
                out.append((a, b))
        return out, p2l

    def apply_swap(self, l2p, p2l, edge):
        a, b = edge
        new = list(l2p)
        qa, qb = p2l[a], p2l[b]
        if qa >= 0:
            new[qa] = b
        if qb >= 0:
            new[qb] = a
        return tuple(new)

    # ----------------------------------------------------------------- layout
    def feasible(self) -> bool:
        """Can every gate's qubit pair be placed in one connected component?"""
        comps = self.components()
        # all logical qubits that interact (transitively) must share a component
        parent = list(range(self.n_logical))

        def find(x):
            while parent[x] != x:
                parent[x] = parent[parent[x]]
                x = parent[x]
            return x

        for a, b in self.gates:
            parent[find(a)] = find(b)
        groups = {}
        for q in range(self.n_logical):
            groups.setdefault(find(q), []).append(q)
        sizes = sorted((len(g) for g in groups.values()), reverse=True)
        caps = sorted((len(c) for c in comps), reverse=True)
        # greedy bin fit (tiny sizes, good enough and exact for <=2 groups)
        caps = list(caps)
        for s in sizes:
            caps.sort(reverse=True)
            if not caps or caps[0] < s:
                return False
            caps[0] -= s
        return True

    def components(self):
        seen = [False] * self.n_phys
        comps = []
        for s in range(self.n_phys):
            if seen[s]:
                continue
            comp = []
            dq = deque([s])
            seen[s] = True
            while dq:
                u = dq.popleft()
                comp.append(u)
                for v in self.adj[u]:
                    if not seen[v]:
                        seen[v] = True
                        dq.append(v)
            comps.append(comp)
        return comps

    def automorphisms(self):
        import networkx as nx
        from networkx.algorithms.isomorphism import GraphMatcher

        G = nx.Graph()
        G.add_nodes_from(range(self.n_phys))
        G.add_edges_from(self.edges)
        return [m for m in GraphMatcher(G, G).isomorphisms_iter()]

    def layouts(self):
        """All injective layouts, one per automorphism class of the chip graph."""
        autos = self.automorphisms()
        seen = set()
        for perm in permutations(range(self.n_phys), self.n_logical):
            key = min(tuple(a[p] for p in perm) for a in autos)
            if key in seen:
                continue
            seen.add(key)
            yield perm

    def initial_states(self):
        """(floor, counts, l2p) for every layout class, sorted by proven floor."""
        zero = tuple([0] * self.n_logical)
        out = []
        D = self._dist_list
        for l2p in self.layouts():
            if any(D[l2p[a]][l2p[b]] >= INF for a, b in self.gates):
                continue  # an interacting pair sits in two disconnected parts
            counts, _ = self.closure(zero, l2p)
            f = self.proven_floor(counts, l2p)
            if f < INF:
                out.append((f, counts, l2p))
        out.sort(key=lambda t: t[0])
        return out
