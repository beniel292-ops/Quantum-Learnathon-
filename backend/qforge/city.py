"""City traffic-light twin: a toy 7-junction city whose question "where should the
police add traffic lights?" becomes a QUBO, then a QAOA circuit that our certified
router fits onto the 7-qubit chip.

One junction = one qubit, one road = one two-qubit gate (RZZ).  Bit x_i = 1 means
junction i has a traffic light in the plan.

Delay model (simple, explainable, made up for the demo, not measured traffic data):
  load_i      cars per hour through junction i  = (sum of flows on its roads) / 2
  no light    each car waits  free_s + k * (load_i / capacity)^2  seconds (queues grow fast)
  light       each car waits  signal_s seconds (a fixed share of the red phase)
  two lights on one road, uncoordinated: each car on that road stops twice -> + stop_start_s
  a new light costs light_cost "car-seconds per hour" (installation and upkeep, spread out)
Total cost C(x) = sum_i load_i * wait_i(x_i) + sum_roads flow * stop_start_s * x_a x_b
                  + light_cost * (number of NEW lights)
which is a quadratic function of the bits: a QUBO on the road graph.

Seven junctions give 2^7 = 128 possible plans, which a laptop checks in well under a
millisecond.  The quantum path is a demonstration of the pipeline (and of how much the
routing matters on a noisy chip), not a speed-up.
"""
from __future__ import annotations

import copy
import itertools
import math
import time
from typing import Optional

import numpy as np
from qiskit import QuantumCircuit

DEFAULT_CITY = {
    "city_id": "toy-city-7",
    "version": 1,
    "junctions": [
        {"id": 0, "name": "Market Square", "pos": [0.0, 0.0], "light": False},
        {"id": 1, "name": "Station Road", "pos": [220.0, 40.0], "light": False},
        {"id": 2, "name": "School Lane", "pos": [-200.0, 90.0], "light": False},
        {"id": 3, "name": "Hospital Gate", "pos": [90.0, -170.0], "light": False},
        {"id": 4, "name": "Harbour Bridge", "pos": [420.0, -60.0], "light": False},
        {"id": 5, "name": "Riverside", "pos": [260.0, -260.0], "light": False},
        {"id": 6, "name": "Old Mill", "pos": [-120.0, -300.0], "light": False},
    ],
    # flows in cars per hour (both directions together)
    "roads": [
        {"a": 0, "b": 1, "flow": 900}, {"a": 0, "b": 2, "flow": 500}, {"a": 0, "b": 3, "flow": 700},
        {"a": 1, "b": 3, "flow": 300}, {"a": 1, "b": 4, "flow": 800}, {"a": 3, "b": 5, "flow": 400},
        {"a": 4, "b": 5, "flow": 600}, {"a": 5, "b": 6, "flow": 700}, {"a": 2, "b": 6, "flow": 250},
    ],
    "model": {"free_s": 4.0, "k_s": 40.0, "capacity_vph": 1200.0, "signal_s": 15.0,
              "stop_start_s": 8.0, "light_cost": 3000.0},
}


class CityError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code, self.message = code, message


