import copy
import hashlib

import numpy as np
import pytest
import tifffile

from loci_engine.research_interchange import (
    _validate_comparison_document,
    export_project,
    import_project,
)
from loci_engine.research_project import ResearchProject, canonical_json
from loci_engine.workbench import Workbench


def _prepare_runs(tmp_path):
    workbench = Workbench(
        ResearchProject.create(tmp_path / "comparison.loci-study", "Comparison study")
    )
    recipe = {"segmentation": {"method": "components", "threshold": 50}}
    left, right = [], []
    sources = []
    for index, (replicate, width) in enumerate((("animal-1", 2), ("animal-2", 4))):
        values = np.zeros((8, 8), dtype=np.uint8)
        values[2:4, 2 : 2 + width] = 100
        path = tmp_path / f"replicate-{index + 1}.tif"
        tifffile.imwrite(path, values)
        source = workbench.import_native(str(path))
        sources.append(source)
        workbench.execute(
            "sample",
            {
                "id": source["id"],
                "data": {
                    "study": "Comparison study",
                    "sample": f"section-{index + 1}",
                    "condition": "control",
                    "biological_replicate": replicate,
                    "plate": "plate-1",
                    "well": f"A{index + 1}",
                },
            },
        )
        left.append(
            workbench.execute("run_recipe", {"source_id": source["id"], "recipe": recipe})["result"]
        )
        right.append(
            workbench.execute("run_recipe", {"source_id": source["id"], "recipe": recipe})["result"]
        )
    return workbench, sources, left, right, recipe


@pytest.mark.parametrize("operation", ["perinuclear_run", "morphometrics_run"])
def test_summary_checks_underlying_mask_consistency_for_derived_area(tmp_path, operation):
    wb, sources, left, _, recipe = _prepare_runs(tmp_path)
    try:

        def measure(parent):
            request = {
                "result_id": parent["id"],
                "revision_hash": parent["revision_hash"],
                "working_bytes": 16 * 1024**2,
            }
            if operation == "morphometrics_run":
                return wb.execute(operation, request)["result"]["id"]
            return wb.execute(
                operation,
                {**request, "signal_channel": 0, "radius_px": 1, "control": "Synthetic grid"},
            )["result"]["id"]

        first, second = map(measure, left)
        request = {"purpose": "provisional", "result_ids": [first, second]}
        assert wb.execute("study_summary", request)["summaries"][0]["mean"] == 6.0
        # Same retained area and reporter. A different segmentation procedure
        # must remain distinguishable after calculating a child endpoint.
        alternative = copy.deepcopy(recipe)
        alternative["segmentation"]["threshold"] = 80
        changed = wb.execute("run_recipe", {"source_id": sources[1]["id"], "recipe": alternative})[
            "result"
        ]
        for ids in ([left[0]["id"], changed["id"]], [first, measure(changed)]):
            with pytest.raises(ValueError, match="methods"):
                wb.execute("study_summary", {**request, "result_ids": ids})
    finally:
        wb.close()


def _request(left, right):
    return {
        "left_result_ids": [result["id"] for result in left],
        "right_result_ids": [result["id"] for result in right],
        "value": "measure",
    }


def test_summary_distinguishes_input_channel_and_empty_masks_from_images(tmp_path):
    workbench = Workbench(ResearchProject.create(tmp_path / "test.loci-study", "Input"))
    recipe = {
        "segmentation": {"method": "components", "threshold": 50},
        "measurement_channels": [0],
    }
    sources = []
    for index in range(2):
        path = tmp_path / f"field{index}.ome.tif"
        image = np.zeros((2, 64, 64), np.uint8)
        image[:, 16:24, 16:24] = (90 + index) if index else 0
        tifffile.imwrite(path, image, ome=True, metadata={"axes": "CYX"})
        source = workbench.import_native(str(path))
        sources.append(source["id"])
        workbench.execute(
            "sample",
            {
                "id": source["id"],
                "data": {
                    "study": "Input",
                    "sample": str(index),
                    "condition": "A",
                    "biological_replicate": f"R{index}",
                },
            },
        )

    def run(index, c, recipe):
        return workbench.execute(
            "run_recipe",
            {
                "source_id": sources[index],
                "recipe": recipe,
                "selection": {"c": c},
            },
        )["result"]["id"]

    def summarize(*ids):
        return workbench.execute(
            "study_summary", {"purpose": "provisional", "result_ids": list(ids)}
        )

    blank, measured = run(0, 0, recipe), run(1, 0, recipe)
    empty = summarize(blank)["summaries"][0]
    assert (empty["n_objects"], empty["mean"], empty["sd"]) == (0, None, None)
    combined = summarize(blank, measured)["summaries"][0]
    assert combined["n_images"] == 2
    assert combined["n_biological_replicates"] == 1
    assert combined["mean"] == 64
    different = run(1, 1, recipe)
    with pytest.raises(ValueError, match="input channels"):
        summarize(blank, different)
    processed = run(1, 0, {"steps": [{"op": "gaussian", "sigma": 1.0}]})
    with pytest.raises(ValueError, match="object measurements"):
        summarize(processed)


