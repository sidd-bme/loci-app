"""Durable prompted mask, immutable raw measurement, correction and cold portability."""

import base64
import copy
import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest
import tifffile

from loci_engine import microsam_prompt as ms
from loci_engine import microsam_workbench as study
from loci_engine.research_export import methods_text
from loci_engine.research_interchange import export_project, import_project
from loci_engine.research_jobs import cancel_job, run_job, submit_job
from loci_engine.research_project import ResearchProject
from loci_engine.workbench import Workbench


def _hash(a):
    return hashlib.sha256(a.tobytes(order="C")).hexdigest()


def _scene(root, data, *, axes):
    path = root / "native.ome.tif"
    tifffile.imwrite(
        path,
        data,
        ome=True,
        photometric="minisblack",
        metadata={
            "axes": axes,
            "PhysicalSizeX": 0.12,
            "PhysicalSizeY": 0.12,
            "PhysicalSizeXUnit": "um",
            "PhysicalSizeYUnit": "um",
        },
    )
    w = Workbench(ResearchProject.create(root / "study", "Native µSAM"))
    source = w.import_native(str(path))
    h, width = data.shape[-2:]
    return w, {
        "source_id": source["id"],
        "source_sha256": source["sha256"],
        "selection": dict(t=0, c=0, z=0, x=0, y=0, width=width, height=h, level=0),
        "box_xyxy": [1, 2, width - 2, h - 2],
    }


def _double(raw, box, check, **context):
    check()
    assert not raw.flags.writeable
    mask = np.zeros(raw.shape, bool)
    mask[2:5, 3:8] = True
    h, w = raw.shape
    low, high = float(raw.min()), float(raw.max())
    data = raw.astype(np.float32) - low
    data /= data.max() + np.float32(1e-7)
    encoded = (255 * data).astype(np.uint8)
    return ms.PromptMask(
        mask,
        {
            "schema": "loci.microsam-box/v1",
            "model": ms.MODEL_ID,
            "microsam_commit": ms.MICROSAM_COMMIT,
            "bioimageio_artifact": "diplomatic-bug/v3",
            "method_doi": "10.1038/s41592-024-02580-4",
            "weights_source": ms.WEIGHTS_URL,
            "rdf_sha256": ms.RDF_SHA256,
            "weights_sha256": ms.WEIGHTS_SHA256,
            "registry_xxh128": ms.WEIGHTS_XXH128,
            "weights_license": "CC-BY-4.0",
            "axes": "YX",
            "shape_yx": [h, w],
            "source_dtype": raw.dtype.str,
            "source_sha256": _hash(raw),
            "input_min_max": [low, high],
            "uint8_sha256": _hash(encoded),
            "normalization": "float32 min-max over YX, epsilon 1e-7, truncate uint8, repeat RGB",
            "resized_yx": [int(h * 1024 / max(h, w) + 0.5), int(w * 1024 / max(h, w) + 0.5)],
            "encoder_canvas_yx": [1024, 1024],
            "resampling": "bilinear, antialias, align_corners=False; pad bottom/right",
            "prompt": {
                "kind": "box",
                "frame": "zero-based native pixel centres",
                "xyxy": list(map(float, box)),
            },
            "output": "single prompted binary mask",
            "multimask_output": False,
            "mask_sha256": _hash(mask),
            "foreground_pixels": int(mask.sum()),
            "predicted_iou": 0.8,
            "threshold_logits": 0.0,
            "runtime": {
                "torch": "2.13.0",
                "torch_git": ms.TORCH_GIT,
                "torchvision": "0.28.0",
                "numpy": "2.4.6",
                "sam_source_sha256": next(iter(ms.SAM_SOURCES)),
                "device": "cpu",
                "threads": 1,
            },
        },
    )


@pytest.fixture
def scene(tmp_path):
    data = np.arange(2 * 2 * 2 * 9 * 12, dtype=np.uint16).reshape(2, 2, 2, 9, 12)
    w, req = _scene(tmp_path, data, axes="TCZYX")
    req["selection"].update(c=1, t=1, z=1)
    yield w, req, data[1, 1, 1]
    w.close()


