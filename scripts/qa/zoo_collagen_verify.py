"""Reproduce CoCoMASLD CPU scores, the published slide comparison and gallery.

Offline, one thread, using the engine environment. See docs/design/ZOO_COLLAGEN.md
for the five original input files. Only a fresh output directory is written.
"""

import argparse
import hashlib
import json
import os
import platform
import uuid
from pathlib import Path

import cv2
import h5py
import numpy as np
import openslide
import tifffile
from loci_engine import zoo_collagen as psr
from loci_engine.native_image import NativeSelection, inspect_native, read_native_region
from loci_engine.pinned_checkpoint import PinnedCheckpoint
from PIL import Image, features
from zoo_collagen_reference import reference, verified_tensors

SLIDE = "example_PSR_slide.ndpi"
SOURCE = "https://doi.org/10.5281/zenodo.20929332"
ARCHIVE = "0f637be8a58e777c7be511f01e9caac32b3d73d2eeb2870efae22a5df8aaef6c"
PUBLISHED = {
    psr.COLLAGEN: "example_collagen_segmentation.tiff",
    psr.TISSUE: "example_tissue_segmentation_raw.tiff",
}
FILES = {
    SLIDE: (401_946_806, "c28c3ff307747737ad5d2d9edf095ba30dca1a268dc9cf13f9181755f4f40703"),
    PUBLISHED[psr.COLLAGEN]: (
        108_373_922,
        "f113243e50ed96dda071339fd1ff3eafc4554f1a8d84b4afcbb2b1c70baaa6c3",
    ),
    PUBLISHED[psr.TISSUE]: (
        51_985_966,
        "5430182cabeb0b2aae0a85373cbeba5887e5eacd01993fcd528e3d37dde72500",
    ),
}
GALLERY_YX = (19456, 6400)
CROPS = {
    GALLERY_YX: "4ae798f5cccd938f60df810e24fb0c6e4c1a3196c7ba96ef3c68e658883f2d41",
    (41728, 7168): "4c232fba94d5871775594165b3f69341138c2a997ace6d03b3c182e998af108f",
    (38144, 22528): "4ca1f77857360d502d59c46f444e7b896550e6b0d5f1659a1176591f3188d03c",
}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def authenticated(assets, name):
    path = assets / name
    size, digest = FILES[name]
    if path.is_symlink() or not path.is_file() or path.stat().st_size != size:
        raise ValueError(f"Expected the original public {name}")
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != digest:
            raise ValueError(f"Unexpected {name} digest")
    return path


def read_tile(slide, y, x):
    rgba = np.asarray(slide.read_region((x, y), 0, (512, 512)))
    assert rgba.shape == (512, 512, 4) and rgba.dtype == np.uint8
    assert np.all(rgba[:, :, 3] == 255)
    rgb = rgba[:, :, :3].copy()
    if (y, x) in CROPS:
        assert sha(rgb) == CROPS[y, x]
    rgb.flags.writeable = False
    return rgb


def fixture(slide, out):
    assert slide.dimensions == (39424, 64512)
    assert slide.properties["openslide.objective-power"] == "40"
    assert slide.properties["openslide.vendor"] == "hamamatsu"
    spacing = [float(slide.properties["openslide.mpp-" + a]) for a in "yx"]
    assert spacing == [0.22093100324768575] * 2
    rgb = read_tile(slide, *GALLERY_YX)
    path = out / "psr.ome.tif"
    tifffile.imwrite(
        path,
        rgb,
        photometric="rgb",
        metadata={
            "UUID": str(uuid.uuid5(uuid.NAMESPACE_URL, SOURCE + "#" + sha(rgb))),
            "axes": "YXS",
            "PhysicalSizeX": spacing[1],
            "PhysicalSizeY": spacing[0],
            "PhysicalSizeXUnit": "µm",
            "PhysicalSizeYUnit": "µm",
            "Description": f"Marta Wojciechowska, CoCoMASLD PSR liver, 40×, {SOURCE}, CC BY 4.0. "
            f"Loci level-zero RGB crop YX {GALLERY_YX}. Source SHA-256 {FILES[SLIDE][1]}.",
        },
    )
    np.testing.assert_array_equal(tifffile.imread(path), rgb, strict=True)
    meta = inspect_native(path)
    assert meta.sample_semantics == "RGB" and meta.physical_calibration.unit == "µm"
    assert list(meta.physical_calibration.spacing) == spacing
    region = read_native_region(path, NativeSelection(0, 0, 512, 512, expected_sha256=meta.sha256))
    np.testing.assert_array_equal(region.pixels, rgb, strict=True)
    return spacing


