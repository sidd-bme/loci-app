"""Exact saved-table joins across repeated labels and colliding display names."""

import numpy as np
import pytest
import tifffile
from test_experiment_intensity import sample
from test_experiment_observations import CREATE, GET, creation

from loci_engine.experiment_observations import KIND, execute
from loci_engine.quantitative import measure_objects
from loci_engine.research_project import ResearchProject, canonical_json
from loci_engine.workbench import Workbench

PAIR = "experiment_observations_pair"
X_CHANNEL = "1: Signal"
Y_CHANNEL = "2: Signal"


@pytest.fixture
def fields(tmp_path, request):
    project = ResearchProject.create(tmp_path / "study", "Two raw channels")
    wb = Workbench(project)
    fields = []
    try:
        field_values = getattr(request, "param", [([0, 7, -8], [15, 32, 12]), ([99], [0])])
        for index, (x_values, y_values) in enumerate(field_values):
            side = max(8, int(np.ceil(np.sqrt(len(x_values) + 1))))
            raw = np.zeros((2, side, side), dtype=np.float64)
            labels = np.zeros(raw.shape[1:], dtype=np.uint32)
            for label, (x, y) in enumerate(zip(x_values, y_values, strict=True), 1):
                labels.flat[label] = label
                raw[0].flat[label], raw[1].flat[label] = x, y
            folder = tmp_path / str(index)
            folder.mkdir()
            path = folder / "Field.ome.tif"
            tifffile.imwrite(
                path, raw, ome=True, metadata={"axes": "CYX", "Channel": {"Name": ["Signal"] * 2}}
            )
            source = wb.import_native(str(path))
            _, geometry, selection = wb.load_scalar(source["id"], {"c": 0})
            rows = measure_objects(labels, geometry, {X_CHANNEL: raw[0], Y_CHANNEL: raw[1]})
            if index == 0:
                rows[1]["intensity"][X_CHANNEL]["mean"] = None
                del rows[2]["intensity"][Y_CHANNEL]["mean"]
            result = project.save_result(
                source_id=source["id"],
                kind="segmentation",
                arrays={"image": raw[0], "labels": labels},
                provenance={
                    "geometry": geometry.to_dict(),
                    "selection": selection,
                    "recipe": {
                        "steps": [],
                        "segmentation": {"method": "components", "threshold": 0},
                        "measurement_channels": [0, 1],
                        "gates": [],
                    },
                    "processing": [],
                    "segmentation": {
                        "method": "components",
                        "dimensions": 2,
                        "threshold": 0,
                        "count": len(rows),
                    },
                    "channel_metadata": wb.channel_metadata(source["id"]),
                    "measurement_basis": "raw-selected-channel-values-on-result-grid",
                    "measurements": rows,
                },
            )
            project.review(result["id"], result["revision_hash"], "reviewed")
            sample(project, result)
            fields.append(result)
        yield project, fields
    finally:
        wb.close()


def save_table(project, fields, channel):
    return execute(project, CREATE, creation(fields, channel=channel))["table_id"]


def pair(project, x, y):
    return execute(project, PAIR, {"x_table_id": x, "y_table_id": y})


def test_distinct_raw_channels_join_by_exact_object_in_shuffled_tables(fields, monkeypatch):
    project, (first, second) = fields
    x = save_table(project, [first, second], X_CHANNEL)
    y = save_table(project, [second, first], Y_CHANNEL)
    assert execute(project, GET, {"table_id": x})["rows"][0]["result_id"] == first["id"]
    assert execute(project, GET, {"table_id": y})["rows"][0]["result_id"] == second["id"]
    def reject_pixels(*args, **kwargs):
        pytest.fail("Pair construction decoded an image or mask")

    monkeypatch.setattr(project, "load_array", reject_pixels)
    monkeypatch.setattr(tifffile.TiffPage, "asarray", reject_pixels)
    result = pair(project, x, y)
    assert [
        result[k]
        for k in (
            "total",
            "valid",
            "x_null",
            "y_null",
            "x_missing",
            "y_missing",
            "x_zero",
            "y_zero",
        )
    ] == [4, 2, 1, 0, 0, 1, 1, 1]
    for axis, index in (("x", 0), ("y", 1)):
        assert {
            (f["channel_index"], f["channel_name"], f["unit"], f["compartment"])
            for f in result[f"{axis}_features"]
        } == {(index, "Signal", "source-intensity", "object")}

    def identity(field, label):
        return (
            field["source_id"],
            field["source_sha256"],
            field["id"],
            field["revision_hash"],
            label,
        )

    actual = {}
    for row in result["rows"]:
        target = row["target"]
        identity_tuple = tuple(
            target[k] for k in ("source_id", "source_sha256", "result_id", "revision_hash", "label")
        )
        actual[identity_tuple] = row["x"], row["y"], row["x_status"], row["y_status"]
    assert actual == {
        identity(first, 1): (0, 15, "value", "value"),
        identity(first, 2): (None, 32, "null", "value"),
        identity(first, 3): (-8, None, "value", "missing"),
        identity(second, 1): (99, 0, "value", "value"),
    }


def test_rejects_different_field_universe_and_sample_revision(fields):
    project, (first, second) = fields
    x = save_table(project, [first, second], X_CHANNEL)
    partial = save_table(project, [first], Y_CHANNEL)
    with pytest.raises(ValueError):
        pair(project, x, partial)
    sample(project, second, condition="Reassigned")
    y = save_table(project, [first, second], Y_CHANNEL)
    with pytest.raises(ValueError):
        pair(project, x, y)


@pytest.mark.parametrize(
    "fields", [[(list(range(304)), list(reversed(range(304))))]], indirect=True
)
def test_display_subsample_is_repeatable_and_counts_all_object_pairs(fields):
    project, results = fields
    x = save_table(project, results, X_CHANNEL)
    y = save_table(project, results, Y_CHANNEL)
    paired = pair(project, x, y)
    assert pair(project, x, y) == paired
    complete = [r for r in paired["rows"] if r["x_status"] == r["y_status"] == "value"]
    assert paired["total"] == 304
    assert paired["x_domain"] == [0, 303]
    assert paired["y_domain"] == [0, 303]
    assert paired["valid"] == 302
    assert len(complete) == 240
    for row in complete:
        label = row["target"]["label"]
        assert (row["x"], row["y"]) == (label - 1, 304 - label)
    assert paired["x_missing"] == paired["y_null"] == 0
    assert paired["x_null"] == paired["y_missing"] == paired["x_zero"] == paired["y_zero"] == 1


def test_rejects_equally_stale_axes(fields):
    project, results = fields
    x = save_table(project, results, X_CHANNEL)
    y = save_table(project, results, Y_CHANNEL)
    assert pair(project, x, y)["valid"] == 2
    sample(project, results[0], condition="Retrospective assignment")
    with pytest.raises(ValueError, match="stale"):
        pair(project, x, y)


@pytest.mark.parametrize("axis", ["x", "y"])
def test_verifies_both_saved_table_digests_before_pairing(fields, axis):
    project, results = fields
    x = save_table(project, results, X_CHANNEL)
    y = save_table(project, results, Y_CHANNEL)
    corrupt = x if axis == "x" else y
    document = project.documents(KIND, document_id=corrupt)[0]
    document["data"]["report"]["observations"][0]["value"] = -123
    with project.connection() as db:
        db.execute(
            "UPDATE documents SET record=? WHERE kind=? AND id=?",
            (canonical_json(document), KIND, corrupt),
        )
    with pytest.raises(ValueError, match="hash mismatch"):
        pair(project, x, y)
