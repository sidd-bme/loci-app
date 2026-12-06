"""Reproduce the InstanSeg fluorescence reference example from two local upstream files.

Usage: python scripts/fixtures/instanseg_fluorescence.py RELEASE_ZIP FLUORESCENCE_TIF
The atlas credit identifies the exact public files. No model is downloaded or executed.
The three TIFFs are quantitative interchange fixtures. WebPs are for display only.
"""

import argparse
import hashlib
import io
from pathlib import Path
from zipfile import ZipFile

import numpy as np
import tifffile
from PIL import Image

MODEL_ID = "instanseg-fluorescence"
ATLAS = (
    Path(__file__).resolve().parents[2]
    / "desktop/src/renderer/model-zoo/examples"
    / MODEL_ID
)
RELEASE = "d5289ce1c74bc33e72b60551782210a3842d23c820dee86103c9a4fae5f0526e"
ORIGINAL = "d0f254594fcd69e74909e24df47263495aff5f925dbf1219bd351e26c783be9f"
MEMBERS = {
    "test-input.npy": "2c65ea28d752e79281f530ef5292b06fb221e9b314908d7e9092efaba02168ff",
    "test-output_instance_segmentation.npy": "c723b2b160a1803dbe1933757334416ae8c0b29e561175a145d27669bd9f2924",
}


def require_digest(path, expected):
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != expected:
            raise ValueError(f"File digest mismatch: {path.name}")


def read_tensor(bundle, name):
    payload = bundle.read(name)
    if hashlib.sha256(payload).hexdigest() != MEMBERS[name]:
        raise ValueError(f"Tensor digest mismatch: {name}")
    tensor = np.load(io.BytesIO(payload), allow_pickle=False)
    if tensor.dtype != np.float32 or tensor.shape != (1, 2, 256, 256):
        raise ValueError(f"Unexpected tensor shape or type: {name}")
    return tensor[0]


def save_display_views(output, source, cells):
    # Use a distinct colour for each recorded channel, without assigning stains.
    cyan = np.clip((source[0].astype(float) - 2) / (91 - 2), 0, 1)
    rose = np.clip((source[1].astype(float) - 1) / (100 - 1), 0, 1)
    composite = cyan[..., None] * [30, 204, 221] + rose[..., None] * [238, 87, 158]
    original = np.rint(np.clip(composite, 0, 255)).astype(np.uint8)

    padded = np.pad(cells, 1, mode="edge")
    contour = (cells != 0) & (
        (cells != padded[1:-1, :-2])
        | (cells != padded[1:-1, 2:])
        | (cells != padded[:-2, 1:-1])
        | (cells != padded[2:, 1:-1])
    )
    overlay = original.copy()
    overlay[contour] = (255, 229, 134)
    for name, view in (
        ("original", original),
        ("overlay", overlay),
        ("thumbnail", overlay),
    ):
        Image.fromarray(view).save(output / f"{name}.webp", lossless=True, method=6)


def reproduce(release, fluorescence, output):
    require_digest(release, RELEASE)
    require_digest(fluorescence, ORIGINAL)
    with ZipFile(release) as bundle:
        reference = read_tensor(bundle, "test-input.npy")
        masks = read_tensor(bundle, "test-output_instance_segmentation.npy")
    full = tifffile.imread(fluorescence)
    if full.shape != (2, 450, 450) or full.dtype != np.uint8:
        raise ValueError("Unexpected repository example")
    source = full[:, 74:330, 159:415]
    if not np.array_equal(source, reference):
        raise ValueError("Registered original crop differs from the model input")
    if not (np.isfinite(masks).all() and masks.min() == 0 and masks.max() <= 65535):
        raise ValueError("Invalid reference labels")
    labels = masks.astype(np.uint16)
    if not np.array_equal(masks, labels):
        raise ValueError("Cannot represent labels exactly")

    output.mkdir(parents=True, exist_ok=True)
    # The original ImageJ file supplies no acquisition pixel size.
    # Preserve pixel units; the model descriptor's 0.5 µm scale describes its working grid.
    tifffile.imwrite(
        output / "source-crop.tif",
        source,
        photometric="minisblack",
        imagej=True,
        metadata={"axes": "CYX"},
        compression="zlib",
    )
    for name, plane in zip(("nuclei", "cells"), labels, strict=True):
        tifffile.imwrite(
            output / f"{name}-labels.tif",
            plane,
            photometric="minisblack",
            metadata={"axes": "YX"},
            compression="zlib",
        )
    save_display_views(output, source, labels[1])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("release", type=Path)
    parser.add_argument("fluorescence", type=Path)
    parser.add_argument("--output", type=Path, default=ATLAS)
    args = parser.parse_args()
    reproduce(args.release, args.fluorescence, args.output)
