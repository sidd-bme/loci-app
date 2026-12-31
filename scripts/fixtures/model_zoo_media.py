"""Verify the five original Model Zoo examples and render their documented display overlays."""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
from urllib.parse import urlsplit

import numpy as np
from PIL import Image, ImageChops

EXAMPLES = (
    Path(__file__).resolve().parents[2] / "desktop/src/renderer/model-zoo/examples"
)
MICROSAM_EM_IDS = {f"micro-sam-vit-{letter}-em-organelles" for letter in "tbl"}
MICROSAM_IDS = {"micro-sam-vit-b-lm", "micro-sam-vit-l-lm", "micro-sam-vit-t-lm", *MICROSAM_EM_IDS}
PROFILE_IDS = {
    "cellpose-sam",
    "cellpose-sam-v2",
    *MICROSAM_IDS,
    "stardist-2d-versatile-fluo",
    "stardist-2d-paper-dsb2018",
    "bioimageio-nuclei-boundary-onnx",
    "puma-tissue-cpu",
}
RENDERED_PROFILE_IDS = {
    "bioimageio-nuclei-boundary-onnx",
    *MICROSAM_IDS,
    "puma-tissue-cpu",
    "stardist-2d-versatile-fluo",
    "stardist-2d-paper-dsb2018",
}


