"""Record the fixtures the VR app builds against (real backend output, not hand-written).

    python tools/make_fixtures.py
writes fixtures/twin_h7.json, fixtures/run_ghz5_cut.jsonl, fixtures/run_qft6_cut.jsonl
Timestamps in the .jsonl files are milliseconds since the recording started."""
import json
import os
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
os.environ.setdefault("QFORGE_NO_APP", "1")

from qforge.bus import EventBus, EventLog  # noqa: E402
from qforge.contract import validate_message  # noqa: E402
from qforge.orchestrator import Engine  # noqa: E402
from qforge.server import load_floor  # noqa: E402
from qforge.twin import Twin  # noqa: E402

OUT = ROOT / "fixtures"


def record(name, run_cmd, cut, pause_ms=8000):
    t0 = time.time()
    offset = {"ms": 0}

    def clock():
        return int((time.time() - t0) * 1000) + offset["ms"]

    bus = EventBus(EventLog(), clock=clock)
    twin = Twin.from_fake("FakePerth")
    eng = Engine(bus, twin, load_floor())
    lines = [{"v": 1, "seq": 0, "type": "hello", "ts": 0, "run_id": None,
              "payload": {"protocol": 1, "server": "qforge-backend", "twin": twin.snapshot(), "last_seq": 0,
                          "templates": ["ghz", "qft", "qaoa", "bv", "known_optimal", "heisenberg", "random"],
                          "router_mode": "calibrated" if eng.floor else "proven-only",
                          "delta": eng.floor.guarantee_delta if eng.floor else None}}]
    bus.listeners.append(lines.append)
    eng.run(run_cmd)
    offset["ms"] += pause_ms  # the user looks at the result, then cuts a link
    p = eng.twin_edit({"op": "cut_link", "target": {"a": cut[0], "b": cut[1]}, "base_version": twin.version})
    eng.reroute(p)
    for m in lines:
        validate_message(m)
    (OUT / name).write_text("\n".join(json.dumps(m, separators=(",", ":")) for m in lines) + "\n")
    types = {}
    for m in lines:
        types[m["type"]] = types.get(m["type"], 0) + 1
    print(name, len(lines), "events", types)


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    (OUT / "twin_h7.json").write_text(json.dumps(Twin.from_fake("FakePerth").snapshot(), indent=2) + "\n")
    record("run_ghz5_cut.jsonl", {"template": "ghz", "params": {"n": 5, "shape": "star"},
                                  "router_mode": "calibrated", "time_limit_s": 2.0}, cut=(0, 1))
    # a longer search, so the route view has many route.progress batches to animate
    record("run_qft6_cut.jsonl", {"template": "qft", "params": {"n": 6}, "router_mode": "proven-only",
                                  "time_limit_s": 10.0}, cut=(5, 6))
