import json

import httpx
import pytest

from qforge.planner import parse_llm_json, plan, template_plan


@pytest.mark.parametrize("prompt,template,n", [
    ("create a GHZ state for this chip", "ghz", 5),
    ("make a five qubit GHZ", "ghz", 5),
    ("7-qubit ghz chain", "ghz", 7),
    ("run QFT on 6 qubits", "qft", 6),
    ("qaoa max-cut 6 qubits", "qaoa", 6),
    ("Bernstein-Vazirani with secret 1011", "bv", 5),
    ("heisenberg spin chain 7 qubits 3 steps", "heisenberg", 7),
])
def test_prompts(prompt, template, n):
    s = template_plan(prompt)
    assert s.template == template and s.params.get("n", n) == n


def test_unknown_prompt_raises():
    with pytest.raises(ValueError):
        template_plan("bake me a cake")


def test_template_button_and_validation():
    pr = plan({"template": "ghz", "params": {"n": 5, "shape": "star"}})
    assert pr.planner == "template" and pr.spec.params["n"] == 5
    with pytest.raises(ValueError):
        plan({"template": "ghz", "params": {"n": 9}})


def fake_client(reply: str, kind: str):
    def handler(request: httpx.Request):
        body = json.loads(request.content)
        assert body["messages"][-1]["role"] == "user"
        if kind == "ollama":
            assert request.url.path == "/api/chat" and "format" in body
            return httpx.Response(200, json={"message": {"content": reply}})
        assert request.url.path.endswith("/chat/completions")
        assert request.headers.get("authorization") == "Bearer test-key"
        return httpx.Response(200, json={"choices": [{"message": {"content": reply}}]})
    return httpx.Client(transport=httpx.MockTransport(handler))


@pytest.mark.parametrize("kind", ["ollama", "openai"])
def test_llm_planner_used_when_configured(monkeypatch, kind):
    monkeypatch.setenv("QFORGE_LLM", kind)
    monkeypatch.setenv("QFORGE_LLM_API_KEY", "test-key")
    reply = '{"template": "qaoa", "params": {"n": 6, "graph": "random", "p": 2}}'
    pr = plan({"prompt": "solve max cut on a messy six node graph twice"}, client=fake_client(reply, kind))
    assert pr.planner == "llm" and pr.spec.template == "qaoa" and pr.spec.params == {"n": 6, "graph": "random", "p": 2}


@pytest.mark.parametrize("reply", [
    "not json", '{"template": "rm -rf", "params": {}}', '{"template": "ghz", "params": {"n": 12}}',
    '{"template": "bv", "params": {"secret": "10x"}}', '["ghz"]',
])
def test_bad_llm_output_falls_back_to_template(monkeypatch, reply):
    monkeypatch.setenv("QFORGE_LLM", "ollama")
    pr = plan({"prompt": "create a 5-qubit GHZ state"}, client=fake_client(reply, "ollama"))
    assert pr.planner == "template" and pr.spec.template == "ghz" and "unavailable" in pr.note


def test_offline_llm_falls_back(monkeypatch):
    monkeypatch.setenv("QFORGE_LLM", "ollama")
    monkeypatch.setenv("QFORGE_LLM_URL", "http://127.0.0.1:9")   # nothing listens here
    monkeypatch.setenv("QFORGE_LLM_TIMEOUT_S", "1")
    pr = plan({"prompt": "run QFT on 4 qubits"})
    assert pr.planner == "template" and pr.spec.params["n"] == 4


def test_llm_off_by_default(monkeypatch):
    monkeypatch.delenv("QFORGE_LLM", raising=False)
    monkeypatch.delenv("QFORGE_OLLAMA_URL", raising=False)
    pr = plan({"prompt": "make a ghz"})
    assert pr.planner == "template" and pr.note == ""


def test_parse_strips_unknown_keys_and_fixes_bv_size():
    s = parse_llm_json('```json\n{"template":"bv","params":{"secret":"101","evil":"x","n":7}}\n```')
    assert s.params == {"n": 4, "secret": "101"}
