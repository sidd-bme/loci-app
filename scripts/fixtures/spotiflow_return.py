"""Prepare a pixel-assignment check for the first Spotiflow Telomeres test field.

Supply the original uint16 TIFF and the fluo_live CLI output for that TIFF.
The three geometric regions exercise object assignment. They are authored
test labels and carry no biological identity. --cross-channel also builds a
two-channel QA image with the original detection plane and a synthetic marker.
"""

import argparse
import csv
import json
from hashlib import sha256
from math import floor
from pathlib import Path

import numpy as np
import tifffile

IMAGE_SHA256 = "ade8454962a1c4ea6cb4a34447434d66378ecf2b292fcf7e04432305dec45cef"
POINTS_SHA256 = "8bd5c6c4925c07b7215ee1eed280b675a547a4257ad5522d0cf99ee6ec17c068"
REGIONS = (
    (17, (128, 470), (130, 500)),
    (75, (400, 865), (605, 890)),
    (513, (0, 3), (0, 3)),
)
DETECTION_NAME = "Spotiflow input (original pixels)"
MARKER_NAME = "Authored marker (not acquired)"


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def write_registered_channels(raw, output):
    y, x = np.ogrid[: raw.shape[0], : raw.shape[1]]
    marker = (4096 + 17 * x + 31 * y).astype(np.uint16)
    image = output / "telomeres-with-authored-marker.ome.tif"
    tifffile.imwrite(
        image,
        np.stack((raw, marker)),
        photometric="minisblack",
        ome=True,
        metadata={
            "axes": "CYX",
            "UUID": "urn:uuid:b35a62dd-af3c-4dc3-a5bf-7462561e2335",
            "Name": "Spotiflow registered channel QA fixture",
            "Description": "One original detection plane plus one synthetic marker on its pixel grid.",
            "Channel": {"Name": [DETECTION_NAME, MARKER_NAME]},
            "Plane": {
                "DeltaT": [0, 0],
                "DeltaTUnit": ["s", "s"],
                "PositionX": [0, 0],
                "PositionXUnit": ["µm", "µm"],
                "PositionY": [0, 0],
                "PositionYUnit": ["µm", "µm"],
            },
        },
    )
    with tifffile.TiffFile(image) as tiff:
        series = tiff.series[0]
        if (
            series.axes != "CYX"
            or series.shape != (2, *raw.shape)
            or series.dtype != np.uint16
        ):
            raise RuntimeError(
                "The registered QA fixture is not a two-channel scalar image"
            )
        reread = series.asarray()
    if not np.array_equal(reread[0], raw) or not np.array_equal(reread[1], marker):
        raise RuntimeError(
            "Exported channels differ from the original and authored inputs"
        )
    return {
        "source": str(image.resolve()),
        "source_sha256": digest(image),
        "input_source_sha256": IMAGE_SHA256,
        "axes": "CYX",
        "channel_names": [DETECTION_NAME, MARKER_NAME],
        "point_channel": 0,
        "label_channel": 1,
        "marker_basis": "Synthetic uint16 values 4096 + 17*x + 31*y on the original pixel grid",
        "plane_metadata_basis": "Authored equal plane times and positions for this registration check",
    }


def prepare(image, points, output, *, cross_channel=False):
    if digest(image) != IMAGE_SHA256 or digest(points) != POINTS_SHA256:
        raise ValueError("Provide the pinned Telomeres image and its fluo_live result")
    raw = tifffile.imread(image)
    if raw.shape != (1024, 1024) or raw.dtype != np.uint16:
        raise ValueError("Unexpected source plane")
    mask = np.zeros(raw.shape, np.uint16)
    for label, (y0, y1), (x0, x1) in REGIONS:
        mask[y0:y1, x0:x1] = label

    counts = {0: 0, 17: 0, 75: 0, 513: 0}
    sample = []
    point_total = 0
    with points.open(newline="", encoding="utf-8") as fp:
        reader = csv.DictReader(fp)
        if reader.fieldnames != ["y", "x", "intensity", "probability"]:
            raise ValueError("Unexpected columns for this Spotiflow result")
        for point_id, row in enumerate(reader, start=1):
            y, x = float(row["y"]), float(row["x"])
            iy, ix = floor(y + 0.5), floor(x + 0.5)
            if not (0 <= iy < raw.shape[0] and 0 <= ix < raw.shape[1]):
                raise ValueError("Detection falls outside the bound source plane")
            # Compute the expected label directly from the predeclared box edges.
            label = next(
                (
                    v
                    for v, (y0, y1), (x0, x1) in REGIONS
                    if y0 <= iy < y1 and x0 <= ix < x1
                ),
                0,
            )
            counts[label] += 1
            if point_id in (1, 2, 500, 501, 921):
                sample.append(
                    {
                        "point_id": point_id,
                        "y": y,
                        "x": x,
                        "pixel_y": iy,
                        "pixel_x": ix,
                        "raw_pixel": int(raw[iy, ix]),
                        "detector_intensity": float(row["intensity"]),
                        "probability": float(row["probability"]),
                        "label": label,
                    }
                )
            point_total += 1
    if counts != {0: 631, 17: 146, 75: 144, 513: 0} or point_total != 921:
        raise ValueError("Assignment totals disagree with the verified Telomeres field")
    output.mkdir(parents=True, exist_ok=False)
    labels = output / "authored-regions.tif"
    tifffile.imwrite(
        labels,
        mask,
        photometric="minisblack",
        compression="deflate",
        metadata={"axes": "YX"},
    )
    if not np.array_equal(tifffile.imread(labels), mask):
        raise RuntimeError("Exported labels differ from the authored geometry")
    oracle = {
        "source": str(image.resolve()),
        "source_sha256": IMAGE_SHA256,
        "points": str(points.resolve()),
        "points_sha256": POINTS_SHA256,
        "labels": str(labels.resolve()),
        "labels_sha256": digest(labels),
        "label_meaning": "Authored geometric regions on the acquired pixel grid",
        "source_dimensions_yx": list(raw.shape),
        "unit": "px",
        "point_count": point_total,
        "counts_by_label": counts,
        "sample": sample,
    }
    if cross_channel:
        oracle["cross_channel"] = write_registered_channels(raw, output)
    with (output / "oracle.json").open("x") as stream:
        json.dump(oracle, stream, indent=2, allow_nan=False)
        stream.write("\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", type=Path, required=True)
    parser.add_argument("--points", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--cross-channel", action="store_true")
    args = parser.parse_args()
    prepare(args.image, args.points, args.output, cross_channel=args.cross_channel)