def _execute(w, req):
    job = submit_job(w, req, "native-microsam", study.OPERATION)
    assert submit_job(w, req, "native-microsam", study.OPERATION)["id"] == job["id"]
    output = run_job(w, job["id"])
    assert output["job"]["state"] == "succeeded"
    record = w.project.result(output["result"]["id"])
    assert output["result"]["microsam"] == record["provenance"]["microsam"]
    return record


def _cold_edit_portable(
    w, record, root, *, artifact="diplomatic-bug/v3", weights=ms.WEIGHTS_SHA256
):
    restored = Workbench(ResearchProject(w.project.root))
    try:
        assert restored.project.result(record["id"]) == record
        info = restored.execute(
            "correction_info", {"result_id": record["id"], "revision_hash": record["revision_hash"]}
        )
        job = submit_job(
            restored,
            {
                "result_id": record["id"],
                "revision_hash": record["revision_hash"],
                "operations": [
                    {"op": "delete", "label": 1, "expected_input_sha256": info["label_sha256"]}
                ],
            },
            "human-edit",
            "correct_result",
        )
        output = run_job(restored, job["id"])
        assert output["job"]["state"] == "succeeded"
        child = restored.project.result(output["result"]["id"])
        assert child["kind"] == "corrected-labels" and child["parent_id"] == record["id"]
        assert child["provenance"]["measurements"] == []
        assert (
            child["provenance"]["microsam_mask_status"]
            == "original-prediction-before-label-correction"
        )
        assert child["provenance"]["microsam"] == record["provenance"]["microsam"]
        for result in (record, child):
            text = methods_text(result)
            for token in (
                artifact,
                "10.1038/s41592-024-02580-4",
                weights,
                "CC-BY-4.0",
                "inclusive XYXY",
                result["arrays"]["labels"]["sha256"],
            ):
                assert token in text
            assert ("The correction produced a new label revision" in text) == (result is child)
            ctx = restored.execute(
                "describe_result",
                {"result_id": result["id"], "revision_hash": result["revision_hash"]},
            )
            names = {field["name"]: field["value"] for field in ctx["settings"]}
            score = record["provenance"]["microsam"]["predicted_iou"]
            if result is child:
                assert names["original_model_iou_estimate"] == score
                assert "predicted_iou" not in names
            else:
                assert names["predicted_iou"] == score
        assert restored.project.result(record["id"]) == record
        archive = root / "portable.zip"
        export_project(restored.project, archive)
        portable = import_project(archive, root / "portable")
        assert portable.result(record["id"]) == record
        assert portable.result(child["id"]) == child
        return child
    finally:
        restored.close()


def test_source_bound_raw_and_reviewable_child(scene, monkeypatch, tmp_path):
    w, req, raw = scene
    monkeypatch.setattr(study, "_predict", _double)
    record = _execute(w, req)
    p = record["provenance"]
    assert p["selection"] == req["selection"] and p["measurement_channels"] == [1]
    assert p["series"] == 0 and p["box_xyxy"] == req["box_xyxy"]
    image = w.project.load_array(record["arrays"]["image"])
    labels = w.project.load_array(record["arrays"]["labels"])
    np.testing.assert_array_equal(raw, image)
    assert labels.dtype == np.dtype("<u4")
    (row,) = p["measurements"]
    assert row["voxel_count"] == 15 and row["centroid_index"] == [3, 5]
    assert next(iter(row["intensity"].values()))["sum"] == raw[2:5, 3:8].sum()
    assert row["measure"] == pytest.approx(15 * 0.12**2)
    assert row["measure_unit"] == "um^2"
    monkeypatch.setattr(
        ms, "check_runtime", lambda: pytest.fail("cold restore invoked optional runtime")
    )
    _cold_edit_portable(w, record, tmp_path)

    for field in ("pixels", "receipt", "labels", "measurements", "channel", "box"):
        bad = copy.deepcopy(record)
        arrays = {"image": image.copy(), "labels": labels.copy()}
        if field == "pixels":
            arrays["image"] += 1
        elif field == "receipt":
            bad["provenance"]["microsam"]["runtime"]["torch_git"] = "0" * 40
        elif field == "labels":
            arrays["labels"][2, 3] = 2
        elif field == "measurements":
            next(iter(bad["provenance"]["measurements"][0]["intensity"].values()))["sum"] += 1
        elif field == "box":
            bad["provenance"]["microsam"]["prompt"]["xyxy"][0] += 1
        else:
            bad["provenance"]["channel_metadata"]["source_id"] = "a" * 32
        with pytest.raises(ValueError, match="µSAM"):
            study.validate_source(bad, w.project.source(req["source_id"]))
            study.validate_arrays(bad, arrays)


