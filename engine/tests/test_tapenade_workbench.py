"""Registered source, durable execution and independently counted native result voxels."""

import copy
import hashlib
import os

import numpy as np
import pytest
import tifffile

from loci_engine import tapenade_backend as backend
from loci_engine import tapenade_workbench as tw
from loci_engine.research_interchange import export_project, import_project
from loci_engine.research_jobs import cancel_job, run_job, submit_job
from loci_engine.research_project import ResearchProject
from loci_engine.research_rpc import dispatch_research
from loci_engine.tapenade_runtime import APPROVED_BASES
from loci_engine.workbench import Workbench


@pytest.fixture
def scene(tmp_path):
    raw = np.arange(2 * 2 * 17 * 34 * 36, dtype=np.uint16).reshape(2, 2, 17, 34, 36)
    path = tmp_path / "raw.ome.tif"
    tifffile.imwrite(
        path,
        raw,
        ome=True,
        photometric="minisblack",
        metadata={
            "axes": "TCZYX",
            **{f"PhysicalSize{k}": 700 for k in "XYZ"},
            **{f"PhysicalSize{k}Unit": "nm" for k in "XYZ"},
        },
    )
    w = Workbench(ResearchProject.create(tmp_path / "study", "Native Tapenade"))
    source = w.import_native(str(path))
    request = {
        "source_id": source["id"],
        "source_sha256": source["sha256"],
        "series": 0,
        "selection": dict(t=1, c=1, z=1, z_stop=17, x=2, y=1, width=32, height=32, level=0),
    }
    yield w, request, path, raw[1, 1, 1:17, 1:33, 2:34]
    w.close()


def test_double(image, spacing, *, cancel_check):
    """Synthetic model boundary only. Raw geometry/measurements are checked independently."""
    assert image.shape == (16, 32, 32) and tuple(spacing) == pytest.approx((0.7, 0.7, 0.7))
    assert not image.flags.writeable
    cancel_check()
    labels = np.zeros(image.shape, np.uint32)
    labels[1, 2, 3] = labels[2, 2, 3] = 7
    labels[-1, -1, -1] = 100001
    return labels, {
        "model_id": backend.MODEL_ID,
        "model_version": "Zenodo 14748083",
        "model_source": "https://doi.org/10.5281/zenodo.14748083",
        "model_license": "CC-BY-4.0",
        "weights_sha256": backend.MODEL_FILES["weights_best.h5"][1],
        "archive_sha256": backend.ARCHIVE_SHA256,
        "runtime": backend.RUNTIME_VERSIONS,
        "runtime_files_sha256": backend.SITE_SHA256,
        "python_sha256": backend.PYTHON_SHA256,
        "base_libraries_sha256": backend.BASE_SHA256,
        "parameters": {
            "axes": "ZYX",
            "spacing_um_zyx": list(spacing),
            "normalization": "global 1st and 99.8th percentiles, linear float32, clipped [0,1]",
            "percentile_window": np.percentile(
                image.astype(np.float64, copy=False), [1, 99.8]
            ).tolist(),
            "prob_thresh": 0.465262536359377,
            "nms_thresh": 0.30000000000000004,
            "n_tiles": [1, 1, 1],
            "seed": 0,
            "device": "CPU",
        },
        "shape_zyx": list(image.shape),
        "input_dtype": image.dtype.str,
        "input_voxel_sha256": hashlib.sha256(image.tobytes()).hexdigest(),
        "output_dtype": "uint32",
        "output_sha256": hashlib.sha256(labels.tobytes()).hexdigest(),
    }


test_double.__test__ = False


