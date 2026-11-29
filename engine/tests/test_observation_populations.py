"""Exact cross-field population persistence, navigation and membership export."""

import hashlib
import json
from copy import deepcopy

import pytest
from test_experiment_intensity import CHANNEL, sample
from test_experiment_intensity import study as study  # noqa: F401
from test_experiment_observations import CREATE, GET, PLOT, creation, key
from test_research_editing import scene as scene  # noqa: F401

from loci_engine.experiment_observations import execute
from loci_engine.observation_populations import KIND
from loci_engine.research_interchange import export_project, import_project
from loci_engine.research_project import ResearchProject, canonical_json

PREFIX = "experiment_observations_population_"


def table_binding(project, table):
    return {**table, "report_hash": execute(project, PLOT, table)["report_hash"]}


def population(project, table, minimum, maximum, name="Original raw-mean range"):
    request = {**table, "minimum": minimum, "maximum": maximum}
    preview = execute(project, PREFIX + "preview", request)
    return execute(
        project,
        PREFIX + "save",
        {
            **request,
            "name": name,
            "membership_sha256": preview["membership_sha256"],
        },
    )


def digest(value):
    return hashlib.sha256(canonical_json(value).encode()).hexdigest()


def test_range_counts_repeated_labels_off_page_and_portable_reopen(study, tmp_path):
    project, add, _ = study

    def drop_last(provenance):
        del provenance["measurements"][-1]["intensity"][CHANNEL]["mean"]

    first = add([0, *([4] * 24), 5.1, None, 99], mutator=drop_last)
    second = add([5])
    table = table_binding(project, execute(project, CREATE, creation([first, second])))
    saved = population(project, table, 0, 5)
    identity = saved["population_id"]
    request = {**table, "population_id": identity}
    record = saved["record"]
    assert record["counts"] == {"members": 26, "finite": 27, "null": 1, "missing": 1}
    assert record["range"] == {"minimum": 0, "maximum": 5, "edge_policy": "include"}
    assert len(saved["rows"]) == 25
    assert saved["rows"][0]["value"] == 0
    assert saved["rows"][0]["label"] == 1
    assert record["fields"][0]["counts"] == {"members": 25, "finite": 26, "null": 1, "missing": 1}
    assert record["fields"][1]["counts"] == {"members": 1, "finite": 1, "null": 0, "missing": 0}
    assert record["membership_sha256"] == digest(
        {
            "report_hash": table["report_hash"],
            "labels_by_result": {first["id"]: list(range(1, 26)), second["id"]: [1]},
        }
    )
    last = execute(project, PREFIX + "get", {**request, "offset": 25, "limit": 25})["rows"]
    assert len(last) == 1
    assert last[0]["label"] == 1 and last[0]["value"] == 5
    assert last[0]["source_id"] == second["source_id"] != saved["rows"][0]["source_id"]
    assert record["fields"][1]["feature"]["id"] == last[0]["feature_id"]
    located = execute(project, GET, {"table_id": table["table_id"], "find": key(last[0])})
    assert located["offset"] == 28 and located["rows"] == last
    assert population(project, table, 0, 5) == saved  # Idempotent repeat.
    assert execute(project, PREFIX + "list", table)["populations"] == [
        {"population_id": identity, "name": record["name"]},
    ]
    reopened = ResearchProject(project.root)
    assert execute(reopened, PREFIX + "get", {**request, "limit": 25}) == saved
    archive = tmp_path / "tables.zip"
    receipt = export_project(project, archive)
    restored = import_project(
        archive,
        tmp_path / "restored",
        expected_archive_sha256=receipt["archive_sha256"],
    )
    assert execute(restored, PREFIX + "get", {**request, "limit": 25}) == saved


def test_empty_interval_and_no_finite_values_are_distinct(study):
    project, add, _ = study

    def drop_second(provenance):
        del provenance["measurements"][1]["intensity"][CHANNEL]["mean"]

    empty_result = add([None, 5], mutator=drop_second)
    finite_result = add([4])
    no_values = table_binding(project, execute(project, CREATE, creation([empty_result])))
    finite_values = table_binding(project, execute(project, CREATE, creation([finite_result])))
    for table, counts in (
        (no_values, {"members": 0, "finite": 0, "null": 1, "missing": 1}),
        (finite_values, {"members": 0, "finite": 1, "null": 0, "missing": 0}),
    ):
        saved = population(project, table, 0, 0)
        assert saved["record"]["counts"] == counts
        assert saved["rows"] == []
    for minimum, maximum in ((True, 2), (None, 2), (2, 1), (0, float("inf"))):
        with pytest.raises(ValueError):
            execute(
                project, PREFIX + "preview", {**no_values, "minimum": minimum, "maximum": maximum}
            )
    with pytest.raises(ValueError, match="membership changed"):
        execute(
            project,
            PREFIX + "save",
            {
                **no_values,
                "minimum": 0,
                "maximum": 0,
                "name": "Stale preview",
                "membership_sha256": "f" * 64,
            },
        )


