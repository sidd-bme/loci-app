"""Independent engineering oracle for two pinned CC0 BBBC039 training fields."""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import math
import re
import sqlite3
from bisect import bisect_right
from collections import deque
from contextlib import closing
from pathlib import Path
from statistics import mean

import numpy as np
import tifffile

SELECTION = {
    "x": 17,
    "y": 23,
    "width": 650,
    "height": 474,
    "c": 0,
    "z": 0,
    "t": 0,
    "level": 0,
}
THRESHOLD = 500
MIN_SIZE = 8
FIELDS = (
    (
        "A06",
        "s6",
        "IXMtest_A06_s6_w1B9577918-4973-4A87-BA73-A168AA755527.ome.tif",
        "502822d7b7f4a7164b6f7e1c2b35807724e1f755efba4678b60b4ea492db3ad9",
    ),
    (
        "A15",
        "s5",
        "IXMtest_A15_s5_w1825174D4-ED30-490C-9635-6196417D6C9D.ome.tif",
        "752e82710bb09be8c87cc7739619c74febf2653f3b475f4844ab2333baa32018",
    ),
)
PUBLISHER_SHA = {
    "A06": "f9a51ae558e53416980ca152c740ad9dced85eedbd105261841139aada16b77d",
    "A15": "79d8d52851dd1fdff52bc8b480e5201415c124f2793c6e3a7c9c9926cf5658fa",
}
ORIGINAL_GRIDS = {
    "A06": (
        "e9b6ef68cff10a9582ae768b130ffd337890cec7b0dcc1a7b108be326b975917",
        "b39d08bd68dc9a39655cfb2dcccf38d71be02c98a5aa7deed4cb93090b1b3e4e",
        59,
    ),
    "A15": (
        "9e0034cdde61dfd07c0c59414af897cf15fa0b20f380953030cb0d8f4d0077f6",
        "a55fc4a3ac33fdcdb4d245a9a942d9479a6a97a8f566dc82ca39d88002837e0d",
        113,
    ),
}


def publisher_name(name):
    return name.replace(".ome.tif", ".tif")


def capture_fields(directory):
    # A fresh download supplies original TIFFs. Historical prepared OME copies
    # have their own byte identities, including the writer's generated UUID.
    originals = tuple(
        (well, site, publisher_name(name), PUBLISHER_SHA[well]) for well, site, name, _ in FIELDS
    )
    present = {
        name
        for _, _, name, _ in (*FIELDS, *originals)
        if (directory / name).exists() or (directory / name).is_symlink()
    }
    for pair in (originals, FIELDS):
        if present == {field[2] for field in pair} and all(
            not (directory / name).is_symlink() and (directory / name).is_file() for name in present
        ):
            return pair
    raise ValueError("Use one complete pair of original or archived BBBC039 training files")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def read_pixels(path, expected_sha, *, require_ome=True):
    # Decode the exact bytes just checked. Keep the publisher grid and original offset.
    raw = path.read_bytes()
    assert sha(raw) == expected_sha, f"BBBC039 source digest mismatch: {path.name}"
    with tifffile.TiffFile(io.BytesIO(raw)) as tiff:
        assert (tiff.is_ome or not require_ome) and len(tiff.series) == 1
        series = tiff.series[0]
        assert (series.axes, series.shape, series.dtype) == (
            "YX",
            (520, 696),
            np.uint16,
        )
        return series.asarray()


def read_crop(path, expected_sha):
    pixels = read_pixels(path, expected_sha, require_ome=expected_sha not in PUBLISHER_SHA.values())
    return crop_pixels(pixels)


def crop_pixels(pixels):
    x, y, width, height = (SELECTION[key] for key in ("x", "y", "width", "height"))
    return pixels[y : y + height, x : x + width]


def components(raw, threshold=THRESHOLD, min_size=MIN_SIZE):
    """Reference flood fill with four neighbors and row-major component IDs."""
    remaining = np.pad(raw > threshold, 1).ravel()
    height, width = raw.shape
    stride = width + 2
    flat_labels = np.zeros(remaining.shape, dtype=np.uint32)
    label = 0
    for seed in map(int, np.flatnonzero(remaining)):
        if not remaining[seed]:
            continue
        remaining[seed] = False
        queue = deque([seed])
        component = [seed]
        while queue:
            pixel = queue.popleft()
            for neighbor in (pixel - stride, pixel - 1, pixel + 1, pixel + stride):
                if remaining[neighbor]:
                    remaining[neighbor] = False
                    queue.append(neighbor)
                    component.append(neighbor)
        if len(component) >= min_size:
            label += 1
            flat_labels[component] = label
    return flat_labels.reshape(height + 2, width + 2)[1:-1, 1:-1]


