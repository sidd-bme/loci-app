"""Agent profiles use one explicitly granted field and return neighbours, never vectors."""

import json

import pytest
from test_agent_zoo import binding, image_access, share
from test_cell_painting import bench as _bench
from test_cell_painting import painted as _painted
from test_cell_painting import profile as _profile
from test_research_agent_setup import interactive_request

from loci_engine import agent_actions, agent_zoo, zoo_specialists
from loci_engine.agent_sessions import agent_sessions_snapshot

bench, painted, profile = _bench, _painted, _profile


@pytest.fixture
def access(painted, tmp_path, monkeypatch):
    w, source, _, req = painted
    task = dict(source_id=source["id"], selection=w.selection(source["id"], {"c": 0}))
    grant = binding(agent_zoo.PAINTING) | {"declaration": "cell-painting"}
    request = image_access(task, grant)
    request["interactive"] = interactive_request(allow_image=True, channels=list(range(5)))
    monkeypatch.setattr(zoo_specialists, "status", lambda model: {"ready": True})
    return (w, task, request, tmp_path / "painting"), req | {"reference_label": 513}


def test_complete_grant_required(access):
    example, _ = access
    w, task, request, path = example
    request["interactive"]["channels"] = [0, 1, 2, 3]
    with pytest.raises(ValueError, match="five channels"):
        share((w, task, request, path))


def test_dna_measurement_permission_required(access):
    example, _ = access
    _, _, request, _ = example
    request["recipe"]["measurement_channels"] = [1]
    with pytest.raises(ValueError, match="DNA channel in measurement channels"):
        share(example)


def test_compact_neighbors(access, profile, monkeypatch):
    example, req = access
    agent, w, _, _ = share(example)

    def child(workbench, payload, operation):
        assert operation == "inspect_action"
        session = agent_sessions_snapshot(workbench.project)["sessions"][0]
        assert session["current_operation"] == agent_zoo.PAINT
        assert session["current_target"] == {"action_name": agent_zoo.PAINT}
        return agent_actions.inspect_action(agent, workbench, **payload)

    monkeypatch.setattr(agent.supervisor, "vision", child)
    try:
        op = agent_zoo.PAINT
        assert agent_zoo.approved_actions(agent.policy) == {agent_zoo.PAINTING: op}
        assert agent.validate_action(op, req)["authorized"]
        for invalid in (
            {"channel_indices": [0, 1, 2, 3, 4]},
            {"channel_indices": [0, 1, 2, 2, 4]},
            {"limit": 26},
            {"reference_label": 0},
            {"revision_hash": "0" * 64},
        ):
            with pytest.raises((PermissionError, ValueError)):
                agent.validate_action(op, req | invalid)
        assert not profile
        with pytest.raises((ValueError, PermissionError)):
            agent.inspect_action("/not/a/granted/operation", req)
        assert (
            agent_sessions_snapshot(w.project)["sessions"][0]["current_operation"]
            == "inspect_action"
        )
        out = agent.inspect_action(op, req)
        assert len(profile) == 1
        assert out["reference"]["label"] == 513
        assert [row["label"] for row in out["rows"]] == [31, 2**31 - 1]
        assert out["rows"][1]["cosine"] == pytest.approx(-1.0)
        assert '"features"' not in json.dumps(out)
        assert len(json.dumps(out)) < 1800
        assert agent.inspect_action(op, req | {"limit": 1})["rows"] == out["rows"][:1]
        with pytest.raises(ValueError, match="reference nucleus"):
            agent.inspect_action(op, req | {"reference_label": 123})
        assert len(profile) == 2
    finally:
        agent.close()
