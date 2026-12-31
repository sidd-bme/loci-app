"""Offline DeepD3 0.1.0 scores from a single native fluorescence YX plane.

The caller owns modality, channel and calibration checks. See
docs/design/ZOO_DENDRITES.md for the fixed and mixed training scales.
"""

from __future__ import annotations

import threading
from collections.abc import Callable
from dataclasses import dataclass
from itertools import product
from types import MappingProxyType

import numpy as np

from . import cpu_torch, zoo_dendrites_weights

MIN_SIDE = 128
MAX_SIDE = 2048
MAX_PIXELS = 1_048_576
TORCH_GIT = "cf30153c4c131c8164ee7798e5022d810682e2cb"
_LOCK = threading.Lock()
_WINDOW = 320
_HALO = 96


@dataclass(frozen=True, slots=True)
class DeepD3Profile:
    profile_id: str
    name: str
    domain: str
    artifact_id: str
    filename: str
    url: str
    processing: str
    bytes: int
    sha256: str
    filters: int
    spacing_um: float | None
    version: str = "0.1.0"
    terms: str = "CC-BY-4.0"
    rdf_url: str = "https://zenodo.org/records/7590705"


def _profile(filters: int, fixed: bool, file_id: str, size: int, digest: str) -> DeepD3Profile:
    scale = "94nm" if fixed else "mixed"
    sampling = "94 nm/px" if fixed else "mixed XY sampling"
    key = f"deepd3-{filters}f-{scale}"
    filename = f"DeepD3_{filters}F{'_94nm' if fixed else ''}.h5"
    guidance = (
        "Requires 0.094 µm/px on both axes."
        if fixed
        else "Trained at mixed pixel sizes. Check native XY spacing before use."
    )
    return DeepD3Profile(
        profile_id=key,
        name=f"DeepD3 {filters}F · {sampling}",
        domain="Dendrites and spines in two-photon or confocal neuronal fluorescence",
        artifact_id=file_id,
        filename=filename,
        url=f"https://zenodo.org/api/records/7590705/files/{filename}/content",
        processing=(
            f"{guidance} Single bright-on-dark YX plane, {MIN_SIDE}–{MAX_SIDE} px per axis, "
            f"≤{MAX_PIXELS:,} pixels. Plane min–max to [−1, 1], reflect bottom/right to "
            "multiples of 32, crop back without resampling. Separate uncalibrated dendrite "
            "and spine sigmoid scores. No cleaning or counting."
        ),
        bytes=size,
        sha256=digest,
        filters=filters,
        spacing_um=0.094 if fixed else None,
    )


MODELS = MappingProxyType(
    {
        p.profile_id: p
        for p in (
            _profile(
                8,
                False,
                "0fb634f6-2104-42c6-a91e-a644fec4992a",
                2_461_672,
                "717e0a5b22a953be227c535d6d315a1acca1cb5cf2fe3d56f2524548091095b6",
            ),
            _profile(
                16,
                False,
                "d8efd40b-4cb3-4eb3-ab6a-81ba8aa34868",
                8_969_496,
                "5afdf636baf49570c7146cad6a4ad2cec16aac2b2c3f56d4676be46049377bcf",
            ),
            _profile(
                32,
                False,
                "445a6d1b-239b-42c3-b7d2-80b2db61dfda",
                34_978_216,
                "5d1bc0351b99418df45488d81d4d022022ccc175002b9e2ece9d17dd8891b49c",
            ),
            _profile(
                8,
                True,
                "a94dd5ba-a9cf-4e8e-9d21-2f6d4fe7dc06",
                2_461_672,
                "35cefbdf9979f7c9c20d4877458944655af96b7c556f4b1cc4742c92212bba0e",
            ),
            _profile(
                16,
                True,
                "90f90743-aa47-4d76-aad0-ac15996f32b3",
                8_969_496,
                "e5db07c59378c6ad7ff503f997f012ae3fb145ab4a33630a18947e069d63f15f",
            ),
            _profile(
                32,
                True,
                "fac0ac36-40f8-49d7-bf94-229bfb87f553",
                34_978_216,
                "3f6a76aaf35ec30e08caea3d1c3c33c9e30a751a305256a286fcf489c8c97c34",
            ),
        )
    }
)


def _normalize(image: np.ndarray) -> np.ndarray:
    if (
        type(image) not in (np.ndarray, np.memmap)
        or image.ndim != 2
        or image.dtype not in (np.uint8, np.uint16, np.float32)
        or min(image.shape) < MIN_SIDE
        or max(image.shape) > MAX_SIDE
        or image.size > MAX_PIXELS
    ):
        raise ValueError(
            f"DeepD3 needs one uint8, uint16 or float32 YX plane, {MIN_SIDE}–{MAX_SIDE} "
            f"pixels per axis and at most {MAX_PIXELS:,} pixels"
        )
    # Upstream whole-plane arithmetic uses NumPy true division on integers
    # (float64), float32 on float32, then float32 network input.
    x = np.array(image, order="C", copy=True, subok=False)
    low, high = x.min(), x.max()
    with np.errstate(over="ignore", invalid="ignore"):
        span = high - low
    if not np.isfinite(span) or span <= 0:
        raise ValueError("DeepD3 needs finite, nonconstant intensity with a finite range")
    plane = ((x - low) / span * 2 - 1).astype(np.float32, copy=False)
    if not np.isfinite(plane).all() or plane.min() < -1 or plane.max() > 1:
        raise ValueError("Invalid DeepD3 normalized plane")
    h, w = plane.shape
    return np.pad(plane, ((0, -h % 32), (0, -w % 32)), mode="reflect")