def test_summary_compares_adaptive_settings_but_not_realized_counts_or_thresholds(tmp_path):
    from test_research_adaptive import _request

    from loci_engine.models import SegmentationSettings

    wb = Workbench(ResearchProject.create(tmp_path / "test.loci-study", "Adaptive"))
    fields = []
    for index in range(2):
        path = tmp_path / f"field{index}.tif"
        image = np.full((256, 256), 225 - index * 20, np.uint8)
        image[63:90, 63:90] = 25 + index * 10
        tifffile.imwrite(path, image)
        source = wb.import_native(str(path))
        wb.execute(
            "sample",
            {
                "id": source["id"],
                "data": {
                    "study": "Adaptive",
                    "sample": str(index),
                    "condition": "A",
                    "biological_replicate": f"R{index}",
                },
            },
        )
        fields.append(wb.execute("classical_run", _request(source["id"], 256, 256))["result"]["id"])
    request = {"purpose": "provisional", "result_ids": fields}
    assert wb.execute("study_summary", request)["summaries"][0]["n_images"] == 2
    changed = _request(source["id"], 256, 256, settings=SegmentationSettings(min_area_px=25))
    fields[1] = wb.execute("classical_run", changed)["result"]["id"]
    with pytest.raises(ValueError, match="methods"):
        wb.execute("study_summary", request)


def test_provisional_read_without_sample_metadata_measures_fields_only(tmp_path):
    wb = Workbench(ResearchProject.create(tmp_path / "fields.loci-study", "Fields"))
    path = tmp_path / "field.tif"
    data = np.zeros((16, 16), np.uint8)
    data[2:8, 4:8] = 70
    tifffile.imwrite(path, data)
    source = wb.import_native(str(path))
    result = wb.execute(
        "run_recipe",
        {
            "source_id": source["id"],
            "recipe": {"segmentation": {"method": "components", "threshold": 50}},
        },
    )["result"]
    request = {"result_ids": [result["id"]]}
    preview = wb.execute("study_summary", {**request, "purpose": "provisional"})
    assert preview["images_only"]
    assert preview["measure_kind"] == "area"
    assert preview["images"] == [
        {
            "source_id": source["id"],
            "result_id": result["id"],
            "revision": result["revision_hash"],
            "sample_revision": None,
            "mean": 24,
            "n_objects": 1,
        }
    ]
    assert not preview["summaries"]
    assert wb.project.documents("sample") == []
    assert wb.project.review_history(result["id"]) == []
    wb.project.review(result["id"], result["revision_hash"], "reviewed")
    with pytest.raises(ValueError, match="metadata"):
        wb.execute("study_summary", request)


