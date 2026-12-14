"""Qiskit side: build routed circuits, LightSABRE baseline, Aer simulation, verifier."""
from __future__ import annotations

import warnings
from dataclasses import dataclass, field

import numpy as np
from qiskit import QuantumCircuit, transpile
from qiskit.quantum_info import Operator, Statevector, hellinger_fidelity
from qiskit.transpiler import CouplingMap, PassManager, StagedPassManager
from qiskit.transpiler.preset_passmanagers import generate_preset_pass_manager

BASIS = ["cx", "rz", "sx", "x"]


def strip(qc: QuantumCircuit) -> QuantumCircuit:
    """Copy without measurements or barriers."""
    out = QuantumCircuit(qc.num_qubits, name=qc.name)
    for inst in qc.data:
        if inst.operation.name in ("measure", "barrier"):
            continue
        out.append(inst.operation, [qc.find_bit(q).index for q in inst.qubits])
    return out


@dataclass
class Routed:
    router: str
    circuit: QuantumCircuit            # physical circuit, n_phys qubits, no measurements
    initial_l2p: tuple
    final_wire: list                   # final_wire[w] = physical position of wire w (w<n logical)
    swaps: int
    swap_edges: list = field(default_factory=list)


def build_routed(logical: QuantumCircuit, n_phys: int, edges: list, l2p: tuple, swap_edges: list,
                 router: str = "certified") -> Routed:
    """Interleave the logical gates with the SWAP plan, the same way the router's
    closure does: run every runnable gate, and when stuck apply the next SWAP."""
    lc = strip(logical)
    n = lc.num_qubits
    # wires: logical 0..n-1, then spare physical qubits as ancilla wires
    spare = [p for p in range(n_phys) if p not in l2p]
    pos = list(l2p) + spare          # pos[w] = physical qubit of wire w
    at = [0] * n_phys
    for w, p in enumerate(pos):
        at[p] = w
    insts = [(inst.operation, [lc.find_bit(q).index for q in inst.qubits]) for inst in lc.data]
    queues = [[] for _ in range(n)]
    for i, (_, qs) in enumerate(insts):
        for q in qs:
            queues[q].append(i)
    ptr = [0] * n
    done = [False] * len(insts)
    out = QuantumCircuit(n_phys, name=f"{lc.name}_{router}")
    es = {(min(a, b), max(a, b)) for a, b in edges}

    def runnable(i):
        op, qs = insts[i]
        if any(queues[q][ptr[q]] != i if ptr[q] < len(queues[q]) else True for q in qs):
            return False
        return True

    def adj_ok(p, q):
        return (min(p, q), max(p, q)) in es

    si = 0
    while True:
        progressed = True
        while progressed:
            progressed = False
            for q in range(n):
                if ptr[q] >= len(queues[q]):
                    continue
                i = queues[q][ptr[q]]
                if done[i] or not runnable(i):
                    continue
                op, qs = insts[i]
                phys = [pos[w] for w in qs]
                if len(qs) == 2 and not adj_ok(phys[0], phys[1]):
                    continue
                out.append(op, phys)
                done[i] = True
                for w in qs:
                    ptr[w] += 1
                progressed = True
        if all(done):
            break
        if si >= len(swap_edges):
            raise RuntimeError("SWAP plan ended before every gate could run")
        a, b = swap_edges[si]
        si += 1
        out.swap(a, b)
        wa, wb = at[a], at[b]
        at[a], at[b] = wb, wa
        pos[wa], pos[wb] = b, a
    return Routed(router, out, tuple(l2p), list(pos), len(swap_edges), list(swap_edges))


