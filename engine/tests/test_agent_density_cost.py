"""Density authority must be fresh per field and per action, even for repeated parents."""

from collections import Counter
from dataclasses import replace

import pytest
from test_agent_spatial_density import scoped_agent
from test_research_spatial_density import density as density
from test_research_spatial_density import digest, save

from loci_engine.agent_actions import authorize_action, inspect_action
from loci_engine.agent_shared_workflows import _density_report_scope
from loci_engine.research_project import canonical_json
from loci_engine.research_spatial_density import preview, validate_report


def test_exact_field_walk_and_fresh_authorization_counts(density, tmp_path, monkeypatch):
    wb, request, results, parents = density
    saved = save(wb.project, {"fields": request["fields"][:2]})
    agent = scoped_agent(tmp_path, wb, results[:2])
    validate = wb.project.validate_result_arrays
    decode = wb.project._decode_result
    authorized, decoded = Counter(), Counter()

    def observe(record, **kwargs):
        authorized[record["id"]] += 1
        return validate(record, **kwargs)

    def observe_decode(identity, encoded):
        decoded[identity] += 1
        return decode(identity, encoded)

    monkeypatch.setattr(wb.project, "validate_result_arrays", observe)
    monkeypatch.setattr(wb.project, "_decode_result", observe_decode)
    fields = Counter(r["id"] for r in results[:2])
    inputs = Counter(r["id"] for r in parents[:6])
    for _ in range(2):
        authorize_action(
            agent, wb, "spatial_density_get", {"report_id": saved["report_id"]}, mode="read"
        )
        # Each source, revision and artifact is checked again for the next action.
        assert authorized == decoded == fields + inputs
        authorized.clear()
        decoded.clear()

    agent.policy = replace(agent.policy, runtimes=[])
    with pytest.raises(PermissionError, match="runtime"):
        authorize_action(
            agent, wb, "spatial_density_get", {"report_id": saved["report_id"]}, mode="read"
        )


def test_each_field_reauthorizes_shared_inputs(density, tmp_path, monkeypatch):
    wb, request, results, parents = density
    agent = scoped_agent(tmp_path, wb, results[:1])
    field = request["fields"][0]
    accepted = results[0]["provenance"]["accepted_request"]
    second = wb.execute("spatial_distance_run", accepted)["result"]
    fields = [field, {"result_id": second["id"], "revision_hash": second["revision_hash"]}]
    validate = wb.project.validate_result_arrays
    calls = Counter()

    def observe(record, **kwargs):
        calls[record["id"]] += 1
        return validate(record, **kwargs)

    monkeypatch.setattr(wb.project, "validate_result_arrays", observe)
    # Authorization alone precedes the native overlap check.
    authorize_action(agent, wb, "spatial_density_preview", {"fields": fields}, mode="read")
    inputs = Counter(r["id"] for r in parents[:3])
    assert calls == Counter(f["result_id"] for f in fields) + inputs + inputs


def test_live_parent_revision_must_match_even_a_rehashed_compact_binding(density, tmp_path):
    wb, request, results, parents = density
    agent = scoped_agent(tmp_path, wb, results[:1])
    report = preview(wb.project, {"fields": request["fields"][:1]})
    parent = next(b for b in report["result_bindings"] if b["id"] == parents[0]["id"])
    parent["revision_hash"] = "0" * 64
    report["report_hash"] = digest({k: v for k, v in report.items() if k != "report_hash"})
    validate_report(report)
    with pytest.raises(PermissionError, match="revision changed"):
        _density_report_scope(agent, wb, report)


def test_claimed_dependency_is_not_proof_of_access(density, tmp_path):
    wb, request, results, parents = density
    agent = scoped_agent(tmp_path, wb, results[:1])
    report = preview(wb.project, {"fields": request["fields"][:1]})
    other = preview(wb.project, {"fields": request["fields"][1:2]})
    extra = next(b for b in other["result_bindings"] if b["id"] == parents[3]["id"])
    field = next(b for b in report["result_bindings"] if b["id"] == results[0]["id"])
    field["dependency_result_ids"] = sorted([*field["dependency_result_ids"], extra["id"]])
    report["result_bindings"].append(extra)
    report["source_snapshots"].extend(other["source_snapshots"])
    for key in ("result_bindings", "source_snapshots"):
        report[key].sort(key=lambda row: row["id"])
    report["report_hash"] = digest({k: v for k, v in report.items() if k != "report_hash"})
    validate_report(report)
    with pytest.raises(PermissionError, match="source identity"):
        _density_report_scope(agent, wb, report)


