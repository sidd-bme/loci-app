"""Compare a saved LIVECell study with Zenodo 6647688 and the publisher's decoder.

Requires NumPy, tifffile, scikit-image and bioimage-cpp 0.10.0. No Loci imports or model.
"""

import argparse
import hashlib
import json
import sqlite3
from contextlib import closing
from pathlib import Path

import numpy as np
import tifffile
from bioimage_cpp.segmentation import watershed
from PIL import Image
from skimage.measure import label
from skimage.segmentation import find_boundaries

INPUT_FILE_SHA = "2bd6245d1f734d560a556e7efa91eee31f6e1a720d3c54d24ab7f03e7f6f39bf"
OUTPUT_FILE_SHA = "9514dcd48f47f197a4de04fd3e5e1f8d12e9875ba707ee6ba09a91d2c59cf71e"
EXACT_LABELS = "d92fea0ca5cf9ee20c5a3db7d383a345b4ddcd9c90764ebcd12de3928624a88e"
SELECTION = {
    "t": 0,
    "c": 0,
    "z": 0,
    "level": 0,
    "x": 0,
    "y": 0,
    "width": 512,
    "height": 512,
}


def file_hash(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def oracle(upstream):
    input_path = upstream / "test_input_0.npy"
    output_path = upstream / "test_output_0.npy"
    assert (
        file_hash(input_path) == INPUT_FILE_SHA
        and file_hash(output_path) == OUTPUT_FILE_SHA
    )
    raw = np.load(input_path, allow_pickle=False)[0, 0]
    foreground, boundary = np.load(output_path, allow_pickle=False)[0]
    assert raw.shape == (512, 512) and raw.dtype == np.uint8
    # Independent implementation of torch-em validate_model.py's boundary-model CLI defaults.
    components = label((foreground - boundary) > 0.5, connectivity=2).astype("uint32")
    first = watershed(boundary, components, mask=(foreground > 0.5))
    markers = first + 1
    ids, sizes = np.unique(markers, return_counts=True)
    markers[np.isin(markers, ids[(sizes < 25) & (ids != 1)])] = 0
    decoded = watershed(boundary, markers)
    decoded[decoded == 1] = 0
    assert hashlib.sha256(decoded.tobytes()).hexdigest() == EXACT_LABELS
    return {
        "image": raw,
        "labels": decoded,
        "foreground": foreground,
        "boundary": boundary,
    }


def measurements(labels, raw, rows):
    ids = set(np.unique(labels)) - {0}
    assert len(ids) == len(rows) == 139 and ids == {row["label"] for row in rows}
    assert np.count_nonzero(labels) == 226490
    for row in rows:
        yy, xx = np.where(labels == row["label"])
        values = raw[yy, xx].astype("float64")
        assert row["voxel_count"] == row["measure"] == len(values)
        assert row["measure_unit"] == "pixel^2" and row["measure_kind"] == "area"
        np.testing.assert_allclose(
            row["centroid_index"], [yy.mean(), xx.mean()], atol=1e-12, rtol=0
        )
        np.testing.assert_allclose(
            row["centroid_world_xyz"], [xx.mean(), yy.mean(), 0], atol=1e-12, rtol=0
        )
        assert row["bbox_start"] == [yy.min(), xx.min()]
        assert row["bbox_stop_exclusive"] == [yy.max() + 1, xx.max() + 1]
        assert row["intensity"] == {
            "1: Channel 1": {
                "sum": values.sum(),
                "mean": values.mean(),
                "min": values.min(),
                "max": values.max(),
                "std_population": values.std(),
            }
        }


def saved(folder, expected, source_digest):
    with closing(
        sqlite3.connect(
            (folder / "study.sqlite3").resolve(strict=True).as_uri() + "?mode=ro",
            uri=True,
        )
    ) as conn:
        (record,) = [
            json.loads(row[0]) for row in conn.execute("SELECT record FROM results")
        ]
        jobs = [json.loads(row[0]) for row in conn.execute("SELECT record FROM jobs")]
    p = record["provenance"]
    assert (
        record["kind"] == "livecell-cells-2d"
        and record["source_sha256"] == source_digest
    )
    assert (
        p["series"] == 0
        and p["selection"] == SELECTION
        and p["measurement_channels"] == [0]
    )
    assert p["geometry"]["unit"] == "pixel" and p["geometry"]["axes"] == "YX"
    np.testing.assert_array_equal(p["geometry"]["affine"], np.eye(4))
    assert p["measurement_basis"] == "raw-selected-channel-values-on-result-grid"
    (job,) = [job for job in jobs if job["id"] == p["job_id"]]
    assert job["operation"] == "livecell_segment" and job["state"] == "succeeded"
    assert job["result_ids"] == [record["id"]]
    assert set(record["arrays"]) == set(expected)
    errors = {}
    for key, reference in expected.items():
        desc = record["arrays"][key]
        artifact = folder / "artifacts" / (desc["sha256"] + ".npy")
        assert file_hash(artifact) == desc["sha256"]
        data = np.load(artifact, allow_pickle=False)
        assert data.dtype == reference.dtype and data.shape == reference.shape
        assert (
            hashlib.sha256(data.tobytes()).hexdigest()
            == p["livecell"]["pixel_sha256"][key]
        )
        if key in {"image", "labels"}:
            np.testing.assert_array_equal(data, reference)
        else:
            errors[key] = float(np.abs(data - reference).max())
            np.testing.assert_allclose(data, reference, rtol=0, atol=3e-6)
    measurements(expected["labels"], expected["image"], p["measurements"])
    return {
        "id": record["id"],
        "revision_hash": record["revision_hash"],
        "job_id": job["id"],
        "probability_max_absolute_error": errors,
        "verified_object_rows": len(p["measurements"]),
    }


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Enable Python assertions for this verifier")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--upstream", type=Path, required=True)
    parser.add_argument("--study", type=Path)
    parser.add_argument("--preview", type=Path)
    args = parser.parse_args()
    expected = oracle(args.upstream)
    raw = tifffile.imread(args.source)
    assert raw.dtype == np.uint8
    np.testing.assert_array_equal(raw, expected["image"])
    result = {
        "source_sha256": file_hash(args.source),
        "labels_sha256": EXACT_LABELS,
        "selection": SELECTION,
        "objects": 139,
        "foreground_pixels": 226490,
    }
    if args.preview:
        with Image.open(args.preview) as shown:
            assert shown.format == "PNG" and shown.size == (512, 512)
            rgb = np.asarray(shown.convert("RGB"))
        edges = find_boundaries(expected["labels"], mode="outer")
        drawn = np.all(rgb == [41, 245, 201], axis=2)
        np.testing.assert_array_equal(drawn, edges)
        result["preview_outline_pixels"] = int(drawn.sum())
    if args.study:
        result["study"] = saved(args.study, expected, result["source_sha256"])
    print(json.dumps(result))
