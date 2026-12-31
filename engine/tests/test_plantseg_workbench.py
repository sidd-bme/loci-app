"""PlantSeg native ROI/halo, protected jobs, retained results and crop measurements."""

import copy
import csv
import hashlib
import json

import numpy as np
import pytest
import tifffile
from test_agent_policy import source_result_policy

from loci_engine import plantseg_decoder_runtime as decoder
from loci_engine import plantseg_ovules as boundary
from loci_engine import plantseg_workbench as plantseg
from loci_engine.agent_study import authorize_result
from loci_engine.plantseg_multicut import DECODER_PACKAGES, _decode
from loci_engine.research_action_registry import operation_catalog
from loci_engine.research_export import export_research_result
from loci_engine.research_interchange import export_project, import_project
from loci_engine.research_jobs import cancel_job, run_job, submit_job
from loci_engine.research_project import ResearchProject
from loci_engine.tapenade_runtime import APPROVED_BASES
from loci_engine.workbench import Workbench

CONTEXT = {"z": 0, "z_stop": 36, "y": 2, "x": 0, "width": 76, "height": 74}
CROP = [[4, 34], [8, 71], [3, 68]]


@pytest.fixture
def scene(tmp_path):
    raw = np.arange(2 * 2 * 36 * 76 * 78, dtype=np.uint32).reshape(2, 2, 36, 76, 78)
    raw = (raw % 997).astype(np.uint16)
    path = tmp_path / "plant.ome.tiff"
    tifffile.imwrite(
        path,
        raw,
        ome=True,
        photometric="minisblack",
        metadata={
            "axes": "TCZYX",
            "PhysicalSizeZ": 235,
            "PhysicalSizeY": 150,
            "PhysicalSizeX": 150,
            **{f"PhysicalSize{axis}Unit": "nm" for axis in "ZYX"},
        },
    )
    study = Workbench(ResearchProject.create(tmp_path / "study", "PlantSeg crop"))
    source = study.import_native(str(path))
    request = {
        "source_id": source["id"],
        "source_sha256": source["sha256"],
        "series": 0,
        "selection": {
            "t": 1,
            "c": 1,
            "level": 0,
            "z": 4,
            "z_stop": 34,
            "x": 3,
            "width": 65,
            "y": 10,
            "height": 63,
        },
    }
    try:
        yield study, request, path, raw[1, 1]
    finally:
        study.close()


def predict(raw, spacing, check):
    assert not raw.flags.writeable
    assert raw.shape == (36, 74, 76)
    assert tuple(spacing) == boundary.DS2_SPACING
    check()
    probability = np.full(raw.shape, 0.25, dtype="<f4")
    return boundary.BoundaryPrediction(
        probability,
        {
            **boundary.BOUNDARY_IDENTITY,
            "runtime": {
                **boundary.CPU_RUNTIME,
                "python": "3.12.13",
                "torch_build_sha256": "1" * 64,
            },
            "grid": boundary.preflight(raw.shape, raw.dtype, spacing),
            "normalization": {"basis": boundary.NORMALIZATION, "mean": 0.1, "std": 1.0},
            "raw_sha256": boundary.digest(raw),
            "boundary_sha256": boundary.digest(probability),
        },
    )


def decode(prediction, raw, *, spacing_zyx_um, crop_zyx, cancel_check):
    assert crop_zyx == CROP

    def partition(boundary_field, check):
        assert boundary_field.shape == raw.shape
        check()
        labels = np.zeros(raw.shape, np.uint32)
        labels[5:7, 10, 6] = 7
        labels[3:5, 11, 8] = 101001  # crosses the boundary of the analysis crop
        return labels, DECODER_PACKAGES, decoder._distribution_identity(APPROVED_BASES[0])

    return _decode(
        prediction,
        raw,
        spacing_zyx_um=spacing_zyx_um,
        crop_zyx=crop_zyx,
        run_partition=partition,
        cancel_check=cancel_check,
    )