class City:
    def __init__(self, state: Optional[dict] = None):
        self.state = copy.deepcopy(state or DEFAULT_CITY)
        self.original = copy.deepcopy(DEFAULT_CITY)

    # ------------------------------------------------------------ basics
    @property
    def n(self) -> int:
        return len(self.state["junctions"])

    @property
    def version(self) -> int:
        return self.state["version"]

    def roads(self, active_only=True):
        return [r for r in self.state["roads"] if r["flow"] > 0 or not active_only]

    def loads(self) -> list[float]:
        load = [0.0] * self.n
        for r in self.roads():
            load[r["a"]] += r["flow"] / 2
            load[r["b"]] += r["flow"] / 2
        return load

    def existing(self) -> list[int]:
        return [1 if j["light"] else 0 for j in self.state["junctions"]]

    def wait_no_light(self, load: float) -> float:
        m = self.state["model"]
        return m["free_s"] + m["k_s"] * (load / m["capacity_vph"]) ** 2

    # ------------------------------------------------------------ model
    def qubo(self):
        """C(x) = const + sum a_i x_i + sum b_ij x_i x_j  (cost to MINIMISE, car-seconds per hour)."""
        m = self.state["model"]
        load = self.loads()
        ex = self.existing()
        const, a, b = 0.0, [0.0] * self.n, {}
        for i in range(self.n):
            w0 = load[i] * self.wait_no_light(load[i])
            const += w0
            a[i] = load[i] * m["signal_s"] - w0 + (0.0 if ex[i] else m["light_cost"])
        for r in self.roads():
            key = (min(r["a"], r["b"]), max(r["a"], r["b"]))
            b[key] = b.get(key, 0.0) + r["flow"] * m["stop_start_s"]
        return const, a, b

    def cost(self, x, include_install=True) -> float:
        const, a, b = self.qubo()
        c = const + sum(a[i] * x[i] for i in range(self.n)) + sum(v * x[i] * x[j] for (i, j), v in b.items())
        if not include_install:
            m = self.state["model"]
            ex = self.existing()
            c -= sum(m["light_cost"] for i in range(self.n) if x[i] and not ex[i])
        return c

    def metric(self, x) -> dict:
        """Traffic metric for a plan (installation cost left out: this is what drivers feel)."""
        m = self.state["model"]
        load = self.loads()
        per = []
        for i in range(self.n):
            per.append(m["signal_s"] if x[i] else self.wait_no_light(load[i]))
        stop = sum(r["flow"] * m["stop_start_s"] for r in self.roads() if x[r["a"]] and x[r["b"]])
        total = sum(load[i] * per[i] for i in range(self.n)) + stop        # car-seconds per hour
        passes = sum(load) or 1.0
        return {"avg_wait_s": round(total / passes, 2), "total_delay_car_h_per_h": round(total / 3600, 2),
                "lights": [i for i in range(self.n) if x[i]], "per_junction_wait_s": [round(p, 1) for p in per],
                "double_stops_cars_per_h": int(sum(r["flow"] for r in self.roads() if x[r["a"]] and x[r["b"]]))}

    def brute_force(self):
        t0 = time.perf_counter()
        best, best_c = None, math.inf
        for bits in itertools.product((0, 1), repeat=self.n):
            c = self.cost(bits)
            if c < best_c - 1e-9:
                best, best_c = bits, c
        return list(best), best_c, (time.perf_counter() - t0) * 1000

    # ------------------------------------------------------------ edits
    def apply(self, cmd: dict) -> dict:
        bv = cmd.get("base_version")
        if bv is not None and bv != self.version:
            raise CityError("stale_version", f"city is at version {self.version}, edit was for {bv}")
        op = cmd.get("op")
        if op == "set_flow":
            a, b = cmd.get("a"), cmd.get("b")
            v = cmd.get("value")
            if v is None or not 0 <= float(v) <= 5000:
                raise CityError("bad_request", "flow must be between 0 and 5000 cars per hour")
            road = next((r for r in self.state["roads"] if {r["a"], r["b"]} == {a, b}), None)
            if road is None:
                raise CityError("bad_target", f"no road between junctions {a} and {b}")
            road["flow"] = int(round(float(v)))
        elif op == "set_light":
            j = cmd.get("junction")
            if not isinstance(j, int) or not 0 <= j < self.n:
                raise CityError("bad_target", f"no junction {j}")
            self.state["junctions"][j]["light"] = bool(cmd.get("value"))
        elif op == "restore":
            keep = self.version
            self.state = copy.deepcopy(self.original)
            self.state["version"] = keep
        else:
            raise CityError("bad_request", f"unknown city edit {op!r}")
        self.state["version"] += 1
        return self.layout()

    def layout(self) -> dict:
        load = self.loads()
        return {
            "city_id": self.state["city_id"], "version": self.version,
            "junctions": [{**j, "load_vph": round(load[j["id"]]), "qubit": j["id"],
                           "wait_no_light_s": round(self.wait_no_light(load[j["id"]]), 1)}
                          for j in self.state["junctions"]],
            "roads": [{"a": r["a"], "b": r["b"], "flow_vph": r["flow"], "open": r["flow"] > 0}
                      for r in self.state["roads"]],
            "model": dict(self.state["model"]),
            "encoding": "junction i = logical qubit i; open road = one RZZ gate; bit 1 = traffic light",
        }

    # ------------------------------------------------------------ QAOA
    def ising(self):
        """C(x) with x_i = (1 - z_i)/2  ->  offset + sum h_i z_i + sum J_ij z_i z_j, scaled so max |coef| = 1."""
        _, a, b = self.qubo()
        h = [-a[i] / 2 for i in range(self.n)]
        J = {}
        for (i, j), v in b.items():
            h[i] -= v / 4
            h[j] -= v / 4
            J[(i, j)] = v / 4
        scale = max([abs(v) for v in h] + [abs(v) for v in J.values()] + [1e-9])
        return [v / scale for v in h], {k: v / scale for k, v in J.items()}, scale

    def energies(self) -> np.ndarray:
        """Scaled Ising energy of every basis state (index bit i = junction i, Qiskit order)."""
        h, J, _ = self.ising()
        idx = np.arange(2 ** self.n)
        z = 1 - 2 * ((idx[:, None] >> np.arange(self.n)) & 1)
        e = z @ np.array(h)
        for (i, j), v in J.items():
            e = e + v * z[:, i] * z[:, j]
        return e

    def costs_all(self) -> np.ndarray:
        idx = np.arange(2 ** self.n)
        return np.array([self.cost([(k >> i) & 1 for i in range(self.n)]) for k in idx])

    def circuit(self, gammas, betas) -> QuantumCircuit:
        h, J, _ = self.ising()
        qc = QuantumCircuit(self.n, name=f"city{self.n}_p{len(gammas)}")
        qc.h(range(self.n))
        for g, bt in zip(gammas, betas):
            for (i, j), v in sorted(J.items()):
                qc.rzz(2 * g * v, i, j)
            for i in range(self.n):
                if abs(h[i]) > 1e-12:
                    qc.rz(2 * g * h[i], i)
            for i in range(self.n):
                qc.rx(2 * bt, i)
        return qc


