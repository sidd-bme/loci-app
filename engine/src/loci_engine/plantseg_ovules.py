"""Bounded native-grid CPU boundary prediction for PlantSeg confocal ovules ds1x.

Wolny et al., eLife 2020 (10.7554/eLife.57613). Wolny and Cerrone's released
checkpoint (Zenodo 7772553, CC BY 4.0) predicts cell-wall probabilities. An
instance result requires a separate partitioning step. No runtime provisioning
or network access is performed by this numerical layer.
"""

from __future__ import annotations

import hashlib
import io
import math
import os
import platform
import re
import threading
from dataclasses import dataclass
from itertools import product

import numpy as np

from . import cpu_torch

MODEL = "confocal_3D_unet_ovules_ds1x"
WEIGHTS_SHA256 = "9fd5bdb05f01b6eb284c2aac278570a5563dab5c2356d044a95e4c2df179d308"
WEIGHTS_BYTES = 16_345_313
MODEL_SPACING = (0.235, 0.075, 0.075)
DS2_SPACING = (0.235, 0.15, 0.15)
PATCH = (32, 128, 128)
STRIDE = (20, 100, 100)
MAX_MODEL_SHAPE = (64, 224, 224)
TORCH_VERSION = "2.13.0"
TORCH_GIT = "cf30153c4c131c8164ee7798e5022d810682e2cb"
BOUNDARY_IDENTITY = {
    "schema": "loci.plantseg-boundary/v1",
    "model": MODEL,
    "weights_sha256": WEIGHTS_SHA256,
    "weights_doi": "10.5281/zenodo.7772553",
    "weights_license": "CC-BY-4.0",
    "method_doi": "10.7554/eLife.57613",
    "output_kind": "cell-wall-probability",
    "input_axes": "BCZYX",
    "output_axes": "ZYX",
    "batch": 1,
    "channels": 1,
    "blending": "mean of overlapping probabilities",
    "sampling": "voxel-centre quadratic input and linear output when changing XY scale",
}
CPU_RUNTIME = {
    "device": "cpu",
    "threads": 2,
    "torch": TORCH_VERSION,
    "torch_git": TORCH_GIT,
    "numpy": "2.4.6",
    "scipy": "1.18.1",
    "autocast": False,
}
NORMALIZATION = "whole model-grid context, population std, float32"
_LOCK = threading.Lock()


@dataclass(frozen=True)
class BoundaryPrediction:
    probabilities: np.ndarray
    receipt: dict


def digest(array):
    return hashlib.sha256(memoryview(np.ascontiguousarray(array)).cast("B")).hexdigest()


def validate_boundary_receipt(receipt, grid):
    fields = {
        *BOUNDARY_IDENTITY,
        "runtime",
        "grid",
        "normalization",
        "raw_sha256",
        "boundary_sha256",
    }
    if (
        not isinstance(receipt, dict)
        or set(receipt) != fields
        or any(
            type(receipt[k]) is not type(v) or receipt[k] != v for k, v in BOUNDARY_IDENTITY.items()
        )
        or receipt["grid"] != grid
    ):
        raise ValueError("PlantSeg model identity or source grid disagrees with its receipt")
    rt = receipt["runtime"]
    pair = cpu_torch.receipt_pair(rt.get("torch")) if isinstance(rt, dict) else None
    norm = receipt["normalization"]
    if (
        pair is None
        or set(rt) != {*CPU_RUNTIME, "torch_build_sha256", "python"}
        or any(
            type(rt[k]) is not type(v) or rt[k] != v
            for k, v in cpu_torch.versions(CPU_RUNTIME, pair).items()
        )
        or not isinstance(rt["python"], str)
        or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", rt["python"])
        or not isinstance(norm, dict)
        or set(norm) != {"basis", "mean", "std"}
        or norm["basis"] != NORMALIZATION
        or any(type(norm[k]) is not float or not math.isfinite(norm[k]) for k in ("mean", "std"))
        or norm["std"] <= 0
    ):
        raise ValueError("PlantSeg runtime or intensity-normalization receipt is invalid")
    for value in (rt["torch_build_sha256"], receipt["raw_sha256"], receipt["boundary_sha256"]):
        if not isinstance(value, str) or not re.fullmatch("[0-9a-f]{64}", value):
            raise ValueError("Invalid PlantSeg voxel or runtime digest")


