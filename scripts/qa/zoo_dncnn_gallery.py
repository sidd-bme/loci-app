"""Replay the credited two-photon source and DnCNN estimate on their native grid."""

from __future__ import annotations

import argparse
import json
import tempfile
from pathlib import Path

import tifffile
import torch
from gallery_restore import EXAMPLES, render
from loci_engine import zoo_dncnn as dn
from loci_engine.export import _rename_noreplace
from PIL import __version__ as pillow_version
from PIL import features
from zoo_dncnn_reference import (
    CROP,
    FMD_URL,
    GALLERY,
    MODEL,
    check_descriptor,
    digest,
    runtime,
    score,
)

STOPS = [
    [0, 0, 0, 0],
    [7, 6, 3, 7],
    [24, 53, 22, 34],
    [42, 139, 64, 68],
    [64, 204, 128, 93],
    [98, 244, 196, 134],
    [160, 253, 233, 193],
    [255, 255, 255, 255],
]


def replay(root):
    weights = check_descriptor(root)
    plane = GALLERY.plane(root, noisy=True)
    field = plane[CROP]
    target = GALLERY.plane(root, noisy=False)[CROP]
    estimate = dn.predict(MODEL.profile_id, weights, field)
    errors = score(field, target, estimate)
    neural = errors["dncnn"]["rmse"]
    blur = errors["gaussian_by_sigma_px"]["1.0"]["rmse"]
    if not blur < neural < errors["input"]["rmse"]:
        raise ValueError("Recheck the stated ordering of the two-photon errors")
    media = {"original.webp": render(field, STOPS), "overlay.webp": render(estimate, STOPS)}
    if media["original.webp"] == media["overlay.webp"]:
        raise ValueError("The source and estimate must be different images")
    media["thumbnail.webp"] = media["overlay.webp"]
    credit = {
        "modelId": MODEL.profile_id,
        "modelVersion": f"{MODEL.name} · BioImage.IO {MODEL.artifact_id} {MODEL.version}",
        "kind": "prediction",
        "subject": "Two-photon fluorescence and the DnCNN estimate",
        "attribution": (
            "Yide Zhang, Yinhao Zhu, Evan Nichols, Qingfei Wang, Siyuan Zhang, Cody Smith "
            "and Scott Howard. AI4Life-MDC25-FMD (2025), with Vera Galinova. "
            "Loci cropped the supplied noisy image, ran DnCNN and pseudocoloured both views."
        ),
        "imageLicense": "CC BY 4.0",
        "licenseUrl": "https://creativecommons.org/licenses/by/4.0/",
        "sourceUrl": FMD_URL,
        "sourceAssetUrl": "https://zenodo.org/api/records/15761900/files/Archive.zip/content",
        "publicationUrl": "https://doi.org/10.1109/CVPR.2019.01198",
        "displayTransform": (
            "Both views show the same central 256 × 256 pixels on a shared 0–255 scale. "
            "Colour is for display only."
        ),
        "predictionOrigin": (
            "Loci ran the natural-image Gaussian denoiser on one CPU thread. "
            "This challenge training crop has real microscope noise. A Gaussian blur "
            f"(σ 1 pixel) was closer to the 50-frame average than DnCNN "
            f"(RMSE {blur:.2f} versus {neural:.2f}). Check details against the input."
        ),
        "imageLabel": "Noisy input",
        "resultLabel": "Denoised estimate",
        "modelLicense": (
            "BioImage.IO tough-lion v0 lists MIT. The KAIR licence credits Kai Zhang, 2019. "
            "No weights are included."
        ),
        "modelLicenseUrl": (
            "https://github.com/cszn/KAIR/blob/fc1732f4a4514e42ce15e5b3a1e18c828af47a1e/LICENSE"
        ),
        "modelPackageUrl": MODEL.rdf_url,
        "modelDescriptorSha256": MODEL.rdf_sha256,
        "modelDocumentationUrl": MODEL.source("README.md"),
        "modelWeightsUrl": MODEL.url,
        "modelWeightsSha256": MODEL.sha256,
        "modelWeightsBytes": MODEL.bytes,
        "modelPublicationUrl": dn.PUBLICATION,
        "sourceCreators": [
            "Zhang, Yide",
            "Zhu, Yinhao",
            "Nichols, Evan",
            "Wang, Qingfei",
            "Zhang, Siyuan",
            "Smith, Cody",
            "Howard, Scott",
        ],
        "sourceFiles": {GALLERY.name: GALLERY.noisy_sha256},
        "sourceMember": f"noisy/{GALLERY.name}",
        "sourceMemberCrc32": GALLERY.noisy_crc32,
        "selection": {
            "sourceTIFFAxes": "YX",
            "sourceShape": list(plane.shape),
            "page": 0,
            "dtype": str(plane.dtype),
        },
        "cropYXHW": [128, 128, *field.shape],
        "planeSha256": digest(plane.tobytes()),
        "inputSha256": digest(field.tobytes()),
        "predictionFloat32YXSha256": digest(estimate.tobytes()),
        "arrayHashBasis": "C-order YX uint8 source and crop, little-endian float32 estimate.",
        "comparison": {
            "referenceMember": f"gt/{GALLERY.name}",
            "referenceSha256": GALLERY.reference_sha256,
            "referenceCropSha256": digest(target.tobytes()),
            "inputRmse": errors["input"]["rmse"],
            "dncnnRmse": neural,
            "gaussianSigmaOnePixelRmse": blur,
        },
        "inference": runtime(),
        "reproduction": "scripts/qa/zoo_dncnn_gallery.py",
        "displayEncoding": (
            "Interpolate linearly between [intensity, R, G, B] stops and round to nearest "
            "8-bit sRGB with ties to even. The thumbnail repeats the estimate. "
            f"Lossless WebP via Pillow {pillow_version}, libwebp {features.version('webp')}, "
            f"tifffile {tifffile.__version__}."
        ),
        "displayIntensityRGB": STOPS,
        "cropRanges": {
            "source": [float(field.min()), float(field.max())],
            "estimate": [float(estimate.min()), float(estimate.max())],
        },
        "files": {
            name: {"sha256": digest(payload), "dimensionsXY": list(field.shape[::-1])}
            for name, payload in media.items()
        },
    }
    text = json.dumps(credit, indent=2, ensure_ascii=False, allow_nan=False) + "\n"
    return {"credit.json": text.encode(), **media}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", required=True, type=Path, help="Absolute private fixture root")
    parser.add_argument("--output", type=Path, help="New model example directory")
    args = parser.parse_args()
    torch.set_num_threads(1)
    torch.set_num_interop_threads(1)
    files = replay(args.root)
    if args.output:
        with tempfile.TemporaryDirectory(dir=args.output.parent) as tmp:
            stage = Path(tmp) / MODEL.profile_id
            stage.mkdir()
            for name, data in files.items():
                (stage / name).write_bytes(data)
            _rename_noreplace(stage, args.output)
    else:
        for name, data in files.items():
            if (EXAMPLES / MODEL.profile_id / name).read_bytes() != data:
                raise ValueError(f"Mismatch in DnCNN gallery {name}")
    print("Reproduced the two-photon DnCNN gallery pair, thumbnail and credit.")


if __name__ == "__main__":
    main()
