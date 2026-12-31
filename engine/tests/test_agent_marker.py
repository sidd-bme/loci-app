"""The trusted agent pages one verified marker table without retaining raw images."""

import pytest
from test_agent_zoo import binding, image_access, share
from test_nimbus_score import _import, _request
from test_nimbus_score import bench as _bench
from test_nimbus_score import scene as _scene

from loci_engine import agent_actions, agent_zoo, nimbus_score, zoo_specialists
from loci_engine.agent_sessions import control_agent_session

bench = _bench
scene = _scene


@pytest.fixture
def marker(scene, tmp_path, monkeypatch):
    w, source, _, labels = scene
    record = _import(w, source, labels)
    mask = _request(record, 0)
    task = dict(source_id=source["id"], selection=w.selection(source["id"], {"c": 0}))
    grant = binding(agent_zoo.MARKER) | {"declaration": "single-field-multiplex"}
    ready = {"ready": True}
    monkeypatch.setattr(zoo_specialists, "status", lambda model: ready)
    a, _, _, receipt = share((w, task, image_access(task, grant), tmp_path / "marker"))
    calls = []

    def infer(workbench, request, *, authorized_revisions, check):
        check()
        assert request == mask
        assert authorized_revisions == {record["id"]: record["revision_hash"]}
        calls.append(request)
        return {
            **mask,
            "source_id": source["id"],
            "source_sha256": source["sha256"],
            "model_id": agent_zoo.MARKER,
            "model_sha256": grant["sha256"],
            "total": 2,
            "rows": [{"label": 39, "score": 0.75}, {"label": 2**31 - 1, "score": 0.25}],
        }

    def child(workbench, payload, operation):
        assert operation == "inspect_action"
        return agent_actions.inspect_action(a, workbench, **payload)

    monkeypatch.setattr(a.supervisor, "vision", child)
    monkeypatch.setattr(nimbus_score, "score_marker", infer)
    try:
        yield a, mask, ready, calls, w, receipt
    finally:
        a.close()


def test_marker_pages_recheck_access_and_keep_order(marker):
    a, mask, ready, calls, w, receipt = marker
    op = agent_zoo.SCORE
    assert agent_zoo.approved_actions(a.policy) == {agent_zoo.MARKER: op}
    for invalid in (
        {"limit": 101},
        {"limit": 0},
        {"offset": -1},
        {"single_field_dataset": 1},
        {"single_field_dataset": False},
        {"channel": 1},
        {"revision_hash": "b" * 64},
    ):
        with pytest.raises((ValueError, PermissionError)):
            a.validate_action(op, mask | invalid)
    assert a.validate_action(op, mask)["authorized"]
    assert not calls
    out = a.inspect_action(op, mask | {"limit": 1})
    assert out["score_range"] == [0.25, 0.75]
    assert out["rows"] == [{"label": 39, "score": 0.75}]
    assert out["next_offset"] == 1
    out["rows"][0]["score"] = 0
    assert a.inspect_action(op, mask)["rows"][0]["score"] == 0.75
    other = a.inspect_action(op, mask | {"offset": 1, "limit": 1})
    assert other["rows"] == [{"label": 2**31 - 1, "score": 0.25}]
    assert other["next_offset"] is None and len(calls) == 1
    ready["ready"] = False
    with pytest.raises(ValueError, match="Set up"):
        a.inspect_action(op, mask)
    ready["ready"] = True
    control_agent_session(w, {"action": "revoke_policy", "policy_sha256": receipt["policy_sha256"]})
    with pytest.raises((ValueError, PermissionError)):
        a.inspect_action(op, mask)
    assert len(calls) == 1


def test_marker_session_clears_and_excluded_mask_invalidates_next_page(marker):
    a, mask, _, calls, w, _ = marker
    a.inspect_action(agent_zoo.SCORE, mask)
    a.close()
    assert a._last_marker_scores is None
    a.inspect_action(agent_zoo.SCORE, mask)
    assert len(calls) == 2
    w.project.review(mask["result_id"], mask["revision_hash"], "excluded", reason="wrong mask")
    with pytest.raises((ValueError, PermissionError)):
        a.inspect_action(agent_zoo.SCORE, mask | {"offset": 1})
    assert len(calls) == 2
