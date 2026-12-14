import numpy as np
import pytest
from qiskit.quantum_info import Statevector

from qforge.city import City, CityError, bits_of_key, city_circuit, decode, explain_city, optimise_qaoa, qaoa_state, strategy
from qforge.contract import validate_message
from qforge.planner import plan, template_plan

from test_server import client, env, recv_until  # noqa: F401  (fixture + helpers)


def lights(bits):
    return [i for i, b in enumerate(bits) if b]


def test_brute_force_answer_and_metric():
    c = City()
    best, cost, _ = c.brute_force()
    assert lights(best) == [0, 1, 5]
    m0, m1 = c.metric([0] * 7), c.metric(best)
    assert m1["avg_wait_s"] < m0["avg_wait_s"]
    # cost = what drivers feel + installation of new lights
    assert cost == pytest.approx(m1["total_delay_car_h_per_h"] * 3600 + 3 * 3000, abs=40)


def test_ising_energies_are_the_qubo_up_to_scale():
    c = City()
    E, C = c.energies(), c.costs_all()
    _, _, scale = c.ising()
    diff = C - scale * E
    assert np.ptp(diff) < 1e-6          # same ordering, same optimum
    assert np.argmin(E) == np.argmin(C)


def test_numpy_qaoa_matches_qiskit_circuit():
    c = City()
    g, b, probs = optimise_qaoa(c, 2)
    sv = Statevector(c.circuit(g, b)).probabilities()
    assert np.abs(sv - probs).max() < 1e-9
    k = sum(v << i for i, v in enumerate(c.brute_force()[0]))
    assert probs[k] > 0.4 and np.argmax(probs) == k      # p=2 makes the best plan the most likely one
    assert np.allclose(np.abs(qaoa_state(c.energies(), 7, [0.0], [0.0])) ** 2, 1 / 128)


def test_edits_change_the_answer():
    c = City()
    c.apply({"op": "set_flow", "a": 1, "b": 4, "value": 1600, "base_version": 1})
    assert lights(c.brute_force()[0]) == [0, 1, 4]       # busy bridge: the light moves to Harbour Bridge
    c.apply({"op": "set_flow", "a": 0, "b": 1, "value": 0})
    assert all(r["flow"] > 0 for r in c.roads()) and len(c.roads()) == 8
    with pytest.raises(CityError):
        c.apply({"op": "set_flow", "a": 0, "b": 6, "value": 100})   # no such road
    with pytest.raises(CityError):
        c.apply({"op": "set_light", "junction": 0, "value": 1, "base_version": 1})  # stale
    c.apply({"op": "restore"})
    assert lights(c.brute_force()[0]) == [0, 1, 5] and c.version == 4


def test_existing_light_can_be_recommended_for_removal():
    c = City()
    c.apply({"op": "set_light", "junction": 3, "value": 1})
    qc, g, b, probs = city_circuit(c, 2)
    k = sum(v << i for i, v in enumerate([1, 1, 0, 0, 0, 1, 0]))
    key = format(k, "07b")
    s = strategy(c, g, b, probs, {"certified": {key: 900, "0000000": 100}})
    assert s["lights"] == [0, 1, 5] and s["add"] == [0, 1, 5] and s["remove"] == [3]
    assert s["matches_exact"] and s["quantum"]["certified"]["p_optimal"] == 0.9
    assert any("Market Square" in t for t in explain_city(c, s))


def test_decode_uses_qiskit_bit_order():
    assert bits_of_key("0100011", 7) == [1, 1, 0, 0, 0, 1, 0]
    d = decode(City(), {"0100011": 3, "1111111": 7})
    assert d["bits"] == [1, 1, 0, 0, 0, 1, 0]


def test_planner_maps_traffic_requests_to_city():
    assert template_plan("where should the police add a traffic light?").template == "city"
    pr = plan({"template": "city", "params": {"p": 1}})
    assert pr.spec.params == {"p": 1}
    with pytest.raises(ValueError):
        plan({"template": "city", "params": {"p": 5}})


def test_city_run_and_edit_over_websocket(client):  # noqa: F811
    idle = lambda m: m["type"] == "status" and m["payload"].get("stage") == "idle"
    with client.websocket_connect("/ws") as ws:
        hello = ws.receive_json()
        assert hello["payload"]["city"]["version"] == 1
        validate_message(hello)
        ws.send_json(env("cmd.run", {"template": "city", "params": {"p": 2}}))
        evs = recv_until(ws, idle)
        for m in evs:
            validate_message(m)
        types = [m["type"] for m in evs]
        assert types.index("city.layout") < types.index("run.started") < types.index("city.strategy") \
            < types.index("explain.done")
        s = next(m for m in evs if m["type"] == "city.strategy")["payload"]
        assert s["exact"]["lights"] == [0, 1, 5] and s["metric"]["after"]["avg_wait_s"] < s["metric"]["before"]["avg_wait_s"]
        assert set(s["quantum"]) == {"certified", "lightsabre", "qiskit-l3"}
        assert all(m["payload"]["equivalent"] for m in evs if m["type"] == "verify.done")

        ws.send_json(env("cmd.city_edit", {"base_version": 1, "op": "set_flow", "a": 1, "b": 4, "value": 1600}))
        evs2 = recv_until(ws, lambda m: m["type"] == "city.strategy")
        lay = next(m for m in evs2 if m["type"] == "city.layout")["payload"]
        assert lay["version"] == 2
        s2 = evs2[-1]["payload"]
        assert s2["city_version"] == 2 and s2["exact"]["lights"] == [0, 1, 4]
        recv_until(ws, idle)

        ws.send_json(env("cmd.city_edit", {"base_version": 1, "op": "set_light", "junction": 2, "value": 1}))
        err = recv_until(ws, lambda m: m["type"] == "error")[-1]
        assert err["payload"]["code"] == "stale_version"