def check_cancel(check):
    if check is not None and check():
        raise InterruptedError("PlantSeg execution cancelled")


def preflight(shape_zyx, dtype, spacing_zyx_um):
    if (
        not isinstance(shape_zyx, (list, tuple))
        or len(shape_zyx) != 3
        or any(type(i) is not int or i <= 0 for i in shape_zyx)
        or np.dtype(dtype) not in (np.uint8, np.uint16, np.float32)
    ):
        raise ValueError(
            "Choose an explicitly registered scalar ZYX uint8, uint16 or float32 volume"
        )
    if (
        not isinstance(spacing_zyx_um, (list, tuple))
        or len(spacing_zyx_um) != 3
        or any(type(v) not in (float, int) or not math.isfinite(v) for v in spacing_zyx_um)
    ):
        raise ValueError("PlantSeg needs calibrated ZYX spacing in micrometres")
    spacing = tuple(spacing_zyx_um)
    # The two checked grids are the training acquisition and its published XY-downsampled test data.
    if spacing not in (MODEL_SPACING, DS2_SPACING):
        raise ValueError("Unsupported PlantSeg calibration; use the ds1x or registered ds2x grid")
    factor = 2 if spacing == DS2_SPACING else 1
    native = tuple(shape_zyx)
    model = (native[0], native[1] * factor, native[2] * factor)
    if any(not lo <= n <= hi for n, lo, hi in zip(model, PATCH, MAX_MODEL_SHAPE, strict=True)):
        raise ValueError("The model-grid context must span 32–64 Z and 128–224 Y and X voxels")
    starts = [
        sorted(set(range(0, n - p + 1, s)) | {n - p})
        for n, p, s in zip(model, PATCH, STRIDE, strict=True)
    ]
    return {
        "axes": "ZYX",
        "native_shape_zyx": list(native),
        "input_dtype": np.dtype(dtype).str,
        "spacing_zyx_um": list(spacing),
        "model_shape_zyx": list(model),
        "model_spacing_zyx_um": list(MODEL_SPACING),
        "xy_upsample_factor": factor,
        "patch_zyx": list(PATCH),
        "stride_zyx": list(STRIDE),
        "patch_starts": starts,
    }


def _load_network(checkpoint, *, dimension=3, width=32, outputs=1):
    import torch

    from .plantseg_network import OvulesUNet

    if (
        str(torch.__version__) != cpu_torch.local_pair()[0]
        or torch.version.git_version != TORCH_GIT
        or "TORCH_FORCE_NO_WEIGHTS_ONLY_LOAD" in os.environ
    ):
        raise ValueError("PlantSeg requires the pinned CPU PyTorch runtime and restricted loading")
    state = torch.load(io.BytesIO(checkpoint), weights_only=True, map_location="cpu")
    with torch.device("meta"):
        net = OvulesUNet(dimension=dimension, width=width, outputs=outputs)
    expected = net.state_dict()
    if not isinstance(state, dict) or state.keys() != expected.keys():
        raise ValueError("PlantSeg checkpoint tensor names disagree with the pinned architecture")
    for name, tensor in state.items():
        if (
            type(tensor) is not torch.Tensor
            or tensor.device.type != "cpu"
            or tensor.layout != torch.strided
            or tensor.dtype != torch.float32
            or tensor.shape != expected[name].shape
            or not torch.isfinite(tensor).all().item()
        ):
            raise ValueError("PlantSeg checkpoint tensor shape, type or values are invalid")
    net.load_state_dict(state, strict=True, assign=True)
    return net.eval()


