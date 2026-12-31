"""Independent readback for the public 10x Xenium Prime mouse-brain section.

Use an isolated QA environment with PyArrow, h5py, NumPy, tifffile, imagecodecs
and Zarr. No Loci imports. Only this exact public input may be unpacked.
"""

import argparse
import base64
import hashlib
import json
import shutil
import tempfile
import zipfile
from collections import Counter
from pathlib import Path
from xml.etree import ElementTree

import h5py
import numpy as np
import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq
import tifffile
import zarr

SOURCE = "d624a46a468596969b7021dc12b0fa09690b92f741e6d51642183da8e45a3729"
BLOCK = 1024
N = 208


def digest(value):
    raw = json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(raw.encode()).hexdigest()


def extract(archive, member, scratch):
    path = scratch / Path(member).name
    with archive.open(member) as source, path.open("xb") as dest:
        shutil.copyfileobj(source, dest, 1024 * 1024)
    return path


def raster(value, dtype="u1"):
    return np.frombuffer(base64.urlsafe_b64decode(value), dtype=dtype).reshape(N, N)


def verify_images(archive, scratch, field, box):
    for index in range(4):
        path = extract(
            archive, f"morphology_focus/morphology_focus_{index:04}.ome.tif", scratch
        )
        with tifffile.TiffFile(path) as tif:
            pixels = ElementTree.fromstring(tif.ome_metadata).find(".//{*}Pixels")
            name = pixels.findall("{*}Channel")[index].get("Name")
            for axis in "XY":
                assert float(pixels.get(f"PhysicalSize{axis}")) == field["pixel_size"]
                assert pixels.get(f"PhysicalSize{axis}Unit") == "µm"
            with tif.pages[0].aszarr() as store:
                plane = zarr.open(store, mode="r")
                assert plane.shape == (field["height"], field["width"])
                np.testing.assert_array_equal(
                    plane[box], raster(field["stains"][name], "<u2")
                )
        path.unlink()


