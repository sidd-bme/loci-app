"""Regenerate the credited score visualization from the verified scratch-assay replay."""

import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
import tifffile
from loci_engine import zoo_scratch as scratch
from PIL import Image, features

SOURCE = "75ug+ptx1_2_png.rf.miBH5V5VEGJZEqXxEWPw.png"
PNG = "fe7bd509ed5f01e2962f5fcc8ceb913b3b4947551a399bd960a11c0bad307b5e"
PIXELS = "e6a86ef1905aacb2da821d8212cce8850fe7f89bd22bddb7280953cbb59a8ed0"
SCORES = "6da4f9e128d33d674edbee489b91be1def9704c8a2cf96b8ca461b86d53e82cb"
RELEASE = (
    "https://github.com/nykemariotto/scratch-assay-segmentation/"
    "blob/56e0ec660e9eee02c868b79a0d0dff8e84cc7ad8/"
)
TINT = (0, 204, 222)
OPACITY = 0.64
LIMITS = (70, 237)


def _sha(data):
    return hashlib.sha256(data).hexdigest()


def _render(raw, scores, output):
    low, high = LIMITS
    linear = (raw.astype(np.float32) - low) * (255 / (high - low))
    gray = np.rint(np.clip(linear, 0, 255)).astype(np.uint8)
    amount = scores[..., None] * OPACITY
    mixed = gray[..., None] * (1 - amount) + np.array(TINT, dtype=np.float32) * amount
    original = Image.fromarray(gray).convert("RGB")
    overlay = Image.fromarray(np.rint(mixed).astype(np.uint8))
    files = {}
    for name, image, divisor in (
        ("original.webp", original, 2),
        ("overlay.webp", overlay, 2),
        ("thumbnail.webp", overlay, 4),
    ):
        path = output / name
        size = (image.width // divisor, image.height // divisor)
        view = image.resize(size, Image.Resampling.LANCZOS)
        view.save(path, lossless=True, method=6)
        with Image.open(path) as decoded:
            np.testing.assert_array_equal(np.asarray(decoded.convert("RGB")), np.asarray(view))
        files[name] = {"sha256": _sha(path.read_bytes()), "dimensionsXY": size}
    return files


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("replay", type=Path)
    parser.add_argument("output", type=Path, help="A new preview directory")
    args = parser.parse_args()
    receipt = (args.replay / "receipt.json").read_bytes()
    record = json.loads(receipt)
    field = record["fields"][0]
    model = scratch.MODEL
    raw = tifffile.imread(args.replay / "raw.tif")
    scores = tifffile.imread(args.replay / "gap.tif")
    if not (
        record["model"] == model.profile_id
        and record["archive_sha256"] == model.sha256
        and record["member_sha256"] == scratch.MEMBER_SHA256
        and record["cpu_reference_masks_exact"] is True
        and field["source"] == SOURCE
        and field["source_sha256"] == PNG
        and raw.shape == scores.shape == scratch.SHAPE
        and raw.dtype == np.uint8
        and scores.dtype == np.float32
        and _sha(raw) == field["pixels_sha256"] == PIXELS
        and _sha(scores) == field["gap_sha256"] == SCORES
    ):
        raise ValueError("Unexpected field, checkpoint or CPU score map")
    args.output.mkdir()
    credit = {
        "modelId": model.profile_id,
        "modelVersion": model.version,
        "kind": "prediction",
        "subject": "Brightfield scratch assay, SKOV-3 monolayer",
        "attribution": (
            "Nycolas Mariotto et al., São Paulo State University (UNESP), 2026. "
            "Loci adjusted the grayscale display, reduced both views and added the score tint."
        ),
        "imageLicense": "CC-BY-4.0",
        "licenseUrl": "https://creativecommons.org/licenses/by/4.0/",
        "sourceUrl": "https://doi.org/10.5281/zenodo.23453791",
        "publicationUrl": model.rdf_url,
        "publicationStatus": "Versioned repository deposit. Manuscript submitted.",
        "displayTransform": (
            "Full field. Grayscale spans detector values 70–237 in both views. "
            "Stronger cyan indicates a higher gap score. No threshold or cleanup."
        ),
        "predictionOrigin": (
            "Loci ran the seed 42 U-Net on a field from the authors’ v3 test partition. "
            "The score is uncalibrated. This example cannot establish accuracy or closure."
        ),
        "imageLabel": "Brightfield",
        "comparisonLabel": "Gap score",
        "dataset": (
            "Deep Learning Instance Segmentation for Wound Healing Assays — Annotated Image "
            "Dataset, Trained Models, and Analysis Pipeline v3.0.0"
        ),
        "datasetCreators": [
            "Nycolas Mariotto",
            "Geovana A. Dos Santos",
            "Geovana R. Fioschi",
            "Andria C. M. Higino",
            "Luís F. P. Passeti",
            "Thainá O. B. Pereira",
            "Gabriela M. Zampieri",
            "Mirian C. E. Aal",
            "Flávia Karina Delella",
            "Valéria C. Sandrim",
            "Allan Felipe Fattori Alves",
        ],
        "sourceAssetUrl": "https://zenodo.org/api/records/23453791/files/dataset.zip/content",
        "sourceArchive": "dataset.zip",
        "sourceMember": "dataset_v3/images/test/" + SOURCE,
        "trainingOverlap": "The recorded well is in the v3 test split only. Same laboratory.",
        "partitionUrl": RELEASE + "data/mapping_dataset_v3_poco.csv",
        "modelAuthor": "Nycolas Mariotto et al.",
        "modelArtifactId": model.artifact_id,
        "modelSource": model.url,
        "modelLicense": model.terms,
        "modelLicenseUrl": RELEASE + "LICENSE",
        "modelArchiveSha256": model.sha256,
        "modelArchiveBytes": model.bytes,
        "modelMember": scratch.MEMBER,
        "modelWeightsBytes": scratch.MEMBER_BYTES,
        "modelWeightsSha256": scratch.MEMBER_SHA256,
        "weightsSha256": scratch.MEMBER_SHA256,
        "predictionRunReceiptSha256": _sha(receipt),
        "runtimeVersions": {
            **record["runtime"],
            "Pillow": Image.__version__,
            "libwebp": features.version("webp"),
        },
        "predictionSettings": {
            "processing": model.processing,
            "threshold": None,
            "device": "cpu",
            "threads": 1,
        },
        "sourceFiles": {
            SOURCE: PNG,
            **{name: _sha((args.replay / name).read_bytes()) for name in ("raw.tif", "gap.tif")},
        },
        "sourceAxes": "YX",
        "sourceShapeYX": scratch.SHAPE,
        "sourceDtype": "uint8",
        "sourcePixelArraySha256": PIXELS,
        "scoreArraySha256": {"gap": SCORES},
        "arrayHashBasis": "Full native YX, C order. Source uint8 and scores little-endian float32.",
        "cropYXHW": [0, 0, *scratch.SHAPE],
        "calibration": "Native pixels. Physical spacing unavailable.",
        "displayWindow": {"inputLimits": LIMITS, "outputLimits": [0, 255], "mapping": "linear"},
        "displayOverlay": {
            "tintRgb": TINT,
            "opacityPerScore": OPACITY,
            "mapping": "Native grid. Round grayscale and blended RGB to nearest, ties to even.",
        },
        "cardDisplay": (
            "Lanczos from the full field. Half-size pair, quarter-size card. Lossless WebP."
        ),
        "files": _render(raw, scores, args.output),
    }
    (args.output / "credit.json").write_text(
        json.dumps(credit, indent=2, ensure_ascii=False) + "\n", encoding="utf8"
    )


if __name__ == "__main__":
    main()
