"""Compare a second native Planaria block to the publisher graph via TensorFlow's C API.

Pass the original November 27 CARE fixture directory, an explicitly authorized model ZIP,
and the existing verified shared Apple silicon runtime. --output must name a new directory.
The C runner and model are pinned; inputs and model home are read-only. No network needed.
"""

import argparse
import hashlib
import io
import json
import subprocess
import tempfile
from pathlib import Path
from time import monotonic
from zipfile import ZipFile

import numpy as np
import tifffile
from loci_engine import care_planaria_backend as backend
from loci_engine import care_planaria_spec as spec
from loci_engine.tapenade_runtime import validate_runtime_with_identity
from verify_care_planaria import check_file, file_hash, require

# A non-centred block with three distinct dimensions on the original acquired grid.
CROP = ((5, 21), (368, 440), (529, 633))
SOURCE_SHAPE = (38, 1024, 1024)
RUNNER_SHA = "ab514505bd4d1f2ccbb88c8d7ee9edd5bb094eb8aa971433a752e51f6b202c03"


RAW_SHA = "7bb65ebcd3dfd22b3276556baa20e0f989127ed0cfba1890908a8472baf6245f"
NORMALIZED_SHA = "91646c1832201fcf9153afcfb5602fb853b860838c3b09e2c6961fe7cb77bbf6"
C_OUTPUT_SHA = "ef6c1c9a215188e4aa26e387dd65c60ffd6cf090aa971171f14ac5b1a6431824"


def array_hash(array):
    return hashlib.sha256(array.tobytes(order="C")).hexdigest()


def prepare(fixtures):
    source = fixtures / "upstream/planaria.publisher.tif"
    check_file(source, spec.DEMO_TIFF_SHA256)
    with tifffile.TiffFile(source) as tif:
        (s,) = tif.series
        assert s.axes == "ZYX" and s.shape == SOURCE_SHAPE and s.dtype == np.uint16
        assert tif.pages[0].samplesperpixel == 1
        raw = np.stack(
            [
                s.pages[i].asarray()[slice(*CROP[1]), slice(*CROP[2])]
                for i in range(*CROP[0])
            ]
        )
    assert raw.shape == (16, 72, 104)
    # Independent sorted detector values and Java Math.round float ranks for Fiji's transform.
    sorted_pixels = np.sort(raw, axis=None)
    rank = np.floor(
        (np.float32(raw.size - 1) * np.array([3, 99.8], np.float32)) / np.float32(100)
        + np.float32(0.5)
    ).astype(int)
    low, high = map(int, sorted_pixels[rank])
    normalized = np.maximum(
        0, (raw.astype(np.float32) - low) * (np.float32(1) / (high - low))
    )
    return raw, normalized, (low, high)


def run_reference(fixtures, archive, runtime, normalized, working):
    _, site, base = validate_runtime_with_identity(runtime)
    tf = site / "tensorflow"
    # Snapshot the audited replay program before compiling it against the official CPU runtime.
    source = backend._read_regular(fixtures / "run_saved_model.c", 2755)
    require(
        hashlib.sha256(source).hexdigest() == RUNNER_SHA, "C runner identity mismatch."
    )
    (working / "reference.c").write_bytes(source)
    lib = tf / "libtensorflow_cc.2.dylib"
    command = [
        "/usr/bin/clang",
        "-O1",
        "-I",
        str(tf / "include"),
        str(working / "reference.c"),
        str(lib),
        "-Wl,-rpath," + str(tf),
        "-o",
        str(working / "reference"),
    ]
    env = {
        "PATH": "/usr/bin:/bin",
        "HOME": str(working),
        "TMPDIR": str(working),
        "CUDA_VISIBLE_DEVICES": "-1",
        "TF_ENABLE_ONEDNN_OPTS": "0",
        "TF_CPP_MIN_LOG_LEVEL": "3",
        "TF_NUM_INTRAOP_THREADS": "2",
        "TF_NUM_INTEROP_THREADS": "1",
        "OMP_NUM_THREADS": "1",
        "VECLIB_MAXIMUM_THREADS": "1",
    }
    subprocess.run(command, cwd=working, env=env, check=True, timeout=90)
    with ZipFile(io.BytesIO(backend.verified_archive(archive))) as bundle:
        for name, (size, sha) in spec.MODEL_FILES.items():
            data = bundle.read(name)
            assert len(data) == size and hashlib.sha256(data).hexdigest() == sha
            target = working / "model" / name
            target.parent.mkdir(exist_ok=True, parents=True)
            target.write_bytes(data)
    normalized.astype("<f4", copy=False).tofile(working / "input")
    banner = subprocess.run(
        [
            str(working / "reference"),
            "model",
            "input",
            "output",
            *map(str, normalized.shape),
        ],
        cwd=working,
        env=env,
        check=True,
        capture_output=True,
        text=True,
        timeout=120,
    ).stdout.strip()
    assert banner.startswith("TensorFlow 2.16.2 CPU")
    actual = np.fromfile(working / "output", dtype="<f4").reshape(
        (*normalized.shape, 2)
    )
    assert np.isfinite(actual).all() and (actual[..., 1] > 0).all()
    return actual, {
        "runner_c_sha256": RUNNER_SHA,
        "tensorflow_c_banner": banner,
        "c_library_sha256": file_hash(lib),
        "base_libraries_sha256": base,
    }


