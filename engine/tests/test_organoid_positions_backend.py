"""Scientific grid, model trust and peak semantics for native OrganoidTracker."""

import hashlib
from contextlib import nullcontext
from types import SimpleNamespace
from zipfile import ZipFile

import numpy as np
import pytest
from local_links import file_link

from loci_engine import organoid_positions_backend as backend
from loci_engine import organoid_positions_spec as spec


def _pin(checkpoint, monkeypatch):
    monkeypatch.setattr(spec, "CHECKPOINT_SIZE", len(checkpoint))
    monkeypatch.setattr(spec, "CHECKPOINT_SHA256", hashlib.sha256(checkpoint).hexdigest())


def test_only_the_exact_checkpoint_and_archive_are_installed(tmp_path, monkeypatch):
    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path / "managed"))
    model = tmp_path / "model.keras"
    contents = b"exact test checkpoint"
    model.write_bytes(contents)
    _pin(contents, monkeypatch)
    archive = tmp_path / "models_all.zip"
    with ZipFile(archive, "w") as bundle:
        bundle.writestr(spec.CHECKPOINT_MEMBER, contents)
        bundle.writestr("unused/models_divisions/model.keras", b"other model")
    archive_data = archive.read_bytes()
    monkeypatch.setattr(spec, "ARCHIVE_SIZE", len(archive_data))
    monkeypatch.setattr(spec, "ARCHIVE_SHA256", hashlib.sha256(archive_data).hexdigest())

    assert backend.model_status()["code"] == "model_missing"
    status = backend.install_organoid_positions_model(archive)
    assert status["model"] == {
        "artifact_id": spec.MODEL_ID,
        "expected_sha256": spec.CHECKPOINT_SHA256,
        "expected_size_bytes": len(contents),
        "present": True,
        "verified": True,
    }
    assert [p.name for p in backend.managed_model_path().parent.iterdir()] == ["model.keras"]
    model_status = backend.install_organoid_positions_model(model)
    assert model_status == status
    model.write_bytes(b"X" + contents[1:])
    with pytest.raises(ValueError, match="pinned author release"):
        backend.install_organoid_positions_model(model)
    archive.write_bytes(b"X" + archive_data[1:])
    with pytest.raises(ValueError, match="pinned author release"):
        backend.install_organoid_positions_model(archive)
    assert backend.verified_model_bytes() == contents


def test_symlink_and_cancelled_install_do_not_publish(tmp_path, monkeypatch):
    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path / "managed"))
    model = tmp_path / "model.keras"
    contents = b"exact test checkpoint"
    model.write_bytes(contents)
    _pin(contents, monkeypatch)
    alias = tmp_path / "alias.keras"
    file_link(alias, model)
    with pytest.raises(ValueError, match="Could not install"):
        backend.install_organoid_positions_model(alias)
    alias.unlink()
    with pytest.raises(InterruptedError, match="cancelled"):
        backend.install_organoid_positions_model(model, cancel_check=lambda: True)
    installed = backend.managed_model_path()
    installed.parent.mkdir(parents=True)
    file_link(installed, model)
    assert backend.model_status()["code"] == "model_invalid"
    with pytest.raises(ValueError, match="Install the pinned"):
        backend.verified_model_bytes()


def test_model_grid_and_source_values_checked_before_model_access():
    brightfield = np.zeros((2, 30, 64, 96), dtype=np.uint16)
    with pytest.raises(ValueError, match="nonconstant"):
        backend.predict_positions(brightfield, spec.MODEL_SPACING_ZYX_UM)
    with pytest.raises(ValueError, match="calibrated native"):
        backend.predict_positions(brightfield, (0.32, 0.32, 2.0))
    with pytest.raises(ValueError, match="current and next"):
        backend.predict_positions(brightfield[0], spec.MODEL_SPACING_ZYX_UM)
    with pytest.raises(ValueError, match="scalar uint8"):
        backend.predict_positions(brightfield.astype(np.float64), spec.MODEL_SPACING_ZYX_UM)
    with pytest.raises(ValueError, match="finite"):
        backend.predict_positions(
            brightfield.astype(np.float32) + np.nan, spec.MODEL_SPACING_ZYX_UM
        )
    assert spec.patch_shape_zyx((30, 64, 96)) == (32, 128, 160)
    assert spec.patch_shape_zyx((30, 129, 512)) == (32, 192, 192)


