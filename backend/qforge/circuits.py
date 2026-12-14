"""Circuit templates (the demo buttons) and the random instance source used for
training, calibration and evaluation."""
from __future__ import annotations

import math
import random
from dataclasses import dataclass, field

from qiskit import QuantumCircuit

TEMPLATES = ("ghz", "qft", "qaoa", "bv", "known_optimal", "heisenberg", "random", "city")


@dataclass
class CircuitSpec:
    template: str
    params: dict = field(default_factory=dict)

    def to_dict(self):
        return {"template": self.template, "params": dict(self.params)}


def ghz(n: int, shape: str = "star") -> QuantumCircuit:
    qc = QuantumCircuit(n, name=f"ghz{n}_{shape}")
    qc.h(0)
    if shape == "star":
        for j in range(1, n):
            qc.cx(0, j)
    elif shape == "chain":
        for j in range(1, n):
            qc.cx(j - 1, j)
    else:
        raise ValueError(f"unknown GHZ shape {shape!r} (use star or chain)")
    return qc


def qft(n: int) -> QuantumCircuit:
    """Textbook QFT (no final reversal swaps) on a superposition input, so the
    output distribution is not uniform and the simulated fidelity means something."""
    qc = QuantumCircuit(n, name=f"qft{n}")
    for q in range(n):
        if q % 2 == 0:
            qc.x(q)
    qc.h(n - 1)
    for j in range(n):
        qc.h(j)
        for k in range(j + 1, n):
            qc.cp(math.pi / 2 ** (k - j), k, j)
    return qc


def qaoa_edges(n: int, graph: str = "ring", seed: int = 0):
    if graph == "ring":
        return [(i, (i + 1) % n) for i in range(n)]
    if graph == "complete":
        return [(i, j) for i in range(n) for j in range(i + 1, n)]
    rng = random.Random(seed)
    edges = set((i, (i + 1) % n) for i in range(n))
    while len(edges) < int(1.5 * n):
        a, b = rng.sample(range(n), 2)
        edges.add((min(a, b), max(a, b)))
    return sorted(edges)


def qaoa(n: int, p: int = 1, graph: str = "ring", seed: int = 0, gamma=0.7, beta=0.4) -> QuantumCircuit:
    qc = QuantumCircuit(n, name=f"qaoa{n}_{graph}_p{p}")
    edges = qaoa_edges(n, graph, seed)
    qc.h(range(n))
    for _ in range(p):
        for a, b in edges:
            qc.rzz(2 * gamma, a, b)
        for q in range(n):
            qc.rx(2 * beta, q)
    return qc


def bv(n: int, secret: str | None = None) -> QuantumCircuit:
    """Bernstein-Vazirani: n-1 data qubits + 1 ancilla (the last qubit)."""
    m = n - 1
    if secret is None:
        secret = "1" * m
    if len(secret) != m or set(secret) - {"0", "1"}:
        raise ValueError(f"secret must be {m} bits")
    qc = QuantumCircuit(n, name=f"bv{n}")
    qc.x(m)
    qc.h(range(n))
    for i, bit in enumerate(reversed(secret)):
        if bit == "1":
            qc.cx(i, m)
    qc.h(range(m))
    return qc


def known_optimal() -> QuantumCircuit:
    """A triangle of CX gates. The chip graph is a tree (no triangles), so at
    least one SWAP is needed, and one SWAP is enough: the optimum is exactly 1."""
    qc = QuantumCircuit(3, name="known_optimal_triangle")
    qc.h(0)
    qc.cx(0, 1)
    qc.cx(1, 2)
    qc.cx(0, 2)
    return qc


def heisenberg(n: int, steps: int = 2, dt: float = 0.2) -> QuantumCircuit:
    """Trotterised Heisenberg XXX chain, even/odd bond ordering."""
    qc = QuantumCircuit(n, name=f"heis{n}_s{steps}")
    for q in range(0, n, 2):
        qc.x(q)
    for _ in range(steps):
        for parity in (0, 1):
            for i in range(parity, n - 1, 2):
                qc.rxx(2 * dt, i, i + 1)
                qc.ryy(2 * dt, i, i + 1)
                qc.rzz(2 * dt, i, i + 1)
    return qc


