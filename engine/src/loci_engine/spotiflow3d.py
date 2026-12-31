"""Registered single-block Spotiflow 3D inference. No filesystem or network access.

Dominguez Mantes et al. (2025), doi:10.1038/s41592-025-02662-x, Methods,
equation 8 and gridded prediction. See docs/design/SPOTIFLOW3D.md for the
release pins and the grid-origin correction relative to Spotiflow 0.6.5.
"""

from __future__ import annotations

import hashlib
import math
from dataclasses import dataclass
from types import MappingProxyType

import numpy as np
from scipy import ndimage as ndi

from .quantitative import Geometry, validate_array
from .research_native_volume import SELECTION, selection_shape_zyx, spacing_zyx_um

_RELEASES = "https://github.com/weigertlab/spotiflow-models/releases"
MIN_SHAPE = (2, 32, 32)
MAX_SHAPE = (128, 256, 256)
MAX_PADDED_VOXELS = 2**21
MAX_POINTS = 4096
DTYPES = ("uint8", "uint16", "float32")
_FRACTIONAL = ("z", "y", "x")
_NEAREST = ("z_index", "y_px", "x_px")


@dataclass(frozen=True, slots=True)
class Model:
    profile_id: str
    artifact_id: str
    name: str
    domain: str
    reference_spacing_um: tuple[float, float, float]
    bytes: int
    sha256: str
    best_sha256: str
    threshold: float
    version: str = "0.6.0"
    terms: str = "BSD-3-Clause"
    doi: str = "10.1038/s41592-025-02662-x"
    dtypes: tuple[str, ...] = DTYPES

    @property
    def url(self):
        return f"{_RELEASES}/download/{self.version}/{self.artifact_id}.zip"

    @property
    def rdf_url(self):
        return f"{_RELEASES}/tag/{self.version}"

    @property
    def processing(self):
        return (
            f"Native ZYX, reference {self.reference_spacing_um} µm. No resampling. "
            "Float32 1st–99.8th percentile normalization without clipping, reflect to "
            "multiples of 32. CPU U-Net, stride 2, 26-neighbor grid maxima strictly "
            f"above {self.threshold}, inverse stereographic offsets and padding correction. "
            "Raw intensity at nearest voxel, ties to higher index. Scores are uncalibrated."
        )


MODELS = MappingProxyType(
    {
        spec.profile_id: spec
        for spec in (
            Model(
                "spotiflow-synth-3d",
                "synth_3d",
                "Spotiflow synthetic 3D",
                "Simulated fluorescence spots with aberrations and Z artifacts",
                (0.2, 0.2, 0.2),
                263_107_693,
                "2468125c8c1a8bb6f6364f439d50ff08e24a15e6fa4c0c2cf43b26667393038b",
                "846d1ef438f872d50f160ad6cfb8be5b99f3f837600c52843a1391ca4eae7d4c",
                0.3,
            ),
            Model(
                "spotiflow-smfish-3d",
                "smfish_3d",
                "Spotiflow smFISH 3D",
                "Fluorescence spots in Platynereis dumerilii smFISH volumes",
                (0.48, 0.13, 0.13),
                263_106_200,
                "a6c79f767eaddff7e4c85ba370b370ffdb752829ea0a06d7ca71e5556b554775",
                "1fdfd62c89a007094870782c27da163052ed72952a72d29f12e6730514d3ad6d",
                0.4,
            ),
        )
    }
)


