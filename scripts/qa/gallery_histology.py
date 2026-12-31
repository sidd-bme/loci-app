"""Reproduce both public H&E gallery pairs offline in a fresh output directory.

Run with the locked engine, PYTHONPATH=engine/src and explicit ASSETS and OUT.
Only the authenticated PUMA training member has a fixture calibration here.
Study, fixture and checkpoint cache are QA outputs. Only the example folders
contain gallery media. No path, image, weight or code is fetched.
"""

import argparse
import base64
import hashlib
import io
import json
import os
from contextlib import closing
from pathlib import Path

import numpy as np
import tifffile
from loci_engine import zoo_histology as he
from loci_engine import zoo_specialists as zoo
from loci_engine.research_jobs import run_job, submit_job
from loci_engine.research_project import ResearchProject
from loci_engine.workbench import Workbench
from PIL import Image
from zoo_histology_reference import TIFFS, field

NAME = "primary_roi_042"
SELECTION = {
    "t": 0,
    "z": 0,
    "c": 0,
    "level": 0,
    "x": 256,
    "y": 256,
    "height": 512,
    "width": 512,
}
EXPECTED = {
    he.STARDIST: (
        86,
        "808bbc953b27386b184f15850a43f787f327042c478b1102844e384c6da2d25e",
    ),
    he.INSTANSEG: (
        113,
        "677054eca6b47e989f28f41fe6dc54fb08d1c97ac37ba331ca696301f82557d2",
    ),
}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def fixture(assets, out):
    rgb, spacing = field(assets, NAME)
    # Do not infer specimen spacing from print resolution on arbitrary TIFFs.
    assert spacing == [10000 / 44185] * 2
    rgba = np.dstack((rgb, np.full(rgb.shape[:2], 255, np.uint8)))
    path = out / "PUMA-042.ome.tif"
    tifffile.imwrite(
        path,
        rgba,
        photometric="rgb",
        metadata={
            "axes": "YXS",
            "PhysicalSizeX": spacing[1],
            "PhysicalSizeY": spacing[0],
            "PhysicalSizeXUnit": "µm",
            "PhysicalSizeYUnit": "µm",
            "Description": f"PUMA v5 training {NAME}. TIFF SHA-256 {TIFFS[NAME]}. "
            "QA calibration from the published acquisition and this member's 44185 px/cm.",
        },
    )
    np.testing.assert_array_equal(tifffile.imread(path), rgba)
    return path, rgb[256:768, 256:768].copy()


