"""Check a source or packaged CLI on one pinned BBBC039 capture, without engine imports."""

import argparse
import hashlib
import io
import json
import re
import sqlite3
import subprocess
import sys
import tempfile
from pathlib import Path
from uuid import NAMESPACE_URL, uuid5

import numpy as np
import tifffile
from experiment_observations_oracle import (
    SELECTION,
    capture_fields,
    components,
    measurements,
    read_crop,
    read_pixels,
)


def write_engineering_grid(source, expected_sha, image):
    # BBBC039 has no physical calibration. Unit pitch is an engineering fixture convention.
    pixels = read_pixels(source, expected_sha, require_ome=False)
    tifffile.imwrite(
        image,
        pixels,
        ome=True,
        tile=(128, 128),
        metadata={
            "axes": "YX",
            "PhysicalSizeX": 1.0,
            "PhysicalSizeXUnit": "µm",
            "PhysicalSizeY": 1.0,
            "PhysicalSizeYUnit": "µm",
            "UUID": str(
                uuid5(
                    NAMESPACE_URL,
                    "https://bbbc.broadinstitute.org/BBBC039/qa/" + expected_sha,
                )
            ),
        },
    )
    with tifffile.TiffFile(image) as tiled:
        series = tiled.series[0]
        assert tiled.is_ome and tiled.pages[0].is_tiled
        assert series.axes == "YX" and series.dtype == pixels.dtype
        np.testing.assert_array_equal(series.asarray(), pixels)


def read_indexed_grid(study, grid):
    pixels = np.empty(grid["shape"], grid["dtype"])
    covered = np.zeros(grid["shape"], dtype=bool)
    for tile in grid["tiles"]:
        descriptor = tile["artifact"]
        digest = descriptor["sha256"]
        assert re.fullmatch(r"[0-9a-f]{64}", digest)
        artifact = study / "artifacts" / (digest + ".npy")
        assert not artifact.is_symlink()
        data = artifact.read_bytes()
        assert hashlib.sha256(data).hexdigest() == digest and len(data) == descriptor["bytes"]
        block = np.load(io.BytesIO(data), allow_pickle=False)
        assert block.dtype == pixels.dtype and list(block.shape) == descriptor["shape"]
        y, x = tile["y"], tile["x"]
        h, w = block.shape
        assert 0 <= y < y + h <= pixels.shape[0] and 0 <= x < x + w <= pixels.shape[1]
        area = np.s_[y : y + h, x : x + w]
        assert not covered[area].any()
        covered[area] = True
        pixels[area] = block
    assert covered.all()
    return pixels


def check(training, directory, cli, archive=None):
    name, source_sha = capture_fields(training)[0][2:]
    source = training / name
    assert source.stat().st_size <= 2 << 20
    raw = read_crop(source, source_sha)
    reference = components(raw)
    image = directory / "A06 engineering grid.ome.tif"
    write_engineering_grid(source, source_sha, image)
    study = directory / "original.loci-study"
    archive = archive or directory / "indexed.zip"
    imported = directory / "restored.loci-study"

    def run(cmd, *args):
        return json.loads(
            subprocess.check_output([*cli, cmd, *map(str, args), "--json"], timeout=120)
        )

    def op(project, action, **request):
        if action in ("large_components_run", "large_result_delete"):
            return run(
                "submit",
                "--project",
                project,
                "--operation",
                action,
                "--request-key",
                action,
                "--request",
                json.dumps(request),
                "--run",
            )
        return run("execute", "--project", project, action, "--request", json.dumps(request))

    run("create", "--project", study, "--title", "Portable indexed A06")
    source_id = run("import", "--project", study, image)["sources"][0]["id"]
    req = {
        "source_id": source_id,
        "selection": SELECTION,
        "segmentation": {
            "method": "components",
            "threshold": 500,
            "polarity": "bright",
            "min_size": 8,
            "exclude_border": False,
        },
        "working_bytes": 256 << 20,
    }
    parent = op(study, "large_components_run", **req)["result"]

    def bind(r):
        return {"result_id": r["id"], "revision_hash": r["revision_hash"]}

    child = op(study, "large_result_delete", **bind(parent), label=1)["result"]
    receipt = run(
        "export-study",
        "--project",
        study,
        "--destination",
        archive,
        "--include-indexed-crops",
    )
    image.rename(directory / "original-offline.tif")
    run("import-study", "--archive", archive, "--destination", imported)
    records = []
    for result in (parent, child):
        pair = []
        for project in (study, imported):
            with sqlite3.connect((project / "study.sqlite3").as_uri() + "?mode=ro", uri=True) as db:
                record = json.loads(
                    db.execute("SELECT record FROM results WHERE id=?", (result["id"],)).fetchone()[
                        0
                    ]
                )
            labels = read_indexed_grid(project, record["arrays"]["labels"])
            # IDs can be assigned in tile order. Require a bijective match of every pixel.
            if result is parent:
                mapping = {
                    int(ref): int(labels[reference == ref][0]) for ref in np.unique(reference)
                }
                assert mapping[0] == 0 and len(set(mapping.values())) == len(mapping) == 60
                expected = np.array([mapping[i] for i in range(60)], dtype=np.uint32)[reference]
            else:
                expected = np.where(expected == 1, 0, expected)
            np.testing.assert_array_equal(labels, expected)
            page = op(project, "result", result_id=result["id"], offset=0, limit=100)
            rows = measurements(raw, expected)
            assert len(page["measurements"]) == len(rows) == page["total_rows"]
            for actual, oracle in zip(page["measurements"], rows, strict=True):
                assert (
                    actual["label"] == oracle["label"] and actual["voxel_count"] == oracle["pixels"]
                )
                intensity = next(iter(actual["intensity"].values()))
                assert intensity["sum"] == oracle["sum"] and intensity["mean"] == oracle["mean"]
                np.testing.assert_allclose(
                    actual["centroid_index"],
                    oracle["centroid_index"],
                    rtol=0,
                    atol=1e-10,
                )
            y, x = rows[0]["point_index"]
            assert (
                op(project, "large_result_pick", **bind(result), u=x, v=y)["label"]
                == rows[0]["label"]
            )
            assert op(
                project,
                "large_result_view",
                **bind(result),
                region={"x": 0, "y": 0, "width": 32, "height": 32},
                max_edge=64,
            )["image_shape"] == [32, 32]
            table = record["object_table"]
            assert (
                hashlib.sha256(
                    (project / "artifacts" / (table["sha256"] + ".sqlite3")).read_bytes()
                ).hexdigest()
                == table["sha256"]
            )
            pair.append(record)
        assert pair[0] == pair[1]
        records.append(
            dict(
                **bind(result),
                index_sha256=table["sha256"],
                label_sha256=record["label_sha256"],
                objects=len(rows),
            )
        )
    return {
        "publisher_capture": name,
        "capture_sha256": source_sha,
        "selection": SELECTION,
        "engineering_xy_pitch_um": 1,
        "archive": receipt,
        "revisions": records,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("training", type=Path)
    parser.add_argument("--cli", type=Path)
    parser.add_argument("--archive", type=Path, help="Retain the verified ZIP at this absent path")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        print(
            json.dumps(
                check(
                    args.training,
                    Path(temp).resolve(),
                    [str(args.cli)] if args.cli else [sys.executable, "-m", "loci_engine.cli"],
                    args.archive,
                ),
                indent=2,
            )
        )