def test_provisional_summary_keeps_review_history_counts_and_exclusions(tmp_path):
    workbench, _, left, right, _ = _prepare_runs(tmp_path)
    request = {"result_ids": [item["id"] for item in left], "purpose": "provisional"}
    project = workbench.project
    summary = workbench.execute("study_summary", request)
    assert summary["purpose"] == "provisional"
    assert summary["summaries"][0]["mean"] == 6
    assert summary["summaries"][0]["n_biological_replicates"] == 2
    assert [row["review"] for row in summary["record_audit"]] == [None, None]
    assert [row["revision_hash"] for row in summary["record_audit"]] == [
        item["revision_hash"] for item in left
    ]
    for item in left:
        assert project.review_history(item["id"]) == []
    with pytest.raises(ValueError, match="reviewed or explicitly excluded"):
        workbench.execute("study_summary", {**request, "purpose": "reviewed"})
    with pytest.raises(ValueError, match="reviewed or explicitly excluded"):
        workbench.execute("study_compare", _request(left, right))
    with pytest.raises(ValueError, match="purpose"):
        workbench.execute("study_summary", {**request, "purpose": True})
    with pytest.raises(ValueError, match="Duplicate source_id"):
        workbench.execute(
            "study_summary",
            {
                **request,
                "result_ids": [left[0]["id"], right[0]["id"]],
            },
        )

    project.review(left[0]["id"], left[0]["revision_hash"], "pending")
    project.review(left[1]["id"], left[1]["revision_hash"], "excluded")
    history = [project.review_history(row["id"]) for row in left]
    mixed = workbench.execute("study_summary", request)
    assert mixed["summaries"][0]["mean"] == 4
    assert mixed["summaries"][0]["n_biological_replicates"] == 1
    assert [row["review"]["disposition"] for row in mixed["record_audit"]] == [
        "pending",
        "excluded",
    ]
    assert [project.review_history(row["id"]) for row in left] == history
    project.review(left[0]["id"], left[0]["revision_hash"], "reviewed")
    approved = workbench.execute("study_summary", {"result_ids": request["result_ids"]})
    assert approved["summaries"] == mixed["summaries"]


def test_study_comparison_is_review_bound_exclusion_aware_and_reopenable(tmp_path):
    workbench, sources, left, right, _ = _prepare_runs(tmp_path)
    request = _request(left, right)
    with pytest.raises(ValueError, match="reviewed or explicitly excluded"):
        workbench.execute("study_compare", request)

    for result in left:
        workbench.project.review(result["id"], result["revision_hash"], "reviewed")
    workbench.project.review(right[0]["id"], right[0]["revision_hash"], "excluded")
    workbench.project.review(right[1]["id"], right[1]["revision_hash"], "reviewed")

    receipt = workbench.execute("study_compare", request)
    assert receipt["schema"] == "loci.study-run-comparison/v1"
    assert receipt["p_values"] is None
    assert receipt["independent_n_basis"].startswith("biological replicate means")
    assert receipt["left"]["summaries"] == [
        {
            "condition": "control",
            "mean": 6.0,
            "sd": pytest.approx(2.8284271247461903),
            "n_biological_replicates": 2,
            "n_objects": 2,
            "n_images": 2,
            "unassigned_images": 0,
            "unassigned_objects": 0,
        }
    ]
    assert receipt["right"]["summaries"][0]["mean"] == 8.0
    assert receipt["right"]["summaries"][0]["n_biological_replicates"] == 1
    assert receipt["comparisons"] == [
        {
            "condition": "control",
            "left_mean": 6.0,
            "right_mean": 8.0,
            "difference": 2.0,
            "left_n_biological_replicates": 2,
            "right_n_biological_replicates": 1,
        }
    ]
    assert receipt["right"]["record_audit"][0]["excluded"] is True
    assert [binding["result_id"] for binding in receipt["left"]["bindings"]] == [
        result["id"] for result in left
    ]
    assert [binding["revision_hash"] for binding in receipt["right"]["bindings"]] == [
        result["revision_hash"] for result in right
    ]
    assert [binding["source_sha256"] for binding in receipt["left"]["bindings"]] == [
        source["sha256"] for source in sources
    ]
    assert receipt["left"]["bindings"][0]["sample_document"] == {
        "revision": 1,
        "data": {
            "study": "Comparison study",
            "sample": "section-1",
            "condition": "control",
            "biological_replicate": "animal-1",
            "plate": "plate-1",
            "well": "A1",
        },
    }
    left_provenance = workbench.project.result(left[0]["id"])["provenance"]
    assert receipt["left"]["bindings"][0]["scope"] == {
        "selection": left_provenance["selection"],
        "geometry": left_provenance["geometry"],
    }
    assert len(receipt["receipt_sha256"]) == 64
    comparison_document = workbench.project.documents("comparison")
    assert len(comparison_document) == 1
    assert receipt["comparison_document"] == {
        "id": comparison_document[0]["id"],
        "revision": 1,
    }
    assert comparison_document[0]["data"]["receipt"] == {
        key: value for key, value in receipt.items() if key != "comparison_document"
    }
    assert workbench.snapshot()["comparisons"] == comparison_document

    reopened = Workbench(ResearchProject(workbench.project.root))
    assert reopened.execute("study_compare", request) == receipt
    assert reopened.project.documents("comparison") == comparison_document

    archive = tmp_path / "comparison-portable.zip"
    export_project(workbench.project, archive)
    imported = Workbench(import_project(archive, tmp_path / "comparison-imported.loci-study"))
    assert imported.project.documents("comparison") == comparison_document
    assert imported.snapshot()["comparisons"] == comparison_document
    assert imported.execute("study_compare", request) == receipt


