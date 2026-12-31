"""Pinned BiaPy 3.6.3 specialists for one native scalar YX plane.

The BioImage.IO v0 outputs are sigmoid probabilities. Fluorescence labels
are separate Loci watershed candidates. See docs/design/ZOO_BIAPY.md for
the interpretation, evidence and limits of the larger-field extension.
"""

from __future__ import annotations

import hashlib
import threading
from collections.abc import Callable
from dataclasses import dataclass
from itertools import product
from pathlib import Path
from types import MappingProxyType

import numpy as np

from . import cpu_torch

PATCH = 256
MAX_SIDE = 1024
STRIDE = 128
_LOCK = threading.Lock()
_NORMALIZATION = (
    "One scalar YX plane, 256–1024 px per axis. Per 256×256 patch, float32 "
    "(x − mean) / (population SD + 1e−6), then independent sigmoid scores. "
    "Larger fields use the mean of overlapping native predictions (stride ≤128 px)."
)
_INSTANCE = (
    " Foreground and boundary (inferred BC order). Loci candidate labels use "
    "4-connected seeds above foreground Otsu and below boundary Otsu, watershed on "
    "negative foreground above half its Otsu threshold."
)
_SEMANTIC = " Semantic mitochondrial probability only."


@dataclass(frozen=True, slots=True)
class BiaPyProfile:
    profile_id: str
    artifact_id: str
    url: str
    bytes: int
    sha256: str
    name: str
    domain: str
    processing: str
    rdf_url: str
    architecture: str
    channels: int
    version: str = "v0"
    terms: str = "CC-BY-4.0"


def _profile(architecture: str, target: str, artifact: str, size: int, digest: str) -> BiaPyProfile:
    base = f"https://hypha.aicell.io/bioimage-io/artifacts/{artifact}/files"
    title = {"multiresunet": "MultiResUNet", "resunetpp": "ResUNet++"}[architecture]
    subject, domain = {
        "cells": ("Bacterial cells", "Widefield bacterial fluorescence (DeepBacs)"),
        "nuclei": ("Nuclei", "Fluorescence nuclei (2018 Data Science Bowl subset)"),
        "mitochondria": ("Mitochondria", "Electron microscopy of mitochondria (Lucchi++)"),
    }[target]
    semantic = target == "mitochondria"
    return BiaPyProfile(
        profile_id=f"biapy-{architecture}-{target}",
        artifact_id=artifact,
        url=f"{base}/checkpoint.pth?version=v0",
        bytes=size,
        sha256=digest,
        name=f"BiaPy 2D {title} · {subject}",
        domain=domain,
        processing=_NORMALIZATION + (_SEMANTIC if semantic else _INSTANCE),
        rdf_url=f"{base}/rdf.yaml?version=v0",
        architecture=architecture,
        channels=1 if semantic else 2,
    )


BIAPY = MappingProxyType(
    {
        model.profile_id: model
        for model in (
            _profile(
                "multiresunet",
                "cells",
                "unassuming-shark",
                29_277_153,
                "30ab8d038e2513aee92a56fc3c108a543eaaafb78965b28f17f02ecf7d115bf5",
            ),
            _profile(
                "multiresunet",
                "nuclei",
                "modest-cow",
                29_277_153,
                "59b3995453fe36af4873426f960517b31b2cf3824ba1ddaf7be5457b2b062179",
            ),
            _profile(
                "multiresunet",
                "mitochondria",
                "fearless-deer",
                29_276_961,
                "1f55da54ad583ee6789629fff9c944b8dcc2640be86e4f9516fa25e9e52564e8",
            ),
            _profile(
                "resunetpp",
                "cells",
                "chatty-cat",
                16_001_927,
                "8d125cd45204865f488319e7a7e0652cf72b059bc8e95431b7b6299ae76024d2",
            ),
            _profile(
                "resunetpp",
                "nuclei",
                "self-disciplined-honeybee",
                16_001_927,
                "e3192d8997965d56c5125f7cef67b6d5feb564a67ad93a7dea32701cfbfc40a1",
            ),
            _profile(
                "resunetpp",
                "mitochondria",
                "zealous-spider",
                16_001_863,
                "561cc54223cad951335c19d134655928ede35e2941b040bc5eae2af0f9fc72a8",
            ),
        )
    }
)


def _check(cancel_check):
    if cancel_check is not None and cancel_check():
        raise InterruptedError("BiaPy prediction cancelled")


def _verified(model: BiaPyProfile, checkpoint: Path | bytes) -> bytes:
    if isinstance(checkpoint, Path):
        from .pinned_checkpoint import _local_path
        from .tissue_model_store import _directory, _file

        try:
            path = _local_path(checkpoint.absolute())
            with _directory(path.parent) as anchor:
                with (
                    _file(anchor.fd, path.name, expected_bytes=model.bytes) as (fd, _),
                    open(fd, "rb", closefd=False) as stream,
                ):
                    checkpoint = stream.read(model.bytes + 1)
                anchor.verify()
        except OSError:
            raise ValueError("Cannot read the selected BiaPy checkpoint") from None
    if (
        type(checkpoint) is not bytes
        or len(checkpoint) != model.bytes
        or hashlib.sha256(checkpoint).hexdigest() != model.sha256
    ):
        raise ValueError("BiaPy checkpoint must match the exact published size and SHA-256")
    return checkpoint


