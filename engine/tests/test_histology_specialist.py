"""Native RGB specialist round trips. Only the opt-in test reads real public assets."""

import base64
import hashlib
import importlib.metadata
import io
import json
import os
from contextlib import closing
from copy import deepcopy
from pathlib import Path

import numpy as np
import pytest
import tifffile
from PIL import Image

from loci_engine import specialist_workbench as sw
from loci_engine import zoo_histology as he
from loci_engine import zoo_histology_instanseg as inst
from loci_engine import zoo_histology_star as star
from loci_engine import zoo_specialists as zoo
from loci_engine.instanseg_spec import EXPECTED_TORCH_GIT_VERSION, REQUIRED_RUNTIME_VERSIONS
from loci_engine.research_export import export_research_result
from loci_engine.research_jobs import cancel_job, run_job, submit_job
from loci_engine.research_project import ResearchProject, canonical_json
from loci_engine.workbench import Workbench


def digest(a):
    return hashlib.sha256(np.ascontiguousarray(a)).hexdigest()


def png(data):
    return np.asarray(Image.open(io.BytesIO(base64.b64decode(data.split(",")[1]))))


def register(w, path, pixels, spacing=(0.25, 0.26)):
    metadata = {"axes": "YXS" if pixels.ndim == 3 else "YX"}
    if spacing:
        metadata.update(PhysicalSizeY=spacing[0], PhysicalSizeX=spacing[1])
    tifffile.imwrite(
        path, pixels, photometric="rgb" if pixels.ndim == 3 else "minisblack", metadata=metadata
    )
    source = w.import_native(str(path))
    return {
        "source_id": source["id"],
        "source_sha256": source["sha256"],
        "series": 0,
        "model_id": he.STARDIST,
        "declared_stain": "hematoxylin-eosin",
        "invert": False,
        "selection": {
            "x": 13,
            "y": 7,
            "width": 141,
            "height": 137,
            "c": 0,
            "z": 0,
            "t": 0,
            "level": 0,
        },
    }


def run(w, request):
    job = submit_job(w, request, "specialist-run:" + request["model_id"], sw.OP)
    return run_job(w, job["id"])["result"]


@pytest.fixture
def study(tmp_path, monkeypatch):
    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path / "models"))
    pixels = np.arange(151 * 166 * 3, dtype=np.uint8).reshape(151, 166, 3)
    with closing(Workbench(ResearchProject.create(tmp_path / "study", "RGB"))) as w:
        yield w, pixels, register(w, tmp_path / "field.ome.tif", pixels)


def fake(model, raw, *, invert, spacing_yx_um, check):
    check()
    assert not invert and not raw.flags.writeable and raw.shape == (137, 141, 3)
    assert spacing_yx_um == [0.25, 0.26]
    grid = he.plan_grid(model.id, raw.shape[:2], spacing_yx_um=spacing_yx_um)
    labels = np.zeros(raw.shape[:2], np.uint32)
    labels[:3, :3], labels[7:12, 10:14] = 1, 17
    runtime = {
        "versions": {**REQUIRED_RUNTIME_VERSIONS, **he.DEPENDENCIES[model.id]},
        "device": "cpu",
        "autocast": False,
        "deterministic_algorithms": True,
        "intra_op_threads": 1,
        "machine": "test",
        "platform": "test",
        "python_version": "test",
        "torch_git_version": EXPECTED_TORCH_GIT_VERSION,
        "torch_build_configuration_sha256": "a" * 64,
    }
    n = 1 if model.id == he.STARDIST else 3
    receipt = he.prediction_receipt(
        he.MODELS[model.id],
        runtime,
        digest(raw),
        grid,
        he.normalization(model.id, [0.0] * n, [255.0] * n),
        star.parameters(20, 17) if n == 1 else inst.parameters(17),
        digest(labels),
        2,
        29,
    )
    return {"labels": labels, "count": 2, "receipt": receipt}