def file_sha256(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def render_overlay(directory: Path, credit: dict) -> tuple[Image.Image, np.ndarray]:
    style = credit["displayOverlay"]
    original_path = directory / "original.webp"
    labels_path = directory / "prediction.png"
    for path in (original_path, labels_path):
        assert file_sha256(path) == credit["files"][path.name]["sha256"], path.name
    with Image.open(original_path) as image:
        original = np.array(image.convert("RGB"))
    with Image.open(labels_path) as image:
        labels = np.array(image)

    dtype = {"uint8": "u1", "uint16-le": "<u2"}[style["maskDtype"]]
    assert labels.dtype == np.dtype(dtype) and labels.shape == original.shape[:2]
    assert (
        hashlib.sha256(labels.tobytes()).hexdigest()
        == credit["predictedLabelArraySha256"]
    )
    if "classId" in style:
        counts = np.bincount(labels.ravel(), minlength=len(credit["classPixelCounts"]))
        assert counts.tolist() == credit["classPixelCounts"]
        target = labels == style["classId"]
    else:
        assert style["backgroundId"] == 0
        target = labels != 0
        assert np.count_nonzero(target) == credit["predictedForegroundPixels"]
        assert np.unique(labels[target]).size == credit["predictedInstanceCount"]

    # Repeated four-neighbour erosion gives an inward ring for each exact ID.
    outline = style["outline"]
    assert outline["connectivity"] == 4 and outline["widthPx"] > 0
    interior = np.where(target, labels, 0)
    for _ in range(outline["widthPx"]):
        padded = np.pad(interior, 1)
        same_id = (
            (interior == padded[:-2, 1:-1])
            & (interior == padded[2:, 1:-1])
            & (interior == padded[1:-1, :-2])
            & (interior == padded[1:-1, 2:])
        )
        interior = np.where(same_id, interior, 0)

    palette = np.asarray(style["paletteRgb"], dtype=np.uint8)
    palette_indices = (labels[target].astype(np.int64) - 1) % len(palette)
    colors = palette[palette_indices]
    on_edge = interior[target] == 0
    if "rgb" in outline:
        colors[on_edge] = outline["rgb"]
    alpha = np.where(on_edge, outline["opacity"], style["fillOpacity"])[:, None]
    assert np.all((0 < alpha) & (alpha <= 1))
    rendered = original.copy()
    rendered[target] = np.rint((1 - alpha) * original[target] + alpha * colors).astype(
        np.uint8
    )
    return Image.fromarray(rendered), target


def render_thumbnail(
    image: Image.Image, credit: dict, size: tuple[int, int]
) -> Image.Image:
    crop = credit.get("cardDisplay", {}).get("cropBoxXYXY")
    if crop is not None:
        left, top, right, bottom = crop
        assert 0 <= left < right <= image.width and 0 <= top < bottom <= image.height
        image = image.crop(tuple(crop))
    return image.resize(size, Image.Resampling.LANCZOS)


def verify_microsam_source(directory: Path, credit: dict) -> None:
    em = directory.name in MICROSAM_EM_IDS
    profile = "micro-sam-vit-b-em-organelles" if em else "micro-sam-vit-b-lm"
    source_path = EXAMPLES / profile / "source.png"
    if em:
        assert credit["rawData"]["sharedSourceProfile"] == profile
        assert file_sha256(source_path) == credit["rawData"]["sharedSourcePngSha256"]
    with (
        Image.open(source_path) as source,
        Image.open(directory / "original.webp") as display,
    ):
        raw = np.asarray(source)
        if em:
            assert raw.dtype == np.uint8 and raw.shape == (1080, 1440)
            assert credit["cropAndIntensity"]["intensityWindow"]["maxValue"] == 255
        else:
            assert raw.dtype == np.uint16 and raw.shape == (1020, 1360)
        assert (
            hashlib.sha256(raw.astype("u1" if em else "<u2", copy=False).tobytes()).hexdigest()
            == credit["rawData"]["nativePlaneArraySha256"]
        )
        max_value = credit["cropAndIntensity"]["intensityWindow"]["maxValue"]
        gray = np.rint(np.clip(raw, 0, max_value) * (255.0 / max_value)).astype(
            np.uint8
        )
        np.testing.assert_array_equal(
            np.asarray(display.convert("RGB")), np.repeat(gray[..., None], 3, axis=2)
        )


def import_microsam_prediction(directory: Path, reference: Path) -> None:
    """Publish the exact upstream reference plane without running or changing the model."""
    credit_path = directory / "credit.json"
    credit = json.loads(credit_path.read_text())
    verify_microsam_source(directory, credit)
    assert file_sha256(reference) == credit["rawData"]["upstreamPromptMaskNpySha256"]
    batch = np.load(reference, allow_pickle=False)
    shape = (1080, 1440) if directory.name in MICROSAM_EM_IDS else (1020, 1360)
    assert batch.dtype == np.uint8 and batch.shape == (1, 1, 1, *shape)
    labels = batch[0, 0, 0]
    assert np.unique(labels).tolist() == [0, 1]
    assert (
        hashlib.sha256(labels.tobytes()).hexdigest()
        == credit["predictedLabelArraySha256"]
    )
    assert int(np.count_nonzero(labels)) == credit["predictedForegroundPixels"]
    path = directory / "prediction.png"
    Image.fromarray(labels).save(path, optimize=True)
    credit["files"][path.name]["sha256"] = file_sha256(path)
    credit["files"][path.name]["bytes"] = path.stat().st_size
    credit_path.write_text(json.dumps(credit, ensure_ascii=False, indent=2) + "\n")
    regenerate_overlay(directory)


def regenerate_overlay(directory: Path) -> None:
    """Regenerate lossless renditions from the existing display image and frozen label PNG."""
    credit_path = directory / "credit.json"
    credit = json.loads(credit_path.read_text())
    overlay, _ = render_overlay(directory, credit)
    thumbnail_size = tuple(credit["files"]["thumbnail.webp"]["dimensionsXY"])
    thumbnail = render_thumbnail(overlay, credit, thumbnail_size)
    for name, image in (("overlay.webp", overlay), ("thumbnail.webp", thumbnail)):
        path = directory / name
        image.save(path, lossless=True, method=6)
        credit["files"][name]["sha256"] = file_sha256(path)
        if "bytes" in credit["files"][name]:
            credit["files"][name]["bytes"] = path.stat().st_size
    credit_path.write_text(json.dumps(credit, ensure_ascii=False, indent=2) + "\n")


def verify_cellpose_contours(directory: Path, credit: dict) -> None:
    with Image.open(directory / "prediction.png") as prediction:
        labels = np.array(prediction)
    with Image.open(directory / "original.webp") as image:
        expected = np.array(image.convert("RGB"))
    assert labels.dtype == np.uint16 and labels.shape == expected.shape[:2]
    assert hashlib.sha256(labels.tobytes()).hexdigest() == credit["predictedLabelArraySha256"]
    assert len(np.unique(labels[labels != 0])) == credit["predictedInstanceCount"]
    assert np.count_nonzero(labels) == credit["predictedForegroundPixels"]
    padded = np.pad(labels, 1)
    edge = (labels != 0) & (
        (labels != padded[:-2, 1:-1]) | (labels != padded[2:, 1:-1])
        | (labels != padded[1:-1, :-2]) | (labels != padded[1:-1, 2:])
    )
    style = credit["overlayContour"]
    assert style["connectivity"] == 4 and style["widthPx"] == 1
    alpha = style["opacity"]
    expected[edge] = np.rint(expected[edge] * (1 - alpha) + np.array(style["rgb"]) * alpha)
    with Image.open(directory / "overlay.webp") as overlay:
        assert np.array_equal(expected, np.asarray(overlay.convert("RGB"))), directory.name


def verify_example(directory: Path) -> dict:
    credit = json.loads((directory / "credit.json").read_text())
    assert credit["modelId"] == directory.name
    for field in (
        "modelVersion",
        "subject",
        "attribution",
        "imageLicense",
        "displayTransform",
    ):
        assert isinstance(credit[field], str) and credit[field].strip(), (
            directory.name,
            field,
        )
    for field in ("sourceUrl", "publicationUrl", "licenseUrl"):
        link = urlsplit(credit[field])
        assert link.scheme == "https" and link.hostname and not link.username, (
            directory.name,
            field,
        )

    paired = credit["kind"] == "prediction"
    assert paired or credit["kind"] == "input-only"
    assert bool(credit["predictionOrigin"]) == paired
    required = {"original.webp", "thumbnail.webp"}
    if paired:
        required.add("overlay.webp")
    files = {
        path.name
        for path in directory.iterdir()
        if path.suffix.lower() in {".png", ".webp"}
    }
    assert required <= files and files == set(credit["files"]), directory.name
    assert paired or not ({"overlay.webp", "prediction.png"} & files)

    dimensions = {}
    for name in sorted(files):
        path = directory / name
        assert file_sha256(path) == credit["files"][name]["sha256"], name
        with Image.open(path) as image:
            image.load()
            assert image.format == {".webp": "WEBP", ".png": "PNG"}[path.suffix.lower()]
            assert list(image.size) == credit["files"][name]["dimensionsXY"], name
            dimensions[name] = image.size
    w, h = dimensions["original.webp"]
    tw, th = dimensions["thumbnail.webp"]
    assert tw <= w and th <= h, (directory.name, "thumbnail exceeds the source field")
    if paired:
        assert dimensions["overlay.webp"] == (w, h)
        with (
            Image.open(directory / "original.webp") as source,
            Image.open(directory / "overlay.webp") as overlay,
        ):
            difference = ImageChops.difference(
                source.convert("RGB"), overlay.convert("RGB")
            )
            assert difference.getbbox() is not None, (
                directory.name,
                "identical comparison images",
            )
        if "prediction.png" in dimensions:
            assert dimensions["prediction.png"] == (w, h)
    preview_source = "overlay.webp" if paired else "original.webp"
    with (
        Image.open(directory / preview_source) as full,
        Image.open(directory / "thumbnail.webp") as thumbnail,
    ):
        expected = render_thumbnail(full.convert("RGB"), credit, (tw, th))
        assert (
            ImageChops.difference(expected, thumbnail.convert("RGB")).getbbox() is None
        ), (
            directory.name,
            "the card must show the recorded crop and the same contrast and prediction layer as its detail view",
        )
    result = {
        "model_id": directory.name,
        "kind": credit["kind"],
        "sizes_xy": dimensions,
    }
    if directory.name in {"cellpose-sam", "cellpose-sam-v2"}:
        verify_cellpose_contours(directory, credit)
    if directory.name in MICROSAM_IDS:
        verify_microsam_source(directory, credit)
    if directory.name in RENDERED_PROFILE_IDS:
        expected_overlay, target = render_overlay(directory, credit)
        with (
            Image.open(directory / "original.webp") as source,
            Image.open(directory / "overlay.webp") as overlay,
        ):
            observed = np.asarray(overlay.convert("RGB"))
            changed = np.any(np.asarray(source.convert("RGB")) != observed, axis=2)
            assert np.array_equal(observed, np.asarray(expected_overlay)), (
                directory.name
            )
            assert np.count_nonzero(changed & ~target) == 0, directory.name
            result["native_outside_mask_changed_pixels"] = int(
                np.count_nonzero(changed & ~target)
            )
            result["native_changed_pixels"] = int(np.count_nonzero(changed))
            result["native_target_pixels"] = int(np.count_nonzero(target))
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--regenerate-overlay", action="append", choices=sorted(RENDERED_PROFILE_IDS)
    )
    parser.add_argument("--microsam-reference-mask", type=Path)
    parser.add_argument("--microsam-profile", choices=sorted(MICROSAM_IDS), default="micro-sam-vit-b-lm")
    args = parser.parse_args()
    if args.microsam_reference_mask:
        import_microsam_prediction(
            EXAMPLES / args.microsam_profile, args.microsam_reference_mask
        )
    for model_id in args.regenerate_overlay or ():
        regenerate_overlay(EXAMPLES / model_id)
    print(
        json.dumps(
            [verify_example(EXAMPLES / model_id) for model_id in sorted(PROFILE_IDS)]
        )
    )
