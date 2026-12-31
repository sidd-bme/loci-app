"""CochleaNet v0. One declared light-sheet channel, one native ZYX block.

The callers own channel selection, acquisition metadata and physical registration.
The reference grids describe training and test data. Never infer image calibration.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from types import MappingProxyType

import numpy as np

from . import cpu_torch
from .instanseg_spec import EXPECTED_TORCH_GIT_VERSION, REQUIRED_RUNTIME_VERSIONS

_CELL = ("foreground", "center_distance", "boundary_distance")
_RIBBON = ("synapse_heatmap",)
_HIGH = (0.38, 0.38, 0.38)
_LOW = (3.0, 1.887779, 1.887779)


@dataclass(frozen=True, slots=True)
class Cochlea:
    profile_id: str
    artifact_id: str
    name: str
    domain: str
    sha256: str
    shape: tuple[int, int, int]
    reference_spacing_um: tuple[float, float, float]
    halo: tuple[int, int, int]
    first_z_stride: int = 2
    outputs: tuple[str, ...] = _CELL
    bytes: int = 85_445_721
    version: str = "v0"
    terms: str = "MIT"
    filename: str = "weights.pt"
    dtypes: tuple[str, ...] = ("uint16", "float32")

    def source(self, filename):
        return (
            f"https://hypha.aicell.io/bioimage-io/artifacts/{self.artifact_id}/"
            f"files/{filename}?version={self.version}"
        )

    @property
    def url(self):
        return self.source(self.filename)

    @property
    def rdf_url(self):
        return self.source("rdf.yaml")

    @property
    def processing(self):
        meaning = (
            "Signed ribbon heatmap. Peaks can merge. No detections, coordinates or counts."
            if self.outputs == _RIBBON
            else "Uncalibrated foreground and normalized center and boundary distances. "
            "Review distances inside cells only. No watershed, instances or counts."
        )
        margin = " × ".join(map(str, self.halo))
        return (
            "One native ZYX block. Standardize by block mean and population SD + 1e-6. "
            f"No resampling. Review edges within the published {margin} ZYX voxel halo. "
            f"{meaning}"
        )


_PROFILES = (
    Cochlea(
        "cochlea-ihc",
        "content-fish",
        "CochleaNet inner hair cells",
        "VGlut3 light-sheet fluorescence in cleared mouse and gerbil cochleae",
        "8c345996ea30256eb479553b0121a4f2ea978d11b596c19477881b67f8174a09",
        (64, 256, 256),
        _HIGH,
        (16, 32, 32),
    ),
    Cochlea(
        "cochlea-sgn",
        "knowledgeable-mouse",
        "CochleaNet spiral ganglion neurons",
        "Parvalbumin light-sheet fluorescence of neuronal somata in cleared mouse cochleae",
        "fb25affdbf7b05d9ea02458e44125866ceb93dadcc35389ae7d2c7c368887f52",
        (64, 256, 256),
        _HIGH,
        (16, 32, 32),
    ),
    Cochlea(
        "cochlea-ihc-lowres",
        "confused-cow",
        "CochleaNet inner hair cells · lower resolution",
        "Myosin VIIa, calretinin or VGlut3 light-sheet fluorescence in cleared cochleae",
        "77785144b839af15f95f2542946f04fab86061dd793a76798fdd8169eee60014",
        (32, 256, 256),
        _LOW,
        (8, 32, 32),
    ),
    Cochlea(
        "cochlea-sgn-lowres",
        "nervous-shark",
        "CochleaNet spiral ganglion neurons · lower resolution",
        "Parvalbumin light-sheet fluorescence in cleared mouse and marmoset cochleae",
        "2fe193929460a5933550b087c8221950fb92fcf313bb695d94e7c40fed7c0e17",
        (32, 128, 128),
        _LOW,
        (8, 32, 32),
        first_z_stride=1,
    ),
    Cochlea(
        "cochlea-ribbon",
        "loyal-ant",
        "CochleaNet ribbon synapse heatmap",
        "CtBP2 light-sheet fluorescence in cleared mouse cochleae",
        "37c435e34665df08b67673835f5fa0e69388d99fe3a46717f5d052a19a749856",
        (64, 256, 256),
        _HIGH,
        (16, 64, 64),
        first_z_stride=1,
        outputs=_RIBBON,
        bytes=85_445_401,
    ),
)
MODELS = MappingProxyType({m.profile_id: m for m in _PROFILES})


def _standardize(model, raw):
    if (
        type(raw) not in (np.ndarray, np.memmap)
        or raw.shape != model.shape
        or not raw.dtype.isnative
        or raw.dtype.name not in model.dtypes
    ):
        raise ValueError(f"CochleaNet needs one uint16 or float32 ZYX block of shape {model.shape}")
    field = np.array(raw, dtype=np.float32, order="C", copy=True)
    if not np.isfinite(field).all() or field.min() == field.max():
        raise ValueError("CochleaNet needs finite, nonconstant intensities")
    with np.errstate(over="ignore", invalid="ignore"):
        mean, std = field.mean(), field.std()
    if not np.isfinite(mean) or not np.isfinite(std) or std <= 0:
        raise ValueError("Invalid CochleaNet block statistics")
    field -= mean
    field /= std + np.float32(1e-6)
    return field


def _scores(torch, model, logits):
    if (
        not isinstance(logits, torch.Tensor)
        or logits.device.type != "cpu"
        or logits.dtype != torch.float32
        or logits.shape != (1, len(model.outputs), *model.shape)
        or not torch.isfinite(logits).all().item()
    ):
        raise ValueError("Invalid CochleaNet output on the native grid")
    if model.outputs == _CELL:
        logits.sigmoid_()
    return {name: logits[0, i].numpy().copy() for i, name in enumerate(model.outputs)}


def predict(model_id: str, checkpoint: bytes, raw: np.ndarray, *, cancel_check=None):
    """Return all continuous fields. The signed CtBP2 regression has no activation."""
    from .instanseg_backend import _EXECUTION_LOCK, _torch_cpu_execution
    from .zoo_cochlea_network import forward

    def check():
        if cancel_check is not None and cancel_check():
            raise InterruptedError("CochleaNet prediction cancelled")

    check()
    if type(model_id) is not str or model_id not in MODELS:
        raise ValueError("Unknown CochleaNet profile")
    model = MODELS[model_id]
    if (
        type(checkpoint) is not bytes
        or len(checkpoint) != model.bytes
        or hashlib.sha256(checkpoint).hexdigest() != model.sha256
    ):
        raise ValueError("CochleaNet requires the exact published size and SHA-256")
    check()
    if not _EXECUTION_LOCK.acquire(blocking=False):
        raise ValueError("The local CPU model worker is busy.")
    try:
        field = _standardize(model, raw)
        check()
        try:
            import torch
        except (ImportError, OSError):
            raise ValueError("CochleaNet requires the packaged CPU PyTorch runtime") from None
        if (
            str(torch.__version__) != cpu_torch.local_pair()[0]
            or torch.version.git_version != EXPECTED_TORCH_GIT_VERSION
            or torch.version.cuda is not None
            or np.__version__ != REQUIRED_RUNTIME_VERSIONS["numpy"]
        ):
            raise ValueError("CochleaNet requires the pinned CPU PyTorch and NumPy runtime")
        with _torch_cpu_execution(torch):
            logits = forward(model, checkpoint, torch.from_numpy(field)[None, None], check)
            check()
            result = _scores(torch, model, logits)
    finally:
        _EXECUTION_LOCK.release()
    check()
    return result