def gallery(w, model_id, org, result, out):
    folder = out / "examples" / model_id
    folder.mkdir(parents=True)
    record = w.project.result(result["id"])
    p = record["provenance"]
    prediction = p["specialist"]["prediction"]
    labels = w.project.load_array(record["arrays"]["labels"])
    np.testing.assert_array_equal(w.project.load_array(record["arrays"]["rgb"]), org)
    count = int(np.count_nonzero(np.unique(labels)))
    assert (count, sha(labels)) == EXPECTED[model_id]
    assert count == len(p["measurements"]) == result["object_count"]
    assert sha(org) == prediction["input_sha256"]
    files = {}

    def write(name, image):
        path = folder / name
        image.save(path, lossless=True, method=6)
        np.testing.assert_array_equal(np.asarray(Image.open(path)), np.asarray(image))
        files[name] = {
            "sha256": sha(path.read_bytes()),
            "dimensionsXY": list(image.size),
        }

    def view(layer):
        data = w.result_view(
            {
                "result_id": result["id"],
                "revision_hash": result["revision_hash"],
                "field": layer,
            }
        )
        (out / f"{model_id}.{layer}.json").write_text(json.dumps(data, allow_nan=False))
        return Image.open(io.BytesIO(base64.b64decode(data["image"].split(",")[1])))

    original, overlay = view("rgb"), view("image")
    np.testing.assert_array_equal(np.asarray(original), org)
    for i, sample in enumerate(("red", "green", "blue")):
        np.testing.assert_array_equal(np.asarray(view(sample)), org[..., i])
    assert np.array_equal(np.any(np.asarray(overlay) != org, axis=2), labels > 0)
    write("original.webp", original)
    write("overlay.webp", overlay)
    write("thumbnail.webp", overlay.resize((320, 320), Image.Resampling.LANCZOS))
    model = he.MODELS[model_id]
    member = f"01_training_dataset_tif_ROIs/training_set_{NAME}.tif"
    credit = {
        "modelId": model_id,
        "modelVersion": model.version,
        "kind": "prediction",
        "subject": "H&E tissue from PUMA training region 042, primary melanoma.",
        "attribution": "Mark Schuiveling and colleagues, University Medical Center Utrecht. "
        "Melanoma Histopathology Dataset with Tissue and Nuclei Annotations, version 5 (2025). "
        "Loci generated the candidate outlines.",
        "imageLicense": "CC0-1.0",
        "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
        "sourceUrl": "https://doi.org/10.5281/zenodo.15050523",
        "sourceAssetUrl": "https://zenodo.org/api/records/15050523/files/"
        "01_training_dataset_tif_ROIs.zip/content",
        "publicationUrl": "https://doi.org/10.1093/gigascience/giaf011",
        "displayTransform": "The central 512 × 512 pixels retain the stored RGB samples. "
        "Opaque alpha was checked and omitted. Mint outlines mark candidate nuclei.",
        "predictionOrigin": f"Loci ran {model.name} on the crop alone and returned {count} "
        "candidate nuclei. This public development field provides no independent accuracy estimate.",
        "imageLabel": "Original H&E",
        "comparisonLabel": "Nuclear candidates",
        "sourceArchive": "01_training_dataset_tif_ROIs.zip",
        "sourceMember": member,
        "sourceFiles": {member: TIFFS[NAME]},
        "sourceShapeYX": [1024, 1024],
        "sourceAxes": "YXS",
        "sourceSamples": "RGBA",
        "sourceLevel": 0,
        "sourceSeries": 0,
        "cropYXHW": [256, 256, 512, 512],
        "sourcePixelArraySha256": sha(org),
        "calibration": "10000 / 44185 µm per pixel on each axis for this pinned PUMA field. "
        "The QA OME-TIFF declares the scale and keeps all four stored samples.",
        "declaredStain": "hematoxylin-eosin",
        "modelArchiveSha256": model.sha256,
        "modelWeightsSha256": model.member_sha256,
        "modelLicense": model.terms,
        "predictedLabelArraySha256": sha(labels),
        "predictedInstanceCount": count,
        "arrayHashBasis": "Contiguous 512 × 512 × 3 uint8 RGB and 512 × 512 little-endian uint32 labels.",
        "predictionReceipt": prediction,
        "displayOverlay": {
            "colorRgb": [0, 255, 204],
            "opacityByte": 32,
            "outlineOpacityByte": 240,
            "outline": "One pixel inside each 4-connected boundary, including crop edges.",
        },
        "cardDisplay": "Overlay resized to 320 × 320 by Lanczos. All WebP files are lossless.",
        "files": files,
    }
    (folder / "credit.json").write_text(
        json.dumps(credit, ensure_ascii=False, indent=2, allow_nan=False) + "\n",
        encoding="utf-8",
    )
    print(model_id, count, sha(labels))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("assets", type=Path)
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    out, assets = args.out.resolve(), args.assets.resolve(strict=True)
    out.mkdir()
    path, original = fixture(assets, out)
    os.environ["LOCI_MODEL_HOME"] = str(out / "models")
    with closing(
        Workbench(ResearchProject.create(out / "gallery", "PUMA public QA"))
    ) as w:
        source = w.import_native(str(path))
        root = w.project.root
        for key, spec in he.MODELS.items():
            status = zoo.install(key, str(assets / spec.filename))
            assert status["ready"]
            request = {
                "source_id": source["id"],
                "source_sha256": source["sha256"],
                "series": 0,
                "model_id": key,
                "selection": SELECTION,
                "invert": False,
                "declared_stain": "hematoxylin-eosin",
            }
            job = submit_job(w, request, f"specialist-run:{key}", "specialist_predict")
            reply = run_job(w, job["id"])
            # The desktop opt-in test consumes the actual public job and cold view replies.
            payload = {"source": source, "job": reply["job"], "result": reply["result"]}
            (out / f"{key}.json").write_text(json.dumps(payload, allow_nan=False))
    os.environ["LOCI_MODEL_HOME"] = str(out / "empty")
    with closing(Workbench(ResearchProject(root))) as reopened:
        snapshot = reopened.snapshot()
        assert len(snapshot["results"]) == 2
        for result in snapshot["results"]:
            key = result["specialist"]["model_id"]
            assert not zoo.status(key)["model_ready"]
            gallery(reopened, key, original, result, out)


if __name__ == "__main__":
    main()
