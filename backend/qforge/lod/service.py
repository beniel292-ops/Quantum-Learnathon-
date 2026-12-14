"""LOD planning service behind cmd.pose -> lod.plan (stretch goal)."""
from __future__ import annotations

import itertools
import threading
import time

from .scene import PLACEHOLDER_COSTS, importance
from .solver import LodProblem, greedy_lod, solve_lod_dp

DEFAULT_BUDGET_MS = 4.0      # GPU ms left for these objects inside an 11.1 ms frame (placeholder)
MAX_EXACT_OBJECTS = 200


class LodError(ValueError):
    pass


class LodService:
    def __init__(self):
        self.lock = threading.Lock()
        self.costs = {t: {"quality": v[0], "gpu_ms": v[1], "overhead_ms": v[2]} for t, v in PLACEHOLDER_COSTS.items()}
        self.measured = False
        self.budget_ms = DEFAULT_BUDGET_MS
        self.objects: list = []
        self.ids = itertools.count(1)

    def set_costs(self, payload: dict) -> dict:
        types = payload.get("types")
        if not isinstance(types, dict) or not types:
            raise LodError("perf.costs needs types: {type: [{quality, gpu_ms, overhead_ms}, ...]}")
        table = {}
        for t, levels in types.items():
            if not isinstance(levels, list) or not levels:
                raise LodError(f"type {t!r} needs a list of levels")
            q, g, o = [], [], []
            for lv in levels:
                try:
                    q.append(float(lv["quality"]))
                    g.append(float(lv["gpu_ms"]))
                    o.append(float(lv.get("overhead_ms", 0.0)))
                except (KeyError, TypeError, ValueError):
                    raise LodError(f"type {t!r}: each level needs quality and gpu_ms numbers")
            if min(g + o) < 0 or min(q) < 0:
                raise LodError("costs and quality must be >= 0")
            if not (g[-1] == 0 and q[-1] == 0):     # always allow "hidden"
                q.append(0.0)
                g.append(0.0)
                o.append(0.0)
            table[t] = {"quality": q, "gpu_ms": g, "overhead_ms": o}
        with self.lock:
            self.costs = table
            self.measured = True
            if "budget_ms" in payload:
                b = float(payload["budget_ms"])
                if not 0 < b < 100:
                    raise LodError("budget_ms must be between 0 and 100")
                self.budget_ms = b
        return {"types": len(table), "budget_ms": self.budget_ms}

    def plan(self, pose: dict) -> dict:
        try:
            head = [float(x) for x in pose["pos"]][:3]
            fwd = [float(x) for x in pose["forward"]][:3]
        except (KeyError, TypeError, ValueError):
            raise LodError("cmd.pose needs pos [x,y,z] and forward [x,y,z]")
        fov = float(pose.get("fov_deg", 100))
        with self.lock:
            if "objects" in pose:
                objs = pose["objects"]
                if not isinstance(objs, list):
                    raise LodError("objects must be a list")
                self.objects = objs
            objs = list(self.objects)
            costs = self.costs
            budget = float(pose.get("budget_ms", self.budget_ms))
            measured = self.measured
        if not objs:
            raise LodError("no scene objects yet: send objects [{id, type, pos}] with cmd.pose once")
        unknown = sorted({o.get("type") for o in objs} - set(costs))
        if unknown:
            raise LodError(f"no cost table for object types {unknown}")
        types = [o["type"] for o in objs]
        pos = [tuple(float(v) for v in o["pos"]) for o in objs]
        route = {i for i, o in enumerate(objs) if o.get("route")}
        sel = {i for i, o in enumerate(objs) if o.get("selected")}
        imp, _ = importance(types, pos, head, fwd, route, sel, fov)
        p = LodProblem(types, imp, {t: c["quality"] for t, c in costs.items()},
                       {t: c["gpu_ms"] for t, c in costs.items()},
                       {t: c["overhead_ms"] for t, c in costs.items()}, budget, ids=[o["id"] for o in objs])
        t0 = time.perf_counter()
        if p.n <= MAX_EXACT_OBJECTS:
            r = solve_lod_dp(p)
            guarantee = {"mode": "proven", "delta": 0.0}
            solver = "exact-dp"
        else:
            r = greedy_lod(p)
            guarantee = {"mode": "anytime", "delta": None}
            solver = "greedy"
        return {
            "plan_id": f"lod-{next(self.ids)}",
            "levels": {str(p.ids[i]): int(l) for i, l in r.levels.items()},
            "predicted_ms": round(r.cost, 4),
            "budget_ms": budget,
            "quality": round(r.value, 4),
            "solver": solver,
            "guarantee": guarantee,
            "solve_ms": round((time.perf_counter() - t0) * 1000, 1),
            "costs": "measured" if measured else "placeholder",
        }
