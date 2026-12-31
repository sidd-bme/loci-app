"""Bounded CPU inference for four MorphoGraphX plant cell wall profiles.

Only fixed numeric ranges in the exact publisher files are read. No ONNX
session, model code, executable archive or descriptor is loaded here.
The caller binds source identity, acquisition, calibration and native region.
"""

from __future__ import annotations

import hashlib
import math
from collections.abc import Callable
from dataclasses import dataclass
from types import MappingProxyType

import numpy as np

from . import zoo_mgx_offsets as offsets

# The descriptors give training means in micrometres. Never assign these to a source.
_STANDARD = (0.5113061600261264, 0.4677953350613689, 0.46779533401567336)
_FINE = (0.2556530800130632, 0.23389766753068444, 0.23389766700783668)
_IM2COL_BYTES = 48 * 1024**2


@dataclass(frozen=True, slots=True)
class MGX:
    profile_id: str
    artifact_id: str
    name: str
    domain: str
    filename: str
    bytes: int
    sha256: str
    shape: tuple[int, ...]
    reference_spacing_um: tuple[float, ...]
    width: int
    layout: tuple[tuple[int, ...], ...]
    version: str = "v0"
    terms: str = "CC-BY-4.0"
    outputs: tuple[str, ...] = ("boundary",)
    dtypes: tuple[str, ...] = ("uint8", "uint16", "float32")

    @property
    def light(self) -> bool:
        return self.artifact_id == "fast-skunk"

    def source(self, filename: str) -> str:
        base = "https://hypha.aicell.io/bioimage-io/artifacts"
        return f"{base}/{self.artifact_id}/files/{filename}?version={self.version}"

    @property
    def url(self) -> str:
        return self.source(self.filename)

    @property
    def rdf_url(self) -> str:
        return self.source("bioimageio.yaml")

    @property
    def processing(self) -> str:
        extra = ""
        if self.light:
            extra = (
                "Light re-centers this result and divides by its sample SD floored at 0.1. "
                "The publisher lists CC BY 4.0 but records a gap in the original model licence. "
            )
        elif len(self.shape) == 2:
            extra = "Dark background can also receive high scores. "
        return (
            "One native scalar block. Subtract the mean and divide by (population SD + 1e-6). "
            f"{extra}No resampling. Review faint walls and the outer {8 if self.light else 16} "
            "samples on each side. Uncalibrated boundary scores only. No instances or counts."
        )


_PROFILES = (
    MGX(
        "mgx-boundaries-2d",
        "cheerful-elephant",
        "MorphoGraphX plant boundaries 2D",
        "Plant cell walls in brightfield, DIC, epidermal imprints, confocal sections or SEM",
        "Boundaries2d.onnx",
        207_630_119,
        "f761d9d739ca4b41fc8f2f1ebc8f88f056323d7acea338ea16296dc148954f84",
        (256, 256),
        (),
        48,
        offsets.PLANE,
    ),
    MGX(
        "mgx-boundaries-fine-3d",
        "stupendous-trex",
        "MorphoGraphX plant boundaries 3D Fine",
        "Confocal plant cell walls at approximately 0.25 µm per voxel",
        "BoundariesFine.onnx",
        287_420_943,
        "837c643c258940cdccdf9a571a6027f874deb8ee3db5bf3f5507b5797df2790c",
        (64, 64, 64),
        _FINE,
        32,
        offsets.FINE,
    ),
    MGX(
        "mgx-boundaries-3d",
        "passionate-peacock",
        "MorphoGraphX plant boundaries 3D",
        "Confocal plant cell walls at approximately 0.5 µm per voxel",
        "Boundaries.onnx",
        287_421_172,
        "b2916afc686fdbb2e2613659a5f962227bf48fb604a8cf394ebe4b5fbf9a4951",
        (64, 64, 64),
        _STANDARD,
        32,
        offsets.VOLUME,
    ),
    MGX(
        "mgx-boundaries-light-3d",
        "fast-skunk",
        "MorphoGraphX plant boundaries 3D Light",
        "Confocal plant cell walls at approximately 0.5 µm per voxel",
        "BoundariesLight.onnx",
        18_329_766,
        "a38a231a5ccfcf8210705625f14c7e98a13d2804d804c4a6134014d004960b74",
        (64, 64, 64),
        _STANDARD,
        16,
        offsets.LIGHT,
    ),
)
MODELS = MappingProxyType({m.profile_id: m for m in _PROFILES})


