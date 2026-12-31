"""AxonDeepSeg rat BF. The caller binds specimen, native YX region and 0.1 µm calibration.

Read only the audited numeric ranges in one exact export. See docs/design/ZOO_MYELIN.md
for the distinction between these two continuous scores and the upstream segmentation.
"""

from __future__ import annotations

import hashlib
import math
from collections.abc import Callable
from dataclasses import dataclass

import numpy as np

REVISION = "71e238da22bab07a8480827aca7a6cde2c9ad133"
REPOSITORY = f"https://raw.githubusercontent.com/axondeepseg/default-BF-model/{REVISION}"
ARTIFACT = "model_seg_rat_axon-myelin_bf"
SHAPE = (512, 512)


@dataclass(frozen=True, slots=True)
class RatBrightfield:
    profile_id: str = "axon-bf-rat"
    artifact_id: str = ARTIFACT
    name: str = "AxonDeepSeg rat nerve brightfield"
    version: str = REVISION[:12]
    terms: str = "MIT"
    filename: str = f"{ARTIFACT}.onnx"
    url: str = f"{REPOSITORY}/{ARTIFACT}/{ARTIFACT}.onnx"
    rdf_url: str = f"{REPOSITORY}/{ARTIFACT}/{ARTIFACT}.json"
    bytes: int = 78_425_560
    sha256: str = "4bbffb3500575b36b272825ba66f53c591ae71b265f854bf2d106de14984e8a5"
    domain: str = "Brightfield cross-sections of osmium tetroxide-stained rat peripheral nerve"
    shape: tuple[int, int] = SHAPE
    reference_spacing_um: tuple[float, float] = (0.1, 0.1)
    dtypes: tuple[str, ...] = ("uint8",)
    outputs: tuple[str, str] = ("axon", "myelin")
    processing: str = (
        "One native 512 × 512 grayscale field at 0.1 µm per pixel. Treat the selection as "
        "a separate image. Subtract its mean and divide by its population SD. No resampling "
        "or stitching. Independent uncalibrated axon and myelin scores only. Check cut edges, "
        "thin sheaths and myelin splits that can mimic axons. Healthy nerves may be "
        "oversegmented at this scale. No counts or morphometry."
    )


MODEL = RatBrightfield()

# Input/output channels, then byte offsets of OIYX kernel, bias and (except at
# the head) batch normalization scale, shift, running mean and running variance.
_LAYERS = (
    (1, 64, 59655792, 59655486, 59659061, 59658141, 59658450, 59658758),
    (64, 64, 59659667, 59659359, 59808088, 59807168, 59807477, 59807785),
    (64, 128, 59808952, 59808387, 60105601, 60103910, 60104476, 60105041),
    (128, 128, 60106722, 60106156, 60698283, 60696592, 60697158, 60697723),
    (128, 256, 60699916, 60698838, 61882837, 61879610, 61880688, 61881765),
    (256, 256, 61884984, 61883904, 64247553, 64244326, 64245404, 64246481),
    (256, 512, 64250724, 64248620, 68975661, 68969362, 68971464, 68973565),
    (512, 512, 68979856, 68977752, 78423385, 78417086, 78419188, 78421289),
    (512, 512, 40762143, 40760039, 50205672, 50199373, 50201475, 50203576),
    (512, 512, 50209867, 50207763, 59653396, 59647097, 59649199, 59651300),
    (1024, 512, 23186, 21075, 18903927, 18897607, 18899716, 18901824),
    (512, 512, 18908136, 18906025, 28351693, 28345373, 28347482, 28349590),
    (768, 256, 28354878, 28353791, 35436067, 35432819, 35433904, 35434988),
    (256, 256, 35438228, 35437141, 37800825, 37797577, 37798662, 37799746),
    (384, 128, 37802472, 37801899, 39573709, 39571997, 39572570, 39573142),
    (128, 128, 39574844, 39574271, 40166433, 40164721, 40165294, 40165866),
    (192, 64, 40167310, 40166994, 40610671, 40609730, 40610046, 40610361),
    (64, 64, 40611291, 40610976, 40759740, 40758799, 40759115, 40759430),
    (64, 3, 14113, 14059),
)


def _normalize(raw):
    if type(raw) not in (np.ndarray, np.memmap) or raw.shape != SHAPE or raw.dtype != np.uint8:
        raise ValueError("AxonDeepSeg requires a native 512 × 512 YX uint8 grayscale field.")
    field = np.array(raw, dtype=np.float32, order="C", copy=True)
    # ivadomed NormalizeInstance operates on a float32 ndarray before tensor conversion.
    sd = field.std()
    if sd == 0:
        raise ValueError("AxonDeepSeg requires a nonconstant field.")
    field -= field.mean()
    field /= sd
    return field


