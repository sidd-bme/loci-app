"""Root Foundation 1.0.0. One declared RGB (mini)rhizotron field, one CPU tile.

The caller checks acquisition, full native extent and RGB sample semantics.
See docs/design/ZOO_ROOTS.md for source identities, parity and limitations.
"""

from __future__ import annotations

import hashlib
import io
import os
import threading
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass

import numpy as np

from . import cpu_torch
from .instanseg_spec import EXPECTED_TORCH_GIT_VERSION

MIN_SIDE = 256
MAX_SIDE = 1024
_LOCK = threading.Lock()
_PREFIX = "model._orig_mod."
# Ordered tensor names, shapes and dtypes, including the unused heads and counters.
_SCHEMA = "328227d5d2e953a9f02a0632ef7ebc8b21c80c393721b47bc6574269a9a6b4d6"


@dataclass(frozen=True, slots=True)
class RootProfile:
    profile_id: str = "root-foundation-mobilesam"
    name: str = "Root Foundation Model · MobileSAM"
    domain: str = "RGB plant root images in soil from rhizotrons or minirhizotrons"
    artifact_id: str = "zenodo-20180274"
    version: str = "1.0.0"
    terms: str = "CC-BY-4.0"
    filename: str = "mb_sam_vit_t_foundation_allin_pretrained_checkpoint_best.pth"
    rdf_url: str = "https://zenodo.org/records/20180274"
    url: str = f"https://zenodo.org/api/records/20180274/files/{filename}/content"
    bytes: int = 40_747_868
    sha256: str = "a9c34bd8313d8c2792c98963205bbfd66ea34f8a73658f5ca797cb232823b48b"
    processing: str = (
        "One native uint8 RGB field, 256–1024 px per axis. Center on black at 1024 × 1024, "
        "divide by 255 and normalize RGB with ImageNet means and standard deviations. "
        "Prompt-free MobileSAM, first mask logits bilinearly upsampled to 1024 × 1024, "
        "crop to source and apply sigmoid. Uncalibrated root foreground scores. "
        "Review soil artifacts, missed fine roots and merged roots. No count or length."
    )


MODEL = RootProfile()


def _snapshot(image):
    if (
        type(image) not in (np.ndarray, np.memmap)
        or image.dtype != np.uint8
        or image.ndim != 3
        or image.shape[2] != 3
        or not all(MIN_SIDE <= side <= MAX_SIDE for side in image.shape[:2])
    ):
        raise ValueError("Root Foundation needs one uint8 RGB YX3 field, 256–1024 px per axis")
    raw = np.array(image, order="C", copy=True)
    if np.all(raw == raw[0, 0]):
        raise ValueError("Root Foundation requires a spatially nonconstant field")
    return raw


def _state(tensors, check):
    import torch

    if type(tensors) is not OrderedDict or len(tensors) != 439:
        raise ValueError("Unexpected Root Foundation checkpoint structure")
    schema = hashlib.sha256()
    state = {}
    for index, (name, tensor) in enumerate(tensors.items()):
        if index % 32 == 0:
            check()
        if (
            type(name) is not str
            or not name.startswith(_PREFIX)
            or type(tensor) is not torch.Tensor
            or tensor.device.type != "cpu"
            or tensor.layout != torch.strided
            or tensor.dtype
            != (torch.int64 if name.endswith("num_batches_tracked") else torch.float32)
            or tensor.requires_grad
            or not tensor.is_contiguous()
            or tensor.storage_offset() != 0
            or tensor.untyped_storage().nbytes() != tensor.nbytes
            or not 1 <= tensor.numel() <= 589_824
            or not torch.isfinite(tensor).all().item()
            or (name.endswith(("running_var", "num_batches_tracked")) and tensor.min().item() < 0)
        ):
            raise ValueError("Invalid Root Foundation tensor")
        schema.update(f"{name} {tuple(tensor.shape)} {tensor.dtype}\n".encode("ascii"))
        state[name.removeprefix(_PREFIX)] = tensor
    if schema.hexdigest() != _SCHEMA:
        raise ValueError("Unexpected Root Foundation tensor layout")
    return state


def _input(raw, area):
    import torch

    tile = np.zeros((1024, 1024, 3), np.uint8)
    tile[area] = raw
    rgb = torch.from_numpy(tile).float().div_(255)
    rgb.sub_(rgb.new_tensor([0.485, 0.456, 0.406])).div_(rgb.new_tensor([0.229, 0.224, 0.225]))
    return rgb.permute(2, 0, 1).unsqueeze(0)


def _scores(logits, area):
    import torch
    from torch.nn.functional import interpolate

    if (
        type(logits) is not torch.Tensor
        or logits.shape != (1, 1, 256, 256)
        or logits.device.type != "cpu"
        or logits.dtype != torch.float32
        or not torch.isfinite(logits).all().item()
    ):
        raise ValueError("Invalid Root Foundation mask logits")
    tile = interpolate(logits, size=(1024, 1024), mode="bilinear", align_corners=False)
    if not torch.isfinite(tile).all().item():
        raise ValueError("Invalid Root Foundation interpolated logits")
    scores = tile[0, 0][area].sigmoid().numpy()
    if not np.isfinite(scores).all() or scores.min() < 0 or scores.max() > 1:
        raise ValueError("Invalid Root Foundation scores")
    return scores


def predict(
    model_id: str,
    checkpoint: bytes,
    image_yxrgb: np.ndarray,
    *,
    cancel_check: Callable[[], bool | None] | None = None,
) -> dict[str, np.ndarray]:
    """Use only the managed checkpoint's immutable bytes. Return a native float32 YX map."""

    def check():
        if cancel_check is not None and cancel_check():
            raise InterruptedError("Root Foundation prediction cancelled")

    check()
    if type(model_id) is not str or model_id != MODEL.profile_id:
        raise ValueError("Unknown Root Foundation model")
    if not _LOCK.acquire(blocking=False):
        raise ValueError("A Root Foundation prediction is already running in this worker")
    try:
        raw = _snapshot(image_yxrgb)
        area = tuple(slice((1024 - n) // 2, (1024 - n) // 2 + n) for n in raw.shape[:2])
        if (
            type(checkpoint) is not bytes
            or len(checkpoint) != MODEL.bytes
            or hashlib.sha256(checkpoint).hexdigest() != MODEL.sha256
        ):
            raise ValueError("Root Foundation requires the exact published size and SHA-256")
        check()
        import torch

        from .zoo_roots_network import forward

        if (
            str(torch.__version__) != cpu_torch.local_pair()[0]
            or torch.version.git_version != EXPECTED_TORCH_GIT_VERSION
            or torch.version.cuda is not None
            or "TORCH_FORCE_NO_WEIGHTS_ONLY_LOAD" in os.environ
        ):
            raise ValueError("Root Foundation requires the pinned CPU Torch and restricted loading")
        previous = torch.get_num_threads()
        try:
            torch.set_num_threads(1)
            with torch.inference_mode(), torch.autocast("cpu", enabled=False):
                tensors = torch.load(io.BytesIO(checkpoint), map_location="cpu", weights_only=True)
                state = _state(tensors, check)
                check()
                logits = forward(_input(raw, area), state, check)
                check()
                scores = _scores(logits, area)
        finally:
            torch.set_num_threads(previous)
        check()
        return {"foreground": scores}
    finally:
        _LOCK.release()
