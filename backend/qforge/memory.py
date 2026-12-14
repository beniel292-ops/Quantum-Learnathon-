"""Certified memory: results that stay valid after the chip changes.

Every entry holds a real plan (checkable) and a *proven* lower bound for one
circuit on one set of working links.  Two facts make reuse safe:

  * removing links can only make routing harder, so a proven lower bound found on
    a set of links E' is still a lower bound on any subset E of E';
  * a plan that only uses links in E is still a valid plan on any superset of E.

So after a cut we start from the best bound found on a larger chip, and after a
restore we start from the best plan found on a smaller chip.  Nothing here is a
guess: entries never store a calibrated "probably optimal" cost as a bound.
"""
from __future__ import annotations

import threading
from typing import Optional


def signature(n: int, gates) -> str:
    return f"{n}:" + ",".join(f"{a}-{b}" for a, b in gates)


class CertifiedMemory:
    def __init__(self, log=None, max_entries: int = 500):
        self.log = log
        self.max = max_entries
        self.lock = threading.Lock()
        self.entries: list[dict] = list(log.get("certified_memory", [])) if log else []

    def record(self, n: int, gates, edges, cost: int, plb: int, l2p, swaps):
        e = {"sig": signature(n, gates), "edges": sorted([min(a, b), max(a, b)] for a, b in edges),
             "cost": int(cost), "plb": int(plb), "l2p": list(l2p), "swaps": [list(s) for s in swaps]}
        with self.lock:
            # one entry per (circuit, link set): strongest bound, cheapest plan
            same = [x for x in self.entries if x["sig"] == e["sig"] and x["edges"] == e["edges"]]
            for x in same:
                e["plb"] = max(e["plb"], x["plb"])
                if x["cost"] < e["cost"]:
                    e["cost"], e["l2p"], e["swaps"] = x["cost"], x["l2p"], x["swaps"]
            self.entries = [x for x in self.entries if x not in same] + [e]
            self.entries = self.entries[-self.max:]
            if self.log:
                self.log.put("certified_memory", self.entries)

    def lower_bound(self, n: int, gates, edges) -> int:
        sig = signature(n, gates)
        es = {(min(a, b), max(a, b)) for a, b in edges}
        best = 0
        with self.lock:
            for x in self.entries:
                if x["sig"] == sig and es <= {tuple(t) for t in x["edges"]}:
                    best = max(best, x["plb"])
        return best

    def best_plan(self, n: int, gates, edges) -> Optional[tuple]:
        sig = signature(n, gates)
        es = {(min(a, b), max(a, b)) for a, b in edges}
        best = None
        with self.lock:
            for x in self.entries:
                if x["sig"] == sig and {tuple(t) for t in x["edges"]} <= es:
                    if best is None or x["cost"] < best[2]:
                        best = (tuple(x["l2p"]), [tuple(s) for s in x["swaps"]], x["cost"])
        return best

    def __len__(self):
        return len(self.entries)
