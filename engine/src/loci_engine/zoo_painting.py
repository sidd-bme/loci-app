"""Private Cell Painting CNN V1 reader for raw, signed block6a_activation features.

The caller binds one native field, the original channel identities and the
ordered centroid revision. See docs/design/ZOO_PAINTING.md for the difference
between the training order and the release test fixture.
"""

from __future__ import annotations

import hashlib
from collections.abc import Callable
from dataclasses import dataclass

import numpy as np

CROP_SIZE = 128
MAX_SIDE = 4096
MAX_CELLS = 256
_RELEASE = "eb3ac970c5f527c7ffff2b3db9964e7361ba46b0"


@dataclass(frozen=True, slots=True)
class PaintingProfile:
    profile_id: str = "deepprofiler-cell-painting-v1"
    name: str = "DeepProfiler Cell Painting CNN V1"
    artifact_id: str = "zenodo.7114558"
    version: str = "1.0"
    filename: str = "Cell_Painting_CNN_v1.hdf5"
    bytes: int = 19_236_600
    sha256: str = "87b756f579336d606fd3d387b04bd2d422f9d410e5635a5d6b2cda7615833e73"
    url: str = "https://zenodo.org/api/records/7114558/files/Cell_Painting_CNN_v1.hdf5/content"
    rdf_url: str = "https://zenodo.org/records/7114558"
    terms: str = "CC-BY-4.0"
    dtypes: tuple[str, ...] = ("uint8", "uint16")
    channels: tuple[str, ...] = ("DNA", "RNA", "ER", "AGP", "Mito")
    layer: str = "block6a_activation"
    feature_count: int = 672
    domain: str = "Five registered Cell Painting channels and native nucleus centers in one field."
    processing: str = (
        "Bilinear 128 × 128 crops around supplied centers. Preserve neighbors, zero outside "
        "the field, min-max scale each crop channel. Raw signed block6a_activation features for "
        "morphology comparison only. Inspect edge crops, acquisition and batch effects."
    )


MODEL = PaintingProfile()


@dataclass(frozen=True, slots=True)
class PaintingFeatures:
    features: np.ndarray
    metadata: dict


def _snapshot(image_cyx, centers_yx, channels):
    if (
        type(channels) is not tuple
        or len(channels) != len(MODEL.channels)
        or any(type(c) is not str for c in channels)
        or channels != MODEL.channels
    ):
        raise ValueError("Declare Cell Painting channels in DNA, RNA, ER, AGP, Mito order.")
    if (
        type(image_cyx) not in (np.ndarray, np.memmap)
        or image_cyx.ndim != 3
        or image_cyx.shape[0] != len(MODEL.channels)
        or any(not CROP_SIZE <= side <= MAX_SIDE for side in image_cyx.shape[1:])
        or image_cyx.dtype.name not in MODEL.dtypes
    ):
        raise ValueError("Expected five native CYX uint8 or uint16 channels, sides 128–4096.")
    if (
        type(centers_yx) not in (np.ndarray, np.memmap)
        or centers_yx.ndim != 2
        or centers_yx.shape[1] != 2
        or not 1 <= len(centers_yx) <= MAX_CELLS
        or (centers_yx.dtype.kind not in "ui" and centers_yx.dtype.name != "float64")
    ):
        raise ValueError("Expected 1–256 integer or float64 centers in an N × 2 YX array.")
    centers = np.array(centers_yx, copy=True, order="C")
    # Validate before any potentially lossy conversion, including uint64 -> float64.
    for axis, size in enumerate(image_cyx.shape[1:]):
        values = centers[:, axis]
        if not np.isfinite(values).all() or values.min() < 0 or values.max() > size - 1:
            raise ValueError("Expected finite in-field nucleus centers in YX pixel coordinates.")
    field = np.array(image_cyx, copy=True, order="C")
    if any(plane.min() == plane.max() for plane in field):
        raise ValueError("Each Cell Painting channel must vary across the original field.")
    return field, centers.astype(np.float64, copy=False)


def _axis(center, size):
    # DeepProfiler boxes are float32 *before* division by the image length.
    # TF crop_and_resize maps normalized endpoints onto [0, length - 1].
    start, stop = np.array([center - 64, center + 64], dtype=np.float32) / np.float32(size)
    last = np.float32(size - 1)
    step = (stop - start) * last / np.float32(CROP_SIZE - 1)
    position = start * last + np.arange(CROP_SIZE, dtype=np.float32) * step
    outside = (position < 0) | (position > last)
    # Clamp only for safe indexing. Replace the entire out-of-field sample by zero.
    np.clip(position, 0, last, out=position)
    low = np.floor(position)
    return low.astype(np.intp), np.ceil(position).astype(np.intp), position - low, outside


