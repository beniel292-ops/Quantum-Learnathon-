import json
from pathlib import Path

import pytest

from qforge.contract import validate_message

FIX = Path(__file__).resolve().parents[1] / "fixtures"


def lines(name):
    return [json.loads(l) for l in (FIX / name).read_text().splitlines() if l.strip()]


def test_twin_fixture():
    from qforge.contract import TwinSnapshot

    t = json.loads((FIX / "twin_h7.json").read_text())
    TwinSnapshot.model_validate(t)
    assert len(t["qubits"]) == 7 and len(t["links"]) == 6


@pytest.mark.parametrize("name", ["run_ghz5_cut.jsonl", "run_qft6_cut.jsonl"])
def test_recorded_runs_follow_the_contract(name):
    evs = lines(name)
    assert evs[0]["type"] == "hello"
    seqs = [m["seq"] for m in evs[1:]]
    assert seqs == list(range(1, len(seqs) + 1)), "seq must be gap-free"
    ts = [m["ts"] for m in evs]
    assert ts == sorted(ts)
    for m in evs:
        validate_message(m)
    types = [m["type"] for m in evs]
    assert types.count("route.done") >= 2 and "twin.updated" in types
    cut_at = types.index("twin.updated")
    after = [m for m in evs[cut_at:] if m["type"] == "route.done"]
    assert after and after[0]["payload"]["reroute"] is True
    assert any(m["type"] == "route.progress" for m in evs)