def write_block_keys(batch, ids, features, scratch, quality):
    # Keep one uint32 per assigned Q20 detection on disk, sorted into groups
    # of 1,024 cells. This avoids materializing a dense 13,780 × 63,173 array.
    cells = pc.index_in(batch.column("cell_id"), value_set=ids)
    assert cells.null_count == 0
    cells = cells.to_numpy()
    chosen = (cells > 0) & quality
    idx = pc.index_in(batch.column("feature_name"), value_set=features)
    assert idx.null_count == 0
    keys = ((cells[chosen] - 1) * len(features) + idx.to_numpy()[chosen]).astype("<u4")
    keys.sort()
    buckets, starts = np.unique(keys // (BLOCK * len(features)), return_index=True)
    for bucket, a, b in zip(buckets, starts, [*starts[1:], len(keys)], strict=True):
        with (scratch / f"{bucket}.bin").open("ab") as stream:
            keys[a:b].tofile(stream)
    return cells


def verify_matrix(matrix, scratch, gene):
    nfeatures, ncells = matrix["shape"][:].tolist()
    ptr = matrix["indptr"][:]
    total = genes = 0
    for start in range(0, ncells, BLOCK):
        stop = min(ncells, start + BLOCK)
        path = scratch / f"{start // BLOCK}.bin"
        keys, counts = np.unique(np.fromfile(path, dtype="<u4"), return_counts=True)
        sl = slice(ptr[start], ptr[stop])
        indices = matrix["indices"][sl]
        values = matrix["data"][sl]
        cols = np.repeat(np.arange(start, stop), np.diff(ptr[start : stop + 1]))
        np.testing.assert_array_equal(keys, cols * nfeatures + indices)
        np.testing.assert_array_equal(counts, values)
        total += int(counts.sum())
        genes += int(counts[gene[indices]].sum())
    return {
        "cells": ncells,
        "features": nfeatures,
        "nonzero": int(ptr[-1]),
        "assigned": total,
        "genes": genes,
        "other": total - genes,
    }


def scan(scratch, field, matrix, masks, whole):
    x, y, factor = field["x"], field["y"], field["pixels_per_um"]
    hits = []
    table = pq.ParquetFile(scratch / "transcripts.parquet")
    ids = pa.array(["UNASSIGNED", *matrix["barcodes"].asstr()[:]])
    features = pa.array(matrix["features/name"].asstr()[:])
    gene = matrix["features/feature_type"].asstr()[:] == "Gene Expression"
    if whole:
        # For this fixture labels fit uint16. Only map the mask during this scan.
        assert len(ids) <= 65536 and len(ids) * len(features) < 2**31
        plane = np.memmap(scratch / "raster", mode="w+", shape=masks.shape, dtype="<u2")
        for start in range(0, masks.shape[0], masks.chunks[0]):
            rows = slice(start, start + masks.chunks[0])
            strip = masks[rows, :]
            assert strip.max() < len(ids)
            plane[rows] = strip
        plane.flush()
    seen = low = outside = disagreements = 0
    columns = [
        "transcript_id",
        "x_location",
        "y_location",
        "z_location",
        "feature_name",
        "is_gene",
        "cell_id",
        "qv",
    ]
    for batch in table.iter_batches(
        batch_size=200000, columns=columns, use_threads=False
    ):
        seen += batch.num_rows
        px = np.floor(
            batch.column("x_location").to_numpy().astype(float) * factor
        ).astype(int)
        py = np.floor(
            batch.column("y_location").to_numpy().astype(float) * factor
        ).astype(int)
        take = np.flatnonzero((px >= x) & (px < x + N) & (py >= y) & (py < y + N))
        if len(take):
            hits.extend(batch.take(pa.array(take)).to_pylist())
        if whole:
            q20 = batch.column("qv").to_numpy() >= 20
            assigned = write_block_keys(batch, ids, features, scratch, q20)
            assert (
                px.min() >= 0
                and px.max() < plane.shape[1]
                and py.min() >= 0
                and py.max() < plane.shape[0]
            )
            disagreements += int(np.count_nonzero(plane[py, px] != assigned))
            low += int((~q20).sum())
            outside += int(((assigned == 0) & q20).sum())
    assert seen == table.metadata.num_rows == 188540362
    report = {"transcripts": seen}
    if whole:
        del plane
        report.update(verify_matrix(matrix, scratch, gene))
        report.update(
            below_q20=low, unassigned=outside, mask_disagreements=disagreements
        )
        assert report["assigned"] + low + outside == seen
        assert disagreements == 0, report
    return hits, report


def verify_assignments(doc, rows, labels):
    field, result = doc["source"], doc["result"]
    ids = [None] + [c["id"] for c in field["cells"]]
    masks = [raster(field["mask"]), raster(doc["edit"]["mask"])]
    np.testing.assert_array_equal(
        np.array([0] + [c["label"] for c in field["cells"]])[masks[0]], labels
    )
    changed = masks[0] != masks[1]
    assert np.count_nonzero(changed) == result["changed_pixels"]
    by_id = {row[0]: row for row in field["molecules"]}
    assert len(by_id) == len(rows) == len(field["molecules"])
    features = field["features"]
    gene = {f["id"] for f in features if f["kind"] == "Gene Expression"}
    counts = {side: {i: Counter() for i in ids} for side in ("before", "after")}
    moves = {}
    low = 0
    for p in rows:
        uid = str(p["transcript_id"])
        _, g, owner, x, y, z, q = by_id.pop(uid)
        marker = features[g]["id"]
        assert (x, y, z, q) == (
            p["x_location"],
            p["y_location"],
            p["z_location"],
            p["qv"],
        )
        assert (features[g]["label"], marker in gene) == (
            p["feature_name"],
            p["is_gene"],
        )
        i = int(y * field["pixels_per_um"]) - field["y"]
        j = int(x * field["pixels_per_um"]) - field["x"]
        old, new = (ids[m[i, j]] for m in masks)
        assert old == ids[owner + 1] and (old or "UNASSIGNED") == p["cell_id"]
        if old != new:
            moves[uid] = {
                "transcript": uid,
                "feature": marker,
                "quality": q,
                "before": old,
                "after": new,
            }
        if q >= 20:
            counts["before"][old][marker] += 1
            counts["after"][new][marker] += 1
        else:
            low += 1
    assert len(moves) == len(result["changes"])
    assert moves == {row["transcript"]: row for row in result["changes"]}
    for side, matrix in counts.items():
        outside = sum(matrix[None].values())
        total = len(rows) - low - outside
        coding = sum(
            v for cell in ids[1:] for k, v in matrix[cell].items() if k in gene
        )
        assert result[side] == {
            "assigned": total,
            "unassigned": outside,
            "below_q20": low,
            "genes": coding,
            "other": total - coding,
        }
    affected = {ids[k] for m in masks for k in np.unique(m[changed]) if k}
    assert affected == {row["cell"] for row in result["cells"]}
    for row in result["cells"]:
        cell = row["cell"]
        start, end = (counts[side][cell] for side in ("before", "after"))
        for side, mask, values in zip(
            ("before", "after"), masks, (start, end), strict=True
        ):
            genes = sum(values[g] for g in values if g in gene)
            assert row[side] == {
                "area_px": int((mask == ids.index(cell)).sum()),
                "genes": genes,
                "other": sum(values.values()) - genes,
            }
        assert {
            change["feature"]: (change["before"], change["after"])
            for change in row["features"]
        } == {
            k: (start[k], end[k])
            for k in start.keys() | end.keys()
            if start[k] != end[k]
        }
    q20 = [m for m in moves.values() if m["quality"] >= 20]
    return {
        "before": result["before"],
        "after": result["after"],
        "moved": len(moves),
        "moved_q20": len(q20),
        "transferred": sum(bool(m["before"] and m["after"]) for m in q20),
        "newly_assigned": sum(m["before"] is None for m in q20),
        "newly_unassigned": sum(m["after"] is None for m in q20),
    }


def verify(archive, scratch, doc, whole):
    field = doc["source"]
    exp = json.loads(archive.read("experiment.xenium"))
    assert field["size"] == N and field["sha256"] == SOURCE
    assert (
        field["pixel_size"] == exp["pixel_size"]
        and field["version"] == exp["analysis_sw_version"]
    )
    x, y = field["x"], field["y"]
    box = np.s_[y : y + N, x : x + N]
    verify_images(archive, scratch, field, box)
    for member in [
        "cells.parquet",
        "transcripts.parquet",
        "cells.zarr.zip",
        "cell_feature_matrix.h5",
    ]:
        extract(archive, member, scratch)
    cells = pq.read_table(scratch / "cells.parquet")
    ids = cells["cell_id"].to_pylist()
    with (
        zarr.storage.ZipStore(scratch / "cells.zarr.zip", mode="r") as store,
        h5py.File(scratch / "cell_feature_matrix.h5", "r") as h,
    ):
        matrix = h["matrix"]
        assert ids == matrix["barcodes"].asstr()[:].tolist()
        features = matrix["features"]
        assert field["features"] == [
            {"id": i, "label": n, "kind": k}
            for i, n, k in zip(
                *(features[key].asstr()[:] for key in ("id", "name", "feature_type")),
                strict=True,
            )
        ]
        z = zarr.open_group(store, mode="r")
        factor = field["pixels_per_um"]
        np.testing.assert_array_equal(
            z["masks/homogeneous_transform"][:], np.diag([factor, factor, 1, 1])
        )
        masks = z["masks/1"]
        labels = masks[box]
        complete = 0
        for cell in field["cells"]:
            k = cell["label"] - 1
            assert cell["id"] == ids[k]
            area = round(cells["cell_area"][k].as_py() / field["pixel_size"] ** 2)
            assert area == cell["area_px"]
            where = labels == k + 1
            full = np.count_nonzero(where[1:-1, 1:-1]) == area
            assert cell["complete"] == full
            if full:
                complete += 1
                a, b = matrix["indptr"][k : k + 2]
                pairs = np.column_stack([matrix["indices"][a:b], matrix["data"][a:b]])
                assert pairs.tolist() == cell["counts"]
                assert pairs[:, 1].sum() == cells["total_counts"][k].as_py()
        rows, report = scan(scratch, field, matrix, masks, whole)
        checked = verify_assignments(doc, rows, labels)
        return {
            "section": report,
            "field": dict(
                center=field["center"],
                complete=complete,
                partial=len(field["cells"]) - complete,
                stains=len(field["stains"]),
                detections=len(rows),
                **checked,
            ),
        }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("section", type=Path)
    parser.add_argument("comparison", type=Path)
    parser.add_argument("--whole-section", action="store_true")
    parser.add_argument("--scratch", required=True, type=Path)
    args = parser.parse_args()
    if not __debug__:
        raise RuntimeError("Use Python without -O to enable the readback assertions.")
    with args.section.open("rb") as stream:
        assert hashlib.file_digest(stream, "sha256").hexdigest() == SOURCE
    doc = json.loads(args.comparison.read_bytes())
    assert doc["schema"] == "loci.boundary-comparison/v1"
    assert doc["content_sha256"] == digest(
        {k: v for k, v in doc.items() if k != "content_sha256"}
    )
    assert doc["source_field_sha256"] == digest(doc["source"])
    with (
        tempfile.TemporaryDirectory(dir=args.scratch) as tmp,
        zipfile.ZipFile(args.section) as archive,
    ):
        result = verify(archive, Path(tmp), doc, args.whole_section)
    print(
        json.dumps(
            dict(source_sha256=SOURCE, comparison_sha256=digest(doc), **result),
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
