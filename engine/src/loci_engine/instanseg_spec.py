"""Pinned model identity, bounds and receipt contract for InstanSeg fluorescence.

All inspection helpers in this module are offline and data-only: they never
import PyTorch, load weights, perform network access, or expose local paths.

Preprocessing and physical pixel-size resampling parameters match the official
BioImage.IO descriptor (``rdf.yaml``) in ``fluorescence_nuclei_and_cells.zip``
(release ``instanseg_models_v0.1.1``, Apache-2.0) and upstream InstanSeg commit
``414fbc9e8039c1d049cc27871d66409084ded21c``.
"""

from __future__ import annotations

import importlib.metadata
import math
import os
import re
from collections.abc import Mapping
from types import MappingProxyType
from typing import Any

import numpy as np

from . import cpu_torch
from .research_project import canonical_json

MODEL_ID = "instanseg-fluorescence"
ARTIFACT_ID = "fluorescence_nuclei_and_cells"
MODEL_RELEASE_TAG = "instanseg_models_v0.1.1"
MODEL_RELEASE_VERSION = "0.1.1"
MODEL_ORIGIN_ID = "1827669"
MODEL_VERSION = f"{ARTIFACT_ID} {MODEL_RELEASE_VERSION} · model {MODEL_ORIGIN_ID}"
MODEL_SOURCE_URL = "https://github.com/instanseg/instanseg/releases/tag/instanseg_models_v0.1.1"
MODEL_ARCHIVE_URL = (
    "https://github.com/instanseg/instanseg/releases/download/"
    "instanseg_models_v0.1.1/fluorescence_nuclei_and_cells.zip"
)
MODEL_LICENSE = "Apache-2.0"
MODEL_LICENSE_URL = (
    "https://github.com/instanseg/instanseg/blob/414fbc9e8039c1d049cc27871d66409084ded21c/LICENSE"
)
TRAINING_DATA_LINEAGE = "CPDMI 2023 (CC BY 4.0, DOI 10.1038/s41597-023-02108-z)"
PUBLICATION_DOI = "10.1101/2024.09.04.611150"
PUBLICATION_STATUS = "bioRxiv preprint (not peer-reviewed)"
UPSTREAM_REFERENCE_COMMIT = "414fbc9e8039c1d049cc27871d66409084ded21c"

ARCHIVE_NAME = "fluorescence_nuclei_and_cells.zip"
STORE_DIRNAME = "instanseg-fluorescence-0.1.1"
ARCHIVE_SIZE = 19_173_946
ARCHIVE_SHA256 = "d5289ce1c74bc33e72b60551782210a3842d23c820dee86103c9a4fae5f0526e"
WEIGHTS_MEMBER = "instanseg.pt"
WEIGHTS_SIZE = 20_850_400
WEIGHTS_SHA256 = "636833d26b5afcc03bde1357b3e669cf015e91dd1edda863aa51c19eee986562"

ARCHIVE_MEMBERS: Mapping[str, tuple[int, str]] = MappingProxyType(
    {
        "instanseg.pt": (
            WEIGHTS_SIZE,
            WEIGHTS_SHA256,
        ),
        "rdf.yaml": (
            2_685,
            "d2b741585fb88cda1bfb552f2829cbdeeed1e814638ea45bbb111bfd6a326281",
        ),
        "fluorescence_nuclei_and_cells_README.md": (
            1_083,
            "4e75c20db5d273d8849dc5a9793e509c00adb098905b9145d3a865b9951a2f21",
        ),
        "test-input.npy": (
            524_416,
            "2c65ea28d752e79281f530ef5292b06fb221e9b314908d7e9092efaba02168ff",
        ),
        "test-output_instance_segmentation.npy": (
            524_416,
            "c723b2b160a1803dbe1933757334416ae8c0b29e561175a145d27669bd9f2924",
        ),
        "cover.png": (
            91_572,
            "5516689c2e8e403d7ea7f7ac4f694ee6019905ff91f5ade55bcade10dae8f8c5",
        ),
        "instanseg_preprocess.ijm": (
            799,
            "53376aec6738fb19eab1ace9308c383ee04e46af2a3acf7e70b5862919dca86c",
        ),
        "instanseg_postprocess.ijm": (
            2_293,
            "0886f52737326dba0c6d53528909d746e75e0dce7a0cb41e855a648f8133ba88",
        ),
    }
)

