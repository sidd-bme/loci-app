"""Native candidate soma labels on a declared Hu wholemount fluorescence plane.

The caller owns channel selection, calibration, source identity and persistence.
See docs/design/ZOO_ENTERIC.md for the training scale, replay and limits.
"""

from __future__ import annotations

import hashlib
import io
from collections.abc import Callable
from dataclasses import dataclass
from types import MappingProxyType
from zipfile import ZipFile

import numpy as np

from .zoo_enteric_network import RAYS, WEIGHT_BYTES, WEIGHT_SHA256, network

MIN_SIDE, MAX_SIDE = 128, 1024
MAX_PIXELS = MAX_SIDE**2
HU = "enteric-hu-v4-1"
CORE, HALO, STRIDE = 256, 96, 2
PROBABILITY, NMS, BORDER = 0.6110141482639674, 0.3, 2
MAX_PROPOSALS, MAX_RADIUS, MAX_BOX_PIXELS = 8192, 128, 8_388_608
SKIMAGE_VERSION = "0.26.0"


@dataclass(frozen=True, slots=True)
class Profile:
    profile_id: str = HU
    name: str = "GAT enteric neurons (Hu)"
    domain: str = "Candidate neuronal somata in Hu-labelled gut wholemount fluorescence"
    artifact_id: str = "zenodo-15314214-hu"
    version: str = "v4.1"
    terms: str = "BSD-3-Clause (model RDF), CC-BY-4.0 (Zenodo deposit)"
    url: str = "https://zenodo.org/api/records/15314214/files/2D_enteric_neuron.bioimage.io.model.zip/content"
    rdf_url: str = "https://zenodo.org/records/15314214"
    bytes: int = 92_479_474
    sha256: str = "fa89975f04605ac2bdfc99c6e287030b28d8aa8615dd0d73ae83624d0e64c9ef"
    member: str = "2D_enteric_neuron.bioimage.io.model/weights_best.h5"
    member_bytes: int = WEIGHT_BYTES
    member_sha256: str = WEIGHT_SHA256
    processing: str = (
        "Use one declared Hu plane at native scale. Training somata averaged 701 px² "
        "(mouse and rat 0.568 µm/px, human 0.9 µm/px). Entire field 1–99.8 percentile "
        "scaling, 96-ray StarDist, score > 0.6110141482639674 and overlap 0.3. "
        "Review splits, merges and cropped cells. No subtype assignment."
    )
    outputs: tuple[str, ...] = ("labels",)
    dtypes: tuple[str, ...] = ("uint8", "uint16", "float32")
    min_side: int = MIN_SIDE
    max_side: int = MAX_SIDE
    max_pixels: int = MAX_PIXELS
    spacing_um: None = None


MODELS = MappingProxyType({HU: Profile()})


def _weights(model, checkpoint):
    if (
        type(checkpoint) is not bytes
        or len(checkpoint) != model.bytes
        or hashlib.sha256(checkpoint).hexdigest() != model.sha256
    ):
        raise ValueError("GAT Hu requires the published archive size and SHA-256")
    with ZipFile(io.BytesIO(checkpoint)) as archive:
        member = archive.getinfo(model.member)
        if member.file_size != model.member_bytes:
            raise ValueError("Unexpected GAT Hu weight size")
        payload = archive.read(member)
    if (
        len(payload) != model.member_bytes
        or hashlib.sha256(payload).hexdigest() != model.member_sha256
    ):
        raise ValueError("GAT Hu weight SHA-256 mismatch")
    return payload


def _normalize(model, image):
    if (
        not isinstance(image, np.ndarray)
        or np.ma.isMaskedArray(image)
        or image.ndim != 2
        or not all(model.min_side <= n <= model.max_side for n in image.shape)
        or image.size > model.max_pixels
        or not image.dtype.isnative
        or image.dtype.name not in model.dtypes
    ):
        raise ValueError(
            "GAT Hu requires one uint8, uint16 or float32 YX plane, 128–1024 px per side"
        )
    raw = np.array(image, dtype=np.float32, order="C", copy=True)
    if not np.isfinite(raw).all():
        raise ValueError("GAT Hu requires finite intensities")
    # JDLL ScaleRange uses zero-based floor(N * fraction) order statistics.
    ranks = [int(raw.size * p) for p in (0.01, 0.998)]
    lo, hi = map(float, np.partition(raw.ravel(), ranks)[ranks])
    if hi <= lo:
        raise ValueError("No GAT Hu contrast between the 1st and 99.8th percentiles")
    with np.errstate(over="ignore"):
        scaled = ((raw.astype(np.float64) - lo) / (hi - lo + 1e-6)).astype(np.float32)
    if not np.isfinite(scaled).all():
        raise ValueError("GAT Hu normalization exceeds the float32 range")
    return scaled