def _windows(length: int):
    """Aligned input, retained and destination slices. Every output is written once."""
    # The complete graph reaches up to 91 pixels away. Rounding up to 96
    # preserves the phase of all four pools, even at internal window edges.
    start = 0
    while start < length:
        left = max(0, start - _HALO)
        right = min(length, left + _WINDOW)
        stop = length if right == length else right - _HALO
        yield slice(left, right), slice(start - left, stop - left), slice(start, stop)
        start = stop


def _forward(torch, state, tile, check):
    # Reuse the engine's row-wise 3x3 convolution to bound CPU im2col scratch.
    from .zoo_gel_network import _conv as bounded_conv2d

    f = torch.nn.functional

    def conv(x, name, residual=None):
        check()
        y = bounded_conv2d(x, state[name + ".kernel"])
        bn = name + "_BN."
        y = f.batch_norm(
            y,
            state[bn + "moving_mean"],
            state[bn + "moving_variance"],
            state[bn + "gamma"],
            state[bn + "beta"],
            training=False,
            eps=0.001,
        )
        if residual is not None:
            y.add_(residual)
        return f.silu(y, inplace=True)

    skips = []
    x = tile
    for level in range(4):
        name = f"enc_layer{level}"
        residual = f.conv2d(x, state[name + "_identity.kernel"])
        x = conv(conv(x, name + "_conv1"), name + "_conv2", residual)
        skips.append(x)
        x = f.max_pool2d(x, 2)
    latent = conv(x, "latent_conv")

    def decode(branch):
        x = latent
        for level in range(4, 0, -1):
            check()
            up = f.interpolate(x, scale_factor=2, mode="nearest")
            x = torch.cat((up, skips[level - 1]), dim=1)
            del up
            name = f"{branch}_dec_layer{level}"
            x = conv(conv(x, name + "_conv1"), name + "_conv2")
        check()
        return f.conv2d(x, state[branch + ".kernel"], state[branch + ".bias"])

    return torch.cat((decode("dendrites"), decode("spines")), dim=1)


def _scores(torch, weights, plane, shape, check):
    state = {key: torch.from_numpy(value) for key, value in weights.items()}
    scores = np.empty((2, *plane.shape), dtype=np.float32)
    for (iy, ky, oy), (ix, kx, ox) in product(*map(_windows, plane.shape)):
        check()
        tile = torch.from_numpy(np.ascontiguousarray(plane[iy, ix]))[None, None]
        logits = _forward(torch, state, tile, check)
        check()
        if (
            not isinstance(logits, torch.Tensor)
            or logits.device.type != "cpu"
            or logits.dtype != torch.float32
            or logits.shape != (1, 2, *tile.shape[-2:])
            or not torch.isfinite(logits).all().item()
        ):
            raise ValueError("Invalid DeepD3 two-channel logits")
        scores[:, oy, ox] = torch.sigmoid(logits[0, :, ky, kx]).numpy()
    if not np.isfinite(scores).all() or scores.min() < 0 or scores.max() > 1:
        raise ValueError("Invalid DeepD3 scores")
    h, w = shape
    return {"dendrite": scores[0, :h, :w].copy(), "spine": scores[1, :h, :w].copy()}


def predict(
    model_id: str,
    checkpoint: bytes,
    image_yx: np.ndarray,
    *,
    cancel_check: Callable[[], bool | None] | None = None,
) -> dict[str, np.ndarray]:
    """Return two registered float32 score planes. A true or raising callback aborts."""

    def check():
        if cancel_check is not None and cancel_check():
            raise InterruptedError("DeepD3 prediction cancelled")

    check()
    if type(model_id) is not str or model_id not in MODELS:
        raise ValueError("Unknown DeepD3 profile")
    if not _LOCK.acquire(blocking=False):
        raise ValueError("A DeepD3 prediction is already running in this worker")
    try:
        plane = _normalize(image_yx)
        shape = image_yx.shape
        check()
        weights = zoo_dendrites_weights.read_state(MODELS[model_id], checkpoint, check)
        check()
        try:
            import torch
        except (ImportError, OSError):
            raise ValueError("DeepD3 requires the packaged CPU PyTorch runtime") from None
        if (
            str(torch.__version__) != cpu_torch.local_pair()[0]
            or torch.version.git_version != TORCH_GIT
            or torch.version.cuda is not None
        ):
            raise ValueError("DeepD3 requires the packaged CPU PyTorch runtime")
        previous = torch.get_num_threads()
        try:
            torch.set_num_threads(1)
            with torch.inference_mode(), torch.autocast("cpu", enabled=False):
                results = _scores(torch, weights, plane, shape, check)
        finally:
            torch.set_num_threads(previous)
        check()
        return results
    finally:
        _LOCK.release()
