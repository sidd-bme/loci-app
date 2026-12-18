"""Independently check CARE's three registered arrays and the native planes shown by Loci."""

import argparse
import hashlib
import json
import re
import sqlite3
import sys
from contextlib import closing
from pathlib import Path

import numpy as np
import tifffile
from PIL import Image

SOURCE = "bca1e4ee9d084e84aeb7c003dbee32f5976c0819ef3238604dce0d09f3868070"
C_REFERENCE_FILE = "8a0c8a74a6f6c29ad4dbf9bd7eb836c3fd54a3ebde8ed489677e45933dd1dc74"
DIGEST = {
    "image": "bcccaa8d6443471377113b00c4f43c9ade459dd702eb9fb33f1df317bb654e8c",
    "scale": "34a14372d7da5644cfd48211db065b4ee0908b6d4b8b30addb0daac71bd1e3c7",
    "raw": "7bb65ebcd3dfd22b3276556baa20e0f989127ed0cfba1890908a8472baf6245f",
}
# Independent TF 2.16.2 CPU SavedModel serving_default replay on Windows x64,
# run twice with oneDNN disabled, two intra-op threads and one inter-op thread.
WINDOWS_REFERENCE_FILE = (
    "ac5f851442e458cd1bdc8fffb5d9de6e278796ed65b93b8b8ec472111bd79322"
)
WINDOWS_DIGEST = {
    "image": "71bfd66c57773e8bba61ed4d04588934228e092db49cd2d406afe1c4b073424b",
    "scale": "da29d4b9576459f3a995c1242ee220e8529d86d60b04569bb3468d71246ab16b",
    "raw": DIGEST["raw"],
}
SELECTION = {
    "t": 0,
    "c": 0,
    "level": 0,
    "z": 5,
    "z_stop": 21,
    "y": 368,
    "x": 529,
    "height": 72,
    "width": 104,
}
SHAPE = (16, 72, 104)
PLANES = (6, 14, 21)  # First, middle and last native Z, one-based in the UI.
GEOMETRY = {
    "axes": "ZYX",
    "frame": "image",
    "unit": "pixel",
    "affine": [[1, 0, 0, 529], [0, 1, 0, 368], [0, 0, 1, 5], [0, 0, 0, 1]],
}


def file_hash(path):
    assert path.is_file() and not path.is_symlink(), path.name
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def array_hash(array):
    return hashlib.sha256(array.tobytes(order="C")).hexdigest()


def reference_arrays(file, expected_hash, raw, digests):
    assert file_hash(file) == expected_hash, "Independent CARE reference identity"
    values = np.load(file, mmap_mode="r", allow_pickle=False)
    assert values.shape == (1, *SHAPE, 2) and values.dtype == np.dtype("<f4")
    arrays = {"image": values[0, ..., 0], "scale": values[0, ..., 1], "raw": raw}
    assert {name: array_hash(a) for name, a in arrays.items()} == digests
    return arrays


def references(reference, raw, platform):
    baseline = reference_arrays(
        reference / "upstream_bzyx2.npy", C_REFERENCE_FILE, raw, DIGEST
    )
    if platform != "win32":
        return baseline, {}
    native = reference_arrays(
        reference / "windows_bzyx2.npy", WINDOWS_REFERENCE_FILE, raw, WINDOWS_DIGEST
    )
    comparison = {}
    for field in ("image", "scale"):
        delta = np.abs(native[field].astype(np.float64) - baseline[field])
        comparison[field] = {
            "mac_c_sha256": DIGEST[field],
            "windows_tf2_sha256": WINDOWS_DIGEST[field],
            "differing_voxels": int(np.count_nonzero(delta)),
            "max_abs_delta": float(delta.max()),
        }
    return native, comparison


def inputs(source, reference):
    assert file_hash(source) == SOURCE, "Publisher TIFF identity"
    with tifffile.TiffFile(source) as tif:
        (series,) = tif.series
        assert series.axes == "ZYX" and series.shape == (38, 1024, 1024)
        assert series.dtype == np.dtype("<u2") and tif.pages[0].samplesperpixel == 1
        raw = np.stack(
            [series.pages[z].asarray()[368:440, 529:633] for z in range(5, 21)]
        )
    assert (int(raw.min()), int(raw.max()), int(raw.sum())) == (334, 1388, 61_750_704)
    return references(reference, raw, sys.platform)


