"""Chip catalog and automatic chip choice.

Every chip is a fake IBM backend with a real calibration snapshot (Qiskit's fake
provider).  The catalog stops at 7 qubits on purpose: the next fake IBM chips have
15-16 qubits, where a density-matrix simulation needs 2^32 numbers (about 64 GB)
and the exact router's search grows far beyond a laptop's time budget.

Choice rule (agent's "hardware analyst" step):
  1. keep chips with enough qubits whose working links connect enough of them;
  2. for each, route the circuit quickly (greedy, a few ms) and estimate the
     success probability from that chip's own error rates;
  3. pick the highest estimate; when two are within TIE_MARGIN (absolute),
     prefer the smaller chip (cheaper to simulate, fewer idle qubits).
"""
from __future__ import annotations

import time
import warnings

TIE_MARGIN = 0.02

# name, label  (all fake IBM backends; positions are drawing coordinates in chip units)
CATALOG = [
    ("FakeManilaV2", "IBM Manila, 5 qubits in a line"),
    ("FakeQuitoV2", "IBM Quito, 5 qubits in a T"),
    ("FakeYorktownV2", "IBM Yorktown, 5 qubits in a bow-tie"),
    ("FakePerth", "IBM Perth, 7 qubits in an H"),
    ("FakeLagosV2", "IBM Lagos, 7 qubits in an H"),
    ("FakeNairobiV2", "IBM Nairobi, 7 qubits in an H"),
    ("FakeJakartaV2", "IBM Jakarta, 7 qubits in an H"),
]
DEFAULT_CHIP = "FakePerth"

H7 = frozenset({(0, 1), (1, 2), (1, 3), (3, 5), (4, 5), (5, 6)})
LAYOUTS = {
    H7: {0: [0, 0], 1: [1, 0], 2: [2, 0], 3: [1, 1], 4: [0, 2], 5: [1, 2], 6: [2, 2]},
    frozenset({(0, 1), (1, 2), (2, 3), (3, 4)}): {i: [i * 0.5, 1] for i in range(5)},
    frozenset({(0, 1), (1, 2), (1, 3), (3, 4)}): {0: [0, 0], 1: [1, 0], 2: [2, 0], 3: [1, 1], 4: [1, 2]},
    frozenset({(0, 1), (0, 2), (1, 2), (2, 3), (2, 4), (3, 4)}): {0: [0, 0], 1: [0, 2], 2: [1, 1], 3: [2, 0], 4: [2, 2]},
}
SHAPES = {H7: "H", frozenset({(0, 1), (1, 2), (2, 3), (3, 4)}): "line",
          frozenset({(0, 1), (1, 2), (1, 3), (3, 4)}): "T",
          frozenset({(0, 1), (0, 2), (1, 2), (2, 3), (2, 4), (3, 4)}): "bow-tie"}

_SNAP: dict = {}


def max_qubits() -> int:
    return max(snapshot(n)["n_qubits"] for n, _ in CATALOG)


def label(name: str) -> str:
    return dict(CATALOG).get(name, name)


def snapshot(name: str) -> dict:
    """Calibration snapshot in the twin format (cached)."""
    import copy

    if name not in _SNAP:
        from .twin import snapshot_from_fake_backend

        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            s = snapshot_from_fake_backend(name)
        edges = frozenset((l["a"], l["b"]) for l in s["links"])
        pos = LAYOUTS.get(edges, {})
        for q in s["qubits"]:
            q["pos"] = pos.get(q["id"], [q["id"], 0])
        n = len(s["qubits"])
        s["twin_id"] = "h7" if name == "FakePerth" else name.replace("Fake", "").replace("V2", "").lower()
        s["chip"] = name
        s["label"] = label(name)
        s["shape"] = SHAPES.get(edges, "other")
        s["n_qubits"] = n
        s["base_snapshot"] = f"{n}-qubit IBM fake backend ({name})"
        _SNAP[name] = s
    return copy.deepcopy(_SNAP[name])


def summary(name: str) -> dict:
    s = snapshot(name)
    cx = [l["cx_err"] for l in s["links"]]
    ro = [q["readout_err"] for q in s["qubits"]]
    return {"chip": name, "label": s["label"], "n_qubits": s["n_qubits"], "shape": s["shape"],
            "mean_cx_err": round(sum(cx) / len(cx), 5), "mean_readout_err": round(sum(ro) / len(ro), 4)}


def catalog() -> list[dict]:
    return [summary(n) for n, _ in CATALOG]


