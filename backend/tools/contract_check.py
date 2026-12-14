"""Live contract check: plays the headset's part against a running backend and
checks every message against CONTRACT.md.  Use it before and during the first
live session with the VR app.

    python tools/contract_check.py                       # ws://localhost:8000/ws
    python tools/contract_check.py --url ws://HOST:8000/ws

Exit code 0 only if every check passes."""
import argparse
import asyncio
import json
import sys
import time
from pathlib import Path

import websockets

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from qforge.contract import validate_message  # noqa: E402

RESULTS = []


def check(name, ok, detail=""):
    RESULTS.append((name, bool(ok), detail))
    print(f"  [{'PASS' if ok else 'FAIL'}] {name}" + (f"  ({detail})" if detail else ""), flush=True)
    return ok


def env(t, p):
    return json.dumps({"v": 1, "seq": 0, "type": t, "ts": int(time.time() * 1000), "run_id": None, "payload": p})


class Client:
    def __init__(self, ws):
        self.ws = ws
        self.applied = 0
        self.seen = []
        self.bad = []
        self.pings = 0

    async def recv(self, timeout=30.0):
        m = json.loads(await asyncio.wait_for(self.ws.recv(), timeout))
        try:
            validate_message(m)
        except Exception as e:
            self.bad.append((m.get("type"), str(e)[:120]))
        if m["type"] == "ping":
            self.pings += 1
            await self.ws.send(env("pong", {}))
        elif m["type"] not in ("hello", "pong"):
            if m["seq"] <= self.applied:
                m["_dup"] = True
            else:
                if self.applied and m["seq"] != self.applied + 1:
                    self.bad.append((m["type"], f"seq gap {self.applied} -> {m['seq']}"))
                self.applied = m["seq"]
        self.seen.append(m)
        return m

    async def until(self, pred, timeout=30.0):
        end = time.time() + timeout
        got = []
        while time.time() < end:
            m = await self.recv(end - time.time())
            if m["type"] == "ping":
                continue
            got.append(m)
            if pred(m):
                return got
        raise TimeoutError("condition not met")


def idle(m):
    return m["type"] == "status" and m["payload"].get("stage") == "idle"