def measurements(raw, labels):
    assert raw.shape == labels.shape and raw.ndim == 2
    rows = []
    origin = np.array([SELECTION["y"], SELECTION["x"]])
    for label in np.unique(labels[labels != 0]):
        support = labels == label
        yx = np.argwhere(support)
        count = len(yx)
        summed = yx.sum(axis=0, dtype=np.int64)
        total = int(raw[support].sum(dtype=np.uint64))
        # Scale distance by count**2 to compare exactly against a rational centroid.
        squared = np.square(yx * count - summed).sum(axis=1)
        owned = yx[np.argmin(squared)]
        rows.append(
            {
                "label": int(label),
                "pixels": count,
                "sum": total,
                "mean": total / count,
                "centroid_index": (summed / count).tolist(),
                "point_index": owned.tolist(),
                "point_source_yx": (owned + origin).tolist(),
                "point_raw_value": int(raw[tuple(owned)]),
            }
        )
    return rows


def check_artifact(study, record, expected_labels, expected_rows):
    provenance = record["provenance"]
    assert provenance["geometry"]["axes"] == "YX"
    assert provenance["geometry"]["unit"] == "pixel"
    np.testing.assert_array_equal(
        provenance["geometry"]["affine"],
        [
            [1, 0, 0, SELECTION["x"]],
            [0, 1, 0, SELECTION["y"]],
            [0, 0, 1, 0],
            [0, 0, 0, 1],
        ],
    )
    assert all(provenance["selection"][key] == value for key, value in SELECTION.items())
    assert provenance["measurement_basis"] == "raw-selected-channel-values-on-result-grid"
    descriptor = record["arrays"]["labels"]
    checksum = descriptor["sha256"]
    assert re.fullmatch(r"[a-f0-9]{64}", checksum)
    artifact = study / "artifacts" / (checksum + ".npy")
    assert not artifact.is_symlink()
    data = artifact.read_bytes()
    assert len(data) == descriptor["bytes"] and sha(data) == checksum
    actual_labels = np.load(io.BytesIO(data), allow_pickle=False)
    assert actual_labels.dtype == np.uint32 and descriptor["dtype"] == "uint32"
    assert list(actual_labels.shape) == descriptor["shape"]
    np.testing.assert_array_equal(actual_labels, expected_labels)
    channel = None
    for actual, expected in zip(provenance["measurements"], expected_rows, strict=True):
        assert actual["label"] == expected["label"]
        assert actual["index_axes"] == "YX" and actual["voxel_count"] == expected["pixels"]
        assert actual["centroid_index"] == expected["centroid_index"]
        assert actual["measure"] == expected["pixels"] and actual["measure_unit"] == "pixel^2"
        [[channel_name, raw]] = actual["intensity"].items()
        assert channel is None or channel == channel_name
        channel = channel_name
        assert raw["mean"] == expected["mean"] and raw["sum"] == expected["sum"]
    assert channel is not None
    return {"label_npy_sha256": checksum, "channel": channel}


def saved_results(study, bindings, *, schema="loci.research-result/v1"):
    db_path = (study / "study.sqlite3").resolve(strict=True)
    results = {}
    with closing(sqlite3.connect(db_path.as_uri() + "?mode=ro", uri=True)) as db:
        db.execute("PRAGMA query_only=ON")
        db.execute("BEGIN")
        for field in bindings:
            assert re.fullmatch(r"[a-f0-9]{32}", field["source_id"])
            assert re.fullmatch(r"[a-f0-9]{32}", field["result_id"])
            assert re.fullmatch(r"[a-f0-9]{64}", field["revision_hash"])
            source_sha, result_id, revision = (
                field["source_sha256"],
                field["result_id"],
                field["revision_hash"],
            )
            (encoded,) = db.execute(
                "SELECT record FROM results WHERE id=?", (result_id,)
            ).fetchone()
            result = json.loads(encoded)
            (source_encoded,) = db.execute(
                "SELECT record FROM sources WHERE id=?", (field["source_id"],)
            ).fetchone()
            source = json.loads(source_encoded)
            assert source["sha256"] == result["source_sha256"] == source_sha
            assert result["schema"] == schema
            assert result["id"] == result_id and result["revision_hash"] == revision
            assert source["id"] == result["source_id"] == field["source_id"]
            assert source["name"] == field["name"]
            assert result_id not in results
            results[result_id] = result
    return results


