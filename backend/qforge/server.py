"""FastAPI WebSocket gateway.  Run:  uvicorn qforge.server:app --port 8000"""
from __future__ import annotations

import asyncio
import json
import os
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from pydantic import ValidationError

from .bus import EventBus, EventLog, now_ms
from . import chips
from .city import CityError
from .contract import PROTOCOL_VERSION, STRETCH_TYPES, CmdCityEdit, CmdResume, CmdRun, CmdTwinEdit, Envelope
from .circuits import TEMPLATES
from .orchestrator import Engine
from .lod.service import LodError, LodService
from .twin import Twin, TwinError

ROOT = Path(__file__).resolve().parents[1]
HEARTBEAT_S = 2.0


def load_floor():
    d = Path(os.environ.get("QFORGE_MODELS", ROOT / "models"))
    if (d / "floor_model.py").exists() and os.environ.get("QFORGE_PROVEN_ONLY") != "1":
        from .router.learned import LearnedFloor

        return LearnedFloor.load(d, os.environ.get("QFORGE_CALIBRATION", "joint"))
    return None


def model_manifest():
    d = Path(os.environ.get("QFORGE_MODELS", ROOT / "models"))
    try:
        m = json.loads((d / "manifest.json").read_text())
    except (OSError, ValueError):
        return {"calibration": os.environ.get("QFORGE_CALIBRATION", "joint")}
    keep = ("created", "delta", "levels", "calibration_instances", "quick")
    return {**{k: m.get(k) for k in keep}, "calibration": os.environ.get("QFORGE_CALIBRATION", "joint")}


class Gateway:
    def __init__(self, db_path: str, fresh: bool = False):
        self.log = EventLog(db_path)
        self.bus = EventBus(self.log)
        saved = None if fresh else self.log.get("twin")
        twin = Twin(saved) if saved else Twin.from_fake(chips.DEFAULT_CHIP)
        if saved:
            twin.original = chips.snapshot(saved.get("chip", chips.DEFAULT_CHIP))
        self.engine = Engine(self.bus, twin, load_floor())
        self.jobs: asyncio.Queue | None = None
        self.lod = LodService()

    @property
    def twin(self) -> Twin:
        return self.engine.twin          # the engine may switch chips

    def hello(self) -> dict:
        with self.engine.twin_lock:
            twin = self.twin.snapshot()
        return {"v": PROTOCOL_VERSION, "seq": self.bus.seq, "type": "hello", "ts": now_ms(), "run_id": None,
                "payload": {"protocol": PROTOCOL_VERSION, "server": "qforge-backend", "twin": twin,
                            "last_seq": self.bus.seq, "templates": list(TEMPLATES),
                            "router_mode": "calibrated" if self.engine.floor else "proven-only",
                            "model": model_manifest() if self.engine.floor else None,
                            "city": self.engine.city.layout(),
                            "chips": chips.catalog(), "chip_select": "auto",
                            "delta": self.engine.floor.guarantee_delta if self.engine.floor else None}}

    async def worker(self):
        while True:
            kind, arg = await self.jobs.get()
            try:
                if kind == "run":
                    await asyncio.to_thread(self.engine.run, arg)
                elif kind == "reroute":
                    await asyncio.to_thread(self.engine.reroute, arg)
            finally:
                self.jobs.task_done()

    async def _pose(self, ws, payload, msg):
        try:
            plan = await asyncio.to_thread(self.lod.plan, payload)
            out = {"v": PROTOCOL_VERSION, "seq": self.bus.seq, "type": "lod.plan", "ts": now_ms(),
                   "run_id": None, "payload": plan}
        except LodError as e:
            out = {"v": PROTOCOL_VERSION, "seq": self.bus.seq, "type": "error", "ts": now_ms(), "run_id": None,
                   "payload": {"code": "bad_request", "message": str(e), "command": msg}}
        finally:
            ws._lod_busy = False
        try:
            await ws.send_json(out)
        except Exception:
            pass

    def error(self, code, message, command=None, run_id=None):
        self.bus.publish("error", {"code": code, "message": message, "command": command}, run_id)

    async def handle(self, ws: WebSocket, raw: str):
        try:
            msg = json.loads(raw)
            env = Envelope.model_validate(msg)
        except (json.JSONDecodeError, ValidationError) as e:
            self.error("bad_message", f"not a valid envelope: {str(e)[:200]}", None)
            return
        if env.v != PROTOCOL_VERSION:
            self.error("bad_version", f"server speaks protocol v{PROTOCOL_VERSION}, got v{env.v}", msg)
            return
        t = env.type
        if t == "ping":
            await ws.send_json({"v": PROTOCOL_VERSION, "seq": self.bus.seq, "type": "pong", "ts": now_ms(),
                                "run_id": None, "payload": {}})
            return
        if t == "pong":
            return
        try:
            if t == "cmd.run":
                cmd = CmdRun.model_validate(env.payload)
                if not cmd.template and not cmd.prompt:
                    raise ValueError("cmd.run needs a template or a prompt")
                await self.jobs.put(("run", cmd.model_dump()))
            elif t == "cmd.twin_edit":
                cmd = CmdTwinEdit.model_validate(env.payload)
                d = cmd.model_dump()
                d["target"] = {k: v for k, v in (d["target"] or {}).items() if v is not None}
                try:
                    payload = await asyncio.to_thread(self.engine.twin_edit, d)
                except TwinError as e:
                    self.error(e.code, e.message, msg)
                    return
                if self.engine.last is not None and payload["kind"] != "none":
                    await self.jobs.put(("reroute", payload))
            elif t == "cmd.city_edit":
                cmd = CmdCityEdit.model_validate(env.payload)
                try:
                    await asyncio.to_thread(self.engine.city_edit, cmd.model_dump())
                except CityError as e:
                    self.error(e.code, e.message, msg)
                    return
                if self.engine.last_was_city():   # re-plan the lights for the changed city
                    await self.jobs.put(("run", self.engine.last["cmd"]))
            elif t == "cmd.resume":
                cmd = CmdResume.model_validate(env.payload)
                for m in self.log.since(cmd.last_seq):
                    await ws.send_json(m)
            elif t == "perf.costs":
                try:
                    info = self.lod.set_costs(env.payload)
                except LodError as e:
                    self.error("bad_request", str(e), msg)
                    return
                self.bus.publish("status", {"stage": None, "labels": ["lod costs measured"],
                                            "text": f"LOD cost table received: {info['types']} object types, "
                                                    f"budget {info['budget_ms']} ms"})
            elif t == "cmd.pose":
                # plan in the background; while one plan is running, newer poses are dropped
                # (the next pose after it finishes is used). Plans go only to this headset, not logged.
                if not getattr(ws, "_lod_busy", False):
                    ws._lod_busy = True
                    asyncio.create_task(self._pose(ws, env.payload, msg))
            elif t in STRETCH_TYPES:
                self.error("bad_request", f"{t} is sent by the server, not the headset", msg)
            else:
                self.error("unknown_type", f"unknown message type {t!r}", msg)
        except (ValidationError, ValueError) as e:
            self.error("bad_request", str(e)[:300], msg)