@pytest.mark.parametrize(
    "observed_base", (*APPROVED_BASES, backend.runtime_windows.archives.BASE_SHA256)
)
def test_run_reopen_and_portable(monkeypatch, scene, tmp_path, observed_base):
    w, req, _, raw = scene

    if observed_base == backend.runtime_windows.archives.BASE_SHA256:
        monkeypatch.setitem(backend.runtime_windows.SITE_DIGESTS, "stardist", "c" * 64)

    def run(*args, **kwargs):
        labels, receipt = test_double(*args, **kwargs)
        receipt["base_libraries_sha256"] = observed_base
        if observed_base == backend.runtime_windows.archives.BASE_SHA256:
            receipt.update(
                python_sha256=backend.runtime_windows.archives.PYTHON_SHA256,
                runtime_files_sha256="c" * 64,
            )
        return labels, receipt

    monkeypatch.setattr(backend, "run_tapenade", run)
    job = submit_job(w, req, "native-tapenade", "tapenade_segment")
    output = run_job(w, job["id"])
    assert output["job"]["state"] == "succeeded"
    summary = output["result"]
    assert summary["method_label"] == "Tapenade StarDist3D nuclei"
    assert len(w.project.list_results()) == 1
    record = w.project.result(summary["id"])
    p = record["provenance"]
    assert summary["tapenade"] == p["tapenade"]
    assert p["tapenade"]["base_libraries_sha256"] == observed_base
    assert p["selection"] == req["selection"] and p["series"] == 0
    np.testing.assert_array_equal(w.project.load_array(record["arrays"]["image"]), raw)
    one, two = p["measurements"]
    name = next(iter(one["intensity"]))
    assert one["label"] == 7 and one["voxel_count"] == 2
    assert one["intensity"][name]["sum"] == int(raw[1, 2, 3]) + int(raw[2, 2, 3])
    np.testing.assert_allclose(one["centroid_index"], [1.5, 2, 3])
    np.testing.assert_allclose(one["centroid_world_xyz"], [3.5, 2.1, 1.75])
    assert one["measure"] == pytest.approx(2 * 0.7**3) and one["measure_unit"] == "um^3"
    assert two["label"] == 100001 and two["intensity"][name]["sum"] == int(raw[-1, -1, -1])
    query = dict(
        source_id=req["source_id"], result_id=record["id"], revision_hash=record["revision_hash"]
    )
    reopened = Workbench(ResearchProject(w.project.root))
    try:
        context = reopened.execute(
            "describe_result", {k: v for k, v in query.items() if k != "source_id"}
        )
        assert "f5e2baa8" in str(context["model"]) and "tensorflow" in str(context["runtime"])
        vol = reopened.execute("volume_labels", {**query, "t": 1})
        assert vol["data_sha256"] == p["tapenade"]["output_sha256"]
        assert reopened.project.result(record["id"]) == record
        archive = tmp_path / "portable.zip"
        export_project(reopened.project, archive)
        portable = import_project(archive, tmp_path / "restored")
        assert portable.result(record["id"]) == record
    finally:
        reopened.close()
    assert submit_job(w, req, "native-tapenade", "tapenade_segment")["id"] == job["id"]


@pytest.mark.parametrize(
    "mutation", ["source", "channel", "geometry", "crop", "series", "labels-path", "level", "type"]
)
def test_invalid_request_refused_before_backend(scene, mutation):
    w, req, _, _ = scene
    if mutation == "source":
        req["source_sha256"] = "b" * 64
    if mutation == "channel":
        req["selection"]["c"] = 2
    if mutation == "geometry":
        req["selection"].pop("z_stop")
    if mutation == "crop":
        req["selection"]["height"] = 31
    if mutation == "series":
        req["series"] = 1
    if mutation == "labels-path":
        req["labels_path"] = "provided-mask.tif"
    if mutation == "level":
        req["selection"]["level"] = 1
    if mutation == "type":
        req["selection"]["t"] = True
    with pytest.raises(ValueError):
        submit_job(w, req, "invalid", "tapenade_segment")
    assert w.project.list_jobs() == []


