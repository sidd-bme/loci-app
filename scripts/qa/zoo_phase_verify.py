"""Offline check of the publisher pair, two PLOS movie frames and gallery.

Use a fresh private output directory and the single-thread settings in
docs/design/ZOO_PHASE.md. FFmpeg is only used here, on the pinned supplement.
"""

import argparse
import hashlib
import io
import json
import os
import platform
import subprocess
from pathlib import Path

import h5py
import numpy as np
import scipy
import tifffile
from loci_engine import zoo_phase as phase
from loci_engine.native_image import NativeSelection, inspect_native, read_native_region
from loci_engine.zoo_specialists import _profile
from PIL import Image, features
from zoo_phase_reference import reference, verified_tensors

MODEL = phase.MODEL
VIDEO = "pone.0027315.s014.avi"
SOURCE = "https://doi.org/10.1371/journal.pone.0027315"
ASSET = (
    "https://journals.plos.org/plosone/article/file?type=supplementary"
    "&id=10.1371/journal.pone.0027315.s014"
)
FILES = {
    MODEL.filename: (MODEL.bytes, MODEL.sha256),
    "rdf.yaml": (3712, "54421c7a9f1dd2d4a62171fb64d2946b1fae0173d43f62cf2b840a8b828a3e3b"),
    "exampleImage.npy": (
        414848,
        "701975d2faa504c29ab9eb54f0221262afe7c6703685c4793138c4b597bce5c4",
    ),
    "resultImage.npy": (
        1659008,
        "6b7c7c6979768bb4efb6801e7a7cf45907bd4b222a3f0bdc5f8ed9feab239683",
    ),
    "exampleImage.tiff": (
        414928,
        "712a5da432a1c2e5646c5681bc95c6afe4e7caf552bfbbe81353e408da00bc88",
    ),
    "resultImage.tiff": (
        1659152,
        "2dc3ede355727e5b5805913a767fdb4a788f85d3106033f51067c8c17e938427",
    ),
    VIDEO: (5204982, "554d073728bae1ad8b2dfc38c77172caf0909f7e75e7c3be5b84935b8668c0f8"),
}
FRAMES = {
    210: "9f811d60625777b936e001ced29008fce9c8856269e4b447895f94e95ede0729",
    427: "475d42f1b78e2bf01e6d7a049b28bfbe2316f214ccc7003a76d4e4e63f3813c0",
}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def save_json(path, record):
    text = json.dumps(record, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    path.write_text(text, encoding="utf-8", newline="\n")
    return digest(path.read_bytes())


def authenticated(assets, name):
    size, expected = FILES[name]
    path = assets / name
    if path.is_symlink() or not path.is_file() or path.stat().st_size != size:
        raise ValueError(f"Expected original {name}")
    with path.open("rb") as file:
        data = file.read(size + 1)
    if len(data) != size or digest(data) != expected:
        raise ValueError(f"Unexpected {name} digest")
    return data


def native(path, sha256):
    meta = inspect_native(path, expected_sha256=sha256)
    assert meta.sample_semantics == "none"
    selection = NativeSelection(0, 0, 720, 576, expected_sha256=sha256)
    region = read_native_region(path, selection)
    assert region.axes == "YX" and region.pixels.dtype == np.uint8
    return region.pixels


def publisher_pair(assets):
    rdf = authenticated(assets, "rdf.yaml")
    assert MODEL.sha256.encode() in rdf
    x = np.load(io.BytesIO(authenticated(assets, "exampleImage.npy")), allow_pickle=False)
    y = np.load(io.BytesIO(authenticated(assets, "resultImage.npy")), allow_pickle=False)
    assert x.shape == y.shape == (1, 576, 720, 1)
    assert x.dtype == np.uint8 and y.dtype == np.float32 and np.isin(y, (0, 1)).all()
    with tifffile.TiffFile(io.BytesIO(authenticated(assets, "exampleImage.tiff"))) as tif:
        page = tif.pages[0]
        assert page.resolutionunit == tifffile.RESUNIT.CENTIMETER
        np.testing.assert_allclose(10000 / np.array(page.resolution), [1.6, 1.6], rtol=1e-9)
    raw = native(assets / "exampleImage.tiff", FILES["exampleImage.tiff"][1])
    np.testing.assert_array_equal(raw, x[0, :, :, 0], strict=True)
    output = tifffile.imread(io.BytesIO(authenticated(assets, "resultImage.tiff")))
    np.testing.assert_array_equal(output, y, strict=True)
    return raw, y[0, :, :, 0]


def movie_frames(assets):
    video = authenticated(assets, VIDEO)
    # Accept only the pinned AVI on stdin. Extract Y without RGB or range conversion.
    result = subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-threads",
            "1",
            "-filter_threads",
            "1",
            "-protocol_whitelist",
            "pipe",
            "-f",
            "avi",
            "-i",
            "pipe:0",
            "-vf",
            r"select=eq(n\,210)+eq(n\,427),extractplanes=y",
            "-fps_mode",
            "passthrough",
            "-frames:v",
            "2",
            "-threads",
            "1",
            "-pix_fmt",
            "gray",
            "-f",
            "rawvideo",
            "pipe:1",
        ],
        input=video,
        stdout=subprocess.PIPE,
        timeout=30,
        check=True,
    )
    data = np.frombuffer(result.stdout, np.uint8).reshape(2, *phase.SHAPE)
    for (frame, pin), raw in zip(FRAMES.items(), data, strict=True):
        if digest(raw) != pin:
            raise ValueError(f"Decoded Video S11 frame {frame} differs from the reference")
        yield frame, raw


