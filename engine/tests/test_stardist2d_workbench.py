"""Registered source, preview, durable execution, review, correction, and reopen for StarDist 2D."""

import copy
import hashlib
import os
from pathlib import Path

import numpy as np
import pytest
import tifffile

from loci_engine import stardist2d_backend as backend
from loci_engine import stardist2d_workbench as sw
from loci_engine.research_interchange import export_project, import_project
from loci_engine.research_jobs import cancel_job, run_job, submit_job
from loci_engine.research_project import ResearchProject
from loci_engine.research_rpc import dispatch_research
from loci_engine.tapenade_runtime import BASE_SHA256, PUBLISHER_BASE_SHA256
from loci_engine.workbench import Workbench


@pytest.fixture
def scene(tmp_path):
    raw = np.arange(2 * 2 * 3 * 48 * 64, dtype=np.uint16).reshape(2, 2, 3, 48, 64)
    path = tmp_path / "fluo.ome.tif"
    tifffile.imwrite(
        path,
        raw,
        ome=True,
        photometric="minisblack",
        metadata={
            "axes": "TCZYX",
            "PhysicalSizeX": 0.5,
            "PhysicalSizeY": 0.5,
            "PhysicalSizeZ": 1.0,
            "PhysicalSizeXUnit": "um",
            "PhysicalSizeYUnit": "um",
            "PhysicalSizeZUnit": "um",
        },
    )
    w = Workbench(ResearchProject.create(tmp_path / "study", "Native StarDist 2D"))
    source = w.import_native(str(path))
    request = {
        "source_id": source["id"],
        "source_sha256": source["sha256"],
        "series": 0,
        "selection": dict(t=1, c=1, z=2, x=4, y=6, width=40, height=36, level=0),
        "prob_thresh": backend.DEFAULT_PROB_THRESH,
        "nms_thresh": backend.DEFAULT_NMS_THRESH,
    }
    yield w, request, path, raw[1, 1, 2, 6:42, 4:44]
    w.close()


def test_double(image, *, model_id, prob_thresh, nms_thresh, cancel_check):
    """Synthetic model boundary only. Raw geometry/measurements are checked independently."""
    assert image.ndim == 2
    assert not image.flags.writeable
    cancel_check()
    labels = np.zeros(image.shape, np.uint32)
    labels[2:5, 3:6] = 1
    labels[10:12, 12:15] = 2
    identity = {
        "model_id": backend.MODEL_ID,
        "model_version": backend.MODEL_VERSION,
        "model_source": backend.MODEL_SOURCE,
        "model_license": backend.MODEL_LICENSE,
        "weights_sha256": backend.MODEL_FILES["weights_best.h5"][1],
        "archive_sha256": backend.ARCHIVE_SHA256,
    }
    if model_id == backend.DSB2018.model_id:
        identity = backend.DSB2018.identity()
    else:
        assert model_id == backend.MODEL_ID
    return labels, {
        **identity,
        "runtime": backend.RUNTIME_VERSIONS,
        "runtime_files_sha256": backend.SITE_SHA256,
        "python_sha256": backend.PYTHON_SHA256,
        "base_libraries_sha256": BASE_SHA256,
        "parameters": {
            "axes": "YX",
            "normalization": "global 1st and 99.8th percentiles, linear float32, unclipped",
            "percentile_window": np.percentile(
                image.astype(np.float64, copy=False), [1, 99.8]
            ).tolist(),
            "prob_thresh": prob_thresh,
            "nms_thresh": nms_thresh,
            "n_tiles": backend.compute_tiles_yx(image.shape),
            "seed": 0,
            "device": "CPU",
        },
        "shape_yx": list(image.shape),
        "input_dtype": image.dtype.str,
        "input_pixel_sha256": hashlib.sha256(image.tobytes()).hexdigest(),
        "output_dtype": "uint32",
        "output_sha256": hashlib.sha256(labels.tobytes()).hexdigest(),
    }


test_double.__test__ = False


