"""Read the pinned publisher-example TIFFs and optionally verify saved NPY labels."""

import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
import tifffile

FIXTURE_HASHES = {
    "source-crop.tif": "b8f6449b0ead621eac704493ad4bb1f3e7406df5726cde1868867ba228a0d610",
    "nuclei-labels.tif": "26a3485b586130144a0519494d553be8a549b93c508054314a14cb1408782610",
    "cells-labels.tif": "f23793cf3bc3f7e96eb71fa80535e2023471323308341f29b0f299f3019d379e",
}


def read_tiff(directory, name, axes, dtype, shape):
    path = directory / name
    if (
        path.is_symlink()
        or hashlib.sha256(path.read_bytes()).hexdigest() != FIXTURE_HASHES[name]
    ):
        raise ValueError(f"Invalid fixture fingerprint for {name}")
    with tifffile.TiffFile(path) as image:
        series = image.series[0]
        if series.axes != axes or series.dtype != dtype or series.shape != shape:
            raise ValueError(f"Invalid fixture shape or dtype for {name}")
        return series.asarray()


def verify_npy(path, reference):
    if path.is_symlink() or hashlib.sha256(path.read_bytes()).hexdigest() != path.stem:
        raise ValueError(f"Invalid saved artifact fingerprint for {path.name}")
    labels = np.load(path, allow_pickle=False)
    if labels.dtype.str != "<u4" or not np.array_equal(labels, reference):
        raise ValueError("Saved labels differ from the native uint32 reference")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("fixtures", type=Path)
    parser.add_argument("saved_labels", nargs="*", type=Path)
    args = parser.parse_args()
    if len(args.saved_labels) not in (0, 2):
        parser.error("Pass both saved label arrays in nuclei, cells order")
    source = read_tiff(args.fixtures, "source-crop.tif", "CYX", np.uint8, (2, 256, 256))
    result = {"input_sha256": hashlib.sha256(source.tobytes()).hexdigest()}
    for index, layer in enumerate(("nuclei", "cells")):
        labels = read_tiff(
            args.fixtures, layer + "-labels.tif", "YX", np.uint16, (256, 256)
        )
        labels = labels.astype("<u4")
        if args.saved_labels:
            verify_npy(args.saved_labels[index], labels)
        rows = []
        for label in np.unique(labels)[1:]:
            mask = labels == label
            sums = [int(plane[mask].sum(dtype=np.uint64)) for plane in source]
            rows.append([int(label), int(mask.sum()), *sums])
        result[layer] = {
            "array_sha256": hashlib.sha256(labels.tobytes()).hexdigest(),
            "rows": rows,
        }
    print(json.dumps(result))


if __name__ == "__main__":
    main()