# Frozen engine locked runtime versions (see engine/uv.lock).
REQUIRED_RUNTIME_VERSIONS: Mapping[str, str] = MappingProxyType(
    {
        "torch": cpu_torch.BASE[0],
        "torchvision": cpu_torch.BASE[1],
        "numpy": "2.4.6",
    }
)
EXPECTED_TORCH_GIT_VERSION = "cf30153c4c131c8164ee7798e5022d810682e2cb"
TORCHSCRIPT_EXPORT_PYTORCH_VERSION = "2.0.0"

# Model reference grid and bounded single-pass CPU execution limits.
MODEL_REFERENCE_PIXEL_SIZE_UM = 0.5
RESCALE_TOLERANCE_RTOL = 0.01
MIN_ACQUISITION_PIXEL_SIZE_UM = 0.05
MAX_ACQUISITION_PIXEL_SIZE_UM = 5.0

MIN_CHANNELS = 1
MAX_CHANNELS = 32
MIN_SIDE = 32
MAX_SIDE = 1024
MAX_PIXELS = MAX_SIDE * MAX_SIDE
MAX_WORKING_PIXELS = MAX_SIDE * MAX_SIDE
MAX_INPUT_ELEMENTS = 8 * MAX_PIXELS
MAX_EXACT_FLOAT32_LABEL = 1 << 24  # 16,777,216 (largest contiguous exact float32 integer)

PERCENTILE_LOW = 0.1
PERCENTILE_HIGH = 99.9
NORMALIZATION_EPS = 1e-6

MODEL_DEFAULT_ATTRIBUTES: Mapping[str, Any] = MappingProxyType(
    {
        "pixel_size": MODEL_REFERENCE_PIXEL_SIZE_UM,
        "cells_and_nuclei": True,
        "dim_coords": 2,
        "n_sigma": 2,
        "dim_seeds": 1,
        "default_mask_threshold": 0.53,
        "default_peak_distance": 5,
        "default_seed_threshold": 0.7,
        "default_overlap_threshold": 0.3,
        "default_fg_threshold": 0.5,
        "default_window_size": 32,
        "default_cleanup_fragments": True,
        "default_resolve_cell_and_nucleus": True,
    }
)

COMPARTMENT_NAMES = ("nuclei", "cells")
COMPARTMENT_NAMESPACES: Mapping[str, str] = MappingProxyType(
    {
        "nuclei": f"{MODEL_ID}:nuclei",
        "cells": f"{MODEL_ID}:cells",
    }
)
RECEIPT_SCHEMA = "loci.instanseg-fluorescence-native/v1"
SUPPORTED_DTYPES = (np.dtype(np.uint8), np.dtype(np.uint16), np.dtype(np.float32))
SUPPORTED_DTYPE_STRINGS = ("|u1", "<u2", "<f4")
_SHA256_RE = re.compile(r"[0-9a-f]{64}\Z")


def runtime_metadata_status() -> dict[str, Any]:
    """Inspect locked engine runtime versions via metadata only (never imports Torch)."""
    installed: dict[str, str | None] = {}
    for package in REQUIRED_RUNTIME_VERSIONS:
        try:
            installed[package] = importlib.metadata.version(package)
        except importlib.metadata.PackageNotFoundError:
            installed[package] = None
    unsafe_override = "TORCH_FORCE_NO_WEIGHTS_ONLY_LOAD" in os.environ
    required = dict(REQUIRED_RUNTIME_VERSIONS)
    exact = installed == required
    return {
        "required": required,
        "installed": installed,
        "exact": exact,
        "unsafe_override_present": unsafe_override,
        "ready": exact and not unsafe_override,
        "expected_torch_git_version": EXPECTED_TORCH_GIT_VERSION,
        "device": "cpu",
        "intra_op_threads": 1,
        "deterministic_algorithms": True,
    }


