import json
import time

import pytest
from fastapi.testclient import TestClient

from qforge.server import create_app


def env(t, p):
    return {"v": 1, "seq": 0, "type": t, "ts": 0, "run_id": None, "payload": p}


@pytest.fixture
def client(tmp_path):
    app = create_app(str(tmp_path / "ev.sqlite"), fresh=True)
    with TestClient(app) as c:
        yield c


def recv_until(ws, pred, limit=4000):
    out = []
    for _ in range(limit):
        m = ws.receive_json()
        if m["type"] == "ping":
            continue
        out.append(m)
        if pred(m):
            return out
    raise AssertionError("condition not met")


def idle_after_run(m):
    return m["type"] == "status" and m["payload"].get("stage") == "idle"


def test_full_run_cut_reroute_and_resume(client):
    from qforge.contract import validate_message

    with client.websocket_connect("/ws") as ws:
        hello = ws.receive_json()
        assert hello["type"] == "hello" and hello["payload"]["twin"]["version"] == 1
        ws.send_json(env("cmd.run", {"template": "ghz", "params": {"n": 5, "shape": "star"}, "chip": "FakePerth"}))
        evs = recv_until(ws, idle_after_run)
        types = [m["type"] for m in evs]
        for t in ("run.started", "route.done", "baseline.done", "sim.done", "verify.done", "explain.done"):
            assert t in types, t
        seqs = [m["seq"] for m in evs]
        assert seqs == sorted(seqs) and len(set(seqs)) == len(seqs)
        for m in evs:
            validate_message(m)
        rd = next(m for m in evs if m["type"] == "route.done")["payload"]
        assert rd["cost"] == 1 and rd["guarantee"]["mode"] in ("proven", "calibrated")
        assert all(m["payload"]["equivalent"] for m in evs if m["type"] == "verify.done")
        last = seqs[-1]

        ws.send_json(env("cmd.twin_edit", {"base_version": 1, "op": "cut_link", "target": {"a": 0, "b": 1}}))
        evs2 = recv_until(ws, lambda m: idle_after_run(m) and m["seq"] > last + 3)
        tu = next(m for m in evs2 if m["type"] == "twin.updated")
        assert tu["payload"]["version"] == 2
        rr = next(m for m in evs2 if m["type"] == "route.done")["payload"]
        assert rr["reroute"] and rr["previous_cost"] == 1 and [0, 1] not in rr["swaps"]

        # stale edit is rejected with the command echoed back
        bad = env("cmd.twin_edit", {"base_version": 1, "op": "cut_link", "target": {"a": 5, "b": 6}})
        ws.send_json(bad)
        err = recv_until(ws, lambda m: m["type"] == "error")[-1]
        assert err["payload"]["code"] == "stale_version" and err["payload"]["command"]["payload"]["op"] == "cut_link"

    # reconnect, resume from the end of the first run: replay starts right after it
    with client.websocket_connect("/ws") as ws:
        h = ws.receive_json()
        assert h["payload"]["twin"]["version"] == 2
        ws.send_json(env("cmd.resume", {"last_seq": last}))
        first = recv_until(ws, lambda m: True)[0]
        assert first["seq"] == last + 1


def test_ping_bad_message_and_split_chip(client):
    with client.websocket_connect("/ws") as ws:
        ws.receive_json()
        ws.send_json(env("ping", {}))
        assert recv_until(ws, lambda m: m["type"] == "pong")[-1]["type"] == "pong"
        ws.send_text("not json")
        assert recv_until(ws, lambda m: m["type"] == "error")[-1]["payload"]["code"] == "bad_message"
        ws.send_json(env("cmd.run", {"template": "nope"}))
        e = recv_until(ws, lambda m: m["type"] == "error")[-1]
        assert e["payload"]["code"] == "bad_request"
        ws.send_json(env("cmd.twin_edit", {"base_version": 1, "op": "cut_link", "target": {"a": 1, "b": 3}}))
        recv_until(ws, lambda m: m["type"] == "twin.updated")
        ws.send_json(env("cmd.run", {"prompt": "create a 5-qubit GHZ state"}))
        e = recv_until(ws, lambda m: m["type"] == "error")[-1]
        assert e["payload"]["code"] == "infeasible" and "[4, 3]" in e["payload"]["message"]


def test_http_endpoints(client):
    assert client.get("/health").json()["ok"]
    assert client.get("/twin").json()["twin_id"] == "h7"
    assert client.get("/").status_code == 200


def test_demo_dashboard_and_favicon_are_served(client):
    r = client.get("/")
    assert r.status_code == 200 and "Guided demo" in r.text and "/favicon.svg" in r.text
    assert client.get("/mock").status_code == 200
    f = client.get("/favicon.ico")
    assert f.status_code == 200 and f.headers["content-type"].startswith("image/svg+xml")
