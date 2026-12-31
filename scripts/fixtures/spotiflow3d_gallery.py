"""Plot MDN1 from the mdn1/ output of scripts/qa/spotiflow3d_compare.py.

Pass that directory and a new destination. No inference, downloads or resampling
of model inputs. Both panels share an identical native-field Z maximum view.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import sys
from pathlib import Path

import numpy as np
import tifffile
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "engine/src"))
from loci_engine.spotiflow3d import MODELS  # noqa: E402

ORIGINAL = "MMY116_2c_ACT1_MDN1_7_s10_MDN1.tif"
DIGESTS = {
    "spotiflow-synth-3d": "308ced11e2315fe043c2cbfbf8fd54919f69b8b10b0bd7c388edad65b07a07ac",
    "spotiflow-smfish-3d": "e597d575cfca53ece40fb90c509bf1247c99fef98c91748ec68ba5c7c8fe3911",
}
CROP = "ffe9abd64943831087753517e288d0fd6a901a37a3af4ed913dd684f225930fd"


def verified(path, expected):
    contents = path.read_bytes()
    if hashlib.sha256(contents).hexdigest() != expected:
        raise ValueError(f"Unexpected {path.name} identity")
    return contents


def plot(raw, points, zoom=3):
    # Integer coordinates are voxel centers. Preserve the subpixel offsets.
    window = np.clip((raw.max(axis=0).astype(float) - 940) / 320, 0, 1)
    pixels = np.rint(255 * window).astype(np.uint8).repeat(zoom, 0).repeat(zoom, 1)
    y, x = [(np.arange(n) + 0.5) / zoom - 0.5 for n in pixels.shape]
    alpha = np.zeros(pixels.shape)
    for p in points:
        assert raw[p["z_index"], p["y_px"], p["x_px"]] == p["raw"]
        iy = np.flatnonzero(np.abs(y - p["y"]) < 4)
        ix = np.flatnonzero(np.abs(x - p["x"]) < 4)
        distance = np.hypot(y[iy, None] - p["y"], x[None, ix] - p["x"])
        ring = np.clip((0.62 - np.abs(distance - 2.55)) * zoom, 0, 1)
        at = np.ix_(iy, ix)
        alpha[at] = np.maximum(alpha[at], ring)
    rgb = np.repeat(pixels[..., None], 3, axis=-1)
    overlay = np.rint(
        rgb * (1 - alpha[..., None]) + np.array([86, 228, 194]) * alpha[..., None]
    ).astype(np.uint8)
    assert np.array_equal(rgb[alpha == 0], overlay[alpha == 0])
    return Image.fromarray(rgb), Image.fromarray(overlay)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mdn1", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    source = json.loads(
        verified(
            args.mdn1 / "source.json",
            "770f08e34b9126f6dc7de8713d87aed3bba3c9942ba84c25e466b6ae9f5fd586",
        )
    )
    raw = tifffile.imread(io.BytesIO(verified(args.mdn1 / "raw.ome.tif", CROP)))
    assert list(raw.shape) == source["shape_zyx"] and source["original"] == ORIGINAL
    for key, digest in DIGESTS.items():
        model = MODELS[key]
        points = json.loads(verified(args.mdn1 / (key + ".json"), digest))
        original, overlay = plot(raw, points)
        dest = args.destination / key
        dest.mkdir(parents=True, exist_ok=False)
        files = {}
        for name, panel in [
            ("original", original),
            ("overlay", overlay),
            ("thumbnail", plot(raw, points, 1)[1]),
        ]:
            target = dest / (name + ".webp")
            panel.save(target, lossless=True, method=6)
            files[target.name] = {
                "sha256": hashlib.sha256(target.read_bytes()).hexdigest(),
                "dimensionsXY": list(panel.size),
            }
        credit = {
            "modelId": key,
            "modelVersion": f"{model.artifact_id} {model.version} best",
            "kind": "prediction",
            "subject": f"Yeast smFISH, MDN1 position 1. {len(points)} candidates across 25 planes.",
            "attribution": (
                "Padovani et al., SpotMAX, BioImage Archive S-BIAD3750. Loci plotted a crop "
                "and the model centers."
            ),
            "imageLicense": source["license"],
            "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
            "sourceUrl": "https://doi.org/10.6019/S-BIAD3750",
            "sourceAssetUrl": "https://www.ebi.ac.uk/biostudies/bioimages/studies/S-BIAD3750",
            "sourceMember": source["directory"] + ORIGINAL,
            "publicationUrl": "https://doi.org/10.1126/sciadv.adw3811",
            "modelPublication": "https://doi.org/" + model.doi,
            "imageLabel": "MDN1 · Z maximum",
            "comparisonLabel": f"{len(points)} candidates",
            "displayTransform": (
                "Maximum of 25 Z planes. Linear grayscale from 940 to 1260, enlarged 3×. "
                "Rings show fractional XY centers at all depths, with a display radius of "
                "2.55 pixels."
            ),
            "predictionOrigin": (
                "Loci CPU inference on a native 25 × 160 × 192 block, score above "
                f"{model.threshold}. The model saw all planes. Detector differences do not "
                "establish accuracy."
            ),
            "modelArchiveSha256": model.sha256,
            "weightsSha256": model.best_sha256,
            "shapeZYX": list(raw.shape),
            "startZYX": source["start_zyx"],
            "spacingZYXum": source["spacing_zyx_um"],
            "candidateCount": len(points),
            "sourceFiles": {
                ORIGINAL: source["sha256"][ORIGINAL],
                "raw.ome.tif": CROP,
                key + ".json": digest,
            },
            "files": files,
            "reproduction": (
                "scripts/fixtures/spotiflow3d_gallery.py with the mdn1 output documented in "
                "docs/design/SPOTIFLOW3D.md"
            ),
        }
        (dest / "credit.json").write_text(
            json.dumps(credit, indent=2, ensure_ascii=False) + "\n"
        )


if __name__ == "__main__":
    main()
