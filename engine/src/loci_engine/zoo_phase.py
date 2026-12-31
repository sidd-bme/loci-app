"""BioImage.IO discreet-rooster. One native pancreatic phase-contrast field.

The caller binds acquisition, calibration, level-zero extent and original
scalar samples. Only numeric ranges in the exact Keras checkpoint are read.
See docs/design/ZOO_PHASE.md for the score and reference-mask distinction.
"""

from __future__ import annotations

import hashlib
import math
from collections.abc import Callable
from dataclasses import dataclass

import numpy as np

SHAPE = (576, 720)


@dataclass(frozen=True, slots=True)
class PhaseProfile:
    profile_id: str = "phase-pancreatic-unet"
    name: str = "Pancreatic phase contrast U-Net"
    domain: str = "Phase contrast of pancreatic stem cells on 2D polystyrene"
    artifact_id: str = "discreet-rooster"
    version: str = "v0"
    terms: str = "BSD-2-Clause"
    url: str = "https://zenodo.org/api/records/8186255/files/keras_model.h5/content"
    rdf_url: str = (
        "https://hypha.aicell.io/bioimage-io/artifacts/discreet-rooster/files/rdf.yaml?version=v0"
    )
    filename: str = "keras_model.h5"
    bytes: int = 2_014_784
    sha256: str = "4f9f5dd9bbb0eb71eae15928abe24dcbba951c525373f862d19f33ce52d035e4"
    shape: tuple[int, int] = SHAPE
    reference_spacing_um: tuple[float, float] = (1.6, 1.6)
    dtypes: tuple[str, ...] = ("uint8",)
    outputs: tuple[str, ...] = ("foreground",)
    processing: str = (
        "Full 720 × 576 px uint8 grayscale field. Scale each field by its minimum and maximum. "
        "Native uncalibrated foreground sigmoid scores before binarization. "
        "Check faint edges, touching cells and grid artifacts. No instances, nuclei or counts."
    )


MODEL = PhaseProfile()

# Keras suffix, kernel side, input and output channels, kernel and bias byte offsets.
# The 2 × 2 transposed convolutions have HWOI storage, all others HWIO.
_LAYERS = (
    (105, 3, 1, 16, 27272, 27848),
    (106, 3, 16, 16, 32912, 27912),
    (107, 3, 16, 32, 45856, 27976),
    (108, 3, 32, 32, 67840, 28104),
    (109, 3, 32, 64, 108624, 28232),
    (110, 3, 64, 64, 186128, 28488),
    (111, 3, 64, 128, 337176, 28744),
    (112, 3, 128, 128, 636008, 1227880),
    (21, 2, 128, 64, 1231976, 1228392),
    (113, 3, 128, 64, 1365336, 1228648),
    (114, 3, 64, 64, 1664560, 1228904),
    (22, 2, 64, 32, 1814752, 1229160),
    (115, 3, 64, 32, 1851112, 1229288),
    (116, 3, 32, 32, 1928432, 1229416),
    (23, 2, 32, 16, 1968400, 29256),
    (117, 3, 32, 16, 1980512, 1229544),
    (118, 3, 16, 16, 2002536, 1229608),
    (119, 1, 16, 1, 1229672, 1229736),
)


def _weights(checkpoint: bytes, check):
    if (
        type(checkpoint) is not bytes
        or len(checkpoint) != MODEL.bytes
        or hashlib.sha256(checkpoint).hexdigest() != MODEL.sha256
    ):
        raise ValueError("Phase U-Net requires the exact checkpoint size and SHA-256")
    state = {}
    for layer, k, inputs, outputs, kernel_offset, bias_offset in _LAYERS:
        check()
        shape = (k, k, outputs, inputs) if k == 2 else (k, k, inputs, outputs)
        kernel = np.frombuffer(checkpoint, "<f4", math.prod(shape), kernel_offset).reshape(shape)
        bias = np.frombuffer(checkpoint, "<f4", outputs, bias_offset)
        if not np.isfinite(kernel).all() or not np.isfinite(bias).all():
            raise ValueError("Non-finite phase U-Net weights")
        state[layer] = (kernel.transpose(3, 2, 0, 1).copy(order="C"), bias.copy())
    return state


def _forward(torch, state, x, check):
    from .zoo_gel_network import _conv as bounded_conv

    f = torch.nn.functional

    def params(layer):
        check()
        kernel, bias = state[layer]
        return torch.from_numpy(kernel), torch.from_numpy(bias)

    def pair(x, first):
        for layer in (first, first + 1):
            x = f.elu(bounded_conv(x, *params(layer)), inplace=True)
        return x

    a = pair(x, 105)
    b = pair(f.avg_pool2d(a, 2), 107)
    c = pair(f.avg_pool2d(b, 2), 109)
    x = pair(f.avg_pool2d(c, 2), 111)
    for skip, up, first in ((c, 21, 113), (b, 22, 115), (a, 23, 117)):
        x = f.conv_transpose2d(x, *params(up), stride=2)
        x = pair(torch.cat((x, skip), dim=1), first)
    return bounded_conv(x, *params(119))


def predict(
    model_id: str,
    checkpoint: bytes,
    image_yx: np.ndarray,
    *,
    cancel_check: Callable[[], bool | None] | None = None,
) -> dict[str, np.ndarray]:
    """Return the unthresholded, uncalibrated sigmoid on the original YX grid."""

    def check():
        if cancel_check is not None and cancel_check():
            raise InterruptedError("Phase U-Net prediction cancelled")

    check()
    if type(model_id) is not str or model_id != MODEL.profile_id:
        raise ValueError("Unknown pancreatic phase contrast model")
    if (
        type(image_yx) not in (np.ndarray, np.memmap)
        or image_yx.shape != SHAPE
        or image_yx.dtype != np.uint8
    ):
        raise ValueError("Phase U-Net requires one native 576 × 720 YX uint8 field")
    # BioImage.IO scale_range, per sample, XY percentiles 0 and 100.
    field = np.array(image_yx, dtype=np.float32, order="C", copy=True)
    low, high = field.min(), field.max()
    if low == high:
        raise ValueError("Phase U-Net needs a nonconstant field")
    field -= low
    field /= high - low + np.float32(1e-6)
    state = _weights(checkpoint, check)
    check()
    from . import instanseg_backend as runtime

    if not runtime._EXECUTION_LOCK.acquire(blocking=False):
        raise ValueError("The CPU prediction worker is busy")
    try:
        torch, _ = runtime._import_and_verify_runtime()
        with runtime._torch_cpu_execution(torch), torch.device("cpu"):
            logits = _forward(torch, state, torch.from_numpy(field)[None, None], check)
            check()
            if (
                not isinstance(logits, torch.Tensor)
                or logits.shape != (1, 1, *SHAPE)
                or logits.device.type != "cpu"
                or logits.dtype != torch.float32
                or not torch.isfinite(logits).all().item()
            ):
                raise ValueError("Invalid phase U-Net logits")
            score = torch.sigmoid(logits[0, 0]).numpy().copy(order="C")
    finally:
        runtime._EXECUTION_LOCK.release()
    check()
    if not np.isfinite(score).all() or score.min() < 0 or score.max() > 1:
        raise ValueError("Invalid phase U-Net scores")
    score.flags.writeable = False
    return {MODEL.outputs[0]: score}