def test_study_comparison_rejects_overlap_source_mismatch_and_method_mismatch(tmp_path):
    workbench, _, left, right, _ = _prepare_runs(tmp_path)
    for result in [*left, *right]:
        workbench.project.review(result["id"], result["revision_hash"], "reviewed")

    with pytest.raises(ValueError, match="only the calibrated measure metric"):
        workbench.execute(
            "study_summary",
            {"result_ids": [left[0]["id"]], "value": "voxel_count"},
        )
    with pytest.raises(ValueError, match="only the calibrated measure metric"):
        workbench.execute(
            "study_compare",
            {
                "left_result_ids": [left[0]["id"]],
                "right_result_ids": [right[0]["id"]],
                "value": "0.mean",
            },
        )

    with pytest.raises(ValueError, match="distinct result revisions"):
        workbench.execute(
            "study_compare",
            {
                "left_result_ids": [left[0]["id"]],
                "right_result_ids": [left[0]["id"]],
            },
        )

    with pytest.raises(ValueError, match="same exact source set"):
        workbench.execute(
            "study_compare",
            {
                "left_result_ids": [left[0]["id"]],
                "right_result_ids": [right[1]["id"]],
            },
        )

    alternate = workbench.execute(
        "run_recipe",
        {
            "source_id": left[0]["source_id"],
            "recipe": {"segmentation": {"method": "components", "threshold": 60}},
        },
    )["result"]
    workbench.project.review(alternate["id"], alternate["revision_hash"], "reviewed")
    with pytest.raises(ValueError, match="methods"):
        workbench.execute(
            "study_compare",
            {
                "left_result_ids": [left[0]["id"]],
                "right_result_ids": [alternate["id"]],
            },
        )

    cropped = workbench.execute(
        "run_recipe",
        {
            "source_id": left[0]["source_id"],
            "selection": {"x": 0, "y": 0, "width": 4, "height": 8},
            "recipe": {"segmentation": {"method": "components", "threshold": 50}},
        },
    )["result"]
    workbench.project.review(cropped["id"], cropped["revision_hash"], "reviewed")
    with pytest.raises(ValueError, match="per-source selection and geometry"):
        workbench.execute(
            "study_compare",
            {
                "left_result_ids": [left[0]["id"]],
                "right_result_ids": [cropped["id"]],
            },
        )


@pytest.mark.parametrize("attack", ["numeric", "binding-field", "sample-mismatch"])
def test_portable_comparison_validation_recomputes_exact_receipt(tmp_path, attack):
    workbench, _, left, right, _ = _prepare_runs(tmp_path)
    for result in [*left, *right]:
        workbench.project.review(result["id"], result["revision_hash"], "reviewed")
    workbench.execute("study_compare", _request(left, right))
    forged = copy.deepcopy(workbench.project.documents("comparison")[0])
    if attack == "numeric":
        forged["data"]["receipt"]["comparisons"][0]["difference"] = 999.0
    elif attack == "binding-field":
        forged["data"]["receipt"]["left"]["bindings"][0]["private_path"] = "/tmp/input"
    else:
        forged["data"]["receipt"]["right"]["bindings"][0]["sample_document"]["data"][
            "biological_replicate"
        ] = "animal-x"
        forged["data"]["receipt"]["right"]["replicates"][0][
            "biological_replicate"
        ] = "animal-x"
    unhashed = {
        key: value
        for key, value in forged["data"]["receipt"].items()
        if key != "receipt_sha256"
    }
    digest = hashlib.sha256(canonical_json(unhashed).encode()).hexdigest()
    forged["data"]["receipt"]["receipt_sha256"] = digest
    forged["id"] = digest[:32]
    results = {
        result["id"]: workbench.project.result(result["id"])
        for result in [*left, *right]
    }
    with pytest.raises(ValueError, match="reproducible|stale or invalid|sample metadata"):
        _validate_comparison_document(forged, results)