def test_field_budget_includes_each_unique_parent(density, tmp_path):
    wb, request, results, parents = density
    agent = scoped_agent(tmp_path, wb, results[:1])
    report = preview(wb.project, {"fields": request["fields"][:1]})
    size = sum(len(canonical_json(r).encode()) for r in [results[0], *parents[:3]])
    # At the exact record limit this small fixture reaches the separate, larger
    # mask workspace check. One byte less must fail on the measurements first.
    agent.policy = replace(agent.policy, memory_bytes=8 * size)
    with pytest.raises(PermissionError, match="Density masks exceed"):
        _density_report_scope(agent, wb, report)
    agent.policy = replace(agent.policy, memory_bytes=8 * size - 1)
    with pytest.raises(PermissionError, match="measurements exceed"):
        _density_report_scope(agent, wb, report)


def test_repeated_parent_edge_cannot_change_revision(density, tmp_path, monkeypatch):
    wb, request, results, _ = density
    agent = scoped_agent(tmp_path, wb, results[:1])
    authorize = agent._authorize_result

    def conflicting_edge(workbench, identity, **kwargs):
        record = authorize(workbench, identity, **kwargs)
        if identity == results[0]["id"]:
            record["provenance"]["parent_result"]["revision_hash"] = "0" * 64
        return record

    monkeypatch.setattr(agent, "_authorize_result", conflicting_edge)
    with pytest.raises(PermissionError, match="revision changed"):
        authorize_action(
            agent, wb, "spatial_density_preview", {"fields": request["fields"][:1]}, mode="read"
        )


@pytest.mark.parametrize("change", ["missing", "runtime", "model"])
def test_field_runtime_walk_requires_every_verified_input(density, tmp_path, monkeypatch, change):
    wb, request, results, parents = density
    agent = scoped_agent(tmp_path, wb, results[:1])
    original = agent._authorize_result

    def altered(workbench, identity, *, _verified_graph):
        root = original(workbench, identity, _verified_graph=_verified_graph)
        parent = parents[1]["id"]
        if change == "missing":
            del _verified_graph[parent]
        else:
            _verified_graph[parent]["provenance"][change] = {}
        return root

    monkeypatch.setattr(agent, "_authorize_result", altered)
    reason = "outside the verified field" if change == "missing" else change
    with pytest.raises(PermissionError, match=reason):
        authorize_action(
            agent, wb, "spatial_density_preview", {"fields": request["fields"][:1]}, mode="read"
        )


@pytest.mark.parametrize("tamper", ["record", "mask"])
def test_second_inspection_rechecks_parent_and_artifact_bytes(density, tmp_path, tamper):
    wb, request, results, parents = density
    saved = save(wb.project, {"fields": request["fields"][:1]})
    agent = scoped_agent(tmp_path, wb, results[:1])
    query = {"report_id": saved["report_id"]}
    inspect_action(agent, wb, "spatial_density_get", query)
    parent = parents[0]
    if tamper == "record":
        parent["provenance"]["measurement_channels"] = [1]
        with wb.project.connection() as connection:
            connection.execute(
                "UPDATE results SET record=? WHERE id=?", (canonical_json(parent), parent["id"])
            )
        reason = "integrity verification"
    else:
        path = wb.project.arrays / (parent["arrays"]["labels"]["sha256"] + ".npy")
        data = bytearray(path.read_bytes())
        data[-1] ^= 1
        path.write_bytes(data)
        reason = "hash/size"
    with pytest.raises(ValueError, match=reason):
        inspect_action(agent, wb, "spatial_density_get", query)