def _snapshot(image: np.ndarray) -> np.ndarray:
    if (
        not isinstance(image, np.ndarray)
        or np.ma.isMaskedArray(image)
        or image.ndim != 2
        or image.dtype not in (np.uint8, np.uint16, np.float32)
        or not all(PATCH <= n <= MAX_SIDE for n in image.shape)
    ):
        raise ValueError(
            "BiaPy requires one uint8, uint16 or float32 YX plane, 256–1024 px per axis"
        )
    raw = np.array(image, dtype=np.float32, copy=True, order="C")
    if not np.isfinite(raw).all() or raw.min() == raw.max():
        raise ValueError("BiaPy requires finite, nonconstant intensity")
    return raw


def _normalize(patch: np.ndarray) -> np.ndarray:
    # Reduce in the same order for an isolated patch and a strided field view.
    patch = np.ascontiguousarray(patch)
    with np.errstate(over="ignore", invalid="ignore"):
        mean = patch.mean()
        std = patch.std()
        if not np.isfinite(mean) or not np.isfinite(std) or std <= 0 or patch.min() == patch.max():
            raise ValueError("BiaPy requires finite, nonconstant statistics on every 256×256 patch")
        result = (patch - mean) / (std + np.float32(1e-6))
    if not np.isfinite(result).all():
        raise ValueError("Non-finite BiaPy normalized input")
    return result


def _starts(length: int) -> tuple[int, ...]:
    span = length - PATCH
    if span == 0:
        return (0,)
    steps = (span + STRIDE - 1) // STRIDE
    return tuple(i * span // steps for i in range(steps + 1))


def _probabilities(model, verified, raw, cancel_check):
    import torch

    from .zoo_biapy_networks import network

    if str(torch.__version__) != cpu_torch.local_pair()[0]:
        raise ValueError("BiaPy requires the pinned Loci CPU PyTorch runtime")
    net = network(model.architecture, model.channels, verified)
    scores = np.zeros((model.channels, *raw.shape), np.float32)
    visits = np.zeros(raw.shape, np.uint8)
    for y, x in product(_starts(raw.shape[0]), _starts(raw.shape[1])):
        area = (slice(y, y + PATCH), slice(x, x + PATCH))
        patch = torch.from_numpy(_normalize(raw[area]))[None, None]
        _check(cancel_check)
        logits = net(patch)
        _check(cancel_check)
        if (
            not isinstance(logits, torch.Tensor)
            or logits.shape != (1, model.channels, PATCH, PATCH)
            or logits.dtype != torch.float32
            or logits.device.type != "cpu"
            or not torch.isfinite(logits).all().item()
        ):
            raise ValueError("Invalid BiaPy BCYX prediction")
        scores[:, *area] += torch.sigmoid(logits)[0].numpy()
        visits[area] += 1
    if not visits.all():
        raise ValueError("Incomplete BiaPy field coverage")
    scores /= visits
    if not np.isfinite(scores).all() or scores.min() < 0 or scores.max() > 1:
        raise ValueError("Invalid BiaPy probability")
    return scores


def _candidates(foreground: np.ndarray, boundary: np.ndarray) -> np.ndarray:
    """BiaPy 3.6.3 BC auto rule, applied once to the final field."""
    from scipy.ndimage import label
    from skimage.filters import threshold_otsu
    from skimage.segmentation import watershed

    threshold = threshold_otsu(foreground)
    markers, count = label((foreground > threshold) & (boundary < threshold_otsu(boundary)))
    if not count:
        return np.zeros(foreground.shape, dtype=np.uint32)
    regions = watershed(-foreground, markers, connectivity=1, mask=foreground > threshold / 2)
    return regions.astype(np.uint32)


def predict(
    model_id: str,
    path: Path | bytes,
    image_yx: np.ndarray,
    *,
    cancel_check: Callable[[], bool | None] | None = None,
) -> dict[str, np.ndarray]:
    """Predict on the native grid. A true or raising callback aborts without partial output."""
    _check(cancel_check)
    if not isinstance(model_id, str) or model_id not in BIAPY:
        raise ValueError("Unknown BiaPy model")
    model = BIAPY[model_id]
    if not _LOCK.acquire(blocking=False):
        raise ValueError("A BiaPy prediction is already running in this worker")
    try:
        raw = _snapshot(image_yx)
        verified = _verified(model, path)
        _check(cancel_check)
        import torch

        previous = torch.get_num_threads()
        try:
            torch.set_num_threads(1)
            with torch.inference_mode(), torch.autocast("cpu", enabled=False):
                scores = _probabilities(model, verified, raw, cancel_check)
        finally:
            torch.set_num_threads(previous)
        _check(cancel_check)
        if model.channels == 1:
            return {"probability": scores[0]}
        foreground, boundary = scores
        labels = _candidates(foreground, boundary)
        _check(cancel_check)
        return {"foreground": foreground, "boundary": boundary, "labels": labels}
    finally:
        _LOCK.release()