def _axis(length):
    # As in JDLL, anchor the final core to the far edge. It owns any overlap.
    # Keep its own pooling phase, even when the start is odd.
    size = min(CORE, length // 16 * 16)
    starts = [*range(0, length - size, size), length - size]
    return size, [
        (start, end - start) for start, end in zip(starts, [*starts[1:], length], strict=True)
    ]


def _tiles(torch, image, forward, check):
    """Yield disjoint source extents and the local stride-two features that cover them."""
    h, rows = _axis(image.shape[0])
    w, cols = _axis(image.shape[1])
    padded = np.pad(image, HALO, mode="symmetric")
    border = HALO // STRIDE
    for y, height in rows:
        for x, width in cols:
            check()
            tile = padded[y : y + h + 2 * HALO, x : x + w + 2 * HALO]
            output = forward(torch.from_numpy(tile.copy())[None, None])
            expected = (1, 1 + RAYS, tile.shape[0] // STRIDE, tile.shape[1] // STRIDE)
            if (
                not isinstance(output, torch.Tensor)
                or output.device.type != "cpu"
                or output.dtype != torch.float32
                or output.shape != expected
                or not torch.isfinite(output).all().item()
                or output[0, 0].min().item() < 0
                or output[0, 0].max().item() > 1
            ):
                raise ValueError("Invalid GAT Hu network output")
            check()
            core = output[0, :, border:-border, border:-border].numpy()
            yield y, x, height, width, core[:, : (height + 1) // 2, : (width + 1) // 2]
            del output, core


def _instances(tiles, shape, check):
    """Collect high-scoring centres across the field before any overlap suppression."""
    from skimage.draw import polygon

    from . import zoo_histology_star as star

    if star.skimage.__version__ != SKIMAGE_VERSION or star.NMS != NMS:
        raise ValueError("GAT Hu requires the pinned StarDist polygon implementation")
    proposals = []
    count = 0
    for y, x, _, _, core in tiles:
        iy, ix = np.nonzero(core[0] > PROBABILITY)
        cy, cx = y + STRIDE * iy, x + STRIDE * ix
        inside = (
            (cy >= BORDER) & (cx >= BORDER) & (cy < shape[0] - BORDER) & (cx < shape[1] - BORDER)
        )
        count += int(inside.sum())
        if count > MAX_PROPOSALS:
            raise ValueError("Too many GAT Hu candidates, select a smaller field")
        if inside.any():
            proposals.append((cy[inside], cx[inside], core[:, iy[inside], ix[inside]]))
    check()
    labels = np.zeros(shape, dtype=np.uint32)
    if not proposals:
        return labels
    cy, cx, heads = (np.concatenate(parts, axis=-1) for parts in zip(*proposals, strict=True))
    order = np.lexsort((cx, cy, -heads[0]))
    radii = np.maximum(heads[1:, order].T, 1e-3)
    if radii.max() > MAX_RADIUS:
        raise ValueError("GAT Hu radius exceeds the supported field scale")
    angles = np.linspace(0, 2 * np.pi, RAYS, endpoint=False)
    directions = np.stack((np.sin(angles), np.cos(angles)))
    coords = (radii[:, None, :] * directions).astype(np.float32)
    coords += np.stack((cy[order], cx[order]), axis=1)[..., None]
    vertices = coords.astype(np.int32)
    if np.prod(np.ptp(vertices, axis=2), axis=1).sum() > MAX_BOX_PIXELS:
        raise ValueError("GAT Hu polygon budget exceeded, select a smaller field")
    # The existing global pixel-centre intersection/min-area calculation is
    # independent of tissue, ray count and stride. Draw strongest candidates last.
    kept = star._suppress(vertices, check)
    for index in reversed(range(len(kept))):
        if index % 32 == 0:
            check()
        rr, cc = polygon(*coords[kept[index]], shape=shape)
        labels[rr, cc] = index + 1
    return labels


def predict(
    model_id: str,
    checkpoint: bytes,
    image_yx: np.ndarray,
    *,
    cancel_check: Callable[[], bool | None] | None = None,
) -> dict[str, np.ndarray]:
    """Return uint32 labels on the source YX grid. Zero is background. IDs can have gaps."""

    def check():
        if cancel_check is not None and cancel_check():
            raise InterruptedError("GAT Hu prediction cancelled")

    check()
    if type(model_id) is not str or model_id not in MODELS:
        raise ValueError("Unknown enteric profile")
    from . import instanseg_backend as runtime

    model = MODELS[model_id]
    if not runtime._EXECUTION_LOCK.acquire(blocking=False):
        raise ValueError("The CPU model worker is busy")
    try:
        image = _normalize(model, image_yx)
        check()
        weights = _weights(model, checkpoint)
        check()
        torch, _ = runtime._import_and_verify_runtime()
        with runtime._torch_cpu_execution(torch), torch.device("cpu"):
            forward = network(torch, weights, check)
            labels = _instances(_tiles(torch, image, forward, check), image.shape, check)
    finally:
        runtime._EXECUTION_LOCK.release()
    check()
    return {"labels": labels}
