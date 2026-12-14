"""Digital twin of a 7-qubit IBM device (FakePerth calibration snapshot).

The twin is a versioned value: every accepted edit bumps `version`.  Edits are
checked against `base_version` so a stale headset cannot overwrite a newer twin.
"""
from __future__ import annotations

import copy
import warnings
from dataclasses import dataclass

# Physical drawing positions of the 7-qubit "H" (Falcon r5.11H) layout:
#   0 - 1 - 2
#       |
#       3
#       |
#   4 - 5 - 6
POSITIONS = {0: [0, 0], 1: [1, 0], 2: [2, 0], 3: [1, 1], 4: [0, 2], 5: [1, 2], 6: [2, 2]}

EDIT_OPS = ("cut_link", "set_link_err", "set_qubit_err", "restore")


class TwinError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


CHIP_DATA = __import__("pathlib").Path(__file__).with_name("chip_data.json")


def snapshot_from_fake_backend(name: str = "FakePerth") -> dict:
    """Calibration snapshot of a fake IBM chip.

    Read from the bundled qforge/chip_data.json (exported once from Qiskit's fake
    provider by tools/export_chip_data.py), so qiskit-ibm-runtime is not needed at
    run time.  Falls back to the live fake provider for a chip not in the file.
    """
    import json

    if CHIP_DATA.exists():
        data = json.loads(CHIP_DATA.read_text())
        if name in data:
            return copy.deepcopy(data[name])
    return export_from_fake_provider(name)


def export_from_fake_provider(name: str) -> dict:
    """Read a chip from qiskit-ibm-runtime's fake provider (dev only: pip install qiskit-ibm-runtime)."""
    from qiskit_ibm_runtime import fake_provider

    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        backend = getattr(fake_provider, name)()
    t = backend.target
    qubits = []
    for q in range(backend.num_qubits):
        qp = backend.qubit_properties(q)
        qubits.append({
            "id": q,
            "pos": POSITIONS.get(q, [q, 0]),
            "t1_us": round(qp.t1 * 1e6, 1),
            "t2_us": round(qp.t2 * 1e6, 1),
            "readout_err": round(t["measure"][(q,)].error, 4),
            "sx_err": round(t["sx"][(q,)].error, 6),
        })
    links = {}
    for (a, b), props in t["cx"].items():
        key = (min(a, b), max(a, b))
        links.setdefault(key, []).append(props)
    link_list = []
    for (a, b), props in sorted(links.items()):
        link_list.append({
            "a": a, "b": b,
            "cx_err": round(sum(p.error for p in props) / len(props), 5),
            "cx_ns": int(round(sum(p.duration for p in props) / len(props) * 1e9)),
            "up": True,
        })
    return {
        "twin_id": "h7",
        "version": 1,
        "base_snapshot": f"7-qubit IBM fake backend ({backend.name})",
        "qubits": qubits,
        "links": link_list,
    }


@dataclass
class Twin:
    state: dict

    @classmethod
    def from_fake(cls, name: str = "FakePerth") -> "Twin":
        from .chips import snapshot

        return cls(snapshot(name))

    @property
    def chip(self) -> str:
        return self.state.get("chip", "FakePerth")

    def edited(self) -> bool:
        """True when the user changed links or error rates since the calibration snapshot."""
        strip = lambda s: (s["links"], [(q["id"], q["readout_err"]) for q in s["qubits"]])
        return strip(self.state) != strip(self.original)

    def __post_init__(self):
        self.original = copy.deepcopy(self.state)

    # ------------------------------------------------------------- queries
    @property
    def version(self) -> int:
        return self.state["version"]

    @property
    def n_qubits(self) -> int:
        return len(self.state["qubits"])

    def snapshot(self) -> dict:
        return copy.deepcopy(self.state)

    def up_edges(self) -> list[tuple[int, int]]:
        return [(l["a"], l["b"]) for l in self.state["links"] if l["up"]]

    def link(self, a: int, b: int) -> dict:
        a, b = min(a, b), max(a, b)
        for l in self.state["links"]:
            if l["a"] == a and l["b"] == b:
                return l
        raise TwinError("unknown_link", f"there is no link between qubits {a} and {b}")

    def components(self) -> list[list[int]]:
        from .router.problem import RoutingProblem

        p = RoutingProblem(1, [], self.n_qubits, self.up_edges())
        return sorted((sorted(c) for c in p.components()), key=lambda c: (-len(c), c))

    # --------------------------------------------------------------- edits
    def apply(self, edit: dict, base_version: int | None) -> dict:
        """Validate and apply one edit. Returns the twin.updated payload."""
        if base_version is not None and base_version != self.version:
            raise TwinError("stale_version",
                            f"edit was made against twin version {base_version}, current is {self.version}")
        op = edit.get("op")
        target = edit.get("target") or {}
        value = edit.get("value")
        if op not in EDIT_OPS:
            raise TwinError("bad_op", f"unknown op {op!r}; use one of {', '.join(EDIT_OPS)}")
        kind = "none"
        if op in ("cut_link", "set_link_err") or (op == "restore" and "a" in target):
            if "a" not in target or "b" not in target:
                raise TwinError("bad_target", "this op needs target {a, b}")
            l = self.link(int(target["a"]), int(target["b"]))
            if op == "cut_link":
                if not l["up"]:
                    raise TwinError("already_cut", f"link {l['a']}-{l['b']} is already cut")
                l["up"] = False
                kind = "topology_down"
            elif op == "set_link_err":
                v = _prob(value)
                l["cx_err"] = v
                kind = "noise"
            else:
                orig = next(x for x in self.original["links"] if x["a"] == l["a"] and x["b"] == l["b"])
                was_up = l["up"]
                l.update(copy.deepcopy(orig))
                kind = "topology_up" if not was_up else "noise"
        elif op == "set_qubit_err":
            q = target.get("q", target.get("id"))
            if q is None or not (0 <= int(q) < self.n_qubits):
                raise TwinError("bad_target", "set_qubit_err needs target {q} with a valid qubit id")
            self.state["qubits"][int(q)]["readout_err"] = _prob(value)
            kind = "noise"
        elif op == "restore":
            # restore everything to the calibration snapshot
            ver = self.version
            self.state = copy.deepcopy(self.original)
            self.state["version"] = ver
            kind = "topology_up"
        self.state["version"] += 1
        comps = self.components()
        return {
            "version": self.version,
            "base_version": base_version,
            "edit": {"op": op, "target": target, **({"value": value} if value is not None else {})},
            "kind": kind,
            "components": comps,
            "split": len([c for c in comps if len(c) > 1]) > 1 or len(comps) > 1,
            "twin": self.snapshot(),
        }


def _prob(v):
    try:
        v = float(v)
    except (TypeError, ValueError):
        raise TwinError("bad_value", "value must be a number between 0 and 1")
    if not (0.0 <= v <= 1.0):
        raise TwinError("bad_value", "value must be between 0 and 1")
    return v
