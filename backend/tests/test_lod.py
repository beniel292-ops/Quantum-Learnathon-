import pytest
from fastapi.testclient import TestClient

from qforge.contract import validate_message
from qforge.lod.scene import random_scene
from qforge.lod.service import LodService
from qforge.lod.solver import LodProblem, distance_lod, greedy_lod, solve_lod, solve_lod_dp
from qforge.server import create_app


def brute(p):
    from itertools import product

    best = -1
    for combo in product(*[range(len(p.quality[t])) for t in p.types]):
        lv = dict(enumerate(combo))
        if p.plan_cost(lv) <= p.budget_ms + 1e-9:
            best = max(best, p.plan_value(lv))
    return best


def tiny(seed):
    import random

    rng = random.Random(seed)
    types = [rng.choice(["a", "b"]) for _ in range(6)]
    q = {"a": [1.0, 0.5, 0.0], "b": [1.0, 0.6, 0.3, 0.0]}
    g = {"a": [0.05, 0.02, 0.0], "b": [0.08, 0.03, 0.01, 0.0]}
    o = {"a": [0.1, 0.06, 0.0], "b": [0.12, 0.05, 0.02, 0.0]}
    return LodProblem(types, [round(rng.uniform(0.1, 2), 3) for _ in types], q, g, o, round(rng.uniform(0.1, 0.5), 3))


@pytest.mark.parametrize("seed", range(15))
def test_dp_and_bnb_match_brute_force_with_shared_overheads(seed):
    p = tiny(seed)
    truth = brute(p)
    dp = solve_lod_dp(p)
    bb = solve_lod(p, time_limit=10)
    assert abs(dp.value - truth) < 1e-9 and abs(bb.value - truth) < 1e-9
    assert dp.cost <= p.budget_ms + 1e-9 and bb.cost <= p.budget_ms + 1e-9


def test_lp_ceiling_is_an_upper_bound():
    p, _ = random_scene(3)
    assert p.lp_bound(0, p.budget_ms) >= solve_lod_dp(p).value - 1e-9


def test_greedy_respects_budget_distance_may_not():
    over = 0
    for s in range(10):
        p, d = random_scene(s)
        assert greedy_lod(p).cost <= p.budget_ms + 1e-9
        over += distance_lod(p, d).cost > p.budget_ms
    assert over >= 1   # the reason the headset fallback is only a fallback


def scene_objects():
    objs = [{"id": f"q{i}", "type": "qubit", "pos": [i * 0.1, 1.0, 1.0]} for i in range(7)]
    objs += [{"id": f"l{i}", "type": "link", "pos": [i * 0.1, 1.0, 1.0], "route": i < 2} for i in range(6)]
    objs += [{"id": f"t{i}", "type": "label", "pos": [i * 0.1, 1.2, 1.0]} for i in range(13)]
    return objs


def test_service_plan_and_measured_costs():
    s = LodService()
    plan = s.plan({"pos": [0, 1.6, 0], "forward": [0, -0.3, 1], "objects": scene_objects()})
    assert plan["costs"] == "placeholder" and plan["predicted_ms"] <= plan["budget_ms"] + 1e-9
    assert set(plan["levels"]) == {o["id"] for o in scene_objects()}
    s.set_costs({"budget_ms": 0.3, "types": {
        "qubit": [{"quality": 1, "gpu_ms": 0.05, "overhead_ms": 0.1}, {"quality": 0.4, "gpu_ms": 0.01}],
        "link": [{"quality": 1, "gpu_ms": 0.02, "overhead_ms": 0.05}],
        "label": [{"quality": 1, "gpu_ms": 0.03, "overhead_ms": 0.05}]}})
    plan = s.plan({"pos": [0, 1.6, 0], "forward": [0, -0.3, 1]})
    assert plan["costs"] == "measured" and plan["predicted_ms"] <= 0.3 + 1e-9


def test_pose_over_websocket(tmp_path):
    app = create_app(str(tmp_path / "e.sqlite"), fresh=True)
    with TestClient(app) as c, c.websocket_connect("/ws") as ws:
        ws.receive_json()
        ws.send_json({"v": 1, "seq": 0, "type": "cmd.pose", "ts": 0, "run_id": None,
                      "payload": {"pos": [0, 1.6, 0], "forward": [0, 0, 1], "objects": scene_objects()}})
        while True:
            m = ws.receive_json()
            if m["type"] == "lod.plan":
                break
        validate_message(m)
        assert m["payload"]["guarantee"]["mode"] == "proven"
        ws.send_json({"v": 1, "seq": 0, "type": "cmd.pose", "ts": 0, "run_id": None,
                      "payload": {"pos": [0, 1.6, 0], "forward": [0, 0, 1], "objects": [{"id": 1, "type": "teapot", "pos": [0, 0, 0]}]}})
        while True:
            m = ws.receive_json()
            if m["type"] == "error":
                break
        assert "teapot" in m["payload"]["message"]
