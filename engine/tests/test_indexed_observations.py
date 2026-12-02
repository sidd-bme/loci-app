"""Study Cells joins and persisted tables over actual native indexed results."""

import copy
import hashlib
import json
import zipfile

import numpy as np
import pytest
import tifffile
from test_experiment_intensity import sample
from test_experiment_observations import CREATE, GET, PLOT, creation, key

from loci_engine import experiment_intensity as intensity
from loci_engine import experiment_observations as cells
from loci_engine.native_image import NativeImageSession
from loci_engine.research_intensity_reports import references
from loci_engine.research_interchange import _zip_info, export_project, import_project
from loci_engine.research_project import ResearchProject, canonical_json
from loci_engine.workbench import Workbench

CATALOG = "experiment_observations_catalog"
CHANNEL = "2: Marker"
ROI = dict(x=7, y=8, width=48, height=40, c=1, z=0, t=0, level=0)


@pytest.fixture
def fields(tmp_path):
    project = ResearchProject.create(tmp_path / "study", "Indexed fields", schema_version=2)
    workbench = Workbench(project)
    counter = 0

    def add(values, *, selection=None, threshold=20, review=True, assign=True):
        nonlocal counter
        counter += 1
        stack = np.full((2, 64, 64), 100, dtype=np.uint16)
        for i, val in enumerate(values):
            stack[:, 10 + 5 * i, 12:14] = val
        path = tmp_path / f"field-{counter}.ome.tif"
        tifffile.imwrite(
            path,
            stack,
            tile=(16, 16),
            photometric="minisblack",
            ome=True,
            metadata={
                "axes": "CYX",
                "Channel": {"Name": ["Reference", "Marker"]},
                "PhysicalSizeX": 0.5,
                "PhysicalSizeXUnit": "µm",
                "PhysicalSizeY": 0.75,
                "PhysicalSizeYUnit": "µm",
            },
        )
        source = workbench.import_native(str(path))
        request = {
            "source_id": source["id"],
            "selection": ROI | (selection or {}),
            "segmentation": {
                "method": "components",
                "threshold": threshold,
                "polarity": "dark",
                "min_size": 0.0,
                "exclude_border": False,
            },
            "working_bytes": 256 << 20,
        }
        rid = workbench.execute("large_components_run", request)["result"]["id"]
        result = project.result(rid)
        if review:
            project.review(rid, result["revision_hash"], "reviewed")
        if assign:
            sample(project, result)
        return result, path

    yield workbench, add
    workbench.close()


