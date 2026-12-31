"""Offline replay on the central field of DANDI 001440 rat 17. See ZOO_MYELIN.md."""

import argparse
import io
import json
import os
import platform
import tempfile
import time
from pathlib import Path
from unittest.mock import patch

import numpy as np
import scipy
import tifffile
from loci_engine import zoo_myelin
from loci_engine.zoo_specialists import _profile
from PIL import Image, features
from zoo_mgx_gallery import digest, save_json, verified
from zoo_mgx_verify import native
from zoo_myelin_reference import named_arrays, reference

MODEL = zoo_myelin.MODEL
RELEASE = "https://api.dandiarchive.org/api/dandisets/001440/versions/0.250509.1913/"
STEM = "sub-uoftRat17_sample-uoftRat17_acq-roi_BF"
PNG, SIDECAR = STEM + ".png", STEM + ".json"
CONFIG = MODEL.artifact_id + ".json"
MASKS = {k: f"{STEM}_seg-{k}-manual.png" for k in ("axon", "myelin")}
ASSETS = {
    PNG: "9c302603-9c66-45bf-ba4e-9b97885169f9",
    SIDECAR: "80cc3eb9-d503-4430-b142-4ef065fbfc3e",
    "samples.tsv": "451a6feb-f5f8-49e5-87ed-0630975a6fca",
    MASKS["axon"]: "5be5e371-2369-4cc4-82a7-a13d693a5b60",
    MASKS["myelin"]: "150b4933-356f-4ed1-9168-708547e00493",
}
PINS = {
    PNG: (7276932, "07c4c5954133afa145df87fdc36e4e6ab3e4d6a862f0b7de3c22f02d357ca6a8"),
    SIDECAR: (237, "c27528abc5098405b761d342ea73901ccd90c87707682fd5fb214bfd45216e30"),
    "samples.tsv": (494, "21e3fd720a1a08848b637bda48531ed3536efe5ccd6f896b74faf8fe6654afa0"),
    MASKS["axon"]: (74898, "79465e6586eaa1dfcc31c9227ed687b8cb8fe754aa7f1d44455c00aea1d10a7b"),
    MASKS["myelin"]: (145420, "cd2737d23c20d33f5152dce07f45f6b6c76e874bcda9fc2928521d9f32fca57a"),
    CONFIG: (6183, "a1366d3f7ce13abe023eb466b284e7bf7fa01a14d615302d2c578a68930df751"),
    "LICENSE": (1068, "5b445ced8796e50bde07f9a1d0c75bde1741a8d415a1cbcedfdb2681a1e59de5"),
    "record.json": (4463, "7091a08cc257a0a6ab419286a4ac75dea64a93161772f81b9e9ef70235382565"),
}
SHAPE = (4228, 3644)
CROP = (1858, 1566, 512, 512)
COLORS = {"axon": [0, 173, 223], "myelin": [255, 158, 36]}


def source(root):
    blobs = {name: verified(root / name, *pin) for name, pin in PINS.items()}
    record = json.loads(blobs["record.json"])
    assert record["license"] == ["spdx:CC-BY-4.0"]
    assert record["doi"] == "10.48324/dandi.001440/0.250509.1913"
    assert "training" in record["description"] and "sub-uoftRat17" in record["description"]
    assert b"sample-uoftRat17\tsub-uoftRat17\ttissue\tEarly regeneration" in blobs["samples.tsv"]
    sidecar = json.loads(blobs[SIDECAR])
    assert sidecar["SampleStaining"] == "Osmium tetroxide"
    assert sidecar["BodyPartDetails"] == "Peripheral nerves" and sidecar["PixelSizeUnits"] == "um"
    spacing = tuple(reversed(sidecar["PixelSize"]))
    assert spacing == MODEL.reference_spacing_um
    config = json.loads(blobs[CONFIG])
    assert config["model_name"] == MODEL.artifact_id
    assert config["loader_parameters"]["target_suffix"] == [
        "_seg-axon-manual",
        "_seg-myelin-manual",
    ]
    assert config["default_model"]["final_activation"] == "sigmoid"
    assert tuple(config["default_model"]["length_2D"]) == MODEL.shape
    assert config["transformation"]["NormalizeInstance"] == {"applied_to": ["im"]}
    assert config["transformation"]["Resample"] == {"wspace": 0.0001, "hspace": 0.0001}

    def center(name):
        y, x, h, w = CROP
        assert (2 * y + h, 2 * x + w) == SHAPE
        with Image.open(io.BytesIO(blobs[name])) as image:
            assert image.mode == "L" and image.size == SHAPE[::-1]
            return np.asarray(image.crop((x, y, x + w, y + h))).copy()

    masks = {key: center(name) for key, name in MASKS.items()}
    assert all(np.isin(mask, [0, 255]).all() for mask in masks.values())
    return center(PNG), spacing, masks, record


