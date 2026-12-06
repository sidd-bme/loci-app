"""Independently verify the pinned InstanSeg fluorescence CPU backend against official tensors.

Compares BOTH predicted native YX label planes (nuclei and cells) AND raw per-object
measurements across BOTH raw fluorescence channels against:
1. Official deposited ``test-input.npy`` and ``test-output_instance_segmentation.npy`` inside
   ``fluorescence_nuclei_and_cells.zip`` (release ``instanseg_models_v0.1.1``).
2. The repository's Model Zoo quantitative TIFF fixtures
   (``source-crop.tif``, ``nuclei-labels.tif``, ``cells-labels.tif``).

No biological stains or unmeasured acquisition pixel calibration are invented.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import sys
import tempfile
import time
from pathlib import Path
from typing import Any
from zipfile import ZipFile

import numpy as np
import tifffile

REPO_ROOT = Path(__file__).resolve().parents[2]
ENGINE_SRC = REPO_ROOT / "engine" / "src"

ATLAS_DIR = REPO_ROOT / "desktop/src/renderer/model-zoo/examples/instanseg-fluorescence"
FLUORESCENCE_EXAMPLE_SHA256 = (
    "d0f254594fcd69e74909e24df47263495aff5f925dbf1219bd351e26c783be9f"
)
ATLAS_FILE_DIGESTS = {
    "source-crop.tif": "b8f6449b0ead621eac704493ad4bb1f3e7406df5726cde1868867ba228a0d610",
    "nuclei-labels.tif": "26a3485b586130144a0519494d553be8a549b93c508054314a14cb1408782610",
    "cells-labels.tif": "f23793cf3bc3f7e96eb71fa80535e2023471323308341f29b0f299f3019d379e",
}


def sha256_file(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def sha256_array(arr: np.ndarray) -> str:
    contiguous = np.ascontiguousarray(arr)
    return hashlib.sha256(memoryview(contiguous).cast("B")).hexdigest()


def independent_object_measurements(
    labels_yx: np.ndarray,
    raw_cyx: np.ndarray,
) -> list[dict[str, Any]]:
    """Independently compute per-object geometry and raw channel statistics in pixel units.

    Channels are keyed by positional index (``channel_0``, ``channel_1``, ...);
    no stain or fluorophore names are inferred.
    """
    if labels_yx.ndim != 2 or raw_cyx.ndim != 3 or raw_cyx.shape[1:] != labels_yx.shape:
        raise ValueError("Measurement arrays must share the exact native YX grid.")
    ids = np.unique(labels_yx[labels_yx > 0])
    rows: list[dict[str, Any]] = []
    for instance_id in ids.tolist():
        ys, xs = np.nonzero(labels_yx == instance_id)
        count = int(ys.size)
        channels: dict[str, dict[str, Any]] = {}
        for c in range(raw_cyx.shape[0]):
            vals = raw_cyx[c, ys, xs]
            exact_sum = int(vals.astype(np.uint64).sum()) if vals.dtype.kind == "u" else None
            vals_f64 = vals.astype(np.float64)
            total = float(exact_sum) if exact_sum is not None else float(vals_f64.sum())
            channels[f"channel_{c}"] = {
                "count": count,
                "sum": total,
                "sum_exact_int": exact_sum,
                "mean": total / count,
                "min": float(vals_f64.min()),
                "max": float(vals_f64.max()),
                "std_population": float(vals_f64.std(ddof=0)),
            }
        rows.append(
            {
                "label": int(instance_id),
                "pixel_count": count,
                "centroid_yx_px": [float(ys.mean()), float(xs.mean())],
                "bbox_yxyx_exclusive_px": [
                    int(ys.min()),
                    int(xs.min()),
                    int(ys.max()) + 1,
                    int(xs.max()) + 1,
                ],
                "channels": channels,
            }
        )
    return rows


def compare_measurement_tables(
    predicted_rows: list[dict[str, Any]],
    reference_rows: list[dict[str, Any]],
) -> dict[str, Any]:
    pred_ids = [r["label"] for r in predicted_rows]
    ref_ids = [r["label"] for r in reference_rows]
    id_mismatch = pred_ids != ref_ids
    mismatched_objects = 0
    max_centroid_abs_diff = 0.0
    max_mean_abs_diff = 0.0
    max_std_abs_diff = 0.0
    if not id_mismatch:
        for pred, ref in zip(predicted_rows, reference_rows, strict=True):
            obj_bad = (
                pred["pixel_count"] != ref["pixel_count"]
                or pred["bbox_yxyx_exclusive_px"] != ref["bbox_yxyx_exclusive_px"]
            )
            c_diff = max(
                abs(a - b)
                for a, b in zip(pred["centroid_yx_px"], ref["centroid_yx_px"], strict=True)
            )
            max_centroid_abs_diff = max(max_centroid_abs_diff, c_diff)
            if c_diff != 0.0:
                obj_bad = True
            for ch_key, ref_ch in ref["channels"].items():
                pred_ch = pred["channels"][ch_key]
                if (
                    pred_ch["count"] != ref_ch["count"]
                    or pred_ch["sum_exact_int"] != ref_ch["sum_exact_int"]
                    or pred_ch["min"] != ref_ch["min"]
                    or pred_ch["max"] != ref_ch["max"]
                ):
                    obj_bad = True
                m_diff = abs(pred_ch["mean"] - ref_ch["mean"])
                s_diff = abs(pred_ch["std_population"] - ref_ch["std_population"])
                max_mean_abs_diff = max(max_mean_abs_diff, m_diff)
                max_std_abs_diff = max(max_std_abs_diff, s_diff)
                if m_diff != 0.0 or s_diff != 0.0:
                    obj_bad = True
            if obj_bad:
                mismatched_objects += 1
    else:
        mismatched_objects = max(len(predicted_rows), len(reference_rows))

    total_pixels = sum(r["pixel_count"] for r in predicted_rows)
    channel_sums = {
        ch_key: sum(r["channels"][ch_key]["sum_exact_int"] for r in predicted_rows)
        for ch_key in (predicted_rows[0]["channels"] if predicted_rows else {})
    }
    return {
        "objects_predicted": len(predicted_rows),
        "objects_reference": len(reference_rows),
        "ids_match_exact": not id_mismatch,
        "instance_ids": pred_ids,
        "mismatched_objects": mismatched_objects,
        "total_foreground_pixels": total_pixels,
        "total_raw_channel_sums": channel_sums,
        "max_centroid_abs_diff_px": max_centroid_abs_diff,
        "max_mean_abs_diff": max_mean_abs_diff,
        "max_std_abs_diff": max_std_abs_diff,
    }


def verify(
    release_zip: Path,
    *,
    fluorescence_tif: Path | None = None,
    atlas_dir: Path = ATLAS_DIR,
) -> dict[str, Any]:
    if str(ENGINE_SRC) not in sys.path:
        sys.path.insert(0, str(ENGINE_SRC))
    from loci_engine import instanseg_backend as backend
    from loci_engine import instanseg_spec as spec

    release_zip = release_zip.resolve(strict=True)
    archive_sha = sha256_file(release_zip)
    if archive_sha != spec.ARCHIVE_SHA256:
        raise ValueError(f"Release archive SHA-256 mismatch: {archive_sha}")

    with ZipFile(release_zip) as zf:
        deposited_input = np.load(io.BytesIO(zf.read("test-input.npy")), allow_pickle=False)
        deposited_output = np.load(
            io.BytesIO(zf.read("test-output_instance_segmentation.npy")), allow_pickle=False
        )
    assert deposited_input.shape == (1, 2, 256, 256) and deposited_input.dtype == np.float32
    assert deposited_output.shape == (1, 2, 256, 256) and deposited_output.dtype == np.float32

    observed_atlas_digests = {}
    for name, expected_sha in ATLAS_FILE_DIGESTS.items():
        actual_sha = sha256_file(atlas_dir / name)
        if actual_sha != expected_sha:
            raise ValueError(f"Atlas fixture digest mismatch for {name}: {actual_sha}")
        observed_atlas_digests[name] = actual_sha

    source_crop = tifffile.imread(atlas_dir / "source-crop.tif")
    atlas_nuclei = tifffile.imread(atlas_dir / "nuclei-labels.tif")
    atlas_cells = tifffile.imread(atlas_dir / "cells-labels.tif")
    assert source_crop.shape == (2, 256, 256) and source_crop.dtype == np.uint8
    assert np.array_equal(source_crop, deposited_input[0])
    assert np.array_equal(atlas_nuclei, deposited_output[0, 0])
    assert np.array_equal(atlas_cells, deposited_output[0, 1])

    source_full_check: dict[str, Any] | None = None
    if fluorescence_tif is not None:
        fluorescence_tif = fluorescence_tif.resolve(strict=True)
        full_sha = sha256_file(fluorescence_tif)
        if full_sha != FLUORESCENCE_EXAMPLE_SHA256:
            raise ValueError(f"Fluorescence_example.tif SHA-256 mismatch: {full_sha}")
        full_img = tifffile.imread(fluorescence_tif)
        assert full_img.shape == (2, 450, 450) and full_img.dtype == np.uint8
        crop_from_full = full_img[:, 74:330, 159:415]
        assert np.array_equal(crop_from_full, source_crop)
        source_full_check = {
            "sha256": full_sha,
            "shape_cyx": list(full_img.shape),
            "crop_yxhw": [74, 159, 256, 256],
            "crop_matches_test_input": True,
        }

    previous_model_home = os.environ.get("LOCI_MODEL_HOME")
    try:
        with tempfile.TemporaryDirectory(prefix="loci-instanseg-verify-") as tmpdir:
            os.environ["LOCI_MODEL_HOME"] = tmpdir
            t_install0 = time.perf_counter()
            status = backend.install_instanseg_model(release_zip)
            install_elapsed_s = time.perf_counter() - t_install0
            assert status["ready"] is True and status["model_ready"] is True

            # 1) Primary uncalibrated native crop run (matches source-crop.tif metadata).
            t0 = time.perf_counter()
            result = backend.run_instanseg(source_crop, acquisition_pixel_size_um=None)
            inference_elapsed_s = time.perf_counter() - t0
            backend.validate_receipt(
                result.receipt,
                shape_cyx=source_crop.shape,
                nuclei_labels=result.nuclei.labels,
                cells_labels=result.cells.labels,
            )

            # 2) Calibrated 0.5 um/px equivalence run (no resampling).
            t_cal0 = time.perf_counter()
            cal_result = backend.run_instanseg(source_crop, acquisition_pixel_size_um=0.5)
            cal_elapsed_s = time.perf_counter() - t_cal0
            assert cal_result.receipt["parameters"]["calibration_supplied"] is True
            assert cal_result.receipt["parameters"]["resampled_for_inference"] is False
            cal_exact_equal = bool(
                np.array_equal(cal_result.nuclei.labels, result.nuclei.labels)
                and np.array_equal(cal_result.cells.labels, result.cells.labels)
            )
            assert cal_exact_equal

            # 3) Calibrated 0.25 um/px resampled run (128x128 working -> 256x256 native).
            t_res0 = time.perf_counter()
            rescaled = backend.run_instanseg(source_crop, acquisition_pixel_size_um=0.25)
            rescaled_elapsed_s = time.perf_counter() - t_res0
            assert rescaled.receipt["parameters"]["resampled_for_inference"] is True
            assert rescaled.receipt["parameters"]["working_shape_yx"] == [128, 128]
            assert rescaled.nuclei.labels.shape == (256, 256)
            assert rescaled.cells.labels.shape == (256, 256)
    finally:
        if previous_model_home is None:
            os.environ.pop("LOCI_MODEL_HOME", None)
        else:
            os.environ["LOCI_MODEL_HOME"] = previous_model_home

    ref_nuclei_u32 = deposited_output[0, 0].astype("<u4")
    ref_cells_u32 = deposited_output[0, 1].astype("<u4")
    nuclei_diff_px = int(np.count_nonzero(result.nuclei.labels != ref_nuclei_u32))
    cells_diff_px = int(np.count_nonzero(result.cells.labels != ref_cells_u32))
    assert nuclei_diff_px == 0 and cells_diff_px == 0
    assert np.array_equal(result.nuclei.labels, atlas_nuclei)
    assert np.array_equal(result.cells.labels, atlas_cells)

    nuclei_cmp = compare_measurement_tables(
        independent_object_measurements(result.nuclei.labels, source_crop),
        independent_object_measurements(ref_nuclei_u32, source_crop),
    )
    cells_cmp = compare_measurement_tables(
        independent_object_measurements(result.cells.labels, source_crop),
        independent_object_measurements(ref_cells_u32, source_crop),
    )
    assert nuclei_cmp["mismatched_objects"] == 0 and cells_cmp["mismatched_objects"] == 0

    return {
        "status": "passed",
        "model": {
            "model_id": spec.MODEL_ID,
            "artifact_id": spec.ARTIFACT_ID,
            "model_version": spec.MODEL_VERSION,
            "release_tag": spec.MODEL_RELEASE_TAG,
            "model_source_url": spec.MODEL_SOURCE_URL,
            "model_archive_url": spec.MODEL_ARCHIVE_URL,
            "license": spec.MODEL_LICENSE,
            "license_url": spec.MODEL_LICENSE_URL,
            "training_data_lineage": spec.TRAINING_DATA_LINEAGE,
            "publication_doi": spec.PUBLICATION_DOI,
            "publication_status": spec.PUBLICATION_STATUS,
            "archive_sha256": archive_sha,
            "archive_bytes": spec.ARCHIVE_SIZE,
            "weights_sha256": spec.WEIGHTS_SHA256,
            "weights_bytes": spec.WEIGHTS_SIZE,
            "archive_members_sha256": {
                name: digest for name, (_, digest) in spec.ARCHIVE_MEMBERS.items()
            },
        },
        "assets": {
            "atlas_fixtures_sha256": observed_atlas_digests,
            "source_crop_array_sha256": sha256_array(source_crop),
            "full_example_check": source_full_check,
        },
        "runtime": dict(result.receipt["runtime"]),
        "primary_uncalibrated_run": {
            "elapsed_seconds": round(inference_elapsed_s, 4),
            "install_elapsed_seconds": round(install_elapsed_s, 4),
            "input_shape_cyx": list(source_crop.shape),
            "input_dtype": source_crop.dtype.str,
            "channel_percentile_windows": result.receipt["parameters"][
                "channel_percentile_windows"
            ],
            "calibration_supplied": result.receipt["parameters"]["calibration_supplied"],
            "model_reference_pixel_size_um": result.receipt["parameters"][
                "model_reference_pixel_size_um"
            ],
            "cross_layer_id_equivalence": result.receipt["cross_layer_id_equivalence"],
            "nuclei": {
                "id_namespace": result.nuclei.id_namespace,
                "axes": result.nuclei.axes,
                "dtype": str(result.nuclei.labels.dtype),
                "immutable": not result.nuclei.labels.flags.writeable,
                "predicted_uint32_sha256": result.nuclei.sha256,
                "reference_uint32_sha256": sha256_array(ref_nuclei_u32),
                "pixel_mismatches": nuclei_diff_px,
                "pixels_compared": int(result.nuclei.labels.size),
                "measurements": nuclei_cmp,
            },
            "cells": {
                "id_namespace": result.cells.id_namespace,
                "axes": result.cells.axes,
                "dtype": str(result.cells.labels.dtype),
                "immutable": not result.cells.labels.flags.writeable,
                "predicted_uint32_sha256": result.cells.sha256,
                "reference_uint32_sha256": sha256_array(ref_cells_u32),
                "pixel_mismatches": cells_diff_px,
                "pixels_compared": int(result.cells.labels.size),
                "measurements": cells_cmp,
            },
        },
        "scale_controls": {
            "calibrated_0_5_um_px": {
                "elapsed_seconds": round(cal_elapsed_s, 4),
                "resampled_for_inference": False,
                "exact_equal_to_uncalibrated": cal_exact_equal,
            },
            "calibrated_0_25_um_px": {
                "elapsed_seconds": round(rescaled_elapsed_s, 4),
                "resampled_for_inference": True,
                "working_shape_yx": rescaled.receipt["parameters"]["working_shape_yx"],
                "native_shape_yx": rescaled.receipt["shape_yx"],
                "nuclei_instances": rescaled.nuclei.instance_count,
                "cells_instances": rescaled.cells.instance_count,
            },
        },
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("release_zip", type=Path, help="Path to fluorescence_nuclei_and_cells.zip")
    parser.add_argument(
        "--fluorescence-tif",
        type=Path,
        default=None,
        help="Optional path to upstream Fluorescence_example.tif for full-source crop verification",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=None,
        help="Optional JSON report output path",
    )
    args = parser.parse_args()
    report = verify(args.release_zip, fluorescence_tif=args.fluorescence_tif)
    encoded = json.dumps(report, indent=2)
    if args.output is not None:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(encoded + "\n", encoding="utf-8")
    print(encoded)


if __name__ == "__main__":
    main()
