"""Verify the native CARE demo against the pinned, independently run C-API prediction.

The fixture directory is the existing 2026-11-27 local CARE evidence package.
Its restored TIFF came from the publishers' exact graph executed by TensorFlow
2.18.0 C; it is a reproducibility reference, not a high-SNR acquisition.
By default, preflight checks local files only. Pass --runtime to execute once
on the exact 24 × 96 × 96 demo crop with the verified shared CPU environment.
The model archive must be explicitly selected. Nothing is downloaded or saved.
"""

import argparse
import hashlib
import json
import os
import stat
from pathlib import Path
from time import monotonic
from xml.etree import ElementTree

import numpy as np
import tifffile
from loci_engine.care_planaria_backend import run_care_planaria, verified_archive

SOURCE_HASH = "bca1e4ee9d084e84aeb7c003dbee32f5976c0819ef3238604dce0d09f3868070"
CROP_FILE_HASH = "5887102f004b2c68fcdab121d602b0309ad71b1cc9e966a96e4c3b3fce13b81e"
CROP_ARRAY_HASH = "025f90a2e66db17d93433a7189caae9d7f1a96ba440f7a84faed59a6ea852087"
REFERENCE_FILE_HASH = "65ff1700f255e2e065ce538c040a9158753406b7b112b8452b820073ff5ea40a"
REFERENCE_ARRAY_HASH = (
    "516b04a1c05c7e676847966f03a2ca86324d608422251a8723d81c6edceec2ce"
)
REFERENCE_BZYXC_HASH = (
    "47aef18075320b830c53abac1498487d167b554070becf9881f016707ab87db0"
)
REFERENCE_SCALE_SUMMARY = {
    "min": 0.010132304392755032,
    "max": 0.21895170211791992,
    "p50": 0.017268264666199684,
    "p99": 0.09277403354644775,
}
TOLERANCE = 0.000005
SIZE = (24, 96, 96)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def file_hash(path):
    with os.fdopen(
        os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb"
    ) as file:
        require(
            stat.S_ISREG(os.fstat(file.fileno()).st_mode),
            f"{path.name} must be a regular file.",
        )
        return hashlib.file_digest(file, "sha256").hexdigest()


def check_file(path, expected):
    require(file_hash(path) == expected, f"Fingerprint mismatch for {path.name}.")


def decoded_tiff(path, shape, dtype):
    with tifffile.TiffFile(path) as image:
        require(len(image.series) == 1, f"Expected one scalar series in {path.name}.")
        series = image.series[0]
        require(
            series.axes == "ZYX"
            and series.shape == shape
            and series.dtype == np.dtype(dtype),
            f"Unexpected native ZYX grid in {path.name}.",
        )
        require(
            image.pages[0].samplesperpixel == 1, f"Expected scalar data in {path.name}."
        )
        if image.ome_metadata:
            pixels = ElementTree.fromstring(image.ome_metadata).find(".//{*}Pixels")
            require(
                pixels is not None
                and not any("PhysicalSize" in name for name in pixels.attrib),
                f"The demo fixture has no physical calibration: {path.name}.",
            )
        if shape == (38, 1024, 1024):
            # Decode each selected publisher page directly and preserve its native uint16 values.
            return np.stack(
                [series.pages[z].asarray()[464:560, 464:560] for z in range(8, 32)]
            )
        return series.asarray()


def array_hash(volume, dtype):
    return hashlib.sha256(volume.astype(dtype, copy=False).tobytes()).hexdigest()


def load_fixtures(directory):
    original = directory / "upstream/planaria.publisher.tif"
    measured = directory / "demo-low-snr-crop.ome.tif"
    reference = directory / "demo-care-restored.ome.tif"
    files = {
        original: SOURCE_HASH,
        measured: CROP_FILE_HASH,
        reference: REFERENCE_FILE_HASH,
    }
    for file, expected in files.items():
        check_file(file, expected)
    raw = decoded_tiff(measured, SIZE, "uint16")
    publisher = decoded_tiff(original, (38, 1024, 1024), "uint16")
    require(
        np.array_equal(raw, publisher),
        "The measured crop changed the publisher detector values.",
    )
    require(
        array_hash(raw, "<u2") == CROP_ARRAY_HASH,
        "Unexpected measured array fingerprint.",
    )
    location = decoded_tiff(reference, SIZE, "float32")
    require(
        array_hash(location, "<f4") == REFERENCE_ARRAY_HASH,
        "Unexpected C-reference array fingerprint.",
    )
    require(np.isfinite(location).all(), "The reference has nonfinite intensities.")
    return raw, location, files


def errors(delta):
    return {
        "voxels": int(delta.size),
        "max_abs": float(np.max(np.abs(delta))),
        "mae": float(np.mean(np.abs(delta))),
        "rmse": float(np.sqrt(np.mean(np.square(delta)))),
    }


def compare(native, reference):
    delta = native.astype(np.float64) - reference
    face_errors = {}
    exterior = np.zeros(SIZE, dtype=bool)
    for dimension, axis in enumerate("zyx"):
        for label, index in (("first", 0), ("last", -1)):
            face = [slice(None)] * 3
            face[dimension] = index
            face_errors[axis + "_" + label] = errors(delta[tuple(face)])
            exterior[tuple(face)] = True
    return {
        "all": errors(delta),
        "outer_faces_union": errors(delta[exterior]),
        "interior": errors(delta[~exterior]),
        "faces": face_errors,
        "location_array_equal": bool(np.array_equal(native, reference)),
        "absolute_tolerance": TOLERANCE,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fixtures", type=Path)
    parser.add_argument("model_archive", type=Path)
    parser.add_argument("--runtime", type=Path)
    args = parser.parse_args()
    signed_model = verified_archive(args.model_archive)
    raw, reference, files = load_fixtures(args.fixtures)
    report = {
        "model_archive_sha256": hashlib.sha256(signed_model).hexdigest(),
        "fixture_files_verified": True,
        "shape_zyx": list(SIZE),
        "raw_array_sha256": CROP_ARRAY_HASH,
        "c_reference_location_sha256": REFERENCE_ARRAY_HASH,
        "c_reference_bzyxc_sha256": REFERENCE_BZYXC_HASH,
        "status": "fixture_preflight_passed",
    }
    if args.runtime:
        start = monotonic()
        result = run_care_planaria(raw, args.model_archive, args.runtime)
        elapsed = monotonic() - start
        require(
            array_hash(raw, "<u2") == CROP_ARRAY_HASH,
            "The measured array changed in memory.",
        )
        for file, expected in files.items():
            check_file(file, expected)
        comparison = compare(result.location, reference)
        report.update(
            status="passed"
            if comparison["all"]["max_abs"] <= TOLERANCE
            else "numerical_mismatch",
            comparison=comparison,
            scale_min=float(result.scale.min()),
            scale_max=float(result.scale.max()),
            c_reference_bzyxc_exact=(
                result.receipt["restoration"]["output_bzyxc_sha256"]
                == REFERENCE_BZYXC_HASH
            ),
            elapsed_seconds=elapsed,
            receipt=result.receipt,
        )
    print(json.dumps(report, indent=2, allow_nan=False))
    if report["status"] == "numerical_mismatch":
        raise SystemExit(1)


if __name__ == "__main__":
    main()