def instanseg_profile() -> dict[str, Any]:
    """Return a fresh, path-free specification for InstanSeg fluorescence 0.1.1."""
    return {
        "schema": "loci.instanseg-fluorescence-profile/v1",
        "model_id": MODEL_ID,
        "artifact_id": ARTIFACT_ID,
        "model_version": MODEL_VERSION,
        "release_tag": MODEL_RELEASE_TAG,
        "release_version": MODEL_RELEASE_VERSION,
        "model_origin_id": MODEL_ORIGIN_ID,
        "model_source": MODEL_SOURCE_URL,
        "model_archive_url": MODEL_ARCHIVE_URL,
        "upstream_reference_commit": UPSTREAM_REFERENCE_COMMIT,
        "rights": {
            "code_license": MODEL_LICENSE,
            "weights_license": MODEL_LICENSE,
            "license_url": MODEL_LICENSE_URL,
            "training_data_lineage": TRAINING_DATA_LINEAGE,
            "publication_doi": PUBLICATION_DOI,
            "publication_status": PUBLICATION_STATUS,
        },
        "archive": {
            "file_name": ARCHIVE_NAME,
            "bytes": ARCHIVE_SIZE,
            "sha256": ARCHIVE_SHA256,
            "weights_member": WEIGHTS_MEMBER,
            "weights_bytes": WEIGHTS_SIZE,
            "weights_sha256": WEIGHTS_SHA256,
            "torchscript_export_pytorch_version": TORCHSCRIPT_EXPORT_PYTORCH_VERSION,
        },
        "input": {
            "axes": "CYX",
            "dtypes": ["uint8", "uint16", "float32"],
            "min_channels": MIN_CHANNELS,
            "max_channels": MAX_CHANNELS,
            "min_shape_yx": [MIN_SIDE, MIN_SIDE],
            "max_shape_yx": [MAX_SIDE, MAX_SIDE],
            "max_pixels": MAX_PIXELS,
            "max_working_pixels": MAX_WORKING_PIXELS,
            "max_input_elements": MAX_INPUT_ELEMENTS,
            "model_reference_pixel_size_um": MODEL_REFERENCE_PIXEL_SIZE_UM,
            "acquisition_pixel_size_bounds_um": [
                MIN_ACQUISITION_PIXEL_SIZE_UM,
                MAX_ACQUISITION_PIXEL_SIZE_UM,
            ],
            "rescale_tolerance_rtol": RESCALE_TOLERANCE_RTOL,
            "stain_inference": "none",
        },
        "preprocessing": {
            "descriptor": "rdf.yaml scale_range",
            "dtype": "float32",
            "axes": ["y", "x"],
            "min_percentile": PERCENTILE_LOW,
            "max_percentile": PERCENTILE_HIGH,
            "eps": NORMALIZATION_EPS,
            "internal_torchscript_clamp": [-2.0, 3.0],
        },
        "outputs": {
            "axes": "YX",
            "dtype": "uint32",
            "compartments": [
                {
                    "compartment": "nuclei",
                    "output_channel": 0,
                    "id_namespace": COMPARTMENT_NAMESPACES["nuclei"],
                },
                {
                    "compartment": "cells",
                    "output_channel": 1,
                    "id_namespace": COMPARTMENT_NAMESPACES["cells"],
                },
            ],
            "cross_layer_id_equivalence": False,
        },
        "runtime": {
            "engine_bundled_pytorch": True,
            "required_versions": dict(REQUIRED_RUNTIME_VERSIONS),
            "expected_torch_git_version": EXPECTED_TORCH_GIT_VERSION,
            "device": "cpu",
            "intra_op_threads": 1,
            "deterministic_algorithms": True,
            "autocast": False,
        },
    }


