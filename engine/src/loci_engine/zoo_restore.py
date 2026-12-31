"""Offline, single-channel CAREamics restoration on a bounded native YX grid."""

from __future__ import annotations

import io
import threading
from collections.abc import Callable
from itertools import product
from pathlib import Path

import numpy as np

from . import cpu_torch, zoo_restore_graph
from .zoo_restore_profiles import (
    CORE,
    EPSILON,
    HALO,
    MAX_PIXELS,
    MAX_SIDE,
    MIN_SIDE,
    RESTORERS,
    Restorer,
)

NUMPY_VERSION = "2.4.6"
TORCH_GIT = "cf30153c4c131c8164ee7798e5022d810682e2cb"
_LOCK = threading.Lock()
_Check = Callable[[], bool] | None
_Crop = tuple[int, int, int, int]


def _check(cancel_check: _Check) -> None:
    if cancel_check is not None and cancel_check():
        raise InterruptedError("Restoration cancelled")


def _profile(model_id: str) -> Restorer:
    if type(model_id) is not str or model_id not in RESTORERS:
        raise ValueError("Select a supported CAREamics restoration model")
    return RESTORERS[model_id]


def _snapshot(model: Restorer, path: Path | bytes) -> bytes:
    # read_state authenticates both forms, including previously managed bytes.
    if type(path) is bytes:
        return path
    if not isinstance(path, Path):
        raise ValueError("Select a local restoration checkpoint or provide immutable bytes")
    from .pinned_checkpoint import PinnedCheckpoint, _local_path
    from .tissue_model_store import _directory

    selected = _local_path(path)
    pin = PinnedCheckpoint(model.profile_id, "weights.pth", model.bytes, model.sha256)
    try:
        with _directory(selected.parent) as parent, io.BytesIO() as content:
            pin._stream(parent, selected.name, write=content.write)
            return content.getvalue()
    except OSError:
        raise ValueError("Unable to read a regular local restoration checkpoint") from None


def _region(image: np.ndarray, crop: _Crop | None) -> _Crop:
    if (
        type(image) not in (np.ndarray, np.memmap)
        or image.ndim != 2
        or image.dtype not in (np.uint8, np.uint16, np.float32)
    ):
        raise ValueError("Choose one scalar YX uint8, uint16 or float32 image")
    height, width = image.shape
    if min(image.shape) < MIN_SIDE or max(image.shape) > MAX_SIDE or height * width > MAX_PIXELS:
        raise ValueError(
            f"Restoration needs {MIN_SIDE}–{MAX_SIDE} pixels per axis and at most "
            f"{MAX_PIXELS} pixels"
        )
    if crop is None:
        return 0, 0, height, width
    if (
        type(crop) is not tuple
        or len(crop) != 4
        or any(type(v) is not int for v in crop)
        or not 0 <= crop[0] < crop[2] <= height
        or not 0 <= crop[1] < crop[3] <= width
    ):
        raise ValueError("Use a non-empty integer (y0, x0, y1, x1) crop inside the field")
    return crop


def _transform(values: np.ndarray, mean: float, std: float) -> np.ndarray:
    # BioImage.IO fixed_zero_mean_unit_variance followed by ensure_dtype.
    # Both the input and the output have their own published mean and std.
    result = np.array(values, dtype=np.float64, order="C", copy=True)
    if not np.isfinite(result).all():
        raise ValueError("Restoration requires finite input and prediction values")
    result -= mean
    result /= std + EPSILON
    with np.errstate(over="ignore"):
        result = result.astype(np.float32)
    if not np.isfinite(result).all():
        raise ValueError("Restoration produced a non-finite intensity")
    return result