def test_two_indexed_fields_ordered_rows_and_immutable_deletion_portable_offline(fields, tmp_path):
    workbench, add = fields
    project = workbench.project
    first, first_path = add([(0, 0), (5, 6), (8, 10)])
    second, second_path = add([(12, 13), (1, 3)])
    catalog = workbench.execute(CATALOG, {"result_ids": [first["id"], second["id"]]})
    assert [r["descriptors"][0]["channel"] for r in catalog["results"]] == [CHANNEL, CHANNEL]
    table = workbench.execute(CREATE, creation([first, second], channel=CHANNEL))
    page = workbench.execute(GET, table)
    assert [(r["result_id"], r["label"], r["value"], r["status"]) for r in page["rows"]] == [
        (first["id"], 1, 0.0, "value"),
        (first["id"], 2, 5.5, "value"),
        (first["id"], 3, 9.0, "value"),
        (second["id"], 1, 12.5, "value"),
        (second["id"], 2, 2.0, "value"),
    ]
    for result, binding, feature in zip(
        [first, second], page["bindings"], page["features"], strict=True
    ):
        assert binding["result_schema"] == result["schema"] == intensity.INDEXED_RESULT
        assert binding["object_table"] == result["object_table"]
        assert binding["label_sha256"] == result["label_sha256"]
        assert binding["revision_hash"] == result["revision_hash"]
        assert binding["source_sha256"] == result["source_sha256"]
        assert binding["selection"] == ROI
        assert binding["shape"] == [40, 48]
        assert binding["geometry"] == result["provenance"]["geometry"]
        assert (feature["channel_index"], feature["channel_name"]) == (1, "Marker")
    row = page["rows"][3]
    assert workbench.execute(GET, {**table, "find": key(row)})["rows"] == [row]
    with pytest.raises(ValueError, match="absent"):
        workbench.execute(GET, {**table, "find": {**key(row), "source_id": first["source_id"]}})
    assert workbench.execute(GET, {**table, "offset": 2, "limit": 2})["rows"] == page["rows"][2:4]
    assert workbench.execute(PLOT, table)["denominators"]["valid_objects"] == 5
    parent = {"revision_hash": first["revision_hash"]}
    child_id = workbench.execute(
        "large_result_delete", {"result_id": first["id"], **parent, "label": 2}
    )["result"]["id"]
    child = project.result(child_id)
    project.review(child_id, child["revision_hash"], "reviewed")
    corrected = workbench.execute(CREATE, creation([child, second], channel=CHANNEL))
    new = workbench.execute(GET, corrected)
    assert [(r["label"], r["value"]) for r in new["rows"]] == [
        (1, 0.0),
        (3, 9.0),
        (1, 12.5),
        (2, 2.0),
    ]
    assert workbench.execute(GET, table) == page
    assert workbench.execute(GET, {**table, "find": key(page["rows"][1])})["rows"] == [
        page["rows"][1]
    ]
    with pytest.raises(ValueError, match="absent"):
        workbench.execute(GET, {**corrected, "find": {**key(new["rows"][0]), "label": 2}})
    report = cells.load(project, corrected["table_id"])
    assert report["bindings"][0]["references"] == [
        {
            "result_id": first["id"],
            "revision_hash": first["revision_hash"],
            "source_sha256": first["source_sha256"],
        }
    ]
    assert intensity.current_status(project, cells.load(project, table["table_id"]))["current"]
    project.review(first["id"], first["revision_hash"], "excluded")
    assert not intensity.current_status(project, cells.load(project, table["table_id"]))["current"]
    assert cells.execute(ResearchProject(project.root), GET, table) == page
    archive = tmp_path / "portable.zip"
    export_project(project, archive, include_indexed=True)
    first_path.unlink()
    second_path.unlink()
    imported = import_project(archive, tmp_path / "restored")
    assert cells.execute(imported, GET, table) == page
    assert cells.execute(imported, GET, corrected) == new
    with pytest.raises(ValueError):
        cells.execute(imported, CREATE, creation([child, second], channel=CHANNEL))


def test_indexed_report_rejects_resealed_wrong_index_identity_order_means_and_hidden_channels(
    fields,
):
    workbench, add = fields
    project = workbench.project
    result, _ = add([(0, 0), (2, 3)])
    table = workbench.execute(CREATE, creation([result], channel=CHANNEL))
    (doc,) = project.documents(cells.KIND, document_id=table["table_id"])
    report = doc["data"]["report"]
    assert (
        doc["data"]["schema"] == cells.INDEXED_SCHEMA
        and report["schema"] == intensity.INDEXED_REPORT_SCHEMA
    )
    with pytest.raises(ValueError):
        references(project, report)
    for member in (
        "row_sha256",
        "label_sha256",
        "source_sha256",
        "revision_hash",
        "provenance_sha256",
    ):
        forged = copy.deepcopy(report)
        forged["bindings"][0][member] = "f" * 64
        forged["report_hash"] = intensity.report_hash(forged)
        with pytest.raises(ValueError):
            references(project, forged, allow_indexed=True)
    forged = copy.deepcopy(report)
    forged["bindings"][0]["object_table"]["sha256"] = "e" * 64
    forged["report_hash"] = intensity.report_hash(forged)
    with pytest.raises(ValueError, match="object table"):
        references(project, forged, allow_indexed=True)
    forged = copy.deepcopy(report)
    forged["observations"][0]["value"], forged["observations"][1]["value"] = (2.5, 0.0)
    forged["report_hash"] = intensity.report_hash(forged)
    with pytest.raises(ValueError, match="exact stored measurements"):
        references(project, forged, allow_indexed=True)
    forged["observations"].reverse()
    forged["report_hash"] = intensity.report_hash(forged)
    with pytest.raises(ValueError, match="order"):
        references(project, forged, allow_indexed=True)
    path = project.arrays / (result["object_table"]["sha256"] + ".sqlite3")
    path.chmod(0o600)
    with path.open("ab") as stream:
        stream.write(b"changed")
    for operation, args in [(CATALOG, {"result_ids": [result["id"]]}), (GET, table)]:
        with pytest.raises(ValueError, match="hash/size"):
            workbench.execute(operation, args)
    with pytest.raises(ValueError, match="hash/size"):
        ResearchProject(project.root)


