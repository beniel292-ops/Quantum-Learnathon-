"""Explanations built from the router's own trace (no LLM needed)."""
from __future__ import annotations

from .router.problem import RoutingProblem


def explain(prob: RoutingProblem, res, baseline_cost=None, gate_names=None, reroute=None) -> list[str]:
    out = []
    if not res.feasible:
        return [res.note or "No plan exists on the current chip."]
    l2p = res.initial_layout
    deg = [len({b if a == q else a for a, b in prob.gates if q in (a, b)}) for q in range(prob.n_logical)]
    hub = max(range(prob.n_logical), key=lambda q: deg[q])
    p = l2p[hub]
    out.append(f"Start: the busiest logical qubit, q{hub} ({deg[hub]} partners), is placed on physical qubit {p} "
               f"({len(prob.adj[p])} working links).")
    counts, _ = prob.closure(tuple([0] * prob.n_logical), l2p)
    ran0 = sum(counts) // 2
    if res.cost == 0:
        out.append(f"Every two-qubit gate already sits on a working link with this layout, so no SWAP is needed.")
    else:
        out.append(f"{ran0} of {len(prob.gates)} two-qubit gates can run before the first SWAP.")
    D = prob._dist_list
    for i, e in enumerate(res.swaps, 1):
        _, p2l = prob.useful_swaps(counts, l2p)
        qa, qb = p2l[e[0]], p2l[e[1]]
        moved = [f"q{q}" for q in (qa, qb) if q >= 0]
        l2p = prob.apply_swap(l2p, p2l, e)
        counts, ran = prob.closure(counts, l2p)
        if ran:
            pairs = ", ".join(f"q{prob.gates[g][0]}-q{prob.gates[g][1]}" for g in ran[:3])
            more = f" and {len(ran) - 3} more" if len(ran) > 3 else ""
            out.append(f"SWAP {i} on link {e[0]}-{e[1]} moves {' and '.join(moved)} so gates {pairs}{more} "
                       f"become neighbours and run.")
        else:
            out.append(f"SWAP {i} on link {e[0]}-{e[1]} moves {' and '.join(moved)} one step closer to its next partner.")
    g = res.certificate()
    if g["mode"] == "proven":
        out.append(f"Certificate: no plan with fewer than {res.cost} SWAP{'s' if res.cost != 1 else ''} exists "
                   f"(proven by the search).")
    elif g["mode"] == "calibrated":
        out.append(f"Certificate: optimal with at least {100 * (1 - res.delta):.0f}% confidence "
                   f"(calibrated learned floor); proven lower bound {res.proven_lower_bound}.")
    else:
        out.append(f"The time limit ended the search: best plan {res.cost} SWAPs, "
                   f"proven lower bound {res.proven_lower_bound}.")
    if baseline_cost is not None:
        d = baseline_cost - res.cost
        if d > 0:
            out.append(f"LightSABRE used {baseline_cost} SWAPs; this plan saves {d} SWAP{'s' if d > 1 else ''} "
                       f"({3 * d} CX gates).")
        elif d == 0:
            out.append(f"LightSABRE also used {baseline_cost} SWAP{'s' if baseline_cost != 1 else ''}, so it found an optimal plan here too.")
        else:
            out.append(f"LightSABRE used {baseline_cost} SWAPs, fewer than this plan, because the search stopped early.")
    if reroute:
        out.insert(0, reroute)
    return out
