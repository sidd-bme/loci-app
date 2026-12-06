"""Compare a saved Tapenade result with both original TIFF grids using an independent reader."""

import argparse
import hashlib
import json
import sqlite3
from contextlib import closing
from pathlib import Path

import numpy as np
import tifffile


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def check(study, fixtures, *, imported=False):
    source = fixtures / "tapenade-source.ome.tif"
    reference = fixtures / "tapenade-labels.ome.tif"
    assert (
        sha256(source)
        == "a352474752cd2b563738ec3a9b73724fff895a0be71fad4adf15ed0083ca9af9"
    )
    assert (
        sha256(reference)
        == "6f8ac9ba3e30182125d37df8d6447dcfa27b2e4ec2faec02b859eb2b5e55cd33"
    )
    image, labels = tifffile.imread(source), tifffile.imread(reference)
    assert image.shape == labels.shape == (40, 384, 416)
    kind = "external-labels" if imported else "tapenade-nuclei-3d"
    database = (study / "study.sqlite3").resolve(strict=True).as_uri() + "?mode=ro"
    with closing(sqlite3.connect(database, uri=True)) as conn:
        results = [
            json.loads(row[0])
            for row in conn.execute(
                "SELECT record FROM results WHERE json_extract(record,'$.kind')=? "
                "AND json_extract(record,'$.source_sha256')=?",
                (kind, sha256(source)),
            )
        ]
    assert len(results) == 1
    result = results[0]
    for name, expected, dtype in (
        ("image", image, np.uint16),
        ("labels", labels, np.uint32),
    ):
        digest = result["arrays"][name]["sha256"]
        assert len(digest) == 64 and all(c in "0123456789abcdef" for c in digest)
        artifact = study / "artifacts" / (digest + ".npy")
        assert sha256(artifact) == digest
        values = np.load(artifact, allow_pickle=False, mmap_mode="r")
        assert values.dtype == dtype
        np.testing.assert_array_equal(values, expected)
    ids = np.unique(labels)
    assert ids.tolist() == list(range(952))
    # Accumulate original voxel counts, raw intensities and coordinates one plane at a time.
    totals = np.zeros((5, len(ids)), dtype=np.float64)
    for z, plane in enumerate(labels):
        y, x = np.nonzero(plane)
        occupied = plane[y, x]
        n = np.bincount(occupied, minlength=len(ids))
        totals[0] += n
        totals[1] += np.bincount(occupied, weights=image[z, y, x], minlength=len(ids))
        totals[2] += n * z
        totals[3] += np.bincount(occupied, weights=y, minlength=len(ids))
        totals[4] += np.bincount(occupied, weights=x, minlength=len(ids))
    rows = result["provenance"]["measurements"]
    counts, intensities, *positions = totals[:, 1:]
    assert [r["label"] for r in rows] == ids[1:].tolist()
    assert all(r["measure_unit"] == "um^3" and len(r["intensity"]) == 1 for r in rows)
    np.testing.assert_array_equal([r["voxel_count"] for r in rows], counts)
    raw = [next(iter(r["intensity"].values())) for r in rows]
    np.testing.assert_array_equal([m["sum"] for m in raw], intensities)
    np.testing.assert_allclose(
        [m["mean"] for m in raw], intensities / counts, rtol=0, atol=1e-9
    )
    centers = np.array(positions).T / counts[:, None]
    np.testing.assert_allclose(
        [r["centroid_index"] for r in rows], centers, rtol=0, atol=1e-10
    )
    np.testing.assert_allclose(
        [r["centroid_world_xyz"] for r in rows],
        centers[:, ::-1] * 0.7,
        rtol=0,
        atol=1e-10,
    )
    np.testing.assert_allclose(
        [r["measure"] for r in rows], counts * 0.7**3, rtol=0, atol=1e-9
    )
    assert int(counts.sum()) == 1389478 and int(intensities.sum()) == 249543767
    return {
        "result_id": result["id"],
        "revision_hash": result["revision_hash"],
        "kind": kind,
        "shape_zyx": list(labels.shape),
        "voxels_compared": labels.size,
        "objects_compared": len(rows),
        "foreground_voxels": int(counts.sum()),
        "raw_foreground_sum": int(intensities.sum()),
        "max_coordinate_error_tolerance_px": 1e-10,
        "arrays": result["arrays"],
    }


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("study", type=Path)
    args.add_argument("fixtures", type=Path)
    args.add_argument(
        "--check-import",
        action="store_true",
        help="Verify an earlier import of the same reference volume.",
    )
    request = args.parse_args()
    print(
        json.dumps(
            check(request.study, request.fixtures, imported=request.check_import),
            indent=2,
        )
    )
