"""Offline GelGenie V1 band candidates for one explicitly selected scalar gel plane."""

from __future__ import annotations

import hashlib
import os
import threading
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from types import MappingProxyType

import numpy as np

from . import cpu_torch

MIN_SIDE = 32
MAX_SIDE = 4096
MAX_PIXELS = 8_388_608
TORCH_GIT = "cf30153c4c131c8164ee7798e5022d810682e2cb"
_LOCK = threading.Lock()
_PROCESSING = (
    "Native scalar YX, bright bands on dark (invert dark bands explicitly). "
    "uint8 / 255, uint16 clipped to plane percentiles 0.1 and 99.9 and scaled to [0,1], "
    "float32 already in [0,1]. Centre zero-pad to multiples of 32, then crop. "
    "Band logit > background logit, 8-connected components, no size filter. "
    "Band softmax is uncalibrated."
)


@dataclass(frozen=True, slots=True)
class GelSpec:
    profile_id: str
    artifact_id: str
    name: str
    filename: str
    bytes: int
    sha256: str
    domain: str
    version: str = "v0"
    terms: str = "Apache-2.0"
    processing: str = _PROCESSING

    def _url(self, filename: str) -> str:
        return (
            f"https://hypha.aicell.io/bioimage-io/artifacts/{self.artifact_id}/files/"
            f"{filename}?version={self.version}"
        )

    @property
    def url(self) -> str:
        return self._url(self.filename)

    @property
    def rdf_url(self) -> str:
        return self._url("rdf.yaml")


GELS = MappingProxyType(
    {
        spec.profile_id: spec
        for spec in (
            GelSpec(
                "gelgenie-universal-v1",
                "self-disciplined-blowfish",
                "GelGenie Universal V1",
                "unet_dec_21_epoch_579.pt",
                57_594_684,
                "fcdca2fc286b1f00b9656fcd023756754d40cd4c62b1de83cbf3341bf0f7dfeb",
                "Gel electrophoresis. Start here and review faint, overlapping or sharp bands.",
            ),
            GelSpec(
                "gelgenie-finetuned-v1",
                "trustworthy-llama",
                "GelGenie Finetuned V1",
                "unet_dec_21_finetune_epoch_590.pt",
                57_603_174,
                "a3d0f3a86bdc07bec601fc46eedc08ab8d69b085ee7c1cd887620032bdfa8a76",
                "Sharper gel bands. Review extra detections around gel edges and wells.",
            ),
        )
    }
)


def _verified(spec: GelSpec, path: Path | bytes) -> bytes:
    if type(path) is bytes:
        data = path
    elif isinstance(path, Path):
        from .pinned_checkpoint import _local_path
        from .tissue_model_store import _directory, _file

        source = _local_path(path)
        try:
            with _directory(source.parent) as anchor:
                with (
                    _file(anchor.fd, source.name, expected_bytes=spec.bytes) as (fd, _),
                    os.fdopen(fd, "rb", closefd=False) as stream,
                ):
                    data = stream.read(spec.bytes + 1)
                anchor.verify()
        except OSError:
            raise ValueError("Cannot read the selected GelGenie checkpoint") from None
    else:
        raise ValueError("GelGenie requires immutable bytes or an absolute checkpoint path")
    if len(data) != spec.bytes or hashlib.sha256(data).hexdigest() != spec.sha256:
        raise ValueError("GelGenie checkpoint size or SHA-256 differs from the selected model")
    return data


def _normalize(image: np.ndarray, invert: bool) -> np.ndarray:
    if (
        type(invert) is not bool
        or not isinstance(image, np.ndarray)
        or np.ma.isMaskedArray(image)
        or image.ndim != 2
        or image.dtype not in (np.uint8, np.uint16, np.float32)
        or min(image.shape) < MIN_SIDE
        or max(image.shape) > MAX_SIDE
        or image.size > MAX_PIXELS
    ):
        raise ValueError(
            "GelGenie needs one uint8, uint16 or float32 YX plane, 32–4096 pixels per side, "
            "at most 8,388,608 pixels, and an explicit boolean inversion setting"
        )
    # Snapshot even a read-only, strided view. Raw measurements use the original plane.
    x = np.array(image, dtype=np.float32, order="C", copy=True)
    if image.dtype == np.float32 and (not np.isfinite(x).all() or x.min() < 0 or x.max() > 1):
        raise ValueError("GelGenie float32 pixels must be finite and already scaled to [0,1]")
    if invert:
        upper = 1 if image.dtype == np.float32 else np.iinfo(image.dtype).max
        np.subtract(upper, x, out=x)
    if image.dtype == np.uint16:
        low, high = np.percentile(x, (0.1, 99.9), method="linear")
        if not low < high:
            raise ValueError("GelGenie needs a nonzero 0.1–99.9 percentile range")
        x -= low
        x /= high - low
        np.clip(x, 0, 1, out=x)
    elif image.dtype == np.uint8:
        x /= 255
    if x.min() == x.max():
        raise ValueError("GelGenie needs a nonconstant plane")
    return x


def _decode(logits: np.ndarray, shape_yx: tuple[int, int]) -> dict[str, np.ndarray]:
    from scipy import ndimage, special

    if (
        logits.dtype != np.float32
        or logits.shape != (2, *shape_yx)
        or not np.isfinite(logits).all()
    ):
        raise ValueError("Invalid GelGenie background and band logits")
    background, band = logits
    labels, _ = ndimage.label(
        band > background, structure=np.ones((3, 3), dtype=bool), output=np.uint32
    )
    # Two-class softmax. Retain the logit comparison above even if rounding gives 0.5.
    probability = special.expit(band - background)
    return {"labels": labels, "probability": probability}


def _predict_logits(
    spec: GelSpec,
    path: Path | bytes,
    image: np.ndarray,
    check: Callable[[], None],
) -> np.ndarray:
    check()
    while not _LOCK.acquire(timeout=0.1):
        check()
    try:
        check()
        archive = _verified(spec, path)
        check()

        import torch

        from .zoo_gel_network import _infer

        if (
            str(torch.__version__) != cpu_torch.local_pair()[0]
            or torch.version.git_version != TORCH_GIT
            or torch.version.cuda is not None
        ):
            raise ValueError("GelGenie requires the packaged CPU PyTorch build")
        previous = torch.get_num_threads()
        try:
            torch.set_num_threads(1)
            with torch.inference_mode(), torch.autocast("cpu", enabled=False):
                check()
                logits = _infer(archive, Path(spec.filename).stem, image, check)
                check()
                return logits
        finally:
            torch.set_num_threads(previous)
    finally:
        _LOCK.release()


def predict(
    model_id: str,
    path: Path | bytes,
    image_yx: np.ndarray,
    *,
    invert: bool = False,
    cancel_check: Callable[[], bool] | None = None,
) -> dict[str, np.ndarray]:
    """Return uint32 component IDs and float32 band scores on the source pixel grid.

    The caller supplies a trusted local path or the bytes from PinnedCheckpoint.read().
    Set invert=True only for a dark-band acquisition. No image or model is persisted.
    """
    if not isinstance(model_id, str) or model_id not in GELS:
        raise ValueError("Unknown GelGenie profile")

    def check():
        if cancel_check is not None and cancel_check():
            raise InterruptedError("GelGenie prediction cancelled")

    check()
    image = _normalize(image_yx, invert)
    logits = _predict_logits(GELS[model_id], path, image, check)
    result = _decode(logits, image.shape)
    check()
    return result