def gray_and_range(rgb):
    gray = cv2.cvtColor((rgb / 255).astype(np.float32), cv2.COLOR_RGB2GRAY)
    return gray, (gray >= 0.05) & (gray <= 0.95)


def slide_threshold(slide):
    """Recompute the authors' luminance cutoff from bounded 8× downsampled strips."""
    level = slide.get_best_level_for_downsample(8)
    assert slide.level_downsamples[level] == 8
    w, h = slide.level_dimensions[level]
    samples = []
    for y in range(0, h, 64):
        rgba = np.asarray(slide.read_region((0, 8 * y), level, (w, min(64, h - y))))
        gray, valid = gray_and_range(rgba[:, :, :3])
        samples.append((gray[valid & (rgba[:, :, 3] > 0)] * 255).astype(np.uint8))
    threshold, _ = cv2.threshold(np.concatenate(samples), 0, 1, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    return threshold


def published_crop(path):
    """Decode just four complete 256 × 256 tiles from the authenticated slide map."""
    y, x = GALLERY_YX
    assert y % 256 == x % 256 == 0
    with tifffile.TiffFile(path) as tif:
        page = tif.pages[0]
        assert page.shape == (64512, 39424) and page.dtype == np.uint8
        assert page.tilelength == page.tilewidth == 256
        crop = np.empty((512, 512), dtype=np.uint8)
        for dy in (0, 256):
            for dx in (0, 256):
                i = (y + dy) // 256 * (39424 // 256) + (x + dx) // 256
                tif.filehandle.seek(page.dataoffsets[i])
                tile = page.decode(tif.filehandle.read(page.databytecounts[i]), i)[0]
                crop[dy : dy + 256, dx : dx + 256] = tile[0, :, :, 0]
    return crop


def compare_slide(slide, threshold, model, data, spacing, center, published):
    """Diagnostic only. These whole-slide operations never enter engine predictions."""
    i = np.arange(512)
    t = np.minimum(i + 0.5, 511.5 - i) / 256
    spline = np.where(t < 0.5, 2 * t**2, 1 - 2 * (1 - t) ** 2)
    window = np.outer(spline, spline).astype(np.float32)
    coeff = np.zeros((1024, 1024), np.float32)
    masks = {"continuous": np.zeros_like(coeff)}
    if model.profile_id == psr.TISSUE:
        # Investigate the near-binary published raw tissue TIFF separately.
        masks["threshold_before_blending_hypothesis"] = np.zeros_like(coeff)
    y, x = GALLERY_YX
    # Upstream batch order for this specific crop on the 256-pixel stride grid.
    assert (y % 1024, x % 1024) == (0, 256)
    phases = [(0, -256), (0, 256), (-256, -256), (-256, 256), (256, -256), (256, 256)]
    for dy, dx in phases + [(0, 0), (-256, 0), (256, 0)]:
        rgb = read_tile(slide, y + dy, x + dx)
        gray, valid = gray_and_range(rgb)
        keep = valid & (gray <= threshold / 255)
        assert keep.mean() >= 0.15
        if dy == dx == 0:
            score = center
        else:
            prediction = psr.predict(model.profile_id, data, rgb, spacing_yx_um=spacing)
            score = prediction[model.outputs[0]]
        box = np.s_[256 + dy : 768 + dy, 256 + dx : 768 + dx]
        coeff[box] += window
        for mode, canvas in masks.items():
            values = score if mode == "continuous" else score >= 0.5
            canvas[box] += (values * keep * 255).astype(np.uint8) * window
    core = np.s_[256:768, 256:768]
    assert np.all(coeff[core] > 0)

    def difference(values):
        diff = np.abs(values.astype(np.int16) - published)
        return {
            "equal_pixels": int((diff == 0).sum()),
            "maximum_byte_difference": int(diff.max()),
            "disagreements_at_128": int(((values >= 128) != (published >= 128)).sum()),
        }

    comparisons = {
        "published_yx_sha256": sha(published),
        "unmasked_single_tile": difference((center * 255).astype(np.uint8)),
    }
    for mode, canvas in masks.items():
        comparisons[mode] = difference((canvas[core] * (1 / coeff[core])).astype(np.uint8))
    return comparisons


def gallery(out, model, spacing, rgb, score, versions):
    folder = out / "examples" / model.profile_id
    folder.mkdir(parents=True)
    target = model.outputs[0]
    colour, tint, note = {
        "collagen": ("cyan", [0, 196, 224], "Stain changes can lead to over-segmentation."),
        "tissue": ("blue", [20, 108, 244], "Bright gaps can score highly before slide masking."),
    }[target]
    alpha = 0.62 * score[:, :, None].astype(np.float64)
    overlay = Image.fromarray(np.rint(rgb * (1 - alpha) + alpha * tint).astype(np.uint8))
    files = {}
    for name, view in (
        ("original.webp", Image.fromarray(rgb)),
        ("overlay.webp", overlay),
        ("thumbnail.webp", overlay.resize((320, 320), Image.Resampling.LANCZOS)),
    ):
        path = folder / name
        view.save(path, lossless=True, method=6)
        with Image.open(path) as decoded:
            np.testing.assert_array_equal(np.asarray(decoded), np.asarray(view), strict=True)
        files[name] = {"sha256": sha(path.read_bytes()), "dimensionsXY": list(view.size)}
    credit = {
        "modelId": model.profile_id,
        "modelVersion": model.version,
        "kind": "prediction",
        "subject": f"Picrosirius red liver section at 40×. {colour.capitalize()} shows the "
        f"raw {target} score.",
        "attribution": "Marta Wojciechowska, Decoding Fibrosis histology test data, version 3 "
        "(2026). Loci cropped the public example slide and added the score overlay.",
        "imageLicense": "CC-BY-4.0",
        "licenseUrl": "https://creativecommons.org/licenses/by/4.0/",
        "sourceUrl": SOURCE,
        "sourceAssetUrl": "https://zenodo.org/api/records/20929332/files/example_slide.zip/content",
        "publicationUrl": "https://doi.org/10.1097/HEP.0000000000001811",
        "displayTransform": f"Native RGB at {spacing[0]:.6f} µm/px. Higher scores give a "
        f"stronger {colour} tint. No threshold or slide mask.",
        "predictionOrigin": f"Loci ran {model.name} on this tile alone. {note} "
        "This uncalibrated score gives no area fraction or accuracy estimate.",
        "imageLabel": "Original PSR",
        "comparisonLabel": f"{target.capitalize()} score",
        "selection": "Selected for visible fibres and gaps before comparing predictions. "
        "Training overlap is unknown. Both models use this same field.",
        "sourceArchive": "example_slide.zip",
        "sourceArchiveSha256": ARCHIVE,
        "sourceMember": f"example_slide/{SLIDE}",
        "sourceFiles": {SLIDE: FILES[SLIDE][1]},
        "sourceShapeYX": [64512, 39424],
        "sourceLevel": 0,
        "sourceAxes": "YXS",
        "sourceDtype": "uint8",
        "sourceSamples": "RGB",
        "sourceSpacingYXum": spacing,
        "calibration": "OpenSlide level-zero mpp-y and mpp-x. Checked opaque alpha and omitted it.",
        "declaredStain": "Picrosirius red",
        "cropYXHW": [*GALLERY_YX, 512, 512],
        "sourcePixelArraySha256": sha(rgb),
        "modelArtifactId": model.artifact_id,
        "modelUrl": model.rdf_url,
        "modelSource": model.url,
        "modelLicense": model.terms,
        "modelLicenseUrl": f"https://github.com/mkatw/decoding-fibrosis/blob/{psr.REVISION}/LICENSE",
        "modelWeightsSha256": model.sha256,
        "modelWeightsBytes": model.bytes,
        "scoreArraySha256": {target: sha(score)},
        "arrayHashBasis": "C-order YXS uint8 RGB and YX little-endian float32 scores.",
        "predictionSettings": {
            "normalization": "Divide native RGB by 255, then convert to float32.",
            "activation": "sigmoid",
            "resampling": "none",
            "threshold": None,
            "device": "cpu",
            "threads": 1,
        },
        "runtimeVersions": versions,
        "displayOverlay": {
            "colorRgb": tint,
            "opacity": "0.62 × raw score. Blend RGB in float64, round to nearest, ties to even.",
        },
        "cardDisplay": "Overlay resized to 320 × 320 by Lanczos. All WebP files are lossless.",
        "files": files,
    }
    (folder / "credit.json").write_text(
        json.dumps(credit, indent=2, ensure_ascii=False, allow_nan=False) + "\n", encoding="utf-8"
    )


def verify_model(assets, out, slide, spacing, threshold, model, versions):
    key = model.profile_id
    store = PinnedCheckpoint(key, model.filename, model.bytes, model.sha256)
    store.install(assets / model.filename)
    assert store.ready()
    data = store.read()
    tensors = verified_tensors(key, data)
    fields = []
    for yx, digest in CROPS.items():
        rgb = read_tile(slide, *yx)
        prediction = psr.predict(key, data, rgb, spacing_yx_um=spacing)
        assert tuple(prediction) == model.outputs
        score = prediction[model.outputs[0]]
        assert score.shape == (512, 512) and score.dtype.str == "<f4"
        assert score.flags.c_contiguous and not score.flags.writeable and sha(rgb) == digest
        expected = reference(tensors, rgb)
        np.testing.assert_allclose(score, expected, atol=1e-4, rtol=0, equal_nan=False)
        diff = np.abs(expected - score)
        fields.append(
            {
                "crop_yxhw": [*yx, 512, 512],
                "rgb_sha256": digest,
                "score_sha256": sha(score),
                "reference_sha256": sha(expected),
                "max_abs": float(diff.max()),
                "mean_abs": float(diff.mean(dtype=np.float64)),
                "disagreements_at_half": int(((score >= 0.5) != (expected >= 0.5)).sum()),
            }
        )
        if yx == GALLERY_YX:
            center = score
            gallery(out, model, spacing, rgb, center, versions)
            tifffile.imwrite(out / (key + ".tif"), score, photometric="minisblack")
    rgb = read_tile(slide, *GALLERY_YX)
    calls = 0

    def cancel():
        nonlocal calls
        calls += 1
        return calls >= 20  # After weights and the first encoder pair.

    try:
        psr.predict(key, data, rgb, spacing_yx_um=spacing, cancel_check=cancel)
    except InterruptedError:
        pass
    else:
        raise AssertionError("Cancellation returned a result")
    rerun = psr.predict(key, store.read(), rgb, spacing_yx_um=spacing)[model.outputs[0]]
    np.testing.assert_array_equal(rerun, center, strict=True)
    published = published_crop(authenticated(assets, PUBLISHED[key]))
    compared = compare_slide(slide, threshold, model, data, spacing, center, published)
    if key == psr.COLLAGEN:
        assert compared["continuous"]["maximum_byte_difference"] <= 1
        assert compared["continuous"]["disagreements_at_128"] == 0
    else:
        assert compared["threshold_before_blending_hypothesis"]["equal_pixels"] == 512**2
    return {
        "model_sha256": sha(data),
        "verified_tensors": len(tensors),
        "fields": fields,
        "cancelled_and_repeated": True,
        "slide_field": compared,
    }


def main():
    import torch

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("assets", type=Path)
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    if not __debug__:
        raise RuntimeError("Run QA with assertions enabled")
    cv2.setNumThreads(1)
    cv2.ocl.setUseOpenCL(False)
    torch.set_num_threads(1)
    torch.set_num_interop_threads(1)
    assets = args.assets.resolve(strict=True)
    out = args.out.resolve()
    out.mkdir()
    os.environ["LOCI_MODEL_HOME"] = str(out / "models")
    versions = {
        "python": platform.python_version(),
        "machine": platform.machine(),
        "torch": str(torch.__version__),
        "torch_git": torch.version.git_version,
        "numpy": np.__version__,
        "h5py": h5py.__version__,
        "openslide": openslide.__library_version__,
        "openslide-python": openslide.__version__,
        "tifffile": tifffile.__version__,
        "Pillow": Image.__version__,
        "libwebp": features.version("webp"),
        "opencv": cv2.__version__,
    }
    with openslide.OpenSlide(authenticated(assets, SLIDE)) as slide:
        spacing = fixture(slide, out)
        threshold = slide_threshold(slide)
        assert threshold == 192
        report = {
            "versions": versions,
            "spacing_yx_um": spacing,
            "otsu_threshold": threshold,
            "fixture_sha256": sha((out / "psr.ome.tif").read_bytes()),
            "models": {},
        }
        for key, model in psr.MODELS.items():
            result = verify_model(assets, out, slide, spacing, threshold, model, versions)
            report["models"][key] = result
            print(key, result, flush=True)
    (out / "report.json").write_text(json.dumps(report, indent=2, allow_nan=False) + "\n")


if __name__ == "__main__":
    main()