def _apply_rx_all(psi: np.ndarray, n: int, beta: float) -> np.ndarray:
    c, s = math.cos(beta), -1j * math.sin(beta)
    t = psi.reshape([2] * n)       # axis n-1-i is qubit i (C order, little-endian index)
    for ax in range(n):
        t0 = np.take(t, 0, axis=ax)
        t1 = np.take(t, 1, axis=ax)
        t = np.stack([c * t0 + s * t1, s * t0 + c * t1], axis=ax)
    return t.reshape(-1)


def qaoa_state(energies: np.ndarray, n: int, gammas, betas) -> np.ndarray:
    psi = np.full(2 ** n, 1 / math.sqrt(2 ** n), dtype=complex)
    for g, b in zip(gammas, betas):
        psi = psi * np.exp(-1j * g * energies)
        psi = _apply_rx_all(psi, n, b)
    return psi


def optimise_qaoa(city: City, p: int = 1, seed: int = 0):
    """Grid search + Nelder-Mead on the exact 7-qubit state (laptop, milliseconds).
    Objective: expected scaled energy (standard QAOA)."""
    from scipy.optimize import minimize

    E = city.energies()
    n = city.n

    def f(x):
        psi = qaoa_state(E, n, x[:p], x[p:])
        return float(np.real(np.sum(np.abs(psi) ** 2 * E)))

    # p = 1 landscape on a grid (both signs matter: the fields are much larger than the couplings)
    p1 = lambda g, b: float(np.real(np.sum(np.abs(qaoa_state(E, n, [g], [b])) ** 2 * E)))
    gs = np.linspace(-math.pi, math.pi, 65)
    bs = np.linspace(-math.pi / 2, math.pi / 2, 33)
    _, g0, b0 = min((p1(g, b), g, b) for g in gs for b in bs)
    starts = [np.array([g0 * (k + 1) / p for k in range(p)] + [b0 * (p - k) / p for k in range(p)]),
              np.array([g0] * p + [b0] * p)]
    best = None
    for x0 in starts:
        r = minimize(f, x0, method="Nelder-Mead", options={"xatol": 1e-4, "fatol": 1e-7, "maxiter": 4000})
        if best is None or r.fun < best.fun:
            best = r
    x = best.x
    psi = qaoa_state(E, n, x[:p], x[p:])
    return [float(v) for v in x[:p]], [float(v) for v in x[p:]], np.abs(psi) ** 2


