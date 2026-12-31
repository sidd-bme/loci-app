"""MitoSegNet v1 foreground scores on a native fluorescence YX plane.

See docs/design/ZOO_MITOFLUO.md for the source, sampling limits and replay.
The checkpoint is an immutable snapshot supplied by the caller.
"""

from __future__ import annotations

import hashlib
import threading
from collections.abc import Callable
from dataclasses import dataclass
from itertools import product
from types import MappingProxyType

import numpy as np

from . import cpu_torch

MIN_SIDE = 128
MAX_SIDE = 1024
MAX_PIXELS = MAX_SIDE * MAX_SIDE
_TILE = 656
_BORDER = 40
_LOCK = threading.Lock()


@dataclass(frozen=True, slots=True)
class MitoFluoProfile:
    profile_id: str
    name: str
    domain: str
    artifact_id: str
    version: str
    terms: str
    url: str
    rdf_url: str
    processing: str
    bytes: int
    sha256: str
    spacing_um: float | None = None
    min_side: int = MIN_SIDE
    max_side: int = MAX_SIDE
    max_pixels: int = MAX_PIXELS


_MITOSEGNET = MitoFluoProfile(
    profile_id="mitosegnet",
    name="MitoSegNet",
    domain="2D mitochondrial fluorescence (C. elegans muscle mitoGFP projections)",
    artifact_id="zenodo-3539340",
    version="v1",
    terms="CC-BY-4.0",
    url="https://zenodo.org/api/records/3539340/files/MitoSegNet_model.hdf5/content",
    rdf_url="https://zenodo.org/records/3539340",
    processing=(
        "One uint8 fluorescence YX plane, 128–1024 px per axis. Float32 ÷ 255, "
        "656×656 native tiles with mirrored borders and midpoint seams. "
        "Uncalibrated mitochondrial foreground sigmoid scores only. "
        "Review scale, contrast, crossings and edges before interpreting connectivity."
    ),
    bytes=372_759_392,
    sha256="6269a1cbfc95d550e416c1ab33fb9ebc3e2b725525dea5610d144bc7a84855fa",
)
MODELS = MappingProxyType({_MITOSEGNET.profile_id: _MITOSEGNET})


def _snapshot(model, image):
    if (
        not isinstance(image, np.ndarray)
        or np.ma.isMaskedArray(image)
        or image.ndim != 2
        or image.dtype != np.uint8
        or not all(model.min_side <= n <= model.max_side for n in image.shape)
        or image.size > model.max_pixels
    ):
        raise ValueError("MitoSegNet requires one uint8 YX plane, 128–1024 px per axis")
    raw = np.array(image, dtype=np.uint8, copy=True, order="C")
    if raw.min() == raw.max():
        raise ValueError("MitoSegNet requires nonconstant intensity")
    return raw


def _axis(n: int):
    """Return symmetric padding and (window start, destination, local crop) triples."""
    if n < _TILE:
        left = (_TILE - n) // 2
        return (left, _TILE - n - left), ((0, slice(0, n), slice(left, left + n)),)
    # At most two tiles for this profile. Cut at the midpoint of the overlap.
    mid = n // 2
    right = _TILE - _BORDER
    return (_BORDER, _BORDER), (
        (0, slice(0, mid), slice(_BORDER, _BORDER + mid)),
        (n + 2 * _BORDER - _TILE, slice(mid, n), slice(right - (n - mid), right)),
    )


def _predict_field(checkpoint, raw, check):
    import torch

    from .zoo_mitofluo_network import network

    forward = network(checkpoint, check)
    py, rows = _axis(raw.shape[0])
    px, cols = _axis(raw.shape[1])
    padded = np.pad(raw, (py, px), mode="symmetric")
    # A missing crop must fail the finite-score check before publication.
    scores = np.full(raw.shape, np.nan, dtype=np.float32)
    for (y, dst_y, src_y), (x, dst_x, src_x) in product(rows, cols):
        check()
        tile = padded[y : y + _TILE, x : x + _TILE].astype(np.float32)
        tile /= np.float32(255)
        logits = forward(torch.from_numpy(tile)[None, None])
        check()
        if (
            not isinstance(logits, torch.Tensor)
            or logits.shape != (1, 1, _TILE, _TILE)
            or logits.dtype != torch.float32
            or logits.device.type != "cpu"
            or not torch.isfinite(logits).all().item()
        ):
            raise ValueError("Invalid MitoSegNet tile logits")
        scores[dst_y, dst_x] = torch.sigmoid(logits[0, 0, src_y, src_x]).numpy()
    if not np.isfinite(scores).all() or scores.min() < 0 or scores.max() > 1:
        raise ValueError("Invalid MitoSegNet foreground scores")
    return scores


def predict(
    model_id: str,
    checkpoint: bytes,
    image_yx: np.ndarray,
    *,
    cancel_check: Callable[[], bool | None] | None = None,
) -> dict[str, np.ndarray]:
    """Return native YX scores. A true or raising callback cancels the entire field."""

    def check():
        if cancel_check is not None and cancel_check():
            raise InterruptedError("MitoSegNet prediction cancelled")

    check()
    if not isinstance(model_id, str) or model_id not in MODELS:
        raise ValueError("Unknown mitochondrial fluorescence profile")
    model = MODELS[model_id]
    if not _LOCK.acquire(blocking=False):
        raise ValueError("A MitoSegNet prediction is already running in this worker")
    try:
        raw = _snapshot(model, image_yx)
        if (
            type(checkpoint) is not bytes
            or len(checkpoint) != model.bytes
            or hashlib.sha256(checkpoint).hexdigest() != model.sha256
        ):
            raise ValueError("MitoSegNet requires the exact published size and SHA-256")
        check()
        import torch

        if str(torch.__version__) != cpu_torch.local_pair()[0]:
            raise ValueError("MitoSegNet requires the pinned Loci CPU PyTorch runtime")
        previous = torch.get_num_threads()
        try:
            torch.set_num_threads(1)
            with torch.inference_mode(), torch.autocast("cpu", enabled=False):
                scores = _predict_field(checkpoint, raw, check)
        finally:
            torch.set_num_threads(previous)
        check()
        return {"mitochondria": scores}
    finally:
        _LOCK.release()
