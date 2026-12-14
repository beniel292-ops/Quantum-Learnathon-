from qforge.bus import EventLog
from qforge.circuits import CircuitSpec, build, two_qubit_gates
from qforge.memory import CertifiedMemory
from qforge.router.bnb import replay_plan, solve
from qforge.router.problem import RoutingProblem

H = [(0, 1), (1, 2), (1, 3), (3, 5), (4, 5), (5, 6)]


def test_bounds_flow_down_and_plans_flow_up(tmp_path):
    qc = build(CircuitSpec("qft", {"n": 5}))
    g = two_qubit_gates(qc)
    mem = CertifiedMemory(EventLog(str(tmp_path / "m.sqlite")))
    full = solve(RoutingProblem(5, g, 7, H))
    mem.record(5, g, H, full.cost, full.proven_lower_bound, full.initial_layout, full.swaps)
    cut = [e for e in H if e != (5, 6)]
    # bound found on the full chip is a valid bound on the cut chip
    assert mem.lower_bound(5, g, cut) == full.proven_lower_bound
    assert mem.best_plan(5, g, cut) is None            # full-chip plan may use the cut link
    cold = solve(RoutingProblem(5, g, 7, cut))
    assert cold.cost >= mem.lower_bound(5, g, cut)
    mem.record(5, g, cut, cold.cost, cold.proven_lower_bound, cold.initial_layout, cold.swaps)
    # a plan found on the smaller chip is valid after the link is restored
    lp, sw, c = mem.best_plan(5, g, H)
    assert replay_plan(RoutingProblem(5, g, 7, H), lp, sw) is not None
    # persisted
    mem2 = CertifiedMemory(mem.log)
    assert len(mem2) == 2 and mem2.lower_bound(5, g, cut) == cold.proven_lower_bound


def test_other_circuits_do_not_share_entries():
    mem = CertifiedMemory()
    g1 = two_qubit_gates(build(CircuitSpec("qft", {"n": 4})))
    g2 = two_qubit_gates(build(CircuitSpec("ghz", {"n": 4})))
    mem.record(4, g1, H, 2, 2, (0, 1, 2, 3), [(1, 2), (1, 3)])
    assert mem.lower_bound(4, g2, H) == 0 and mem.best_plan(4, g2, H) is None