# ---------------------------------------------------------------- baseline
def lightsabre(logical: QuantumCircuit, n_phys: int, edges: list, seed: int = 7, optimization_level: int = 2) -> Routed:
    """Qiskit's default layout+routing (SabreLayout / LightSABRE), stopped after routing.

    Qiskit's Sabre crashes (Rust panic) on a disconnected coupling map, which a cut
    link creates on this tree-shaped chip.  So we run it on the largest connected
    part that can hold the circuit, relabelled 0..k-1, and map the result back."""
    from .router.problem import RoutingProblem

    lc = strip(logical)
    comps = RoutingProblem(1, [], n_phys, edges).components()
    comp = max(comps, key=len)
    if len(comp) < lc.num_qubits:
        # qubits without two-qubit gates can sit on any leftover qubit
        return _lightsabre_active_only(lc, n_phys, edges, comp, seed, optimization_level)
    comp = sorted(comp)
    idx = {p: i for i, p in enumerate(comp)}
    cmap = CouplingMap()
    for i in range(len(comp)):
        cmap.add_physical_qubit(i)
    for a, b in edges:
        if a in idx and b in idx:
            cmap.add_edge(idx[a], idx[b])
            cmap.add_edge(idx[b], idx[a])
    full = generate_preset_pass_manager(optimization_level=optimization_level, coupling_map=cmap,
                                        basis_gates=BASIS + ["swap", "cp", "rzz", "rxx", "ryy", "h", "ry", "rx"],
                                        seed_transpiler=seed)
    pm = StagedPassManager(stages=["init", "layout", "routing"], init=full.init, layout=full.layout, routing=full.routing)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        try:
            routed = pm.run(lc)
        except BaseException as e:  # pyo3 PanicException is a BaseException
            if isinstance(e, (KeyboardInterrupt, SystemExit)):
                raise
            raise RuntimeError(f"LightSABRE failed: {e}") from None
    layout = pm.property_set["layout"]
    l2p = tuple(comp[layout[v]] for v in lc.qubits)
    swaps = []
    phys = QuantumCircuit(n_phys, name=f"{lc.name}_lightsabre")
    for inst in routed.data:
        qs = [comp[routed.find_bit(q).index] for q in inst.qubits]
        if inst.operation.name == "swap":
            swaps.append(tuple(qs))
        phys.append(inst.operation, qs)
    spare = [p for p in range(n_phys) if p not in l2p]
    pos = list(l2p) + spare
    at = [0] * n_phys
    for w, p in enumerate(pos):
        at[p] = w
    for a, b in swaps:
        wa, wb = at[a], at[b]
        at[a], at[b] = wb, wa
        pos[wa], pos[wb] = b, a
    return Routed("lightsabre", phys, l2p, pos, len(swaps), swaps)


def _lightsabre_active_only(lc, n_phys, edges, comp, seed, level):
    active = sorted({lc.find_bit(q).index for inst in lc.data if len(inst.qubits) == 2 for q in inst.qubits})
    idle = [q for q in range(lc.num_qubits) if q not in active]
    if len(active) > len(comp):
        raise ValueError(f"no connected part of the chip has {len(active)} qubits")
    sub = QuantumCircuit(len(active))
    pos_of = {q: i for i, q in enumerate(active)}
    for inst in lc.data:
        qs = [lc.find_bit(q).index for q in inst.qubits]
        if all(q in pos_of for q in qs):
            sub.append(inst.operation, [pos_of[q] for q in qs])
    r = lightsabre(sub, n_phys, edges, seed, level)
    free = [p for p in range(n_phys) if p not in r.initial_l2p]
    l2p = [None] * lc.num_qubits
    for i, q in enumerate(active):
        l2p[q] = r.initial_l2p[i]
    for q in idle:
        l2p[q] = free.pop(0)
    phys = QuantumCircuit(n_phys, name=f"{lc.name}_lightsabre")
    for inst in lc.data:
        qs = [lc.find_bit(q).index for q in inst.qubits]
        if all(q in idle for q in qs):
            phys.append(inst.operation, [l2p[q] for q in qs])
    phys.compose(r.circuit, inplace=True)
    # wire bookkeeping: replay swaps with logical wires first, spares after
    spare = [p for p in range(n_phys) if p not in l2p]
    pos = list(l2p) + spare
    at = [0] * n_phys
    for w, p in enumerate(pos):
        at[p] = w
    for a, b in r.swap_edges:
        wa, wb = at[a], at[b]
        at[a], at[b] = wb, wa
        pos[wa], pos[wb] = b, a
    return Routed("lightsabre", phys, tuple(l2p), pos, r.swaps, r.swap_edges)


# ---------------------------------------------------------------- metrics
def lower(routed: Routed) -> QuantumCircuit:
    """Same lowering for every router: basis gates, light 1q/2q cleanup, no re-routing."""
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        return transpile(routed.circuit, basis_gates=BASIS, optimization_level=1, seed_transpiler=1)


def metrics(routed: Routed) -> dict:
    low = lower(routed)
    ops = low.count_ops()
    return {"swaps": routed.swaps, "cx": int(ops.get("cx", 0)), "depth": int(low.depth()),
            "size": int(low.size())}


def verify(logical: QuantumCircuit, routed: Routed, edges: list) -> dict:
    """Exact check: (1) every 2q gate sits on a working link, (2) unitary equivalence
    after undoing the final qubit permutation."""
    lc = strip(logical)
    n, N = lc.num_qubits, routed.circuit.num_qubits
    es = {(min(a, b), max(a, b)) for a, b in edges}
    bad = []
    for inst in routed.circuit.data:
        qs = [routed.circuit.find_bit(q).index for q in inst.qubits]
        if len(qs) == 2 and (min(qs), max(qs)) not in es:
            bad.append(qs)
    # expected: logical circuit placed on initial positions (spares idle)
    spare = [p for p in range(N) if p not in routed.initial_l2p]
    init_pos = list(routed.initial_l2p) + spare
    exp = QuantumCircuit(N)
    exp.compose(lc, qubits=list(routed.initial_l2p), inplace=True)
    # undo: move each wire from its final position back to its initial position
    undo = QuantumCircuit(N)
    cur = list(routed.final_wire)  # cur[w] = position
    where = {p: w for w, p in enumerate(cur)}
    for w in range(N):
        target = init_pos[w]
        if cur[w] != target:
            other = where[target]
            undo.swap(cur[w], target)
            where[cur[w]], where[target] = other, w
            cur[other], cur[w] = cur[w], target
    check = routed.circuit.compose(undo)
    equiv = Operator(check).equiv(Operator(exp))
    return {"router": routed.router, "equivalent": bool(equiv), "adjacency_ok": not bad,
            "bad_gates": bad[:5]}