def test_empty_mask_and_late_cancel(scene, monkeypatch):
    w, req, _ = scene

    def empty(raw, box, check, **context):
        prediction = _double(raw, box, check)
        prediction.mask_yx[:] = False
        prediction.receipt.update(foreground_pixels=0, mask_sha256=_hash(prediction.mask_yx))
        return prediction

    monkeypatch.setattr(study, "_predict", empty)
    record = _execute(w, req)
    assert record["provenance"]["measurements"] == []
    assert not w.project.load_array(record["arrays"]["labels"]).any()
    job = submit_job(w, req, "cancel-test", study.OPERATION)

    def cancelled(raw, box, check, **context):
        result = _double(raw, box, check)
        cancel_job(w.project, job["id"])
        return result

    monkeypatch.setattr(study, "_predict", cancelled)
    with pytest.raises(InterruptedError):
        run_job(w, job["id"])
    assert w.project.job(job["id"])["state"] == "cancelled"
    assert len(w.project.list_results()) == 1


def test_source_selection_scope_and_prompt_refusals(scene):
    w, request, _ = scene
    for change in [
        {"level": 1},
        {"x": 1},
        {"height": 8},
        {"width": 11},
        {"t": 2},
        {"c": True},
        {"z": 5},
    ]:
        req = {**request, "selection": {**request["selection"], **change}}
        with pytest.raises(ValueError):
            study.resolve(w, req)
    for change in [
        {"series": 0},
        {"source_sha256": "0" * 64},
        {"box_xyxy": [3, 2, 3, 4]},
        {"box_xyxy": [True, 0, 3, 3]},
        {"box_xyxy": [1, 2, 12, 5]},
    ]:
        with pytest.raises(ValueError):
            study.resolve(w, {**request, **change})
    source = w.project.source(request["source_id"])
    for field, value in [
        ("sample_semantics", "RGB"),
        ("axes", "YXS"),
        ("palette", [0, 1]),
        ("channel_dtypes", ["int32", "int32"]),
    ]:
        bad = copy.deepcopy(source)
        bad["metadata"][field] = value
        with pytest.raises(ValueError):
            study._native(bad, request["selection"])


@pytest.mark.parametrize("dtype", [np.uint8, np.float32])
def test_selected_second_series_and_uncalibrated_source(tmp_path, dtype):
    path = tmp_path / "series.tiff"
    raw = np.arange(12 * 16, dtype=dtype).reshape(12, 16)
    with tifffile.TiffWriter(path) as writer:
        writer.write(np.zeros((8, 6), dtype=dtype), photometric="minisblack")
        writer.write(raw, photometric="minisblack")
    w = Workbench(ResearchProject.create(tmp_path / "study", "Second series"))
    try:
        source = w.import_native(str(path), series=1)
        request = {
            "source_id": source["id"],
            "source_sha256": source["sha256"],
            "selection": dict(t=0, c=0, z=0, level=0, x=0, y=0, width=16, height=12),
            "box_xyxy": [1.1, 2, 8.25, 10],
        }
        series, geometry, source_dtype, box, channels = study.resolve(w, request)
        assert series == 1 and geometry.unit == "pixel"
        assert source_dtype == dtype and channels["source_id"] == source["id"]
        assert box == np.asarray(request["box_xyxy"], dtype=np.float32).tolist()
        image, _, _ = w.load_scalar(source["id"], request["selection"], working_bytes=study.BUDGET)
        np.testing.assert_array_equal(image, raw)
    finally:
        w.close()