def random_circuit(n: int, m: int, seed: int = 0) -> QuantumCircuit:
    rng = random.Random(seed)
    qc = QuantumCircuit(n, name=f"rand{n}_{m}_{seed}")
    for _ in range(m):
        a, b = rng.sample(range(n), 2)
        qc.ry(rng.random(), a)
        qc.cx(a, b)
    return qc


def build(spec: CircuitSpec) -> QuantumCircuit:
    t, p = spec.template, spec.params
    if t == "ghz":
        return ghz(int(p.get("n", 5)), p.get("shape", "star"))
    if t == "qft":
        return qft(int(p.get("n", 5)))
    if t == "qaoa":
        return qaoa(int(p.get("n", 5)), int(p.get("p", 1)), p.get("graph", "ring"), int(p.get("seed", 0)))
    if t == "bv":
        return bv(int(p.get("n", 5)), p.get("secret"))
    if t == "known_optimal":
        return known_optimal()
    if t == "heisenberg":
        return heisenberg(int(p.get("n", 6)), int(p.get("steps", 2)), float(p.get("dt", 0.2)))
    if t == "city":
        from .city import City, city_circuit

        return city_circuit(City(), int(p.get("p", 2)))[0]
    if t == "random":
        return random_circuit(int(p.get("n", 5)), int(p.get("m", 8)), int(p.get("seed", 0)))
    raise ValueError(f"unknown template {t!r}; use one of {', '.join(TEMPLATES)}")


class TooBig(ValueError):
    code = "too_big"


def validate(spec: CircuitSpec, max_qubits: int = 7):
    """max_qubits = the largest chip in the catalog (qforge.chips.max_qubits())."""
    qc = build(spec)
    if qc.num_qubits > max_qubits:
        raise TooBig(f"This circuit needs {qc.num_qubits} qubits, but the largest chip in the catalog has "
                     f"{max_qubits}. Bigger fake IBM chips (15-16 qubits) are too large for the exact router "
                     f"and the density-matrix simulator on one laptop.")
    if qc.num_qubits < 2:
        raise ValueError("need at least 2 qubits")
    return qc


def two_qubit_gates(qc: QuantumCircuit) -> list[tuple[int, int]]:
    out = []
    for inst in qc.data:
        qs = [qc.find_bit(q).index for q in inst.qubits]
        if inst.operation.name in ("barrier", "measure"):
            continue
        if len(qs) == 2:
            out.append((qs[0], qs[1]))
        elif len(qs) > 2:
            raise ValueError("decompose gates with more than two qubits first")
    return out


# ------------------------------------------------------------ instance source
def sample_spec(rng: random.Random) -> CircuitSpec:
    """The distribution that training, calibration and test instances come from."""
    fam = rng.choices(
        ["ghz", "qft", "qaoa", "bv", "heisenberg", "random"],
        weights=[1, 1, 1.5, 1, 1.2, 2.5],
    )[0]
    if fam == "ghz":
        return CircuitSpec("ghz", {"n": rng.randint(4, 7), "shape": rng.choice(["star", "chain"])})
    if fam == "qft":
        return CircuitSpec("qft", {"n": rng.randint(4, 6)})
    if fam == "qaoa":
        return CircuitSpec("qaoa", {"n": rng.randint(4, 7), "p": rng.randint(1, 2),
                                    "graph": rng.choice(["ring", "random"]), "seed": rng.randint(0, 10**6)})
    if fam == "bv":
        n = rng.randint(4, 7)
        sec = "".join(rng.choice("01") for _ in range(n - 1))
        if "1" not in sec:
            sec = "1" + sec[1:]
        return CircuitSpec("bv", {"n": n, "secret": sec})
    if fam == "heisenberg":
        return CircuitSpec("heisenberg", {"n": rng.randint(4, 7), "steps": rng.randint(1, 3)})
    n = rng.randint(4, 7)
    return CircuitSpec("random", {"n": n, "m": rng.randint(4, 14), "seed": rng.randint(0, 10**6)})


def relabel(gates, n, rng: random.Random):
    perm = list(range(n))
    rng.shuffle(perm)
    return [(perm[a], perm[b]) for a, b in gates]
