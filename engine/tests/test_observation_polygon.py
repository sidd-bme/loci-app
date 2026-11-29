import hashlib
import json
from copy import deepcopy

import pytest
from test_experiment_intensity import sample
from test_observation_pair import X_CHANNEL, Y_CHANNEL, save_table
from test_observation_pair import fields as fields  # noqa: F401

from loci_engine import observation_polygon as polygon
from loci_engine.experiment_observations import execute
from loci_engine.research_interchange import export_project, import_project
from loci_engine.research_project import ResearchProject


def axes(project, results):
    ids = {
        "x_table_id": save_table(project, results, X_CHANNEL),
        "y_table_id": save_table(project, results[::-1], Y_CHANNEL),
    }
    pair = execute(project, "experiment_observations_pair", ids)
    return {k: pair[k] for k in polygon.PAIR_KEYS}


def action(project, op, req):
    return execute(project, polygon.PREFIX + op, req)


@pytest.mark.parametrize(
    "fields", [[([0, 7, -8, 4, 8], [0, 8, 12, 4, 8]), ([0, 8, 9], [0, 8, 8])]], indirect=True
)
def test_polygon_boundaries_ties_reopen_and_export(fields, tmp_path):
    project, result = fields
    pair = axes(project, result)
    # Repeated (0,0) vertices, (8,8) vertices and a diagonal edge point (4,4).
    request = {**pair, "vertices": [[0, 0], [8, 8], [0, 8]]}
    preview = action(project, "preview", request)
    record = preview["record"]
    assert record["counts"] == {
        "total": 8,
        "finite": 6,
        "incomplete": 2,
        "members": 5,
        "outside": 1,
        "tied_objects": 4,
        "tied_members": 4,
        "x_missing": 0,
        "y_missing": 1,
        "x_null": 1,
        "y_null": 0,
    }
    expected = {
        (result[0]["id"], 1),
        (result[0]["id"], 4),
        (result[0]["id"], 5),
        (result[1]["id"], 1),
        (result[1]["id"], 2),
    }
    assert {(r["target"]["result_id"], r["target"]["label"]) for r in preview["rows"]} == expected
    save = {**request, "name": "Triangle", "membership_sha256": record["membership_sha256"]}
    saved = action(project, "save", save)
    assert action(project, "save", save) == saved
    digest = saved["record"]["population_sha256"]
    get = {**pair, "population_id": digest[:32], "offset": 0}
    assert action(ResearchProject(project.root), "get", get) == saved
    assert action(project, "list", pair)["groups"] == [
        {"name": "Triangle", "population_id": digest[:32]}
    ]
    reverse = {
        "x_table_id": pair["y_table_id"],
        "y_table_id": pair["x_table_id"],
        "x_report_hash": pair["y_report_hash"],
        "y_report_hash": pair["x_report_hash"],
    }
    with pytest.raises(ValueError, match="disagree"):
        action(project, "get", {**get, **reverse})
    with pytest.raises(ValueError, match="preview changed"):
        action(project, "save", {**save, "vertices": [[0, 0], [8, 8], [0, 9]]})
    exported = tmp_path / "gate.json"
    receipt = polygon.export_membership(
        project,
        {
            "table_id": pair["x_table_id"],
            "y_table_id": pair["y_table_id"],
            "report_hash": record["x_report_hash"],
            "population_id": digest[:32],
            "population_sha256": digest,
        },
        str(exported),
    )
    assert receipt["sha256"] == hashlib.sha256(exported.read_bytes()).hexdigest()
    export_rows = [
        {
            "target": {k: field[k] for k in polygon.pairs.IDENTITY} | {"label": row["label"]},
            "x": row["x"],
            "y": row["y"],
        }
        for field in json.loads(exported.read_bytes())["fields"]
        for row in field["members"]
    ]
    assert sorted(export_rows, key=lambda r: tuple(r["target"].values())) == saved["rows"]
    archive = tmp_path / "gate.loci-project"
    manifest = export_project(project, archive)
    restored = import_project(
        archive, tmp_path / "reopened", expected_archive_sha256=manifest["archive_sha256"]
    )
    assert restored.documents(polygon.KIND) == project.documents(polygon.KIND)
    bad = deepcopy(restored.documents(polygon.KIND)[0])
    bad["data"]["counts"]["members"] -= 1
    bad["data"].pop("population_sha256")
    bad["data"]["population_sha256"] = polygon._hash(bad["data"])
    bad["id"] = bad["data"]["population_sha256"][:32]
    with pytest.raises(ValueError, match="disagree"):
        polygon.validate_portable_references(bad, project.documents("observation_table"))
    sample(project, result[0], condition="Changed")
    with pytest.raises(ValueError, match="stale"):
        action(project, "get", get)
    # Retained immutable documents still reopen after a mutable sample assignment changes.
    assert ResearchProject(project.root).documents(polygon.KIND)[0]["id"] == digest[:32]


@pytest.mark.parametrize("fields", [[(list(range(304)), list(range(304)))]], indirect=True)
def test_polygon_complete_universe_beyond_plot_sample(fields):
    project, results = fields
    pair = axes(project, results)
    req = {**pair, "vertices": [[0, 0], [303, 0], [303, 303], [0, 303]]}
    preview = action(project, "preview", req)
    assert preview["record"]["counts"]["members"] == 302
    saved = action(
        project,
        "save",
        {
            **req,
            "name": "Full finite range",
            "membership_sha256": preview["record"]["membership_sha256"],
        },
    )
    get = {**pair, "population_id": saved["record"]["population_sha256"][:32], "offset": 300}
    assert [r["target"]["label"] for r in action(project, "get", get)["rows"]] == [303, 304]
    empty = action(project, "preview", {**pair, "vertices": [[-3, -3], [-1, -3], [-1, -1]]})
    assert empty["rows"] == [] and empty["record"]["counts"]["outside"] == 302


@pytest.mark.parametrize(
    "vertices",
    [
        [[0, 0], [0, 1], [0, 0]],
        [[0, 0], [4, 4], [0, 4], [3, 0]],
        [[0, 0], [2, 2], [1, 1]],
        [[0, 0], [1, 0], [float("inf"), 2]],
    ],
)
def test_polygon_bad_geometry_fails_closed(fields, vertices):
    project, results = fields
    with pytest.raises(ValueError):
        action(project, "preview", {**axes(project, results), "vertices": vertices})