def plot_summary(fields):
    """Independent expected ECDF quantiles and unassigned-replicate summary for QA fields."""
    observed = []
    field_summaries = []
    for field in fields:
        values = [row["mean"] for row in field["rows"]]
        field_summaries.append(
            {
                "well": field["well"],
                "name": field["name"],
                "object_count": len(values),
                "valid_object_count": len(values),
                "null_object_count": 0,
                "missing_object_count": 0,
                "mean": mean(values) if values else None,
                "biological_replicate": None,
                "reason": "missing-biological-replicate" if values else "no-valid-object-means",
            }
        )
        for row in field["rows"]:
            observed.append((row["mean"], field["well"], row["label"]))
    observed.sort(key=lambda item: item[0])
    sorted_vals = [item[0] for item in observed]

    ecdf_steps = []
    idx = 0
    total_valid = len(sorted_vals)
    while idx < total_valid:
        val = sorted_vals[idx]
        right = bisect_right(sorted_vals, val, idx)
        ecdf_steps.append([val, right / total_valid])
        idx = right

    def quantile(p):
        n = len(sorted_vals)
        pos = p * (n - 1)
        lo, hi = math.floor(pos), math.ceil(pos)
        if lo == hi:
            return sorted_vals[lo]
        return sorted_vals[lo] + (sorted_vals[hi] - sorted_vals[lo]) * (pos - lo)

    return {
        "denominators": {
            "total_objects": total_valid,
            "valid_objects": total_valid,
            "null_objects": 0,
            "missing_objects": 0,
            "field_count": len(fields),
            "valid_field_count": sum(1 for item in field_summaries if item["mean"] is not None),
            "unassigned_field_count": len(fields),
            "condition_count": 1,
            "declared_replicate_count": 0,
            "valid_replicate_count": 0,
        },
        "unique_value_count": len(ecdf_steps),
        "ecdf_steps": ecdf_steps,
        "quantiles": (
            {
                "method": "linear-interpolation-r7",
                "min": sorted_vals[0],
                "q25": quantile(0.25),
                "median": quantile(0.5),
                "q75": quantile(0.75),
                "max": sorted_vals[-1],
            }
            if sorted_vals
            else None
        ),
        "condition_mean": None,
        "condition_sd": None,
        "replicates": [],
        "fields": field_summaries,
    }


def build_oracle(training, study=None, bindings=None):
    results = saved_results(study, bindings) if study is not None else {}
    fields = []
    for well, site, name, source_sha in capture_fields(training):
        raw = read_crop(training / name, source_sha)
        labels = components(raw)
        crop_sha, labels_sha, count = ORIGINAL_GRIDS[well]
        assert sha(raw.astype("<u2", copy=False).tobytes()) == crop_sha
        assert sha(labels.astype("<u4", copy=False).tobytes()) == labels_sha
        assert int(labels.max()) == count
        field = {
            "name": name,
            "sample": f"{well} {site}",
            "well": well,
            "source_sha256": source_sha,
            "crop_pixels_sha256": crop_sha,
        }
        candidates = [binding for binding in (bindings or []) if binding["name"] == name]
        assert study is None or candidates, f"No verification binding for {name}"
        variants = candidates if study is not None else [{}]
        for binding in variants:
            assert binding.get("source_sha256", source_sha) == source_sha
            expected_labels = labels
            removed = binding.get("removed_label")
            if removed is not None:
                assert np.any(labels == removed)
                expected_labels = np.where(labels == removed, 0, labels)
            rows = measurements(raw, expected_labels)
            extra = (
                check_artifact(study, results[binding["result_id"]], expected_labels, rows)
                if study is not None
                else {}
            )
            fields.append(
                {
                    **field,
                    **binding,
                    **extra,
                    "decoded_labels_sha256": sha(
                        expected_labels.astype("<u4", copy=False).tobytes()
                    ),
                    "rows": rows,
                }
            )
    assert study is None or len(fields) == len(bindings)
    return {
        "dataset": "BBBC039v1, historically exposed training fields",
        "license": "CC0",
        "source": "https://bbbc.broadinstitute.org/BBBC039",
        "purpose": "Engineering QA of raw channel values and native coordinates",
        "condition": "Training field (QA assignment)",
        "study_label": "BBBC039 observation QA",
        "selection": SELECTION,
        "recipe": {
            "segmentation": {
                "method": "components",
                "threshold": THRESHOLD,
                "polarity": "bright",
                "min_size": MIN_SIZE,
                "exclude_border": False,
            },
            "measurement_channels": [0],
        },
        "fields": fields,
        "plot_summary": plot_summary(fields),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("training", type=Path)
    parser.add_argument("--study", type=Path)
    parser.add_argument("--bindings", type=Path)
    args = parser.parse_args()
    if (args.study is None) != (args.bindings is None):
        parser.error("--study and --bindings must be used together")
    bindings = json.loads(args.bindings.read_text()) if args.bindings is not None else None
    print(json.dumps(build_oracle(args.training, args.study, bindings), allow_nan=False))


if __name__ == "__main__":
    main()