def test_native_plantseg_retains_roi_and_replays_exact_cells(scene, monkeypatch, tmp_path):
    w, req, path, raw = scene
    source_before = hashlib.sha256(path.read_bytes()).hexdigest()
    monkeypatch.setattr(plantseg, "_predict", predict)
    monkeypatch.setattr(decoder, "run_plantseg_decoder", decode)
    job = submit_job(w, req, "plantseg-1", plantseg.OPERATION)
    out = run_job(w, job["id"])
    assert out["job"]["state"] == "succeeded"
    result = out["result"]
    result_id = result["id"]
    assert result["kind"] == plantseg.KIND
    assert result["object_count"] == 2
    assert result["method_label"] == "PlantSeg cells"
    assert result["selection"] == req["selection"]
    public = result["plantseg"]
    assert public["context_selection"] == {**req["selection"], **CONTEXT}
    assert public["crop_in_context_zyx"] == CROP
    assert public["halo_zyx"] == [[4, 2], [8, 3], [3, 8]]
    assert public["measurements_scope"] == "analysis-crop-only"
    assert public["crop_boundary_object_count"] == 1
    assert public["model_id"] == decoder.MODEL_ID
    assert public["series"] == 0
    contract = operation_catalog()[plantseg.OPERATION]
    assert contract["agent_execution"] == "task"
    assert [entry["id"] for entry in contract["agent_models"]] == [decoder.MODEL_ID]
    policy = source_result_policy(tmp_path, w.project, req["source_id"])
    with pytest.raises(PermissionError, match="native study"):
        authorize_result(policy, w, result_id)
    record = w.project.result(result_id)
    p = record["provenance"]
    receipt = p["plantseg"]["decoder"]
    assert receipt["boundary"]["raw_sha256"] == boundary.digest(raw[:, 2:76, :76])
    image = w.project.load_array(record["arrays"]["image"])
    np.testing.assert_array_equal(image, raw[4:34, 10:73, 3:68])
    assert boundary.digest(image) == receipt["raw_crop_sha256"]
    a, b = p["measurements"]
    assert [a["label"], b["label"]] == [7, 101001]
    assert [a["voxel_count"], b["voxel_count"]] == [2, 1]
    assert [a["touches_crop_border"], b["touches_crop_border"]] == [False, True]
    assert a["measure"] == pytest.approx(2 * 0.235 * 0.15**2)
    assert a["measure_unit"] == "um^3"
    assert a["centroid_index"] == [1.5, 2.0, 3.0]
    assert a["centroid_world_xyz"] == pytest.approx([0.9, 1.8, 1.2925])
    assert b["measure"] == pytest.approx(0.235 * 0.15**2)
    assert next(iter(a["intensity"].values()))["sum"] == int(raw[5, 12, 6]) + int(raw[6, 12, 6])
    assert next(iter(b["intensity"].values()))["sum"] == int(raw[4, 13, 8])
    assert hashlib.sha256(path.read_bytes()).hexdigest() == source_before

    reopened = Workbench(ResearchProject(w.project.root))
    try:
        assert reopened.project.result(result_id) == record
        reopened.project.review(result_id, record["revision_hash"], "reviewed")
        destination = tmp_path / "reviewed-plantseg"
        export_research_result(reopened.project, result_id, record["revision_hash"], destination)
        exported_labels = tifffile.imread(destination / "labels.ome.tif")
        np.testing.assert_array_equal(
            exported_labels, reopened.project.load_array(record["arrays"]["labels"])
        )
        with (destination / "objects.csv").open() as table:
            exported_rows = list(csv.DictReader(table))
        assert [row["touches_crop_border"] for row in exported_rows] == ["False", "True"]
        exported = json.loads((destination / "result.json").read_text())
        assert (
            exported["result"]["provenance"]["plantseg"]["measurements_scope"]
            == "analysis-crop-only"
        )
        assert "may represent truncated cells" in (destination / "methods.md").read_text()
        read = {"result_id": result_id, "revision_hash": record["revision_hash"]}
        context = reopened.execute("describe_result", read)
        assert "analysis-crop-only" in str(context["settings"])
        assert boundary.WEIGHTS_SHA256 in str(context["model"])
        assert decoder.SITE_SHA256 in str(context["runtime"])
        labels = reopened.execute("volume_labels", {**read, "source_id": req["source_id"], "t": 1})
        assert labels["data_sha256"] == receipt["labels_sha256"]
        bundle = tmp_path / "portable.zip"
        export_project(reopened.project, bundle)
        assert import_project(bundle, tmp_path / "roundtrip").result(result_id) == record
    finally:
        reopened.close()


@pytest.mark.parametrize(
    "change", ["source-hash", "series", "plane", "downsample-level", "context-size", "extra-field"]
)
def test_rejects_invalid_request_before_job(scene, change):
    w, req, _, _ = scene
    if change == "source-hash":
        req["source_sha256"] = "a" * 64
    elif change == "series":
        req["series"] = 1
    elif change == "plane":
        req["selection"].pop("z_stop")
    elif change == "downsample-level":
        req["selection"]["level"] = 1
    elif change == "context-size":
        req["selection"]["height"] = 20
    elif change == "extra-field":
        req["precomputed_labels"] = "alternate-file"
    with pytest.raises(ValueError):
        submit_job(w, req, "mismatch", plantseg.OPERATION)
    assert w.project.list_jobs() == []


