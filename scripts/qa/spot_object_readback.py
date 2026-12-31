"""Check both public SUT509 exports against TIFF pixels, without Loci engine imports."""

import argparse
import csv
import hashlib
import io
import json
import math
import zipfile
from collections import Counter
from pathlib import Path

import numpy as np
import tifffile

from scripts.fixtures.spot_objects import MANUAL_CSV_SHA256, PIXELS, SEGM_SHA256
from scripts.fixtures.stack_spots import IMAGE, XML, digest, reference


def encoded(obj):
    return json.dumps(
        obj, sort_keys=True, separators=(",", ":"), allow_nan=False
    ).encode()


def contents(archive):
    with zipfile.ZipFile(archive) as z:
        names = ["counts.json", "objects.csv", "peaks.csv", "provenance.json"]
        assert sorted(z.namelist()) == sorted([*names, "manifest.json"])
        manifest = json.loads(z.read("manifest.json"))
        assert manifest["schema"] == "loci.stack-spot-counts-archive/v1"
        assert manifest["sha256"] == {
            k: hashlib.sha256(z.read(k)).hexdigest() for k in names
        }
        view = json.loads(z.read("counts.json"))
        provenance = json.loads(z.read("provenance.json"))
        objects, peaks = (
            list(csv.DictReader(io.StringIO(z.read(k).decode())))
            for k in ("objects.csv", "peaks.csv")
        )
    return manifest, view, provenance, objects, peaks


def check_history(view, provenance, request):
    for role in ("spots", "labels"):
        assert view[role]["review"] == "reviewed"
        history = provenance[role]["history"]
        (event,) = history["events"]
        sha = hashlib.sha256(encoded(event)).hexdigest()
        assert sha == history["current_sha256"] == view[role]["review_sha256"]
        assert (
            event["disposition"] == "reviewed"
            and event["previous_review_sha256"] is None
        )
        for k in ("result_id", "revision_hash"):
            assert request[role][k] == history[k] == event[k] == view[role][k]


def check_grid(path, expected, view, reference_peaks, image):
    with tifffile.TiffFile(path) as tif:
        grid = tif.asarray()
        assert tif.series[0].axes == expected["axes"]
    axes = "YX" if view["mode"] == "footprint" else "ZYX"
    assert axes == expected["axes"] and grid.shape == image.shape[-len(axes) :]
    assert digest(path) == view["labels"]["external_sha256"] == expected["sha256"]
    header = encoded({"dtype": "<u4", "shape": list(grid.shape)})
    h = hashlib.sha256(b"loci-label-array-v1\0" + header + b"\0")
    h.update(grid.astype("<u4").tobytes())
    assert h.hexdigest() == view["labels"]["label_sha256"]
    assert set(np.unique(grid)) == {0, *map(int, expected["counts"])}
    ids = [int(grid[tuple(p["zyx"][-grid.ndim :])]) for p in reference_peaks]
    assert ids == expected["assignments"] == view["assignments"]
    return ids