def estimate(qc, state: dict) -> dict:
    """Quick look at one chip: greedy route + estimated success on its own error rates."""
    from . import quantum as Q
    from .circuits import two_qubit_gates
    from .router.bnb import best_greedy
    from .router.problem import RoutingProblem

    n_phys = len(state["qubits"])
    edges = [(l["a"], l["b"]) for l in state["links"] if l["up"]]
    gates = two_qubit_gates(qc)
    prob = RoutingProblem(qc.num_qubits, gates, n_phys, edges)
    if qc.num_qubits > n_phys:
        return {"fits": False, "why": f"has {n_phys} qubits, needs {qc.num_qubits}"}
    if not prob.feasible():
        sizes = sorted((len(c) for c in prob.components() if len(c) > 1), reverse=True)
        return {"fits": False, "why": f"the working links split the chip into connected parts of sizes {sizes}"}
    g = best_greedy(prob, prob.initial_states(), tries=10)
    if g is None:
        return {"fits": False, "why": "no layout found"}
    routed = Q.build_routed(qc, n_phys, edges, g[0], g[1])
    low = Q.lower(routed)
    final_phys = [routed.final_wire[w] for w in range(qc.num_qubits)]
    return {"fits": True, "greedy_swaps": len(g[1]),
            "est_success": round(Q.success_estimate(low, state, final_phys), 4)}


def choose(qc, current_state: dict | None = None, keep_current: bool = False) -> dict:
    """Pick a chip for this circuit. Returns the chip.selected payload (without the twin)."""
    t0 = time.perf_counter()
    need = qc.num_qubits
    biggest = max_qubits()
    if need > biggest:
        return {"chosen": None, "needed_qubits": need, "max_qubits": biggest,
                "reason": f"This circuit needs {need} qubits, but the largest chip in the catalog has {biggest}. "
                          f"Bigger fake IBM chips (15-16 qubits) are too large for the exact router and the "
                          f"density-matrix simulator on one laptop.",
                "candidates": [], "time_ms": round((time.perf_counter() - t0) * 1000, 1)}
    cands = []
    for name, _ in CATALOG:
        # the current chip is judged as it is now (with the user's edits); others fresh
        st = current_state if current_state is not None and current_state.get("chip", DEFAULT_CHIP) == name \
            else snapshot(name)
        row = {**summary(name), **estimate(qc, st)}
        cands.append(row)
    fits = [c for c in cands if c["fits"]]
    cur = current_state.get("chip", DEFAULT_CHIP) if current_state else None
    if keep_current and cur and not any(c["chip"] == cur for c in fits):
        alt = max(fits, key=lambda c: c["est_success"]) if fits else None
        why = next((c.get("why") for c in cands if c["chip"] == cur), "it cannot run this circuit")
        return {"chosen": None, "needed_qubits": need, "max_qubits": biggest,
                "reason": f"This {need}-qubit circuit cannot run on {label(cur)} as you edited it: {why}. "
                          f"Restore a link to continue"
                          + (f", or run it on another chip (the best fresh one is {alt['label']})." if alt else "."),
                "candidates": cands, "time_ms": round((time.perf_counter() - t0) * 1000, 1)}
    if keep_current and cur and any(c["chip"] == cur for c in fits):
        chosen = next(c for c in fits if c["chip"] == cur)
        reason = (f"Kept {chosen['label']} because you changed it (a cut link or a new error rate), "
                  f"so the test is on the chip you edited.")
    elif not fits:
        return {"chosen": None, "needed_qubits": need, "max_qubits": biggest,
                "reason": "No chip in the catalog can run this circuit with its working links.",
                "candidates": cands, "time_ms": round((time.perf_counter() - t0) * 1000, 1)}
    else:
        top = max(c["est_success"] for c in fits)
        close = [c for c in fits if c["est_success"] >= top - TIE_MARGIN]
        chosen = min(close, key=lambda c: (c["n_qubits"], -c["est_success"]))
        best = max(fits, key=lambda c: c["est_success"])
        smaller = [c for c in fits if c["n_qubits"] < chosen["n_qubits"]]
        reason = (f"Picked {chosen['label']}: estimated success {100 * chosen['est_success']:.0f}% "
                  f"(quick route, {chosen['greedy_swaps']} SWAP{'s' if chosen['greedy_swaps'] != 1 else ''}, "
                  f"mean CX error {100 * chosen['mean_cx_err']:.2f}%).")
        if best["chip"] != chosen["chip"]:
            reason += (f" {best['label']} scored {100 * best['est_success']:.0f}%, within "
                       f"{100 * TIE_MARGIN:.0f} points, so the smaller chip wins.")
        elif smaller:
            s = max(smaller, key=lambda c: c["est_success"])
            reason += f" The best smaller chip, {s['label']}, scored only {100 * s['est_success']:.0f}%."
        others = len(fits) - 1
        if others:
            reason += f" Compared {len(fits)} chips that fit."
    return {"chosen": chosen["chip"], "label": chosen["label"], "needed_qubits": need, "max_qubits": biggest,
            "reason": reason, "kept_current": bool(keep_current and chosen["chip"] == cur),
            "candidates": cands, "time_ms": round((time.perf_counter() - t0) * 1000, 1)}
