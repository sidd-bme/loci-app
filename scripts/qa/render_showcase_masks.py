"""Render the six BBBC034 masks against the registered native image planes."""

import argparse
import csv
import hashlib
import json
from pathlib import Path

import numpy as np
import tifffile
from PIL import Image
from scipy.ndimage import binary_erosion

SOURCE_SHA256 = "70655f858882e85928f8e10472bc72e2424485beb70dc9667ccf2d50b15345a1"
LABEL_SHA256 = "de62f4cedf20ba8aec478b1f1ef5c56643e12da143aabcb6b477c34738c27d6f"
COLORS = ("73BFE9", "D89CB7", "75D7C8", "A9B0EF", "DBC486", "FFD16C")


def windowed(raw, low, high):
    gray = np.rint(np.clip((raw.astype(np.float64) - low) * 255 / (high - low), 0, 255))
    return np.repeat(gray.astype(np.uint8)[:, :, None], 3, axis=2)


def render(source, export, destination):
    labels_path = export / "labels.npy"
    for path, expected in [(source, SOURCE_SHA256), (labels_path, LABEL_SHA256)]:
        if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
            raise ValueError(f"Unexpected input fingerprint for {path.name}")
    labels = np.load(labels_path, allow_pickle=False)
    raw = tifffile.imread(source)[:, 192:448, 320:576]
    assert raw.dtype == np.uint16 and labels.shape == raw.shape[1:] == (256, 256)
    assert np.array_equal(np.unique(labels), np.arange(7))
    membrane = windowed(raw[0], 825, 2450)
    actin = windowed(raw[1], 500, 1030)
    np.testing.assert_array_equal(membrane, Image.open(destination / "membrane.webp").convert("RGB"))
    with (export / "objects.csv").open() as f:
        objects = {int(row["label"]): row for row in csv.DictReader(f)}
    preview = Image.fromarray(membrane).convert("RGBA")
    observations = []
    for label, color in enumerate(COLORS, start=1):
        selected = labels == label
        intensity = raw[1][selected]
        record = objects[label]
        assert intensity.size == int(record["voxel_count"])
        mean = float(intensity.mean())
        assert np.isclose(mean, float(record["intensity:source_channel_1:mean"]), atol=1e-8, rtol=0)
        # Do not draw a new contour along the artificial crop frame.
        edge = selected & ~binary_erosion(selected, iterations=2, border_value=1)
        overlay = np.zeros((*labels.shape, 4), dtype=np.uint8)
        overlay[selected, :3] = tuple(bytes.fromhex(color))
        overlay[selected, 3] = 78
        overlay[edge, 3] = 255
        ink = Image.fromarray(overlay)
        ink.save(destination / f"object-{label}.png", optimize=True)
        preview = Image.alpha_composite(preview, ink)
        observations.append({
            "label": label, "pixels": int(intensity.size), "mean_raw": mean,
            "sum_raw": int(intensity.sum(dtype=np.uint64)), "color": f"#{color}",
            "touches_crop_edge": bool(selected[[0, -1], :].any() or selected[:, [0, -1]].any()),
        })
    preview.convert("RGB").save(destination / "labels.webp", lossless=True)
    Image.fromarray(actin).save(destination / "actin-raw.webp", lossless=True)
    np.testing.assert_array_equal(actin, Image.open(destination / "actin-raw.webp").convert("RGB"))
    for obs in observations:
        alpha = np.array(Image.open(destination / f"object-{obs['label']}.png"))[:, :, 3]
        np.testing.assert_array_equal(alpha > 0, labels == obs["label"])
    facts_path = destination / "facts.json"
    facts = json.loads(facts_path.read_text())
    facts["display"]["labels.webp"] = {
        "source_channel": 0, "window_raw": [825, 2450],
        "overlay": "Instance colors from the original labels. Fill opacity 78/255 with opaque two-pixel inner boundaries.",
    }
    facts["display"]["actin-raw.webp"] = {
        "source_channel": 1, "window_raw": [500, 1030],
        "overlay": "A separate transparent PNG identifies the selected object on this display plane.",
    }
    facts["observations"] = observations
    facts["source"]["plane_file_sha256"] = SOURCE_SHA256
    facts["model"]["label_npy_sha256"] = LABEL_SHA256
    facts_path.write_text(json.dumps(facts, ensure_ascii=False, indent=2) + "\n")
    print(f"Verified {len(observations)} masks on both source channels.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("reviewed_export", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    render(args.source, args.reviewed_export, args.destination)