def normalize_acquisition_pixel_size(
    acquisition_pixel_size_um: float | tuple[float, float] | list[float] | None,
) -> tuple[float, float] | None:
    """Validate optional native acquisition pixel size in micrometers (YX order)."""
    if acquisition_pixel_size_um is None:
        return None
    if isinstance(acquisition_pixel_size_um, bool):
        raise ValueError("Acquisition pixel size must be a positive finite number in micrometers.")
    if isinstance(acquisition_pixel_size_um, (int, float, np.integer, np.floating)):
        pair = (float(acquisition_pixel_size_um), float(acquisition_pixel_size_um))
    elif (
        isinstance(acquisition_pixel_size_um, (tuple, list))
        and len(acquisition_pixel_size_um) == 2
        and not any(isinstance(v, bool) for v in acquisition_pixel_size_um)
        and all(
            isinstance(v, (int, float, np.integer, np.floating)) for v in acquisition_pixel_size_um
        )
    ):
        pair = (float(acquisition_pixel_size_um[0]), float(acquisition_pixel_size_um[1]))
    else:
        raise ValueError(
            "Acquisition pixel size must be None, a positive micrometer scalar, "
            "or a (y_um, x_um) pair."
        )
    for axis_value in pair:
        if (
            not math.isfinite(axis_value)
            or not MIN_ACQUISITION_PIXEL_SIZE_UM <= axis_value <= MAX_ACQUISITION_PIXEL_SIZE_UM
        ):
            raise ValueError(
                f"Acquisition pixel size must be finite and between "
                f"{MIN_ACQUISITION_PIXEL_SIZE_UM} and {MAX_ACQUISITION_PIXEL_SIZE_UM} µm/px."
            )
    return pair