@pytest.mark.parametrize(
    "bad",
    [
        "cancel",
        "source",
        "channel",
        "dtype",
        "hash",
        "parameters",
        "runtime",
        "normalization",
        "base",
    ],
)
def test_concurrent_changes_and_invalid_outputs_never_publish(scene, monkeypatch, bad):
    w, req, path, _ = scene

    def run(*args, **kwargs):
        labels, receipt = test_double(*args, **kwargs)
        if bad == "base":
            receipt["base_libraries_sha256"] = "0" * 64
        elif bad == "cancel":
            cancel_job(w.project, job["id"])
        elif bad == "source":
            with path.open("ab") as stream:
                stream.write(b"changed")
        elif bad == "channel":
            channels = w.channel_metadata(req["source_id"])["channels"]
            channels[1]["name"] = "new declaration"
            w.execute(
                "save_channels",
                {"source_id": req["source_id"], "channels": channels, "expected_revision": 0},
            )
        elif bad == "dtype":
            labels = labels.astype(np.uint16)
        elif bad == "hash":
            receipt["output_sha256"] = "e" * 64
        elif bad == "parameters":
            receipt["parameters"]["prob_thresh"] = 0.5
        elif bad == "runtime":
            receipt["runtime"] = {**receipt["runtime"], "tensorflow": "unverified"}
        elif bad == "normalization":
            receipt["parameters"]["percentile_window"] = [1, 2]
        return labels, receipt

    monkeypatch.setattr(backend, "run_tapenade", run)
    job = submit_job(w, req, "interrupt", "tapenade_segment")
    with pytest.raises((ValueError, RuntimeError, InterruptedError)):
        run_job(w, job["id"])
    assert w.project.job(job["id"])["state"] == ("cancelled" if bad == "cancel" else "failed")
    assert w.project.list_results() == []


def test_retained_rows_and_grid_are_checked(scene, monkeypatch):
    w, req, _, _ = scene
    monkeypatch.setattr(backend, "run_tapenade", test_double)
    job = submit_job(w, req, "retained", "tapenade_segment")
    summary = run_job(w, job["id"])["result"]
    record = w.project.result(summary["id"])
    changed = copy.deepcopy(record)
    changed["provenance"]["measurements"][0]["voxel_count"] += 1
    with pytest.raises(ValueError, match="measurements"):
        tw.validate_project_arrays(w.project, changed)
    changed = copy.deepcopy(record)
    changed["provenance"]["geometry"]["affine"][0][3] += 700
    with pytest.raises(ValueError, match="grid"):
        tw.validate_source(changed, w.project.source(req["source_id"]))


def test_optin_native_status_and_setup_methods(monkeypatch, tmp_path):
    monkeypatch.setattr(backend, "tapenade_status", lambda: {"ready": False})
    assert dispatch_research("research_tapenade_status", {}) == {"ready": False}
    for method, helper in (
        ("register", "register_tapenade_runtime"),
        ("install", "install_tapenade_model"),
    ):
        monkeypatch.setattr(backend, helper, lambda path: {"ready": path == str(tmp_path)})
        assert dispatch_research("research_tapenade_" + method, {"path": str(tmp_path)}) == {
            "ready": True
        }
        with pytest.raises(ValueError):
            dispatch_research("research_tapenade_" + method, {})


