import hashlib
import io
import json
import os
import sys
import threading
from pathlib import Path
from zipfile import ZipFile

import numpy as np
import pytest
import tifffile
from local_links import file_link

from loci_engine import instanseg_backend as backend
from loci_engine import instanseg_spec as spec


def test_unconfigured_status_is_offline_path_free_and_never_imports_torch(tmp_path, monkeypatch):
    home = tmp_path / "private-user-home"
    monkeypatch.setenv("LOCI_MODEL_HOME", str(home))
    # Verify data-only status check does not import torch.
    saved_torch = sys.modules.pop("torch", None)
    try:
        status = backend.instanseg_status()
        assert "torch" not in sys.modules
    finally:
        if saved_torch is not None:
            sys.modules["torch"] = saved_torch

    assert status["model_id"] == backend.MODEL_ID
    assert status["model_present"] is False
    assert status["model_ready"] is False
    assert status["ready"] is False
    assert status["model_reference_pixel_size_um"] == 0.5
    assert str(tmp_path) not in json.dumps(status)
    assert not home.exists()

    profile = backend.instanseg_profile()
    assert profile["outputs"]["cross_layer_id_equivalence"] is False
    assert profile["input"]["axes"] == "CYX"
    assert profile["input"]["model_reference_pixel_size_um"] == 0.5
    assert profile["input"]["stain_inference"] == "none"
    assert str(tmp_path) not in json.dumps(profile)


def test_install_rejects_relative_symlink_wrong_size_and_tampered_archive(tmp_path, monkeypatch):
    home = tmp_path / "models"
    monkeypatch.setenv("LOCI_MODEL_HOME", str(home))

    with pytest.raises(ValueError, match="absolute"):
        backend.install_instanseg_model("relative/fluorescence_nuclei_and_cells.zip")

    bad = tmp_path / "wrong.zip"
    bad.write_bytes(b"not-the-official-archive")
    with pytest.raises(ValueError, match="size or type"):
        backend.install_instanseg_model(bad)

    link = tmp_path / "link.zip"
    kind = file_link(link, bad)
    reason = "symbolic link" if kind == "symlink" else "regular file without links"
    with pytest.raises(ValueError, match=reason):
        backend.install_instanseg_model(link)

    assert not home.exists()


def test_install_cancelled_leaves_store_untouched(tmp_path, monkeypatch):
    home = tmp_path / "models"
    monkeypatch.setenv("LOCI_MODEL_HOME", str(home))
    archive = tmp_path / "archive.zip"
    archive.write_bytes(b"x")
    with pytest.raises(InterruptedError, match="cancelled"):
        backend.install_instanseg_model(archive, cancel_check=lambda: True)
    assert not home.exists()


def test_verify_archive_bytes_rejects_wrong_digest_and_unexpected_members():
    with pytest.raises(ValueError, match="official fluorescence_nuclei_and_cells.zip"):
        backend._verify_archive_bytes(b"short")

    # Even if archive digest were bypassed, member verification must fail closed.
    buf = io.BytesIO()
    with ZipFile(buf, "w") as zf:
        zf.writestr("instanseg.pt", b"fake")
    fake_zip = buf.getvalue()
    with pytest.raises(ValueError, match="official fluorescence_nuclei_and_cells.zip"):
        backend._verify_archive_bytes(fake_zip)


@pytest.mark.parametrize(
    "shape,dtype,pixel_size",
    [
        ((256, 256), np.uint8, None),  # 2D rejected; must be explicit CYX
        ((1, 2, 256, 256), np.uint8, None),  # 4D rejected
        ((0, 64, 64), np.uint8, None),  # 0 channels
        ((33, 64, 64), np.uint8, None),  # exceeds MAX_CHANNELS
        ((2, 31, 64), np.uint8, None),  # below MIN_SIDE
        ((2, 1025, 64), np.uint8, None),  # exceeds MAX_SIDE
        ((16, 1024, 1024), np.uint8, None),  # exceeds MAX_INPUT_ELEMENTS
        ((2, 64, 64), np.float64, None),  # unsupported dtype
        ((2, 64, 64), np.int16, None),  # unsupported signed dtype
        ((2, 64, 64), np.uint8, 0.0),  # non-positive pixel size
        ((2, 64, 64), np.uint8, -0.5),  # negative pixel size
        ((2, 64, 64), np.uint8, float("nan")),  # non-finite pixel size
        ((2, 64, 64), np.uint8, True),  # bool rejected
        ((2, 64, 64), np.uint8, (0.5, 0.5, 0.5)),  # 3D spacing rejected
        ((2, 32, 32), np.uint8, 0.1),  # working grid shrinks below 32x32
        ((2, 512, 512), np.uint8, 2.0),  # working grid exceeds 1024x1024
    ],
)
def test_validate_grid_rejects_invalid_axes_bounds_dtype_and_calibration(shape, dtype, pixel_size):
    with pytest.raises(ValueError):
        backend.validate_instanseg_grid(shape, dtype, acquisition_pixel_size_um=pixel_size)


