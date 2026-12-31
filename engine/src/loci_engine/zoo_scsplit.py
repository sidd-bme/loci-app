"""Pinned BioImage.IO scSplit, single native optically mixed fluorescence fields.

Both planes are signed model estimates in the training target scales. No
fluorophore identification or quantitative separation is implied. See
docs/design/ZOO_SCSPLIT.md for the paired controls and limits.
"""

from __future__ import annotations

import hashlib
from collections.abc import Callable
from dataclasses import dataclass
from types import MappingProxyType

import numpy as np

from .zoo_scsplit_network import _forward


@dataclass(frozen=True, slots=True)
class ScSplit:
    profile_id: str
    artifact_id: str
    name: str
    domain: str
    outputs: tuple[str, str]
    filename: str
    bytes: int
    sha256: str
    start: int
    input_mean: float
    input_sd: float
    output_mean: tuple[float, float]
    output_sd: tuple[float, float]
    version: str = "v0"
    terms: str = "BSD-3-Clause"
    shape: tuple[int, int] = (512, 512)
    reference_spacing_um: tuple[float, ...] = ()
    dtypes: tuple[str, ...] = ("uint16", "float32")

    def source(self, filename: str) -> str:
        base = "https://hypha.aicell.io/bioimage-io/artifacts"
        return f"{base}/{self.artifact_id}/files/{filename}?version={self.version}"

    @property
    def url(self) -> str:
        return self.source(self.filename)

    @property
    def rdf_url(self) -> str:
        return self.source("rdf.yaml")

    @property
    def processing(self) -> str:
        return (
            "One native 512 × 512 scalar mixture of the stated pair. Use original detector "
            "values in [0, 65535] with peak above 255. "
            f"Input (x − {self.input_mean}) / {self.input_sd}. "
            "Field-level mixture estimates with publisher dropout and noise (seed 0). "
            "Signed predictions use separate training intensity scales. Check against "
            "single-label controls. Signals can leak, disappear or be invented. "
            "Do not quantify intensity or colocalization from these estimates."
        )


_PROFILES = (
    ScSplit(
        "scsplit-htlif24",
        "amiable-otter",
        "scSplit HT-LIF24 · Microtubules and centromeres",
        "Fixed HeLa cells, 500 ms spinning disk, microtubules and centromeres imaged together",
        ("microtubules", "centromeres"),
        "joint_indi_plus_HTLIF24.pth",
        29_470_213,
        "077e584cbdc7055a8c40f7817cd8bbb0bf66f4a4cd3d153010c2c1c2e2f73adf",
        173_056,
        1383.904296875,
        1700.3511962890625,
        (456.0216369628906, 376.990966796875),
        (621.3798828125, 319.10345458984375),
    ),
    ScSplit(
        "scsplit-htt24",
        "faithful-swan",
        "scSplit HT-T24 · Golgi and SOX2",
        "Fixed E37 ferret brain sections, confocal GRASP65 and SOX2 imaged together",
        ("golgi", "sox2"),
        "joint_indi_plus_HTT24.pth",
        29_469_061,
        "712c41d4a0cebb2646a6853320bd3a1ad5eb82807c1a549a3a1bcb39db8f07ea",
        172_992,
        706.9647216796875,
        254.0391387939453,
        (271.2190425804138, 392.72610338783267),
        (121.62960366194547, 185.4242435638841),
    ),
)
MODELS = MappingProxyType({m.profile_id: m for m in _PROFILES})


def _field(model: ScSplit, raw: np.ndarray) -> np.ndarray:
    if (
        type(raw) not in (np.ndarray, np.memmap)
        or raw.shape != model.shape
        or raw.dtype not in (np.uint16, np.float32)
    ):
        raise ValueError("scSplit requires one 512 × 512 YX uint16 or float32 mixture.")
    field = np.array(raw, dtype=np.float32, copy=True, order="C")
    low, high = field.min(), field.max()
    if not (0 <= low < high <= 65535 and high > 255):
        raise ValueError("Use finite raw scSplit intensities in [0, 65535] with peak above 255.")
    field -= np.float32(model.input_mean)
    field /= np.float32(model.input_sd)
    return field


def predict(
    model_id: str,
    content_bytes: bytes,
    raw: np.ndarray,
    *,
    cancel_check: Callable[[], bool | None] | None = None,
) -> dict[str, np.ndarray]:
    """Return two read-only, unclipped float32 estimates on the input YX grid."""

    def check():
        if cancel_check is not None and cancel_check():
            raise InterruptedError("scSplit prediction cancelled.")

    check()
    if type(model_id) is not str or model_id not in MODELS:
        raise ValueError("Select a supported scSplit model.")
    model = MODELS[model_id]
    if (
        type(content_bytes) is not bytes
        or len(content_bytes) != model.bytes
        or hashlib.sha256(content_bytes).hexdigest() != model.sha256
    ):
        raise ValueError("scSplit requires the exact immutable checkpoint size and SHA-256.")
    check()
    field = _field(model, raw)
    from . import instanseg_backend as runtime

    if not runtime._EXECUTION_LOCK.acquire(blocking=False):
        raise ValueError("The local CPU prediction worker is busy.")
    try:
        torch, _ = runtime._import_and_verify_runtime()
        with runtime._torch_cpu_execution(torch), torch.device("cpu"):
            check()
            results = _forward(
                torch, model, content_bytes, torch.from_numpy(field)[None, None], check
            )
            outputs = {}
            for key, value in zip(model.outputs, results, strict=True):
                if (
                    not isinstance(value, torch.Tensor)
                    or value.shape != (1, 1, *model.shape)
                    or value.dtype != torch.float32
                    or value.device.type != "cpu"
                    or not torch.isfinite(value).all().item()
                ):
                    raise ValueError("Invalid scSplit estimate.")
                yx = value[0, 0].numpy().copy(order="C")
                yx.flags.writeable = False
                outputs[key] = yx
    finally:
        runtime._EXECUTION_LOCK.release()
    check()
    return outputs
