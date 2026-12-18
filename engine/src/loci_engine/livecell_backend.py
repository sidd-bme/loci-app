"""Pinned LIVECell TorchScript inference and publisher boundary-map decoding on CPU."""

from __future__ import annotations

import hashlib
import importlib.metadata
import io
import platform
import threading

import numpy as np

from . import cpu_torch
from .pinned_checkpoint import PinnedCheckpoint

MODEL_ID = "livecell-phase-contrast"
MODEL_VERSION = "LiveCellSegmentationBoundaryModel 0.1.0"
MODEL_SOURCE = "https://doi.org/10.5281/zenodo.6647688"
WEIGHTS_SHA256 = "4453051c9604d68390b1a61b24a8d947f5af380e4f90c6065d8430b89150ef5c"
VERSIONS = {"torch": "2.13.0", "bioimage-cpp": "0.10.0", "numpy": "2.4.6"}
TORCH_COMMIT = "cf30153c4c131c8164ee7798e5022d810682e2cb"
IDENTITY = {
    "model_id": MODEL_ID,
    "model_version": MODEL_VERSION,
    "model_source": MODEL_SOURCE,
    "model_license": "CC-BY-4.0",
    "weights_sha256": WEIGHTS_SHA256,
}
CHECKPOINT = PinnedCheckpoint(MODEL_ID, "weights-torchscript.pt", 115_905_637, WEIGHTS_SHA256)
_LOCK = threading.Lock()
PARAMETERS = {
    "axes": "YX",
    "device": "CPU",
    "normalization": "per sample float32 z-score, epsilon 1e-6",
    "padding": "reflect bottom and right to multiple of 16 before normalization, crop output",
    "scale_policy": "one model pixel per native acquisition pixel",
    "output_channels": ["foreground", "boundary"],
    "probability_threshold": 0.5,
    "seed_connectivity": 8,
    "watershed_connectivity": 4,
    "minimum_size_pixels": 25,
    "decoder_source": "torch-em/8f178ebdabf10dc391979bbc45e8d1719935fc4c",
    "size_filter_source": "elf/577a2869bd60c38961302febead6d7a67661c59b",
}


def digest(array):
    return hashlib.sha256(memoryview(np.ascontiguousarray(array)).cast("B")).hexdigest()


def validate_grid(shape, dtype):
    if (
        len(shape) != 2
        or np.dtype(dtype) != np.uint8
        or any(type(n) is not int or not 32 <= n <= 512 for n in shape)
    ):
        raise ValueError("Select a scalar uint8 phase-contrast region of 32–512 pixels per side")


def runtime_ready():
    try:
        return all(importlib.metadata.version(k) == v for k, v in VERSIONS.items())
    except importlib.metadata.PackageNotFoundError:
        return False


def status():
    supported = (platform.system(), platform.machine().lower()) in {
        ("Darwin", "arm64"),
        ("Windows", "amd64"),
        ("Windows", "x86_64"),
    }
    runtime = runtime_ready()
    ready = CHECKPOINT.ready()
    return {
        **IDENTITY,
        "platform_supported": supported,
        "runtime_ready": runtime,
        "model_ready": ready,
        "ready": supported and runtime and ready,
    }


def install_model(path):
    try:
        CHECKPOINT.install(path)
    except (OSError, ValueError):
        raise ValueError("Choose the exact published LIVECell TorchScript checkpoint") from None
    return status()


def decode(foreground, boundary):
    # validate_model.py uses the boundary-model branch and its CLI default min_seg_size=25.
    from bioimage_cpp.segmentation import label, watershed

    seeds = label((foreground - boundary) > 0.5)
    mask = foreground > 0.5
    # Upstream's normalize_input maps a constant binary mask to zero.
    if mask.all() or not seeds.any():
        return np.zeros(mask.shape, dtype=np.uint32)
    segments = watershed(boundary, seeds, mask=mask)
    markers = segments.astype(np.uint32) + 1
    ids, counts = np.unique(markers, return_counts=True)
    markers[np.isin(markers, ids[(counts < 25) & (ids != 1)])] = 0
    labels = watershed(boundary, markers)
    labels[labels == 1] = 0
    return np.ascontiguousarray(labels, dtype=np.uint32)


def _check(callback):
    if callback is not None and callback():
        raise InterruptedError("LIVECell inference cancelled")


def predict(image, cancel_check=None):
    validate_grid(image.shape, image.dtype)
    _check(cancel_check)
    if not status()["ready"]:
        raise ValueError("LIVECell requires the pinned CPU runtime and verified checkpoint")
    while not _LOCK.acquire(timeout=0.1):
        _check(cancel_check)
    try:
        return _predict(image, cancel_check)
    finally:
        _LOCK.release()


def _predict(image, cancel_check):
    import torch

    if (
        torch.version.git_version != TORCH_COMMIT
        or torch.version.cuda is not None
        or str(torch.__version__) != cpu_torch.local_pair()[0]
    ):
        raise ValueError("Unexpected PyTorch build for LIVECell")
    content = CHECKPOINT.read(cancel_check=cancel_check)
    with io.BytesIO(content) as payload:
        model = torch.jit.load(payload, map_location="cpu").eval()
    del content
    _check(cancel_check)
    padding = [(0, (-size) % 16) for size in image.shape]
    tensor = np.pad(image, padding, mode="reflect").astype(np.float32)
    mean, std = float(tensor.mean()), float(tensor.std())
    tensor = (tensor - mean) / (std + 1e-6)
    with torch.inference_mode():
        output = model(torch.from_numpy(tensor[None, None]))
    if (
        not isinstance(output, torch.Tensor)
        or output.dtype != torch.float32
        or tuple(output.shape) != (1, 2, *tensor.shape)
    ):
        raise ValueError("LIVECell output differs from its BCYX model contract")
    _check(cancel_check)
    probabilities = output.numpy()[0, :, : image.shape[0], : image.shape[1]]
    if not np.isfinite(probabilities).all() or probabilities.min() < 0 or probabilities.max() > 1:
        raise ValueError("Invalid LIVECell output probabilities")
    foreground, boundary = [np.ascontiguousarray(layer) for layer in probabilities]
    labels = decode(foreground, boundary)
    _check(cancel_check)
    arrays = {"image": image, "labels": labels, "foreground": foreground, "boundary": boundary}
    receipt = {
        **IDENTITY,
        "schema": "loci.livecell-phase-contrast/v1",
        "parameters": PARAMETERS,
        "runtime": {**VERSIONS, "torch": str(torch.__version__)},
        "torch_git_version": TORCH_COMMIT,
        "shape_yx": list(image.shape),
        "padded_shape_yx": list(tensor.shape),
        "mean": mean,
        "standard_deviation": std,
        "pixel_sha256": {k: digest(v) for k, v in arrays.items()},
    }
    return arrays, receipt