def bits_of_key(key: str, n: int) -> list[int]:
    """Qiskit count key (clbit 0 is the rightmost character) -> bits per junction."""
    key = key.replace(" ", "")
    return [int(key[-1 - i]) for i in range(n)]


def decode(city: City, counts: dict) -> dict:
    """Standard QAOA read-out: score every sampled plan classically, keep the best one."""
    shots = sum(counts.values()) or 1
    scored = sorted(((city.cost(bits_of_key(k, city.n)), k, v) for k, v in counts.items()))
    c, k, v = scored[0]
    exp_cost = sum(city.cost(bits_of_key(kk, city.n)) * vv for kk, vv in counts.items()) / shots
    return {"bits": bits_of_key(k, city.n), "cost": c, "freq": v / shots, "expected_cost": exp_cost}


def strategy(city: City, gammas, betas, ideal_probs, sampled: dict[str, dict]) -> dict:
    """Build the city.strategy payload. sampled: router name -> counts from the noisy chip."""
    n = city.n
    ex = city.existing()
    best, best_c, bf_ms = city.brute_force()
    k_opt = sum(b << i for i, b in enumerate(best))
    costs = city.costs_all()
    worst = float(costs.max())
    ratio = lambda c: round((worst - c) / (worst - best_c), 4) if worst > best_c else 1.0
    quantum = {}
    for router, counts in sampled.items():
        d = decode(city, counts)
        shots = sum(counts.values()) or 1
        p_opt = sum(v for kk, v in counts.items() if bits_of_key(kk, n) == best) / shots
        quantum[router] = {"p_optimal": round(p_opt, 4), "found_optimal": d["bits"] == best,
                           "best_sample": [i for i in range(n) if d["bits"][i]],
                           "approx_ratio": ratio(d["expected_cost"]), "shots": shots}
    ideal_exp = float(np.sum(ideal_probs * costs))
    chosen = quantum.get("certified")
    plan_bits = best if chosen is None or chosen["found_optimal"] else \
        [1 if i in chosen["best_sample"] else 0 for i in range(n)]
    before = city.metric(ex)
    after = city.metric(plan_bits)
    names = [j["name"] for j in city.state["junctions"]]
    load = city.loads()
    return {
        "city_version": city.version,
        "lights": [i for i in range(n) if plan_bits[i]],
        "add": [i for i in range(n) if plan_bits[i] and not ex[i]],
        "remove": [i for i in range(n) if ex[i] and not plan_bits[i]],
        "names": {str(i): names[i] for i in range(n)},
        "source": "quantum sample (certified route), checked against brute force",
        "matches_exact": plan_bits == best,
        "exact": {"lights": [i for i in range(n) if best[i]], "cost": round(best_c, 1),
                  "method": f"brute force over all {2 ** n} plans", "time_ms": round(bf_ms, 2)},
        "qaoa": {"p": len(gammas), "gammas": [round(g, 4) for g in gammas], "betas": [round(b, 4) for b in betas],
                 "p_optimal_ideal": round(float(ideal_probs[k_opt]), 4), "approx_ratio_ideal": ratio(ideal_exp)},
        "quantum": quantum,
        "metric": {"before": before, "after": after,
                   "saved_pct": round(100 * (1 - after["avg_wait_s"] / before["avg_wait_s"]), 1)
                   if before["avg_wait_s"] else 0.0},
        "per_junction": [{"id": i, "name": names[i], "load_vph": round(load[i]),
                          "light_before": bool(ex[i]), "light_after": bool(plan_bits[i]),
                          "wait_before_s": before["per_junction_wait_s"][i],
                          "wait_after_s": after["per_junction_wait_s"][i]} for i in range(n)],
        "note": f"{2 ** n} plans can be checked instantly on a laptop; the quantum path shows the pipeline, "
                f"not a speed-up.",
    }


