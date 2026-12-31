"""Check the SubCellSeg v1 CPU graph and reproduce the gallery offline.

See docs/design/ZOO_SUBCELL.md for the public sources and command. Outputs
go to a new private directory. Allen fields are for noncommercial QA only.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import platform
import tempfile
import time
from pathlib import Path

import numpy as np
import tifffile
import torch
from loci_engine import zoo_subcell
from PIL import Image, features
from verify_subcell_fields import (
    JAM,
    JAM_SHA,
    JAM_SIZE,
    SHAPE,
    allen_fields,
    checked,
    junctions,
)
from verify_subcell_reference import SHA256, SIZE, audit_offsets, named_tensors, reference

MODEL_ID = "subcell-3d"
SPEC = zoo_subcell.MODELS[MODEL_ID]
GALLERY = Path(__file__).resolve().parents[2] / "desktop/src/renderer/model-zoo/examples" / MODEL_ID
SOURCE = "https://zenodo.org/api/records/10937434/files/" + JAM + "/content"
REV = "3f6ac6feb8df0b677044469cb6929f11c431bdd6"
MAX_ERROR, MEAN_ERROR = 1e-4, 1e-6


def sha(data):
    return hashlib.sha256(data).hexdigest()


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + "\n")


def runtime():
    return {
        "python": platform.python_version(),
        "machine": platform.machine(),
        "numpy": np.__version__,
        "torch": str(torch.__version__),
        "torchGit": torch.version.git_version,
        "Pillow": Image.__version__,
        "libwebp": features.version("webp"),
        "tifffile": tifffile.__version__,
    }


def gallery(directory, field, scores):
    if field.key != "jam" or field.classic is not None:
        raise ValueError("Only the licensed Zenodo example can enter the gallery")
    directory.mkdir()
    gray = np.clip((field.raw[16].astype(np.float64) - 100) / 225, 0, 1) ** 0.75
    base = 255 * gray[..., None]
    amount = 0.76 * scores[16, ..., None].astype(np.float64)
    color = (1 - amount) * base + amount * np.array([42, 224, 188])
    original = Image.fromarray(np.rint(base[..., 0]).astype(np.uint8)).convert("RGB")
    overlay = Image.fromarray(np.rint(color).astype(np.uint8))
    files = {}
    for name, image in (("original", original), ("overlay", overlay), ("thumbnail", overlay)):
        path = directory / (name + ".webp")
        image.save(path, format="WEBP", lossless=True, method=6)
        with Image.open(path) as decoded:
            np.testing.assert_array_equal(np.asarray(decoded), np.asarray(image))
        files[path.name] = {"sha256": sha(path.read_bytes()), "dimensionsXY": image.size}
    credit = {
        "modelId": MODEL_ID,
        "modelVersion": SPEC.version,
        "kind": "prediction",
        "subject": "Zebrafish aortic junctions · eGFP-Jam3b · transfer example",
        "attribution": (
            "Léa Torcq, Sara Majello, Catherine Vivier and Anne Schmidt (2024). "
            "Figure 7 source data 4, control 2, segment 1. Loci cropped the stack, "
            "adjusted display contrast and overlaid SubCellSeg scores."
        ),
        "imageLicense": "CC-BY-4.0",
        "licenseUrl": "https://creativecommons.org/licenses/by/4.0/",
        "sourceUrl": "https://doi.org/10.5281/zenodo.10937434",
        "publicationUrl": "https://doi.org/10.7554/eLife.91429",
        "displayTransform": (
            "Both views show source plane 88, counting from zero. Grayscale spans "
            "100–325 detector units with exponent 0.75. Mint opacity increases "
            "with the foreground score. No projection or resampling."
        ),
        "predictionOrigin": (
            "Loci ran SubCellSeg on a single 3D block. The species, marker and "
            "sampling differ from the WTC-11 training data. Scores are uncalibrated. "
            "This example has no 3D reference labels or accuracy claim."
        ),
        "imageLabel": "eGFP-Jam3b fluorescence",
        "comparisonLabel": "Tagged structure foreground score",
        "sourceAssetUrl": SOURCE,
        "sourceFiles": {JAM: JAM_SHA},
        "sourceBytes": JAM_SIZE,
        "sourceMd5": "037d2bf98c42413f3574b4ca87e929be",
        "sourceAxes": "ZYX",
        "sourceShape": [155, 560, 2047],
        "sourceDtype": "uint16",
        "sourceSpacingZYXum": field.spacing,
        "calibrationSource": (
            "Zenodo nominal voxel size. TIFF XY units are pixels. MetaMorph page "
            "positions increase by 0.29–0.31 µm in this block."
        ),
        "inputOriginZYX": field.origin,
        "inputShapeZYX": field.raw.shape,
        "inputSha256": sha(field.raw),
        "zeroBasedZ": 88,
        "scoreSha256": {"foreground": sha(scores)},
        "modelAuthor": "Allen Institute for Cell Science",
        "modelArtifactId": SPEC.artifact_id,
        "modelUrl": SPEC.rdf_url,
        "modelSource": SPEC.url,
        "modelPublicationUrl": "https://doi.org/10.64898/2026.11.10.765799",
        "modelPublicationStatus": "bioRxiv preprint",
        "modelLicense": SPEC.terms,
        "modelLicenseUrl": f"https://github.com/AllenCell/SubCellSeg/blob/{REV}/LICENSE",
        "modelCheckpointSha256": SHA256,
        "modelWeightsBytes": SIZE,
        "processing": SPEC.processing,
        "runtimeVersions": runtime(),
        "device": "cpu",
        "threads": 1,
        "reproduction": (
            "scripts/qa/verify_subcell.py. Array hashes use little-endian C-order "
            "uint16 input and float32 scores. Display local Z 16, full XY. Blend "
            "unrounded gray with RGB (42,224,188) at 0.76 × score in float64, "
            "round to nearest even and encode losslessly. Thumbnail equals overlay."
        ),
        "files": files,
    }
    write_json(directory / "credit.json", credit)


def save_field(out, field, scores):
    n = field.key
    description = (
        "Torcq et al., Zenodo 10937434, control 2 segment 1, ZYX origin 72,195,1758. "
        "CC BY 4.0. Nominal spacing."
        if n == "jam"
        else f"Allen Institute for Cell Science, WTC-11 FOV {n}, TC=0,1, "
        "ZYX origin 16,248,398. Noncommercial research."
    )
    meta = {
        "axes": "ZYX",
        "Channel": {"Name": [field.tag]},
        "Name": field.tag,
        "Description": description,
        "UUID": "urn:uuid:d2aecc08-9872-4333-94bb-bd75b491f15"
        + {"jam": "a", "1": "b", "6467": "c"}[n],
    }
    for axis, step in zip("ZYX", field.spacing, strict=True):
        meta["PhysicalSize" + axis] = step
        meta["PhysicalSize" + axis + "Unit"] = "µm"
    path = out / f"{n}.ome.tif"
    tifffile.imwrite(
        path, field.raw, ome=True, photometric="minisblack", metadata=meta, byteorder="<"
    )
    predicted = out / f"{n}.scores.tif"
    tifffile.imwrite(predicted, scores, photometric="minisblack", metadata={"axes": "ZYX"})
    for filename, expected in ((path, field.raw), (predicted, scores)):
        with tifffile.TiffFile(filename) as tif:
            assert tif.series[0].axes == "ZYX" and tif.series[0].dtype == expected.dtype
            np.testing.assert_array_equal(tif.asarray(maxworkers=1), expected)
    return {p.name: sha(p.read_bytes()) for p in (path, predicted)}


def evaluate(out, field, weights, params):
    field.raw.setflags(write=False)
    source = sha(field.raw)
    start = time.perf_counter()
    actual = zoo_subcell.predict(MODEL_ID, weights, field.raw)["foreground"]
    engine_seconds = time.perf_counter() - start
    if sha(field.raw) != source or actual.shape != SHAPE or actual.dtype != np.float32:
        raise ValueError("Invalid SubCellSeg array contract")
    expected = reference(field.raw, params)
    error = np.abs(actual.astype(np.float64) - expected)
    if not np.isfinite(error).all() or error.max() > MAX_ERROR or error.mean() > MEAN_ERROR:
        raise ValueError("SubCellSeg score parity failed")
    positive = actual >= 0.5
    result = {
        "field": field.key,
        "tag": field.tag,
        "spacingZYXum": field.spacing,
        "originZYX": field.origin,
        "rawSha256": source,
        "scoreSha256": sha(actual),
        "referenceSha256": sha(expected),
        "engineSeconds": engine_seconds,
        "voxels": actual.size,
        "maxAbsoluteError": float(error.max()),
        "meanAbsoluteError": float(error.mean()),
        "differentAtHalf": int(np.count_nonzero(positive != (expected >= 0.5))),
        "predictedAtHalf": int(positive.sum()),
        "files": save_field(out, field, actual),
    }
    if field.classic is None:
        gallery(out / MODEL_ID, field, actual)
    else:
        tp = int(np.count_nonzero(positive & field.classic))
        result["classicMask"] = {
            "sha256Bool": sha(field.classic),
            "referenceVoxels": int(field.classic.sum()),
            "intersection": tp,
            "diceAtHalf": 2 * tp / int(positive.sum() + field.classic.sum()),
            "scope": "Computational reference. Training overlap unknown.",
        }
    print(json.dumps(result), flush=True)
    return result


def run(args):
    if not __debug__:
        raise ValueError("Run with Python assertions enabled")
    if args.out.exists() or args.out.is_symlink() or not args.out.parent.is_dir():
        raise ValueError("Choose a new private output folder under an existing directory")
    torch.set_num_threads(1)
    torch.set_num_interop_threads(1)
    fields = [junctions(args.image)]
    if args.allen:
        fields.extend(allen_fields(args.allen))
    weights = checked(args.weights, SIZE, SHA256)
    params = named_tensors(weights)
    audit_offsets(weights, params)
    with tempfile.TemporaryDirectory(dir=args.out.parent) as temp:
        out = Path(temp) / "replay"
        out.mkdir()
        results = [evaluate(out, f, weights, params) for f in fields]
        if args.verify_gallery:
            for file in (out / MODEL_ID).iterdir():
                if (GALLERY / file.name).read_bytes() != file.read_bytes():
                    raise ValueError(f"Gallery replay differs for {file.name}")
        report = {
            "model": MODEL_ID,
            "sha256": sha(weights),
            "tensorCount": len(params),
            "weightElements": sum(v.size for v in params.values()),
            "runtimeVersions": runtime(),
            "threads": 1,
            "device": "cpu",
            "galleryVerified": args.verify_gallery,
            "results": results,
        }
        write_json(out / "report.json", report)
        out.rename(args.out)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--weights", type=Path, required=True)
    parser.add_argument("--image", type=Path, required=True)
    parser.add_argument("--allen", type=Path, help="Optional private WTC-11 fixture directory")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--verify-gallery", action="store_true")
    run(parser.parse_args())
