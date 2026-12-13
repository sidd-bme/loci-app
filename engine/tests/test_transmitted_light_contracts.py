"""Synthetic wire, approval and result fixtures without transmitted-light execution."""

import copy
import hashlib
from dataclasses import replace

import numpy as np
import pytest
from jsonschema import Draft202012Validator
from test_agent_policy import make_study
from test_agent_sessions import session_fixture
from test_workflow_graph import graph

from loci_engine.agent_actions import (
    _schema_check,
    authorize_action,
    check_transmitted_light_request,
)
from loci_engine.agent_sessions import (
    AgentSessionApprovalError,
    _extract_binding,
    check_or_await_approval,
    control_agent_session,
    start_session,
)
from loci_engine.remote_compute import RemoteRecipeTask
from loci_engine.research_action_registry import REQUESTS
from loci_engine.research_mcp import PolicyAgent
from loci_engine.research_project import canonical_json
from loci_engine.research_recipe_guide import recipe_guide
from loci_engine.workbench import runtime_record
from loci_engine.workflow_graph import GRAPH_RECIPE_SCHEMA, _schema, validate_definition


def proposal(source_id="a" * 32):
    return {
        "source_id": source_id,
        "selection": {
            "x": 3,
            "y": 4,
            "width": 16,
            "height": 16,
            "z": 0,
            "t": 0,
            "c": 0,
            "level": 0,
        },
        "recipe": {
            "segmentation": {
                "method": "transmitted_light",
                "modality": "phase_contrast",
                "polarity": "bright",
                "diameter_px": 6,
                "sensitivity": -1,
                "exclude_border": True,
                "add_seeds": [[i % 16, i // 16] for i in range(128)],
                "remove_seeds": [[i % 16, i // 16 + 8] for i in range(128)],
            },
            "measurement_channels": [0],
            "working_bytes": 16 * 1024**2,
            "steps": [],
            "gates": [],
        },
    }


def test_guide_and_native_validators_agree_on_variant_and_legacy_examples():
    guide = recipe_guide(experimental=True)
    assert guide["experimental_guidance"]["parameters"] == ["threshold", "min_size"]
    schema = guide["request_schema"]
    assert schema == REQUESTS["run_recipe"]
    Draft202012Validator.check_schema(schema)
    validator = Draft202012Validator(schema)
    variants = schema["properties"]["recipe"]["properties"]["segmentation"]["anyOf"]
    variant = next(item for item in variants if "examples" in item)
    sample = proposal()
    sample["recipe"]["segmentation"] = variant["examples"][0]
    upper = proposal()
    upper["recipe"]["segmentation"].update(diameter_px=256, sensitivity=1)
    for request in [sample, upper, proposal(), *(ex["request"] for ex in guide["examples"])]:
        validator.validate(request)
        _schema_check(request, schema)
        _schema(request, schema)
    for field in variant["required"]:
        request = proposal()
        del request["recipe"]["segmentation"][field]
        assert not validator.is_valid(request)
        with pytest.raises(ValueError):
            _schema_check(request, schema)


@pytest.mark.parametrize(
    "change",
    [
        {"threshold": 1},
        {"modality": "/private/file"},
        {"polarity": "auto"},
        {"diameter_px": 5.9},
        {"diameter_px": 257},
        {"sensitivity": True},
        {"sensitivity": 1.1},
        {"exclude_border": 0},
        {"add_seeds": [[1, 2, 3]]},
        {"remove_seeds": [[1]]},
        {"add_seeds": [[1, 2], [1, 2]]},
        {"add_seeds": [[False, 0]]},
        {"remove_seeds": [[0, -1]]},
        {"add_seeds": [[0.5, 1]]},
        {"remove_seeds": [[i, 1] for i in range(129)]},
    ],
)
def test_invalid_variants_are_not_discoverable_as_valid_requests(change):
    request = proposal()
    request["recipe"]["segmentation"].update(change)
    schema = REQUESTS["run_recipe"]
    assert not Draft202012Validator(schema).is_valid(request)
    for check in (_schema_check, _schema):
        with pytest.raises(ValueError):
            check(request, schema)


def test_unsupported_routes_and_forged_approval_inputs(tmp_path):
    request = proposal()
    assert not Draft202012Validator(GRAPH_RECIPE_SCHEMA).is_valid(request["recipe"])
    for example in recipe_guide()["examples"]:
        Draft202012Validator(GRAPH_RECIPE_SCHEMA).validate(example["request"]["recipe"])
    definition = graph()
    definition["nodes"][1]["settings"]["recipe"] = request["recipe"]
    with pytest.raises(ValueError, match="transmitted-light"):
        validate_definition(definition)
    with pytest.raises(ValueError, match="unsupported"):
        RemoteRecipeTask("b" * 32, **request).validate()
    wb, source, _ = make_study(tmp_path)
    try:
        for change in (
            {"method": str(tmp_path)},
            {"modality": str(tmp_path)},
            {"sensitivity": float("nan")},
            {"add_seeds": [[0, 16]]},
            {"remove_seeds": [[16, 0]]},
            {"remove_seeds": [[0, 0]]},
            {"exclude_border": 1},
            {"threshold": "otsu"},
            {"diameter_px": 10**500},
        ):
            request = proposal(source["id"])
            request["recipe"]["segmentation"].update(change)
            with pytest.raises(ValueError):
                _extract_binding(wb, "preview_recipe", request)
        for key, value in (("level", 1), ("z_stop", 1)):
            request = proposal()
            request["selection"][key] = value
            with pytest.raises(ValueError):
                check_transmitted_light_request(request)
        for key, value in (
            ("steps", [{"op": "gaussian", "sigma": 1}]),
            ("measurement_channels", list(range(17))),
            ("references", {"flatfield": {}}),
            ("gates", [{"name": "g", "channel": "a", "threshold": 0, "control": "c"}]),
        ):
            request = proposal()
            request["recipe"][key] = value
            with pytest.raises(ValueError):
                check_transmitted_light_request(request)
    finally:
        wb.close()


def test_structurally_valid_request_does_not_grant_execution(tmp_path, monkeypatch):
    policy, wb, _, _, original, *_ = session_fixture(tmp_path)
    request = proposal(original["source_id"])

    # Isolate the existing authorization checks after successful native preflight.
    def normalized(body):
        digest = hashlib.sha256(canonical_json(body["recipe"]).encode()).hexdigest()
        return {**body, "recipe_sha256": digest}

    monkeypatch.setattr(wb, "validate_recipe", normalized)
    try:
        agent = PolicyAgent(policy)
        assert authorize_action(agent, wb, "run_recipe", request, mode="task") == request
        for restricted in (
            replace(policy, disclosures=policy.disclosures - {"measurements"}),
            replace(policy, memory_bytes=1024**2),
            replace(policy, runtimes=()),
        ):
            with pytest.raises(PermissionError):
                authorize_action(PolicyAgent(restricted), wb, "run_recipe", request, mode="task")
        outside = copy.deepcopy(request)
        outside["recipe"]["measurement_channels"] = [1]
        with pytest.raises(PermissionError, match="channels"):
            authorize_action(agent, wb, "run_recipe", outside, mode="task")
        pinned = PolicyAgent(replace(policy, actions=frozenset()))
        for purpose in ("preview", "run"):
            with pytest.raises(PermissionError, match="exact approved"):
                pinned._validate(wb, request, purpose)
        assert not wb.project.list_jobs()
    finally:
        wb.close()


def test_approval_binds_exact_edits_and_rejects_forged_display(tmp_path):
    policy, wb, _, _, original, *_ = session_fixture(tmp_path, permission_mode="ask_approval")
    session = start_session(wb.project, policy)
    agent = PolicyAgent(policy, session_id=session["session_id"], approval_wait_seconds=0)
    request = proposal(original["source_id"])
    try:
        action = {"operation": "run_recipe", "request": request}
        binding = _extract_binding(wb, "submit_action", action)
        summary = binding["parameters_summary"]
        assert summary == _extract_binding(wb, "preview_recipe", request)["parameters_summary"]
        assert summary["segmentation"]["add_seeds_count"] == 128
        assert summary["segmentation"]["remove_seeds_count"] == 128
        assert len(canonical_json(summary)) < 600
        assert "phase contrast" in binding["summary"]
        assert "seeds +128 / −128" in binding["summary"]
        with pytest.raises(AgentSessionApprovalError, match="requires human approval"):
            check_or_await_approval(agent, wb, "submit_recipe", request)
        approval = wb.snapshot()["agent_sessions"]["approvals"][0]
        control_agent_session(wb, {"action": "approve_request", "approval_id": approval["id"]})
        other = copy.deepcopy(request)
        segment = other["recipe"]["segmentation"]
        segment["add_seeds"][0], segment["remove_seeds"][0] = (
            segment["remove_seeds"][0],
            segment["add_seeds"][0],
        )
        with pytest.raises(AgentSessionApprovalError, match="requires human approval"):
            check_or_await_approval(agent, wb, "submit_recipe", other)
        records = wb.snapshot()["agent_sessions"]["approvals"]
        assert len({r["parameters_summary"]["seed_edits_sha256"] for r in records}) == 2
        assert len({r["request_hash"] for r in records}) == 2
        assert check_or_await_approval(agent, wb, "submit_recipe", request)["state"] == "consumed"
        with wb.project.connection() as connection:
            connection.execute(
                "UPDATE metadata SET value=json_set(value, "
                "'$.parameters_summary.segmentation.sensitivity', 0) "
                "WHERE key LIKE 'agent-approval:%' AND json_extract(value, '$.state')='pending'"
            )
        with pytest.raises(AgentSessionApprovalError, match="parameters changed"):
            check_or_await_approval(agent, wb, "submit_recipe", other)
        assert not wb.project.list_jobs()
    finally:
        wb.close()


def test_persisted_result_displays_only_known_fields_and_preserves_local_replay(
    tmp_path, monkeypatch
):
    wb, source, _ = make_study(tmp_path)
    request = proposal(source["id"])
    recipe = request["recipe"]
    image, geometry, selection = wb.load_scalar(source["id"], request["selection"])
    record = {
        **recipe["segmentation"],
        "algorithm_version": "loci.transmitted-light/v1",
        "count": 0,
        "diagnostics": {"path": str(tmp_path)},
    }

    def describe(**change):
        result = wb.project.save_result(
            source_id=source["id"],
            kind="segmentation",
            arrays={"image": image, "labels": np.zeros_like(image, dtype=np.uint32)},
            provenance={
                "selection": selection,
                "geometry": geometry.to_dict(),
                "recipe": recipe,
                "recipe_sha256": hashlib.sha256(canonical_json(recipe).encode()).hexdigest(),
                "segmentation": {**record, **change},
                "processing": [],
                "measurements": [],
                "runtime": runtime_record(),
            },
        )
        return wb.execute(
            "describe_result", {"result_id": result["id"], "revision_hash": result["revision_hash"]}
        )

    try:
        monkeypatch.setattr(wb, "validate_recipe", lambda *_: pytest.fail("ran preflight"))
        monkeypatch.setattr(wb, "load_scalar", lambda *_: pytest.fail("read pixels"))
        ctx = describe()
        assert ctx["method_label"] == "Transmitted-light segmentation"
        fields = {field["name"]: field["value"] for field in ctx["settings"]}
        for key in (
            "algorithm_version",
            "count",
            "modality",
            "diameter_px",
            "sensitivity",
            "exclude_border",
            "polarity",
        ):
            assert fields[key] == record[key]
        assert fields["add_seeds_count"] == fields["remove_seeds_count"] == 128
        assert str(tmp_path) not in canonical_json(ctx)
        assert ctx["replay"]["request"] == request
        assert ctx["cli_recipe"]["status"] == "unsupported"
        for forged in (
            {"modality": "brightfield"},
            {"algorithm_version": str(tmp_path)},
            {"add_seeds": [[True, 0]]},
            {"count": False},
        ):
            with pytest.raises(ValueError) as exc:
                describe(**forged)
            assert str(tmp_path) not in str(exc.value)
        recipe["segmentation"]["extra"] = str(tmp_path)
        with pytest.raises(ValueError) as exc:
            describe()
        assert str(tmp_path) not in str(exc.value)
    finally:
        wb.close()
