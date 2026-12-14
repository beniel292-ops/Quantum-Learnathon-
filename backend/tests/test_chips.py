import pytest

from qforge import chips
from qforge.circuits import CircuitSpec, TooBig, build, random_circuit, validate
from qforge.contract import validate_message

from test_server import client, env, recv_until  # noqa: F401  (fixture + helpers)

idle = lambda m: m["type"] == "status" and m["payload"].get("stage") == "idle"


def test_catalog_is_real_fake_backends_up_to_seven_qubits():
    cat = chips.catalog()
    assert len(cat) == len(chips.CATALOG) and chips.max_qubits() == 7
    assert {c["n_qubits"] for c in cat} == {5, 7}
    s = chips.snapshot("FakeManilaV2")
    assert s["shape"] == "line" and len(s["qubits"]) == 5 and all(len(q["pos"]) == 2 for q in s["qubits"])
    assert chips.snapshot("FakePerth")["twin_id"] == "h7"


def test_choice_rule_best_estimate_with_small_chip_tie_break():
    qc = build(CircuitSpec("ghz", {"n": 3, "shape": "chain"}))
    sel = chips.choose(qc)
    fits = [c for c in sel["candidates"] if c["fits"]]
    assert len(fits) == len(chips.CATALOG)          # 3 qubits fit everywhere
    chosen = next(c for c in fits if c["chip"] == sel["chosen"])
    top = max(c["est_success"] for c in fits)
    assert chosen["est_success"] >= top - chips.TIE_MARGIN
    close = [c for c in fits if c["est_success"] >= top - chips.TIE_MARGIN]
    assert chosen["n_qubits"] == min(c["n_qubits"] for c in close)


def test_seven_qubit_circuits_only_fit_seven_qubit_chips():
    sel = chips.choose(build(CircuitSpec("city", {"p": 2})))
    assert chips.summary(sel["chosen"])["n_qubits"] == 7
    assert all(not c["fits"] for c in sel["candidates"] if c["n_qubits"] == 5)


def test_too_big_is_reported_clearly():
    sel = chips.choose(random_circuit(8, 10, seed=1))
    assert sel["chosen"] is None and sel["needed_qubits"] == 8 and "largest chip" in sel["reason"]
    with pytest.raises(TooBig):
        validate(CircuitSpec("ghz", {"n": 8}))


def test_edited_chip_is_kept_or_reported():
    from qforge.twin import Twin

    t = Twin.from_fake("FakePerth")
    t.apply({"op": "cut_link", "target": {"a": 0, "b": 1}}, None)
    qc = build(CircuitSpec("ghz", {"n": 4, "shape": "chain"}))
    sel = chips.choose(qc, t.snapshot(), keep_current=True)
    assert sel["chosen"] == "FakePerth" and sel["kept_current"]
    t.apply({"op": "cut_link", "target": {"a": 3, "b": 5}}, None)   # 0 cut off, rest splits 3 + 3
    sel = chips.choose(build(CircuitSpec("ghz", {"n": 5})), t.snapshot(), keep_current=True)
    assert sel["chosen"] is None and "Restore" in sel["reason"] and "[3, 3]" in sel["reason"]


def test_auto_and_pinned_chips_over_websocket(client):  # noqa: F811
    with client.websocket_connect("/ws") as ws:
        hello = ws.receive_json()
        assert len(hello["payload"]["chips"]) == len(chips.CATALOG)
        v0 = hello["payload"]["twin"]["version"]

        ws.send_json(env("cmd.run", {"template": "ghz", "params": {"n": 3, "shape": "chain"}, "chip": "FakeManilaV2"}))
        evs = recv_until(ws, idle)
        for m in evs:
            validate_message(m)
        cs = next(m for m in evs if m["type"] == "chip.selected")["payload"]
        assert cs["chosen"] == "FakeManilaV2" and cs["switched"] and cs["twin"]["version"] == v0 + 1
        assert cs["router_floor"] == "proven-only" and len(cs["twin"]["qubits"]) == 5
        rs = next(m for m in evs if m["type"] == "run.started")["payload"]
        assert rs["chip"] == "FakeManilaV2" and rs["mode"] == "proven-only"
        rd = next(m for m in evs if m["type"] == "route.done")["payload"]
        assert rd["cost"] == 0 and rd["guarantee"]["mode"] == "proven"
        sents = next(m for m in evs if m["type"] == "explain.done")["payload"]["sentences"]
        assert sents[0].startswith("Chip: Using IBM Manila") and any("proven floors" in s for s in sents)

        ws.send_json(env("cmd.run", {"template": "qaoa", "params": {"n": 7, "graph": "ring"}}))
        evs = recv_until(ws, idle)
        cs = next(m for m in evs if m["type"] == "chip.selected")["payload"]
        assert cs["mode"] == "auto" and chips.summary(cs["chosen"])["n_qubits"] == 7
        assert next(m for m in evs if m["type"] == "explain.done")["payload"]["sentences"][0].startswith("Chip: Picked")

        ws.send_json(env("cmd.run", {"template": "ghz", "params": {"n": 7}, "chip": "FakeQuitoV2"}))
        err = recv_until(ws, lambda m: m["type"] == "error")[-1]["payload"]
        assert err["code"] == "too_big" and "needs 7" in err["message"]
        recv_until(ws, idle)

        ws.send_json(env("cmd.run", {"template": "ghz", "params": {"n": 8}}))
        err = recv_until(ws, lambda m: m["type"] == "error")[-1]["payload"]
        assert err["code"] == "too_big" and "largest chip in the catalog has 7" in err["message"]