@pytest.mark.skipif(
    not os.environ.get("LOCI_MICROSAM_REAL_STUDY"),
    reason="explicit local verified weights and independent reference required",
)
def test_real_dapi_study(tmp_path, monkeypatch):
    from PIL import Image

    reference = Path(os.environ["LOCI_MICROSAM_REAL_STUDY"])
    root = Path(__file__).resolve().parents[2]
    png = root / "desktop/src/renderer/model-zoo/examples/micro-sam-vit-b-lm/source.png"
    assert (
        hashlib.sha256(png.read_bytes()).hexdigest()
        == "aab4b392fb41704e30187c0a9fd64264e0a584764f5ba53760af8faeadab0381"
    )
    with Image.open(png) as image:
        original = np.array(image)
    # Reuse the same retained, uncalibrated native TIFF as the packaged study.
    tiff = Path(os.environ["LOCI_MICROSAM_DAPI_TIFF"])
    assert hashlib.sha256(tiff.read_bytes()).hexdigest() == (
        "2d847b40c526414d08903f986240342fbe26e0cdbc28a652df8f46b1fff811e6"
    )
    np.testing.assert_array_equal(tifffile.imread(tiff), original)
    w = Workbench(ResearchProject.create(tmp_path / "study", "Public native DAPI"))
    source = w.import_native(str(tiff))
    req = {
        "source_id": source["id"],
        "source_sha256": source["sha256"],
        "selection": dict(t=0, c=0, z=0, level=0, x=0, y=0, width=1360, height=1020),
    }
    try:
        req["box_xyxy"] = [414, 820, 555, 995]
        record = _execute(w, req)
        r = record["provenance"]["microsam"]
        assert (
            r["mask_sha256"] == "f0a33acf4e966dfb4fe43d52f585851e9a956af5416bc2911d166241b8544614"
        )
        labels = w.project.load_array(record["arrays"]["labels"])
        independent = np.load(reference / "reference-dapi-mask.npy", allow_pickle=False)[0, 0, 0]
        np.testing.assert_array_equal(labels, independent)
        np.testing.assert_array_equal(w.project.load_array(record["arrays"]["image"]), original)
        (row,) = record["provenance"]["measurements"]
        assert row["voxel_count"] == 12759
        assert row["centroid_index"] == pytest.approx(
            [11538840 / 12759, 6152422 / 12759], abs=1e-12, rel=0
        )
        (stats,) = row["intensity"].values()
        assert (stats["sum"], stats["min"], stats["max"]) == (9492608, 0, 1805)
        monkeypatch.setattr(
            ms, "check_runtime", lambda: pytest.fail("cold restore invoked optional runtime")
        )
        # A fresh consumer with an empty model home and no optional ML imports
        # must still be able to validate and read the original result.
        offline = r"""
import sys
from pathlib import Path
class Offline:
    def find_spec(self, fullname, *args):
        if fullname.split('.')[0] in {"torch", "torchvision", "segment_anything"}:
            raise AssertionError("Offline restore activated the model runtime: " + fullname)
sys.meta_path.insert(0, Offline())
from loci_engine.research_project import ResearchProject
p = ResearchProject(Path(sys.argv[1]))
record = p.result(sys.argv[2])
assert record["revision_hash"] == sys.argv[3]
assert record["provenance"]["microsam"]["foreground_pixels"] == 12759
"""
        subprocess.run(
            [
                sys.executable,
                "-c",
                offline,
                str(w.project.root),
                record["id"],
                record["revision_hash"],
            ],
            env={**os.environ, "LOCI_MODEL_HOME": str(tmp_path / "empty-model-home")},
            check=True,
        )
        child = _cold_edit_portable(w, record, tmp_path)
        (tmp_path / "oracle.json").write_text(
            json.dumps(
                {
                    "result_id": record["id"],
                    "revision_hash": record["revision_hash"],
                    "job_id": record["provenance"]["job_id"],
                    "source_sha256": record["source_sha256"],
                    "microsam": r,
                    "measurements": [row],
                    "child_id": child["id"],
                    "compared_pixels": int(independent.size),
                    "different_pixels": 0,
                    "cold_reopen": True,
                    "corrected_child": True,
                    "portable_roundtrip": True,
                },
                indent=2,
            )
            + "\n"
        )
    finally:
        w.close()


