"""Closed set of CAREamics BioImage.IO v1 records. No model-supplied configuration."""

from __future__ import annotations

from dataclasses import dataclass
from types import MappingProxyType

N2V = "https://doi.org/10.1109/CVPR.2019.00223"
N2V2 = "https://doi.org/10.1007/978-3-031-25069-9_33"
STRUCT_N2V = "https://doi.org/10.1109/ISBI45749.2020.9098336"
SEM = "https://doi.org/10.5281/zenodo.21028053"
EPSILON = 1e-6
CORE = 192
HALO = 32
MIN_SIDE = 64
MAX_SIDE = 4096
MAX_PIXELS = 8_388_608


@dataclass(frozen=True, slots=True)
class Restorer:
    profile_id: str
    artifact_id: str
    name: str
    domain: str
    shape_yx: tuple[int, int]
    n2v2: bool
    bytes: int
    sha256: str
    rdf_bytes: int
    rdf_sha256: str
    input_sha256: str
    output_sha256: str
    input_mean: float
    input_std: float
    output_mean: float
    output_std: float
    citations: tuple[str, ...]
    publisher: str = "CAREamics authors, Human Technopole"
    version: str = "0.3.2"
    terms: str = "BSD-3-Clause"
    units: str = "Estimated intensity in the input's recorded units, without clipping"

    def _source(self, name: str) -> str:
        base = "https://hypha.aicell.io/bioimage-io/artifacts"
        return f"{base}/{self.artifact_id}/files/{name}?version=v1"

    @property
    def url(self) -> str:
        return self._source("weights.pth")

    @property
    def rdf_url(self) -> str:
        return self._source("rdf.yaml")

    @property
    def input_url(self) -> str:
        return self._source("inputs.npy")

    @property
    def output_url(self) -> str:
        return self._source("outputs.npy")

    @property
    def test_bytes(self) -> int:
        # Both NPYs in each release have 128-byte headers and one float32 BCYX plane.
        return 128 + 4 * self.shape_yx[0] * self.shape_yx[1]

    @property
    def constraints(self) -> str:
        return (
            f"Single finite scalar YX uint8, uint16 or float32 plane in model intensity units. "
            f"Published YX {self.shape_yx}. Loci field extension {MIN_SIDE}–{MAX_SIDE} per axis, "
            f"at most {MAX_PIXELS} pixels. Preserve the original and compare on the same scale."
        )

    @property
    def processing(self) -> str:
        variant = "max-blur pool, deep skip only" if self.n2v2 else "max pool, both skips"
        return (
            f"BCYX 1×1, (input - {self.input_mean}) / ({self.input_std} + {EPSILON}), "
            f"float32 CPU depth-2 U-Net, {variant}, bilinear upsampling, linear head, "
            f"(prediction - ({self.output_mean})) / ({self.output_std} + {EPSILON}). "
            f"Float32 YX, full axes up to {CORE + 2 * HALO} px, otherwise "
            f"{CORE} px cores with {HALO} px context, no blending. "
            "Field mode reflects bottom and right to multiples of four before cropping."
        )


_SEM_DOMAIN = "Scanning electron microscopy, Buchholz et al. SEM example acquisition"
_SEM_INPUT = "889f8bbdd258b300276e63bf676e07436830a2117400688fd255dbc2328e5bef"