def _windows(size: int, start: int, stop: int):
    """Input, retained prediction and destination slices, anchored to the field origin."""
    if size <= CORE + 2 * HALO:
        yield slice(0, size), slice(start, stop), slice(0, stop - start)
        return
    for origin in range(start // CORE * CORE, stop, CORE):
        left = max(origin - HALO, 0)
        right = min(origin + CORE + HALO, size)
        lo, hi = max(start, origin), min(stop, origin + CORE)
        yield slice(left, right), slice(lo - left, hi - left), slice(lo - start, hi - start)


def _restore(
    model: Restorer, path: Path | bytes, image: np.ndarray, region: _Crop, cancel_check: _Check
) -> np.ndarray:
    _check(cancel_check)
    if np.__version__ != NUMPY_VERSION:
        raise ValueError("Restoration requires the pinned NumPy runtime")
    if not _LOCK.acquire(blocking=False):
        raise ValueError("A restoration is already running in this worker")
    try:
        normalized = _transform(image, model.input_mean, model.input_std)
        height, width = normalized.shape
        if height % 4 or width % 4:
            normalized = np.pad(normalized, ((0, -height % 4), (0, -width % 4)), mode="reflect")
        weights = zoo_restore_graph.read_state(model, _snapshot(model, path))
        _check(cancel_check)
        try:
            import torch
        except (ImportError, OSError):
            raise ValueError("Restoration requires the pinned CPU PyTorch runtime") from None

        if (
            str(torch.__version__) != cpu_torch.local_pair()[0]
            or torch.version.git_version != TORCH_GIT
        ):
            raise ValueError("Restoration requires the pinned CPU PyTorch runtime")
        y0, x0, y1, x1 = region
        result = np.empty((y1 - y0, x1 - x0), dtype=np.float32)
        ys = _windows(normalized.shape[0], y0, y1)
        xs = _windows(normalized.shape[1], x0, x1)
        previous = torch.get_num_threads()
        try:
            torch.set_num_threads(1)
            with torch.inference_mode(), torch.autocast("cpu", enabled=False):
                state = {key: torch.from_numpy(value) for key, value in weights.items()}
                for (iy, ky, oy), (ix, kx, ox) in product(ys, xs):
                    tile = torch.from_numpy(np.ascontiguousarray(normalized[iy, ix]))[None, None]
                    _check(cancel_check)
                    prediction = zoo_restore_graph.forward(torch, state, tile, n2v2=model.n2v2)
                    _check(cancel_check)
                    if (
                        prediction.shape != tile.shape
                        or prediction.dtype != torch.float32
                        or prediction.device.type != "cpu"
                        or not torch.isfinite(prediction).all().item()
                    ):
                        raise ValueError("Invalid restoration prediction on the native grid")
                    result[oy, ox] = prediction[0, 0, ky, kx].numpy()
        finally:
            torch.set_num_threads(previous)
        restored = _transform(result, model.output_mean, model.output_std)
        _check(cancel_check)
        return restored
    finally:
        _LOCK.release()


def predict(
    model_id: str, path: Path | bytes, image_yx: np.ndarray, *, cancel_check: _Check = None
) -> np.ndarray:
    """Predict one published-size YX plane in unclipped float32 input intensity units."""
    model = _profile(model_id)
    region = _region(image_yx, None)
    if image_yx.shape != model.shape_yx:
        raise ValueError(f"Use the published YX shape {model.shape_yx} or explicit field mode")
    return _restore(model, path, image_yx, region, cancel_check)


def predict_field(
    model_id: str,
    path: Path | bytes,
    image_yx: np.ndarray,
    *,
    crop_yx: _Crop | None = None,
    cancel_check: _Check = None,
) -> np.ndarray:
    """Loci field extension. Optional half-open (y0, x0, y1, x1) retains full context.

    Supply the complete bounded field for a registered crop. Passing a sliced array
    defines a new field origin and boundaries. Output is an unclipped float32 YX
    estimate on the original pixel grid in the input's recorded intensity units.
    """
    model = _profile(model_id)
    return _restore(model, path, image_yx, _region(image_yx, crop_yx), cancel_check)