def inspect_result(w, result, original):
    binding = {"result_id": result["id"], "revision_hash": result["revision_hash"]}
    record = w.project.result(result["id"])
    assert result["kind"] == "specialist-histology-2d"
    assert result["measurement_channels"] == [] and "intensity_layers" not in result
    assert set(record["arrays"]) == {"rgb", "labels"}
    np.testing.assert_array_equal(w.project.load_array(record["arrays"]["rgb"]), original)
    labels = w.project.load_array(record["arrays"]["labels"])
    assert labels.dtype == np.uint32 and labels.shape == original.shape[:2]
    assert result["object_count"] == np.count_nonzero(np.unique(labels))
    for row in record["provenance"]["measurements"]:
        assert row["measure_kind"] == "area" and row["intensity"] == {}
    table = w.execute("result", {"result_id": result["id"], "offset": 0, "limit": 200})
    assert table["result"]["revision_hash"] == result["revision_hash"]
    assert table["total_rows"] == len(table["measurements"]) == result["object_count"]
    assert w.execute("correction_info", binding)["measurement_channels"] == []
    context = w.execute("describe_result", binding)
    assert context["channels"] == {"measurement": [], "segmentation": None, "names": None}
    assert record["provenance"]["specialist"]["prediction"]["weights_sha256"] in json.dumps(context)
    assert "declared_stain" in json.dumps(context) and "working_to_native_step_yx" in json.dumps(
        context
    )
    view = w.execute("result_view", {"result_id": result["id"], "axis": "z", "labels": True})
    assert view["field"] == "image"
    assert canonical_json(view["geometry"]) == canonical_json(result["geometry"])
    mask = png(view["label_image"])
    np.testing.assert_array_equal(mask[..., 3] > 0, labels > 0)
    np.testing.assert_array_equal(png(view["image"])[labels == 0], original[labels == 0])
    for i, key in enumerate(("red", "green", "blue", "rgb")):
        data = w.result_view({**binding, "field": key, "axis": "z", "index": 0})
        assert data["measured"] is False and data["label_image"] is None
        np.testing.assert_array_equal(png(data["image"]), original if i == 3 else original[..., i])
    for change in (
        {"revision_hash": "0" * 64},
        {"field": "raw"},
        {"axis": "x"},
        {"index": 1},
        {"labels": True},
    ):
        with pytest.raises(ValueError):
            w.result_view({**binding, "field": "red", **change})
    return record, labels


@pytest.mark.parametrize("model", he.MODELS)
def test_status_requires_the_exact_archive_and_cpu_dependencies(tmp_path, monkeypatch, model):
    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path / "models"))
    archive = tmp_path / he.MODELS[model].filename
    archive.write_bytes(b"incorrect archive")
    with pytest.raises(ValueError, match="exact published"):
        zoo.install(model, str(archive))
    assert not zoo.status(model)["model_ready"]
    monkeypatch.setattr(zoo, "runtime_metadata_status", lambda: {"ready": True})
    monkeypatch.setattr(importlib.metadata, "version", lambda name: "unverified")
    status = zoo.status(model)
    assert not status["runtime_ready"] and not status["ready"]


@pytest.mark.parametrize("model", he.MODELS)
def test_exact_crop_samples_sparse_labels_and_area_after_reopen(study, monkeypatch, model):
    w, pixels, req = study
    monkeypatch.setattr(zoo, "predict", fake)
    result = run(w, {**req, "model_id": model})
    with closing(Workbench(ResearchProject(w.project.root))) as reopened:
        original = pixels[7:144, 13:154]
        rec, labels = inspect_result(reopened, result, original)
        edge, inner = rec["provenance"]["measurements"]
        assert edge["touches_crop_border"] and not inner["touches_crop_border"]
        assert inner["label"] == 17 and inner["measure"] == pytest.approx(20 * 0.25 * 0.26)
        assert inner["centroid_world_xyz"][:2] == pytest.approx(
            [(13 + 11.5) * 0.26, (7 + 9) * 0.25]
        )
        arrays = {"rgb": original, "labels": labels}
        for key, a in arrays.items():
            changed = a.copy()
            changed.flat[0] ^= 1
            with pytest.raises(ValueError, match="Retained"):
                sw.validate_arrays(rec, {**arrays, key: changed})
        for path, value in (
            (("measurement_channels",), [0]),
            (("measurements", 1, "measure"), 20),
            (("specialist", "declared_stain"), "inferred"),
            (("specialist", "prediction", "grid", "working_to_native_offset_yx"), [2.0, 2.0]),
            (("specialist", "prediction", "runtime", "device"), "cuda"),
            (("specialist", "prediction", "parameters"), {}),
            (("specialist", "prediction", "weights_sha256"), "0" * 64),
        ):
            bad = deepcopy(rec)
            parent = bad["provenance"]
            for part in path[:-1]:
                parent = parent[part]
            parent[path[-1]] = value
            with pytest.raises(ValueError):
                sw.validate_arrays(bad, arrays)
        source = w.project.source(req["source_id"])
        source["metadata"]["levels"][0]["calibration"]["spacing"][0] = 0.251
        with pytest.raises(ValueError):
            sw.validate_source(rec, source)