def explain_city(city: City, s: dict, cx_by_router: dict | None = None) -> list[str]:
    names = s["names"]
    nm = lambda i: names[str(i)]
    out = [f"City question: where should traffic lights go at the {city.n} junctions? Each junction is one "
           f"qubit and each open road is one two-qubit gate, so the city's road map becomes the circuit."]
    lights = s["lights"]
    b, a = s["metric"]["before"], s["metric"]["after"]
    if lights:
        out.append(f"Best plan: lights at {', '.join(nm(i) for i in lights)}. Average wait per car at a junction "
                   f"goes from {b['avg_wait_s']:.1f} s to {a['avg_wait_s']:.1f} s ({s['metric']['saved_pct']:.0f}% less).")
    else:
        out.append("Best plan: no new lights; traffic is light enough that signals would add waiting.")
    pj = s["per_junction"]
    for j in sorted((p for p in pj if p["light_after"] and not p["light_before"]), key=lambda p: -p["load_vph"])[:2]:
        out.append(f"{j['name']}: {j['load_vph']} cars per hour wait {j['wait_before_s']:.0f} s each without a "
                   f"light and {j['wait_after_s']:.0f} s with one.")
    busy_skipped = [p for p in pj if not p["light_after"] and p["load_vph"] >= 600]
    for j in busy_skipped[:1]:
        nb = [r for r in city.roads() if j["id"] in (r["a"], r["b"])]
        lit_nb = [r for r in nb if (r["b"] if r["a"] == j["id"] else r["a"]) in lights]
        why = ("a light there would make cars on the road to " +
               nm(lit_nb[0]["b"] if lit_nb[0]["a"] == j["id"] else lit_nb[0]["a"]) + " stop twice") if lit_nb \
            else "its queue is short enough that a light would cost more than it saves"
        out.append(f"No light at {j['name']}: {why}.")
    out.append(f"Checked against all {2 ** city.n} plans by brute force: "
               + ("the quantum answer is the exact best plan." if s["matches_exact"]
                  else "the quantum samples missed the best plan, so the exact one is shown."))
    q = s["quantum"]
    if "certified" in q:
        line = f"On the noisy chip the best plan appeared in {100 * q['certified']['p_optimal']:.0f}% of shots with our route"
        if "lightsabre" in q:
            line += f" and {100 * q['lightsabre']['p_optimal']:.0f}% with LightSABRE's"
        line += f" (noise-free: {100 * s['qaoa']['p_optimal_ideal']:.0f}%)."
        out.append(line)
    out.append(s["note"].capitalize())
    return out


_CACHE: dict = {}


def city_circuit(city: City, p: int = 2):
    """QAOA circuit for the current city with optimised angles (cached per city state)."""
    import json

    if not 1 <= p <= 3:
        raise ValueError("city QAOA depth p must be 1, 2 or 3")
    key = (json.dumps([city.state["roads"], [j["light"] for j in city.state["junctions"]], city.state["model"]],
                      sort_keys=True), p)
    if key not in _CACHE:
        g, b, probs = optimise_qaoa(city, p)
        _CACHE[key] = (city.circuit(g, b), g, b, probs)
    return _CACHE[key]