def test_correction_bound_reopen_and_export(scene, tmp_path, monkeypatch):
    from loci_engine import research_rpc

    wb, _, parent = scene
    project = wb.project
    project.review(parent["id"], parent["revision_hash"], "reviewed")
    sample(project, parent)
    table = table_binding(project, wb.execute(CREATE, creation([parent], channel="2: Marker")))
    saved = population(project, table, -1000, 1000)
    assert [r["label"] for r in saved["rows"]] == [1, 2]
    binding = {"result_id": parent["id"], "revision_hash": parent["revision_hash"]}
    labels = wb.execute("correction_info", binding)["label_sha256"]
    child = wb.execute(
        "correct_result",
        {
            **binding,
            "operations": [
                {
                    "op": "merge",
                    "expected_input_sha256": labels,
                    "source_labels": [1, 2],
                    "target_label": 2,
                }
            ],
        },
    )["result"]
    project.review(child["id"], child["revision_hash"], "reviewed")
    revised = table_binding(project, wb.execute(CREATE, creation([child], channel="2: Marker")))
    old_population = {"population_id": saved["population_id"]}
    assert execute(project, PREFIX + "list", revised)["populations"] == []
    with pytest.raises(ValueError, match="different saved table"):
        execute(project, PREFIX + "get", {**revised, **old_population})
    with pytest.raises(ValueError, match="different saved table"):
        execute(project, PREFIX + "list", {**table, "report_hash": revised["report_hash"]})
    assert (
        execute(
            ResearchProject(project.root),
            PREFIX + "get",
            {
                **table,
                **old_population,
                "limit": 25,
            },
        )
        == saved
    )
    assert (
        population(project, revised, -1000, 1000)["rows"][0]["revision_hash"]
        == child["revision_hash"]
    )
    monkeypatch.setattr(research_rpc, "_ACTIVE", None)

    target = tmp_path / "membership.json"
    request = {**table, **old_population, "population_sha256": saved["record"]["population_sha256"]}
    params = {"project": str(project.root), "request": request, "destination": str(target)}
    try:
        receipt = research_rpc.dispatch_research("research_observation_population_export", params)
        payload = target.read_bytes()
        assert receipt["sha256"] == hashlib.sha256(payload).hexdigest()
        assert receipt["basename"] == target.name
        manifest = json.loads(payload)
        assert manifest["population"] == saved["record"]
        assert manifest["members_by_result"] == {
            parent["id"]: [{"label": row["label"], "value": row["value"]} for row in saved["rows"]]
        }
        assert str(project.root).encode() not in payload
        with pytest.raises(ValueError, match="must be absent"):
            research_rpc.dispatch_research("research_observation_population_export", params)
        assert target.read_bytes() == payload
    finally:
        if research_rpc._ACTIVE is not None:
            research_rpc._ACTIVE.close()


def test_rehashed_tampered_population_or_missing_table_refused(study):
    project, add, _ = study
    table = table_binding(project, execute(project, CREATE, creation([add([5])])))
    saved = population(project, table, 4, 6)
    document = project.documents(KIND, document_id=saved["population_id"])[0]
    forged = deepcopy(document)
    record = forged["data"]
    record["fields"][0]["feature"]["channel_index"] = 1
    del record["population_sha256"]
    record["population_sha256"] = digest(record)
    forged["id"] = record["population_sha256"][:32]
    with project.connection() as db:
        db.execute(
            "INSERT INTO documents VALUES(?,?,?,?)", (KIND, forged["id"], 1, canonical_json(forged))
        )
    with pytest.raises(ValueError, match="exact table membership"):
        ResearchProject(project.root)
    with project.connection() as db:
        db.execute("DELETE FROM documents WHERE kind='observation_table'")
    with pytest.raises(ValueError, match="missing its observation table"):
        ResearchProject(project.root)
