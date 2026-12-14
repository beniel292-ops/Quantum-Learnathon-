import pytest

from qforge.planner import plan, template_plan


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
    spec, who = plan({"template": "ghz", "params": {"n": 5, "shape": "star"}})
    assert who == "template" and spec.params["n"] == 5
    with pytest.raises(ValueError):
        plan({"template": "ghz", "params": {"n": 9}})
