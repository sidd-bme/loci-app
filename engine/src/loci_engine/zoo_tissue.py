"""Plant and fixed-embryo prediction maps on the original sample grid.

Each fixed graph uses a restricted, byte-pinned state dict. Never execute code
from a model descriptor. A dense field has no implied instance IDs or counts.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from types import MappingProxyType

import numpy as np

from .plantseg_ovules import _load_network, check_cancel


@dataclass(frozen=True, slots=True)
class Tissue:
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
    outputs: tuple[str, ...]
    standardize: bool
    terms: str = "MIT"
    doi: str = "10.7554/eLife.57613"
    version: str = "v0"

    @property
    def dtypes(self):
        if self.artifact_id == "efficient-chipmunk":
            return ("uint8",)
        return ("uint8", "uint16", "float32")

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
        if self.artifact_id == "efficient-chipmunk":
            basis = "Standardize the uint8 volume (population SD + 1e-10)"
        elif self.standardize:
            basis = "Match the published input by standardizing this field to zero mean and unit SD"
        else:
            basis = "Cast to float32 without normalizing"
        return (
            f"{basis}. Single native block, no resampling. "
            "Sigmoid scores are uncalibrated and can be affected by borders."
        )


TISSUES = MappingProxyType(
    {
        t.profile_id: t
        for t in (
            Tissue(
                "plantseg-stem-2d",
                "laid-back-lobster",
                "PlantSeg stem 2D",
                "Confocal Arabidopsis shoot apex",
                "confocal_2d_unet_apical_stem.pytorch",
                5_468_711,
                "ce597fc8299061e6d7192ecbe342b142fdbc90664f1f8367039998ee0090e281",
                (512, 512),
                (0.25, 0.25),
                32,
                ("wall",),
                True,
            ),
            Tissue(
                "plantseg-ovules-2d",
                "pioneering-rhino",
                "PlantSeg ovules 2D",
                "Confocal Arabidopsis ovule walls",
                "confocal_2D_unet_ovules_ds2x.pytorch",
                21_792_615,
                "4163e310baf0a826640b9a7016b3f2fe2cb6ac38e310b479d9cfee23085c5534",
                (512, 512),
                (0.15, 0.15),
                64,
                ("wall",),
                True,
            ),
            Tissue(
                "plantseg-ovule-nuclei-3d",
                "noisy-fish",
                "PlantSeg ovule nuclei",
                "Confocal Arabidopsis ovule nuclei",
                "confocal_3D_unet_ovules_nuclei_ds1x.pytorch",
                16_345_705,
                "a02824ac1a3ac43122ba6345804664be7d70124ac23b07cd1c488818b61895ef",
                (100, 100, 100),
                (0.35, 0.1, 0.1),
                32,
                ("nucleus",),
                True,
            ),
            Tissue(
                "plantseg-ovules-ds2-3d",
                "passionate-t-rex",
                "PlantSeg ovule walls",
                "Confocal Arabidopsis ovule walls at half lateral resolution",
                "unet3d-arabidopsis-ovules-confocal-ds2x.pytorch",
                16_345_889,
                "0f11cbd0608d12ef161892586408c6ec1a074f1f27ea6afef9d1ceece3dd3c1f",
                (100, 128, 128),
                (0.235, 0.15, 0.15),
                32,
                ("wall",),
                False,
            ),
            Tissue(
                "plantseg-stem-3d",
                "emotional-cricket",
                "PlantSeg stem 3D",
                "Confocal Arabidopsis shoot apex",
                "confocal_pnas_3d.pytorch",
                16_337_652,
                "636ceb89e6f798fe27b1c4c5ef237dee6815443b0d23915b850624270d91fa76",
                (100, 128, 128),
                (0.25, 0.25, 0.25),
                32,
                ("wall",),
                False,
            ),
            Tissue(
                "plantseg-lateral-root-3d",
                "thoughtful-turtle",
                "PlantSeg lateral root",
                "Light-sheet Arabidopsis lateral root primordia",
                "unet3d-lateral-root-lightsheet-ds1x.pytorch",
                16_337_652,
                "b8acbc7a6125bc5fc9109ca5126511e04d78dfebf6f983a8bf7f591ccdcb18a0",
                (100, 128, 128),
                (0.25, 0.1625, 0.1625),
                32,
                ("wall",),
                False,
            ),
            Tissue(
                "gonuclear-plant-3d",
                "efficient-chipmunk",
                "GoNuclear",
                "TO-PRO-3 labelled Arabidopsis ovule nuclei",
                "FOR2581_PlantSeg_Plant_Nuclei_3D.pytorch",
                4_103_265,
                "fd115b1cfd908774d4289bc78e944cec1ab58458d0aae6eb5792b4477be0e2fc",
                (96, 96, 96),
                (0.25, 0.25, 0.25),
                16,
                (
                    "nucleus",
                    "boundary",
                ),
                True,
                terms="CC-BY-4.0",
                doi="10.1242/dev.202800",
            ),
            Tissue(
                "mouse-embryo-fixed-3d",
                "loyal-squid",
                "Fixed mouse embryo",
                "Confocal nuclei in fixed mouse embryos",
                "unet-bce-dice-ab-nuclei-boundary-090121.pytorch",
                4_103_265,
                "c7c73485fd17273f8018e7e8ba76c030d7b0c8553a242ac1303b23904f6303ef",
                (32, 128, 128),
                (1, 0.2, 0.2),
                16,
                (
                    "nucleus",
                    "boundary",
                ),
                False,
                doi="10.15252/embj.2022113280",
            ),
        )
    }
)


def _field(spec, raw):
    if (
        not isinstance(raw, np.ndarray)
        or np.ma.isMaskedArray(raw)
        or raw.dtype.name not in spec.dtypes
        or raw.shape != spec.shape
        or not np.isfinite(raw).all()
    ):
        shape = " × ".join(map(str, spec.shape))
        raise ValueError(f"Choose a finite {shape} block of {', '.join(spec.dtypes)} data.")
    field = raw.astype(np.float32, copy=True, order="C")
    if spec.standardize:
        if spec.artifact_id == "efficient-chipmunk":
            field = (field - field.mean()) / (field.std() + 1e-10)
        else:
            std = field.std(dtype=np.float64)
            if std == 0:
                raise ValueError("A constant block has no contrast to standardize.")
            field = ((field - field.mean(dtype=np.float64)) / std).astype(np.float32)
    return field


def predict(model_id: str, checkpoint: bytes, raw: np.ndarray, *, cancel_check=None):
    """Return independent named float32 maps, in source order. No model I/O."""
    from .instanseg_backend import _EXECUTION_LOCK, _import_and_verify_runtime, _torch_cpu_execution

    check_cancel(cancel_check)
    spec = TISSUES.get(model_id)
    if spec is None:
        raise ValueError("Unknown tissue model.")
    field = _field(spec, raw)
    if (
        type(checkpoint) is not bytes
        or len(checkpoint) != spec.bytes
        or hashlib.sha256(checkpoint).hexdigest() != spec.sha256
    ):
        raise ValueError("The tissue checkpoint differs from the selected release.")
    if not _EXECUTION_LOCK.acquire(blocking=False):
        raise ValueError("The local CPU model worker is busy.")
    try:
        torch, _ = _import_and_verify_runtime()
        with _torch_cpu_execution(torch):
            check_cancel(cancel_check)
            network = _load_network(
                checkpoint, dimension=field.ndim, width=spec.width, outputs=len(spec.outputs)
            )
            prediction = network(
                torch.from_numpy(field)[None, None], check=lambda: check_cancel(cancel_check)
            )[0].numpy()
    finally:
        _EXECUTION_LOCK.release()
    check_cancel(cancel_check)
    if (
        prediction.shape != (len(spec.outputs), *spec.shape)
        or prediction.dtype != np.float32
        or not np.isfinite(prediction).all()
        or prediction.min() < 0
        or prediction.max() > 1
    ):
        raise ValueError("Invalid tissue prediction field.")
    return {key: values.copy() for key, values in zip(spec.outputs, prediction, strict=True)}