def create_app(db_path: str | None = None, fresh: bool | None = None) -> FastAPI:
    db_path = db_path or os.environ.get("QFORGE_DB", str(ROOT / "qforge_events.sqlite"))
    fresh = fresh if fresh is not None else os.environ.get("QFORGE_FRESH") == "1"
    gw = Gateway(db_path, fresh)

    @asynccontextmanager
    async def lifespan(app):
        gw.bus.loop = asyncio.get_running_loop()
        gw.jobs = asyncio.Queue()
        task = asyncio.create_task(gw.worker())
        yield
        task.cancel()

    app = FastAPI(title="Q-Forge XR backend", lifespan=lifespan)
    app.state.gw = gw

    @app.get("/health")
    def health():
        return {"ok": True, "protocol": PROTOCOL_VERSION, "last_seq": gw.bus.seq,
                "router_mode": "calibrated" if gw.engine.floor else "proven-only"}

    @app.get("/twin")
    def twin():
        return gw.twin.snapshot()

    @app.get("/events")
    def events(since: int = 0, limit: int = 1000):
        return JSONResponse(gw.log.since(since, limit))

    @app.get("/runs/{run_id}")
    def run_events(run_id: str):
        return JSONResponse(gw.log.run_events(run_id))

    @app.get("/")
    def demo_page():
        return FileResponse(ROOT / "tools" / "demo.html")

    @app.get("/mock")
    def mock_page():
        return FileResponse(ROOT / "tools" / "mock_client.html")

    @app.get("/favicon.svg")
    @app.get("/favicon.ico")
    def favicon():
        return FileResponse(ROOT / "tools" / "favicon.svg", media_type="image/svg+xml")

    @app.websocket("/ws")
    async def ws_endpoint(ws: WebSocket):
        await ws.accept()
        q = gw.bus.subscribe()
        await ws.send_json(gw.hello())

        async def sender():
            while True:
                try:
                    m = await asyncio.wait_for(q.get(), timeout=HEARTBEAT_S)
                    await ws.send_json(m)
                except asyncio.TimeoutError:
                    await ws.send_json({"v": PROTOCOL_VERSION, "seq": gw.bus.seq, "type": "ping",
                                        "ts": now_ms(), "run_id": None, "payload": {}})

        st = asyncio.create_task(sender())
        try:
            while True:
                raw = await ws.receive_text()
                await gw.handle(ws, raw)
        except (WebSocketDisconnect, RuntimeError):
            pass
        finally:
            st.cancel()
            gw.bus.unsubscribe(q)

    return app


app = create_app() if os.environ.get("QFORGE_NO_APP") != "1" else None