def test_validate_grid_distinguishes_uncalibrated_reference_and_resampled_scales():
    uncal = backend.validate_instanseg_grid((2, 256, 256), np.uint8)
    assert uncal["calibration_supplied"] is False
    assert uncal["acquisition_pixel_size_um"] is None
    assert uncal["model_reference_pixel_size_um"] == 0.5
    assert uncal["resampled_for_inference"] is False
    assert uncal["scale_policy"] == "native-grid-uncalibrated-no-resampling"
    assert uncal["working_shape_yx"] == [256, 256]

    matched = backend.validate_instanseg_grid(
        (2, 256, 256), np.uint16, acquisition_pixel_size_um=0.502
    )
    assert matched["calibration_supplied"] is True
    assert matched["acquisition_pixel_size_um"] == [0.502, 0.502]
    assert matched["acquisition_pixel_size_axes"] == "YX"
    assert matched["resampled_for_inference"] is False
    assert matched["scale_policy"] == "calibrated-matches-model-reference-scale"

    aniso = backend.validate_instanseg_grid(
        (3, 200, 100), np.float32, acquisition_pixel_size_um=(0.25, 1.0)
    )
    assert aniso["calibration_supplied"] is True
    assert aniso["acquisition_pixel_size_um"] == [0.25, 1.0]
    assert aniso["scale_factor_yx"] == [0.5, 2.0]
    assert aniso["resampled_for_inference"] is True
    assert aniso["working_shape_yx"] == [100, 200]
    assert aniso["input_resampling"] == "bilinear"
    assert aniso["label_resampling"] == "nearest"


def test_nonfinite_type_overflow_and_pre_cancelled_fail_before_loading(tmp_path, monkeypatch):
    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path / "models"))
    with pytest.raises(TypeError, match="NumPy"):
        backend.run_instanseg([[[0.0]]])  # type: ignore[arg-type]

    planes = np.zeros((2, 64, 64), dtype=np.float32)
    planes[0, 0, 0] = np.nan
    with pytest.raises(ValueError, match="finite"):
        backend.run_instanseg(planes)

    planes[0, 0, 0] = 0.0
    with pytest.raises(InterruptedError, match="cancelled"):
        backend.run_instanseg(planes, cancel_check=lambda: True)

    # Missing model fails cleanly with path-free message.
    with pytest.raises(ValueError, match="fluorescence_nuclei_and_cells.zip") as excinfo:
        backend.run_instanseg(planes)
    assert str(tmp_path) not in str(excinfo.value)


def test_serialization_lock_rejects_concurrent_inference(tmp_path, monkeypatch):
    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path / "models"))
    planes = np.zeros((2, 64, 64), dtype=np.uint8)
    assert backend._EXECUTION_LOCK.acquire(blocking=False)
    try:
        with pytest.raises(ValueError, match="already running"):
            backend.run_instanseg(planes)
    finally:
        backend._EXECUTION_LOCK.release()