def validate_instanseg_grid(
    shape_cyx: tuple[int, ...] | list[int],
    dtype: Any,
    *,
    acquisition_pixel_size_um: float | tuple[float, float] | list[float] | None = None,
) -> dict[str, Any]:
    """Validate an explicit CYX plane shape, sample dtype and physical scale plan.

    Distinguishes the model's 0.5 µm/px reference scale from the image's native
    acquisition scale. When ``acquisition_pixel_size_um`` is ``None``, no
    calibration is invented and no spatial resampling is performed.
    """
    if (
        not isinstance(shape_cyx, (tuple, list))
        or len(shape_cyx) != 3
        or any(isinstance(n, bool) or not isinstance(n, (int, np.integer)) for n in shape_cyx)
    ):
        raise ValueError("InstanSeg requires an explicit 3D CYX multichannel array.")
    channels, height, width = (int(shape_cyx[0]), int(shape_cyx[1]), int(shape_cyx[2]))
    if not MIN_CHANNELS <= channels <= MAX_CHANNELS:
        raise ValueError(
            f"InstanSeg requires between {MIN_CHANNELS} and {MAX_CHANNELS} registered channels."
        )
    if (
        not MIN_SIDE <= height <= MAX_SIDE
        or not MIN_SIDE <= width <= MAX_SIDE
        or height * width > MAX_PIXELS
        or channels * height * width > MAX_INPUT_ELEMENTS
    ):
        raise ValueError(
            f"InstanSeg requires a native YX plane between {MIN_SIDE} and {MAX_SIDE} pixels "
            "per side within the bounded element budget."
        )
    resolved_dtype = np.dtype(dtype)
    if resolved_dtype not in SUPPORTED_DTYPES:
        raise ValueError("InstanSeg accepts native uint8, uint16 or float32 fluorescence planes.")

    acq_yx = normalize_acquisition_pixel_size(acquisition_pixel_size_um)
    if acq_yx is None:
        return {
            "native_shape_cyx": [channels, height, width],
            "native_shape_yx": [height, width],
            "working_shape_yx": [height, width],
            "input_dtype": resolved_dtype.str,
            "model_reference_pixel_size_um": MODEL_REFERENCE_PIXEL_SIZE_UM,
            "acquisition_pixel_size_um": None,
            "acquisition_pixel_size_axes": None,
            "calibration_supplied": False,
            "scale_factor_yx": [1.0, 1.0],
            "resampled_for_inference": False,
            "input_resampling": "none",
            "label_resampling": "none",
            "scale_policy": "native-grid-uncalibrated-no-resampling",
        }

    scale_y = acq_yx[0] / MODEL_REFERENCE_PIXEL_SIZE_UM
    scale_x = acq_yx[1] / MODEL_REFERENCE_PIXEL_SIZE_UM
    matches_reference = math.isclose(
        scale_y, 1.0, rel_tol=RESCALE_TOLERANCE_RTOL, abs_tol=0.0
    ) and math.isclose(scale_x, 1.0, rel_tol=RESCALE_TOLERANCE_RTOL, abs_tol=0.0)
    if matches_reference:
        return {
            "native_shape_cyx": [channels, height, width],
            "native_shape_yx": [height, width],
            "working_shape_yx": [height, width],
            "input_dtype": resolved_dtype.str,
            "model_reference_pixel_size_um": MODEL_REFERENCE_PIXEL_SIZE_UM,
            "acquisition_pixel_size_um": [acq_yx[0], acq_yx[1]],
            "acquisition_pixel_size_axes": "YX",
            "calibration_supplied": True,
            "scale_factor_yx": [1.0, 1.0],
            "resampled_for_inference": False,
            "input_resampling": "none",
            "label_resampling": "none",
            "scale_policy": "calibrated-matches-model-reference-scale",
        }

    # Matches torch.nn.functional.interpolate(..., scale_factor=(sy, sx)) output size:
    # floor(size * scale_factor).
    working_h = int(math.floor(height * scale_y))
    working_w = int(math.floor(width * scale_x))
    if (
        not MIN_SIDE <= working_h <= MAX_SIDE
        or not MIN_SIDE <= working_w <= MAX_SIDE
        or working_h * working_w > MAX_WORKING_PIXELS
        or channels * working_h * working_w > MAX_INPUT_ELEMENTS
    ):
        raise ValueError(
            "Resampling the calibrated plane to the 0.5 µm/px model reference scale "
            f"produces a working grid ({working_h}x{working_w}) outside the bounded "
            f"{MIN_SIDE}–{MAX_SIDE} px working budget."
        )
    return {
        "native_shape_cyx": [channels, height, width],
        "native_shape_yx": [height, width],
        "working_shape_yx": [working_h, working_w],
        "input_dtype": resolved_dtype.str,
        "model_reference_pixel_size_um": MODEL_REFERENCE_PIXEL_SIZE_UM,
        "acquisition_pixel_size_um": [acq_yx[0], acq_yx[1]],
        "acquisition_pixel_size_axes": "YX",
        "calibration_supplied": True,
        "scale_factor_yx": [scale_y, scale_x],
        "resampled_for_inference": True,
        "input_resampling": "bilinear",
        "label_resampling": "nearest",
        "scale_policy": "calibrated-resampled-to-model-reference-scale",
    }


def _check_sha256(value: Any, name: str) -> str:
    if not isinstance(value, str) or not _SHA256_RE.fullmatch(value):
        raise ValueError(f"Invalid InstanSeg SHA-256 field: {name}")
    return value


