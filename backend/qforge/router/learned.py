"""Learned SWAP floor + the paper's calibration recipes.

A learned model f(s) predicts h*(s), the fewest SWAPs still needed from state s.
Used raw it can over-predict and prune the optimum.  Calibration subtracts a
margin so that, on the states of an optimal plan (the "best route"), the floor
is too high with small, controlled probability:

  per_depth : margin_k = conformal quantile of S = f(s*_k) - h*(s*_k) over
              best-route states at level k, at level 1 - delta/K   (Thm 2)
  joint     : scale per level by sigma_k, T = max_k S_k/sigma_k per instance,
              one quantile at 1 - delta; margin_k = q * sigma_k
  per_node  : the usual recipe - one quantile at 1 - delta over random states
              (no path-local accounting; expected to break the promise)
  raw       : no margin at all

Levels at or beyond K, and levels whose calibration set is too small for the
requested quantile, fall back to the proven floor (zero risk there).
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np

from .features import FEATURES, features


def conformal_quantile(scores, alpha):
    """Finite-sample split-conformal quantile at level 1-alpha (inf if too few)."""
    s = np.sort(np.asarray(scores, dtype=float))
    n = len(s)
    k = math.ceil((n + 1) * (1 - alpha))
    if n == 0 or k > n:
        return math.inf
    return float(s[k - 1])


# ----------------------------------------------------------- model compile
def compile_lgbm(booster) -> str:
    """Turn a LightGBM model into plain Python source (fast single-row predict)."""
    dump = booster.dump_model()
    lines = ["def predict(x):", "    s = 0.0"]

    def node(n, ind):
        pad = "    " * ind
        if "leaf_value" in n:
            lines.append(f"{pad}s += {n['leaf_value']!r}")
            return
        assert n["decision_type"] == "<="
        lines.append(f"{pad}if x[{n['split_feature']}] <= {n['threshold']!r}:")
        node(n["left_child"], ind + 1)
        lines.append(f"{pad}else:")
        node(n["right_child"], ind + 1)

    for t in dump["tree_info"]:
        node(t["tree_structure"], 1)
    lines.append("    return s")
    return "\n".join(lines) + "\n"


def load_predict(src: str):
    ns: dict = {}
    exec(compile(src, "<lgbm>", "exec"), ns)
    return ns["predict"]


# ------------------------------------------------------------- floor object
class LearnedFloor:
    def __init__(self, predict_src: str, calib: dict, mode: str = "per_depth"):
        self.src = predict_src
        self.predict = load_predict(predict_src)
        self.calib = calib
        self.set_mode(mode)

    def set_mode(self, mode: str):
        self.mode = mode
        c = self.calib
        self.K = int(c["K"])
        self.delta = float(c["delta"])
        if mode == "per_depth":
            self.margins = [float(m) for m in c["per_depth"]]
        elif mode == "joint":
            q = c["joint_q"]
            self.margins = [q * s for s in c["sigma"]]
        elif mode == "per_node":
            self.margins = [c["per_node_q"]] * self.K
        elif mode == "raw":
            self.margins = [0.0] * self.K
        else:
            raise ValueError(mode)
        self.cache = {}
        return self

    @property
    def guarantee_delta(self):
        return self.delta if self.mode in ("per_depth", "joint") else None

    def __call__(self, prob, counts, l2p, depth, proven):
        if depth >= self.K:
            return proven
        m = self.margins[depth]
        if m == math.inf:
            return proven
        key = (counts, l2p, depth)
        v = self.cache.get(key)
        if v is None:
            p = self.predict(features(prob, counts, l2p, depth, proven))
            v = math.ceil(p - m - 1e-9)
            self.cache[key] = v
        return v if v > proven else proven

    def reset(self):
        self.cache = {}

    # ----------------------------------------------------------- persistence
    def save(self, d: Path):
        d.mkdir(parents=True, exist_ok=True)
        (d / "floor_model.py").write_text(self.src)
        (d / "calibration.json").write_text(json.dumps(self.calib, indent=2))

    @classmethod
    def load(cls, d: Path, mode: str = "per_depth"):
        return cls((d / "floor_model.py").read_text(), json.loads((d / "calibration.json").read_text()), mode)


def calibrate(predict, calib_rows, sigma_rows, pernode_rows, n_calib_instances, K=10, delta=0.05):
    """calib_rows: best-route rows of calibration instances (dicts with x, label, level, seed)."""
    by_level = {k: [] for k in range(K)}
    per_inst = {}
    for r in calib_rows:
        s = predict(r["x"]) - r["label"]
        if r["level"] < K:
            by_level[r["level"]].append(s)
            per_inst.setdefault(r["seed"], []).append((r["level"], s))
    per_depth = [conformal_quantile(by_level[k], delta / K) for k in range(K)]
    # sigma per level from separate rows (fixed before calibration)
    sig_by = {k: [] for k in range(K)}
    for r in sigma_rows:
        if r["level"] < K:
            sig_by[r["level"]].append(predict(r["x"]) - r["label"])
    sigma = []
    for k in range(K):
        v = sig_by[k]
        sd = float(np.std(v)) if len(v) >= 10 else (sigma[-1] if sigma else 1.0)
        sigma.append(max(sd, 0.05))
    T = []
    for seed, lst in per_inst.items():
        T.append(max(s / sigma[k] for k, s in lst))
    # instances with no levels (optimum 0) cannot fail: they count as -inf scores
    n_empty = max(0, n_calib_instances - len(T))
    T_all = T + [-math.inf] * n_empty
    joint_q = conformal_quantile(T_all, delta)
    pn = [predict(r["x"]) - r["label"] for r in pernode_rows]
    per_node_q = conformal_quantile(pn, delta)
    return {
        "K": K, "delta": delta, "features": FEATURES,
        "per_depth": per_depth, "level_counts": [len(by_level[k]) for k in range(K)],
        "sigma": sigma, "joint_q": joint_q, "n_calib_instances": n_calib_instances,
        "per_node_q": per_node_q, "n_per_node": len(pn),
    }