def main():
    if not __debug__:
        raise RuntimeError("Run this evidence verifier with Python assertions enabled.")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fixtures", type=Path)
    parser.add_argument("model_archive", type=Path)
    parser.add_argument("runtime", type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    raw, normalized, window = prepare(args.fixtures)
    raw_sha = array_hash(raw)
    assert raw_sha == RAW_SHA and array_hash(normalized) == NORMALIZED_SHA
    args.output.mkdir(mode=0o700)
    start = monotonic()
    with tempfile.TemporaryDirectory(dir=args.output) as scratch:
        reference, reference_identity = run_reference(
            args.fixtures,
            args.model_archive,
            args.runtime,
            normalized,
            Path(scratch).resolve(),
        )
    np.save(args.output / "upstream_bzyx2.npy", reference[None], allow_pickle=False)
    result = backend.run_care_planaria_region(
        raw,
        args.model_archive,
        args.runtime,
        source_shape_zyx=SOURCE_SHAPE,
        origin_zyx=tuple(a for a, _ in CROP),
        source_geometry=None,
    )
    receipt = result.receipt
    assert receipt["measured"]["voxels_sha256"] == raw_sha == array_hash(raw)
    assert receipt["sample"]["crop_zyx_half_open"] == [list(bounds) for bounds in CROP]
    assert receipt["sample"]["axes"] == "ZYX" and receipt["sample"][
        "shape_zyx"
    ] == list(raw.shape)
    assert receipt["sample"]["output_geometry"]["unit"] == "pixel"
    assert receipt["preprocessing"]["normalized_zyx_sha256"] == array_hash(normalized)
    assert receipt["preprocessing"]["window_detector_values"] == list(window)
    comparison = {}
    for n, (label, values) in enumerate(
        (("location", result.location), ("scale", result.scale))
    ):
        expected = reference[..., n]
        assert expected.shape == raw.shape == values.shape
        delta = np.abs(expected.astype(np.float64) - values)
        comparison[label] = {
            "reference_sha256": array_hash(expected),
            "retained_sha256": array_hash(values),
            "voxels_compared": expected.size,
            "differing_voxels": int(np.count_nonzero(delta)),
            "max_abs_delta": float(delta.max()),
            "reference_range": [float(expected.min()), float(expected.max())],
        }
        np.save(args.output / (label + ".npy"), values, allow_pickle=False)
    upstream_sha = array_hash(reference)
    passed = upstream_sha == C_OUTPUT_SHA and all(
        c["reference_sha256"] == c["retained_sha256"] for c in comparison.values()
    )
    report = {
        "status": "passed" if passed else "mismatch",
        "original_file_sha256": spec.DEMO_TIFF_SHA256,
        "reference": {**reference_identity, "output_bzyxc_sha256": upstream_sha},
        "measured_detector_values": {
            "minimum": int(raw.min()),
            "maximum": int(raw.max()),
            "sum": int(raw.sum(dtype=np.uint64)),
        },
        "comparison": comparison,
        "receipt": receipt,
        "elapsed_seconds": round(monotonic() - start, 3),
    }
    (args.output / "receipt.json").write_text(
        json.dumps(report, indent=2, allow_nan=False) + "\n"
    )
    print(json.dumps(comparison, indent=2))
    if not passed:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
