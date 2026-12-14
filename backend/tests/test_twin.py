import pytest

from qforge.twin import Twin, TwinError


@pytest.fixture
def tw():
    return Twin.from_fake("FakePerth")


def test_snapshot_shape(tw):
    s = tw.snapshot()
    assert s["twin_id"] == "h7" and len(s["qubits"]) == 7 and len(s["links"]) == 6
    assert {(l["a"], l["b"]) for l in s["links"]} == {(0, 1), (1, 2), (1, 3), (3, 5), (4, 5), (5, 6)}
    assert all(0 < l["cx_err"] < 0.1 and l["up"] for l in s["links"])


def test_cut_bumps_version_and_reports_parts(tw):
    p = tw.apply({"op": "cut_link", "target": {"a": 3, "b": 1}}, 1)
    assert p["version"] == 2 and tw.link(1, 3)["up"] is False
    assert sorted(map(len, p["components"])) == [3, 4] and p["split"]


def test_stale_version_is_rejected(tw):
    tw.apply({"op": "set_link_err", "target": {"a": 0, "b": 1}, "value": 0.05}, 1)
    with pytest.raises(TwinError) as e:
        tw.apply({"op": "cut_link", "target": {"a": 0, "b": 1}}, 1)
    assert e.value.code == "stale_version"


@pytest.mark.parametrize("edit,code", [
    ({"op": "cut_link", "target": {"a": 0, "b": 6}}, "unknown_link"),
    ({"op": "set_link_err", "target": {"a": 0, "b": 1}, "value": 2}, "bad_value"),
    ({"op": "explode", "target": {}}, "bad_op"),
    ({"op": "set_qubit_err", "target": {"q": 9}, "value": 0.1}, "bad_target"),
])
def test_bad_edits(tw, edit, code):
    with pytest.raises(TwinError) as e:
        tw.apply(edit, None)
    assert e.value.code == code
    assert tw.version == 1


def test_restore_link_and_all(tw):
    tw.apply({"op": "cut_link", "target": {"a": 5, "b": 6}}, None)
    tw.apply({"op": "set_link_err", "target": {"a": 0, "b": 1}, "value": 0.3}, None)
    p = tw.apply({"op": "restore", "target": {"a": 5, "b": 6}}, None)
    assert tw.link(5, 6)["up"] and p["kind"] == "topology_up"
    tw.apply({"op": "restore", "target": {}}, None)
    assert tw.link(0, 1)["cx_err"] < 0.05 and tw.version == 5
