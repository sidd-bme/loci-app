"""Identity and native-grid limits for the Betjes–Kok organoid position model."""

import math
import re

from . import cpu_torch

MODEL_ID = "organoidtracker-v3-nuclear-positions"
PUBLICATION_DOI = "10.1038/s41592-025-02845-6"
MODEL_DOI = "10.5281/zenodo.18479952"
MODEL_SOURCE = "https://zenodo.org/records/18479952/files/models_all.zip?download=1"
MODEL_TERMS = "CC-BY-4.0"
UPSTREAM_CODE_COMMIT = "3f64b0d0ba281c57c002830dcac4ec5b090f95e9"
ARCHIVE_MD5 = "c46ab6daae057209c20b844e2ab0c21b"
ARCHIVE_SIZE = 296_341_241
ARCHIVE_SHA256 = "000604534e8b987c2cb64170f653494061536e307f440c1817425f7a238ff1fd"
CHECKPOINT_MEMBER = "models_all/models_all/model_positions/model.keras"
CHECKPOINT_SIZE = 96_113_303
CHECKPOINT_SHA256 = "4f9848c2d34b8dc699ab26f2262ffc5140caae71e4053133bbcaeba056245c4f"
WEIGHTS_MEMBER = "model.weights.h5"
WEIGHTS_SIZE = 96_070_884

TORCH_VERSION = cpu_torch.BASE[0]
TORCH_GIT = "cf30153c4c131c8164ee7798e5022d810682e2cb"
CPU_RUNTIME = {
    "device": "cpu",
    "threads": 1,
    "torch_version": TORCH_VERSION,
    "torch_git": TORCH_GIT,
    "numpy_version": "2.4.6",
    "scikit_image_version": "0.26.0",
    "scipy_version": "1.18.1",
    "h5py_version": "3.16.0",
    "autocast": False,
}
MODEL_SPACING_ZYX_UM = (2.0, 0.32, 0.32)
TIME_OFFSETS = (0, 1)
MAX_SHAPE_ZYX = (64, 512, 512)
MAX_POINTS = 20_000
MAX_PATCH_SHAPE_ZYX = (32, 192, 192)
XY_PATCH_MULTIPLE = 32
PATCH_BUFFER_ZYX = (1, 32, 32)
INTENSITY_QUANTILES = (0.01, 1.0)
PEAK_THRESHOLD = 0.1
PEAK_MIN_DISTANCE = 6
MID_LAYERS = 5


def receipt_identity():
    return {
        "schema": "loci.organoid-nuclear-positions/v1",
        "model_id": MODEL_ID,
        "model_sha256": CHECKPOINT_SHA256,
        "model_doi": MODEL_DOI,
        "model_license": MODEL_TERMS,
        "publication_doi": PUBLICATION_DOI,
        "upstream_code_commit": UPSTREAM_CODE_COMMIT,
        "input_axes": "TZYX",
        "point_axes": "ZYX",
        "time_offsets": list(TIME_OFFSETS),
        "max_patch_shape_zyx": list(MAX_PATCH_SHAPE_ZYX),
        "patch_buffer_zyx": list(PATCH_BUFFER_ZYX),
        "intensity_quantiles": list(INTENSITY_QUANTILES),
        "threshold": PEAK_THRESHOLD,
        "peak_min_distance_px": PEAK_MIN_DISTANCE,
        "mid_layers": MID_LAYERS,
        **CPU_RUNTIME,
    }


def patch_shape_zyx(source_shape_zyx):
    """Upstream-compatible patches with up to 128 × 128 unbuffered XY voxels."""

    def xy_patch(size, maximum):
        return min(
            maximum,
            XY_PATCH_MULTIPLE * math.ceil(size / XY_PATCH_MULTIPLE) + 2 * PATCH_BUFFER_ZYX[1],
        )

    _, y, x = source_shape_zyx
    return (
        MAX_PATCH_SHAPE_ZYX[0],
        xy_patch(y, MAX_PATCH_SHAPE_ZYX[1]),
        xy_patch(x, MAX_PATCH_SHAPE_ZYX[2]),
    )


def _same_value(actual, expected):
    if type(actual) is not type(expected) or actual != expected:
        return False
    return type(expected) is not list or all(
        type(left) is type(right) for left, right in zip(actual, expected, strict=True)
    )


def validate_runtime_receipt(receipt, shape_zyx, dtype, voxel_size_zyx_um):
    """Verify a retained numerical receipt without loading the model or runtime."""
    import numpy as np

    pair = cpu_torch.receipt_pair(receipt.get("torch_version")) if type(receipt) is dict else None
    if pair is None:
        raise ValueError("Invalid OrganoidTracker CPU runtime identity.")
    expected = {
        **receipt_identity(),
        "torch_version": pair[0],
        "shape_zyx": list(shape_zyx),
        "patch_shape_zyx": list(patch_shape_zyx(shape_zyx)),
        "input_dtype": np.dtype(dtype).newbyteorder("<").str,
        "voxel_size_zyx_um": [float(value) for value in voxel_size_zyx_um],
    }
    keys = {*expected, "intensity_window_detector_values", "torch_build_sha256", "python"}
    if receipt.keys() != keys or any(
        not _same_value(receipt[key], value) for key, value in expected.items()
    ):
        raise ValueError(
            "OrganoidTracker model, runtime or input geometry differs from its receipt."
        )
    levels = receipt["intensity_window_detector_values"]
    if (
        type(levels) is not list
        or len(levels) != 2
        or any(type(v) is not float or not math.isfinite(v) for v in levels)
        or not 0 < levels[1] - levels[0] < math.inf
        or type(receipt["torch_build_sha256"]) is not str
        or re.fullmatch(r"[0-9a-f]{64}", receipt["torch_build_sha256"]) is None
        or type(receipt["python"]) is not str
        or re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", receipt["python"]) is None
    ):
        raise ValueError("OrganoidTracker intensity window or runtime identity is invalid.")