@pytest.mark.parametrize("model", [None, backend.VERSATILE, backend.DSB2018])
def test_preview_is_non_mutating_and_returns_overlay(monkeypatch, scene, model):
    w, req, _, _ = scene
    if model:
        req["model_id"] = model.model_id
    monkeypatch.setattr(backend, "run_stardist2d", test_double)
    job = submit_job(w, req, "preview-pilot", "stardist2d_preview")
    output = run_job(w, job["id"])
    assert output["job"]["state"] == "succeeded"
    assert {k: output[k] for k in ("source_id", "source_sha256", "series")} == {
        k: req[k] for k in ("source_id", "source_sha256", "series")
    }
    assert len(w.project.list_results()) == 0
    assert output["preview_overlay"].startswith("data:image/png;base64,")
    assert output["object_count"] == 2
    assert output["foreground_pixels"] == 15
    assert output["selection"] == req["selection"]
    assert output["stardist2d"]["model_id"] == (model or backend.VERSATILE).model_id


@pytest.mark.parametrize("base_sha256", [BASE_SHA256, PUBLISHER_BASE_SHA256])
@pytest.mark.parametrize("dsb", [False, True])
def test_run_review_correct_reopen_and_portable(monkeypatch, scene, tmp_path, base_sha256, dsb):
    w, req, _, raw = scene
    if dsb:
        req["model_id"] = "stardist-2d-paper-dsb2018"

    def run(image, **settings):
        labels, receipt = test_double(image, **settings)
        receipt["base_libraries_sha256"] = base_sha256
        return labels, receipt

    monkeypatch.setattr(backend, "run_stardist2d", run)
    job = submit_job(w, req, "native-stardist2d", "stardist2d_segment")
    output = run_job(w, job["id"])
    assert output["job"]["state"] == "succeeded"
    summary = output["result"]
    assert summary["method_label"] == "StarDist 2D nuclei"
    assert summary["kind"] == "stardist-nuclei-2d"
    assert len(w.project.list_results()) == 1
    record = w.project.result(summary["id"])
    p = record["provenance"]
    assert summary["stardist2d"] == p["stardist2d"]
    assert p["selection"] == req["selection"] and p["series"] == 0
    np.testing.assert_array_equal(w.project.load_array(record["arrays"]["image"]), raw)
    one, two = p["measurements"]
    name = next(iter(one["intensity"]))
    assert one["label"] == 1 and one["voxel_count"] == 9
    assert one["intensity"][name]["sum"] == int(raw[2:5, 3:6].sum())
    assert one["measure"] == pytest.approx(9 * 0.25) and one["measure_unit"] == "um^2"
    assert two["label"] == 2 and two["voxel_count"] == 6
    assert two["intensity"][name]["sum"] == int(raw[10:12, 12:15].sum())

    # Human review binds to exact revision hash.
    review = w.project.review(
        record["id"], record["revision_hash"], "reviewed", actor="human", reason="Nuclei verified"
    )
    assert review["disposition"] == "reviewed"

    # Human correction creates a separate corrected-labels child and leaves parent immutable.
    info = w.execute(
        "correction_info", {"result_id": record["id"], "revision_hash": record["revision_hash"]}
    )
    edit_job = submit_job(
        w,
        {
            "result_id": record["id"],
            "revision_hash": record["revision_hash"],
            "operations": [
                {"op": "delete", "label": 2, "expected_input_sha256": info["label_sha256"]}
            ],
        },
        "correct-stardist2d",
        "correct_result",
    )
    edited = run_job(w, edit_job["id"])
    assert edited["job"]["state"] == "succeeded"
    child = w.project.result(edited["result"]["id"])
    assert child["kind"] == "corrected-labels"
    assert child["parent_id"] == record["id"]
    assert len(child["provenance"]["measurements"]) == 1
    assert child["provenance"]["measurements"][0]["label"] == 1
    assert child["provenance"]["measurements"][0]["intensity"][name]["sum"] == int(
        raw[2:5, 3:6].sum()
    )

    reopened = Workbench(ResearchProject(w.project.root))
    try:
        context = reopened.execute(
            "describe_result", {"result_id": record["id"], "revision_hash": record["revision_hash"]}
        )
        weights_prefix = "784816ab" if dsb else "42202bd2"
        assert weights_prefix in str(context["model"]) and "tensorflow" in str(context["runtime"])
        assert reopened.project.result(record["id"]) == record
        assert reopened.project.review_state(record["id"])["disposition"] == "reviewed"
        assert reopened.project.result(child["id"]) == child
        archive = tmp_path / "portable.zip"
        export_project(reopened.project, archive)
        portable = import_project(archive, tmp_path / "restored")
        assert portable.result(record["id"]) == record
        assert portable.result(child["id"]) == child
    finally:
        reopened.close()
    assert submit_job(w, req, "native-stardist2d", "stardist2d_segment")["id"] == job["id"]


