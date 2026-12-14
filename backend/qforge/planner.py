"""Plan stage: turn a cmd.run into a CircuitSpec.

Buttons (a `template`) never touch an LLM.  Free-text prompts go to an LLM only
when one is configured; whatever it returns is untrusted text, checked against
the template list and parameter ranges, and on any failure (not configured,
offline, timeout, bad JSON, out-of-range values) the offline template planner
answers instead.  The demo therefore never depends on the LLM.

Config (environment variables):
  QFORGE_LLM            off (default) | ollama | openai
  QFORGE_LLM_URL        ollama: http://localhost:11434 (default)
                        openai: any OpenAI-compatible base URL, e.g.
                                https://api.groq.com/openai/v1 (Groq free tier)
  QFORGE_LLM_MODEL      ollama default qwen2.5:3b; openai default llama-3.1-8b-instant
  QFORGE_LLM_API_KEY    only for openai-compatible endpoints
  QFORGE_LLM_TIMEOUT_S  default 8
"""
from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass

from .circuits import CircuitSpec, validate

WORDS = {"two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7}
LLM_TEMPLATES = ("ghz", "qft", "qaoa", "bv", "known_optimal", "heisenberg", "city")

SCHEMA = {
    "type": "object",
    "properties": {
        "template": {"type": "string", "enum": list(LLM_TEMPLATES)},
        "params": {
            "type": "object",
            "properties": {
                "n": {"type": "integer", "minimum": 2, "maximum": 7},
                "shape": {"type": "string", "enum": ["star", "chain"]},
                "steps": {"type": "integer", "minimum": 1, "maximum": 4},
                "graph": {"type": "string", "enum": ["ring", "random"]},
                "p": {"type": "integer", "minimum": 1, "maximum": 3},
                "secret": {"type": "string", "pattern": "^[01]{1,6}$"},
            },
        },
    },
    "required": ["template", "params"],
}

SYSTEM = (
    "You turn a request for a quantum circuit into JSON for a 7-qubit chip. Templates: "
    "ghz (entangled GHZ/cat state; shape star or chain), qft (quantum Fourier transform), "
    "qaoa (max-cut; graph ring or random; p layers), bv (Bernstein-Vazirani; secret bitstring of n-1 bits), "
    "heisenberg (spin chain time evolution; steps), known_optimal (the routing test circuit), "
    "city (where to put traffic lights in the 7-junction city twin; p layers 1-3, default 2). "
    "n is the number of qubits, 2 to 7. Reply with JSON only: "
    '{"template": "...", "params": {...}}. If the user gives no size, use n=5.'
)

ALLOWED = {
    "ghz": {"n", "shape"}, "qft": {"n"}, "qaoa": {"n", "graph", "p"}, "bv": {"n", "secret"},
    "heisenberg": {"n", "steps"}, "known_optimal": set(), "city": {"p"},
}


@dataclass
class PlanResult:
    spec: CircuitSpec
    planner: str          # "template" | "llm"
    note: str = ""        # why the template planner answered, when an LLM was configured


def template_plan(prompt: str) -> CircuitSpec:
    p = prompt.lower()
    for w, d in WORDS.items():
        p = re.sub(rf"\b{w}\b", str(d), p)
    m = re.search(r"(\d+)\s*-?\s*(?:qubits?|q\b)", p) or re.search(r"\bn\s*=\s*(\d+)", p)
    n = int(m.group(1)) if m else None
    if any(w in p for w in ("traffic", "city", "junction", "signal light", "police")):
        pm = re.search(r"\bp\s*=\s*(\d)", p)
        return CircuitSpec("city", {"p": int(pm.group(1)) if pm else 2})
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
        if sm:
            return CircuitSpec("bv", {"n": len(sm.group(1)) + 1, "secret": sm.group(1)})
        return CircuitSpec("bv", {"n": n or 5})
    if "heisenberg" in p or "spin chain" in p or "trotter" in p:
        sm = re.search(r"(\d+)\s*steps?", p)
        return CircuitSpec("heisenberg", {"n": n or 6, "steps": int(sm.group(1)) if sm else 2})
    if "known" in p or "triangle" in p or "test" in p:
        return CircuitSpec("known_optimal", {})
    if "random" in p:
        return CircuitSpec("random", {"n": n or 5, "m": 10, "seed": 1})
    raise ValueError("I could not match that request to a template. Try: GHZ, QFT, QAOA, "
                     "Bernstein-Vazirani, Heisenberg or the known-optimal test.")


# ------------------------------------------------------------------ LLM
def llm_config() -> dict | None:
    kind = os.environ.get("QFORGE_LLM", "").strip().lower()
    if not kind and os.environ.get("QFORGE_OLLAMA_URL"):   # older variable name
        kind = "ollama"
    if kind in ("", "off", "none", "0"):
        return None
    if kind not in ("ollama", "openai"):
        return None
    default_url = "http://localhost:11434" if kind == "ollama" else "https://api.groq.com/openai/v1"
    default_model = "qwen2.5:3b" if kind == "ollama" else "llama-3.1-8b-instant"
    return {
        "kind": kind,
        "url": (os.environ.get("QFORGE_LLM_URL") or os.environ.get("QFORGE_OLLAMA_URL") or default_url).rstrip("/"),
        "model": os.environ.get("QFORGE_LLM_MODEL") or os.environ.get("QFORGE_OLLAMA_MODEL") or default_model,
        "key": os.environ.get("QFORGE_LLM_API_KEY", ""),
        "timeout": float(os.environ.get("QFORGE_LLM_TIMEOUT_S", "8")),
    }


def parse_llm_json(text: str) -> CircuitSpec:
    """Strictly check untrusted LLM output and turn it into a valid spec."""
    text = text.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?|```$", "", text, flags=re.M).strip()
    data = json.loads(text)
    if not isinstance(data, dict):
        raise ValueError("LLM reply is not an object")
    t = data.get("template")
    if t not in ALLOWED:
        raise ValueError(f"LLM chose an unknown template {t!r}")
    raw = data.get("params") or {}
    if not isinstance(raw, dict):
        raise ValueError("params must be an object")
    params = {}
    for k in ALLOWED[t]:
        if k not in raw or raw[k] is None:
            continue
        v = raw[k]
        if k in ("n", "steps", "p"):
            v = int(v)
        elif k in ("shape", "graph", "secret"):
            v = str(v)
        params[k] = v
    if t == "bv" and "secret" in params:
        if not re.fullmatch(r"[01]{1,6}", params["secret"]):
            raise ValueError("bad secret")
        params["n"] = len(params["secret"]) + 1
    if t == "ghz" and params.get("shape") not in (None, "star", "chain"):
        raise ValueError("bad shape")
    if t == "qaoa" and params.get("graph") not in (None, "ring", "random"):
        raise ValueError("bad graph")
    if t == "heisenberg" and not 1 <= params.get("steps", 2) <= 4:
        raise ValueError("steps out of range")
    if t in ("qaoa", "city") and not 1 <= params.get("p", 1) <= 3:
        raise ValueError("p out of range")
    spec = CircuitSpec(t, params)
    validate(spec)          # qubit count fits the chip, template builds
    return spec


def llm_plan(prompt: str, cfg: dict, client=None) -> CircuitSpec:
    import httpx

    http = client or httpx
    if cfg["kind"] == "ollama":
        r = http.post(f"{cfg['url']}/api/chat", timeout=cfg["timeout"], json={
            "model": cfg["model"], "stream": False, "format": SCHEMA, "options": {"temperature": 0},
            "messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": prompt}]})
        r.raise_for_status()
        return parse_llm_json(r.json()["message"]["content"])
    headers = {"Authorization": f"Bearer {cfg['key']}"} if cfg["key"] else {}
    r = http.post(f"{cfg['url']}/chat/completions", timeout=cfg["timeout"], headers=headers, json={
        "model": cfg["model"], "temperature": 0, "response_format": {"type": "json_object"},
        "messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": prompt}]})
    r.raise_for_status()
    return parse_llm_json(r.json()["choices"][0]["message"]["content"])


def plan(cmd: dict, client=None) -> PlanResult:
    if cmd.get("template"):
        spec = CircuitSpec(cmd["template"], dict(cmd.get("params") or {}))
        validate(spec)
        return PlanResult(spec, "template")
    prompt = (cmd.get("prompt") or "").strip()
    if not prompt:
        raise ValueError("cmd.run needs a template or a prompt")
    if len(prompt) > 500:
        raise ValueError("prompt too long (500 characters max)")
    note = ""
    cfg = llm_config()
    if cfg:
        try:
            return PlanResult(llm_plan(prompt, cfg, client), "llm")
        except Exception as e:  # offline, timeout, bad output: fall back
            note = f"LLM planner unavailable ({type(e).__name__}); used the template planner"
    spec = template_plan(prompt)
    validate(spec)
    return PlanResult(spec, "template", note)