def test_synthetic_end_to_end_immutability_receipt_and_mid_run_cancellation(tmp_path, monkeypatch):
    """Exercise full preprocessing, immutability, receipt validation and cancellation."""
    torch = pytest.importorskip("torch", exc_type=ModuleNotFoundError)

    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path / "models"))
    monkeypatch.setattr(backend, "_read_exact_regular_file", lambda *a, **kw: b"verified-archive")
    monkeypatch.setattr(backend, "_verify_archive_bytes", lambda *a, **kw: b"verified-weights")

    # Build a fake model returning distinct, non-contiguous IDs across nuclei and cells.
    nuclei_plane = np.zeros((64, 80), dtype=np.float32)
    nuclei_plane[8:20, 10:22] = 1.0
    nuclei_plane[30:44, 40:54] = 2.0
    cells_plane = np.zeros((64, 80), dtype=np.float32)
    cells_plane[6:24, 8:26] = 10.0  # deliberately different ID from nucleus 1
    cells_plane[28:48, 38:58] = 25.0  # deliberately different ID from nucleus 2
    cells_plane[50:60, 60:72] = 55.0  # unnucleated cell

    captured_inputs: list[np.ndarray] = []

    class FakeModel:
        def __call__(self, tensor: torch.Tensor) -> torch.Tensor:
            captured_inputs.append(tensor.detach().cpu().numpy().copy())
            # Mimic InstanSeg's in-place clamp to prove backend passes a private copy.
            tensor.clamp_(-2, 3)
            out = np.stack([nuclei_plane, cells_plane], axis=0)[None, ...]
            return torch.from_numpy(out)

    monkeypatch.setattr(backend, "_load_verified_torchscript", lambda *a, **kw: FakeModel())

    rng = np.random.default_rng(7)
    planes = rng.integers(0, 200, size=(2, 64, 80), dtype=np.uint16)
    planes_copy = planes.copy()

    result = backend.run_instanseg(planes)
    assert np.array_equal(planes, planes_copy)  # caller buffer untouched
    assert len(captured_inputs) == 1 and captured_inputs[0].shape == (1, 2, 64, 80)

    assert result.nuclei.compartment == "nuclei"
    assert result.nuclei.output_channel == 0
    assert result.nuclei.id_namespace == "instanseg-fluorescence:nuclei"
    assert result.nuclei.axes == "YX"
    assert result.nuclei.labels.dtype == np.dtype("<u4")
    assert result.nuclei.labels.shape == (64, 80)
    assert result.nuclei.labels.flags.writeable is False
    assert result.nuclei.instance_count == 2
    assert result.nuclei.min_instance_id == 1 and result.nuclei.max_instance_id == 2

    assert result.cells.compartment == "cells"
    assert result.cells.output_channel == 1
    assert result.cells.id_namespace == "instanseg-fluorescence:cells"
    assert result.cells.axes == "YX"
    assert result.cells.labels.dtype == np.dtype("<u4")
    assert result.cells.labels.shape == (64, 80)
    assert result.cells.labels.flags.writeable is False
    assert result.cells.instance_count == 3
    assert result.cells.min_instance_id == 10 and result.cells.max_instance_id == 55

    # Immutability check: writing into returned label arrays must fail.
    with pytest.raises(ValueError, match="read-only"):
        result.nuclei.labels[0, 0] = 99
    with pytest.raises(ValueError, match="read-only"):
        result.cells.labels[0, 0] = 99

    # Receipt checks: path-free, independent IDs, exact digests.
    receipt = dict(result.receipt)
    assert receipt["cross_layer_id_equivalence"] is False
    assert receipt["adopted"] is False
    assert receipt["parameters"]["calibration_supplied"] is False
    assert receipt["parameters"]["acquisition_pixel_size_um"] is None
    assert receipt["parameters"]["model_reference_pixel_size_um"] == 0.5
    assert str(tmp_path) not in json.dumps(receipt)
    backend.validate_receipt(
        receipt,
        shape_cyx=planes.shape,
        nuclei_labels=result.nuclei.labels,
        cells_labels=result.cells.labels,
    )

    # Tampering with either compartment or receipt must fail validation.
    tampered = result.cells.labels.copy()
    tampered[0, 0] = 7
    with pytest.raises(ValueError, match="cells compartment summary disagrees"):
        backend.validate_receipt(
            receipt,
            shape_cyx=planes.shape,
            nuclei_labels=result.nuclei.labels,
            cells_labels=tampered,
        )

    # Cooperative cancellation after model forward must prevent returning results.
    calls = 0

    def cancel_after_forward() -> bool:
        nonlocal calls
        calls += 1
        return calls >= 6

    with pytest.raises(InterruptedError, match="cancelled"):
        backend.run_instanseg(planes, cancel_check=cancel_after_forward)

    # Ensure execution lock was cleanly released after cancellation.
    assert backend._EXECUTION_LOCK.acquire(blocking=False)
    backend._EXECUTION_LOCK.release()


