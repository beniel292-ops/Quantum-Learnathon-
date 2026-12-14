"""Q-Forge XR message contract, version 1 (frozen).

One WebSocket at ws://localhost:8000/ws.  Every message, both directions:

    {"v": 1, "seq": 418, "type": "route.progress", "ts": 1765690000123,
     "run_id": "r-0007", "payload": {...}}

Server messages carry a global, gap-free `seq` (the event log's key) and `ts`
in Unix epoch milliseconds.  Client messages may send any `seq` (ignored).
Adding optional payload fields is allowed without a version bump; renaming,
removing or changing the meaning of a field needs v -> 2 and new fixtures.
"""
from __future__ import annotations

from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

PROTOCOL_VERSION = 1

SERVER_TYPES = (
    "hello", "twin.updated", "run.started", "route.progress", "route.done", "baseline.done",
    "sim.done", "verify.done", "explain.done", "status", "error", "pong", "ping",
    "city.layout", "city.strategy", "chip.selected",
)
CLIENT_TYPES = ("cmd.run", "cmd.twin_edit", "cmd.city_edit", "cmd.resume", "ping", "pong")
STRETCH_TYPES = ("lod.plan",)  # LOD stretch goal: perf.costs and cmd.pose are handled, lod.plan is server-only

STAGES = ("plan", "generate", "simulate", "analyze", "refine", "idle")


class Envelope(BaseModel):
    model_config = ConfigDict(extra="forbid")
    v: int = PROTOCOL_VERSION
    seq: int = 0
    type: str
    ts: int = 0
    run_id: Optional[str] = None
    payload: dict[str, Any] = Field(default_factory=dict)


# ----------------------------------------------------------------- twin
class Qubit(BaseModel):
    id: int
    pos: list[float]
    t1_us: float
    t2_us: Optional[float] = None
    readout_err: float
    sx_err: Optional[float] = None


class Link(BaseModel):
    a: int
    b: int
    cx_err: float
    cx_ns: int
    up: bool


class TwinSnapshot(BaseModel):
    twin_id: str
    version: int
    base_snapshot: str
    qubits: list[Qubit]
    links: list[Link]


# ------------------------------------------------------- client commands
class CmdRun(BaseModel):
    template: Optional[str] = None           # ghz | qft | qaoa | bv | known_optimal | heisenberg | random | city
    params: dict[str, Any] = Field(default_factory=dict)
    prompt: Optional[str] = None             # free text, e.g. "create a 5-qubit GHZ state"
    chip: str = "auto"                       # "auto" (agent picks) or a catalog name such as "FakePerth"
    router_mode: Literal["calibrated", "proven-only"] = "calibrated"
    time_limit_s: float = Field(2.0, gt=0, le=30)


class TwinEditTarget(BaseModel):
    model_config = ConfigDict(extra="allow")
    a: Optional[int] = None
    b: Optional[int] = None
    q: Optional[int] = None


class CmdTwinEdit(BaseModel):
    base_version: int
    op: Literal["cut_link", "set_link_err", "set_qubit_err", "restore"]
    target: TwinEditTarget = Field(default_factory=TwinEditTarget)  # {} with restore = restore all
    value: Optional[float] = None


class CmdCityEdit(BaseModel):
    base_version: Optional[int] = None       # city version the headset saw; stale edits are refused
    op: Literal["set_flow", "set_light", "restore"]
    a: Optional[int] = None                  # set_flow: road between junctions a and b
    b: Optional[int] = None
    junction: Optional[int] = None           # set_light: junction id
    value: Optional[float] = None            # set_flow: cars per hour (0 closes the road); set_light: 1 or 0


class CmdResume(BaseModel):
    last_seq: int = Field(ge=0)


# -------------------------------------------------------- server payloads
class Guarantee(BaseModel):
    mode: Literal["proven", "calibrated", "anytime", "infeasible"]
    delta: Optional[float] = None   # proven: 0.0; calibrated: promised risk; anytime: null


class Candidate(BaseModel):
    path: list[list[int]]   # SWAPs as physical links [a, b], in order
    cost: int               # SWAPs so far + floor estimate


class RouteProgress(BaseModel):
    router: str = "certified"
    candidates: list[Candidate]
    nodes: int
    best: Optional[int]


class RouteDone(BaseModel):
    router: str
    cost: int                         # SWAPs
    proven_lower_bound: int
    guarantee: Guarantee
    initial_layout: list[int]         # physical qubit of each logical qubit
    swaps: list[list[int]]
    final_layout: list[int]
    cx: int
    depth: int
    nodes: int
    time_ms: float
    reroute: bool = False
    previous_cost: Optional[int] = None
    warm: bool = False


class BaselineDone(BaseModel):
    router: str = "lightsabre"
    cost: int
    initial_layout: list[int]
    swaps: list[list[int]]
    final_layout: list[int]
    cx: int
    depth: int
    time_ms: float


class SimDone(BaseModel):
    router: str
    fidelity: float
    success_estimate: float
    shots: int


class VerifyDone(BaseModel):
    router: str
    equivalent: bool
    adjacency_ok: bool


class ExplainDone(BaseModel):
    sentences: list[str]
    source: Literal["trace", "llm"] = "trace"


