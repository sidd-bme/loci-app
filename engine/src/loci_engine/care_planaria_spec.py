"""Pinned CSBDeep Planaria model, native grid and Fiji preprocessing contract."""

import hashlib
import math

import numpy as np

from .quantitative import Geometry

MODEL_ID = "care-planaria-3d"
PUBLICATION_DOI = "10.1038/s41592-018-0216-7"
MODEL_SOURCE = "https://csbdeep.bioimagecomputing.com/model-planaria.zip"
MODEL_TERMS = "Publisher demonstration; checkpoint redistribution terms not stated"
MODEL_TERMS_SOURCE = "https://csbdeep.bioimagecomputing.com/scenarios/denoisingplanaria/"
DEMO_SOURCE = "https://csbdeep.bioimagecomputing.com/exemplary-image-data.zip"
DEMO_TIFF_SHA256 = "bca1e4ee9d084e84aeb7c003dbee32f5976c0819ef3238604dce0d09f3868070"
ARCHIVE_SIZE = 3_707_769
ARCHIVE_SHA256 = "429e400ad7da95c34a1c1d636d29a18094e400f3ab5321bbb07e5a04fd488b41"
MODEL_FILES = {
    "saved_model.pb": (
        79_668,
        "3148f381bff10407d6869cbfcb6e584037f35cf64edb709d224dc241faf2e999",
    ),
    "variables/variables.index": (
        1_065,
        "3294f34339ba5d518104d10cda6ef4072aa0866402c15b0b3af3282096637dcb",
    ),
    "variables/variables.data-00000-of-00001": (
        3_987_208,
        "6490cc17f5536f47cde81a82b48b45ed336440ad0142172f2bbc2e254537de06",
    ),
}
SHAPE_ZYX = (24, 96, 96)
CROP_ZYX = ((8, 32), (464, 560), (464, 560))
RAW_SHA256 = "025f90a2e66db17d93433a7189caae9d7f1a96ba440f7a84faed59a6ea852087"
NORMALIZATION_PERCENTILES = (3, 99.8)
NORMALIZATION_WINDOW = (431.0, 832.0)


# CSBDeep_fiji 00aeb1298d5650bcfe3c00f4d2451cad79d51038, NetPlanaria.java.
# The command configures a block multiple of 8. The local single-tile execution
# budget keeps the number of voxels within the original 24 × 96 × 96 pilot.
BLOCK_MULTIPLE = 8
MAX_SIDE = 128
MAX_VOXELS = math.prod(SHAPE_ZYX)


def require_block_shape(shape_zyx):
    if (
        not isinstance(shape_zyx, (tuple, list))
        or len(shape_zyx) != 3
        or any(type(n) is not int for n in shape_zyx)
        or any(n < BLOCK_MULTIPLE or n > MAX_SIDE or n % BLOCK_MULTIPLE for n in shape_zyx)
        or math.prod(shape_zyx) > MAX_VOXELS
    ):
        raise ValueError("Select 8–128 voxels per ZYX axis in multiples of 8, up to 221184 voxels.")


def require_volume(volume):
    """Snapshot a bounded raw scalar block in native ZYX order, including non-contiguous ROIs."""
    if (
        not isinstance(volume, np.ndarray)
        or np.ma.isMaskedArray(volume)
        or volume.dtype.kind != "u"
        or volume.dtype.itemsize != 2
    ):
        raise ValueError("CARE requires a scalar uint16 ZYX Planaria nuclear volume.")
    require_block_shape(volume.shape)
    return np.frombuffer(volume.astype("<u2", copy=False).tobytes(order="C"), "<u2").reshape(
        volume.shape
    )


def require_demo_volume(volume):
    """Retain the original demonstration's exact input and output contract."""
    if (
        not isinstance(volume, np.ndarray)
        or volume.shape != SHAPE_ZYX
        or volume.dtype != np.dtype("uint16")
    ):
        raise ValueError("CARE requires the pinned scalar uint16 Planaria demonstration crop.")
    frozen = require_volume(volume)
    if hashlib.sha256(frozen).hexdigest() != RAW_SHA256:
        raise ValueError("The voxel values differ from the pinned Planaria demonstration crop.")
    return frozen


def region_grid(shape, source_shape, origin, geometry):
    for triple, minimum in ((source_shape, 1), (origin, 0)):
        if (
            not isinstance(triple, (list, tuple))
            or len(triple) != 3
            or any(type(i) is not int or not minimum <= i <= 2**31 - 1 for i in triple)
        ):
            raise ValueError("CARE needs source dimensions and a nonnegative native ZYX origin.")
    if any(
        begin + size > limit for begin, size, limit in zip(origin, shape, source_shape, strict=True)
    ):
        raise ValueError("The CARE analysis region extends outside the native source.")
    if geometry is None:
        geometry = Geometry.diagonal((1, 1, 1), "pixel")
    if not isinstance(geometry, Geometry) or geometry.axes != "ZYX":
        raise ValueError(
            "CARE needs the original ZYX source geometry or explicitly unknown spacing."
        )
    # Validate and snapshot the full affine as JSON-safe native floats.
    geometry = Geometry(
        geometry.axes,
        tuple(tuple(float(v) for v in row) for row in geometry.affine),
        geometry.unit,
        geometry.frame,
    )
    return {
        "axes": "ZYX",
        "shape_zyx": list(shape),
        "source_shape_zyx": list(source_shape),
        "crop_zyx_half_open": [
            [begin, begin + size] for begin, size in zip(origin, shape, strict=True)
        ],
        "source_geometry": geometry.to_dict(),
        "output_geometry": geometry.cropped(tuple(origin)).to_dict(),
        "scalar_channels": 1,
        "resampled": False,
    }


def normalize_region(volume):
    """Rounded float32 percentile ranks and lower-only clamp of the original Fiji command."""
    normalized = volume.astype(np.float32)
    ranks = np.floor(
        np.float32(normalized.size - 1)
        * np.array(NORMALIZATION_PERCENTILES, np.float32)
        / np.float32(100)
        + np.float32(0.5)
    ).astype(np.intp)
    low, high = np.partition(normalized.ravel(), ranks)[ranks]
    # Fiji uses a unit factor when both percentile ranks select the same detector value.
    factor = np.float32(1) if high == low else np.float32(1) / (high - low)
    np.subtract(normalized, low, out=normalized)
    np.multiply(normalized, factor, out=normalized)
    np.maximum(normalized, np.float32(0), out=normalized)
    return normalized, (float(low), float(high))


def normalize_demo(volume):
    normalized, window = normalize_region(volume)
    if window != NORMALIZATION_WINDOW:
        raise ValueError("Unexpected CARE demo percentile window.")
    return normalized