def test_global_intensity_window_preserves_each_temporal_channel_and_zero_padding():
    frames = np.array([[[[1, 2]], [[3, 4]]], [[[10, 11]], [[12, 13]]]], dtype=np.uint16)
    window = backend._intensity_window(frames)
    assert window == (1.03, 13.0)
    patch = backend._normalized_patch(frames, (-1, 0, -1), window, (4, 1, 4))
    assert patch.shape == (2, 4, 1, 4)
    np.testing.assert_array_equal(patch[:, (0, 3)], 0)
    np.testing.assert_array_equal(patch[:, :, :, (0, 3)], 0)
    assert patch[0, 1, 0, 1] == 0
    assert patch[1, 2, 0, 2] == 1
    assert patch[1, 1, 0, 1] > patch[0, 2, 0, 2]


def test_integer_positions_keep_zyx_geometry_and_exclude_buffers():
    scores = np.zeros((10, 80, 90), dtype=np.float32)
    scores[3, 40, 42] = 1
    scores[5, 44, 54] = 0.8
    scores[1, 2, 60] = 1  # Y buffer
    scores[3, 46, 70] = 1  # X buffer
    assert list(backend._tile_positions(scores, (-1, -32, -32), (8, 16, 26), [])) == [
        (2, 8, 10),
        (4, 12, 22),
    ]


def test_two_tiles_keep_first_seam_center_even_when_second_response_is_stronger(monkeypatch):
    # Adjacent tile cores cover x=[0,16) and x=[16,32). The same
    # nucleus spikes at x=15 and x=16, and a second nucleus at x=24.
    shape = (10, 80, 80)
    first_tile = np.zeros(shape, dtype=np.float32)
    first_tile[5, 34, 47] = 1.0
    second_tile = np.zeros(shape, dtype=np.float32)
    second_tile[5, 34, 32] = 2.0
    second_tile[5, 34, 40] = 0.8
    responses = iter((first_tile, second_tile))
    monkeypatch.setattr(spec, "patch_shape_zyx", lambda _shape: shape)
    monkeypatch.setattr(backend, "_load_tensors", lambda *args: None)
    monkeypatch.setattr(backend, "_predict_patch", lambda *args: next(responses))
    torch = SimpleNamespace(inference_mode=nullcontext, autocast=lambda *a, **kw: nullcontext())
    frames = np.ones((2, 8, 16, 32), dtype="<u2")
    progress = []
    actual = backend._detect(torch, frames, (0.0, 1.0), b"", progress.append, None)
    # Publisher visits tiles in Z/Y/X order and keeps the first seam
    # peak inside the strict sqrt(2) × six-pixel merge radius.
    np.testing.assert_array_equal(actual, [(4, 2, 15), (4, 2, 24)])
    assert actual.dtype == np.dtype("<i4") and not actual.flags.writeable
    assert progress == [0.5, 1.0]


def test_unsupported_store_reports_a_pathless_unavailable_runtime(tmp_path, monkeypatch):
    model_folder = tmp_path / "managed"
    monkeypatch.setenv("LOCI_MODEL_HOME", str(model_folder))
    monkeypatch.setattr(backend, "_supported_platform", lambda: False)
    status = backend.model_status()
    assert status["code"] == "runtime_unavailable"
    assert status["runtime"]["ready"] is status["ready"] is False
    assert not model_folder.exists()
    with pytest.raises(ValueError, match="supported local CPU environment"):
        backend.install_organoid_positions_model(tmp_path / "model.keras")


def test_runtime_receipt_rejects_lost_model_identity_or_corrupt_normalization():
    shape = (30, 64, 96)
    receipt = {
        **spec.receipt_identity(),
        "shape_zyx": list(shape),
        "patch_shape_zyx": list(spec.patch_shape_zyx(shape)),
        "input_dtype": "<u2",
        "voxel_size_zyx_um": list(spec.MODEL_SPACING_ZYX_UM),
        "intensity_window_detector_values": [1.0, 3.0],
        "torch_build_sha256": "a" * 64,
        "python": "3.12.13",
    }
    spec.validate_runtime_receipt(receipt, shape, np.uint16, spec.MODEL_SPACING_ZYX_UM)
    for mutation in (
        {"time_offsets": [False, True]},
        {"patch_shape_zyx": [32, 160, 128]},
        {"intensity_window_detector_values": [1.0, 1.0]},
        {"torch_build_sha256": "/some/runtime"},
    ):
        with pytest.raises(ValueError, match="receipt|identity"):
            spec.validate_runtime_receipt(
                {**receipt, **mutation}, shape, np.uint16, spec.MODEL_SPACING_ZYX_UM
            )
