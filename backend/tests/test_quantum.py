import pytest

from qforge import quantum as Q
from qforge.circuits import CircuitSpec, build, two_qubit_gates
from qforge.router.bnb import solve
from qforge.router.problem import RoutingProblem
from qforge.twin import Twin

H = [(0, 1), (1, 2), (1, 3), (3, 5), (4, 5), (5, 6)]
SPECS = [CircuitSpec("ghz", {"n": 5}), CircuitSpec("qft", {"n": 5}), CircuitSpec("bv", {"n": 6}),
         CircuitSpec("qaoa", {"n": 6, "graph": "random", "seed": 3}), CircuitSpec("heisenberg", {"n": 6, "steps": 1}),
         CircuitSpec("known_optimal")]


@pytest.mark.parametrize("spec", SPECS, ids=lambda s: s.template)
@pytest.mark.parametrize("edges", [H, [e for e in H if e != (0, 1)]], ids=["intact", "cut01"])
def test_both_routers_are_exactly_equivalent(spec, edges):
    qc = build(spec)
    r = solve(RoutingProblem(qc.num_qubits, two_qubit_gates(qc), 7, edges))
    ours = Q.build_routed(qc, 7, edges, r.initial_layout, r.swaps)
    v = Q.verify(qc, ours, edges)
    assert v["equivalent"] and v["adjacency_ok"]
    sab = Q.lightsabre(qc, 7, edges)
    v = Q.verify(qc, sab, edges)
    assert v["equivalent"] and v["adjacency_ok"]
    assert r.cost <= sab.swaps  # exact optimum can never lose to the heuristic


def test_verifier_catches_a_wrong_circuit():
    qc = build(CircuitSpec("ghz", {"n": 4}))
    r = solve(RoutingProblem(4, two_qubit_gates(qc), 7, H))
    routed = Q.build_routed(qc, 7, H, r.initial_layout, r.swaps)
    routed.circuit.x(routed.initial_l2p[0])  # sabotage
    assert not Q.verify(qc, routed, H)["equivalent"]


def test_simulation_and_success_estimate_track_noise():
    tw = Twin.from_fake()
    qc = build(CircuitSpec("ghz", {"n": 5}))
    r = solve(RoutingProblem(5, two_qubit_gates(qc), 7, H))
    routed = Q.build_routed(qc, 7, H, r.initial_layout, r.swaps)
    a = Q.simulate(qc, routed, tw.state)
    assert 0.5 < a["fidelity"] <= 1 and 0 < a["success_estimate"] < 1
    for l in tw.state["links"]:
        l["cx_err"] = 0.08
    b = Q.simulate(qc, routed, tw.state)
    assert b["success_estimate"] < a["success_estimate"] and b["fidelity"] < a["fidelity"]
