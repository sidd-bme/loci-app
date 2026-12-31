"""Single-block EM scores from four specific BioImage.IO releases.

The caller binds the native scalar channel, extent, axes and measured calibration.
Training grids are descriptive. No resampling, instance extraction or counting.
"""

from __future__ import annotations

import hashlib
from collections.abc import Callable
from dataclasses import dataclass
from types import MappingProxyType

import numpy as np


@dataclass(frozen=True, slots=True)
class EMProfile:
    profile_id: str
    artifact_id: str
    name: str
    domain: str
    bytes: int
    sha256: str
    shape: tuple[int, ...]
    reference_spacing_um: tuple[float, ...]
    outputs: tuple[str, ...]
    width: int
    dtypes: tuple[str, ...] = ("uint8",)
    version: str = "v0"
    terms: str = "CC-BY-4.0"
    filename: str = "weights.pt"

    def _source(self, filename):
        return (
            f"https://hypha.aicell.io/bioimage-io/artifacts/{self.artifact_id}/"
            f"files/{filename}?version={self.version}"
        )

    @property
    def url(self):
        return self._source(self.filename)

    @property
    def rdf_url(self):
        return self._source("rdf.yaml")

    @property
    def processing(self):
        return (
            "Standardize one native scalar block by its mean and population SD. "
            "Keep the original grid. Sigmoid scores are uncalibrated. Check borders, "
            "touching structures and changes in sampling or contrast. No instances or counts."
        )


MODELS = MappingProxyType(
    {
        m.profile_id: m
        for m in (
            EMProfile(
                "em-mito-2d",
                "shivering-raccoon",
                "EM mitochondria 2D",
                "Serial-section TEM of the Drosophila larval ventral nerve cord",
                115_784_347,
                "c305b673303e58cdd9f0617346240d260ff68cc5abb32186f63d52bee7d70d1f",
                (512, 512),
                (0.0046, 0.0046),
                ("mitochondria", "boundary"),
                64,
            ),
            EMProfile(
                "em-mito-3d",
                "kind-seashell",
                "MitoEM mitochondria 3D",
                "Serial-section EM of human and rat cortex",
                341_691_611,
                "8863a1e7e3d75b5d82ea07761dc384338cdb6789155e325a4102bbd2585792d8",
                (32, 256, 256),
                (0.03, 0.008, 0.008),
                ("mitochondria", "boundary"),
                64,
                # The published NPY is uint8. The descriptor declares float32.
                ("uint8", "float32"),
            ),
            EMProfile(
                "em-platynereis-cells-3d",
                "willing-hedgehog",
                "Platynereis cell boundaries",
                "Serial block-face EM of Platynereis dumerilii larvae",
                85_446_349,
                "0e91d6567ee59c2b1b583519b91329e4e8ec6cccb374cda8107d5ec3c6d745c2",
                (32, 256, 256),
                (0.025, 0.02, 0.02),
                ("boundary",),
                32,
            ),
            EMProfile(
                "em-platynereis-nuclei-3d",
                "organized-badger",
                "Platynereis nuclei",
                "Serial block-face EM of Platynereis dumerilii larvae",
                85_446_477,
                "01974431956ec3ad4b82260bda191d489be7d23cd3141383f03e7a9d17c8617d",
                (32, 256, 256),
                (0.1, 0.08, 0.08),
                ("nucleus", "boundary"),
                32,
            ),
        )
    }
)


def _field(model, raw):
    if (
        type(raw) not in (np.ndarray, np.memmap)
        or raw.shape != model.shape
        or raw.dtype.name not in model.dtypes
    ):
        shape = " × ".join(map(str, model.shape))
        axes = "ZYX"[-len(model.shape) :]
        raise ValueError(f"Choose one native {shape} {axes} block of {', '.join(model.dtypes)}.")
    field = np.array(raw, dtype=np.float64, order="C", copy=True)
    if not np.isfinite(field).all() or field.min() == field.max():
        raise ValueError("EM prediction needs finite, nonconstant image data.")
    field -= field.mean()
    field /= field.std() + 1e-6
    return field.astype(np.float32)


def predict(
    model_id: str,
    content_bytes: bytes,
    raw: np.ndarray,
    *,
    cancel_check: Callable[[], bool | None] | None = None,
) -> dict[str, np.ndarray]:
    """Return immutable, unthresholded float32 scores on the native YX or ZYX grid."""

    def check():
        if cancel_check is not None and cancel_check():
            raise InterruptedError("EM prediction cancelled")

    check()
    if type(model_id) is not str or model_id not in MODELS:
        raise ValueError("Unknown EM model")
    model = MODELS[model_id]
    field = _field(model, raw)
    if (
        type(content_bytes) is not bytes
        or len(content_bytes) != model.bytes
        or hashlib.sha256(content_bytes).hexdigest() != model.sha256
    ):
        raise ValueError("EM prediction requires the selected checkpoint size and SHA-256")
    check()
    from . import instanseg_backend as runtime
    from .zoo_em_network import forward

    if not runtime._EXECUTION_LOCK.acquire(blocking=False):
        raise ValueError("The CPU prediction worker is busy")
    try:
        torch, _ = runtime._import_and_verify_runtime()
        with runtime._torch_cpu_execution(torch), torch.device("cpu"):
            check()
            logits = forward(model, content_bytes, torch.from_numpy(field)[None, None], check)
            check()
            if (
                not isinstance(logits, torch.Tensor)
                or logits.shape != (1, len(model.outputs), *model.shape)
                or logits.dtype != torch.float32
                or logits.device.type != "cpu"
                or not torch.isfinite(logits).all().item()
            ):
                raise ValueError("Invalid EM network output")
            scores = logits[0].sigmoid().numpy()
    finally:
        runtime._EXECUTION_LOCK.release()
    check()
    if not np.isfinite(scores).all() or scores.min() < 0 or scores.max() > 1:
        raise ValueError("Invalid EM scores")
    result = {}
    for name, score in zip(model.outputs, scores, strict=True):
        result[name] = score.copy(order="C")
        result[name].flags.writeable = False
    return result
