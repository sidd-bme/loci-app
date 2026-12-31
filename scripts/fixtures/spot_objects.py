"""Independent labels and peak assignments for the S-BIAD3750 SUT509 Position 1 test.

Use the output of stack_spots.py and both original public annotations. The
authors' counts, XY footprint overlaps and 3D components are distinct. The
components exercise voxel membership without implying a biological reference.
"""

import argparse
import csv
import hashlib
import io
import json
import re
from collections import Counter
from pathlib import Path

import numpy as np
import tifffile
from scipy import ndimage as ndi

if __package__:
    from . import stack_spots
else:
    import stack_spots

SEGM_SHA256 = "b3ac0349c8031253f5573a966132c35eba6742b7a5f2af2119ba28bbaa964423"
MANUAL_CSV_SHA256 = "0275ec4c3ede24d8696320d4af9b91e4e8866958569a8026782b525b56d7c063"
PIXELS = "b0db37a6ab25e5c1bd88d8d59c2112a6d5e1b18fdcbaaf8bbd2d8946db8f2f47"


def _verify_stack(folder):
    original = folder / "SUT509-P1-Cy3.ome.tif"
    oracle = json.loads((folder / "oracle.json").read_bytes())
    if (
        oracle["original"] != stack_spots.IMAGE
        or oracle["xml"] != stack_spots.XML
        or stack_spots.digest(original) != oracle["image_sha256"]
    ):
        raise ValueError(
            "Use the original SUT509 Position 1 fixture and matching oracle"
        )
    with tifffile.TiffFile(original) as tif:
        series = tif.series[0]
        if (
            series.axes != "ZYX"
            or series.shape != (15, 700, 700)
            or series.dtype != np.uint16
        ):
            raise ValueError("Unexpected stack")
        spacing = [0.24, 0.07206349206349205, 0.07206349206349205]
        xml = tif.ome_metadata or ""
        for axis, step in zip("ZYX", spacing, strict=True):
            key = "PhysicalSize" + axis
            if f'{key}Unit="µm"' not in xml or [
                float(x) for x in re.findall(key + r'="([^"]+)"', xml)
            ] != [step]:
                raise ValueError("Stack spacing changed")
        image = tif.asarray()
    if (
        hashlib.sha256(image.astype("<u2", copy=False).tobytes()).hexdigest() != PIXELS
        or oracle["spacing_zyx_um"] != spacing
    ):
        raise ValueError("Acquired voxels or oracle spacing changed")
    _, points = stack_spots.reference(image, spacing)
    if len(points) != 11 or [r["zyx"] for r in points] != [
        r["zyx"] for r in oracle["points"]
    ]:
        raise ValueError("The reference peak positions changed")
    return image, np.asarray([p["zyx"] for p in points]), oracle["image_sha256"]


def _write(path, labels, axes, points, size, expected):
    if labels.dtype != np.uint16 or not np.array_equal(
        np.unique(labels), np.arange(size + 1)
    ):
        raise ValueError("Unexpected object IDs")
    assignments = labels[tuple(points[:, -labels.ndim :].T)].tolist()
    tally = Counter(assignments)
    outside = tally.pop(0, 0)
    if tally != expected:
        raise ValueError("Unexpected peak counts")
    tifffile.imwrite(path, labels, photometric="minisblack", metadata={"axes": axes})
    with tifffile.TiffFile(path) as tif:
        if (
            tif.series[0].axes != axes
            or tif.series[0].dtype != labels.dtype
            or not np.array_equal(tif.asarray(), labels)
        ):
            raise ValueError("Writing the label grid changed its axes or values")
    return {
        "axes": axes,
        "sha256": stack_spots.digest(path),
        "assignments": assignments,
        "counts": {i: tally[i] for i in range(1, size + 1)},
        "outside_count": outside,
    }


def prepare(stack_dir, segm_npz, manual_csv, output):
    if output.exists() or output.is_symlink():
        raise FileExistsError(output)
    data, table = segm_npz.read_bytes(), manual_csv.read_bytes()
    if (
        hashlib.sha256(data).hexdigest() != SEGM_SHA256
        or hashlib.sha256(table).hexdigest() != MANUAL_CSV_SHA256
    ):
        raise ValueError("Use the original SUT509 Position 1 annotations")
    with np.load(io.BytesIO(data), allow_pickle=False) as archive:
        footprints = archive["arr_0"]
    manual = Counter(
        int(row["Cell_ID"]) for row in csv.DictReader(io.StringIO(table.decode()))
    )
    if manual != {7: 1, 8: 4, 11: 1} or footprints.shape != (700, 700):
        raise ValueError("Unexpected manual counts or footprint grid")
    image, points, source = _verify_stack(stack_dir)
    volumes, n = ndi.label(image > 3600, structure=ndi.generate_binary_structure(3, 1))
    if n != 40:
        raise ValueError("Unexpected number of 3D components")
    output.mkdir(mode=0o700)
    expected = {
        "stack_image_sha256": source,
        "oracle_sha256": stack_spots.digest(stack_dir / "oracle.json"),
        "segm_npz_sha256": SEGM_SHA256,
        "manual_csv_sha256": MANUAL_CSV_SHA256,
        "manual_counts": manual,
        "footprints": _write(
            output / "footprints.tif", footprints, "YX", points, 12, {7: 1, 8: 4, 11: 1}
        ),
        "volumes": _write(
            output / "volumes.tif",
            volumes.astype(np.uint16),
            "ZYX",
            points,
            40,
            {1: 5, 2: 1, 4: 2},
        ),
    }
    (output / "expected.json").write_text(
        json.dumps(expected, indent=2) + "\n", encoding="utf-8"
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("stack_dir", type=Path)
    parser.add_argument("segm_npz", type=Path)
    parser.add_argument("manual_csv", type=Path)
    parser.add_argument("new_output_dir", type=Path)
    args = parser.parse_args()
    prepare(args.stack_dir, args.segm_npz, args.manual_csv, args.new_output_dir)