def test_summary_uses_same_stardist_procedure_across_different_fields(monkeypatch, tmp_path):
    monkeypatch.setattr(backend, "run_stardist2d", test_double)
    wb = Workbench(ResearchProject.create(tmp_path / "study", "StarDist 2D summaries"))
    try:
        fields = []
        for index, scale in enumerate([1, 4]):
            path = tmp_path / f"field-{index}.tif"
            pixels = np.arange(64 * 80, dtype=np.uint16).reshape(64, 80) * scale
            tifffile.imwrite(path, pixels, photometric="minisblack")
            fields.append(wb.import_native(str(path)))

        def run_field(field, tag, threshold=backend.DEFAULT_PROB_THRESH):
            request = {
                "source_id": field["id"],
                "source_sha256": field["sha256"],
                "series": 0,
                "selection": dict(t=0, c=0, z=0, x=0, y=0, width=80, height=64, level=0),
                "prob_thresh": threshold,
                "nms_thresh": backend.DEFAULT_NMS_THRESH,
            }
            job = submit_job(wb, request, tag, "stardist2d_segment")
            return run_job(wb, job["id"])["result"]["id"]

        ids = [run_field(field, f"field-{i}") for i, field in enumerate(fields)]
        request = {"purpose": "provisional", "result_ids": ids}
        summary = wb.execute("study_summary", request)
        assert [row["mean"] for row in summary["images"]] == [7.5, 7.5]
        ids[1] = run_field(fields[1], "different-threshold", 0.65)
        with pytest.raises(ValueError, match="methods"):
            wb.execute("study_summary", request)
    finally:
        wb.close()


def test_uncalibrated_plane_uses_pixel_area_units(monkeypatch, tmp_path):
    raw = np.arange(64 * 80, dtype=np.uint8).reshape(64, 80)
    path = tmp_path / "plain.tif"
    tifffile.imwrite(path, raw, photometric="minisblack")
    w = Workbench(ResearchProject.create(tmp_path / "study", "Uncalibrated StarDist 2D"))
    try:
        source = w.import_native(str(path))
        req = {
            "source_id": source["id"],
            "source_sha256": source["sha256"],
            "series": 0,
            "selection": dict(t=0, c=0, z=0, x=0, y=0, width=80, height=64, level=0),
            "prob_thresh": backend.DEFAULT_PROB_THRESH,
            "nms_thresh": backend.DEFAULT_NMS_THRESH,
        }
        monkeypatch.setattr(backend, "run_stardist2d", test_double)
        job = submit_job(w, req, "uncal", "stardist2d_segment")
        output = run_job(w, job["id"])
        assert output["job"]["state"] == "succeeded"
        record = w.project.result(output["result"]["id"])
        assert record["provenance"]["measurements"][0]["measure_unit"] == "pixel^2"
        assert record["provenance"]["measurements"][0]["measure"] == pytest.approx(9.0)
    finally:
        w.close()


@pytest.mark.parametrize(
    "mutation", ["source", "channel", "crop", "series", "level", "prob", "nms", "extra"]
)
def test_invalid_request_refused_before_backend(scene, mutation):
    w, req, _, _ = scene
    if mutation == "source":
        req["source_sha256"] = "b" * 64
    elif mutation == "channel":
        req["selection"]["c"] = 9
    elif mutation == "crop":
        req["selection"]["width"] = 16
    elif mutation == "series":
        req["series"] = 1
    elif mutation == "level":
        req["selection"]["level"] = 1
    elif mutation == "prob":
        req["prob_thresh"] = 0.0
    elif mutation == "nms":
        req["nms_thresh"] = 1.0
    elif mutation == "extra":
        req["path"] = "/tmp/model.zip"
    with pytest.raises(ValueError):
        submit_job(w, req, f"invalid-{mutation}", "stardist2d_segment")