def write_plane(out, name, plane):
    path = out / f"{name}.tif"
    tifffile.imwrite(path, plane, photometric="minisblack", metadata=None)
    np.testing.assert_array_equal(tifffile.imread(path), plane, strict=True)
    return digest(path.read_bytes())


def gallery(out, raw, score, versions):
    root = out / "examples" / MODEL.profile_id
    root.mkdir(parents=True)
    gray = raw[:, :, None].astype(np.float64)
    tint = [0, 165, 206]
    alpha = 0.72 * score[:, :, None].astype(np.float64)
    blended = np.rint(gray * (1 - alpha) + tint * alpha).astype(np.uint8)
    overlay = Image.fromarray(blended)
    files = {}
    for name, view in (
        ("original.webp", Image.fromarray(raw).convert("RGB")),
        ("overlay.webp", overlay),
        ("thumbnail.webp", overlay.resize((360, 288), Image.Resampling.LANCZOS)),
    ):
        path = root / name
        view.save(path, lossless=True, method=6)
        with Image.open(path) as replay:
            assert replay.mode == "RGB" and replay.tobytes() == view.tobytes()
        files[name] = {"sha256": digest(path.read_bytes()), "dimensionsXY": view.size}
    credit = {
        "modelId": MODEL.profile_id,
        "modelVersion": MODEL.version,
        "kind": "prediction",
        "subject": "Rat pancreatic stem cells in a published time-lapse movie.",
        "attribution": (
            "© 2011 Daniel H. Rapoport, Tim Becker, Amir Madany Mamlouk, Simone Schicktanz "
            "and Charli Kruse. PLOS ONE 6, e27315, Video S11. Loci extracted frame 210 "
            "(zero-based), added the score overlay and reduced the preview."
        ),
        "imageLicense": "CC-BY-4.0",
        "licenseUrl": "https://creativecommons.org/licenses/by/4.0/",
        "licenseRecord": "https://api.figshare.com/v2/articles/131911/versions/1",
        "sourceUrl": SOURCE + ".s014",
        "sourceAssetUrl": ASSET,
        "publicationUrl": SOURCE,
        "displayTransform": (
            "Decoded grayscale luma at native movie size. Higher scores give a stronger cyan "
            "tint. No threshold or smoothing."
        ),
        "predictionOrigin": (
            "Loci ran the pancreatic U-Net on this compressed movie frame. Its contrast mode "
            "and pixel size are unconfirmed. Check grid artifacts and missed edges. "
            "Scores do not identify individual cells."
        ),
        "imageLabel": "Movie frame",
        "comparisonLabel": "Foreground score",
        "selection": (
            "Full field near the middle of Video S11, position 7 of 10. "
            "Illustration only. Possible training overlap."
        ),
        "sourceFiles": {VIDEO: FILES[VIDEO][1]},
        "sourceFrameIndex": 210,
        "sourceAxes": "YX",
        "sourceShapeYX": raw.shape,
        "sourceDtype": "uint8",
        "sourceSamples": "Y plane of the decoded YUV420p frame",
        "sourcePixelArraySha256": digest(raw),
        "cropYXHW": [0, 0, *raw.shape],
        "calibration": "Movie pixels. No physical calibration assigned.",
        "modelArtifactId": MODEL.artifact_id,
        "modelUrl": MODEL.rdf_url,
        "modelSource": MODEL.url,
        "modelLicense": MODEL.terms,
        "modelLicenseUrl": "https://spdx.org/licenses/BSD-2-Clause.html",
        "modelWeightsSha256": MODEL.sha256,
        "modelWeightsBytes": MODEL.bytes,
        "scoreArraySha256": {"foreground": digest(score)},
        "arrayHashBasis": "C-order YX uint8 luma and little-endian float32 scores.",
        "predictionSettings": {
            "processing": MODEL.processing,
            "normalization": "float32 (x - min) / (max - min + 1e-6)",
            "activation": "sigmoid",
            "threshold": None,
            "resampling": "none",
            "device": "cpu",
            "threads": 1,
        },
        "runtimeVersions": versions,
        "displayOverlay": {
            "tintRgb": tint,
            "opacityPerScore": 0.72,
            "mapping": "Blend RGB in float64, round to nearest, ties to even.",
        },
        "cardDisplay": "Lossless WebP. Lanczos thumbnail of the full overlay.",
        "files": files,
    }
    return save_json(root / "credit.json", credit)


