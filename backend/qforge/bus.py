"""Event bus with an append-only SQLite event log (replay after reconnect)."""
from __future__ import annotations

import asyncio
import json
import sqlite3
import threading
import time
from typing import Any, Optional

from .contract import PROTOCOL_VERSION


def now_ms() -> int:
    return int(time.time() * 1000)


class EventLog:
    def __init__(self, path: str = ":memory:"):
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.lock = threading.Lock()
        with self.lock:
            self.db.execute("""CREATE TABLE IF NOT EXISTS events(
                seq INTEGER PRIMARY KEY, ts INTEGER, type TEXT, run_id TEXT, body TEXT)""")
            self.db.execute("CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT)")
            self.db.commit()

    def last_seq(self) -> int:
        with self.lock:
            r = self.db.execute("SELECT MAX(seq) FROM events").fetchone()
        return int(r[0] or 0)

    def append(self, msg: dict):
        with self.lock:
            self.db.execute("INSERT INTO events VALUES (?,?,?,?,?)",
                            (msg["seq"], msg["ts"], msg["type"], msg.get("run_id"), json.dumps(msg)))
            self.db.commit()

    def since(self, seq: int, limit: int = 10000) -> list[dict]:
        with self.lock:
            rows = self.db.execute("SELECT body FROM events WHERE seq > ? ORDER BY seq LIMIT ?",
                                   (seq, limit)).fetchall()
        return [json.loads(r[0]) for r in rows]

    def run_events(self, run_id: str) -> list[dict]:
        with self.lock:
            rows = self.db.execute("SELECT body FROM events WHERE run_id = ? ORDER BY seq", (run_id,)).fetchall()
        return [json.loads(r[0]) for r in rows]

    def put(self, k: str, v: Any):
        with self.lock:
            self.db.execute("INSERT OR REPLACE INTO kv VALUES (?,?)", (k, json.dumps(v)))
            self.db.commit()

    def get(self, k: str, default=None):
        with self.lock:
            r = self.db.execute("SELECT v FROM kv WHERE k = ?", (k,)).fetchone()
        return json.loads(r[0]) if r else default


class EventBus:
    """Assigns seq/ts, logs, and fans out to subscriber queues.

    `publish` is thread-safe: worker threads (the router) call it freely; delivery
    to WebSocket queues happens on the asyncio loop."""

    def __init__(self, log: EventLog, loop: Optional[asyncio.AbstractEventLoop] = None,
                 clock=now_ms, persist_types_skip=("pong", "ping")):
        self.log = log
        self.loop = loop
        self.clock = clock
        self.seq = log.last_seq()
        self.lock = threading.Lock()
        self.subs: set[asyncio.Queue] = set()
        self.skip = set(persist_types_skip)
        self.listeners = []  # sync callbacks (tests, recorder)

    def publish(self, type_: str, payload: dict, run_id: Optional[str] = None) -> dict:
        with self.lock:
            if type_ in self.skip:
                msg = {"v": PROTOCOL_VERSION, "seq": self.seq, "type": type_, "ts": self.clock(),
                       "run_id": run_id, "payload": payload}
            else:
                self.seq += 1
                msg = {"v": PROTOCOL_VERSION, "seq": self.seq, "type": type_, "ts": self.clock(),
                       "run_id": run_id, "payload": payload}
                self.log.append(msg)
        for fn in self.listeners:
            fn(msg)
        if type_ not in self.skip:
            self._fanout(msg)
        return msg

    def _fanout(self, msg):
        if self.loop is None:
            return
        for q in list(self.subs):
            self.loop.call_soon_threadsafe(q.put_nowait, msg)

    def subscribe(self) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue()
        self.subs.add(q)
        return q

    def unsubscribe(self, q):
        self.subs.discard(q)
