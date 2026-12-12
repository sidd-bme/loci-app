"""Offline native-grid and result integrity checks, plus opt-in publisher reproduction."""

import copy
import os
from pathlib import Path

import numpy as np
import pytest
import tifffile

from loci_engine import livecell_backend as backend
from loci_engine import livecell_workbench as workflow
from loci_engine.research_jobs import run_job, submit_job
from loci_engine.research_project import ResearchProject
from loci_engine.workbench import Workbench


@pytest.fixture
def scene(tmp_path):
    raw = np.arange(72 * 64, dtype=np.uint8).reshape(72, 64)
    path = tmp_path / "source.ome.tif"
    tifffile.imwrite(
        path,
        raw,
        metadata={
            "axes": "YX",
            "PhysicalSizeX": 0.4,
            "PhysicalSizeY": 0.6,
            "PhysicalSizeXUnit": "µm",
            "PhysicalSizeYUnit": "µm",
        },
    )
    study = Workbench(ResearchProject.create(tmp_path / "study", "LIVECell test"))
    src = study.import_native(str(path))
    request = {
        "source_id": src["id"],
        "source_sha256": src["sha256"],
        "series": 0,
        "selection": dict(t=0, z=0, c=0, level=0, x=3, y=5, width=51, height=37),
    }
    yield study, request, raw[5:42, 3:54]
    study.close()


def fake_inference(image, *, cancel_check):
    cancel_check()
    assert not image.flags.writeable
    labels = np.zeros(image.shape, "uint32")
    labels[4:12, 7:15] = 2
    fg = np.float32(labels > 0)
    arrays = dict(image=image, labels=labels, foreground=fg, boundary=np.zeros_like(fg))
    padded = np.pad(image, [(0, (-n) % 16) for n in image.shape], mode="reflect").astype(np.float32)
    return arrays, {
        **backend.IDENTITY,
        "schema": "loci.livecell-phase-contrast/v1",
        "runtime": backend.VERSIONS,
        "torch_git_version": backend.TORCH_COMMIT,
        "parameters": backend.PARAMETERS,
        "mean": float(padded.mean()),
        "standard_deviation": float(padded.std()),
        "shape_yx": list(image.shape),
        "padded_shape_yx": list(padded.shape),
        "pixel_sha256": {k: backend.digest(v) for k, v in arrays.items()},
    }


def test_native_roi_geometry_measurements_reopen_and_immutable(monkeypatch, scene):
    w, req, raw = scene
    monkeypatch.setattr(backend, "predict", fake_inference)
    preview = run_job(w, submit_job(w, req, "preview", "livecell_preview")["id"])
    assert preview["object_count"] == 1 and preview["foreground_pixels"] == 64
    assert preview["preview_overlay"].startswith("data:image/png;base64,")
    assert not w.project.list_results()
    result = run_job(w, submit_job(w, req, "run", "livecell_segment")["id"])["result"]
    assert result["livecell"]["pixel_sha256"] == preview["livecell"]["pixel_sha256"]
    record = w.project.result(result["id"])
    (row,) = record["provenance"]["measurements"]
    assert row["voxel_count"] == 64 and row["measure_unit"] == "um^2"
    assert row["measure"] == pytest.approx(64 * 0.4 * 0.6)
    np.testing.assert_allclose(row["centroid_world_xyz"], [(3 + 10.5) * 0.4, (5 + 7.5) * 0.6, 0])
    assert row["intensity"]["1: Channel 1"]["sum"] == int(raw[4:12, 7:15].sum())
    bad = copy.deepcopy(record)
    bad["provenance"]["livecell"]["weights_sha256"] = "0" * 64
    with pytest.raises(ValueError, match="receipt|model"):
        workflow.validate_record(bad)
    arrays = {k: w.project.load_array(v) for k, v in record["arrays"].items()}
    bad = copy.deepcopy(record)
    bad["provenance"]["measurements"][0]["intensity"]["1: Channel 1"]["sum"] += 1
    with pytest.raises(ValueError, match="raw measurements"):
        workflow.validate_arrays(bad, arrays)
    arrays["foreground"] = arrays["foreground"] + 1
    with pytest.raises(ValueError, match="pixels"):
        workflow.validate_arrays(record, arrays)
    cold = Workbench(ResearchProject(w.project.root))
    try:
        cold.project.validate_result_arrays(cold.project.result(result["id"]))
    finally:
        cold.close()


def test_manual_model_scope_and_native_limits(scene):
    w, r, _ = scene
    with pytest.raises(PermissionError, match="manual"):
        submit_job(w, r, "agent", "livecell_preview", owner={"agent": "test"})
    for change in ({"level": 1}, {"width": 31}, {"height": 513}, {"x": -1}, {"c": True}):
        with pytest.raises(ValueError):
            workflow.resolve(w, {**r, "selection": {**r["selection"], **change}})
    with pytest.raises(ValueError, match="fingerprint"):
        workflow.resolve(w, {**r, "source_sha256": "0" * 64})
    with pytest.raises(ValueError, match="uint8"):
        backend.validate_grid((32, 32), "uint16")


def test_real_publisher_tensors(tmp_path, monkeypatch):
    upstream = os.environ.get("LOCI_QA_LIVECELL_UPSTREAM")
    if not upstream:
        pytest.skip("requires the explicitly supplied Zenodo 6647688 assets")
    p = Path(upstream)
    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path / "models"))
    assert backend.install_model(str(p / "weights-torchscript.pt"))["ready"]
    raw = np.load(p / "test_input_0.npy", allow_pickle=False)[0, 0]
    ref = np.load(p / "test_output_0.npy", allow_pickle=False)[0]
    arrays, receipt = backend.predict(raw)
    for idx, key in enumerate(("foreground", "boundary")):
        np.testing.assert_allclose(arrays[key], ref[idx], rtol=0, atol=3e-6)
    assert (
        receipt["pixel_sha256"]["labels"]
        == "d92fea0ca5cf9ee20c5a3db7d383a345b4ddcd9c90764ebcd12de3928624a88e"
    )
    assert not backend.decode(np.ones((32, 32), np.float32), np.zeros((32, 32), np.float32)).any()
    with pytest.raises(InterruptedError):
        backend.predict(raw, cancel_check=lambda: True)
