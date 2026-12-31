"""TRAILMAP AXON 210409 scores on one native light-sheet ZYX block.

The caller owns acquisition, channel and sampling checks. See
docs/design/ZOO_TRAILMAP.md for the public fixture and inference contract.
"""

from __future__ import annotations

import hashlib
import math
import threading
from collections.abc import Callable
from dataclasses import dataclass
from itertools import product

import numpy as np

from . import cpu_torch
from .instanseg_spec import EXPECTED_TORCH_GIT_VERSION, REQUIRED_RUNTIME_VERSIONS

_LOCK = threading.Lock()
_SOURCE = "https://huggingface.co/dfriedma/trailmap"
_REVISION = "f8c8ed37a3dfb81260a1d026ef0c7bcc5f1e05ff"
_FILE = "AXON_model_210409.hdf5"
_SCRATCH_BYTES = 48 * 1024**2


@dataclass(frozen=True, slots=True)
class TrailMapProfile:
    profile_id: str = "trailmap-axon-210409"
    name: str = "TRAILMAP axon projections"
    domain: str = "Fluorescent axons in cleared mouse brain imaged by light-sheet microscopy"
    artifact_id: str = "dfriedma/trailmap/AXON_model_210409"
    filename: str = _FILE
    version: str = _REVISION
    terms: str = "MIT"
    url: str = f"{_SOURCE}/resolve/{_REVISION}/{_FILE}"
    rdf_url: str = f"{_SOURCE}/tree/{_REVISION}"
    bytes: int = 229_205_928
    sha256: str = "8d181a8ada8348ce57c9efd5672ee3911da610566b8a200bfcc6cac363a1dc59"
    shape: tuple[int, ...] = (72, 72, 72)
    reference_spacing_um: tuple[float, ...] = (3.0, 4.0625, 4.0625)
    dtypes: tuple[str, ...] = ("uint16",)
    outputs: tuple[str, ...] = ("axon",)
    processing: str = (
        "One native 72 × 72 × 72 ZYX block of bright-on-dark uint16 fluorescence. "
        "Divide by 65535, repeat edges by 14 voxels. Eight 64³ tiles each predict 36³. "
        "Tiles with maximum ≤0.01 score zero. Review uncalibrated axon scores near edges, "
        "crossings and faint fibres. No axon counts, density or connectivity."
    )


MODEL = TrailMapProfile()

# Input/output channels, kernel and bias offsets, then (except the head)
# gamma, beta, moving mean and moving variance. All offsets are absolute.
_CONV = (
    (1, 32, 52720, 58224, 58352, 58480, 58608, 58736),
    (32, 64, 64408, 58864, 59120, 59376, 59632, 59888),
    (64, 64, 292704, 737120, 737376, 737632, 737888, 738144),
    (64, 128, 743632, 738400, 1631440, 1631952, 1632464, 1632976),
    (128, 128, 1637624, 3409144, 3409656, 3410168, 3410680, 3413240),
    (128, 256, 3417424, 3413752, 6959208, 6960232, 6963304, 6964328),
    (256, 256, 6967800, 14047736, 14048760, 14051832, 14052856, 14053880),
    (256, 512, 14057040, 28214864, 28218960, 28221008, 28225104, 28227152),
    (768, 256, 36624640, 57860352, 57861376, 57864448, 57865472, 57866496),
    (256, 256, 57869656, 64949592, 64950616, 64953688, 64954712, 64955736),
    (384, 128, 67062800, 3414776, 67059120, 67059632, 72374640, 72375152),
    (128, 128, 72379448, 72375664, 72376176, 74152072, 74152584, 74153096),
    (192, 64, 74685880, 738912, 76016568, 76016824, 76017080, 76017336),
    (64, 64, 76021920, 76017592, 76017848, 76018104, 76018360, 76467984),
    (64, 1, 76468240, 60144),
)
# Transposed convolutions preserve channel count, kernel 2 and stride 2.
_UP = (
    (512, 28231248, 36619856),
    (256, 64958896, 67058096),
    (128, 74157168, 74153608),
)


def _weights(torch, checkpoint, check):
    """Copy only 92 fixed numerical spans from the authenticated immutable bytes."""

    def tensor(offset, shape, *, variance=False):
        check()
        values = np.frombuffer(checkpoint, "<f4", math.prod(shape), offset).reshape(shape)
        if not np.isfinite(values).all() or (variance and (values < 0).any()):
            raise ValueError("Invalid TRAILMAP numerical weights")
        if len(shape) == 5:
            # DHWIO -> OIDHW (or DHWOI -> IODHW for transposed convolution).
            values = values.transpose(4, 3, 0, 1, 2)
        return torch.from_numpy(values.copy(order="C"))

    conv = []
    for inputs, outputs, kernel, bias, *norm in _CONV:
        k = 3 if norm else 1
        weights = tensor(kernel, (k, k, k, inputs, outputs))
        vectors = [tensor(off, (outputs,), variance=i == 4) for i, off in enumerate([bias, *norm])]
        conv.append((weights, *vectors))
    up = [
        (tensor(kernel, (2, 2, 2, width, width)), tensor(bias, (width,)))
        for width, kernel, bias in _UP
    ]
    return conv, up


