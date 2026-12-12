"""Native source geometry, immutable preview adoption and portable position sets."""

import copy
import sys
from types import SimpleNamespace

import numpy as np
import pytest
import tifffile

from loci_engine import organoid_positions_spec as model
from loci_engine import organoid_positions_workbench as positions
from loci_engine.research_interchange import export_project, import_project
from loci_engine.research_jobs import cancel_job, run_job, submit_job
from loci_engine.research_project import ResearchProject
from loci_engine.workbench import Workbench


@pytest.fixture
def movie(tmp_path):
    values = np.arange(3 * 2 * 5 * 43 * 47, dtype=np.uint16).reshape(3, 2, 5, 43, 47)
    path = tmp_path / "movie.ome.tif"
    tifffile.imwrite(
        path,
        values,
        photometric="minisblack",
        metadata=dict(
            axes="TCZYX",
            PhysicalSizeX=0.32,
            PhysicalSizeY=0.32,
            PhysicalSizeZ=2.0,
            TimeIncrement=30,
        ),
    )
    w = Workbench(ResearchProject.create(tmp_path / "movie.loci-study", "Nuclear positions"))
    src = w.import_native(str(path))
    request = dict(
        source_id=src["id"],
        source_sha256=src["sha256"],
        series=0,
        selection=dict(t=1, c=1, z=1, z_stop=5, x=5, y=8, width=39, height=34, level=0),
    )
    yield w, request, values, path
    w.close()


def detector(monkeypatch, fn):
    monkeypatch.setitem(
        sys.modules, "loci_engine.organoid_positions_backend", SimpleNamespace(predict_positions=fn)
    )


def response(frames, spacing, points):
    receipt = {
        **model.receipt_identity(),
        "shape_zyx": list(frames.shape[1:]),
        "patch_shape_zyx": list(model.patch_shape_zyx(frames.shape[1:])),
        "voxel_size_zyx_um": list(spacing),
        "input_dtype": frames.dtype.str,
        "intensity_window_detector_values": [float(frames.min()), float(frames.max())],
        "python": "3.12.13",
        "torch_build_sha256": "f" * 64,
    }
    return SimpleNamespace(
        points_zyx=np.array(points, dtype=np.int32).reshape(-1, 3), runtime=receipt
    )


def test_preview_save_exact_points_and_reopen_without_model(movie, monkeypatch, tmp_path):
    w, req, values, path = movie
    cropped = values[1:3, 1, 1:5, 8:42, 5:44]

    def predict(frames, spacing, *, cancel_check):
        np.testing.assert_array_equal(frames, cropped)
        assert tuple(spacing) == (2.0, 0.32, 0.32)
        cancel_check()
        return response(frames, spacing, [(1, 21, 16), (2, 2, 3), (2, 8, 7)])

    detector(monkeypatch, predict)
    job = submit_job(w, req, "positions:first", positions.OPERATION)
    result = run_job(w, job["id"])
    assert result["job"]["state"] == "succeeded"
    out = result
    assert out["preview_id"] == job["id"]
    assert out["index"] == 3 and out["image"].startswith("data:image/png;base64,")
    assert out["context_frames"] == [1, 2]
    assert out["points"] == [
        dict(z=z, y=y, x=x, raw_value=int(values[1, 1, z, y, x]))
        for z, y, x in [(2, 29, 21), (3, 10, 8), (3, 16, 12)]
    ]
    binding = {k: req[k] for k in ("source_id", "source_sha256")}
    assert positions.list_sets(w.project, binding) == {"sets": []}
    with pytest.raises(ValueError, match="preview"):
        positions.adopt(w, req, job["id"], "0" * 64)
    moved = {**req, "selection": {**req["selection"], "x": 6}}
    with pytest.raises(ValueError, match="preview"):
        positions.adopt(w, moved, job["id"], out["preview_sha256"])
    detector(
        monkeypatch, lambda *a, **kw: pytest.fail("Existing previews must not rerun the model")
    )
    stored = positions.adopt(w, req, job["id"], out["preview_sha256"])
    assert positions.adopt(w, req, job["id"], out["preview_sha256"]) == stored
    saved = stored["positions"]
    assert saved["points"] == out["points"] and saved["point_count"] == 3
    assert saved["preview_sha256"] == out["preview_sha256"]
    reopened = ResearchProject(w.project.root)
    assert positions.load(reopened, binding, saved["id"]) == stored
    assert positions.list_sets(reopened, binding)["sets"] == [
        {k: saved[k] for k in ("id", "positions_sha256", "selection", "point_count")}
    ]
    archive = tmp_path / "portable.zip"
    export_project(reopened, archive)
    portable = import_project(archive, tmp_path / "copy.loci-study")
    portable.relink(req["source_id"], path)
    assert positions.load(portable, binding, saved["id"]) == stored
    changed = copy.deepcopy(stored["positions"])
    del changed["id"], changed["positions_sha256"]
    changed["points"][0]["raw_value"] += 1
    with pytest.raises(ValueError):
        positions.validate(changed, reopened.source(req["source_id"]), saved["id"])


def test_last_frame_and_empty_prediction(movie, monkeypatch):
    w, req, values, _ = movie
    req["selection"]["t"] = 2

    def predict(frames, spacing, *, cancel_check):
        np.testing.assert_array_equal(frames[0], frames[1])
        np.testing.assert_array_equal(frames[0], values[2, 1, 1:5, 8:42, 5:44])
        return response(frames, spacing, [])

    detector(monkeypatch, predict)
    j = submit_job(w, req, "positions:last", positions.OPERATION)
    result = run_job(w, j["id"])
    out = result
    assert out["context_frames"] == [2, 2] and out["frame_sha256"][0] == out["frame_sha256"][1]
    saved = positions.adopt(w, req, j["id"], out["preview_sha256"])["positions"]
    assert saved["point_count"] == 0
    assert saved["points"] == []


def test_preflight_cancellation_and_permission(movie, monkeypatch):
    w, req, _, _ = movie
    with pytest.raises(PermissionError):
        submit_job(w, req, "positions:agent", positions.OPERATION, owner={"session": "ungranted"})
    for key, value in (
        ("level", 1),
        ("z_stop", 2),
        ("width", 12),
        ("x", 12),
        ("c", 2),
        ("t", True),
    ):
        with pytest.raises(ValueError):
            positions.preflight(w, {**req, "selection": {**req["selection"], key: value}})
    with pytest.raises(ValueError):
        positions.preflight(w, {**req, "source_sha256": "0" * 64})
    j = submit_job(w, req, "positions:cancel", positions.OPERATION)
    cancel_job(w.project, j["id"])
    assert run_job(w, j["id"])["job"]["state"] == "cancelled"
    assert w.project.documents(positions.KIND) == []