def test_cancelled_decoder_cannot_publish_and_broad_grant_cannot_submit(scene, monkeypatch):
    w, req, _, _ = scene
    with pytest.raises(PermissionError, match="manual model selection"):
        submit_job(w, req, "broad", plantseg.OPERATION, owner={"policy_sha256": "a" * 64})
    job = submit_job(w, req, "cancel", plantseg.OPERATION)
    monkeypatch.setattr(plantseg, "_predict", predict)

    def cancel(*args, **kwargs):
        result = decode(*args, **kwargs)
        cancel_job(w.project, job["id"])
        return result

    monkeypatch.setattr(decoder, "run_plantseg_decoder", cancel)
    with pytest.raises(InterruptedError):
        run_job(w, job["id"])
    assert w.project.job(job["id"])["state"] == "cancelled"
    assert not w.project.list_results()


@pytest.mark.parametrize(
    "field", ["crop_border", "label_digest", "runtime", "halo", "platform", "torch"]
)
def test_revalidation_refuses_forged_measurements_or_provenance(scene, monkeypatch, field):
    w, req, _, _ = scene
    monkeypatch.setattr(plantseg, "_predict", predict)
    monkeypatch.setattr(decoder, "run_plantseg_decoder", decode)
    job = submit_job(w, req, "retain", plantseg.OPERATION)
    result = run_job(w, job["id"])["result"]
    record = copy.deepcopy(w.project.result(result["id"]))
    p = record["provenance"]
    if field == "crop_border":
        p["measurements"][1]["touches_crop_border"] = False
    elif field == "label_digest":
        p["plantseg"]["decoder"]["labels_sha256"] = "0" * 64
    elif field == "runtime":
        p["plantseg"]["decoder"]["runtime_distribution"]["python"] = "3.13.0"
    elif field in {"platform", "torch"}:
        from loci_engine import cpu_torch, runtime_windows

        receipt = p["plantseg"]["decoder"]
        receipt["runtime_distribution"] = decoder._distribution_identity(
            runtime_windows.archives.BASE_SHA256
        )
        rt = receipt["boundary"]["runtime"]
        rt["torch"] = cpu_torch.WINDOWS[0]
        w.project.validate_result_arrays(record)
        rt["torch"] = cpu_torch.BASE[0] if field == "platform" else "2.13.0+cu130"
    elif field == "halo":
        p["plantseg"]["context_selection"]["width"] += 1
    with pytest.raises(ValueError, match="PlantSeg"):
        if field == "halo":
            plantseg.validate_source(record, w.project.source(req["source_id"]))
        else:
            w.project.validate_result_arrays(record)


def test_preflight_checks_stage_positions_in_the_context_outside_the_roi(scene):
    w, req, _, _ = scene
    source = copy.deepcopy(w.project.source(req["source_id"]))
    source["metadata"]["plane_positions"] = [
        {
            "z": z,
            "t": 1,
            "c": 1,
            "position_xyz": [None, None, value],
            "position_micrometres_xyz": [None, None, value],
        }
        for z, value in [(0, 0.0), (1, 0.7)]
    ]
    with pytest.raises(ValueError, match="OME plane positions disagree"):
        plantseg._native_context(source, req)


def test_preview_runs_on_native_selection_without_storing_results(monkeypatch, scene):
    w, req, _, _ = scene
    monkeypatch.setattr(plantseg, "_predict", predict)
    monkeypatch.setattr(decoder, "run_plantseg_decoder", decode)
    operation = "plantseg_preview"
    with pytest.raises(PermissionError):
        submit_job(w, req, "assistant-preview", operation, owner={"policy_sha256": "a" * 64})

    def reject_storage(*args, **kwargs):
        raise AssertionError("Preview attempted to create a result artifact")

    monkeypatch.setattr(w.project, "store_array", reject_storage)
    output = run_job(w, submit_job(w, req, "manual-preview", operation)["id"])
    assert output["job"]["state"] == "succeeded" and output["job"]["result_ids"] == []
    assert output["request"] == req and output["receipt"]
    assert len(output["layers"]) == 1
    assert all(layer["overlay"].startswith("data:image/png;base64,") for layer in output["layers"])
    assert not w.project.list_results()