def test_missing_review_metadata_metric_and_incompatible_indexed_inputs_fail_closed(fields):
    workbench, add = fields
    project = workbench.project
    first, _ = add([(1, 2)], review=False, assign=False)
    spec = creation([first], channel=CHANNEL)
    with pytest.raises(ValueError, match="pending"):
        workbench.execute(CREATE, spec)
    project.review(first["id"], first["revision_hash"], "reviewed")
    with pytest.raises(ValueError, match="Assign study"):
        workbench.execute(CREATE, spec)
    sample(project, first)
    with pytest.raises(ValueError, match="descriptor"):
        workbench.execute(CREATE, creation([first], channel="1: Reference"))
    with pytest.raises(ValueError, match="exact result revision"):
        workbench.execute(
            CREATE, {**spec, "selections": [{**spec["selections"][0], "revision_hash": "f" * 64}]}
        )
    with pytest.raises(ValueError, match="Duplicate"):
        workbench.execute(CREATE, {**spec, "selections": spec["selections"] * 2})
    with pytest.raises(ValueError, match="v2 is unsupported"):
        workbench.execute("intensity_catalog", {"result_ids": [first["id"]]})
    for kwargs in ({"selection": {"c": 0}}, {"threshold": 21}, {"selection": {"x": 6}}):
        second, _ = add([(3, 5)], **kwargs)
        request = creation([first, second], channel=CHANNEL)
        if "c" in kwargs.get("selection", {}):
            request["selections"][1]["metric_id"] = intensity.intensity_metric_id(
                "1: Reference", "mean"
            )
        with pytest.raises(ValueError, match="Incompatible"):
            workbench.execute(CREATE, request)
    bad = dict(first)
    bad["kind"] = "invented-producer"
    bad["revision_hash"] = intensity._hash({k: v for k, v in bad.items() if k != "revision_hash"})
    with project.connection() as db:
        db.execute("UPDATE results SET record=? WHERE id=?", (canonical_json(bad), first["id"]))
    with pytest.raises(ValueError, match="Unsupported indexed result kind"):
        workbench.execute(CATALOG, {"result_ids": [first["id"]]})
    assert not project.documents(cells.KIND)


def test_limits_and_missing_source_checked_without_image_remeasurement(fields, monkeypatch):
    workbench, add = fields
    first, path = add([(0, 0), (2, 3)])
    spec = creation([first], channel=CHANNEL)

    def unexpected_pixels(*args, **kwargs):
        pytest.fail("Stored means must come directly from the immutable object index")

    monkeypatch.setattr(NativeImageSession, "read_region", unexpected_pixels)
    table = workbench.execute(CREATE, spec)
    assert workbench.execute(GET, table)["rows"][1]["value"] == 2.5
    with monkeypatch.context() as limits:
        limits.setattr(intensity, "MAX_OBJECTS", 1)
        with pytest.raises(ValueError, match="50000"):
            workbench.execute(CREATE, spec)
    with monkeypatch.context() as limits:
        limits.setattr(intensity, "MAX_REPORT_BYTES", 100)
        with pytest.raises(ValueError, match="8 MiB"):
            workbench.execute(CREATE, spec)
    path.unlink()
    with pytest.raises((OSError, ValueError)):
        workbench.execute(CREATE, spec)
    assert workbench.execute(GET, table)["total"] == 2
    assert len(workbench.project.documents(cells.KIND)) == 1