def _crop(field, center_yx):
    """Release crop_and_resize semantics, no mask or image-level transforms."""
    y0, y1, dy, out_y = _axis(center_yx[0], field.shape[1])
    x0, x1, dx, out_x = _axis(center_yx[1], field.shape[2])

    def row(y):
        left = field[:, y[:, None], x0].astype(np.float32)
        right = field[:, y[:, None], x1].astype(np.float32)
        return left + (right - left) * dx

    top = row(y0)
    crop = top + (row(y1) - top) * dy[:, None]
    padding = out_y[:, None] | out_x
    crop[:, padding] = 0
    low = crop.min(axis=(1, 2), keepdims=True)
    high = crop.max(axis=(1, 2), keepdims=True)
    crop -= low
    crop /= high - low + np.float32(1e-7)
    return np.ascontiguousarray(crop), int(padding.sum())


def predict(
    content_bytes: bytes,
    image_cyx: np.ndarray,
    centers_yx: np.ndarray,
    *,
    channels: tuple[str, ...],
    cancel_check: Callable[[], bool | None] | None = None,
) -> PaintingFeatures:
    """Extract N × 672 float32 block6a_activation rows in exactly the supplied center order."""
    from . import instanseg_backend as runtime
    from . import zoo_painting_network as network

    def check():
        if cancel_check is not None and cancel_check():
            raise InterruptedError("Cell Painting feature extraction cancelled.")

    check()
    if (
        type(content_bytes) is not bytes
        or len(content_bytes) != MODEL.bytes
        or hashlib.sha256(content_bytes).hexdigest() != MODEL.sha256
    ):
        raise ValueError("Cell Painting CNN V1 requires the exact published size and SHA-256.")
    if not runtime._EXECUTION_LOCK.acquire(blocking=False):
        raise ValueError("The local CPU model worker is busy.")
    try:
        field, centers = _snapshot(image_cyx, centers_yx, channels)
        check()
        source_digest = hashlib.sha256(field).hexdigest()
        arrays = network.weights(content_bytes, check)
        check()
        torch, identity = runtime._import_and_verify_runtime()
        features = np.empty((len(centers), MODEL.feature_count), dtype=np.float32)
        padded_pixels = []
        with runtime._torch_cpu_execution(torch), torch.device("cpu"):
            state = {key: torch.from_numpy(array) for key, array in arrays.items()}
            for index, center in enumerate(centers):
                check()
                crop, padded = _crop(field, center)
                padded_pixels.append(padded)
                output = network.forward(torch, state, torch.from_numpy(crop)[None], check)
                check()
                if (
                    not isinstance(output, torch.Tensor)
                    or output.device.type != "cpu"
                    or output.dtype != torch.float32
                    or output.shape != (1, MODEL.feature_count, 4, 4)
                    or not torch.isfinite(output).all().item()
                ):
                    raise ValueError("Invalid DeepProfiler block6a_activation features.")
                # v0.5.1 takes two axis-1 means on NHWC, Y then X.
                yxc = output[0].permute(1, 2, 0).contiguous().numpy()
                with np.errstate(over="ignore", invalid="ignore"):
                    features[index] = yxc.mean(axis=0).mean(axis=0)
                if not np.isfinite(features[index]).all():
                    raise ValueError("Invalid pooled DeepProfiler features.")
    finally:
        runtime._EXECUTION_LOCK.release()
    check()
    result = np.frombuffer(features.tobytes(), dtype=np.float32).reshape(features.shape)
    metadata = {
        "axes": "CYX",
        "shape_cyx": list(field.shape),
        "source_dtype": field.dtype.str,
        "source_sha256": source_digest,
        "channels": list(channels),
        "centers_yx_float64_sha256": hashlib.sha256(centers).hexdigest(),
        "cell_count": len(centers),
        "sampling": "native field, normalized (center ± 64) / axis length, bilinear, outside zero",
        "crop_shape_yx": [CROP_SIZE, CROP_SIZE],
        "padded_pixels": padded_pixels,
        "normalization": "per crop and channel, (x - min) / (max - min + 1e-7)",
        "model": MODEL.profile_id,
        "model_sha256": MODEL.sha256,
        "model_version": MODEL.version,
        "model_source": MODEL.url,
        "model_terms": MODEL.terms,
        "implementation": "Loci native DeepProfiler Cell Painting CNN V1",
        "reference_release": "DeepProfiler v0.5.1",
        "reference_revision": _RELEASE,
        "runtime": identity,
        "layer": MODEL.layer,
        "feature_count": MODEL.feature_count,
        "pooling": "spatial mean over Y then X, float32",
        "features_dtype": result.dtype.str,
        "features_sha256": hashlib.sha256(result).hexdigest(),
    }
    return PaintingFeatures(result, metadata)
