"""Prepare or verify the public N590 native context, independently of the Loci engine.

An explicit --prepare writes one new OME-TIFF. The source HDF5 and archived
PanSeg labels are always read-only. Coordinates in the new TIFF are context-local.
With --study, compare every saved image/label voxel and per-object measurement.
"""

import argparse
import hashlib
import json
import re
import sqlite3
from contextlib import closing
from pathlib import Path
from xml.etree import ElementTree

import h5py
import numpy as np
import tifffile

HDF5 = "N_590_final_crop_ds2.h5"
LABELS = "N590-plantseg-ds1x-multicut-labels.ome.tif"
HDF5_SHA = "81a376786759c3d115ad742b4d52af842f6ae450af9f17be7e09de1c9852754a"
LABEL_TIFF_SHA = "4885493629e480f29e35edaa4121eaba4ee08aadccafda4c5c02d80e6357998e"
RAW_SHA = "f05800ddcc1096a3bbf0131f0bd8badddcccf5e096b424128b4b43db437a60d8"
LABEL_SHA = "2e5a5272404f7f1377ec03cbdf58abcd5d6c3e187211950c2f830333431ff34a"
CROP_RAW_SHA = "291979f446f10f538ffbaae77a2e6e04236fed36f01bdf259d0308ccc6865b01"
SPACING = (0.235, 0.15, 0.15)
CONTEXT = ((53, 117), (221, 333), (329, 441))
INNER = ((8, 56), (8, 104), (8, 104))


def file_sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def array_sha(array):
    return hashlib.sha256(np.ascontiguousarray(array)).hexdigest()


def sources(root):
    assert (
        file_sha(root / HDF5) == HDF5_SHA and file_sha(root / LABELS) == LABEL_TIFF_SHA
    )
    with h5py.File(root / HDF5, "r") as h5:
        assert h5["raw"].shape == (170, 555, 770)
        raw = h5["raw"][tuple(slice(a, b) for a, b in CONTEXT)]
    labels = tifffile.imread(root / LABELS)
    assert labels.dtype == np.dtype("<u4") and labels.shape == (48, 96, 96)
    assert raw.dtype == np.uint8 and raw.shape == (64, 112, 112)
    assert array_sha(raw) == RAW_SHA and array_sha(labels) == LABEL_SHA
    return raw, labels


def prepare(path, raw):
    metadata = {
        "axes": "ZYX",
        "Name": "Arabidopsis ovule N590 native context",
        "Creator": "Loci N590 source fixture",
        "UUID": "urn:uuid:dc0ab407-6217-50a1-ac31-b8c4de471762",
        "Channel": {"Name": ["Cell-wall signal"]},
    }
    for axis, size in zip("ZYX", SPACING, strict=True):
        metadata[f"PhysicalSize{axis}"] = size
        metadata[f"PhysicalSize{axis}Unit"] = "µm"
    # An exclusive file handle preserves existing inputs, even when paths coincide.
    with path.open("xb") as stream:
        try:
            tifffile.imwrite(
                stream,
                raw,
                ome=True,
                metadata=metadata,
                photometric="minisblack",
                byteorder="<",
                compression=None,
                software=False,
                datetime=False,
            )
        except BaseException:
            path.unlink(missing_ok=True)
            raise


def verify_tiff(path, raw):
    with tifffile.TiffFile(path) as tif:
        assert len(tif.series) == 1 and tif.series[0].axes == "ZYX"
        pixels = ElementTree.fromstring(tif.ome_metadata).find(".//{*}Pixels")
        assert tuple(float(pixels.get(f"PhysicalSize{a}")) for a in "ZYX") == SPACING
        assert all(pixels.get(f"PhysicalSize{a}Unit") == "µm" for a in "ZYX")
        assert pixels.find("{*}Channel").get("Name") == "Cell-wall signal"
        np.testing.assert_array_equal(tif.asarray(), raw)