def predict_plantseg_boundaries(raw_zyx, *, spacing_zyx_um, checkpoint: bytes, cancel_check=None):
    """Predict immutable float32 wall probabilities on the original context voxel centres."""
    check_cancel(cancel_check)
    if not isinstance(raw_zyx, np.ndarray):
        raise ValueError("PlantSeg needs a native scalar NumPy ZYX array")
    grid = preflight(raw_zyx.shape, raw_zyx.dtype, spacing_zyx_um)
    if (
        type(checkpoint) is not bytes
        or len(checkpoint) != WEIGHTS_BYTES
        or hashlib.sha256(checkpoint).hexdigest() != WEIGHTS_SHA256
    ):
        raise ValueError("Select the exact Zenodo 7772553 ds1x numerical checkpoint")
    snapshot = np.array(raw_zyx, order="C", copy=True)
    if not np.isfinite(snapshot).all():
        raise ValueError("PlantSeg source values must be finite")
    import scipy
    from scipy.ndimage import affine_transform

    if scipy.__version__ != CPU_RUNTIME["scipy"] or np.__version__ != CPU_RUNTIME["numpy"]:
        raise ValueError("PlantSeg requires the pinned NumPy and SciPy CPU preprocessing runtime")
    model_raw = snapshot.astype(np.float32)
    if grid["xy_upsample_factor"] == 2:
        model_raw = affine_transform(
            model_raw,
            [1, 0.5, 0.5],
            offset=[0, -0.25, -0.25],
            output_shape=grid["model_shape_zyx"],
            order=2,
            mode="reflect",
        )
    mean, std = float(model_raw.mean()), float(model_raw.std())
    if not math.isfinite(mean) or not math.isfinite(std) or std <= 0:
        raise ValueError("PlantSeg requires nonconstant finite context intensity")
    normalized = (model_raw - mean) / max(std, 1e-10)
    if not np.isfinite(normalized).all():
        raise ValueError("PlantSeg normalization produced non-finite values")
    check_cancel(cancel_check)
    if not _LOCK.acquire(blocking=False):
        raise ValueError("A PlantSeg inference is already running in this worker")
    try:
        import torch

        threads = torch.get_num_threads()
        try:
            torch.set_num_threads(2)
            with torch.inference_mode(), torch.autocast("cpu", enabled=False):
                net = _load_network(checkpoint)
                scores = np.zeros(grid["model_shape_zyx"], dtype="<f4")
                visits = np.zeros(scores.shape, np.uint8)
                for start in product(*grid["patch_starts"]):
                    check_cancel(cancel_check)
                    region = tuple(slice(s, s + n) for s, n in zip(start, PATCH, strict=True))
                    patch = torch.from_numpy(normalized[region][None, None].copy())
                    scores[region] += net(patch)[0, 0].numpy()
                    visits[region] += 1
                scores /= visits
        finally:
            torch.set_num_threads(threads)
    finally:
        _LOCK.release()
    check_cancel(cancel_check)
    if grid["xy_upsample_factor"] == 2:
        scores = affine_transform(
            scores,
            [1, 2, 2],
            offset=[0, 0.5, 0.5],
            output_shape=snapshot.shape,
            order=1,
            mode="reflect",
        )
    if not np.isfinite(scores).all() or scores.min() < 0 or scores.max() > 1:
        raise ValueError("PlantSeg output exceeds the boundary-probability range")
    scores = np.frombuffer(scores.tobytes(order="C"), dtype="<f4").reshape(snapshot.shape)
    receipt = {
        **BOUNDARY_IDENTITY,
        "grid": grid,
        "raw_sha256": digest(snapshot),
        "boundary_sha256": digest(scores),
        "normalization": {
            "basis": NORMALIZATION,
            "mean": mean,
            "std": std,
        },
        "runtime": {
            **cpu_torch.versions(CPU_RUNTIME, cpu_torch.local_pair()),
            "torch_build_sha256": hashlib.sha256(torch.__config__.show().encode()).hexdigest(),
            "python": platform.python_version(),
        },
    }
    validate_boundary_receipt(receipt, grid)
    return BoundaryPrediction(scores, receipt)