def test_rejects_noninteger_and_out_of_range_model_outputs():
    fractional = np.zeros((32, 32), dtype=np.float32)
    fractional[1, 1] = 1.5
    with pytest.raises(ValueError, match="non-integer"):
        backend._seal_compartment_layer(fractional, "nuclei", 0, [32, 32])

    negative = np.zeros((32, 32), dtype=np.float32)
    negative[0, 0] = -1.0
    with pytest.raises(ValueError, match="exact integer bounds"):
        backend._seal_compartment_layer(negative, "cells", 1, [32, 32])

    too_large = np.zeros((32, 32), dtype=np.float32)
    too_large[0, 0] = float(spec.MAX_EXACT_FLOAT32_LABEL + 2)
    with pytest.raises(ValueError, match="exact integer bounds"):
        backend._seal_compartment_layer(too_large, "cells", 1, [32, 32])


def test_unsafe_torch_override_disables_runtime(monkeypatch):
    monkeypatch.setenv("TORCH_FORCE_NO_WEIGHTS_ONLY_LOAD", "1")
    rt = spec.runtime_metadata_status()
    assert rt["unsafe_override_present"] is True
    assert rt["ready"] is False
    with pytest.raises(ValueError, match="Unsafe PyTorch serialization override"):
        backend._import_and_verify_runtime()


def test_published_reference_crop_reproduces_deposited_tensors(tmp_path, monkeypatch):
    """Opt-in real-weight check against the exact released 0.1.1 archive and atlas crop."""
    archive_env = os.environ.get("LOCI_INSTANSEG_RELEASE_ZIP")
    if not archive_env:
        pytest.skip("Set LOCI_INSTANSEG_RELEASE_ZIP to the official 0.1.1 archive to run.")
    archive = Path(archive_env).resolve(strict=True)
    atlas = (
        Path(__file__).resolve().parents[2]
        / "desktop/src/renderer/model-zoo/examples/instanseg-fluorescence"
    )
    source = tifffile.imread(atlas / "source-crop.tif")
    ref_nuclei = tifffile.imread(atlas / "nuclei-labels.tif")
    ref_cells = tifffile.imread(atlas / "cells-labels.tif")
    assert source.shape == (2, 256, 256) and source.dtype == np.uint8

    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path / "models"))
    status = backend.install_instanseg_model(archive)
    assert status["ready"] is True and status["model_ready"] is True

    result = backend.run_instanseg(source, acquisition_pixel_size_um=None)
    assert np.array_equal(result.nuclei.labels, ref_nuclei)
    assert np.array_equal(result.cells.labels, ref_cells)
    assert result.nuclei.instance_count == 25 and result.nuclei.foreground_pixels == 6074
    assert result.cells.instance_count == 30 and result.cells.foreground_pixels == 17419
    assert result.receipt["cross_layer_id_equivalence"] is False
    assert result.receipt["parameters"]["calibration_supplied"] is False
    assert result.receipt["parameters"]["resampled_for_inference"] is False

    # Independent check against deposited test-output_instance_segmentation.npy inside the ZIP.
    with ZipFile(archive) as zf:
        deposited = np.load(
            io.BytesIO(zf.read("test-output_instance_segmentation.npy")), allow_pickle=False
        )
    assert np.array_equal(result.nuclei.labels, deposited[0, 0].astype(np.uint32))
    assert np.array_equal(result.cells.labels, deposited[0, 1].astype(np.uint32))
    assert result.nuclei.sha256 == hashlib.sha256(result.nuclei.labels.tobytes()).hexdigest()
    assert result.cells.sha256 == hashlib.sha256(result.cells.labels.tobytes()).hexdigest()

    # Check calibrated equivalent (0.5 um/px) gives bit-identical labels without resampling.
    cal_result = backend.run_instanseg(source, acquisition_pixel_size_um=0.5)
    assert cal_result.receipt["parameters"]["calibration_supplied"] is True
    assert cal_result.receipt["parameters"]["resampled_for_inference"] is False
    assert np.array_equal(cal_result.nuclei.labels, result.nuclei.labels)
    assert np.array_equal(cal_result.cells.labels, result.cells.labels)

    # Check rescaled calibrated input (0.25 um/px) returns native (256, 256) read-only planes.
    rescaled = backend.run_instanseg(source, acquisition_pixel_size_um=0.25)
    assert rescaled.receipt["parameters"]["resampled_for_inference"] is True
    assert rescaled.receipt["parameters"]["working_shape_yx"] == [128, 128]
    assert rescaled.nuclei.labels.shape == (256, 256)
    assert rescaled.cells.labels.shape == (256, 256)
    assert rescaled.nuclei.labels.flags.writeable is False
    assert rescaled.cells.labels.flags.writeable is False
    assert threading.active_count() >= 1
