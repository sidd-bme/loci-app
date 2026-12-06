"""Build the Spotiflow atlas pair from the authors' TIFF, annotation CSV and a verified run.

Use the Telomeres test img_001.tif and img_001.csv in Zenodo 14914082. Run
Spotiflow 0.6.5 externally with fluo_live (release 0.6.0), on CPU, with four
tiles in each dimension, zero border exclusion and zero-radius subpixel
refinement. Supply its output CSV as the third argument. See docs/MODEL_LIBRARY.md.
"""

import argparse
import hashlib
import io
import json
from pathlib import Path

import numpy as np
import tifffile
from PIL import Image
from scipy.optimize import linear_sum_assignment
from scipy.spatial.distance import cdist

MODEL_ID = "spotiflow-fluo-live"
ROOT = Path(__file__).resolve().parents[2]
DESTINATION = ROOT / "desktop/src/renderer/model-zoo/examples" / MODEL_ID
DIGESTS = {
    "img_001.tif": "ade8454962a1c4ea6cb4a34447434d66378ecf2b292fcf7e04432305dec45cef",
    "img_001.csv": "da98ed987db5f8effd6b31dae6264843be9b3dd7a418e8874646816bea86cea0",
    "detections.csv": "8bd5c6c4925c07b7215ee1eed280b675a547a4257ad5522d0cf99ee6ec17c068",
}


def verified(path, name):
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != DIGESTS[name]:
        raise ValueError(f"Unexpected bytes for {name}")
    return data


def render(field, points):
    y0, x0, size, zoom = 736, 72, 224, 2
    in_crop = np.all((points >= (y0, x0)) & (points < (y0 + size, x0 + size)), axis=1)
    centers = points[in_crop] - (y0, x0)
    assert len(centers) == 92
    windowed = np.clip(
        (field[y0 : y0 + size, x0 : x0 + size].astype(float) - 100) / 40, 0, 1
    )
    raw = (
        np.round(255 * windowed)
        .astype(np.uint8)
        .repeat(zoom, axis=0)
        .repeat(zoom, axis=1)
    )
    rgb = np.repeat(raw[..., None], 3, axis=-1)
    # Native integer pixel centers align with the centers of their displayed pixel blocks.
    axis = (np.arange(size * zoom) + 0.5) / zoom - 0.5
    alpha = np.zeros(raw.shape)
    for y, x in centers:
        iy = np.flatnonzero(np.abs(axis - y) < 4)
        ix = np.flatnonzero(np.abs(axis - x) < 4)
        dist = np.hypot(axis[iy, None] - y, axis[None, ix] - x)
        ring = np.clip((0.63 - np.abs(dist - 2.9)) * zoom, 0, 1)
        where = np.ix_(iy, ix)
        alpha[where] = np.maximum(alpha[where], ring)
    overlay = np.rint(
        rgb * (1 - alpha[..., None]) + np.array([86, 228, 194]) * alpha[..., None]
    ).astype(np.uint8)
    assert np.array_equal(rgb[alpha == 0], overlay[alpha == 0])
    return Image.fromarray(rgb), Image.fromarray(overlay)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("source_tiff", "authors_csv", "prediction_csv"):
        parser.add_argument(name, type=Path)
    parser.add_argument("--output", type=Path, default=DESTINATION)
    args = parser.parse_args()
    raw = tifffile.imread(io.BytesIO(verified(args.source_tiff, "img_001.tif")))
    truth = np.genfromtxt(
        io.BytesIO(verified(args.authors_csv, "img_001.csv")), delimiter=",", names=True
    )
    predictions = np.genfromtxt(
        io.BytesIO(verified(args.prediction_csv, "detections.csv")),
        delimiter=",",
        names=True,
    )
    assert raw.shape == (1024, 1024) and raw.dtype == np.uint16
    assert truth.dtype.names == ("y", "x") and predictions.dtype.names == (
        "y",
        "x",
        "intensity",
        "probability",
    )
    gt = np.column_stack([truth["y"], truth["x"]])
    pts = np.column_stack([predictions["y"], predictions["x"]])
    distances = cdist(gt, pts)
    i, j = linear_sum_assignment(np.where(distances <= 3, distances**2, 1e9))
    retained = distances[i, j][distances[i, j] <= 3]
    assert (len(pts), len(gt), len(retained)) == (921, 914, 878)
    assert round(float(np.median(retained)), 3) == 0.108
    original, overlay = render(raw, pts)
    args.output.mkdir(exist_ok=True, parents=True)
    files = {}
    for name, image in (
        ("original.webp", original),
        ("overlay.webp", overlay),
        ("thumbnail.webp", overlay.resize((224, 224), Image.Resampling.LANCZOS)),
    ):
        target = args.output / name
        image.save(target, format="WEBP", lossless=True, method=6)
        files[name] = {
            "sha256": hashlib.sha256(target.read_bytes()).hexdigest(),
            "dimensionsXY": list(image.size),
        }
    credit = {
        "modelId": MODEL_ID,
        "modelVersion": "fluo_live 0.6.0 · Spotiflow 0.6.5",
        "kind": "prediction",
        "subject": "Telomeres in a live HeLa fluorescence field. The displayed crop contains 92 predicted centers.",
        "attribution": "Albert Dominguez Mantes and coauthors, Spotiflow manuscript dataset. Loci rendered one crop and overlaid the centers returned by the released detector.",
        "imageLicense": "BSD-3-Clause (Spotiflow manuscript dataset)",
        "licenseUrl": "https://opensource.org/license/bsd-3-clause",
        "sourceUrl": "https://doi.org/10.5281/zenodo.14914082",
        "sourceAssetUrl": "https://zenodo.org/records/14914082/files/spotiflow_datasets.zip",
        "publicationUrl": "https://doi.org/10.1038/s41592-025-02662-x",
        "displayTransform": "Both panels show Y 736–959 and X 72–295 of the same YX image at a shared linear display window of 100–140 recorded intensity units. Each ring is centered on a returned CSV position; its radius of 2.9 pixels is a display choice.",
        "predictionOrigin": "External CPU inference with the released fluo_live best checkpoint on the entire test image. Of 921 predictions, 878 matched one of 914 manual annotations within 3 native pixels; the matched median distance was 0.108 px.",
        "imageLabel": "Telomere fluorescence",
        "comparisonLabel": "Predicted spot centers",
        "sourceMember": "datasets/telomeres/test/img_001.tif",
        "annotationMember": "datasets/telomeres/test/img_001.csv",
        "sourceShapeYX": [1024, 1024],
        "cropYXHW": [736, 72, 224, 224],
        "nativePixelSizeMicrometersFromSupplement": 0.11,
        "modelArchiveSha256": "4d29f6874bc6ecbcacf760e2fb34d3547c0ec899ad449415fcbfd8637f32e729",
        "weightsSha256": "9ffe622630950c888514a173990cb76dad8a578946481b112d7a701ce5d16278",
        "csvColumns": ["y", "x", "intensity", "probability"],
        "sourceFiles": DIGESTS,
        "files": files,
        "reproduction": "Run scripts/fixtures/spotiflow_telomeres.py with the source TIFF, original annotations and the external CLI CSV. See docs/MODEL_LIBRARY.md for the exact invocation.",
    }
    (args.output / "credit.json").write_text(
        json.dumps(credit, indent=2, ensure_ascii=False) + "\n"
    )


if __name__ == "__main__":
    main()