def display_plane(array, source_z):
    # The default viewer maps each native plane's min/max to black/white, gamma 1.
    native = array[source_z - 1 - SELECTION["z"]].astype(np.float64)
    low, high = native.min(), native.max()
    assert high > low
    gray = np.rint(((native - low) / (high - low)) * 255).astype(np.uint8)
    return np.repeat(gray[..., None], 3, axis=2)


def displayed(arrays, views):
    planes = {}
    for field, array in arrays.items():
        for z in PLANES:
            name = f"{field}-z{z}.png"
            expected = display_plane(array, z)
            if views is not None:
                with Image.open(views / name) as image:
                    assert image.format == "PNG" and image.size == (104, 72)
                    np.testing.assert_array_equal(
                        np.asarray(image.convert("RGB")), expected
                    )
            planes[name] = array_hash(expected)
    return planes


def saved(folder, arrays):
    db = (folder / "study.sqlite3").resolve(strict=True).as_uri() + "?mode=ro"
    with closing(sqlite3.connect(db, uri=True)) as conn:
        (source,) = (
            json.loads(s) for (s,) in conn.execute("SELECT record FROM sources")
        )
        (result,) = (
            json.loads(s) for (s,) in conn.execute("SELECT record FROM results")
        )
        (job,) = (
            json.loads(s)
            for (s,) in conn.execute("SELECT record FROM jobs")
            if json.loads(s)["operation"] == "care_planaria_restore"
        )
    assert source["sha256"] == SOURCE and source["source_kind"] == "native"
    assert source["metadata"]["selected_series"] == 0
    assert result["source_id"] == source["id"] and result["source_sha256"] == SOURCE
    assert (
        result["kind"] == "care-planaria-restoration-3d"
        and result["schema"] == "loci.research-result/v1"
    )
    p = result["provenance"]
    assert (
        p["selection"] == SELECTION and p["series"] == 0 and p["geometry"] == GEOMETRY
    )
    assert (
        p["planaria_nuclear_confirmed"] is True
        and p["measurements"] == p["measurement_channels"] == []
    )
    assert (
        job["state"] == "succeeded"
        and job["id"] == p["job_id"]
        and job["result_ids"] == [result["id"]]
    )
    assert job["request"] == {
        "source_id": source["id"],
        "task_request": {
            "source_id": source["id"],
            "source_sha256": SOURCE,
            "series": 0,
            "selection": SELECTION,
            "planaria_nuclear_confirmed": True,
        },
    }
    assert set(result["arrays"]) == set(arrays)
    for field, expected in arrays.items():
        desc = result["arrays"][field]
        assert re.fullmatch("[a-f0-9]{64}", desc["sha256"])
        artifact = folder / "artifacts" / (desc["sha256"] + ".npy")
        assert (
            file_hash(artifact) == desc["sha256"]
            and artifact.stat().st_size == desc["bytes"]
        )
        observed = np.load(artifact, mmap_mode="r", allow_pickle=False)
        assert (
            observed.dtype == expected.dtype
            and observed.shape == expected.shape == SHAPE
        )
        assert desc["shape"] == list(SHAPE) and desc["dtype"] == str(expected.dtype)
        np.testing.assert_array_equal(observed, expected)
        assert array_hash(observed) == array_hash(expected)
    return {
        "id": result["id"],
        "revision_hash": result["revision_hash"],
        "source_id": source["id"],
        "job_id": job["id"],
        "arrays": result["arrays"],
        "voxels_per_field": arrays["raw"].size,
    }


def main():
    if not __debug__:
        raise RuntimeError("Run the CARE verifier with assertions enabled.")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--reference", type=Path, required=True)
    parser.add_argument("--study", type=Path)
    parser.add_argument("--views", type=Path)
    args = parser.parse_args()
    arrays, comparison = inputs(args.source, args.reference)
    report = {
        "source_sha256": SOURCE,
        "selection": SELECTION,
        "array_sha256": {name: array_hash(a) for name, a in arrays.items()},
        "reference_comparison": comparison,
        "geometry": GEOMETRY,
        "raw_sum": int(arrays["raw"].sum()),
        "plane_rgb_sha256": displayed(arrays, args.views),
    }
    if args.study:
        report["study"] = saved(args.study, arrays)
    print(json.dumps(report, allow_nan=False))


if __name__ == "__main__":
    main()
