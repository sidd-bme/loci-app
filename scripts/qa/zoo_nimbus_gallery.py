"""Render Nimbus scores on the exact original CC0 CellBinDB mIF field and labels."""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
import tifffile
from loci_engine import zoo_nimbus, zoo_specialists
from PIL import Image, features
from skimage.segmentation import find_boundaries

FIELD = "X98655X5-x10240_y15360_w256_h256"
SOURCE = "f9dc634d9aa0777b6bc2562a70a3919eca3778822df57a757af9be0fb39c4b04"
LABELS = "82a6e0087b84d513dc2ef587fe812938a1110f6c42c87ccd07ae83e05796967d"
SCORES = "8fed806892ece059ef4855eab7aa6c6189d54c7c7db786000d34487f6467c3f1"
# Display-only, increasing luminance. Each cell keeps the same score over its interior.
RAMP = [[42, 28, 102], [59, 78, 170], [17, 147, 163], [89, 208, 153], [255, 230, 96]]


def pixels(path, expected):
    if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
        raise ValueError("Use the pinned CellBinDB TIFF without conversion.")
    return tifffile.imread(path)


def render(raw, labels, result):
    light = np.clip((raw.astype(float) - 8) / (213 - 8), 0, 1)
    original = np.repeat(light[..., None], 3, axis=-1) * 255
    palette = np.zeros((79, 3))
    for channel, values in enumerate(zip(*RAMP, strict=True)):
        palette[result.object_ids, channel] = np.interp(
            result.scores, np.linspace(0.5, 0.9, len(RAMP)), values
        )
    inside = (labels > 0) & ~find_boundaries(labels, mode="inner", connectivity=1)
    overlay = original.copy()
    overlay[inside] = (palette[labels] * 0.80 + original * 0.20)[inside]
    return {"original": original, "overlay": overlay, "thumbnail": overlay}


def gallery(directory, out):
    raw = pixels(directory / f"{FIELD}-img.tif", SOURCE)
    labels = pixels(directory / f"{FIELD}-instancemask.tif", LABELS)
    model = zoo_specialists.profile("nimbus-v1")
    result = zoo_nimbus.predict(
        model.checkpoint.read(),
        raw,
        labels,
        marker="Channel 1",
        single_field_dataset=True,
    )
    if (
        not np.array_equal(result.object_ids, np.arange(2, 79))
        or hashlib.sha256(result.scores.astype("<f8").tobytes()).hexdigest() != SCORES
        or result.metadata["normalization_value"] != 213
    ):
        raise ValueError(
            "Expected all 77 published example IDs and their verified CPU scores."
        )
    target = out / "nimbus-v1"
    target.mkdir(parents=True, exist_ok=False)
    files = {}
    for name, values in render(raw, labels, result).items():
        path = target / (name + ".webp")
        view = Image.fromarray(np.rint(values).astype(np.uint8))
        view.save(path, format="WEBP", lossless=True, method=6)
        with Image.open(path) as saved:
            np.testing.assert_array_equal(np.asarray(saved), np.asarray(view))
        files[path.name] = {
            "dimensionsXY": list(view.size),
            "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        }
    credit = {
        "kind": "prediction",
        "modelId": "nimbus-v1",
        "modelVersion": "Nimbus V1",
        "subject": "77 outlined cells in one mouse liver multiplex fluorescence field",
        "imageLicense": "CC0 1.0",
        "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
        "sourceUrl": "https://doi.org/10.5281/zenodo.15370205",
        "publicationUrl": "https://doi.org/10.1093/gigascience/giaf069",
        "attribution": "Shi et al., CellBinDB v3. The original field and manual whole-cell outlines come from the mouse liver mIF collection.",
        "predictionOrigin": "Loci ran Nimbus V1 on this field alone. Scores describe the supplied outlines. The marker identity and acquisition magnification are unknown.",
        "displayTransform": "Measured light is grayscale (8–213). Cell interiors run from indigo (0.50) through teal (0.70) to gold (0.90). These are continuous scores, not cell types.",
        "field": FIELD,
        "sourceAxes": "YX",
        "sourceSha256": SOURCE,
        "labelsSha256": LABELS,
        "modelPublicationUrl": "https://doi.org/10.1038/s41592-025-02826-9",
        "modelCheckpointSha256": result.metadata["model_sha256"],
        "modelLicense": "MIT",
        "modelRecord": "https://huggingface.co/JLrumberger/Nimbus-Inference/tree/3affc9e774d68408701e44ed6136b1e13503c639",
        "normalization": {
            "scope": "single-field",
            "positivePixelQuantile": 0.999,
            "value": 213,
        },
        "cellIdsInclusive": [2, 78],
        "scoresFloat64LESha256": SCORES,
        "scoreRampRGB": RAMP,
        "interiorAlpha": 0.8,
        "webp": features.version("webp"),
        "files": files,
    }
    (target / "credit.json").write_text(
        json.dumps(credit, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "directory", type=Path, help="Verified first field from the Nimbus replay"
    )
    parser.add_argument("out", type=Path, help="Parent of the new nimbus-v1 directory")
    args = parser.parse_args()
    gallery(args.directory, args.out)
