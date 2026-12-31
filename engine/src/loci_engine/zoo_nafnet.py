"""Bounded offline CPU inference for the four BioImage.IO v0 NAFNet-GAN generators."""

from __future__ import annotations

import io
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from types import MappingProxyType

import numpy as np

from . import cpu_torch, zoo_nafnet_graph, zoo_restore

MIN_SIDE = STEP = 16
MAX_SIDE = 512
MAX_PIXELS = MAX_SIDE**2
FILENAME = "weights-torchscript.pt"
PUBLICATION = "https://doi.org/10.1109/ISBI61048.2026.11515733"


@dataclass(frozen=True, slots=True)
class NAFNet:
    profile_id: str
    artifact_id: str
    name: str
    domain: str
    bytes: int
    sha256: str
    rdf_bytes: int
    rdf_sha256: str
    shape_yx: tuple[int, int]
    input_sha256: str
    output_sha256: str
    version: str = "v0"
    terms: str = "CC-BY-NC-4.0"
    processing: str = (
        "Single scalar YX plane, 16–512 pixels per axis in steps of 16. "
        "Float32 BCYX on CPU, whole-plane min–max scaling with denominator floor 1e-6, "
        "36 NAF blocks with global channel attention, clip to [0, 1] and restore the "
        "input range. No tiling or resizing. The estimate can add or erase detail. "
        "Measure intensities on the source. The authors mark the package licence provisional."
    )

    def source(self, filename: str) -> str:
        base = "https://hypha.aicell.io/bioimage-io/artifacts"
        return f"{base}/{self.artifact_id}/files/{filename}?version={self.version}"

    @property
    def url(self) -> str:
        return self.source(FILENAME)

    @property
    def rdf_url(self) -> str:
        return self.source("rdf.yaml")

    @property
    def test_bytes(self) -> int:
        # A 128-byte NPY header and a single float32 BCYX plane.
        return 128 + 4 * self.shape_yx[0] * self.shape_yx[1]


_MODELS = (
    NAFNet(
        profile_id="nafnet-nuclei",
        artifact_id="diplomatic-orangutan",
        name="NAFNet-GAN Noisy Nuclei Microscopy Denoiser",
        domain="Widefield and confocal fluorescence microscopy of nuclei",
        bytes=29_754_022,
        sha256="beb83f1e761835567860cb9df678e944a53cfa600b612d7b7eb8ec28061044c8",
        rdf_bytes=3855,
        rdf_sha256="423786024c5b8cfac3ac76e0ee7506d24fccb2b3a2949b38e68dec54e1f0ef33",
        shape_yx=(256, 256),
        input_sha256="83e402bcd96f06abd5767122d2d60bba8053978fa7dc88d47b776ee5c6670a0e",
        output_sha256="13373184c9092260260b6a38827fbb9ea104cbd9ccf6a040f49e7ae4d0ee6382",
    ),
    NAFNet(
        profile_id="nafnet-planaria",
        artifact_id="determined-cricket",
        name="NAFNet-GAN Planaria Spinning-Disk Denoiser",
        domain="One spinning-disk fluorescence plane from CARE Schmidtea mediterranea stacks",
        bytes=29_754_086,
        sha256="18eb15a0209fb9c6a9d06e9ce9cb7d0f797955409f7418f63856239778dea1df",
        rdf_bytes=3920,
        rdf_sha256="1ab503678ff93693315d0548ae20825dd0d33ed31202a6986e4354d086d15a15",
        shape_yx=(64, 64),
        input_sha256="e102dee1a7776b4ef5b7f61009fcfe4b41676fc4d767df96bf46a93ae6f7ec20",
        output_sha256="d3b8b1b830290ebb2aae26fc2f158fcfa5bb73d517484cc0a2c530a146a2a4cf",
    ),
    NAFNet(
        profile_id="nafnet-poisson-gaussian",
        artifact_id="lucky-boar",
        name="NAFNet-GAN Poisson-Gaussian Microscopy Denoiser",
        domain="Confocal, two-photon and widefield fluorescence with Poisson-Gaussian noise",
        bytes=29_754_022,
        sha256="085befb2c2a9812a6b6225934cc267b9c0c588ba755059212d6923fabe5baba3",
        rdf_bytes=3839,
        rdf_sha256="833fb3b22e3daa02a5a33f00b52ef2de2e1bbb3379dbfc96ca195c038d6e4d4e",
        shape_yx=(512, 512),
        input_sha256="97d42d182d126d699b6e764d5efaca8af9e180087ea0152614a60b572ecc31ca",
        output_sha256="f1cb70e006c664524b0e59f673c1a3b98dd3379cad64501ef5cd1b55f7e875aa",
    ),
    NAFNet(
        profile_id="nafnet-tribolium",
        artifact_id="resourceful-sheep",
        name="NAFNet-GAN Tribolium Multiphoton Denoiser",
        domain="One multiphoton fluorescence plane from CARE Tribolium castaneum stacks",
        bytes=29_754_086,
        sha256="162978b88e5f8a84b2291722f896ded849974babaf448b311f169ec2bc7c646c",
        rdf_bytes=3854,
        rdf_sha256="7711b27c25a370dfcdbec970b526505c51aab8fd6432f9a93e4d652607634444",
        shape_yx=(64, 64),
        input_sha256="0d0fb11976ffb35a49a9542041bd140be28d8e09879ecae18a852763b84ecf25",
        output_sha256="d16072916c07a2443ee0f562ac5d1cc7bd1ff2002d4dff35062cd9b53ff7b039",
    ),
)
MODELS = MappingProxyType({model.profile_id: model for model in _MODELS})