@pytest.mark.skipif(
    not os.environ.get("LOCI_MICROSAM_EM_REFERENCE"),
    reason="explicit local EM checkpoints and pinned independent U2-OS arrays required",
)
@pytest.mark.parametrize("letter", ["t", "b", "l"])
def test_real_em_preview_save_and_offline_edit(tmp_path, monkeypatch, letter):
    from loci_engine import microsam_setup

    reference = Path(os.environ["LOCI_MICROSAM_EM_REFERENCE"]).resolve(strict=True)
    root = Path(__file__).resolve().parents[2]
    source_path = (
        root / "desktop/src/renderer/model-zoo/examples/micro-sam-vit-b-em-organelles/source.png"
    )
    spec = ms.variant(f"micro-sam-vit-{letter}-em-organelles")
    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path / "models"))
    status = microsam_setup.install_checkpoint(
        str(reference / spec.filename), model_id=spec.model_id
    )
    assert status["ready"] and status["model_id"] == spec.model_id
    w = Workbench(ResearchProject.create(tmp_path / "study", "Public FIB-SEM"))
    try:
        source = w.import_native(str(source_path))
        request = {
            "source_id": source["id"],
            "source_sha256": source["sha256"],
            "selection": dict(t=0, c=0, z=0, level=0, x=0, y=0, width=1440, height=1080),
            "model_id": spec.model_id,
            "box_xyxy": [532, 493, 823, 995],
        }
        job = submit_job(w, request, "em-preview", "microsam_preview")
        preview = run_job(w, job["id"])
        assert preview["job"]["state"] == "succeeded" and not w.project.list_results()
        receipt = preview["receipt"]
        record = _execute(w, {**request, "expected_mask_sha256": receipt["mask_sha256"]})
        assert record["provenance"]["microsam"] == receipt
        monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path / "empty"))
        assert not microsam_setup.status(model_id=spec.model_id)["model_ready"]
        oracle = subprocess.check_output(
            [
                sys.executable,
                "-I",
                "-B",
                str(root / "scripts/qa/verify_microsam_native.py"),
                "--require-npy",
                "--model",
                spec.model_id,
                "--reference",
                str(reference),
                "--source",
                str(source_path),
                "--study",
                str(w.project.root),
            ],
            text=True,
        )
        verified = json.loads(oracle)["study"]
        assert verified["revision_hash"] == record["revision_hash"]
        assert verified["label_pixels_compared"] == verified["raw_pixels_compared"] == 1_555_200
        _cold_edit_portable(
            w, record, tmp_path, artifact=spec.repository + "/v3", weights=spec.weights_sha256
        )
    finally:
        w.close()


def test_preview_runs_on_native_selection_without_storing_results(monkeypatch, scene):
    w, req, _ = scene
    monkeypatch.setattr(study, "_predict", _double)
    operation = "microsam_preview"
    with pytest.raises(PermissionError):
        submit_job(w, req, "assistant-preview", operation, owner={"policy_sha256": "a" * 64})

    def reject_storage(*args, **kwargs):
        raise AssertionError("Preview attempted to create a result artifact")

    monkeypatch.setattr(w.project, "store_array", reject_storage)
    output = run_job(w, submit_job(w, req, "manual-preview", operation)["id"])
    assert output["job"]["state"] == "succeeded" and output["job"]["result_ids"] == []
    assert output["request"] == req and output["receipt"]
    # 108 pixels includes a partial byte. Last four high bits must be zero.
    raw = base64.b64decode(output["mask_yx_lsb"], validate=True)
    assert len(raw) == 14 and not raw[-1] >> 4
    expected = np.zeros((9, 12), bool)
    expected[2:5, 3:8] = True
    np.testing.assert_array_equal(
        np.unpackbits(np.frombuffer(raw, np.uint8), bitorder="little")[:108].reshape(9, 12),
        expected,
    )
    assert _hash(expected) == output["receipt"]["mask_sha256"]
    from loci_engine.research_task_preview import get_preview

    cached = get_preview(w.project, output["job"]["id"])["preview"]["output"]
    assert "mask_yx_lsb" not in cached
    assert cached["receipt"] == output["receipt"]
    assert len(output["layers"]) == 1
    assert all(layer["overlay"].startswith("data:image/png;base64,") for layer in output["layers"])
    assert not w.project.list_results()