def _conv(torch, x, skip, kernel, bias, check):
    # Join skip features one strip at a time. Include one real halo row on
    # each internal edge. At most 2**20 input floats and 36 MiB of im2col.
    height, width = x.shape[-2:]
    rows = (2**20 // (kernel.shape[1] * width)) - 2
    out = x.new_empty((1, kernel.shape[0], height, width))
    for start in range(0, height, rows):
        check()
        stop = min(start + rows, height)
        top = max(0, start - 1)
        strip = x[:, :, top : stop + 1]
        if skip is not None:
            strip = torch.cat((strip, skip[:, :, top : stop + 1]), dim=1)
        part = torch.nn.functional.conv2d(strip, kernel, bias, padding=1)
        out[:, :, start:stop] = part[:, :, start - top : stop - top]
    return out


def _forward(torch, content, field, check):
    f = torch.nn.functional

    def tensor(offset, *shape):
        a = np.frombuffer(content, "<f4", math.prod(shape), offset).reshape(shape)
        if not np.isfinite(a).all():
            raise ValueError("Non-finite AxonDeepSeg parameters.")
        return torch.from_numpy(a.copy())

    def layer(index, x, skip=None):
        check()
        inputs, outputs, weights, bias, *norm = _LAYERS[index]
        kernel = tensor(weights, outputs, inputs, 3, 3)
        y = _conv(torch, x, skip, kernel, tensor(bias, outputs), check)
        if not norm:
            return y
        scale, shift, mean, variance = (tensor(offset, outputs) for offset in norm)
        if (variance < 0).any().item():
            raise ValueError("Negative AxonDeepSeg running variance.")
        # In this export the ReLU precedes batch normalization.
        return f.batch_norm(y.relu_(), mean, variance, scale, shift, training=False, eps=1e-5)

    skips = []
    x = field
    for first in (0, 2, 4, 6):
        x = layer(first + 1, layer(first, x))
        skips.append(x)
        x = f.max_pool2d(x, 2)
    x = layer(9, layer(8, x))
    for first in (10, 12, 14, 16):
        skip = skips.pop()
        x = f.interpolate(x, size=skip.shape[-2:], mode="bilinear", align_corners=True)
        x = layer(first, x, skip)
        del skip
        x = layer(first + 1, x)
    return layer(18, x)


def predict(
    model_id: str,
    content_bytes: bytes,
    raw: np.ndarray,
    *,
    cancel_check: Callable[[], bool | None] | None = None,
) -> dict[str, np.ndarray]:
    """Return independent axon and myelin sigmoid scores on the original YX grid."""

    def check():
        if cancel_check is not None and cancel_check():
            raise InterruptedError("AxonDeepSeg prediction cancelled.")

    check()
    if type(model_id) is not str or model_id != MODEL.profile_id:
        raise ValueError("Select the rat brightfield AxonDeepSeg model.")
    if (
        type(content_bytes) is not bytes
        or len(content_bytes) != MODEL.bytes
        or hashlib.sha256(content_bytes).hexdigest() != MODEL.sha256
    ):
        raise ValueError("AxonDeepSeg requires the exact checkpoint size and SHA-256.")
    check()
    field = _normalize(raw)
    from . import instanseg_backend as runtime

    if not runtime._EXECUTION_LOCK.acquire(blocking=False):
        raise ValueError("The local CPU prediction worker is busy.")
    try:
        torch, _ = runtime._import_and_verify_runtime()
        with runtime._torch_cpu_execution(torch), torch.device("cpu"):
            logits = _forward(torch, content_bytes, torch.from_numpy(field)[None, None], check)
            check()
            if (
                not isinstance(logits, torch.Tensor)
                or logits.shape != (1, 3, *SHAPE)
                or logits.dtype != torch.float32
                or logits.device.type != "cpu"
                or not torch.isfinite(logits).all().item()
            ):
                raise ValueError("Invalid AxonDeepSeg logits.")
            # The export slices off background after the three independent sigmoids.
            scores = {}
            for i, name in enumerate(MODEL.outputs, start=1):
                value = logits[0, i].sigmoid().numpy().copy(order="C")
                if not np.isfinite(value).all() or value.min() < 0 or value.max() > 1:
                    raise ValueError("Invalid AxonDeepSeg score.")
                value.flags.writeable = False
                scores[name] = value
    finally:
        runtime._EXECUTION_LOCK.release()
    check()
    return scores
