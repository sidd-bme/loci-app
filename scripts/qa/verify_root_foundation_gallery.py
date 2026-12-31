"""Render lossless Model Zoo media from the reviewed Root Foundation replay only."""

import argparse
import hashlib
import io
import json
from pathlib import Path

import numpy as np
import tifffile
from loci_engine.zoo_roots import MODEL
from PIL import Image, features

RECEIPT = "021a8673d547835d3ce4556c7e5a3c820807654ebb340bffa5207dbf91659199"
TIFFS = {
    "raw.tif": "80ebcc2ba3d8a34eb9e7e5a97134dfbcb6d43d8cb4facf2484e7fea122438f62",
    "foreground.tif": "89ada14d091f866ae9a877ca2b14eb60289c40614f096ddf326a8205108d3e74",
}
TINT = (0, 210, 231)
OPACITY = 0.75


def sha(payload):
    return hashlib.sha256(payload).hexdigest()


def verified(path, expected):
    with path.open("rb") as fp:
        data = fp.read(2_000_000)
    if sha(data) != expected:
        raise ValueError(f"Expected the reviewed replay file {path.name}")
    return data


def render(raw, scores, output):
    alpha = scores[:, :, None] * OPACITY
    blend = raw * (1 - alpha) + np.array(TINT, np.float32) * alpha
    source = Image.fromarray(raw)
    overlay = Image.fromarray(np.rint(blend).astype("u1"))
    thumb = overlay.resize((368, 276), Image.Resampling.LANCZOS)
    files = {}
    for name, image in (
        ("original.webp", source),
        ("overlay.webp", overlay),
        ("thumbnail.webp", thumb),
    ):
        path = output / name
        image.save(path, lossless=True, method=6)
        with Image.open(path) as copy:
            np.testing.assert_array_equal(np.asarray(copy), np.asarray(image))
        files[name] = {"sha256": sha(path.read_bytes()), "dimensionsXY": image.size}
    return files


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("replay", type=Path)
    parser.add_argument("output", type=Path, help="New directory for the credited gallery")
    args = parser.parse_args()
    receipt = json.loads(verified(args.replay / "receipt.json", RECEIPT))
    raw, scores = (
        tifffile.imread(io.BytesIO(verified(args.replay / name, digest)))
        for name, digest in TIFFS.items()
    )
    if not (
        receipt["model"] == MODEL.profile_id
        and receipt["processing"] == MODEL.processing
        and receipt["checkpoint_sha256"] == MODEL.sha256
        and receipt["cpu_reference"]["mask_exact"] is True
        and receipt["pixels_sha256"] == sha(raw)
        and receipt["foreground_sha256"] == sha(scores)
    ):
        raise ValueError("Unexpected source, score map or checkpoint")
    args.output.mkdir()
    credit = {
        "modelId": MODEL.profile_id,
        "modelVersion": MODEL.version,
        "kind": "prediction",
        "subject": "Papaya roots in soil, PRMI minirhizotron field",
        "attribution": (
            "Weihuang Xu et al., PRMI (2022), CC0. Loci added the score tint and reduced "
            "the thumbnail. Root Foundation Model by Abraham Smith, Sotiris Lamprinidis, "
            "Agata Wlaszczyk and Jens Petersen (2026), CC BY 4.0."
        ),
        "imageLicense": "CC0-1.0",
        "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
        "sourceUrl": "https://doi.org/10.5061/dryad.2v6wwpzp4",
        "publicationUrl": "https://doi.org/10.64898/2026.05.14.725129",
        "publicationStatus": "Model preprint on bioRxiv.",
        "displayTransform": (
            "Full RGB field. Cyan opacity increases with the predicted root score. "
            "No threshold, tracing or cleanup."
        ),
        "predictionOrigin": (
            "Loci ran MobileSAM on the first PRMI papaya test field. The model trained on "
            "this dataset. Scores are uncalibrated and can miss fine roots or include soil."
        ),
        "imageLabel": "Minirhizotron",
        "comparisonLabel": "Root score",
        "dataset": "PRMI: A dataset of minirhizotron images for diverse plant root study",
        "datasetCreators": [
            "Weihuang Xu",
            "Guohao Yu",
            "Yiming Cui",
            "Romain Gloaguen",
            "Alina Zare",
            "Jason Bonnette",
            "Joel Reyes-Cabrera",
            "Ashish Rajurkar",
            "Diane Rowland",
            "Roser Matamala",
            "Julie D. Jastrow",
            "Thomas E. Juenger",
            "Felix B. Fritschi",
        ],
        "sourceArchive": "PRMI_official.zip",
        "sourceAssetUrl": "https://zenodo.org/api/records/5974905/files/PRMI_official.zip/content",
        "sourceMember": "PRMI_official/test/images/Papaya_736x552_DPI150/" + receipt["source"],
        "sourceDeflate": {"byteRangeInclusive": [8791257707, 8791322677]},
        "sourceFiles": {receipt["source"]: receipt["source_sha256"], **TIFFS},
        "trainingOverlap": (
            "Tube T095 appears in the papaya test split only. The released fit includes "
            "all nine datasets. Exact training image membership is unverified."
        ),
        "partitionUrl": "https://zenodo.org/api/records/5974905/files/README/content",
        "modelAuthor": "Abraham Smith, Sotiris Lamprinidis, Agata Wlaszczyk and Jens Petersen",
        "modelArtifactId": MODEL.artifact_id,
        "modelSource": MODEL.url,
        "modelRecord": MODEL.rdf_url,
        "modelLicense": MODEL.terms,
        "modelLicenseUrl": "https://creativecommons.org/licenses/by/4.0/",
        "modelWeightsBytes": MODEL.bytes,
        "modelWeightsSha256": MODEL.sha256,
        "weightsSha256": MODEL.sha256,
        "predictionRunReceiptSha256": RECEIPT,
        "runtimeVersions": {**receipt["runtime"], "libwebp": features.version("webp")},
        "predictionSettings": {
            "processing": MODEL.processing,
            "device": "cpu",
            "threads": 1,
            "threshold": None,
        },
        "sourceAxes": "YXS",
        "sourceSamples": "RGB",
        "sourceShapeYX": [552, 736],
        "sourceDtype": "uint8",
        "sourcePixelArraySha256": sha(raw),
        "scoreArraySha256": {"foreground": sha(scores)},
        "arrayHashBasis": "C order. Native YXS uint8 RGB and YX little-endian float32 scores.",
        "cropYXHW": [0, 0, 552, 736],
        "calibration": "150 dpi in the source and PRMI metadata. No physical measurement.",
        "displayOverlay": {
            "tintRgb": TINT,
            "opacityPerScore": OPACITY,
            "mapping": "Round to nearest, ties to even.",
        },
        "cardDisplay": "Native pair and half-size Lanczos overlay thumbnail, lossless WebP.",
        "files": render(raw, scores, args.output),
    }
    (args.output / "credit.json").write_text(
        json.dumps(credit, indent=2, ensure_ascii=False) + "\n"
    )


if __name__ == "__main__":
    main()