def render(raw, scores):
    """Display only. Retain unmodified grayscale and both independent score fields."""
    original = np.repeat(raw[:, :, None], 3, axis=2)
    a, m = (scores[name][..., None].astype(np.float64) for name in ("axon", "myelin"))
    tint = (a * COLORS["axon"] + m * COLORS["myelin"]) / np.where(a + m > 0, a + m, 1)
    opacity = 0.85 * np.maximum(a, m)
    overlay = np.rint((1 - opacity) * original + opacity * tint).astype(np.uint8)
    thumb = np.rint(overlay.reshape(256, 2, 256, 2, 3).mean(axis=(1, 3))).astype(np.uint8)
    return {"original.webp": original, "overlay.webp": overlay, "thumbnail.webp": thumb}


def gallery(out, raw, scores, spacing, record, versions):
    folder = out / MODEL.profile_id
    folder.mkdir()
    files = {}
    for name, pixels in render(raw, scores).items():
        path = folder / name
        Image.fromarray(pixels).save(path, format="WEBP", lossless=True, method=6)
        with Image.open(path) as decoded:
            np.testing.assert_array_equal(np.asarray(decoded.convert("RGB")), pixels, strict=True)
            files[name] = {"sha256": digest(path.read_bytes()), "dimensionsXY": decoded.size}
    sources = {
        key: RELEASE + f"assets/{ASSETS[key]}/download/" for key in (PNG, SIDECAR, "samples.tsv")
    }
    credit = {
        "modelId": MODEL.profile_id,
        "modelVersion": MODEL.version,
        "kind": "prediction",
        "subject": "Osmium-stained rat peripheral nerve during early regeneration.",
        "attribution": (
            "Simeon Däschler, Marie-Hélène Bourget, Armand Collin, Dorsa Derakhshan, "
            "Vasudev Sharma, Stoyan Asenov, Tessa Gordon, Julien Cohen-Adad and Gregory "
            "Howard Borschel (2025). DANDI 001440, rat 17. Loci cropped the published "
            "region, overlaid the two scores and reduced the thumbnail."
        ),
        "imageLicense": "CC-BY-4.0",
        "licenseUrl": "https://creativecommons.org/licenses/by/4.0/",
        "licenseRecord": RELEASE,
        "licenseNotice": "CC BY 4.0 applies to the cited DANDI images and these adaptations.",
        "sourceUrl": "https://doi.org/" + record["doi"],
        "sourceAssetUrl": sources[PNG],
        "sourceTitle": record["name"],
        "sourceAssetUrls": sources,
        "sourceFiles": {key: PINS[key][1] for key in sources},
        "publicationUrl": "https://doi.org/10.1038/s41598-022-10066-6",
        "displayTransform": (
            "Native grayscale. Cyan shows axon scores and amber shows myelin scores. "
            "Higher scores give stronger colour. No threshold."
        ),
        "predictionOrigin": (
            "Loci ran AxonDeepSeg on a central crop from the training collection. "
            "This example cannot establish accuracy on new nerves."
        ),
        "imageLabel": "Brightfield",
        "comparisonLabel": "Axon and myelin scores",
        "sourceAxes": "YX",
        "sourceShapeYX": SHAPE,
        "sourceSpacingYXum": spacing,
        "cropYXHW": CROP,
        "inputAxes": "YX",
        "inputShape": raw.shape,
        "inputDtype": raw.dtype.name,
        "sourcePixelArraySha256": digest(raw),
        "scoreArraySha256": {key: digest(a) for key, a in scores.items()},
        "arrayHashBasis": "Native center crop and little-endian float32 scores in YX C order.",
        "modelArtifactId": MODEL.artifact_id,
        "modelRevision": zoo_myelin.REVISION,
        "modelLicense": MODEL.terms,
        "modelLicenseUrl": zoo_myelin.REPOSITORY + "/LICENSE",
        "modelConfigUrl": MODEL.rdf_url,
        "modelConfigSha256": PINS[CONFIG][1],
        "modelWeightsUrl": MODEL.url,
        "modelWeightsBytes": MODEL.bytes,
        "modelWeightsSha256": MODEL.sha256,
        "predictionSettings": {
            "processing": MODEL.processing,
            "activation": "independent sigmoid",
            "threshold": None,
            "resampling": "none",
            "device": "cpu",
            "threads": 1,
        },
        "displayOverlay": {
            "tintRgb": COLORS,
            "mapping": (
                "Blend the score-weighted mean tint over grayscale with opacity 0.85 times "
                "the greater score. Round to nearest uint8, ties to even. The thumbnail "
                "averages each 2 × 2 overlay block and rounds the same way. Lossless WebP."
            ),
        },
        "runtimeVersions": versions,
        "kernelSha256": {"zoo_myelin.py": digest(Path(zoo_myelin.__file__).read_bytes())},
        "reproduction": "scripts/qa/zoo_myelin_verify.py",
        "files": files,
    }
    return save_json(folder / "credit.json", credit)


