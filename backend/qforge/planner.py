"""Plan stage: turn a cmd.run into a CircuitSpec.

The template planner (buttons and simple text) always works offline.  An LLM
planner is optional: set QFORGE_OLLAMA_URL (e.g. http://localhost:11434) and
QFORGE_OLLAMA_MODEL to use a local model; anything it returns is validated
against the templates, and on any failure we fall back to the template planner.
"""
from __future__ import annotations

import json
import os
import re

from .circuits import TEMPLATES, CircuitSpec, validate

WORDS = {"two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7}


def template_plan(prompt: str) -> CircuitSpec:
    p = prompt.lower()
    for w, d in WORDS.items():
        p = re.sub(rf"\b{w}\b", str(d), p)
    m = re.search(r"(\d+)\s*-?\s*(?:qubits?|q\b)", p) or re.search(r"\bn\s*=\s*(\d+)", p)
    n = int(m.group(1)) if m else None
    if "ghz" in p or "entangle" in p or "cat state" in p:
        shape = "chain" if ("chain" in p or "line" in p or "linear" in p) else "star"
        return CircuitSpec("ghz", {"n": n or 5, "shape": shape})
    if "qft" in p or "fourier" in p:
        return CircuitSpec("qft", {"n": n or 5})
    if "qaoa" in p or "max-cut" in p or "maxcut" in p:
        graph = "random" if "random" in p else "ring"
        pm = re.search(r"\bp\s*=\s*(\d)", p)
        return CircuitSpec("qaoa", {"n": n or 5, "graph": graph, "p": int(pm.group(1)) if pm else 1})
    if "bernstein" in p or "vazirani" in p or re.search(r"\bbv\b", p):
        sm = re.search(r"secret\s*=?\s*([01]+)", p)
        return CircuitSpec("bv", {"n": n or 5, **({"secret": sm.group(1)} if sm else {})})
    if "heisenberg" in p or "spin chain" in p or "trotter" in p:
        sm = re.search(r"(\d+)\s*steps?", p)
        return CircuitSpec("heisenberg", {"n": n or 6, "steps": int(sm.group(1)) if sm else 2})
    if "known" in p or "triangle" in p or "test" in p:
        return CircuitSpec("known_optimal", {})
    if "random" in p:
        return CircuitSpec("random", {"n": n or 5, "m": 10, "seed": 1})
    raise ValueError("I could not match that request to a template. Try: GHZ, QFT, QAOA, "
                     "Bernstein-Vazirani, Heisenberg or the known-optimal test.")


def llm_plan(prompt: str):
    url = os.environ.get("QFORGE_OLLAMA_URL")
    if not url:
        return None
    try:
        import httpx

        model = os.environ.get("QFORGE_OLLAMA_MODEL", "qwen2.5:3b")
        instr = (
            "Map the request to one quantum circuit template. Reply with JSON only: "
            '{"template": one of ' + json.dumps(list(TEMPLATES)) +
            ', "params": {"n": qubits 2-7, plus "shape" (star|chain) for ghz, "steps" for heisenberg, '
            '"graph" (ring|random) and "p" for qaoa, "secret" bitstring for bv}}. Request: ' + prompt
        )
        r = httpx.post(f"{url}/api/generate", json={"model": model, "prompt": instr, "format": "json",
                                                     "stream": False}, timeout=8.0)
        data = json.loads(r.json()["response"])
        spec = CircuitSpec(data["template"], dict(data.get("params") or {}))
        validate(spec)
        return spec
    except Exception:
        return None


def plan(cmd: dict) -> tuple[CircuitSpec, str]:
    """Returns (spec, planner) where planner is 'template' or 'llm'."""
    if cmd.get("template"):
        spec = CircuitSpec(cmd["template"], dict(cmd.get("params") or {}))
        validate(spec)
        return spec, "template"
    prompt = (cmd.get("prompt") or "").strip()
    if not prompt:
        raise ValueError("cmd.run needs a template or a prompt")
    spec = llm_plan(prompt)
    if spec is not None:
        return spec, "llm"
    spec = template_plan(prompt)
    validate(spec)
    return spec, "template"
