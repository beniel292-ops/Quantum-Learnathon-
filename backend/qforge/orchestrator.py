"""The agent loop: Plan -> Generate -> Simulate -> Analyze -> Refine.

LangGraph is used only to make the stages an explicit graph (and visible in the
trace); every decision is deterministic code.  If LangGraph is missing, the same
node functions run as a plain pipeline.

Stage mapping
  plan      parse the button/prompt into a CircuitSpec (template planner, LLM optional)
  generate  build the circuit and fit it to the chip: certified router + LightSABRE
  simulate  Aer noisy simulation of both routed circuits on the twin's error rates
  analyze   exact verification, comparison, explanation from the search trace
  refine    if the search stopped early, search again longer (proven-only); after a
            fault, a warm re-route enters the loop here
"""
from __future__ import annotations

import threading
import time
import traceback
from typing import Any, Optional, TypedDict

from . import quantum as Q
from .bus import EventBus
from .circuits import build, two_qubit_gates
from . import chips
from .city import City, CityError, city_circuit, explain_city, strategy as city_strategy
from .explain import explain
from .memory import CertifiedMemory
from .planner import plan as plan_cmd
from .router.bnb import RouteResult, best_fidelity_plan, replay_plan, solve
from .router.problem import RoutingProblem
from .twin import Twin


class AgentState(TypedDict, total=False):
    cmd: dict
    run_id: str
    reroute: Optional[dict]
    spec: Any
    planner: str
    qc: Any
    prob: Any
    result: Any
    routed: Any
    baseline: Any
    sabre_routed: Any
    refined: int
    failed: bool
    mode: str
    time_limit: float
    reroute_text: Optional[str]
    final_labels: list
    baselines: list
    sims: dict
    final_text: Optional[str]
    city_q: Any
    city_s: Optional[dict]
    chip_reason: Optional[str]


