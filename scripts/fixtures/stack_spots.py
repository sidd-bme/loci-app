"""Prepare a calibrated SUT509 Position 1 stack and independent response reference.

Use original Cy3.tif and metadataXML.txt from the S-BIAD3750 archive.
The assay checks numerical reproducibility, not biological accuracy. No
image or model download is performed. Input names on disk can differ.
"""

import argparse
import hashlib
import json
import re
from pathlib import Path

import numpy as np
import tifffile
from scipy import ndimage as ndi

IMAGE = "6361dcc0dc6f7faa51716fa56b7bb86508c906bbee812963b16d22e5d214998c"
XML = "cf3500932389ba84161ee5fec0940fe1e9d51d5ef8c57332df022eb56589fc7d"


def digest(path):
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def reference(image, spacing, sigma_um=0.12):
    """Correlate explicit, centered 1D kernels, independently of the Loci engine."""
    filters = []
    for step in spacing:
        sigma = sigma_um / step
        half = int(4 * sigma + 0.5)
        r = np.arange(-half, half + 1) / sigma
        g = np.exp(-0.5 * r**2)
        g /= g.sum()
        filters.append((g, (np.dot(g, r**2) - r**2) * g))
    response = np.zeros_like(image, dtype=np.float64)
    for axis in range(3):
        out = image
        for j in (2, 1, 0):
            out = ndi.correlate1d(
                out,
                filters[j][int(j == axis)],
                axis=j,
                mode="reflect",
                output=np.float64,
            )
        response += out
    maxima = (response == ndi.maximum_filter(response, size=3, mode="nearest")) & (
        image > 0
    )
    counts = {
        k: int(np.count_nonzero(maxima & (response > k))) for k in (200, 250, 300)
    }
    expected = {0.12: {200: 29, 250: 11, 300: 9}, 0.17: {200: 50, 250: 14, 300: 9}}
    if counts != expected.get(sigma_um):
        raise ValueError("The independent SUT509 reference changed")
    points = np.argwhere(maxima & (response > 250))
    scores = response[tuple(points.T)]
    if len(np.unique(scores)) != len(points):
        raise ValueError("This reference requires distinct responses")
    rows = [
        {
            "zyx": p.tolist(),
            "raw": int(image[tuple(p)]),
            "response": float(response[tuple(p)]),
        }
        for p in points[np.argsort(-scores)]
    ]
    return counts, rows


def prepare(image_file, metadata_file, output):
    if digest(image_file) != IMAGE or digest(metadata_file) != XML:
        raise ValueError("Supply the original SUT509 Position 1 Cy3 image and metadata")
    xml = metadata_file.read_text(encoding="utf-8")
    metadata = {"axes": "ZYX", "Channel": {"Name": ["Cy3"]}}
    spacing = []
    for axis in "ZYX":
        key = "PhysicalSize" + axis
        (value,) = re.findall(key + r'="([^"]+)"', xml)
        if f'{key}Unit="µm"' not in xml:
            raise ValueError("The recorded physical unit differs")
        metadata[key] = float(value)
        metadata[key + "Unit"] = "µm"
        spacing.append(float(value))
    with tifffile.TiffFile(image_file) as tif:
        if tif.series[0].axes != "ZYX" or tif.series[0].shape != (15, 700, 700):
            raise ValueError("Unexpected image grid")
        image = tif.asarray()
    counts, rows = reference(image, spacing)
    output.mkdir(mode=0o700)
    target = output / "SUT509-P1-Cy3.ome.tif"
    tifffile.imwrite(
        target, image, photometric="minisblack", ome=True, metadata=metadata
    )
    restored = tifffile.imread(target)
    if image.dtype != restored.dtype or not np.array_equal(image, restored):
        raise ValueError("Adding calibration changed the acquired voxels")
    oracle = {
        "original": IMAGE,
        "xml": XML,
        "image_sha256": digest(target),
        "spacing_zyx_um": spacing,
        "counts": counts,
        "points": rows,
    }
    (output / "oracle.json").write_text(
        json.dumps(oracle, indent=2, allow_nan=False) + "\n", encoding="utf-8"
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image", type=Path)
    parser.add_argument("xml", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    prepare(args.image, args.xml, args.output)
