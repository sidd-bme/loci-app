"""Compare a saved Tapenade result with both original TIFF grids using an independent reader."""

import argparse
import hashlib
import json
import sqlite3
from contextlib import closing
from pathlib import Path

import numpy as np
import tifffile

MAC_SITE = "c018dca0e9e454d71c955334810674cdb434d4cc6433c708192375a949def31b"
WINDOWS_SITE = "ac03e0189845a71eff0aaeec8fbfe1284cb452388eb7b194d6be1dcb7120a6f3"
MAC_LABELS = "cf85d175a1d555139a79ca0d7f5d6a05af5a1b185170743446768e81026de1b6"
WINDOWS_LABELS = "0ed16f3dad88eb0f5c753fae258dc9ca4960ce2c5c467e444cc1860db19396ed"


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def windows_labels(path, original, image):
    """Compare the standalone Windows StarDist3D prediction to the original TIFF."""
    assert path is not None, "Supply the independent Windows StarDist3D labels."
    assert sha256(path) == "6621532862ef9d1c00cf9b3679d4f2f220e82f5bc105f15735fc47b73b3909c7"
    upstream = np.load(path, allow_pickle=False, mmap_mode="r")
    assert upstream.dtype == np.dtype("<u4") and upstream.shape == original.shape
    assert hashlib.sha256(upstream.tobytes()).hexdigest() == WINDOWS_LABELS
    # The two runs number two whole objects in reverse order. Independently
    # check the only foreground difference as well as every instance ID.
    changed = (14, 302, 181)
    assert original[changed] == 0 and image[changed] == 166
    correspondence = original.copy()
    correspondence[original == 579] = 580
    correspondence[original == 580] = 579
    correspondence[changed] = 232
    np.testing.assert_array_equal(upstream, correspondence)
    return upstream


def check(study, fixtures, *, imported=False, windows_reference=None):
    source = fixtures / "tapenade-source.ome.tif"
    reference = fixtures / "tapenade-labels.ome.tif"
    assert sha256(source) == "a352474752cd2b563738ec3a9b73724fff895a0be71fad4adf15ed0083ca9af9"
    assert sha256(reference) == "6f8ac9ba3e30182125d37df8d6447dcfa27b2e4ec2faec02b859eb2b5e55cd33"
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
    windows = False
    if not imported:
        model = result["provenance"]["tapenade"]
        assert model["runtime_files_sha256"] in (MAC_SITE, WINDOWS_SITE)
        windows = model["runtime_files_sha256"] == WINDOWS_SITE
        assert model["output_sha256"] == (WINDOWS_LABELS if windows else MAC_LABELS)
    if windows:
        labels = windows_labels(windows_reference, labels, image)
    else:
        assert windows_reference is None, "The original TIFF applies to this result."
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
    np.testing.assert_allclose([m["mean"] for m in raw], intensities / counts, rtol=0, atol=1e-9)
    centers = np.array(positions).T / counts[:, None]
    np.testing.assert_allclose([r["centroid_index"] for r in rows], centers, rtol=0, atol=1e-10)
    np.testing.assert_allclose(
        [r["centroid_world_xyz"] for r in rows],
        centers[:, ::-1] * 0.7,
        rtol=0,
        atol=1e-10,
    )
    np.testing.assert_allclose([r["measure"] for r in rows], counts * 0.7**3, rtol=0, atol=1e-9)
    expected_totals = (1389479, 249543933) if windows else (1389478, 249543767)
    assert (int(counts.sum()), int(intensities.sum())) == expected_totals
    return {
        "result_id": result["id"],
        "revision_hash": result["revision_hash"],
        "kind": kind,
        "reference": "windows-stardist3d" if windows else "original-tiff",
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
        "--windows-reference",
        type=Path,
        help="Standalone StarDist3D labels.npy, required only for native Windows results.",
    )
    args.add_argument(
        "--check-import",
        action="store_true",
        help="Verify an earlier import of the same reference volume.",
    )
    request = args.parse_args()
    print(
        json.dumps(
            check(
                request.study,
                request.fixtures,
                imported=request.check_import,
                windows_reference=request.windows_reference,
            ),
            indent=2,
        )
    )