def test_declared_stain_and_native_geometry_required(study, tmp_path, monkeypatch):
    w, pixels, req = study
    monkeypatch.setattr(
        zoo, "predict", lambda *a, **k: pytest.fail("ineligible field reached model")
    )
    s = req["selection"]
    for change in (
        {"declared_stain": "unknown"},
        {"invert": True},
        {"series": 1},
        {"source_sha256": "0" * 64},
        {"selection": {**s, "c": 1}},
        {"selection": {**s, "z_stop": 1}},
        {"selection": {**s, "level": 1}},
        {"model_id": "gelgenie-universal-v1"},
    ):
        with pytest.raises(ValueError):
            sw.resolve(w, {**req, **change})
    with pytest.raises(ValueError):
        sw.resolve(w, {k: v for k, v in req.items() if k != "declared_stain"})
    for n, (image, scale) in enumerate(
        (
            (pixels[..., 0], (0.25, 0.25)),
            (pixels, None),
            (pixels, (0.3, 0.35)),
            (pixels, (0.1, 0.1)),
        )
    ):
        other = register(w, tmp_path / f"bad{n}.ome.tif", image, scale)
        with pytest.raises(ValueError):
            sw.resolve(w, other)
    rgba = np.dstack((pixels, np.full(pixels.shape[:2], 255, np.uint8)))
    rgba[7, 13, 3] = 254
    with pytest.raises(ValueError, match="opaque"):
        run(w, register(w, tmp_path / "alpha.ome.tif", rgba))
    job = submit_job(w, req, "cancel-he", sw.OP)
    cancel_job(w.project, job["id"])
    assert not w.snapshot()["results"]


@pytest.mark.skipif(not os.environ.get("LOCI_HISTOLOGY_QA"), reason="Opt-in public PUMA field")
def test_public_field_both_cpu_jobs_offline_reopen_and_export(tmp_path, monkeypatch):
    import torch

    def forbidden(*args, **kwargs):
        pytest.fail("Model code or pickle load attempted")

    monkeypatch.setattr(torch, "load", forbidden)
    monkeypatch.setattr(torch.jit, "load", forbidden)
    assets = Path(os.environ["LOCI_HISTOLOGY_QA"]).resolve(strict=True)
    path = assets / "training_set_primary_roi_042.tif"
    assert (
        hashlib.sha256(path.read_bytes()).hexdigest()
        == "fd279f2d6a307f5553edb70e17f3dde1192eab3e764742c5b62e43ac495cc029"
    )
    a = tifffile.imread(path)
    assert a.shape == (1024, 1024, 4) and np.all(a[..., 3] == 255)
    original = a[256:768, 256:768, :3]
    scale = 10000 / 44185
    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path / "models"))
    with closing(Workbench(ResearchProject.create(tmp_path / "study", "Public QA"))) as w:
        request = register(w, tmp_path / "registered.ome.tif", a, (scale, scale))
        request["selection"].update(x=256, y=256, height=512, width=512)
        root = w.project.root
        for revision, (key, model) in enumerate(he.MODELS.items()):
            assert not zoo.status(key)["model_ready"]
            assert zoo.install(key, str(assets / model.filename))["ready"]
            result = run(w, {**request, "model_id": key})
            selected = w.execute(
                "select_result",
                {
                    "result_id": result["id"],
                    "revision_hash": result["revision_hash"],
                    "expected_revision": revision,
                },
            )["selection"]
    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path / "empty"))
    with closing(Workbench(ResearchProject(root))) as w:
        snapshot = w.snapshot()
        assert snapshot["selections"] == [selected]
        results = snapshot["results"]
        assert {r["specialist"]["model_id"] for r in results} == set(he.MODELS)
        for result in results:
            key = result["specialist"]["model_id"]
            assert not zoo.status(key)["model_ready"]
            record, labels = inspect_result(w, result, original)
            gallery = Path(__file__).parents[2] / "desktop/src/renderer/model-zoo/examples" / key
            credit = json.loads((gallery / "credit.json").read_text())
            assert digest(labels) == credit["predictedLabelArraySha256"]
            assert result["object_count"] == {he.STARDIST: 86, he.INSTANSEG: 113}[key]
            assert sum(
                row["measure"] for row in record["provenance"]["measurements"]
            ) == pytest.approx(np.count_nonzero(labels) * scale**2)
            out = tmp_path / key
            with pytest.raises(ValueError, match="Review"):
                export_research_result(w.project, result["id"], result["revision_hash"], out)
            assert not out.exists()
            w.project.review(
                result["id"],
                result["revision_hash"],
                "reviewed",
                actor_id="qa-simulated-review",
                reason="Programmatic public test only.",
            )
            export_research_result(w.project, result["id"], result["revision_hash"], out)
            assert credit["modelWeightsSha256"] in (out / "methods.md").read_text()
            np.testing.assert_array_equal(np.load(out / "rgb.npy", allow_pickle=False), original)
            np.testing.assert_array_equal(np.load(out / "labels.npy", allow_pickle=False), labels)
            np.testing.assert_array_equal(tifffile.imread(out / "rgb.ome.tif"), original)
            np.testing.assert_array_equal(tifffile.imread(out / "labels.ome.tif"), labels)
            with tifffile.TiffFile(out / "rgb.ome.tif") as f:
                assert f.series[0].axes == "YXS" and f.pages[0].photometric.name == "RGB"
                assert f'PhysicalSizeX="{scale}"' in f.ome_metadata
