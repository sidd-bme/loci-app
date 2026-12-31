"""Offline BioImage.IO tough-lion v0, one scalar fluorescence field on CPU.

The published model estimates additive Gaussian noise. See docs/design/ZOO_DNCNN.md
for the input scale, the Loci output transform and the limits on interpretation.
"""

from __future__ import annotations

import hashlib
import math
from collections.abc import Callable
from dataclasses import dataclass

import numpy as np

from . import cpu_torch, zoo_restore

SHAPE = (256, 256)
EPSILON = 1e-6
FILENAME = "weights.pt"
PUBLICATION = "https://doi.org/10.1109/TIP.2017.2662206"


@dataclass(frozen=True, slots=True)
class DnCNN:
    profile_id: str = "dncnn-gray-blind"
    artifact_id: str = "tough-lion"
    name: str = "DnCNN Blind Gaussian Denoiser for Fluorescence Microscopy"
    domain: str = "Scalar fluorescence with approximately additive white Gaussian noise"
    version: str = "v0"
    terms: str = "MIT"
    bytes: int = 2_684_422
    sha256: str = "c1bc1ade186a645dc58291df87232f3827ab69ece6f85f12c3441cb2c44c6e66"
    rdf_bytes: int = 2504
    rdf_sha256: str = "ca4c0b64d18e677133f53ee4dac4c30fd92ec76036a5cb962083594c8f7e15c3"
    input_sha256: str = "e307685a4df176ac68e7f602d99b363a413100be10fe99446ff379ab482dc71c"
    output_sha256: str = "e9599470bb31f6fc6023b70fa843a8919b0ff12678fe684c6e612e06c04bb89e"
    shape: tuple[int, int] = SHAPE
    dtypes: tuple[str, ...] = ("uint8", "uint16", "float32")
    outputs: tuple[str, ...] = ("restored",)
    processing: str = (
        "One native 256 × 256 scalar plane with span above 1e-6. Subtract the minimum, "
        "divide by span + 1e-6, subtract the predicted noise on CPU, clip to [0, 1] "
        "and map to the source range. Trained on natural images. Shot noise or patterns "
        "may remain. Check for lost or invented detail and measure on the source."
    )

    def source(self, filename: str) -> str:
        base = "https://hypha.aicell.io/bioimage-io/artifacts"
        return f"{base}/{self.artifact_id}/files/{filename}?version={self.version}"

    @property
    def url(self) -> str:
        return self.source(FILENAME)

    @property
    def rdf_url(self) -> str:
        return self.source("bioimageio.yaml")


MODEL = DnCNN()


def _weights(checkpoint: bytes):
    """Read only contiguous OIYX kernels and biases in this exact snapshot."""
    if (
        type(checkpoint) is not bytes
        or len(checkpoint) != MODEL.bytes
        or hashlib.sha256(checkpoint).hexdigest() != MODEL.sha256
    ):
        raise ValueError("DnCNN requires immutable weights of the exact size and SHA-256")
    # The first ten storages have 64-byte gaps before their payloads. From
    # data/10 onward each gap is 128 bytes. No archive or code is loaded.
    offset = 0
    layers = []
    for i in range(20):
        inputs, outputs = (1 if i == 0 else 64), (1 if i == 19 else 64)
        gap = 64 if i < 5 else 128
        shape = (outputs, inputs, 3, 3)
        kernel = np.frombuffer(checkpoint, "<f4", math.prod(shape), offset + gap).reshape(shape)
        offset += gap + kernel.nbytes
        bias = np.frombuffer(checkpoint, "<f4", outputs, offset + gap)
        offset += gap + bias.nbytes
        if not np.isfinite(kernel).all() or not np.isfinite(bias).all():
            raise ValueError("Non-finite DnCNN weights")
        layers.append((kernel.copy(), bias.copy()))
    if offset != 2_668_164:
        raise ValueError("Unexpected DnCNN storage layout")
    return layers


def _normalize(image: np.ndarray):
    if (
        type(image) not in (np.ndarray, np.memmap)
        or image.shape != SHAPE
        or image.dtype not in (np.uint8, np.uint16, np.float32)
    ):
        raise ValueError("DnCNN requires a scalar 256 × 256 YX uint8, uint16 or float32 field")
    field = np.array(image, dtype=np.float64, order="C", copy=True)
    if not np.isfinite(field).all():
        raise ValueError("DnCNN requires finite intensities")
    low, high = float(field.min()), float(field.max())
    span = high - low
    if not EPSILON < span <= float(np.finfo(np.float32).max):
        raise ValueError("DnCNN requires a finite float32 intensity span above 1e-6")
    # BioImage.IO scale_range over Y and X, then ensure_dtype(float32).
    return ((field - low) / (span + EPSILON)).astype(np.float32), low, high


def _forward(torch, layers, field, check):
    from .zoo_gel_network import _conv as bounded_conv

    noise = field
    for i, (kernel, bias) in enumerate(layers):
        check()
        noise = bounded_conv(noise, torch.from_numpy(kernel), torch.from_numpy(bias))
        if i < 19:
            noise.relu_()
    return field - noise


def predict(
    model_id: str,
    checkpoint: bytes,
    image_yx: np.ndarray,
    *,
    cancel_check: Callable[[], bool | None] | None = None,
) -> np.ndarray:
    """Return an owned float32 estimate on the input YX grid in its intensity range."""
    if type(model_id) is not str or model_id != MODEL.profile_id:
        raise ValueError("Select the supported DnCNN profile")

    def check():
        zoo_restore._check(cancel_check)

    check()
    if np.__version__ != zoo_restore.NUMPY_VERSION:
        raise ValueError("Restoration requires the pinned NumPy runtime")
    if not zoo_restore._LOCK.acquire(blocking=False):
        raise ValueError("A restoration is already running in this worker")
    try:
        normalized, low, high = _normalize(image_yx)
        layers = _weights(checkpoint)
        check()
        try:
            import torch
        except (ImportError, OSError):
            raise ValueError("Restoration requires the pinned CPU PyTorch runtime") from None
        if (
            str(torch.__version__) != cpu_torch.local_pair()[0]
            or torch.version.git_version != zoo_restore.TORCH_GIT
            or torch.version.cuda is not None
        ):
            raise ValueError("Restoration requires the pinned CPU PyTorch runtime")
        previous = torch.get_num_threads()
        try:
            torch.set_num_threads(1)
            with torch.inference_mode(), torch.autocast("cpu", enabled=False):
                field = torch.from_numpy(normalized)[None, None]
                result = _forward(torch, layers, field, check)
                if (
                    not isinstance(result, torch.Tensor)
                    or result.shape != field.shape
                    or result.device.type != "cpu"
                    or result.dtype != torch.float32
                    or not torch.isfinite(result).all().item()
                ):
                    raise ValueError("Invalid DnCNN prediction before clipping")
                # Interpolate both endpoints explicitly. For widely separated
                # magnitudes, low + (high - low) can lose high entirely.
                unit = result[0, 0].clamp(0, 1).numpy().astype(np.float64)
                estimate = ((1 - unit) * low + unit * high).astype(np.float32, order="C")
        finally:
            torch.set_num_threads(previous)
        if not np.isfinite(estimate).all() or estimate.min() < low or estimate.max() > high:
            raise ValueError("Invalid DnCNN estimate in source units")
        check()
        return estimate
    finally:
        zoo_restore._LOCK.release()