_MODELS = (
    Restorer(
        profile_id="n2v2-sem-torch",
        artifact_id="wild-rhino",
        name="SEM_n2v2",
        domain=_SEM_DOMAIN,
        shape_yx=(256, 256),
        n2v2=True,
        bytes=1_327_179,
        sha256="5daa0ad850701f8123645906d7a19f763debdaadb613155511bf69fdd82320ae",
        rdf_bytes=3535,
        rdf_sha256="f7ce031edffe62bed77d44618b3008e0d751add3a2a6fd911b4ad100aa7955f8",
        input_sha256=_SEM_INPUT,
        output_sha256="62d7db00da53b099db5cb9be8e5aa411ca3f00d3bce9cdf81e3cc973a3778138",
        input_mean=39210.71484375,
        input_std=18725.439094219335,
        output_mean=-2.093981062038787,
        output_std=5.2403287095964724e-05,
        citations=(N2V, N2V2, SEM),
    ),
    Restorer(
        profile_id="n2v-sem-torch",
        artifact_id="humorous-fox",
        name="SEM_n2v",
        domain=_SEM_DOMAIN,
        shape_yx=(256, 256),
        n2v2=False,
        bytes=1_364_043,
        sha256="ad866a1d83747aa841eba0b0adaf6a937da496cf862d3cfdd192f3d383688b29",
        rdf_bytes=3216,
        rdf_sha256="188253f5de1b3f7e46f31905e71abce69b1c236982171381dd8b8d49230492c8",
        input_sha256=_SEM_INPUT,
        output_sha256="d94964d8d1f731554e5194c5712339618e4fbc411dd4e89aac4f54ac5f795f7b",
        input_mean=39282.9453125,
        input_std=18714.581073582434,
        output_mean=-2.0990555522427847,
        output_std=5.2434271171486124e-05,
        citations=(N2V, SEM),
    ),
    Restorer(
        profile_id="n2v-hagen-torch",
        artifact_id="dazzling-spider",
        name="Hagen_N2V",
        domain="Laser-scanning confocal fluorescence, bovine pulmonary artery endothelial actin",
        shape_yx=(256, 256),
        n2v2=False,
        bytes=1_364_043,
        sha256="263fbaa122240d538f288f4d1125c9a4260d00151ad23f465c4deb1b8913458f",
        rdf_bytes=3251,
        rdf_sha256="8576ff40a72cee09eec2aa190af5a900c5595ad389eb79184782471d483fba75",
        input_sha256="f628017e8cc63f3a75bb4dea53cf8af9b4c3f5ad2a611e6fc7e670f7f9d1789f",
        output_sha256="9fe7910f391219395d8ff83fde4c7263b4de1662e84fad705b6b18c334b1e387",
        input_mean=1765.3782958984375,
        input_std=1391.9791777338453,
        output_mean=-1.2682505046549897,
        output_std=0.0007174015503088253,
        citations=(N2V, "https://doi.org/10.5281/zenodo.10925855"),
    ),
    Restorer(
        profile_id="n2v-mouse-nuclei-torch",
        artifact_id="jolly-ox",
        name="MouseNuclei_N2V",
        domain="Mouse skull nuclei, DenoiSeg n20 benchmark with added noise",
        shape_yx=(128, 128),
        n2v2=False,
        bytes=1_364_043,
        sha256="bc5673a4c202e6b4e1f6b52a998f05159d1c72b8a10026792f42eb78c4ca10e9",
        rdf_bytes=3226,
        rdf_sha256="92f5e8966b769bcbfc9fa3f50a33d5a0b648f16be17693fa33a4559c2d7ec4a7",
        input_sha256="18e748ccde0eadc2b8fba14e2cb7adecfbc5cec0f2b2f26e8bab8938ed02baf4",
        output_sha256="0902802dd3b3ad5d5c5c993f452b4a55743d5a5a0c6c9f8ca0325f6648c7db07",
        input_mean=23.687191009521484,
        input_std=42.734581023644054,
        output_mean=-0.554286245186999,
        output_std=0.023399252269853094,
        citations=(N2V, "https://doi.org/10.5281/zenodo.5157008"),
    ),
    Restorer(
        profile_id="structn2v-convallaria-torch",
        artifact_id="shy-lobster",
        name="Convallaria_StructN2V",
        domain="Convallaria majalis fluorescence, horizontal structured noise, 11-pixel mask",
        shape_yx=(1024, 1024),
        n2v2=False,
        bytes=1_364_043,
        sha256="0009d1eee7f1ed8f7387b020d539626db40ebac190b621d94f47de54d4396369",
        rdf_bytes=3638,
        rdf_sha256="b8222eb5681ae883864e83382bc2f5451a54b385847b74f3f62daae4ea0368fd",
        input_sha256="f107951e7b7860117ff4f40501aee64acc15f6cdba7bf83876f7be31a7d50274",
        output_sha256="257b662e81f7fee5627cdb7914a13064b4668126f2119021f1647338b15c494a",
        input_mean=548.4512329101562,
        input_std=99.52068485256653,
        output_mean=-5.510926981779962,
        output_std=0.010047162263284996,
        citations=(N2V, STRUCT_N2V),
    ),
)
RESTORERS = MappingProxyType({model.profile_id: model for model in _MODELS})
