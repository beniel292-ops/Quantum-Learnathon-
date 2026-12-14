"""Desktop mock client: drive the backend with no headset.

    python tools/mock_client.py demo                 # GHZ-5, cut link 5-6, wait for re-route
    python tools/mock_client.py run qft n=5
    python tools/mock_client.py prompt "create a 5-qubit GHZ state"
    python tools/mock_client.py cut 5 6
    python tools/mock_client.py resume 40            # replay everything after seq 40
    python tools/mock_client.py --url ws://localhost:8000/ws ...
"""
import argparse
import asyncio
import json
import time

import websockets


def env(type_, payload):
    return json.dumps({"v": 1, "seq": 0, "type": type_, "ts": int(time.time() * 1000), "run_id": None,
                       "payload": payload})


def show(m):
    t, p = m["type"], m["payload"]
    rid = m.get("run_id") or ""
    if t == "route.progress":
        s = f"nodes={p['nodes']} best={p['best']} candidates={len(p['candidates'])}"
    elif t in ("route.done", "baseline.done"):
        s = f"{p['router']}: {p['cost']} SWAPs, cx={p['cx']}, depth={p['depth']}, {p['time_ms']} ms"
        if "guarantee" in p:
            s += f", guarantee={p['guarantee']}, proven_lb={p['proven_lower_bound']}"
    elif t == "hello":
        s = f"twin v{p['twin']['version']} last_seq={p['last_seq']} mode={p['router_mode']}"
    elif t == "twin.updated":
        s = f"twin v{p['version']} {p['edit']} parts={p['components']}"
    elif t == "explain.done":
        s = "\n      " + "\n      ".join(p["sentences"])
    else:
        s = json.dumps(p)[:160]
    print(f"[{m['seq']:>4}] {rid:7} {t:15} {s}")


async def main(a):
    async with websockets.connect(a.url, max_size=None) as ws:
        hello = json.loads(await ws.recv())
        show(hello)
        version = hello["payload"]["twin"]["version"]
        cmds = []
        if a.cmd == "demo":
            cmds = [("cmd.run", {"template": "ghz", "params": {"n": 5, "shape": "star"}}), "wait",
                    ("cmd.twin_edit", {"op": "cut_link", "target": {"a": 5, "b": 6}}), "wait"]
        elif a.cmd == "run":
            params = {}
            for kv in a.args[1:]:
                k, v = kv.split("=")
                params[k] = int(v) if v.isdigit() else v
            cmds = [("cmd.run", {"template": a.args[0], "params": params}), "wait"]
        elif a.cmd == "prompt":
            cmds = [("cmd.run", {"prompt": " ".join(a.args)}), "wait"]
        elif a.cmd == "cut":
            cmds = [("cmd.twin_edit", {"op": "cut_link", "target": {"a": int(a.args[0]), "b": int(a.args[1])}}), "wait"]
        elif a.cmd == "restore":
            cmds = [("cmd.twin_edit", {"op": "restore", "target": {}}), "wait"]
        elif a.cmd == "resume":
            cmds = [("cmd.resume", {"last_seq": int(a.args[0])}), "drain"]
        for c in cmds:
            if c == "wait":
                await wait_idle(ws, a.timeout)
                continue
            if c == "drain":
                await drain(ws, 1.0)
                continue
            t, p = c
            if t == "cmd.twin_edit":
                p["base_version"] = version
            await ws.send(env(t, p))
            if t == "cmd.twin_edit":
                m = await recv_until(ws, ("twin.updated", "error"))
                if m["type"] == "twin.updated":
                    version = m["payload"]["version"]


async def recv_until(ws, types):
    while True:
        m = json.loads(await ws.recv())
        if m["type"] in ("ping",):
            await ws.send(env("pong", {}))
            continue
        show(m)
        if m["type"] in types:
            return m


async def wait_idle(ws, timeout):
    end = time.time() + timeout
    started = False
    while time.time() < end:
        try:
            m = json.loads(await asyncio.wait_for(ws.recv(), timeout=end - time.time()))
        except asyncio.TimeoutError:
            break
        if m["type"] == "ping":
            await ws.send(env("pong", {}))
            if not started:
                continue
            continue
        if m["type"] != "route.progress" or m["payload"]["nodes"] % 7 == 0:
            show(m)
        if m["type"] == "run.started":
            started = True
        if m["type"] == "status" and m["payload"].get("stage") == "idle" and started:
            return
        if m["type"] == "error" and not started:
            return


async def drain(ws, quiet):
    while True:
        try:
            m = json.loads(await asyncio.wait_for(ws.recv(), timeout=quiet))
        except asyncio.TimeoutError:
            return
        if m["type"] != "ping":
            show(m)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["demo", "run", "prompt", "cut", "restore", "resume"])
    ap.add_argument("args", nargs="*")
    ap.add_argument("--url", default="ws://localhost:8000/ws")
    ap.add_argument("--timeout", type=float, default=60)
    asyncio.run(main(ap.parse_args()))