def _snapshot(model: NAFNet, path: Path | bytes, cancel_check) -> bytes:
    if type(path) is bytes:
        return path
    if not isinstance(path, Path):
        raise ValueError("Provide an absolute local checkpoint Path or immutable bytes")
    from .pinned_checkpoint import PinnedCheckpoint, _local_path
    from .tissue_model_store import _directory

    selected = _local_path(path)
    pin = PinnedCheckpoint(model.profile_id, FILENAME, model.bytes, model.sha256)
    try:
        with _directory(selected.parent) as parent, io.BytesIO() as content:
            pin._stream(parent, selected.name, write=content.write, cancel_check=cancel_check)
            return content.getvalue()
    except InterruptedError:
        raise
    except OSError:
        raise ValueError("Unable to read a regular local NAFNet-GAN checkpoint") from None


def _plane(image: np.ndarray) -> np.ndarray:
    if (
        type(image) not in (np.ndarray, np.memmap)
        or image.ndim != 2
        or image.dtype not in (np.uint8, np.uint16, np.float32)
    ):
        raise ValueError("Choose one scalar YX uint8, uint16 or float32 plane")
    if any(side % STEP or not MIN_SIDE <= side <= MAX_SIDE for side in image.shape):
        raise ValueError("NAFNet-GAN requires 16–512 pixels on each axis in multiples of 16")
    plane = np.array(image, dtype=np.float32, order="C", copy=True)
    largest = float(np.finfo(np.float32).max)
    if not np.isfinite(plane).all() or float(plane.max()) - float(plane.min()) > largest:
        raise ValueError("NAFNet-GAN requires finite float32 intensities and range")
    return plane


def predict(
    model_id: str,
    path: Path | bytes,
    image_yx: np.ndarray,
    *,
    cancel_check: Callable[[], bool] | None = None,
) -> np.ndarray:
    """Return one float32 YX estimate. A crop defines its own normalization and context."""
    if type(model_id) is not str or model_id not in MODELS:
        raise ValueError("Select a supported NAFNet-GAN profile")
    model = MODELS[model_id]

    def check():
        zoo_restore._check(cancel_check)

    check()
    if np.__version__ != zoo_restore.NUMPY_VERSION:
        raise ValueError("Restoration requires the pinned NumPy runtime")
    # Share the restoration lock while setting the process-wide CPU thread count.
    if not zoo_restore._LOCK.acquire(blocking=False):
        raise ValueError("A restoration is already running in this worker")
    try:
        plane = _plane(image_yx)
        weights = zoo_nafnet_graph.read_state(model, _snapshot(model, path, cancel_check))
        check()
        try:
            import torch
        except (ImportError, OSError):
            raise ValueError("Restoration requires the pinned CPU PyTorch runtime") from None
        if (
            str(torch.__version__) != cpu_torch.local_pair()[0]
            or torch.version.git_version != zoo_restore.TORCH_GIT
        ):
            raise ValueError("Restoration requires the pinned CPU PyTorch runtime")
        previous = torch.get_num_threads()
        try:
            torch.set_num_threads(1)
            with torch.inference_mode(), torch.autocast("cpu", enabled=False):
                state = {name: torch.from_numpy(value) for name, value in weights.items()}
                field = torch.from_numpy(plane)[None, None]
                result = zoo_nafnet_graph.forward(torch, state, field, check)
                if (
                    result.shape != field.shape
                    or result.device.type != "cpu"
                    or result.dtype != torch.float32
                    or not torch.isfinite(result).all().item()
                ):
                    raise ValueError("Invalid NAFNet-GAN prediction on the native grid")
                check()
                return result[0, 0].numpy().copy()
        finally:
            torch.set_num_threads(previous)
    finally:
        zoo_restore._LOCK.release()