@pytest.mark.skipif(
    not os.getenv("LOCI_TEST_TAPENADE_SOURCE"),
    reason="requires opt-in pinned runtime, weights and reference source",
)
def test_real_registered_zenodo_volume(tmp_path):
    # The reference is an independently retained prediction on this exact raw crop.
    # Only the original scalar TIFF enters the running workbench.
    w = Workbench(ResearchProject.create(tmp_path / "real-study", "Released Tapenade source"))
    try:
        source = w.import_native(os.environ["LOCI_TEST_TAPENADE_SOURCE"])
        assert (
            source["sha256"] == "a352474752cd2b563738ec3a9b73724fff895a0be71fad4adf15ed0083ca9af9"
        )
        request = dict(
            source_id=source["id"],
            source_sha256=source["sha256"],
            series=0,
            selection=dict(t=0, c=0, z=0, z_stop=40, x=0, y=0, width=416, height=384, level=0),
        )
        job = submit_job(w, request, "released-cpu-volume", "tapenade_segment")
        output = run_job(w, job["id"])
        assert output["job"]["state"] == "succeeded"
        summary = output["result"]
        receipt = summary["tapenade"]
        assert (
            receipt["input_voxel_sha256"]
            == "77957a4f27d8adb6c8ecadfde46c382acb39230057375f6cb2eb2f63de61abca"
        )
        assert (
            receipt["output_sha256"]
            == "cf85d175a1d555139a79ca0d7f5d6a05af5a1b185170743446768e81026de1b6"
        )
        assert receipt["parameters"]["percentile_window"] == [0, 713]
        cold = ResearchProject(w.project.root).result(summary["id"])
        rows = cold["provenance"]["measurements"]
        assert len(rows) == 951
        signals = {
            r["label"]: (r["voxel_count"], next(iter(r["intensity"].values()))["sum"]) for r in rows
        }
        assert (
            signals[1] == (2317, 308658)
            and signals[47] == (2126, 316943)
            and signals[951] == (532, 41339)
        )
        assert tuple(map(sum, zip(*signals.values(), strict=True))) == (1389478, 249543767)
    finally:
        w.close()


@pytest.mark.parametrize(
    "failure",
    ["uncalibrated", "spacing", "stage-grid", "stage-unknown", "descending", "color", "signed"],
)
def test_native_metadata_conflicts_rejected(scene, failure):
    w, request, _, _ = scene
    source = copy.deepcopy(w.project.source(request["source_id"]))
    metadata = source["metadata"]
    if failure == "uncalibrated":
        metadata["levels"][0]["calibration"] = None
    elif failure == "spacing":
        metadata["levels"][0]["calibration"]["spacing"][0] *= 2
    elif failure in {"stage-grid", "stage-unknown", "descending"}:
        metadata["plane_positions"] = [
            {
                "t": 1,
                "c": 1,
                "z": z,
                "position_xyz": [0, 0, z],
                "position_micrometres_xyz": [
                    0,
                    0,
                    None
                    if failure == "stage-unknown"
                    else -0.7 * z
                    if failure == "descending"
                    else z * 1.1,
                ],
            }
            for z in range(1, 3)
        ]
    elif failure == "color":
        metadata["sample_semantics"] = "RGB"
    elif failure == "signed":
        metadata["channel_dtypes"][1] = "int16"
    with pytest.raises(ValueError):
        tw._grid(source, request)


def test_source_only_delegation_confers_no_tapenade_result_access(scene, monkeypatch, tmp_path):
    from test_agent_policy import source_result_policy

    from loci_engine.agent_study import authorize_result

    w, req, _, _ = scene
    monkeypatch.setattr(backend, "run_tapenade", test_double)
    job = submit_job(w, req, "native-only", "tapenade_segment")
    result = run_job(w, job["id"])["result"]
    policy = source_result_policy(tmp_path, w.project, req["source_id"])
    with pytest.raises(PermissionError, match="native study inspection"):
        authorize_result(policy, w, result["id"])


def test_snapshots_defer_numerical_replay_until_exact_read(scene, monkeypatch):
    w, req, _, _ = scene
    monkeypatch.setattr(backend, "run_tapenade", test_double)
    job = submit_job(w, req, "catalog", "tapenade_segment")
    result = run_job(w, job["id"])["result"]

    def reject(*args, **kwargs):
        raise ValueError("exact result read requires numerical replay")

    monkeypatch.setattr(tw, "validate_project_arrays", reject)
    for snapshot in (w.snapshot, w.navigation_snapshot):
        (listed,) = snapshot()["results"]
        assert listed["id"] == result["id"] and listed["object_count"] == 2
    with pytest.raises(ValueError, match="numerical replay"):
        w.project.result(result["id"])


def test_preview_runs_on_native_selection_without_storing_results(monkeypatch, scene):
    w, req, _, _ = scene
    monkeypatch.setattr(backend, "run_tapenade", test_double)
    operation = "tapenade_preview"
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