def _convolve(f, x, weight, bias, same, check):
    """Bound CPU im2col memory by splitting only the output depth, with full context."""
    pad = int(same)
    n, channels, d, h, w = x.shape
    depth, height, width = (length - 2 + 2 * pad for length in (d, h, w))
    # In particular, a whole 192-channel decoder tile can need >1 GiB of scratch.
    plane_bytes = channels * 27 * height * width * x.element_size()
    step = max(1, _SCRATCH_BYTES // plane_bytes)
    result = x.new_empty((n, len(bias), depth, height, width))
    if pad:
        x = f.pad(x, (0, 0, 0, 0, 1, 1))
    for z in range(0, depth, step):
        check()
        stop = min(z + step, depth)
        slab = x[:, :, z : stop + 2]
        result[:, :, z:stop] = f.conv3d(slab, weight, bias, padding=(0, pad, pad))
    return result


def _forward(torch, layers, tile, check):
    conv, up = layers
    f = torch.nn.functional

    def block(x, i):
        kernel, bias, gamma, beta, mean, variance = conv[i]
        # The first decoder layer sums 20,736 products per voxel. Accumulating
        # in double limits cancellation before the high-gain normalization.
        if i == 8:
            y = _convolve(f, x.double(), kernel.double(), bias.double(), False, check).float()
        else:
            y = _convolve(f, x, kernel, bias, i < 8, check)
        # Keras applies the layer activation *before* the frozen batch norm.
        return f.batch_norm(y.relu_(), mean, variance, gamma, beta, training=False, eps=0.001)

    skips = []
    x = tile
    for i in (0, 2, 4):
        x = block(block(x, i), i + 1)
        skips.append(x)
        x = f.max_pool3d(x, 2)
    x = block(block(x, 6), 7)
    for i, crop, (kernel, bias) in zip((8, 10, 12), (0, 4, 12), up, strict=True):
        check()
        x = f.conv_transpose3d(x, kernel, bias, stride=2).relu_()
        keep = slice(crop, -crop or None)
        x = torch.cat((x, skips.pop()[:, :, keep, keep, keep]), dim=1)
        x = block(block(x, i), i + 1)
    check()
    return f.conv3d(x, *conv[14])


def _normalize(image):
    if (
        type(image) not in (np.ndarray, np.memmap)
        or image.shape != MODEL.shape
        or image.dtype != np.uint16
    ):
        raise ValueError("TRAILMAP needs one native uint16 72 × 72 × 72 ZYX block")
    x = np.array(image, dtype=np.float32, order="C", copy=True, subok=False)
    if x.min() == x.max():
        raise ValueError("TRAILMAP requires nonconstant intensity")
    x /= np.float32(65535)
    if x.max() <= 0.01:
        raise ValueError("The entire block falls below the TRAILMAP inference threshold")
    return np.pad(x, 14, mode="edge")


def _scores(torch, layers, padded, check):
    scores = np.full(MODEL.shape, np.nan, dtype=np.float32)
    for origin in product((0, 36), repeat=3):
        check()
        region = tuple(slice(i, i + 36) for i in origin)
        tile = padded[tuple(slice(i, i + 64) for i in origin)]
        if tile.max() <= 0.01:
            scores[region] = 0
            continue
        logits = _forward(torch, layers, torch.from_numpy(tile)[None, None], check)
        check()
        if (
            not isinstance(logits, torch.Tensor)
            or logits.shape != (1, 1, 36, 36, 36)
            or logits.device.type != "cpu"
            or logits.dtype != torch.float32
            or not torch.isfinite(logits).all().item()
        ):
            raise ValueError("Invalid TRAILMAP tile logits")
        scores[region] = torch.sigmoid(logits[0, 0]).numpy()
    if not np.isfinite(scores).all() or scores.min() < 0 or scores.max() > 1:
        raise ValueError("Invalid TRAILMAP axon scores")
    return scores


def predict(
    model_id: str,
    checkpoint: bytes,
    image_zyx: np.ndarray,
    *,
    cancel_check: Callable[[], bool | None] | None = None,
) -> dict[str, np.ndarray]:
    """Return registered float32 scores. Cancellation discards the entire block."""

    def check():
        if cancel_check is not None and cancel_check():
            raise InterruptedError("TRAILMAP prediction cancelled")

    check()
    if type(model_id) is not str or model_id != MODEL.profile_id:
        raise ValueError("Unknown TRAILMAP profile")
    if not _LOCK.acquire(blocking=False):
        raise ValueError("A TRAILMAP prediction is already running in this worker")
    try:
        padded = _normalize(image_zyx)
        if (
            type(checkpoint) is not bytes
            or len(checkpoint) != MODEL.bytes
            or hashlib.sha256(checkpoint).hexdigest() != MODEL.sha256
        ):
            raise ValueError("TRAILMAP requires the exact published size and SHA-256")
        check()
        try:
            import torch
        except (ImportError, OSError):
            raise ValueError("TRAILMAP requires the packaged CPU PyTorch runtime") from None
        if (
            str(torch.__version__) != cpu_torch.local_pair()[0]
            or torch.version.git_version != EXPECTED_TORCH_GIT_VERSION
            or torch.version.cuda is not None
            or np.__version__ != REQUIRED_RUNTIME_VERSIONS["numpy"]
        ):
            raise ValueError("TRAILMAP requires the pinned CPU PyTorch and NumPy runtime")
        previous = torch.get_num_threads()
        try:
            torch.set_num_threads(1)
            with torch.inference_mode(), torch.autocast("cpu", enabled=False):
                layers = _weights(torch, checkpoint, check)
                scores = _scores(torch, layers, padded, check)
        finally:
            torch.set_num_threads(previous)
        check()
        return {"axon": scores}
    finally:
        _LOCK.release()