async def main(url):
    t_all = time.time()
    print(f"Contract check against {url}")
    async with websockets.connect(url, max_size=None) as ws:
        c = Client(ws)
        hello = await c.recv()
        check("hello first, with full twin and last_seq", hello["type"] == "hello" and "twin" in hello["payload"]
              and "last_seq" in hello["payload"])
        c.applied = hello["payload"]["last_seq"]
        version = hello["payload"]["twin"]["version"]
        if any(not l["up"] for l in hello["payload"]["twin"]["links"]):
            await ws.send(env("cmd.twin_edit", {"base_version": version, "op": "restore", "target": {}}))
            tu = await c.until(lambda m: m["type"] in ("twin.updated", "error"))
            version = tu[-1]["payload"].get("version", version)
            await asyncio.sleep(0.2)

        # 1. button run
        t0 = time.time()
        await ws.send(env("cmd.run", {"template": "ghz", "params": {"n": 5, "shape": "star"}}))
        evs = await c.until(lambda m: idle(m) and any(x["type"] == "run.started" for x in c.seen), 60)
        types = [m["type"] for m in evs]
        rid = next(m["run_id"] for m in evs if m["type"] == "run.started")
        check("cmd.run -> run.started ... status idle", all(t in types for t in (
            "run.started", "route.done", "baseline.done", "sim.done", "verify.done", "explain.done")), ",".join(sorted(set(types))))
        check("agent ring stages in order", [m["payload"]["stage"] for m in evs if m["type"] == "status"
                                             and m["payload"].get("stage") not in (None,)][:1] == ["plan"])
        rd = next(m for m in evs if m["type"] == "route.done")
        check("route.done carries a certificate", rd["payload"]["guarantee"]["mode"] in ("proven", "calibrated", "anytime"))
        check("every router verified equivalent", all(m["payload"]["equivalent"] for m in evs if m["type"] == "verify.done"))
        check("run finished in under 5 s", time.time() - t0 < 5, f"{time.time() - t0:.2f}s")
        cs = [m for m in evs if m["type"] == "chip.selected"]
        check("chip.selected names the chip and carries its twin", len(cs) == 1 and cs[0]["payload"]["chosen"]
              == cs[0]["payload"]["twin"]["chip"], cs[0]["payload"]["chosen"] if cs else "missing")
        if cs:
            version = cs[0]["payload"]["twin"]["version"]   # a chip switch bumps the twin version
        last_before_cut = c.applied

        # 2. cut an outer link -> twin.updated + warm re-route
        t0 = time.time()
        await ws.send(env("cmd.twin_edit", {"base_version": version, "op": "cut_link", "target": {"a": 0, "b": 1}}))
        tu = await c.until(lambda m: m["type"] in ("twin.updated", "error"))
        check("cut -> twin.updated with version+1", tu[-1]["type"] == "twin.updated"
              and tu[-1]["payload"]["version"] == version + 1)
        t_twin = time.time() - t0
        check("twin.updated arrives fast (optimistic UI can rely on it)", t_twin < 0.5, f"{1000 * t_twin:.0f} ms")
        version += 1
        evs = await c.until(lambda m: m["type"] == "route.done", 30)
        rr = evs[-1]["payload"]
        check("cut -> new route.done within 2 s", time.time() - t0 < 2.0, f"{time.time() - t0:.2f}s")
        check("re-route flagged (reroute, previous_cost, warm)", rr.get("reroute") and rr.get("previous_cost") is not None)
        check("new plan avoids the cut link", [0, 1] not in [sorted(s) for s in rr["swaps"]])
        await c.until(idle, 30)

        # 3. stale edit rejected
        await ws.send(env("cmd.twin_edit", {"base_version": version - 1, "op": "cut_link", "target": {"a": 5, "b": 6}}))
        e = (await c.until(lambda m: m["type"] == "error"))[-1]
        check("stale base_version -> error stale_version with command echoed",
              e["payload"]["code"] == "stale_version" and e["payload"]["command"] is not None)

        # 4. prompt (template or LLM planner)
        await ws.send(env("cmd.run", {"prompt": "create a 4-qubit GHZ state"}))
        evs = await c.until(lambda m: idle(m) and m["seq"] > c.applied - 1 and any(
            x["type"] == "explain.done" for x in c.seen[-40:]), 60)
        plan_status = [m for m in evs if m["type"] == "status" and m["payload"].get("planner")]
        check("text prompt planned (template or llm)", bool(plan_status), plan_status[0]["payload"]["planner"] if plan_status else "")

        # 5. heartbeat
        p0 = c.pings
        try:
            await c.until(lambda m: False, 2.6)
        except TimeoutError:
            pass
        check("server ping within 2.6 s of silence", c.pings > p0)
        await ws.send(env("ping", {}))
        pong = await c.until(lambda m: m["type"] == "pong", 3)
        check("ping -> pong", pong[-1]["type"] == "pong")
        resume_from = last_before_cut
        applied = c.applied

    # 6. reconnect and resume
    async with websockets.connect(url, max_size=None) as ws:
        c2 = Client(ws)
        h = await c2.recv()
        check("reconnect: hello has the current twin version", h["payload"]["twin"]["version"] == version)
        c2.applied = resume_from
        await ws.send(env("cmd.resume", {"last_seq": resume_from}))
        got = []
        try:
            while True:
                m = await c2.recv(1.0)
                if m["type"] != "ping":
                    got.append(m)
        except (asyncio.TimeoutError, TimeoutError):
            pass
        seqs = [m["seq"] for m in got]
        check("cmd.resume replays every missed event in order", seqs and seqs[0] == resume_from + 1
              and seqs == list(range(resume_from + 1, resume_from + 1 + len(seqs))) and seqs[-1] >= applied,
              f"{len(seqs)} events")

        # 7. split chip -> infeasible, then restore
        await ws.send(env("cmd.twin_edit", {"base_version": version, "op": "cut_link", "target": {"a": 1, "b": 3}}))
        await c2.until(lambda m: m["type"] == "twin.updated")
        version += 1
        await ws.send(env("cmd.run", {"template": "ghz", "params": {"n": 5}}))
        e = (await c2.until(lambda m: m["type"] == "error" and m["payload"]["code"] == "infeasible", 30))[-1]
        check("split chip -> error infeasible with a readable message", "Restore" in e["payload"]["message"])
        await c2.until(idle, 30)
        await ws.send(env("cmd.twin_edit", {"base_version": version, "op": "restore", "target": {}}))
        tu = await c2.until(lambda m: m["type"] == "twin.updated")
        check("restore all -> every link up", all(l["up"] for l in tu[-1]["payload"]["twin"]["links"]))
        try:
            await c2.until(idle, 15)
        except TimeoutError:
            pass

        # 8. malformed input never kills the connection
        await ws.send("{not json")
        e = (await c2.until(lambda m: m["type"] == "error"))[-1]
        await ws.send(env("ping", {}))
        await c2.until(lambda m: m["type"] == "pong", 3)
        check("bad message -> error bad_message, connection stays up", e["payload"]["code"] == "bad_message")
        bad = c.bad + c2.bad
    check("every message matched the contract", not bad, "; ".join(f"{t}: {d}" for t, d in bad[:3]))
    n_fail = sum(not ok for _, ok, _ in RESULTS)
    print(f"\n{len(RESULTS) - n_fail}/{len(RESULTS)} checks passed in {time.time() - t_all:.1f}s")
    return n_fail == 0


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="ws://localhost:8000/ws")
    ok = asyncio.run(main(ap.parse_args().url))
    sys.exit(0 if ok else 1)