def expected_parameters(
    grid: Mapping[str, Any],
    channel_percentile_windows: list[list[float]],
) -> dict[str, Any]:
    """Build the canonical parameter dictionary recorded in an InstanSeg receipt."""
    return {
        "input_axes": "CYX",
        "output_axes": "YX",
        "normalization": (
            "per-channel float32 0.1–99.9 percentiles over YX; "
            "eps=1e-6; unclipped before TorchScript [-2, 3] clamp"
        ),
        "percentile_bounds": [PERCENTILE_LOW, PERCENTILE_HIGH],
        "normalization_eps": NORMALIZATION_EPS,
        "channel_percentile_windows": channel_percentile_windows,
        "model_reference_pixel_size_um": MODEL_REFERENCE_PIXEL_SIZE_UM,
        "acquisition_pixel_size_um": grid["acquisition_pixel_size_um"],
        "acquisition_pixel_size_axes": grid["acquisition_pixel_size_axes"],
        "calibration_supplied": grid["calibration_supplied"],
        "scale_policy": grid["scale_policy"],
        "scale_factor_yx": grid["scale_factor_yx"],
        "resampled_for_inference": grid["resampled_for_inference"],
        "input_resampling": grid["input_resampling"],
        "label_resampling": grid["label_resampling"],
        "working_shape_yx": grid["working_shape_yx"],
        "target_segmentation": [1, 1],
        "model_defaults": dict(MODEL_DEFAULT_ATTRIBUTES),
        "device": "cpu",
        "intra_op_threads": 1,
        "deterministic_algorithms": True,
        "autocast": False,
        "stain_inference": "none",
    }


def _layer_summary(labels: np.ndarray, compartment: str) -> dict[str, Any]:
    if not isinstance(labels, np.ndarray) or labels.ndim != 2 or labels.dtype != np.dtype("<u4"):
        raise ValueError(f"InstanSeg {compartment} layer must be a 2D little-endian uint32 array.")
    contiguous = np.ascontiguousarray(labels, dtype="<u4")
    import hashlib

    digest = hashlib.sha256(memoryview(contiguous).cast("B")).hexdigest()
    nonzero = contiguous[contiguous > 0]
    unique_ids = np.unique(nonzero)
    return {
        "compartment": compartment,
        "output_channel": 0 if compartment == "nuclei" else 1,
        "id_namespace": COMPARTMENT_NAMESPACES[compartment],
        "axes": "YX",
        "shape_yx": [int(contiguous.shape[0]), int(contiguous.shape[1])],
        "dtype": "uint32",
        "sha256": digest,
        "instance_count": int(unique_ids.size),
        "foreground_pixels": int(nonzero.size),
        "min_instance_id": int(unique_ids[0]) if unique_ids.size else None,
        "max_instance_id": int(unique_ids[-1]) if unique_ids.size else None,
    }


