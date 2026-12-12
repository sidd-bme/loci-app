"""Compare exported masks and every measured object to the pinned BBBC034 native channels."""

import csv
import hashlib
import json
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

import numpy as np
import tifffile


def grid_digest(grid: np.ndarray) -> str:
    header = json.dumps(
        {"shape": list(grid.shape), "dtype": str(grid.dtype)},
        sort_keys=True,
        separators=(",", ":"),
    ).encode()
    return hashlib.sha256(header + grid.tobytes(order="C")).hexdigest()


def native_measurements(source_file: Path, provenance: dict, labels: np.ndarray):
    accepted = provenance["accepted_request"]
    assert accepted["selection"] == {
        "x": 320,
        "y": 192,
        "width": 256,
        "height": 256,
        "c": 0,
        "t": 0,
        "z": 0,
        "level": 0,
    }
    assert accepted["measurement_channels"] == [1]
    assert labels.shape == (256, 256) and labels.dtype == np.uint32
    with tifffile.TiffFile(source_file) as source:
        assert source.series[0].axes == "CYX"
        image = source.series[0].asarray()
        pixels = ET.fromstring(source.ome_metadata).find(".//{*}Pixels")
    assert image.shape == (3, 624, 924) and image.dtype == np.uint16
    assert (
        pixels.attrib["PhysicalSizeXUnit"] == pixels.attrib["PhysicalSizeYUnit"] == "µm"
    )
    dx, dy = (float(pixels.attrib[f"PhysicalSize{axis}"]) for axis in "XY")
    assert dx > 0 and dy > 0
    x, y = accepted["selection"]["x"], accepted["selection"]["y"]
    geometry = provenance["geometry"]
    assert (
        geometry["axes"] == "YX"
        and geometry["frame"] == "image"
        and geometry["unit"] == "um"
    )
    np.testing.assert_allclose(
        geometry["affine"],
        [[dx, 0, 0, x * dx], [0, dy, 0, y * dy], [0, 0, 1, 0], [0, 0, 0, 1]],
        rtol=1e-12,
        atol=0,
    )
    inference, raw = image[:2, y : y + labels.shape[0], x : x + labels.shape[1]]
    ids = set(np.unique(labels)) - {0}
    rows = provenance["measurements"]
    assert ids and len(rows) == len(ids) and ids == {row["label"] for row in rows}
    expected = {}
    for row in rows:
        mask = labels == row["label"]
        values = raw[mask].astype(np.float64)
        yy, xx = np.nonzero(mask)
        assert values.size == row["voxel_count"]
        assert row["measure_kind"] == "area" and row["measure_unit"] == "um^2"
        np.testing.assert_allclose(
            row["measure"], values.size * dx * dy, rtol=1e-12, atol=0
        )
        np.testing.assert_allclose(
            row["centroid_index"], [yy.mean(), xx.mean()], rtol=1e-12, atol=0
        )
        np.testing.assert_allclose(
            row["centroid_world_xyz"],
            [(x + xx.mean()) * dx, (y + yy.mean()) * dy, 0],
            rtol=1e-12,
            atol=0,
        )
        stats = {
            "mean": values.mean(),
            "sum": values.sum(),
            "min": values.min(),
            "max": values.max(),
            "std_population": values.std(ddof=0),
        }
        assert set(row["intensity"]) == {"source_channel_1"}
        for name, value in stats.items():
            np.testing.assert_allclose(
                row["intensity"]["source_channel_1"][name], value, rtol=1e-12, atol=0
            )
        expected[row["label"]] = (values.size, stats)
    return expected, {
        "objects": len(ids),
        "first_label": int(min(ids)),
        "measured_channel": 1,
        "mask_pixels": int(np.sum(labels > 0)),
        "statistics_per_object": sorted(stats),
        "xy_spacing_um": [dx, dy],
        "area_and_centroids_verified": True,
        "input_sha256": grid_digest(inference),
        "raw_channel_1_sha256": grid_digest(raw),
        "labels_sha256": grid_digest(labels),
    }


def verify(
    source_file: Path,
    export: Path,
    preview_digest: str,
    input_digest: str,
    raw_digest: str,
    parent_export: str | None = None,
    deleted_label: str | None = None,
) -> dict:
    receipt = json.loads((export / "result.json").read_bytes())
    assert (
        receipt["source"]["sha256"]
        == hashlib.sha256(source_file.read_bytes()).hexdigest()
    )
    result = receipt["result"]
    labels = np.load(export / "labels.npy", allow_pickle=False)
    ome_labels = tifffile.imread(export / "labels.ome.tif")
    assert ome_labels.dtype == labels.dtype
    np.testing.assert_array_equal(labels, ome_labels)
    if parent_export is None:
        assert deleted_label is None and grid_digest(labels) == preview_digest
    else:
        assert deleted_label is not None and result["kind"] == "corrected-labels"
        parent = Path(parent_export)
        parent_result = json.loads((parent / "result.json").read_bytes())["result"]
        assert result["parent_id"] == parent_result["id"]
        assert (
            result["provenance"]["correction"]["parent_revision_hash"]
            == parent_result["revision_hash"]
        )
        original = np.load(parent / "labels.npy", allow_pickle=False)
        assert grid_digest(original) == preview_digest
        remove = original == int(deleted_label)
        assert np.any(remove)
        np.testing.assert_array_equal(labels, np.where(remove, np.uint32(0), original))
    expected, numerical = native_measurements(source_file, result["provenance"], labels)
    assert numerical["raw_channel_1_sha256"] == raw_digest
    assert numerical["input_sha256"] == input_digest
    with (export / "objects.csv").open(newline="", encoding="utf-8") as handle:
        csv_rows = {int(row["label"]): row for row in csv.DictReader(handle)}
    assert csv_rows.keys() == expected.keys()
    for label, (size, stats) in expected.items():
        table_row = csv_rows[label]
        assert int(table_row["voxel_count"]) == size
        for name, value in stats.items():
            np.testing.assert_allclose(
                float(table_row[f"intensity:source_channel_1:{name}"]),
                value,
                rtol=1e-12,
                atol=0,
            )
    return {**numerical, "exact_exported_labels": True}


if __name__ == "__main__":
    print(json.dumps(verify(Path(sys.argv[1]), Path(sys.argv[2]), *sys.argv[3:])))