def validate_shape(shape_zyx):
    """Bound actual compute including the network's reflected margins."""
    if (
        not isinstance(shape_zyx, (tuple, list))
        or len(shape_zyx) != 3
        or any(
            type(s) is not int or not lo <= s <= hi
            for s, lo, hi in zip(shape_zyx, MIN_SHAPE, MAX_SHAPE, strict=True)
        )
    ):
        raise ValueError("Spotiflow 3D requires 2–128 Z planes and 32–256 pixels per XY side.")
    padded = tuple((s + 31) // 32 * 32 for s in shape_zyx)
    if math.prod(padded) > MAX_PADDED_VOXELS:
        raise ValueError("Choose a smaller stack. Spotiflow 3D exceeds 2,097,152 padded voxels.")
    return padded


def grid(shape_zyx):
    """Describe the exact transformation from the cropped score grid to input ZYX."""
    padded = validate_shape(shape_zyx)
    native = tuple(shape_zyx)
    before = [(p - n + 1) // 2 for p, n in zip(padded, native, strict=True)]
    out = [s // 2 for s in native]
    crop = [(p // 2 - s + 1) // 2 for p, s in zip(padded, out, strict=True)]
    return {
        "padded_shape_zyx": list(padded),
        "pad_before_zyx": before,
        "score_shape_zyx": out,
        "crop_before_zyx": crop,
        "score_origin_zyx": [2 * c - b for c, b in zip(crop, before, strict=True)],
        "stride_zyx": [2, 2, 2],
        "resampled": False,
    }


def _image(image):
    if (
        not isinstance(image, np.ndarray)
        or np.ma.isMaskedArray(image)
        or image.dtype.name not in DTYPES
    ):
        raise ValueError("Select one finite ZYX uint8, uint16 or float32 stack.")
    validate_shape(image.shape)
    return validate_array(image)


def _normalize(image, transform):
    field = image.astype(np.float32, order="C", copy=True)
    low, high = np.percentile(field, [1, 99.8]).astype(np.float32)
    if low == high and field.min() != field.max():
        raise ValueError("No usable 1st–99.8th percentile contrast in this nonconstant stack.")
    with np.errstate(over="ignore", invalid="ignore"):
        field -= low
        field /= high - low + np.float32(1e-20)
    if not np.isfinite(field).all():
        raise ValueError("Non-finite Spotiflow 3D normalization.")
    pads = [
        (a, p - n - a)
        for n, p, a in zip(
            image.shape, transform["padded_shape_zyx"], transform["pad_before_zyx"], strict=True
        )
    ]
    return np.pad(field, pads, mode="reflect")


def _check(cancel_check):
    if cancel_check is not None and cancel_check():
        raise InterruptedError("Spotiflow 3D cancelled.")


def _fields(model, checkpoint, image, cancel_check):
    """Return the two dense, half-resolution fields. Import CPU Torch only after admission."""
    if (
        type(checkpoint) is not bytes
        or len(checkpoint) != model.bytes
        or hashlib.sha256(checkpoint).hexdigest() != model.sha256
    ):
        raise ValueError("Spotiflow 3D checkpoint differs from the selected release.")
    _check(cancel_check)
    transform = grid(image.shape)
    field = _normalize(image, transform)
    from .instanseg_backend import _EXECUTION_LOCK, _import_and_verify_runtime, _torch_cpu_execution

    if not _EXECUTION_LOCK.acquire(blocking=False):
        raise ValueError("The local CPU model worker is busy.")
    try:
        _check(cancel_check)
        torch, _ = _import_and_verify_runtime()
        with _torch_cpu_execution(torch):
            from .spotiflow3d_network import forward

            heat, flow = forward(model, checkpoint, field, lambda: _check(cancel_check))
    finally:
        _EXECUTION_LOCK.release()
    _check(cancel_check)
    crop = tuple(
        slice(start, start + n)
        for start, n in zip(transform["crop_before_zyx"], transform["score_shape_zyx"], strict=True)
    )
    return heat[crop], flow[crop]


def _point(image, zyx, probability, label):
    nearest = tuple(math.floor(coord + 0.5) for coord in zyx)
    return {
        "label": label,
        **dict(zip(_FRACTIONAL, zyx, strict=True)),
        **dict(zip(_NEAREST, nearest, strict=True)),
        "probability": probability,
        "raw": image[nearest].item(),
    }


def _decode(model, image, heat, flow):
    transform = grid(image.shape)
    shape = tuple(transform["score_shape_zyx"])
    if (
        heat.shape != shape
        or flow.shape != (*shape, 4)
        or heat.dtype != np.float32
        or flow.dtype != np.float32
        or not np.isfinite(heat).all()
        or not np.isfinite(flow).all()
        or heat.min() < 0
        or heat.max() > 1
        or np.abs(flow).max() > 1
    ):
        raise ValueError("Invalid Spotiflow 3D score or flow field.")
    # The upstream fast mode uses radius one on the half-resolution grid.
    # min_distance=1/2 cannot suppress distinct integer grid sites, including ties.
    maxima = heat == ndi.maximum_filter(heat, size=3, mode="nearest")
    if maxima.all():
        return []
    maxima &= heat > model.threshold
    if np.count_nonzero(maxima) > MAX_POINTS:
        raise ValueError("Too many Spotiflow 3D candidates. Select a smaller field.")
    peaks = np.argwhere(maxima)
    scores = heat[maxima]
    vectors = flow[maxima]
    if not np.allclose(np.linalg.norm(vectors, axis=1), 1, rtol=0, atol=1e-6):
        raise ValueError("Invalid Spotiflow 3D flow direction at a peak.")
    if np.any(vectors[:, 0] <= -1):
        raise ValueError("Undefined Spotiflow 3D stereographic offset at a peak.")
    # The release stores WZYX. Preserve radius-zero float32 weighting before
    # adding the integral grid site, as in Spotiflow 0.6.5.
    scale = 1 / (1 + vectors[:, :1] + np.float32(1e-20))
    offsets = vectors[:, 1:] * scale
    coords = peaks + (offsets * scores[:, None]) / scores[:, None]
    # Match the upstream crop, then undo the two separately rounded center
    # operations. Discard centers outside the acquired half-open voxel footprint.
    valid = ((coords >= 0) & (coords < shape)).all(axis=1)
    coords = 2 * coords + transform["score_origin_zyx"]
    valid &= (coords < np.array(image.shape) - 0.5).all(axis=1)
    ordered = sorted(
        (-float(score), center.tolist())
        for score, center in zip(scores[valid], coords[valid], strict=True)
    )
    return [_point(image, center, -negative, i) for i, (negative, center) in enumerate(ordered, 1)]


def _model(model_id):
    if not isinstance(model_id, str) or model_id not in MODELS:
        raise ValueError("Unknown Spotiflow 3D model.")
    return MODELS[model_id]


def predict(model_id: str, checkpoint: bytes, image_zyx: np.ndarray, *, cancel_check=None):
    """Local zero-based ZYX. The caller binds native geometry and selection at registration."""
    _check(cancel_check)
    model = _model(model_id)
    image = _image(image_zyx).copy(order="C")
    heat, flow = _fields(model, checkpoint, image, cancel_check)
    rows = _decode(model, image, heat, flow)
    _check(cancel_check)
    return rows


def _spacing(selection, geometry):
    if (
        not isinstance(selection, dict)
        or set(selection) != SELECTION
        or any(type(n) is not int or not 0 <= n <= 2**31 - 1 for n in selection.values())
        or selection["level"] != 0
        or not isinstance(geometry, Geometry)
    ):
        raise ValueError("Spotiflow 3D requires the exact calibrated native stack.")
    spacing = spacing_zyx_um(geometry, "Spotiflow 3D")
    if not all(math.isfinite(step) and step > 0 for step in spacing):
        raise ValueError("Invalid Spotiflow 3D spacing.")
    return spacing


def registration(model_id, selection, geometry: Geometry):
    """Preflight a source-verified block, retaining acquisition and reference sampling."""
    spec = _model(model_id)
    spacing = _spacing(selection, geometry)
    return {
        **grid(selection_shape_zyx(selection)),
        "spacing_zyx_um": list(spacing),
        "reference_spacing_zyx_um": list(spec.reference_spacing_um),
        "threshold": spec.threshold,
        "best_sha256": spec.best_sha256,
    }


def registered_rows(points, image_zyx, selection, geometry: Geometry):
    """Map local predictions to the source. Geometry is the selected block's affine.

    Fractional coordinates determine world positions. Only raw voxel readout and
    footprint lookup use the nearest indices. These rows require a model-specific
    result identity, never the integer LoG detector's replay schema.
    """
    image = _image(image_zyx)
    _spacing(selection, geometry)
    if selection_shape_zyx(selection) != image.shape:
        raise ValueError("Spotiflow 3D stack shape differs from the selection.")
    if type(points) is not list or len(points) > MAX_POINTS:
        raise ValueError("Invalid Spotiflow 3D point count.")
    result = []
    previous = None
    for label, row in enumerate(points, 1):
        if (
            not isinstance(row, dict)
            or any(type(row.get(key)) is not float for key in (*_FRACTIONAL, "probability"))
            or any(type(row.get(key)) is not int for key in (*_NEAREST, "label"))
            or type(row.get("raw")) not in (int, float)
        ):
            raise ValueError("Invalid Spotiflow 3D point.")
        center = [row[key] for key in _FRACTIONAL]
        score = row["probability"]
        order = (-score, *center)
        if (
            not 0 < score <= 1
            or any(not 0 <= v < n - 0.5 for v, n in zip(center, image.shape, strict=True))
            or (previous is not None and order < previous)
            or row != _point(image, center, score, label)
        ):
            raise ValueError("Spotiflow 3D point differs from the selected grid or raw intensity.")
        previous = order
        world = geometry.world(np.asarray([center]))[0]
        if not np.isfinite(world).all():
            raise ValueError("Invalid Spotiflow 3D world coordinates.")
        item = {**row, "response": score, "world_xyz": world.tolist()}
        for axis, index in zip(_FRACTIONAL, _NEAREST, strict=True):
            item[axis] += selection[axis]
            item[index] += selection[axis]
        result.append(item)
    return result
