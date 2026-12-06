"""Compare a saved µSAM study with the original 16-bit PNG and independent Meta SAM mask."""

import argparse
import hashlib
import json
import re
import sqlite3
from contextlib import closing
from pathlib import Path

import numpy as np
from PIL import Image

PNG_SHA = "aab4b392fb41704e30187c0a9fd64264e0a584764f5ba53760af8faeadab0381"
TIFF_SHA = "2d847b40c526414d08903f986240342fbe26e0cdbc28a652df8f46b1fff811e6"
RAW_SHA = "a5ee5026c3c4f4976c224b366e46b861ce1590ff471570704569853f33fe202a"
MASK_FILE_SHA = "50767370b518a6cd3ba6887a3127c545a889ccee29fe6fc836ccb4b1659012a9"
SCORE_FILE_SHA = "de21f364e1421f67eaa62a4345217820ec0e8dfaccd1edd3b0d8538d1badeceb"
MASK_SHA = "f0a33acf4e966dfb4fe43d52f585851e9a956af5416bc2911d166241b8544614"
LABEL_SHA = "daeda404f8b659660da815552a1f973bd3e71b77be4574c0651ee02cd4506edd"


def file_sha(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def read_inputs(source, reference):
    source_sha = file_sha(source)
    assert source_sha in (PNG_SHA, TIFF_SHA)
    with Image.open(source) as image:
        raw = np.asarray(image)
    assert raw.dtype == np.dtype("<u2") and raw.shape == (1020, 1360)
    assert hashlib.sha256(raw).hexdigest() == RAW_SHA
    mask_path = reference / "reference-dapi-mask.npy"
    score_path = reference / "reference-dapi-score.npy"
    assert (
        file_sha(mask_path) == MASK_FILE_SHA and file_sha(score_path) == SCORE_FILE_SHA
    )
    masks = np.load(mask_path, allow_pickle=False)
    assert masks.dtype == np.uint8 and masks.shape == (1, 1, 1, *raw.shape)
    mask = masks[0, 0, 0]
    assert hashlib.sha256(mask).hexdigest() == MASK_SHA
    labels = mask.astype("<u4")
    assert hashlib.sha256(labels).hexdigest() == LABEL_SHA
    score = np.load(score_path, allow_pickle=False)
    assert score.dtype == np.dtype("<f4") and score.shape == (1, 1, 1)
    return source_sha, raw, labels, float(score.item())


def measure(raw, labels):
    points = np.argwhere(labels == 1)
    assert points.sum(axis=0).tolist() == [11538840, 6152422]
    assert points.shape == (12759, 2)
    values = raw[labels == 1].astype(np.float64)
    center = points.mean(axis=0)
    delta = points - center
    # For this uncalibrated YX plane, the third physical coordinate is identically zero.
    eigenvalues = np.linalg.eigvalsh(delta.T @ delta / len(points))
    return {
        "label": 1,
        "voxel_count": len(points),
        "measure": float(len(points)),
        "measure_kind": "area",
        "measure_unit": "pixel^2",
        "index_axes": "YX",
        "centroid_index": center.tolist(),
        "centroid_world_xyz": [center[1], center[0], 0.0],
        "world_frame": "image",
        "distance_unit": "pixel",
        "bbox_start": points.min(axis=0).tolist(),
        "bbox_stop_exclusive": (points.max(axis=0) + 1).tolist(),
        "principal_rms_radii": [*np.sqrt(eigenvalues[::-1]), 0.0],
        "touches_crop_border": False,
        "nearest_centroid_distance": None,
        "intensity": {
            "1: Channel 1": {
                "sum": float(values.sum()),
                "mean": float(values.mean()),
                "min": float(values.min()),
                "max": float(values.max()),
                "std_population": float(values.std()),
            }
        },
    }


def verify_study(folder, source_sha, raw, labels, row):
    db = (folder / "study.sqlite3").resolve(strict=True).as_uri() + "?mode=ro"
    with closing(sqlite3.connect(db, uri=True)) as conn:
        (result,) = [
            record
            for (data,) in conn.execute("SELECT record FROM results")
            if (record := json.loads(data))["kind"] == "microsam-box-2d"
        ]
    assert result["kind"] == "microsam-box-2d" and result["source_sha256"] == source_sha
    p = result["provenance"]
    assert (
        p["box_xyxy"] == [414, 820, 555, 995]
        and p["microsam"]["mask_sha256"] == MASK_SHA
    )
    assert (
        p["microsam"]["source_sha256"] == RAW_SHA
        and p["microsam"]["foreground_pixels"] == 12759
    )
    for name, expected in (("image", raw), ("labels", labels)):
        digest = result["arrays"][name]["sha256"]
        assert re.fullmatch("[0-9a-f]{64}", digest)
        path = folder / "artifacts" / (digest + ".npy")
        assert not path.is_symlink() and file_sha(path) == digest
        observed = np.load(path, mmap_mode="r", allow_pickle=False)
        assert observed.dtype == expected.dtype
        np.testing.assert_array_equal(observed, expected)
    (stored,) = p["measurements"]
    assert stored.keys() == row.keys()
    for key, value in row.items():
        if key in ("principal_rms_radii", "centroid_index", "centroid_world_xyz"):
            np.testing.assert_allclose(stored[key], value, rtol=0, atol=1e-9)
        elif key == "intensity":
            assert stored[key].keys() == value.keys()
            for stat, number in value["1: Channel 1"].items():
                np.testing.assert_allclose(
                    stored[key]["1: Channel 1"][stat], number, rtol=0, atol=1e-10
                )
        else:
            assert stored[key] == value, key
    return {
        "id": result["id"],
        "revision_hash": result["revision_hash"],
        "arrays": result["arrays"],
        "raw_pixels_compared": raw.size,
        "label_pixels_compared": labels.size,
        "measurement_rows_compared": 1,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--reference", type=Path, required=True)
    parser.add_argument("--study", type=Path)
    args = parser.parse_args()
    source_sha, raw, labels, score = read_inputs(args.source, args.reference)
    row = measure(raw, labels)
    assert (
        row["intensity"]["1: Channel 1"]["sum"] == 9492608
        and score == 0.9160588979721069
    )
    report = {
        "source_file_sha256": source_sha,
        "raw_sha256": RAW_SHA,
        "mask_sha256": MASK_SHA,
        "labels_sha256": LABEL_SHA,
        "score": score,
        "row": row,
    }
    if args.study:
        report["study"] = verify_study(args.study, source_sha, raw, labels, row)
    print(json.dumps(report, allow_nan=False))


if __name__ == "__main__":
    main()