def validate_receipt_metadata(
    receipt: Mapping[str, Any], *, shape_cyx: tuple[int, int, int] | list[int]
) -> None:
    """Validate the pinned inference identity before opening retained scientific arrays."""
    if not isinstance(receipt, Mapping):
        raise ValueError("InstanSeg receipt must be a mapping.")
    expected_keys = {
        "schema",
        "model_id",
        "artifact_id",
        "model_version",
        "model_source",
        "model_license",
        "training_data_lineage",
        "publication_doi",
        "archive_sha256",
        "archive_bytes",
        "weights_sha256",
        "weights_bytes",
        "archive_members_sha256",
        "runtime",
        "parameters",
        "shape_cyx",
        "shape_yx",
        "input_dtype",
        "input_planes_sha256",
        "compartments",
        "cross_layer_id_equivalence",
        "id_semantics",
        "adopted",
    }
    if set(receipt) != expected_keys:
        raise ValueError("Invalid InstanSeg inference receipt keys.")
    if (
        receipt["schema"] != RECEIPT_SCHEMA
        or receipt["model_id"] != MODEL_ID
        or receipt["artifact_id"] != ARTIFACT_ID
        or receipt["model_version"] != MODEL_VERSION
        or receipt["model_source"] != MODEL_SOURCE_URL
        or receipt["model_license"] != MODEL_LICENSE
        or receipt["training_data_lineage"] != TRAINING_DATA_LINEAGE
        or receipt["publication_doi"] != PUBLICATION_DOI
        or receipt["archive_sha256"] != ARCHIVE_SHA256
        or receipt["archive_bytes"] != ARCHIVE_SIZE
        or receipt["weights_sha256"] != WEIGHTS_SHA256
        or receipt["weights_bytes"] != WEIGHTS_SIZE
        or receipt["archive_members_sha256"]
        != {name: digest for name, (_, digest) in ARCHIVE_MEMBERS.items()}
        or receipt["cross_layer_id_equivalence"] is not False
        or not isinstance(receipt["id_semantics"], str)
        or not receipt["id_semantics"]
        or receipt["adopted"] is not False
    ):
        raise ValueError("InstanSeg model identity or compartment semantics mismatch.")

    _check_sha256(receipt["input_planes_sha256"], "input_planes_sha256")
    if receipt["input_dtype"] not in SUPPORTED_DTYPE_STRINGS:
        raise ValueError("Invalid InstanSeg input dtype in receipt.")
    if receipt["shape_cyx"] != [int(v) for v in shape_cyx]:
        raise ValueError("InstanSeg receipt CYX shape disagrees with input shape.")
    if receipt["shape_yx"] != [int(shape_cyx[1]), int(shape_cyx[2])]:
        raise ValueError("InstanSeg receipt YX shape disagrees with input spatial shape.")

    params = receipt["parameters"]
    if not isinstance(params, Mapping):
        raise ValueError("Invalid InstanSeg receipt parameters.")
    grid = validate_instanseg_grid(
        receipt["shape_cyx"],
        receipt["input_dtype"],
        acquisition_pixel_size_um=params.get("acquisition_pixel_size_um"),
    )
    windows = params.get("channel_percentile_windows")
    if (
        not isinstance(windows, list)
        or len(windows) != int(shape_cyx[0])
        or any(
            not isinstance(pair, list)
            or len(pair) != 2
            or any(type(v) not in (int, float) or not math.isfinite(v) for v in pair)
            or pair[0] > pair[1]
            for pair in windows
        )
    ):
        raise ValueError("Invalid InstanSeg channel percentile windows in receipt.")
    if canonical_json(dict(params)) != canonical_json(expected_parameters(grid, windows)):
        raise ValueError("InstanSeg receipt parameters do not match canonical backend settings.")

    runtime = receipt["runtime"]
    if (
        not isinstance(runtime, Mapping)
        or not any(
            runtime.get("versions") == cpu_torch.versions(REQUIRED_RUNTIME_VERSIONS, pair)
            for pair in cpu_torch.PAIRS
        )
        or runtime.get("torch_git_version") != EXPECTED_TORCH_GIT_VERSION
        or runtime.get("device") != "cpu"
        or runtime.get("intra_op_threads") != 1
        or runtime.get("deterministic_algorithms") is not True
        or runtime.get("autocast") is not False
        or not isinstance(runtime.get("python_version"), str)
        or not runtime["python_version"]
    ):
        raise ValueError("InstanSeg receipt runtime identity mismatch.")
    _check_sha256(runtime.get("torch_build_configuration_sha256"), "torch_build_configuration")

    compartments = receipt["compartments"]
    if not isinstance(compartments, Mapping) or set(compartments) != {"nuclei", "cells"}:
        raise ValueError("InstanSeg receipt must describe both nuclei and cells compartments.")


def validate_receipt(
    receipt: Mapping[str, Any],
    *,
    shape_cyx: tuple[int, int, int] | list[int],
    nuclei_labels: np.ndarray,
    cells_labels: np.ndarray,
) -> None:
    """Verify a native InstanSeg receipt's pinned identities and bindings to both label planes."""
    validate_receipt_metadata(receipt, shape_cyx=shape_cyx)
    compartments = receipt["compartments"]
    for name, arr in (("nuclei", nuclei_labels), ("cells", cells_labels)):
        if list(arr.shape) != receipt["shape_yx"]:
            raise ValueError(f"InstanSeg {name} shape disagrees with receipt native grid.")
        if canonical_json(dict(compartments[name])) != canonical_json(_layer_summary(arr, name)):
            raise ValueError(f"InstanSeg {name} compartment summary disagrees with label array.")