def verify(root, out):
    raw, spacing, masks, record = source(root)
    raw, source_pin = native(out, "raw", raw, spacing)
    before = digest(raw)
    profile = _profile(
        MODEL,
        "myelin",
        MODEL.outputs,
        fixed_shape=MODEL.shape,
        spacing_um=spacing,
        dtypes=MODEL.dtypes,
    )
    with (
        tempfile.TemporaryDirectory(dir=out) as store,
        patch.dict(os.environ, LOCI_MODEL_HOME=store),
    ):
        profile.checkpoint.install(root / MODEL.filename)
        assert profile.checkpoint.ready()
        content = profile.checkpoint.read()

    values, layout = named_arrays(content)
    assert layout == zoo_myelin._LAYERS and len(values) == 110
    expected = reference(raw, values)
    del values

    from loci_engine.instanseg_backend import _import_and_verify_runtime

    _, runtime = _import_and_verify_runtime()
    versions = {
        "python": platform.python_version(),
        "machine": platform.machine(),
        **runtime["versions"],
        "torch_git": runtime["torch_git_version"],
        "torch_build_sha256": runtime["torch_build_configuration_sha256"],
        "scipy": scipy.__version__,
        "tifffile": tifffile.__version__,
        "Pillow": Image.__version__,
        "libwebp": features.version("webp"),
    }
    calls = 0

    def cancel():
        nonlocal calls
        calls += 1
        return calls == 10

    try:
        zoo_myelin.predict(profile.id, content, raw, cancel_check=cancel)
    except InterruptedError:
        assert calls == 10
    else:
        raise AssertionError("Cancellation returned a score")
    start = time.monotonic()
    scores = zoo_myelin.predict(profile.id, content, raw)
    elapsed = time.monotonic() - start
    repeat = zoo_myelin.predict(profile.id, content, raw)
    assert tuple(scores) == tuple(repeat) == MODEL.outputs and digest(raw) == before
    results = {}
    for key, score in scores.items():
        assert score.dtype == np.float32 and score.shape == MODEL.shape
        assert score.flags.c_contiguous and score.flags.owndata and not score.flags.writeable
        assert np.isfinite(score).all() and 0 <= score.min() < score.max() <= 1
        np.testing.assert_array_equal(score, repeat[key], strict=True)
        np.testing.assert_allclose(score, expected[key], atol=2e-4, rtol=0, equal_nan=False)
        delta = np.abs(score.astype(float) - expected[key])
        assert delta.mean() < 1e-7
        _, pin = native(out, key, score, spacing)
        _, reference_pin = native(out, key + "-reference", expected[key], spacing)
        means = {k: float(score[m == 255].mean(dtype=np.float64)) for k, m in masks.items()}
        assert means[key] > max(value for k, value in means.items() if k != key)
        results[key] = {
            "array_sha256": digest(score),
            "ome_tif_sha256": pin,
            "reference_array_sha256": digest(expected[key]),
            "reference_ome_tif_sha256": reference_pin,
            "samples": score.size,
            "max_abs": float(delta.max()),
            "mean_abs": float(delta.mean()),
            "mean_score_within_training_annotations": means,
        }
    return {
        "profile": profile.identity(),
        "runtime": versions,
        "pins": PINS,
        "dandi_assets": ASSETS,
        "input_array_sha256": before,
        "input_ome_tif_sha256": source_pin,
        "verified_numeric_ranges": 110,
        "cancelled_and_repeated": True,
        "first_prediction_seconds": elapsed,
        "fields": results,
        "credit_sha256": gallery(out, raw, scores, spacing, record, versions),
    }


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Run with assertions enabled")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    output = args.out.resolve()
    output.mkdir(mode=0o700)
    report = verify(args.root.resolve(strict=True), output)
    save_json(output / "report.json", report)
    print(json.dumps(report["fields"], indent=2))
