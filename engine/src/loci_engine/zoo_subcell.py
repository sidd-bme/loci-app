"""SubCellSeg v1 on one native, explicitly selected tagged-channel block.

Source, channel, calibration and crop provenance belong to the workbench.
See docs/design/ZOO_SUBCELL.md for the release and the limits of this score.
"""

from __future__ import annotations

import hashlib
from collections.abc import Callable
from dataclasses import dataclass
from types import MappingProxyType

import numpy as np


@dataclass(frozen=True, slots=True)
class SubCellProfile:
    profile_id: str = "subcell-3d"
    name: str = "SubCellSeg 3D"
    domain: str = "One tagged structure in a confocal fluorescence stack (WTC-11 hiPSCs)"
    artifact_id: str = "AllenCell/SubCellSeg"
    version: str = "weights-v1"
    terms: str = "BSD-3-Clause project · no separate weight licence stated"
    url: str = (
        "https://github.com/AllenCell/SubCellSeg/releases/download/weights-v1/subcellseg_v1.pt"
    )
    rdf_url: str = "https://github.com/AllenCell/SubCellSeg/releases/tag/weights-v1"
    bytes: int = 66_716_405
    sha256: str = "858689a3c2fcdf84422c5b375011ad2d822bd8fc556e2ebe48b49603fef89300"
    shape: tuple[int, ...] = (32, 128, 128)
    reference_spacing_um: tuple[float, ...] = (0.29, 0.108, 0.108)
    dtypes: tuple[str, ...] = ("uint8", "uint16", "float32")
    outputs: tuple[str, ...] = ("foreground",)
    processing: str = (
        "One tagged fluorescence channel. Standardize one native 32 × 128 × 128 ZYX "
        "block by its population SD. No resampling. Uncalibrated sigmoid foreground "
        "score only. Check sampling, borders, diffuse signal and shell versus filled "
        "regions. The model does not identify the tag or count objects."
    )


_MODEL = SubCellProfile()
MODELS = MappingProxyType({_MODEL.profile_id: _MODEL})


def _snapshot(model, image):
    if (
        not isinstance(image, np.ndarray)
        or np.ma.isMaskedArray(image)
        or image.shape != model.shape
        or image.dtype.name not in model.dtypes
    ):
        raise ValueError("SubCellSeg needs one 32 × 128 × 128 uint8, uint16 or float32 ZYX block")
    raw = np.array(image, dtype=np.float32, copy=True, order="C")
    if not np.isfinite(raw).all() or raw.min() == raw.max():
        raise ValueError("SubCellSeg needs finite, nonconstant intensities")
    return raw


def _scores(torch, checkpoint, raw, check):
    from .zoo_subcell_network import forward

    x = torch.from_numpy(raw)
    std = x.std(unbiased=False)
    mean = x.mean()
    if not torch.isfinite(std) or std <= 0 or not torch.isfinite(mean):
        raise ValueError("Invalid SubCellSeg block statistics")
    x = (x - mean) / std
    if not torch.isfinite(x).all():
        raise ValueError("Invalid standardized SubCellSeg intensities")
    check()
    logits = forward(checkpoint, x[None, None], check)
    check()
    if (
        not isinstance(logits, torch.Tensor)
        or logits.shape != (1, 1, *raw.shape)
        or logits.dtype != torch.float32
        or logits.device.type != "cpu"
        or not torch.isfinite(logits).all()
    ):
        raise ValueError("Invalid SubCellSeg logits")
    scores = torch.sigmoid(logits[0, 0]).numpy().copy()
    if not np.isfinite(scores).all() or scores.min() < 0 or scores.max() > 1:
        raise ValueError("Invalid SubCellSeg foreground scores")
    return {"foreground": scores}


def predict(
    model_id: str,
    checkpoint: bytes,
    image_zyx: np.ndarray,
    *,
    cancel_check: Callable[[], bool | None] | None = None,
) -> dict[str, np.ndarray]:
    """Score a single acquisition block. Cancellation discards the whole result."""
    from .instanseg_backend import _EXECUTION_LOCK, _import_and_verify_runtime, _torch_cpu_execution

    def check():
        if cancel_check is not None and cancel_check():
            raise InterruptedError("SubCellSeg prediction cancelled")

    check()
    if not isinstance(model_id, str) or model_id not in MODELS:
        raise ValueError("Unknown SubCellSeg profile")
    model = MODELS[model_id]
    raw = _snapshot(model, image_zyx)
    if (
        type(checkpoint) is not bytes
        or len(checkpoint) != model.bytes
        or hashlib.sha256(checkpoint).hexdigest() != model.sha256
    ):
        raise ValueError("SubCellSeg requires the exact published size and SHA-256")
    check()
    if not _EXECUTION_LOCK.acquire(blocking=False):
        raise ValueError("The local CPU model worker is busy.")
    try:
        torch, _ = _import_and_verify_runtime()
        with _torch_cpu_execution(torch):
            result = _scores(torch, checkpoint, raw, check)
    finally:
        _EXECUTION_LOCK.release()
    check()
    return result