class Engine:
    def __init__(self, bus: EventBus, twin: Twin, floor=None):
        self.bus = bus
        self.twin = twin
        self.floor = floor
        self.lock = threading.Lock()       # one heavy job at a time
        self.twin_lock = threading.Lock()
        self.last: Optional[dict] = None   # context of the last successful run
        self.memory = CertifiedMemory(bus.log)
        saved_city = bus.log.get("city")
        self.city = City(saved_city) if saved_city else City()
        self.graph_run, self.graph_reroute = build_graphs(self)

    # ---------------------------------------------------------------- utils
    def next_run_id(self) -> str:
        n = int(self.bus.log.get("run_counter", 0)) + 1
        self.bus.log.put("run_counter", n)
        return f"r-{n:04d}"

    def status(self, run_id, stage=None, labels=None, text=None, mode=None, planner=None):
        p = {"stage": stage, "labels": labels or []}
        if text:
            p["text"] = text
        if mode:
            p["mode"] = mode
        if planner:
            p["planner"] = planner
        self.bus.publish("status", p, run_id)

    def edges(self):
        with self.twin_lock:
            return self.twin.up_edges(), self.twin.snapshot()

    def floor_trained_here(self) -> bool:
        """The learned floor was trained and calibrated on the 7-qubit H graph only."""
        return frozenset((l["a"], l["b"]) for l in self.twin.state["links"]) == chips.H7

    def floor_for(self, mode: str):
        if mode == "proven-only" or self.floor is None or not self.floor_trained_here():
            return None
        self.floor.reset()  # cache keys do not include the graph
        return self.floor

    # ----------------------------------------------------------- commands
    def run(self, cmd: dict) -> Optional[str]:
        with self.lock:
            run_id = self.next_run_id()
            st: AgentState = {"cmd": cmd, "run_id": run_id, "reroute": None, "refined": 0,
                              "mode": cmd.get("router_mode", "calibrated"),
                              "time_limit": float(cmd.get("time_limit_s", 2.0))}
            self._invoke(self.graph_run, st)
            return run_id

    def twin_edit(self, cmd: dict) -> dict:
        """Apply an edit (fast). Raises TwinError. Returns the twin.updated payload."""
        with self.twin_lock:
            edit = {"op": cmd["op"], "target": cmd.get("target") or {}, "value": cmd.get("value")}
            payload = self.twin.apply(edit, cmd.get("base_version"))
            self.bus.log.put("twin", self.twin.state)
        self.bus.publish("twin.updated", payload)
        return payload

    def city_edit(self, cmd: dict) -> dict:
        """Apply a city edit (fast). Raises CityError. Publishes and returns city.layout."""
        with self.twin_lock:
            layout = self.city.apply(cmd)
            self.bus.log.put("city", self.city.state)
        self.bus.publish("city.layout", layout)
        return layout

    def last_was_city(self) -> bool:
        return self.last is not None and self.last["spec"].template == "city"

    def reroute(self, edit_payload: dict):
        with self.lock:
            if self.last is None:
                return None
            run_id = self.next_run_id()
            st: AgentState = {"cmd": self.last["cmd"], "run_id": run_id, "reroute": edit_payload, "refined": 0,
                              "mode": self.last["mode"], "time_limit": self.last["time_limit"],
                              "spec": self.last["spec"], "qc": self.last["qc"], "planner": self.last["planner"],
                              "city_q": self.last.get("city_q")}
            self._invoke(self.graph_reroute, st)
            return run_id

    def _invoke(self, graph, st):
        try:
            if graph is not None:
                graph.invoke(st)
            else:
                run_plain(self, st)
        except Exception as e:  # never kill the server on a bad run
            traceback.print_exc()
            self.bus.publish("error", {"code": "internal", "message": f"{type(e).__name__}: {e}",
                                       "command": st.get("cmd")}, st.get("run_id"))
            self.status(st.get("run_id"), "idle", text="run failed")

    # ----------------------------------------------------------- stages
    def n_plan(self, st: AgentState) -> dict:
        rid = st["run_id"]
        self.status(rid, "plan", mode=st["mode"])
        try:
            pr = plan_cmd(st["cmd"])
        except Exception as e:
            self.bus.publish("error", {"code": getattr(e, "code", "bad_request"), "message": str(e),
                                       "command": st["cmd"]}, rid)
            return {"failed": True}
        spec, planner = pr.spec, pr.planner
        labels = ["using template"] if planner == "template" and st["cmd"].get("prompt") else []
        if st["mode"] == "proven-only" or self.floor is None:
            labels.append("proven-only")
        text = f"{spec.template} {spec.params}" + (f" ({pr.note})" if pr.note else "")
        self.status(rid, "plan", labels=labels, planner=planner,
                    mode=st["mode"] if self.floor else "proven-only", text=text)
        out = {"spec": spec, "planner": planner}
        if spec.template == "city":
            with self.twin_lock:
                self.bus.publish("city.layout", self.city.layout(), rid)
                cq = city_circuit(self.city, int(spec.params.get("p", 2)))
            out["city_q"] = cq
            out["qc"] = cq[0]
        return out

    def select_chip(self, st: AgentState, qc) -> dict:
        """Hardware analyst: pick the chip (first pass of a new run only). Returns {"error": ...} or {"chip_reason": ...}."""
        want = st["cmd"].get("chip") or "auto"
        rid = st["run_id"]
        with self.twin_lock:
            cur = self.twin.snapshot()
            edited = self.twin.edited()
        if want == "auto":
            sel = chips.choose(qc, cur, keep_current=edited)
        else:
            if want not in dict(chips.CATALOG):
                return {"error": {"code": "bad_request", "message": f"unknown chip {want!r}; use auto or one of "
                        + ", ".join(n for n, _ in chips.CATALOG)}}
            sel = chips.choose(qc, cur, keep_current=False)
            row = next(c for c in sel["candidates"] if c["chip"] == want)
            if not row["fits"]:
                return {"error": {"code": "too_big", "message": f"{row['label']} cannot run this circuit: {row['why']}."}}
            sel.update(chosen=want, label=row["label"], kept_current=False,
                       reason=f"Using {row['label']}, as requested (estimated success "
                              f"{100 * row['est_success']:.0f}%).")
        if sel["chosen"] is None:
            code = "too_big" if sel["needed_qubits"] > sel["max_qubits"] else "infeasible"
            return {"error": {"code": code, "message": sel["reason"]}}
        with self.twin_lock:
            switched = sel["chosen"] != self.twin.chip
            if switched:
                new = chips.snapshot(sel["chosen"])
                new["version"] = self.twin.version + 1
                self.twin = Twin(new)
                self.bus.log.put("twin", self.twin.state)
            snap = self.twin.snapshot()
        sel.update(mode=want, switched=switched, twin=snap,
                   router_floor="calibrated" if self.floor is not None and self.floor_trained_here()
                   else "proven-only")
        self.bus.publish("chip.selected", sel, rid)
        return {"chip_reason": sel["reason"]}

    def n_generate(self, st: AgentState) -> dict:
        rid = st["run_id"]
        self.status(rid, "generate")
        qc = st.get("qc") or build(st["spec"])
        chip_reason = st.get("chip_reason")
        if not st.get("reroute") and not st.get("refined"):
            sel = self.select_chip(st, qc)
            if "error" in sel:
                err = sel["error"]
                self.bus.publish("error", {**err, "command": st["cmd"]}, rid)
                return {"failed": True, "qc": qc, "final_labels": ["no chip"], "final_text": err["message"]}
            chip_reason = sel["chip_reason"]
        edges, snap = self.edges()
        gates = two_qubit_gates(qc)
        prob = RoutingProblem(qc.num_qubits, gates, self.twin.n_qubits, edges)
        rr = st.get("reroute")
        started = {
            "template": st["spec"].template, "params": st["spec"].params, "n_qubits": qc.num_qubits,
            "gates_2q": len(gates), "routers": ["certified", "lightsabre"], "twin_version": snap["version"],
            "mode": st["mode"] if self.floor is not None and self.floor_trained_here() else "proven-only",
            "chip": snap.get("chip"),
        }
        if st["cmd"].get("prompt"):
            started["prompt"] = st["cmd"]["prompt"]
        if st["spec"].template == "city":
            started["city_version"] = self.city.version
        if rr:
            started["reroute_of"] = self.last["run_id"]
            started["reason"] = rr["edit"]
        if not st.get("refined"):
            self.bus.publish("run.started", started, rid)
        if not prob.feasible():
            comps = [len(c) for c in prob.components() if len(c) > 1]
            msg = (f"This {qc.num_qubits}-qubit circuit cannot run: the working links split the chip into "
                   f"connected parts of sizes {sorted(comps, reverse=True)}. Restore a link to continue.")
            self.bus.publish("error", {"code": "infeasible", "message": msg, "command": st["cmd"]}, rid)
            return {"failed": True, "qc": qc, "prob": prob, "final_labels": ["chip split"], "final_text": msg}

        floor = self.floor_for(st["mode"])
        delta = floor.guarantee_delta if floor else None
        incumbent, warm = None, False
        # certified memory: proven bounds from larger link sets, plans from smaller ones
        hint = self.memory.lower_bound(qc.num_qubits, gates, edges)
        mem_plan = self.memory.best_plan(qc.num_qubits, gates, edges)
        if rr and self.last:
            old = self.last["result"]
            if replay_plan(prob, old.initial_layout, old.swaps) is not None:
                incumbent = (old.initial_layout, old.swaps)
            warm = True
        if mem_plan is not None and (incumbent is None or mem_plan[2] < len(incumbent[1])):
            incumbent = (mem_plan[0], mem_plan[1])
        t0 = time.perf_counter()

        def progress(p):
            self.bus.publish("route.progress", {"router": "certified", **p}, rid)

        res: RouteResult = solve(prob, floor_fn=floor, delta=delta, time_limit=st["time_limit"],
                                 incumbent=incumbent, lower_bound_hint=hint, progress_cb=progress)
        if not res.feasible:
            self.bus.publish("error", {"code": "no_plan", "message": res.note, "command": st["cmd"]}, rid)
            return {"failed": True, "final_text": res.note}
        tie = None
        if res.complete or res.proven_optimal:
            link_err = {(l["a"], l["b"]): l["cx_err"] for l in snap["links"] if l["up"]}
            gate_cx = [2 if inst.operation.name in ("cp", "rzz", "rxx", "ryy", "crz") else 1
                       for inst in Q.strip(qc).data if len(inst.qubits) == 2]
            fb = best_fidelity_plan(prob, res.cost, link_err, time_limit=0.3,
                                    incumbent=(res.initial_layout, res.swaps), gate_cx=gate_cx)
            if fb is not None:
                res.initial_layout, res.swaps = tuple(fb[0]), [tuple(e) for e in fb[1]]
                tie = {"objective": "fewest SWAPs, then highest success estimate", "complete": fb[3]}
        res.time_ms = (time.perf_counter() - t0) * 1000
        self.memory.record(qc.num_qubits, gates, edges, res.cost, res.proven_lower_bound,
                           res.initial_layout, res.swaps)
        routed = Q.build_routed(qc, self.twin.n_qubits, edges, res.initial_layout, res.swaps)
        m = Q.metrics(routed)
        self.bus.publish("route.done", {
            "router": "certified", "cost": res.cost, "proven_lower_bound": res.proven_lower_bound,
            "guarantee": res.certificate(), "initial_layout": list(res.initial_layout),
            "swaps": [list(e) for e in res.swaps], "final_layout": routed.final_wire[:qc.num_qubits],
            "cx": m["cx"], "depth": m["depth"], "nodes": res.nodes, "time_ms": round(res.time_ms, 1),
            "reroute": bool(rr), "previous_cost": self.last["result"].cost if rr and self.last else None,
            "warm": warm, "tie_break": tie,
            "memory": {"lower_bound": hint, "plan_reused": incumbent is not None and mem_plan is not None
                       and incumbent[1] == mem_plan[1], "entries": len(self.memory)},
        }, rid)
        baselines = []
        for name, level, label in (("lightsabre", 2, "LightSABRE (Qiskit default, level 2)"),
                                   ("qiskit-l3", 3, "Qiskit level 3 (Sabre, more trials)")):
            t1 = time.perf_counter()
            try:
                b = Q.lightsabre(qc, self.twin.n_qubits, edges, optimization_level=level)
                b.router = name
                bm = Q.metrics(b)
                self.bus.publish("baseline.done", {
                    "router": name, "label": label, "cost": b.swaps, "initial_layout": list(b.initial_l2p),
                    "swaps": [list(e) for e in b.swap_edges], "final_layout": b.final_wire[:qc.num_qubits],
                    "cx": bm["cx"], "depth": bm["depth"], "time_ms": round((time.perf_counter() - t1) * 1000, 1),
                }, rid)
                baselines.append(b)
            except Exception as e:
                self.bus.publish("error", {"code": "baseline_failed", "message": f"{label} failed: {e}",
                                           "command": None}, rid)
        sab = next((b for b in baselines if b.router == "lightsabre"), None)
        return {"qc": qc, "prob": prob, "result": res, "routed": routed, "sabre_routed": sab,
                "baselines": baselines, "chip_reason": chip_reason}

    def n_simulate(self, st: AgentState) -> dict:
        rid = st["run_id"]
        self.status(rid, "simulate")
        _, snap = self.edges()
        sims = {}
        for r in [st["routed"], *st.get("baselines", [])]:
            s = Q.simulate(st["qc"], r, snap)
            sims[r.router] = s
            self.bus.publish("sim.done", {k: s[k] for k in ("router", "fidelity", "state_fidelity", "success_estimate",
                                                            "parity", "shots", "method")}, rid)
        out = {"sims": sims}
        if st.get("city_q") is not None:
            _, g, b, probs = st["city_q"]
            with self.twin_lock:
                cs = city_strategy(self.city, g, b, probs, {k: v["counts"] for k, v in sims.items()})
            self.bus.publish("city.strategy", cs, rid)
            out["city_s"] = cs
        return out

    def n_analyze(self, st: AgentState) -> dict:
        rid = st["run_id"]
        self.status(rid, "analyze")
        edges, _ = self.edges()
        sims = st.get("sims") or {}
        for r in [st["routed"], *st.get("baselines", [])]:
            v = Q.verify(st["qc"], r, edges)
            sm = sims.get(r.router, {})
            par = sm.get("parity")
            self.bus.publish("verify.done", {
                "router": v["router"], "equivalent": v["equivalent"], "adjacency_ok": v["adjacency_ok"],
                "fidelity": sm.get("fidelity"), "state_fidelity": sm.get("state_fidelity"),
                "parity": par, "parity_ok": None if not par else abs(par["ideal"] - par["measured"]) < 0.1,
            }, rid)
        sab = st.get("sabre_routed")
        rr = st.get("reroute")
        rtext = None
        if rr:
            e = rr["edit"]
            tgt = e.get("target") or {}
            where = f"link {tgt.get('a')}-{tgt.get('b')}" if "a" in tgt else "the chip"
            what = {"cut_link": "was cut", "set_link_err": "changed its error rate",
                    "set_qubit_err": "changed a qubit's readout error", "restore": "was restored"}.get(e["op"], "changed")
            old = self.last["result"].cost
            new = st["result"].cost
            change = f"stayed at {new} SWAP{'s' if new != 1 else ''}" if old == new else f"went from {old} to {new} SWAPs"
            rtext = (f"After {where} {what}, the plan {change}, "
                     f"re-routed in {st['result'].time_ms:.0f} ms using the previous plan as a warm start.")
        sents = explain(st["prob"], st["result"], sab.swaps if sab else None, reroute=rtext)
        if st.get("chip_reason"):
            sents = [f"Chip: {st['chip_reason']}"] + sents
            if not self.floor_trained_here() and self.floor is not None:
                sents.append("The learned floor was trained on the 7-qubit H chip only, so this chip was searched "
                             "with proven floors (exact, no learned shortcut).")
        if st.get("city_s"):
            sents = explain_city(self.city, st["city_s"]) + sents
        self.bus.publish("explain.done", {"sentences": sents, "source": "trace"}, rid)
        return {}

    def n_refine(self, st: AgentState) -> dict:
        rid = st["run_id"]
        res = st.get("result")
        if st.get("reroute") and res is None:
            self.status(rid, "refine", text="fault detected: re-routing with a warm start")
            return {}
        if res is not None and not res.complete and st.get("refined", 0) == 0:
            self.status(rid, "refine", labels=["proven-only"],
                        text="search stopped at the time limit; searching again with proven floors only")
            return {"refined": 1, "mode": "proven-only", "time_limit": st["time_limit"] * 3}
        self.status(rid, "refine", text="nothing to refine")
        return {"refined": 2}

    def n_finish(self, st: AgentState) -> dict:
        if st.get("result") is not None and not st.get("failed"):
            self.last = {"run_id": st["run_id"], "cmd": st["cmd"], "spec": st["spec"], "qc": st["qc"],
                         "planner": st.get("planner"), "result": st["result"], "mode": st["mode"],
                         "time_limit": st["time_limit"], "city_q": st.get("city_q")}
        self.status(st["run_id"], "idle", labels=st.get("final_labels"), text=st.get("final_text"))
        return {}