def test_mislabeled_deletion_rejected_even_with_resealed_native_record(fields):
    workbench, add = fields
    first, _ = add([(0, 0), (4, 5), (8, 9)])
    project = workbench.project
    child_id = workbench.execute(
        "large_result_delete",
        {
            "result_id": first["id"],
            "revision_hash": first["revision_hash"],
            "label": 2,
        },
    )["result"]["id"]
    child = project.result(child_id)
    child["provenance"]["correction"]["operations"] = [{"op": "delete", "label": 1}]
    child["revision_hash"] = intensity._hash(
        {k: v for k, v in child.items() if k != "revision_hash"}
    )
    with project.connection() as db:
        db.execute("UPDATE results SET record=? WHERE id=?", (canonical_json(child), child_id))
    with pytest.raises(ValueError, match="surviving label"):
        workbench.execute(CATALOG, {"result_ids": [child_id]})
    assert not project.documents(cells.KIND)


def test_portable_indexed_table_rejects_resealed_content_before_publication(fields, tmp_path):
    workbench, add = fields
    first, _ = add([(1, 2), (4, 6)])
    table = workbench.execute(CREATE, creation([first], channel=CHANNEL))
    original = tmp_path / "original.zip"
    altered = tmp_path / "altered.zip"
    export_project(workbench.project, original, include_indexed=True)
    with zipfile.ZipFile(original) as before, zipfile.ZipFile(altered, "w") as after:
        manifest = json.loads(before.read("manifest.json"))
        for member in manifest["members"]:
            path = member["path"]
            data = before.read(path)
            if path == f"documents/{cells.KIND}/{table['table_id']}.json":
                doc = json.loads(data)
                report = doc["data"]["report"]
                # Leave arithmetic and all file and document hashes consistent.
                # Only the retained index contradicts the swapped label values.
                a, b = report["observations"]
                a["value"], b["value"] = b["value"], a["value"]
                report["report_hash"] = intensity.report_hash(report)
                doc["id"] = report["report_hash"][:32]
                path = f"documents/{cells.KIND}/{doc['id']}.json"
                data = canonical_json(doc).encode()
                member.update(
                    path=path, size_bytes=len(data), sha256=hashlib.sha256(data).hexdigest()
                )
            after.writestr(_zip_info(path), data)
        after.writestr(_zip_info("manifest.json"), canonical_json(manifest).encode())
    target = tmp_path / "unpublished"
    with pytest.raises(ValueError, match="exact stored measurements"):
        import_project(altered, target)
    assert not target.exists() and not list(tmp_path.glob(".loci-study-import-*"))


def test_same_source_fingerprint_and_parent_child_revisions_cannot_be_combined(fields, tmp_path):
    workbench, add = fields
    first, original = add([(0, 0), (3, 5)])
    same = tmp_path / "same-bytes.ome.tif"
    same.write_bytes(original.read_bytes())
    source = workbench.import_native(str(same))
    assert source["id"] != first["source_id"] and source["sha256"] == first["source_sha256"]
    second_id = workbench.execute(
        "large_components_run",
        {
            "source_id": source["id"],
            "selection": ROI,
            "segmentation": first["provenance"]["recipe"]["segmentation"],
            "working_bytes": first["provenance"]["recipe"]["working_bytes"],
        },
    )["result"]["id"]
    project = workbench.project
    second = project.result(second_id)
    project.review(second_id, second["revision_hash"], "reviewed")
    sample(project, second)
    with pytest.raises(ValueError, match="distinct source fingerprint"):
        workbench.execute(CREATE, creation([first, second], channel=CHANNEL))
    child_id = workbench.execute(
        "large_result_delete",
        {
            "result_id": first["id"],
            "revision_hash": first["revision_hash"],
            "label": 1,
        },
    )["result"]["id"]
    child = project.result(child_id)
    project.review(child_id, child["revision_hash"], "reviewed")
    with pytest.raises(ValueError, match="one exact result revision per source"):
        workbench.execute(CREATE, creation([first, child], channel=CHANNEL))
    assert not project.documents(cells.KIND)