class Status(BaseModel):
    stage: Optional[Literal["plan", "generate", "simulate", "analyze", "refine", "idle"]] = None
    mode: Optional[Literal["calibrated", "proven-only"]] = None
    planner: Optional[Literal["template", "llm"]] = None
    labels: list[str] = Field(default_factory=list)   # e.g. ["proven-only", "using template"]
    text: Optional[str] = None


class LodLevelCost(BaseModel):
    quality: float = Field(ge=0)
    gpu_ms: float = Field(ge=0)
    overhead_ms: float = Field(0.0, ge=0)


class PerfCosts(BaseModel):
    types: dict[str, list[LodLevelCost]]          # levels ordered full -> hidden
    budget_ms: Optional[float] = None


class SceneObject(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: Any
    type: str
    pos: list[float]
    route: bool = False
    selected: bool = False


class CmdPose(BaseModel):
    pos: list[float]
    forward: list[float]
    fov_deg: float = 100
    objects: Optional[list[SceneObject]] = None   # send once (and when the scene changes)
    budget_ms: Optional[float] = None


class LodPlan(BaseModel):
    plan_id: str
    levels: dict[str, int]
    predicted_ms: float
    budget_ms: float
    quality: float
    solver: str
    guarantee: Guarantee
    solve_ms: float
    costs: Literal["measured", "placeholder"]


# ----------------------------------------------------------------- chips
class ChipCandidate(BaseModel):
    model_config = ConfigDict(extra="allow")
    chip: str
    label: str
    n_qubits: int
    shape: str
    mean_cx_err: float
    mean_readout_err: float
    fits: bool
    est_success: Optional[float] = None    # quick greedy route on this chip's error rates
    greedy_swaps: Optional[int] = None
    why: Optional[str] = None              # when it does not fit


class ChipSelected(BaseModel):
    model_config = ConfigDict(extra="allow")
    chosen: str
    label: str
    needed_qubits: int
    max_qubits: int
    reason: str
    mode: str                     # "auto" or the requested chip
    switched: bool                # true: the twin was replaced (version + 1, new twin_id)
    kept_current: bool            # auto kept an edited chip
    router_floor: Literal["calibrated", "proven-only"]
    candidates: list[ChipCandidate]
    twin: TwinSnapshot
    time_ms: float


# ------------------------------------------------------------------ city
class Junction(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: int
    name: str
    pos: list[float]          # metres, city ground plane (x, y)
    light: bool               # a traffic light exists today
    load_vph: int             # cars per hour through the junction
    qubit: int                # logical qubit that represents it
    wait_no_light_s: float


class Road(BaseModel):
    a: int
    b: int
    flow_vph: int
    open: bool


class CityLayout(BaseModel):
    model_config = ConfigDict(extra="allow")
    city_id: str
    version: int
    junctions: list[Junction]
    roads: list[Road]
    model: dict[str, float]
    encoding: str


class CityMetric(BaseModel):
    model_config = ConfigDict(extra="allow")
    avg_wait_s: float
    total_delay_car_h_per_h: float
    lights: list[int]
    per_junction_wait_s: list[float]


class CityStrategy(BaseModel):
    model_config = ConfigDict(extra="allow")
    city_version: int
    lights: list[int]                 # junctions with a light in the recommended plan
    add: list[int]
    remove: list[int]
    names: dict[str, str]
    matches_exact: bool
    exact: dict[str, Any]             # brute-force answer: lights, cost, method, time_ms
    qaoa: dict[str, Any]              # p, gammas, betas, p_optimal_ideal, approx_ratio_ideal
    quantum: dict[str, dict[str, Any]]   # per router: p_optimal, found_optimal, best_sample, approx_ratio, shots
    metric: dict[str, Any]            # before, after (CityMetric), saved_pct
    per_junction: list[dict[str, Any]]
    note: str


class Error(BaseModel):
    code: str
    message: str
    command: Optional[dict[str, Any]] = None


PAYLOADS = {
    "hello": None, "twin.updated": None, "run.started": None,
    "route.progress": RouteProgress, "route.done": RouteDone, "baseline.done": BaselineDone,
    "sim.done": SimDone, "verify.done": VerifyDone, "explain.done": ExplainDone,
    "status": Status, "error": Error,
    "cmd.run": CmdRun, "cmd.twin_edit": CmdTwinEdit, "cmd.resume": CmdResume,
    "perf.costs": PerfCosts, "cmd.pose": CmdPose, "lod.plan": LodPlan,
    "chip.selected": ChipSelected, "cmd.city_edit": CmdCityEdit, "city.layout": CityLayout, "city.strategy": CityStrategy,
}


def validate_message(msg: dict) -> Envelope:
    env = Envelope.model_validate(msg)
    model = PAYLOADS.get(env.type)
    if model is not None:
        model.model_validate(env.payload)
    if env.type == "twin.updated":
        TwinSnapshot.model_validate(env.payload["twin"])
    if env.type == "hello":
        TwinSnapshot.model_validate(env.payload["twin"])
        if env.payload.get("city") is not None:
            CityLayout.model_validate(env.payload["city"])
    if env.type == "city.strategy":
        for k in ("before", "after"):
            CityMetric.model_validate(env.payload["metric"][k])
    return env


def json_schema() -> dict:
    out = {"envelope": Envelope.model_json_schema(), "twin": TwinSnapshot.model_json_schema()}
    for k, m in PAYLOADS.items():
        if m is not None:
            out[k] = m.model_json_schema()
    return out
