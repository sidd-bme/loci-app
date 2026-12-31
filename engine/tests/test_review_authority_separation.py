"""Regression tests for C-04 (human approval vs delegated agent triage) and C-15."""

from __future__ import annotations

import json

import pytest
from test_agent_review import decision, setup

from loci_engine import experiment_intensity
from loci_engine.agent_policy import load_policy, write_policy
from loci_engine.research_data_export import plan_export
from loci_engine.research_export import export_research_result
from loci_engine.research_mcp import PolicyAgent
from loci_engine.research_review import is_agent_reviewed, is_human_reviewed


def test_provisional_summary_preserves_pending_agent_event_without_promoting_it(tmp_path):
    agent, workbench, result, *_ = setup(tmp_path)
    workbench.execute(
        "sample",
        {
            "id": result["source_id"],
            "data": {
                "study": workbench.snapshot()["project"]["title"],
                "sample": "S",
                "condition": "A",
            },
        },
    )
    receipt = agent.review_result(decision(result, disposition="pending"))["review"]
    request = {"result_ids": [result["id"]]}
    with pytest.raises(ValueError, match="reviewed or explicitly excluded"):
        workbench.execute("study_summary", request)
    summary = workbench.execute("study_summary", {**request, "purpose": "provisional"})
    assert summary["record_audit"][0]["review"] == receipt
    assert summary["summaries"][0]["n_biological_replicates"] == 0
    assert workbench.project.review_state(result["id"]) == receipt


def test_agent_triage_blocked_from_default_human_exports_and_pooling_but_allowed_when_delegated(
    tmp_path,
):
    agent, workbench, result, path, request, spec, root = setup(tmp_path)
    source = workbench.project.source(result["source_id"])
    workbench.execute(
        "sample",
        {
            "id": source["id"],
            "data": {
                "study": workbench.snapshot()["project"]["title"],
                "sample": "S1",
                "condition": "ctrl",
                "biological_replicate": "R1",
                "plate": None,
                "well": None,
            },
            "expected_revision": 0,
        },
    )

    # Delegated agent records triage review on this revision.
    receipt = agent.review_result(decision(result))["review"]
    assert is_agent_reviewed(receipt)
    assert not is_human_reviewed(receipt)
    with pytest.raises(ValueError, match="Human researcher signoff"):
        workbench.execute("study_summary", {"result_ids": [result["id"]]})

    with pytest.raises(ValueError, match="Human researcher signoff"):
        workbench.execute("study_summary", {"result_ids": [result["id"]], "purpose": "provisional"})

    # 1. Default standard single-result export MUST reject agent-triaged revision.
    with pytest.raises(ValueError, match="human researcher signoff"):
        export_research_result(
            workbench.project,
            result["id"],
            result["revision_hash"],
            tmp_path / "human-export-blocked",
        )
    assert not (tmp_path / "human-export-blocked").exists()

    # 2. Reviewed data export package MUST reject agent-triaged revision; exploratory allows it
    #    and labels review_actor="agent".
    binding = {
        "result_id": result["id"],
        "revision_hash": result["revision_hash"],
        "source_id": source["id"],
        "source_sha256": source["sha256"],
        "subset": "all",
        "group_ids": [],
    }
    with pytest.raises(ValueError, match="Human researcher signoff"):
        plan_export(
            workbench.project,
            {"purpose": "reviewed", "bindings": [binding]},
        )
    provisional = plan_export(
        workbench.project,
        {"purpose": "provisional", "bindings": [binding]},
    )
    assert provisional["plan"]["results"][0]["review_status"] == "reviewed"
    assert provisional["plan"]["results"][0]["review_actor"] == "agent"

    # 3. Default Study Intensity pooling MUST refuse agent-triaged revisions.
    cat = experiment_intensity.catalog(workbench.project, [result["id"]])
    assert cat["results"][0]["review_status"] == "reviewed"
    assert cat["results"][0]["review_actor"] == "agent"
    metric_id = cat["results"][0]["descriptors"][0]["id"]
    preview_req = {
        "result_ids": [result["id"]],
        "metric_ids": {result["id"]: metric_id},
        "endpoint": {
            "schema": experiment_intensity.ENDPOINT_SCHEMA,
            "kind": "raw-channel-intensity",
            "statistic": "mean",
            "unit": "source-intensity",
            "compartment": "object",
        },
        "declaration": {
            "channel": "Channel 1",
            "acquisition_context": "Synthetic fixture",
            "rationale": "Test intensity comparison",
        },
    }
    with pytest.raises(ValueError, match="Human researcher signoff"):
        experiment_intensity.preview(workbench.project, preview_req)

    # 4. Policy-authorized delegated agent export STILL works and labels delegated triage.
    agent.export_result(result["id"], result["revision_hash"], "approved-result")
    exported_receipt = json.loads((root / "approved-result" / "result.json").read_text())
    assert exported_receipt["review"]["actor"] == "agent"
    assert exported_receipt["review_approval"] == "delegated-agent-triage"

    # 5. Revoking review_result delegation blocks subsequent delegated export.
    revoked_spec = dict(spec, operations=[op for op in spec["operations"] if op != "review_result"])
    revoked_spec["export"] = {**spec["export"], "filename_mode": "directory"}
    write_policy(path, workbench.project, revoked_spec)
    with pytest.raises(PermissionError, match="delegated approval"):
        PolicyAgent(load_policy(path)).export_result(
            result["id"], result["revision_hash"], "after-revoke"
        )
    assert not (root / "after-revoke").exists()

    # 6. Human researcher signoff supersedes agent triage, preserving full history and unlocking
    #    standard export, reviewed data export, and intensity pooling.
    human_receipt = workbench.project.review(result["id"], result["revision_hash"], "reviewed")
    assert is_human_reviewed(human_receipt)
    summary = workbench.execute("study_summary", {"result_ids": [result["id"]]})
    assert summary["record_audit"][0]["review"] == human_receipt
    history = workbench.project.review_history(result["id"])
    assert [ev["actor"] for ev in history] == ["agent", "human"]

    standard_dir = tmp_path / "human-export-ok"
    export_research_result(
        workbench.project, result["id"], result["revision_hash"], standard_dir
    )
    std_receipt = json.loads((standard_dir / "result.json").read_text())
    assert std_receipt["review"]["actor"] == "human"
    assert "review_approval" not in std_receipt

    reviewed_plan = plan_export(
        workbench.project,
        {"purpose": "reviewed", "bindings": [binding]},
    )
    assert reviewed_plan["plan"]["results"][0]["review_actor"] == "human"

    report = experiment_intensity.preview(workbench.project, preview_req)
    assert len(report["bindings"]) == 1
    assert report["bindings"][0]["review"]["actor"] == "human"

    # 7. Stale review revision hash is rejected.
    with pytest.raises(ValueError, match="stale"):
        export_research_result(
            workbench.project,
            result["id"],
            "0" * 64,
            tmp_path / "stale-export",
        )