def _field(model: MGX, raw: np.ndarray) -> np.ndarray:
    if (
        type(raw) not in (np.ndarray, np.memmap)
        or raw.shape != model.shape
        or raw.dtype.name not in model.dtypes
    ):
        axes = "ZYX"[-len(model.shape) :]
        size = " × ".join(map(str, model.shape))
        raise ValueError(f"Choose one {size} {axes} block of uint8, uint16 or float32 samples.")
    field = np.array(raw, dtype=np.float32, copy=True, order="C")
    if not np.isfinite(field).all() or field.min() == field.max():
        raise ValueError("MorphoGraphX requires finite samples and nonconstant intensity.")
    # The RDF requests per-sample spatial standardization for all four exports.
    # Accumulate in float64 so even finite extremes cannot overflow a float32 reduction.
    centered = field - field.mean(dtype=np.float64)
    field = (centered / (field.std(dtype=np.float64) + 1e-6)).astype(np.float32)
    if model.light:
        # BoundariesLight.onnx also embeds a Bessel-corrected standardization.
        std = np.float32(field.std(dtype=np.float64, ddof=1))
        field -= np.float32(field.mean(dtype=np.float64))
        field /= max(std, np.float32(0.1))
    return field


def _conv(f, x, kernel, bias, check, *, up=False, dilation=1):
    """Bound column scratch by slicing Y or Z only inside the local convolution."""
    dim = x.ndim - 2
    side = kernel.shape[-1]
    stride = 2 if side == 4 else 1
    pad = 0 if side == 1 else dilation
    conv = f.conv2d if dim == 2 else f.conv3d
    transpose = f.conv_transpose2d if dim == 2 else f.conv_transpose3d
    depth = x.shape[2] if up else x.shape[2] // stride
    lateral = x.shape[3:] if up else tuple(n // stride for n in x.shape[3:])
    channels = kernel.shape[1]
    step = max(1, _IM2COL_BYTES // (4 * channels * side**dim * math.prod(lateral)))
    if step >= depth or side == 1:
        if up:
            return transpose(x, kernel, bias, stride=2, padding=1)
        return conv(x, kernel, bias, stride=stride, padding=pad, dilation=dilation)

    if up:
        # Each input plane influences two central output planes plus one neighbour
        # on either side. Keep the central range after including those neighbours.
        y = x.new_empty((1, channels, *(2 * n for n in x.shape[2:])))
        for start in range(0, depth, step):
            check()
            stop = min(start + step, depth)
            top = max(0, start - 1)
            part = transpose(x[:, :, top : stop + 1], kernel, bias, stride=2, padding=1)
            y[:, :, 2 * start : 2 * stop] = part[:, :, 2 * (start - top) : 2 * (stop - top)]
        return y

    y = x.new_empty((1, kernel.shape[0], depth, *lateral))
    for start in range(0, depth, step):
        check()
        stop = min(start + step, depth)
        left, right = stride * start - pad, stride * stop + pad
        slab = x[:, :, max(0, left) : right]
        if left < 0 or right > x.shape[2]:
            ends = (max(0, -left), max(0, right - x.shape[2]))
            slab = f.pad(slab, (0, 0) * (dim - 1) + ends)
        y[:, :, start:stop] = conv(
            slab, kernel, bias, stride=stride, padding=(0,) + (pad,) * (dim - 1), dilation=dilation
        )
    return y


def _forward(torch, model: MGX, checkpoint: bytes, x, check):
    f = torch.nn.functional
    dim = len(model.shape)
    rows = iter(model.layout)

    def tensor(offset, shape):
        values = np.frombuffer(checkpoint, "<f4", math.prod(shape), offset).reshape(shape)
        if not np.isfinite(values).all():
            raise ValueError("Invalid MorphoGraphX parameters.")
        return torch.from_numpy(values.copy())

    def layer(x, width, side=1, *, up=False, norm=False, dilation=1):
        check()
        weight, bias, *affine = next(rows)
        channels = (x.shape[1], width) if up else (width, x.shape[1])
        kernel = tensor(weight, channels + (side,) * dim)
        y = _conv(f, x, kernel, tensor(bias, (width,)), check, up=up, dilation=dilation)
        if norm:
            scale, shift = (tensor(offset, (width,)) for offset in affine)
            # Light explicitly accumulates normalization in double precision,
            # casts back to float32, then applies the learned affine transform.
            if model.light:
                y = f.group_norm(y.double(), 8, eps=float(np.float32(1e-5))).float()
                view = (1, width) + (1,) * dim
                return y.mul_(scale.view(view)).add_(shift.view(view))
            return f.group_norm(y, 8, scale, shift, eps=1e-5)
        return y

    def activate(x):
        return f.leaky_relu(x, negative_slope=0.1, inplace=True)

    def gate(x):
        return x.sigmoid_().mul_(0.9).add_(0.1)

    def pool(x):
        return x.mean(
            dim=tuple(range(2, dim + 2)),
            keepdim=True,
            dtype=torch.float64 if model.light else torch.float32,
        ).float()

    def block(x, width, *, first=False):
        residual = layer(x, width) if x.shape[1] != width else x
        for _ in range(3 if first else 2):
            x = activate(layer(x, width, 3, norm=True))
        squeeze = activate(layer(pool(x), width // 8))
        return x.mul_(gate(layer(squeeze, width))).add_(residual)

    width = model.width
    x = block(x, width, first=True)
    skips = []
    for _ in range(3 if model.light else 4):
        skips.append(x)
        width *= 2
        x = block(layer(x, width, 4), width)
    if not model.light:
        branches = [activate(layer(x, width, 3, norm=True, dilation=d)) for d in (1, 4, 8)]
        context = activate(layer(pool(x), width, norm=True))
        branches.append(context.expand_as(x))
        x = activate(layer(torch.cat(branches, dim=1), width, norm=True))
        del branches, context

    while skips:
        skip = skips.pop()
        width //= 2
        # On the admitted grids each transposed convolution already has the
        # target skip size. Both subsequent half-pixel resizes are identities.
        x = layer(x, 2 * width if model.light else width, 4, up=True)
        signal = layer(x, width // 2, norm=True)
        signal.add_(layer(skip, width // 2, norm=True))
        mask = gate(layer(activate(signal), 1))
        x = torch.cat((x, skip.mul_(mask)), dim=1)
        del skip, signal, mask
        x = block(x, width)

    logits = layer(x, 1) + layer(x, 1)
    if next(rows, None) is not None:
        raise ValueError("Unexpected MorphoGraphX layout.")
    return logits


def predict(
    model_id: str,
    checkpoint: bytes,
    raw: np.ndarray,
    *,
    cancel_check: Callable[[], bool | None] | None = None,
) -> dict[str, np.ndarray]:
    """Return a read-only, unthresholded float32 boundary score on the same YX or ZYX grid."""

    def check():
        if cancel_check is not None and cancel_check():
            raise InterruptedError("MorphoGraphX prediction cancelled.")

    check()
    if type(model_id) is not str or model_id not in MODELS:
        raise ValueError("Select a supported MorphoGraphX model.")
    model = MODELS[model_id]
    if (
        type(checkpoint) is not bytes
        or len(checkpoint) != model.bytes
        or hashlib.sha256(checkpoint).hexdigest() != model.sha256
    ):
        raise ValueError("MorphoGraphX requires the exact checkpoint size and SHA-256.")
    check()
    field = _field(model, raw)
    from . import instanseg_backend as runtime

    if not runtime._EXECUTION_LOCK.acquire(blocking=False):
        raise ValueError("The local CPU prediction worker is busy.")
    try:
        torch, _ = runtime._import_and_verify_runtime()
        with runtime._torch_cpu_execution(torch), torch.device("cpu"):
            check()
            logits = _forward(torch, model, checkpoint, torch.from_numpy(field)[None, None], check)
            check()
            if (
                not isinstance(logits, torch.Tensor)
                or logits.shape != (1, 1, *model.shape)
                or logits.dtype != torch.float32
                or logits.device.type != "cpu"
                or not torch.isfinite(logits).all().item()
            ):
                raise ValueError("Invalid MorphoGraphX boundary logits.")
            score = logits[0, 0].sigmoid().numpy().copy(order="C")
    finally:
        runtime._EXECUTION_LOCK.release()
    check()
    if not np.isfinite(score).all() or score.min() < 0 or score.max() > 1:
        raise ValueError("Invalid MorphoGraphX boundary scores.")
    score.flags.writeable = False
    return {"boundary": score}