def measure(raw, labels):
    rows = []
    for identity in np.unique(labels):
        if not identity:
            continue
        mask = labels == identity
        points = np.stack(np.where(mask), axis=1)
        values = raw[mask].astype(np.float64)
        start, stop = points.min(axis=0), points.max(axis=0) + 1
        center = points.mean(axis=0)
        world = (points + 8) * SPACING
        radii = np.linalg.svd(world - world.mean(axis=0), compute_uv=False) / np.sqrt(
            len(points)
        )
        rows.append(
            {
                "label": int(identity),
                "voxel_count": len(values),
                "volume_um3": len(values) * float(np.prod(SPACING)),
                "centroid_index": center.tolist(),
                "centroid_world_xyz": world.mean(axis=0)[::-1].tolist(),
                "bbox_start": start.tolist(),
                "bbox_stop_exclusive": stop.tolist(),
                "touches_crop_border": bool(
                    (start == 0).any() or (stop == labels.shape).any()
                ),
                "principal_rms_radii": np.pad(radii, (0, 3 - len(radii))).tolist(),
                "raw": {
                    "sum": float(values.sum()),
                    "mean": float(values.mean()),
                    "max": float(values.max()),
                    "min": float(values.min()),
                    "std_population": float(values.std()),
                },
            }
        )
    assert len(rows) == 38
    for row in rows:
        center = np.array(row["centroid_world_xyz"])
        row["nearest_centroid_distance"] = min(
            np.linalg.norm(np.array(other["centroid_world_xyz"]) - center)
            for other in rows
            if other["label"] != row["label"]
        )
    return rows


def verify_study(study, source_sha, raw, labels, rows):
    db = (study / "study.sqlite3").resolve(strict=True).as_uri() + "?mode=ro"
    with closing(sqlite3.connect(db, uri=True)) as conn:
        records = [json.loads(r[0]) for r in conn.execute("SELECT record FROM results")]
    assert len(records) == 1
    result = records[0]
    assert (
        result["kind"] == "plantseg-cells-3d" and result["source_sha256"] == source_sha
    )
    for key, expected in (("image", raw), ("labels", labels)):
        sha = result["arrays"][key]["sha256"]
        assert re.fullmatch("[a-f0-9]{64}", sha)
        artifact = study / "artifacts" / (sha + ".npy")
        assert file_sha(artifact) == sha
        observed = np.load(artifact, mmap_mode="r", allow_pickle=False)
        assert observed.dtype == expected.dtype
        np.testing.assert_array_equal(observed, expected)
    actual = result["provenance"]["measurements"]
    assert len(actual) == len(rows)
    for a, e in zip(actual, rows, strict=True):
        for key in (
            "label",
            "voxel_count",
            "bbox_start",
            "bbox_stop_exclusive",
            "touches_crop_border",
        ):
            assert a[key] == e[key], (a["label"], key)
        assert (
            a["index_axes"] == "ZYX"
            and a["measure_kind"] == "volume"
            and a["measure_unit"] == "um^3"
        )
        assert a["distance_unit"] == "um"
        assert list(a["intensity"]) == ["1: Cell-wall signal"]
        for key, value in e["raw"].items():
            np.testing.assert_allclose(
                a["intensity"]["1: Cell-wall signal"][key], value, rtol=0, atol=1e-10
            )
        np.testing.assert_allclose(a["measure"], e["volume_um3"], rtol=0, atol=1e-9)
        for key in (
            "centroid_index",
            "centroid_world_xyz",
            "principal_rms_radii",
            "nearest_centroid_distance",
        ):
            np.testing.assert_allclose(a[key], e[key], rtol=0, atol=1e-9)
    return {
        "id": result["id"],
        "revision_hash": result["revision_hash"],
        "arrays": result["arrays"],
        "label_voxels_compared": labels.size,
        "raw_voxels_compared": raw.size,
        "measurement_rows_compared": len(rows),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reference", required=True, type=Path)
    parser.add_argument("--context", required=True, type=Path)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--prepare", action="store_true")
    modes.add_argument("--study", type=Path)
    args = parser.parse_args()
    root = args.reference.resolve(strict=True)
    path = args.context.resolve()
    raw, labels = sources(root)
    if args.prepare:
        if path.is_relative_to(root):
            raise ValueError(
                "Choose a fresh fixture outside the archived reference directory."
            )
        prepare(path, raw)
    verify_tiff(path, raw)
    crop = raw[tuple(slice(a, b) for a, b in INNER)]
    assert array_sha(crop) == CROP_RAW_SHA
    rows = measure(crop, labels)
    report = {
        "source_sha256": file_sha(path),
        "hdf5_sha256": HDF5_SHA,
        "label_tiff_sha256": LABEL_TIFF_SHA,
        "source_context_zyx": CONTEXT,
        "crop_in_context_zyx": INNER,
        "spacing_zyx_um": SPACING,
        "context_raw_sha256": RAW_SHA,
        "crop_raw_sha256": CROP_RAW_SHA,
        "labels_sha256": LABEL_SHA,
        "label_voxels": labels.size,
        "rows": rows,
        "crop_boundary_cells": sum(r["touches_crop_border"] for r in rows),
    }
    if args.study:
        report["saved"] = verify_study(
            args.study.resolve(strict=True), report["source_sha256"], crop, labels, rows
        )
    print(json.dumps(report, allow_nan=False))


if __name__ == "__main__":
    main()
