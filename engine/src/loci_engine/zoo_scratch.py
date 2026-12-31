"""Mariotto v3, seed 42. One native scalar brightfield field in, gap scores out.

The caller checks acquisition, level-zero full-field extent and calibration.
The v3 archive is managed by PinnedCheckpoint. Nothing is extracted to disk
and no Python object, pickle metadata or model code is loaded from the archive.
"""

from __future__ import annotations

import hashlib
import io
import math
import threading
import zipfile
from collections.abc import Callable
from dataclasses import dataclass

import numpy as np

from . import cpu_torch
from .instanseg_spec import EXPECTED_TORCH_GIT_VERSION
from .pinned_checkpoint import PinnedCheckpoint

SHAPE = (2056, 2452)
_SIZE = 640
_HEIGHT = round(SHAPE[0] * (_SIZE / SHAPE[1]))
_TOP = (_SIZE - _HEIGHT) // 2
_LOCK = threading.Lock()


@dataclass(frozen=True, slots=True)
class ScratchProfile:
    profile_id: str = "scratch-unet-v3-seed42"
    name: str = "Mariotto Scratch U-Net v3 · seed 42"
    domain: str = "Brightfield scratch assays on EA.hy926 or SKOV-3 monolayers"
    artifact_id: str = "zenodo-23453791-unet-black-seed42"
    version: str = "v3.0.0"
    terms: str = "MIT"
    url: str = "https://zenodo.org/api/records/23453791/files/models_unet.zip/content"
    rdf_url: str = "https://zenodo.org/records/23453791"
    filename: str = "models_unet.zip"
    bytes: int = 621_187_865
    sha256: str = "107e9d7e46fd37424567c84db577b971bcd6f27b72f648e1b3a1938eea01c23f"
    processing: str = (
        "Full 2452 × 2056 px grayscale uint8 field. Repeat as three channels, "
        "OpenCV linear resize to 640 × 537, black pad 51 rows above and 52 below, "
        "then float32 / 255. Seed 42 only. Remove padding from sigmoid scores and "
        "restore the native grid by nearest neighbour. Uncalibrated gap scores. "
        "Review small or missing gaps against the source. No closure estimate."
    )


MODEL = ScratchProfile()
MEMBER = "runs/segment/unet_comparator_v3/unet_black_seed42/best.pt"
MEMBER_BYTES = 124_230_104
MEMBER_SHA256 = "945cc65360591a8f77d07a09ae560c752dfd8c6bf46efa51e3e7bd19efa5d847"
_OFFSET = 362  # ZIP_STORED, audited against MEMBER by the offline checker.


def _verified_member(checkpoint, check):
    """Verify the entire archive, retaining only the preselected run."""
    end = _OFFSET + MEMBER_BYTES
    if type(checkpoint) is bytes:
        if len(checkpoint) != MODEL.bytes or hashlib.sha256(checkpoint).hexdigest() != MODEL.sha256:
            raise ValueError("Scratch U-Net requires the original archive size and SHA-256")
        data = checkpoint[_OFFSET:end]
    else:
        # Use the fixed application identity even if the caller's object is mutable.
        pin = PinnedCheckpoint(MODEL.profile_id, MODEL.filename, MODEL.bytes, MODEL.sha256)
        if type(checkpoint) is not PinnedCheckpoint or checkpoint != pin:
            raise ValueError("Scratch U-Net requires the exact managed checkpoint")
        position = 0
        with pin._store() as store, io.BytesIO() as selected:

            def retain(block):
                nonlocal position
                stop = position + len(block)
                if position < end and stop > _OFFSET:
                    selected.write(block[max(0, _OFFSET - position) : end - position])
                position = stop

            pin._stream(store, pin.filename, write=retain, cancel_check=check)
            data = selected.getvalue()
    check()
    if len(data) != MEMBER_BYTES or hashlib.sha256(data).hexdigest() != MEMBER_SHA256:
        raise ValueError("Scratch U-Net seed 42 member differs from the pinned release")
    return data


def _weights(member, check):
    """Read dense little-endian storages by reviewed index, never data.pkl."""
    import torch

    with zipfile.ZipFile(io.BytesIO(member)) as archive:
        index = 0

        def tensor(*shape):
            nonlocal index
            check()
            entry = archive.getinfo(f"best/data/{index}")
            index += 1
            if entry.compress_type != zipfile.ZIP_STORED or entry.file_size != math.prod(shape) * 4:
                raise ValueError("Invalid Scratch U-Net tensor storage")
            array = np.frombuffer(archive.read(entry), dtype="<f4").reshape(shape)
            if not np.isfinite(array).all():
                raise ValueError("Nonfinite Scratch U-Net weights")
            return torch.from_numpy(array.copy())

        def pair(inputs, outputs):
            nonlocal index
            layers = []
            for channels in (inputs, outputs):
                kernel = tensor(outputs, channels, 3, 3)
                scale, offset, mean, variance = (tensor(outputs) for _ in range(4))
                index += 1  # Unused int64 BatchNorm training counter.
                layers.append((kernel, scale, offset, mean, variance))
            return layers

        encoder = [pair(i, o) for i, o in ((3, 64), (64, 128), (128, 256), (256, 512))]
        centre = pair(512, 1024)
        decoder = [(tensor(2 * n, n, 2, 2), tensor(n), pair(2 * n, n)) for n in (512, 256, 128, 64)]
        return encoder, centre, decoder, tensor(1, 64, 1, 1), tensor(1)