# ------------------------------------------------------------- simulation
def noise_model(twin_state: dict):
    from qiskit_aer.noise import NoiseModel, ReadoutError, depolarizing_error

    nm = NoiseModel(basis_gates=BASIS)
    for l in twin_state["links"]:
        e = min(max(l["cx_err"], 0.0), 0.75)
        # IBM reports average gate error r; a depolarizing channel with parameter
        # lam has r = lam * (d-1)/d, so lam = r * 4/3 for two qubits.
        err = depolarizing_error(min(e * 4 / 3, 1.0), 2) if e > 0 else None
        if err is not None:
            for a, b in ((l["a"], l["b"]), (l["b"], l["a"])):
                nm.add_quantum_error(err, "cx", [a, b])
    for q in twin_state["qubits"]:
        e1 = q.get("sx_err", 0.0)
        if e1 > 0:
            d = depolarizing_error(min(e1 * 2, 0.75), 1)
            nm.add_quantum_error(d, "sx", [q["id"]])
            nm.add_quantum_error(d, "x", [q["id"]])
        r = q["readout_err"]
        if r > 0:
            nm.add_readout_error(ReadoutError([[1 - r, r], [r, 1 - r]]), [q["id"]])
    return nm


def success_estimate(low: QuantumCircuit, twin_state: dict, measured_phys: list) -> float:
    """Estimated success probability: product of (1 - error) over every gate and readout."""
    lerr = {(min(l["a"], l["b"]), max(l["a"], l["b"])): l["cx_err"] for l in twin_state["links"]}
    qerr = {q["id"]: q for q in twin_state["qubits"]}
    p = 1.0
    for inst in low.data:
        qs = [low.find_bit(q).index for q in inst.qubits]
        name = inst.operation.name
        if name == "cx":
            p *= 1 - lerr.get((min(qs), max(qs)), 0.5)
        elif name in ("sx", "x"):
            p *= 1 - qerr[qs[0]].get("sx_err", 0.0)
    for q in measured_phys:
        p *= 1 - qerr[q]["readout_err"]
    return float(p)


def simulate(logical: QuantumCircuit, routed: Routed, twin_state: dict, shots: int = 4000, seed: int = 11) -> dict:
    """Aer density-matrix simulation with the twin's noise.

    fidelity        Hellinger fidelity of sampled counts (gate + readout noise) vs ideal
    state_fidelity  exact fidelity of the noisy density matrix vs the ideal state (gate noise)
    parity          probability of an even number of 1s, ideal vs measured (GHZ/BV sanity check)"""
    from qiskit.quantum_info import DensityMatrix, partial_trace, state_fidelity
    from qiskit_aer import AerSimulator

    lc = strip(logical)
    n = lc.num_qubits
    low = lower(routed)
    final_phys = [routed.final_wire[w] for w in range(n)]
    nm = noise_model(twin_state)
    sim = AerSimulator(method="density_matrix", noise_model=nm, seed_simulator=seed)

    meas = QuantumCircuit(low.num_qubits, n)
    meas.compose(low, inplace=True)
    for w in range(n):
        meas.measure(final_phys[w], w)
    counts = sim.run(meas, shots=shots).result().get_counts()

    dm_circ = low.copy()
    dm_circ.save_density_matrix()
    rho = DensityMatrix(sim.run(dm_circ).result().data()["density_matrix"])
    others = [q for q in range(low.num_qubits) if q not in final_phys]
    rho_l = partial_trace(rho, others) if others else rho
    kept = sorted(final_phys)
    ref = QuantumCircuit(n)
    ref.compose(lc, qubits=[kept.index(p) for p in final_phys], inplace=True)
    sf = state_fidelity(rho_l, Statevector(ref), validate=False)

    ideal = Statevector(lc).probabilities_dict()
    fid = hellinger_fidelity(counts, {k: v for k, v in ideal.items() if v > 1e-12})
    even = lambda d, tot: sum(v for k, v in d.items() if k.count("1") % 2 == 0) / tot
    return {
        "router": routed.router,
        "fidelity": round(float(fid), 4),
        "state_fidelity": round(float(np.real(sf)), 4),
        "success_estimate": round(success_estimate(low, twin_state, final_phys), 4),
        "parity": {"ideal": round(float(even(ideal, 1.0)), 4), "measured": round(even(counts, shots), 4)},
        "shots": shots,
        "method": "density_matrix",
        "top_counts": dict(sorted(counts.items(), key=lambda kv: -kv[1])[:4]),
        "counts": dict(counts),
    }