def check_export(folder, inputs, receipt, mode, expected, image, peaks, spacing):
    report = receipt["objects"][mode]
    name = "footprints" if mode == "footprint" else "volumes"
    path = folder / f"{mode}.zip"
    assert digest(path) == report["sha256"] == digest(folder / f"cli-{mode}.zip")
    manifest, view, provenance, objects, rows = contents(path)
    request = manifest["request"]
    assert view == json.loads((folder / f"cli-{mode}.json").read_text())
    assert view["schema"] == "loci.stack-spot-counts/v1"
    assert view["source_sha256"] == receipt["source"]
    assert view["mode"] == request["mode"] == mode
    assert view["rule"] == manifest["rule"]
    assert request["labels"] == report["labels"]
    assert request["spots"] == report["spots"]
    assert request["spots"]["revision_hash"] == receipt["revision"]
    assert request["spots"]["result_id"] == receipt["result"]
    assert (
        view["counts_sha256"]
        == request["counts_sha256"]
        == hashlib.sha256(
            encoded({k: v for k, v in view.items() if k != "counts_sha256"})
        ).hexdigest()
    )
    check_history(view, provenance, request)
    assert view["selection"] == {
        "level": 0,
        "c": 0,
        "t": 0,
        "x": 0,
        "y": 0,
        "z": 0,
        "z_stop": 15,
        "width": 700,
        "height": 700,
    }
    assert view["series"] == 0
    assert view["geometry"]["axes"] == "ZYX" and view["geometry"]["unit"] == "um"
    np.testing.assert_allclose(
        view["geometry"]["affine"], np.diag([*spacing[::-1], 1]), rtol=1e-12
    )
    region = view["labels"]["selection"]
    if mode == "volume":
        assert region == view["selection"]
    else:
        assert 0 <= region["z"] < 15 and "z_stop" not in region
        assert {**region, "z": 0, "z_stop": 15} == view["selection"]
    grid = inputs / f"{name}.tif"
    ids = check_grid(grid, expected, view, peaks, image)
    tally = Counter(ids)
    assert report["outside"] == expected["outside_count"] == view["outside"] == tally[0]
    totals = {int(i): tally[int(i)] for i in expected["counts"]}
    assert {str(i): n for i, n in totals.items()} == expected["counts"]
    assert len(totals) == report["object_count"]
    assert report["zero"] == sum(n == 0 for n in totals.values())
    assert objects == [
        {"mode": mode, "object_id": str(i), "peak_count": str(n)}
        for i, n in sorted(totals.items())
    ]
    assert view["objects"] == [
        {"label": i, "count": n} for i, n in sorted(totals.items())
    ]
    for rank, (ref, point, row, label) in enumerate(
        zip(peaks, view["spots"]["points"], rows, ids, strict=True), 1
    ):
        z, y, x = ref["zyx"]
        assert row["mode"] == mode and int(row["object_id"]) == label
        assert int(row["peak_id"]) == point["label"] == rank
        assert [point[k] for k in ["z_index", "y_px", "x_px"]] == [z, y, x]
        assert point["raw"] == image[z, y, x] == ref["raw"]
        assert math.isclose(point["response"], ref["response"], rel_tol=0, abs_tol=1e-9)
        for key in ("raw", "response", "z_index", "y_px", "x_px"):
            assert float(row[key]) == point[key]
        world = [a * b for a, b in zip((z, y, x), spacing, strict=True)][::-1]
        np.testing.assert_allclose(point["world_xyz"], world, rtol=1e-12)
    return {
        **report,
        "grid": expected["sha256"],
        "assignments": ids,
        "counts_sha256": view["counts_sha256"],
    }


def verify(folder, oracle, inputs):
    if not __debug__:
        raise RuntimeError("Run readback with assertions enabled")
    receipt = json.loads((folder / "receipt.json").read_text())
    expected = json.loads((inputs / "expected.json").read_text())
    data = json.loads(oracle.read_text())
    assert receipt["status"] == "passed" and receipt["objects"]["reopened"] is True
    assert data["original"] == IMAGE and data["xml"] == XML
    assert expected["segm_npz_sha256"] == SEGM_SHA256
    assert expected["manual_csv_sha256"] == MANUAL_CSV_SHA256
    assert digest(oracle) == expected["oracle_sha256"]
    path = oracle.with_name("SUT509-P1-Cy3.ome.tif")
    assert (
        digest(path)
        == data["image_sha256"]
        == expected["stack_image_sha256"]
        == receipt["source"]
    )
    image = tifffile.imread(path)
    assert (
        hashlib.sha256(image.astype("<u2", copy=False).tobytes()).hexdigest() == PIXELS
    )
    spacing = data["spacing_zyx_um"]
    _, peaks = reference(image, spacing)
    assert len(peaks) == 11
    for name, sha in receipt["screenshots"].items():
        assert digest(folder / f"{name}.png") == sha
    return {
        mode: check_export(
            folder, inputs, receipt, mode, expected[name], image, peaks, spacing
        )
        for mode, name in (("footprint", "footprints"), ("volume", "volumes"))
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("oracle", type=Path)
    parser.add_argument("inputs", type=Path)
    args = parser.parse_args()
    print(json.dumps(verify(args.folder, args.oracle, args.inputs), indent=2))
