"""Read the saved native output independently and verify the PNG actually displayed."""

import argparse
import hashlib
import json
import sqlite3
from contextlib import closing
from pathlib import Path

import numpy as np
from PIL import Image


def contour(labels, size):
    height, width = size
    # Nearest-neighbour mapping of native pixel centres to the PNG grid.
    y = ((np.arange(height) + 0.5) * labels.shape[0] / height).astype(int)
    x = ((np.arange(width) + 0.5) * labels.shape[1] / width).astype(int)
    grid = labels[np.ix_(y, x)].astype(np.uint32)
    padded = np.pad(grid, 1, mode="edge")
    neighbourhood = [
        padded[i : i + height, j : j + width] for i in range(3) for j in range(3)
    ]
    cross = [neighbourhood[k] for k in (1, 3, 4, 5, 7)]
    changed = np.maximum.reduce(cross) != np.minimum.reduce(cross)
    high = np.maximum.reduce(neighbourhood)
    low = np.minimum.reduce(
        [np.where(n == 0, np.uint32(2**32 - 1), n) for n in neighbourhood]
    )
    return changed & ((grid == 0) | (high != low))


def verify_contour(labels, file):
    with Image.open(file) as image:
        rgb = np.asarray(image.convert("RGB"))
    drawn = np.all(rgb == [41, 245, 201], axis=2)
    expected = contour(labels, rgb.shape[:2])
    np.testing.assert_array_equal(drawn, expected)
    return {"outline_pixels": int(expected.sum()), "compared_pixels": int(drawn.size)}


def verify_study(model, path, folder, z):
    kinds = {
        "instanseg": ["instanseg-nuclei-2d", "instanseg-cells-2d"],
        "plantseg": ["plantseg-cells-3d"],
        "microsam": ["microsam-box-2d"],
        "tapenade": ["tapenade-nuclei-3d"],
    }[model]
    with closing(
        sqlite3.connect((path / "study.sqlite3").as_uri() + "?mode=ro", uri=True)
    ) as db:
        records = [
            json.loads(row[0]) for row in db.execute("SELECT record FROM results")
        ]
    report = {}
    for i, kind in enumerate(kinds):
        (record,) = [r for r in records if r["kind"] == kind]
        descriptor = record["arrays"]["labels"]
        artifact = path / "artifacts" / (descriptor["sha256"] + ".npy")
        with artifact.open("rb") as stream:
            assert (
                hashlib.file_digest(stream, "sha256").hexdigest()
                == descriptor["sha256"]
            )
        labels = np.load(artifact, mmap_mode="r", allow_pickle=False)
        index = z - record["provenance"]["selection"]["z"]
        assert index == (labels.shape[0] // 2 if labels.ndim == 3 else 0)
        report[kind] = verify_contour(
            labels[index] if labels.ndim == 3 else labels, folder / f"preview-{i}.png"
        )
    return report


def verify_dynacell(path, folder, z):
    import tifffile

    with tifffile.TiffFile(path) as tif:
        assert tif.series[0].axes == "CZYX"
        volume = tif.series[0].asarray()
    assert z == volume.shape[1] // 2
    plane = volume[0, z].astype("float64")
    assert plane.size == 512 * 512
    low, high = (
        (0.0, 1.0)
        if plane.min() >= 0 and plane.max() <= 1
        else np.percentile(plane, [1, 99])
    )
    if not low < high:
        low, high = float(plane.min()), float(plane.max())
        if not low < high:
            low, high = 0.0, 1.0
    mapped = np.clip((plane - low) / (high - low), 0, 1).astype("float32")
    expected = np.rint(255 * mapped).astype("uint8")
    with Image.open(folder / "preview-1.png") as im:
        np.testing.assert_array_equal(np.asarray(im.convert("L")), expected)
    return {"matched_prediction_pixels": int(plane.size)}


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Enable Python assertions")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "model",
        choices=[
            "instanseg",
            "plantseg",
            "tapenade",
            "microsam",
            "dynacell",
            "mindgrab",
        ],
    )
    parser.add_argument("output", type=Path)
    parser.add_argument("folder", type=Path)
    parser.add_argument("z", type=int)
    a = parser.parse_args()
    if a.model == "mindgrab":
        import SimpleITK as sitk

        labels = sitk.GetArrayFromImage(sitk.ReadImage(str(a.output)))
        assert a.z == labels.shape[0] // 2
        report = verify_contour(labels[a.z], a.folder / "preview-1.png")
    elif a.model == "dynacell":
        report = verify_dynacell(a.output, a.folder, a.z)
    else:
        report = verify_study(a.model, a.output.resolve(strict=True), a.folder, a.z)
    print(json.dumps(report))
