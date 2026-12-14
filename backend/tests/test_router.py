import random
from collections import deque
from itertools import permutations

import pytest

from qforge.circuits import CircuitSpec, build, two_qubit_gates
from qforge.router.bnb import best_fidelity_plan, greedy_route, replay_plan, solve
from qforge.router.problem import RoutingProblem

H = [(0, 1), (1, 2), (1, 3), (3, 5), (4, 5), (5, 6)]


def bfs_optimum(prob):
    """Independent ground truth: breadth-first search over (counts, layout)."""
    zero = tuple([0] * prob.n_logical)
    frontier = []
    seen = set()
    for l2p in permutations(range(prob.n_phys), prob.n_logical):
        c, _ = prob.closure(zero, l2p)
        if prob.is_done(c):
            return 0
        if (c, l2p) not in seen:
            seen.add((c, l2p))
            frontier.append((c, l2p))
    d = 0
    while frontier:
        d += 1
        nxt = []
        for c, l2p in frontier:
            cand, p2l = prob.useful_swaps(c, l2p)
            for e in cand:
                nl = prob.apply_swap(l2p, p2l, e)
                nc, _ = prob.closure(c, nl)
                if prob.is_done(nc):
                    return d
                if (nc, nl) not in seen:
                    seen.add((nc, nl))
                    nxt.append((nc, nl))
        frontier = nxt
    return None


def test_known_optimal_triangle_is_one_swap():
    qc = build(CircuitSpec("known_optimal"))
    r = solve(RoutingProblem(3, two_qubit_gates(qc), 7, H))
    assert r.cost == 1 and r.proven_optimal and r.certificate()["mode"] == "proven"


@pytest.mark.parametrize("seed", range(25))
def test_exact_matches_bfs_on_random_small_instances(seed):
    rng = random.Random(seed)
    n = rng.randint(3, 4)
    gates = []
    for _ in range(rng.randint(3, 7)):
        a, b = rng.sample(range(n), 2)
        gates.append((a, b))
    edges = list(H)
    if seed % 3 == 0:
        edges.remove((5, 6))
    prob = RoutingProblem(n, gates, 7, edges)
    r = solve(prob, time_limit=30)
    assert r.complete and r.proven_optimal
    assert r.cost == bfs_optimum(RoutingProblem(n, gates, 7, edges))
    assert replay_plan(prob, r.initial_layout, r.swaps) is not None


def test_proven_floor_is_admissible_along_optimal_route():
    qc = build(CircuitSpec("qft", {"n": 5}))
    prob = RoutingProblem(5, two_qubit_gates(qc), 7, H)
    r = solve(prob)
    for k, (c, l2p) in enumerate(r.best_route):
        assert prob.proven_floor(c, l2p) <= r.cost - k


def test_greedy_always_returns_valid_plan():
    qc = build(CircuitSpec("qft", {"n": 6}))
    prob = RoutingProblem(6, two_qubit_gates(qc), 7, H)
    sw = greedy_route(prob, (0, 1, 2, 3, 4, 5))
    assert sw is not None and replay_plan(prob, (0, 1, 2, 3, 4, 5), sw) is not None


def test_split_chip_is_reported_infeasible():
    qc = build(CircuitSpec("ghz", {"n": 5}))
    edges = [e for e in H if e != (1, 3)]
    r = solve(RoutingProblem(5, two_qubit_gates(qc), 7, edges))
    assert not r.feasible and "connected" in r.note


def test_warm_start_with_matching_lower_bound_needs_no_search():
    qc = build(CircuitSpec("qft", {"n": 5}))
    g = two_qubit_gates(qc)
    base = solve(RoutingProblem(5, g, 7, H))
    edges = [e for e in H if e != (5, 6)]
    cold = solve(RoutingProblem(5, g, 7, edges))
    warm = solve(RoutingProblem(5, g, 7, edges), incumbent=(base.initial_layout, base.swaps),
                 lower_bound_hint=base.proven_lower_bound)
    assert warm.cost == cold.cost and warm.proven_optimal


def test_fidelity_tie_break_keeps_swap_count_and_avoids_bad_link():
    qc = build(CircuitSpec("ghz", {"n": 4}))
    g = two_qubit_gates(qc)
    prob = RoutingProblem(4, g, 7, H)
    r = solve(prob)
    err = {e: 0.01 for e in H}
    err[(1, 3)] = 0.5
    fb = best_fidelity_plan(prob, r.cost, err, time_limit=2.0)
    assert fb is not None and len(fb[1]) == r.cost
    states = replay_plan(prob, fb[0], fb[1])
    assert states is not None
    # the GHZ-4 star fits on 3-5-4-6 or 1-0-2-3 without touching link 1-3
    used = set()
    for e in fb[1]:
        used.add(tuple(sorted(e)))
    l2p = fb[0]
    assert (1, 3) not in used
    assert not ({l2p[0], l2p[1]} == {1, 3})


def test_calibrated_mode_finds_optimum_on_demo_circuits():
    from pathlib import Path

    from qforge.router.learned import LearnedFloor

    d = Path(__file__).resolve().parents[1] / "models"
    if not (d / "floor_model.py").exists():
        pytest.skip("no trained model")
    lf = LearnedFloor.load(d, "per_depth")
    for spec in (CircuitSpec("qft", {"n": 6}), CircuitSpec("heisenberg", {"n": 7, "steps": 2}),
                 CircuitSpec("ghz", {"n": 7})):
        qc = build(spec)
        g = two_qubit_gates(qc)
        p = solve(RoutingProblem(qc.num_qubits, g, 7, H), time_limit=60)
        lf.reset()
        c = solve(RoutingProblem(qc.num_qubits, g, 7, H), floor_fn=lf, delta=0.05, time_limit=60)
        assert c.cost == p.cost
        assert c.proven_lower_bound <= c.cost
        assert c.nodes <= p.nodes