def _snapshot(image):
    if (
        type(image) not in (np.ndarray, np.memmap)
        or image.shape != SHAPE
        or image.dtype != np.uint8
    ):
        raise ValueError("Scratch U-Net needs one full uint8 grayscale 2056 × 2452 YX plane")
    raw = np.array(image, order="C", copy=True)
    if raw.min() == raw.max():
        raise ValueError("Scratch U-Net needs a nonconstant brightfield image")
    return raw


def _input(raw):
    import cv2
    import torch

    # Match IMREAD_COLOR on the authors' grayscale PNGs before interpolation.
    color = cv2.cvtColor(raw, cv2.COLOR_GRAY2BGR)
    resized = cv2.resize(color, (_SIZE, _HEIGHT), interpolation=cv2.INTER_LINEAR)
    plane = np.zeros((3, _SIZE, _SIZE), np.uint8)
    plane[:, _TOP : _TOP + _HEIGHT] = resized.transpose(2, 0, 1)
    return torch.from_numpy(plane).float().div_(255).unsqueeze(0)


def _forward(x, weights, check):
    import torch
    from torch.nn import functional as f

    from .zoo_gel_network import _conv

    def block(x, layers):
        for kernel, scale, offset, mean, variance in layers:
            check()
            x = _conv(x, kernel)  # Row strips bound the 3×3 convolution workspace.
            x = f.batch_norm(x, mean, variance, scale, offset, training=False, eps=1e-5).relu_()
        return x

    encoder, centre, decoder, head, bias = weights
    skips = []
    for layers in encoder:
        x = block(x, layers)
        skips.append(x)
        x = f.max_pool2d(x, 2)
    x = block(x, centre)
    for up, offset, layers in decoder:
        check()
        x = f.conv_transpose2d(x, up, offset, stride=2)
        x = block(torch.cat((x, skips.pop()), dim=1), layers)
    check()
    return f.conv2d(x, head, bias)


def _decode(logits):
    import cv2
    import torch

    if (
        not isinstance(logits, torch.Tensor)
        or logits.dtype != torch.float32
        or logits.device.type != "cpu"
        or logits.shape != (1, 1, _SIZE, _SIZE)
        or not torch.isfinite(logits).all().item()
    ):
        raise ValueError("Invalid Scratch U-Net logits")
    scores = logits.sigmoid()[0, 0, _TOP : _TOP + _HEIGHT].numpy()
    # Nearest preserves the publisher's threshold-before-inverse mask for any threshold.
    native = cv2.resize(scores, SHAPE[::-1], interpolation=cv2.INTER_NEAREST)
    if (
        native.shape != SHAPE
        or native.dtype != np.float32
        or not np.isfinite(native).all()
        or native.min() < 0
        or native.max() > 1
    ):
        raise ValueError("Invalid Scratch U-Net gap scores")
    return native


def predict(
    model_id: str,
    checkpoint: PinnedCheckpoint | bytes,
    image_yx: np.ndarray,
    *,
    cancel_check: Callable[[], bool | None] | None = None,
) -> dict[str, np.ndarray]:
    """Return one uncalibrated float32 YX gap score field, without thresholding."""

    def check():
        if cancel_check is not None and cancel_check():
            raise InterruptedError("Scratch U-Net prediction cancelled")

    check()
    if type(model_id) is not str or model_id != MODEL.profile_id:
        raise ValueError("Unknown Scratch U-Net profile")
    if not _LOCK.acquire(blocking=False):
        raise ValueError("A Scratch U-Net prediction is already running in this worker")
    try:
        raw = _snapshot(image_yx)
        check()
        try:
            member = _verified_member(checkpoint, check)
        except FileNotFoundError:
            raise ValueError("Install the verified Scratch U-Net archive first") from None
        check()
        import cv2
        import torch

        if (
            str(torch.__version__) != cpu_torch.local_pair()[0]
            or torch.version.git_version != EXPECTED_TORCH_GIT_VERSION
            or torch.version.cuda is not None
            or cv2.__version__ != "5.0.0"
        ):
            raise ValueError("Scratch U-Net requires the pinned CPU PyTorch and OpenCV runtime")
        previous, cv_threads = torch.get_num_threads(), cv2.getNumThreads()
        try:
            torch.set_num_threads(1)
            # Explicitly disable parallel regions. GCD can still report all cores for 1.
            cv2.setNumThreads(0)
            with torch.inference_mode(), torch.autocast("cpu", enabled=False):
                weights = _weights(member, check)
                del member
                check()
                scores = _decode(_forward(_input(raw), weights, check))
        finally:
            cv2.setNumThreads(0 if cv_threads == 1 else cv_threads)
            torch.set_num_threads(previous)
        check()
        return {"gap": scores}
    finally:
        _LOCK.release()