# ----------------------------------------------------------------- graphs
def _after_refine(st):
    if st.get("failed"):
        return "finish"
    if st.get("refined") == 1 and st.get("mode") == "proven-only" and st.get("result") is not None \
            and not st["result"].complete:
        return "generate"
    return "finish"


def build_graphs(engine: Engine):
    try:
        from langgraph.graph import END, START, StateGraph
    except Exception:
        return None, None

    def ok(nxt):
        return lambda st: "finish" if st.get("failed") else nxt

    g = StateGraph(AgentState)
    for name in ("plan", "generate", "simulate", "analyze", "refine", "finish"):
        g.add_node(name, getattr(engine, f"n_{name}"))
    g.add_edge(START, "plan")
    g.add_conditional_edges("plan", ok("generate"), ["generate", "finish"])
    g.add_conditional_edges("generate", ok("simulate"), ["simulate", "finish"])
    g.add_edge("simulate", "analyze")
    g.add_edge("analyze", "refine")
    g.add_conditional_edges("refine", _after_refine, ["generate", "finish"])
    g.add_edge("finish", END)
    run_graph = g.compile()

    r = StateGraph(AgentState)
    for name in ("refine", "generate", "simulate", "analyze", "finish"):
        r.add_node(name, getattr(engine, f"n_{name}"))
    r.add_edge(START, "refine")
    r.add_edge("refine", "generate")
    r.add_conditional_edges("generate", ok("simulate"), ["simulate", "finish"])
    r.add_edge("simulate", "analyze")
    r.add_edge("analyze", "finish")
    r.add_edge("finish", END)
    return run_graph, r.compile()


def run_plain(engine: Engine, st: AgentState):
    """Fallback without LangGraph: same nodes, same order."""
    def step(fn):
        st.update(fn(st) or {})

    if st.get("reroute"):
        order = ["refine", "generate", "simulate", "analyze"]
    else:
        order = ["plan", "generate", "simulate", "analyze", "refine"]
    for name in order:
        step(getattr(engine, f"n_{name}"))
        if st.get("failed"):
            break
    if not st.get("reroute") and _after_refine(st) == "generate":
        for name in ("generate", "simulate", "analyze"):
            step(getattr(engine, f"n_{name}"))
            if st.get("failed"):
                break
    step(engine.n_finish)