def test_cancellation_publishes_no_result_and_tamper_fails_reopen(monkeypatch, scene):
    w, req, _, _ = scene

    def cancelled_run(image, *, model_id, prob_thresh, nms_thresh, cancel_check):
        cancel_job(w.project, job["id"])
        cancel_check(force=True)
        pytest.fail("cancellation did not stop execution")

    monkeypatch.setattr(backend, "run_stardist2d", cancelled_run)
    job = submit_job(w, req, "cancel-run", "stardist2d_segment")
    with pytest.raises(InterruptedError):
        run_job(w, job["id"])
    assert w.project.job(job["id"])["state"] == "cancelled"
    assert w.project.list_results() == []

    monkeypatch.setattr(backend, "run_stardist2d", test_double)
    job2 = submit_job(w, req, "valid-run", "stardist2d_segment")
    result = run_job(w, job2["id"])["result"]
    record = w.project.result(result["id"])
    for key, value in backend.DSB2018.identity().items():
        if value != record["provenance"]["stardist2d"][key]:
            substituted = copy.deepcopy(record)
            substituted["provenance"]["stardist2d"][key] = value
            with pytest.raises(ValueError, match="runtime identity"):
                sw.validate_record(substituted)
    wrong_runtime = copy.deepcopy(record)
    wrong_runtime["provenance"]["stardist2d"]["base_libraries_sha256"] = "0" * 64
    with pytest.raises(ValueError, match="runtime identity"):
        sw.validate_arrays(
            wrong_runtime, {k: w.project.load_array(d) for k, d in record["arrays"].items()}
        )
    tampered = copy.deepcopy(record)
    tampered["provenance"]["stardist2d"]["parameters"]["n_tiles"] = [4, 4]
    with pytest.raises(ValueError):
        sw.validate_arrays(
            tampered,
            {k: w.project.load_array(d) for k, d in record["arrays"].items()},
        )
    corrupted_labels = w.project.load_array(record["arrays"]["labels"]).copy()
    corrupted_labels[0, 0] = 99
    with pytest.raises(ValueError, match="disagree"):
        sw.validate_arrays(
            record,
            {"image": w.project.load_array(record["arrays"]["image"]), "labels": corrupted_labels},
        )


def test_rpc_setup_dispatch(monkeypatch, tmp_path):
    monkeypatch.setattr(backend, "stardist2d_status", lambda: {"ready": False})
    assert dispatch_research("research_stardist2d_status", {}) == {"ready": False}
    for method, fn in (
        ("register", "register_stardist2d_runtime"),
        ("install", "install_stardist2d_model"),
    ):

        def setup(path, m=method, **kwargs):
            assert kwargs == ({"model_id": backend.MODEL_ID} if m == "install" else {})
            return {"called": m, "path": path}

        monkeypatch.setattr(backend, fn, setup)
        assert dispatch_research("research_stardist2d_" + method, {"path": str(tmp_path)}) == {
            "called": method,
            "path": str(tmp_path),
        }
        with pytest.raises(ValueError):
            dispatch_research("research_stardist2d_" + method, {})


def test_source_only_delegation_confers_no_stardist2d_or_child_access(scene, monkeypatch, tmp_path):
    from test_agent_policy import source_result_policy

    from loci_engine.agent_study import authorize_result

    w, req, _, _ = scene
    monkeypatch.setattr(backend, "run_stardist2d", test_double)
    job = submit_job(w, req, "native-only", "stardist2d_segment")
    result = run_job(w, job["id"])["result"]
    policy = source_result_policy(tmp_path, w.project, req["source_id"])
    with pytest.raises(PermissionError, match="native study inspection"):
        authorize_result(policy, w, result["id"])
    info = w.execute(
        "correction_info", {"result_id": result["id"], "revision_hash": result["revision_hash"]}
    )
    edit_job = submit_job(
        w,
        {
            "result_id": result["id"],
            "revision_hash": result["revision_hash"],
            "operations": [
                {"op": "delete", "label": 2, "expected_input_sha256": info["label_sha256"]}
            ],
        },
        "native-child",
        "correct_result",
    )
    child = run_job(w, edit_job["id"])["result"]
    with pytest.raises(PermissionError, match="native study inspection"):
        authorize_result(policy, w, child["id"])