def compare(out, name, raw, checkpoint, tensors, mask=None):
    before = digest(raw)
    prediction = phase.predict(MODEL.profile_id, checkpoint, raw)
    assert list(prediction) == ["foreground"] and digest(raw) == before
    score = prediction["foreground"]
    assert score.shape == phase.SHAPE and score.dtype.str == "<f4"
    assert score.flags.c_contiguous and score.flags.owndata and not score.flags.writeable
    assert np.isfinite(score).all() and 0 <= score.min() < 0.5 < score.max() <= 1
    expected = reference(tensors, raw)
    np.testing.assert_allclose(score, expected, atol=1e-4, rtol=0, equal_nan=False)
    diff = np.abs(expected - score)
    summary = {
        "source_yx_sha256": before,
        "score_yx_sha256": digest(score),
        "reference_f64_sha256": digest(expected),
        "score_tiff_sha256": write_plane(out, name + "-foreground", score),
        "pixels": score.size,
        "min": float(score.min()),
        "max": float(score.max()),
        "mean": float(score.mean(dtype=np.float64)),
        "above_half": int((score > 0.5).sum()),
        "max_abs": float(diff.max()),
        "mean_abs": float(diff.mean()),
        "reference_disagreements_at_half": int(((score > 0.5) != (expected > 0.5)).sum()),
    }
    if mask is not None:
        published = mask.astype(bool)
        summary["publisher_disagreements_at_half"] = int(((score > 0.5) != published).sum())
        np.testing.assert_array_equal(score > 0.5, published, strict=True)
        np.testing.assert_array_equal(expected > 0.5, published, strict=True)
    return summary, score


def verify(out, assets, versions):
    profile = _profile(
        MODEL,
        "phase",
        MODEL.outputs,
        fixed_shape=MODEL.shape,
        spacing_um=MODEL.reference_spacing_um,
        dtypes=MODEL.dtypes,
    )
    store = profile.checkpoint
    store.install(assets / MODEL.filename)
    assert store.ready()
    data = store.read()
    tensors = verified_tensors(data)
    raw, mask = publisher_pair(assets)
    result, score = compare(out, "publisher", raw, data, tensors, mask)
    fields = {"publisher": result}
    calls = 0

    def cancel():
        nonlocal calls
        calls += 1
        return calls >= 23  # Cancel after the first encoder pair.

    try:
        phase.predict(MODEL.profile_id, data, raw, cancel_check=cancel)
    except InterruptedError:
        pass
    else:
        raise AssertionError("Cancellation returned a prediction")
    rerun = phase.predict(MODEL.profile_id, store.read(), raw)
    np.testing.assert_array_equal(rerun["foreground"], score, strict=True)
    for frame, pixels in movie_frames(assets):
        name = f"s11-{frame}"
        pin = write_plane(out, name, pixels)
        field = native(out / f"{name}.tif", pin)
        np.testing.assert_array_equal(field, pixels, strict=True)
        fields[name], score = compare(out, name, field, data, tensors)
        fields[name]["field_tiff_sha256"] = pin
        if frame == 210:
            fields[name]["credit_sha256"] = gallery(out, field, score, versions)
    return {
        "profile": profile.identity(),
        "versions": versions,
        "original_files": FILES,
        "verified_tensors": len(tensors),
        "cancelled_and_repeated": True,
        "fields": fields,
    }


def main():
    import torch

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("assets", type=Path)
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    if not __debug__:
        raise RuntimeError("Run the verifier with assertions enabled")
    torch.set_num_threads(1)
    torch.set_num_interop_threads(1)
    out = args.out.resolve()
    out.mkdir(mode=0o700)
    os.environ["LOCI_MODEL_HOME"] = str(out / "models")
    versions = {
        "python": platform.python_version(),
        "machine": platform.machine(),
        "torch": str(torch.__version__),
        "torch_git": torch.version.git_version,
        "numpy": np.__version__,
        "scipy": scipy.__version__,
        "h5py": h5py.__version__,
        "tifffile": tifffile.__version__,
        "Pillow": Image.__version__,
        "libwebp": features.version("webp"),
        "ffmpeg": subprocess.check_output(["ffmpeg", "-version"], text=True).split()[2],
    }
    report = verify(out, args.assets.resolve(strict=True), versions)
    save_json(out / "report.json", report)
    print(json.dumps(report["fields"], indent=2))


if __name__ == "__main__":
    main()