@pytest.mark.parametrize(
    "suffix", ["t-lm", "l-lm", "t-em-organelles", "b-em-organelles", "l-em-organelles"]
)
def test_variant_is_bound_across_preview_save_correction_and_offline_restore(
    scene, monkeypatch, tmp_path, suffix
):
    w, req, _ = scene
    spec = ms.variant(f"micro-sam-vit-{suffix}")
    request = {**req, "model_id": spec.model_id}
    observations = []

    def predict(raw, box, check, *, model_id, plane_binding, session):
        assert model_id == spec.model_id and type(session) is ms.PromptSession
        observations.append((plane_binding, session))
        output = _double(raw, box, check)
        output.receipt.update(ms.receipt_identity(spec))
        return output

    monkeypatch.setattr(study, "_predict", predict)
    prev = run_job(w, submit_job(w, request, "preview-variant", "microsam_preview")["id"])
    assert prev["request"] == request and prev["receipt"]["model"] == spec.model_id
    record = _execute(w, request)
    assert prev["receipt"] == record["provenance"]["microsam"]
    assert prev["receipt"]["schema"] == "loci.microsam-box/v2"
    assert observations[0][1] is observations[1][1] and observations[0][0] == observations[1][0]
    assert len(observations[0][0]) == 64
    other = {**request, "selection": {**request["selection"], "t": 0}}
    assert (
        run_job(w, submit_job(w, other, "different-time", "microsam_preview")["id"])["job"]["state"]
        == "succeeded"
    )
    assert observations[0][0] != observations[2][0]
    for name in ["model", "weights_sha256", "schema", "bioimageio_artifact", "microsam_commit"]:
        bad = copy.deepcopy(record)
        bad["provenance"]["microsam"][name] = ms.receipt_identity(ms.variant())[name]
        with pytest.raises(ValueError):
            study.validate_record(bad)
    if spec.is_em:
        for key in ("registry_name", "model_modality"):
            bad = copy.deepcopy(record)
            bad["provenance"]["microsam"][key] = "light microscopy"
            with pytest.raises(ValueError, match="pinned box model"):
                study.validate_record(bad)
    _cold_edit_portable(
        w, record, tmp_path, artifact=spec.repository + "/v3", weights=spec.weights_sha256
    )
    w.close()
    assert w.microsam_session is None


def test_variant_denials_precede_publication(scene, monkeypatch):
    w, req, _ = scene
    for bad in [None, False, "vit_b", "micro-sam-vit-h-lm", []]:
        with pytest.raises(ValueError, match="variant"):
            submit_job(w, {**req, "model_id": bad}, "invalid-variant", study.OPERATION)
    monkeypatch.setattr(study, "_predict", _double)
    different = {**req, "model_id": "micro-sam-vit-t-lm"}
    job = submit_job(w, different, "wrong-variant", study.OPERATION)
    with pytest.raises(ValueError, match="checkpoint"):
        run_job(w, job["id"])
    assert not w.project.list_results()


def test_preview_digest_guards_mask_publication(monkeypatch, scene):
    w, req, _ = scene
    monkeypatch.setattr(study, "_predict", _double)
    preview = run_job(w, submit_job(w, req, "inspect", "microsam_preview")["id"])
    guarded = {**req, "expected_mask_sha256": preview["receipt"]["mask_sha256"]}
    with pytest.raises(ValueError):
        submit_job(w, guarded, "no-preview-of-preview", "microsam_preview")
    for i, bad in enumerate([None, [], "0", 0, "A" * 64, "f" * 65]):
        with pytest.raises(ValueError):
            submit_job(w, {**req, "expected_mask_sha256": bad}, f"bad-{i}", study.OPERATION)

    def changed_output(*args, **kwargs):
        predicted = _double(*args, **kwargs)
        predicted.mask_yx[1, 1] = True
        predicted.receipt["mask_sha256"] = _hash(predicted.mask_yx)
        predicted.receipt["foreground_pixels"] += 1
        return predicted

    monkeypatch.setattr(study, "_predict", changed_output)
    job = submit_job(w, guarded, "drift", study.OPERATION)
    with pytest.raises(ValueError, match="preview"):
        run_job(w, job["id"])
    assert not w.project.list_results()
    assert w.project.job(job["id"])["state"] == "failed"
    monkeypatch.setattr(study, "_predict", _double)
    result = _execute(w, guarded)
    assert result["provenance"]["microsam"]["mask_sha256"] == guarded["expected_mask_sha256"]