def test_real_original_sample_end_to_end_workbench(tmp_path, monkeypatch):
    from PIL import Image

    archive = os.environ.get("LOCI_STARDIST2D_ARCHIVE")
    env = os.environ.get("LOCI_STARDIST2D_REFERENCE_VENV")
    if not archive or not env:
        pytest.skip("Set both opt-in StarDist 2D archive and verified runtime paths.")
    example = (
        Path(__file__).resolve().parents[2]
        / "desktop/src/renderer/model-zoo/examples/stardist-2d-versatile-fluo"
    )
    source_path = example / "source.png"
    truth = np.asarray(Image.open(example / "prediction.png"))
    raw = np.asarray(Image.open(source_path))
    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path / "models"))
    backend.register_stardist2d_runtime(env)
    backend.install_stardist2d_model(archive)

    w = Workbench(ResearchProject.create(tmp_path / "real-study", "StarDist 2D Original Sample"))
    try:
        source = w.import_native(str(source_path))
        pilot_req = {
            "source_id": source["id"],
            "source_sha256": source["sha256"],
            "series": 0,
            "selection": dict(t=0, c=0, z=0, x=192, y=128, width=256, height=256, level=0),
            "prob_thresh": backend.DEFAULT_PROB_THRESH,
            "nms_thresh": backend.DEFAULT_NMS_THRESH,
        }
        pjob = submit_job(w, pilot_req, "pilot-256", "stardist2d_preview")
        preview = run_job(w, pjob["id"])
        assert preview["job"]["state"] == "succeeded"
        assert preview["object_count"] > 0
        assert preview["preview_overlay"].startswith("data:image/png;base64,")
        assert len(w.project.list_results()) == 0

        full_req = {
            **pilot_req,
            "selection": dict(t=0, c=0, z=0, x=0, y=0, width=640, height=512, level=0),
        }
        job = submit_job(w, full_req, "full-original", "stardist2d_segment")
        output = run_job(w, job["id"])
        assert output["job"]["state"] == "succeeded"
        record = w.project.result(output["result"]["id"])
        labels = w.project.load_array(record["arrays"]["labels"])
        assert np.array_equal(labels, truth)
        rows = record["provenance"]["measurements"]
        assert len(rows) == 48
        assert sum(r["voxel_count"] for r in rows) == 46_727
        ch_name = next(iter(rows[0]["intensity"]))
        assert sum(r["intensity"][ch_name]["sum"] for r in rows) == int(raw[truth > 0].sum())

        w.project.review(
            record["id"], record["revision_hash"], "reviewed", actor="human", reason="Matches ref"
        )
    finally:
        w.close()

    reopened = Workbench(ResearchProject(tmp_path / "real-study"))
    try:
        saved = reopened.project.result(record["id"])
        assert saved == record
        assert reopened.project.review_state(record["id"])["disposition"] == "reviewed"
    finally:
        reopened.close()


@pytest.mark.parametrize("model_id", [None, 0, [], "", "../stardist-2d-versatile-fluo"])
def test_unknown_checkpoint_fails_before_setup_or_submission(
    scene, model_id, monkeypatch, tmp_path
):
    w, req, _, _ = scene
    home = tmp_path / "models"
    monkeypatch.setenv("LOCI_MODEL_HOME", str(home))
    for method, params in (("status", {}), ("install", {"path": "example.zip"})):
        with pytest.raises(ValueError, match="model identity"):
            dispatch_research("research_stardist2d_" + method, {**params, "model_id": model_id})
    assert not home.exists()
    for operation in ("stardist2d_preview", "stardist2d_segment"):
        with pytest.raises(ValueError, match="model identity"):
            submit_job(w, {**req, "model_id": model_id}, "bad-selection", operation)


@pytest.mark.parametrize("operation", ["stardist2d_preview", "stardist2d_segment"])
@pytest.mark.parametrize("substitution", ["model", "archive", "threshold"])
def test_substituted_receipt_cannot_preview_or_publish(monkeypatch, scene, operation, substitution):
    w, req, _, _ = scene
    req["model_id"] = backend.DSB2018.model_id

    def substitute(image, **settings):
        labels, receipt = test_double(image, **settings)
        if substitution == "model":
            receipt.update(backend.VERSATILE.identity())
        elif substitution == "archive":
            receipt["archive_sha256"] = backend.ARCHIVE_SHA256
        else:
            receipt["parameters"]["nms_thresh"] = 0.8
        return labels, receipt

    monkeypatch.setattr(backend, "run_stardist2d", substitute)
    job = submit_job(w, req, "wrong-checkpoint", operation)
    with pytest.raises(ValueError, match="requested model|runtime identity"):
        run_job(w, job["id"])
    assert w.project.list_results() == []
