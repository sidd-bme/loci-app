"""Replay the public telomere benchmark through the registered native engine backend.

With the optional CPU environment and original model registered, run this script
with the path of the 2026-12-02 spotiflow-reference packet. It reads only the
four pinned public inputs; the engine's local model store is read-only.
"""

import argparse
import hashlib
import json
import platform
from pathlib import Path

import numpy as np
import tifffile
from loci_engine.spotiflow_inference import run_spotiflow
from scipy.sparse.csgraph import maximum_bipartite_matching
from scipy.spatial import cKDTree

EXPECTED = {
    "img_001.tif": "ade8454962a1c4ea6cb4a34447434d66378ecf2b292fcf7e04432305dec45cef",
    "img_001.csv": "da98ed987db5f8effd6b31dae6264843be9b3dd7a418e8874646816bea86cea0",
    "publisher-cli/img_001.csv": "8bd5c6c4925c07b7215ee1eed280b675a547a4257ad5522d0cf99ee6ec17c068",
    "result/prediction-full-precision.npy": "88400fb841537c10774a9a46f32b598b2571eb5838fcb615a29b3463e84bed4b",
}


def replay(packet):
    for name, expected in EXPECTED.items():
        with (packet / name).open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != expected:
                raise ValueError(
                    "Public benchmark input differs from its original fingerprint."
                )
    image = tifffile.imread(packet / "img_001.tif")
    table, receipt = run_spotiflow(image)
    original = np.load(
        packet / "result/prediction-full-precision.npy", allow_pickle=False
    )
    digest = hashlib.sha256(original.astype("<f8").tobytes(order="C")).hexdigest()
    if (
        original.shape != (921, 4)
        or receipt["point_count"] != 921
        or receipt["full_precision_sha256"] != digest
        or table != (packet / "publisher-cli/img_001.csv").read_bytes()
    ):
        raise ValueError("Native points differ from the full-precision or CLI oracle.")
    # After bitwise comparison, the retained oracle contains exactly the current
    # coordinates, source intensities and peak probabilities in original row order.
    y, x, intensity, _ = original.T
    row, col = y.astype(int), x.astype(int)
    ry, rx = y - row, x - col
    i, j = (
        np.minimum(row + 1, image.shape[0] - 1),
        np.minimum(col + 1, image.shape[1] - 1),
    )
    bilinear = (1 - ry) * ((1 - rx) * image[row, col] + rx * image[row, j]) + ry * (
        (1 - rx) * image[i, col] + rx * image[i, j]
    )
    max_error = float(np.max(np.abs(intensity - bilinear)))
    annotations = np.loadtxt(packet / "img_001.csv", delimiter=",", skiprows=1)
    candidates = cKDTree(annotations).sparse_distance_matrix(
        cKDTree(original[:, :2]), 3.0, output_type="coo_matrix"
    )
    matches = np.count_nonzero(
        maximum_bipartite_matching(candidates.tocsr(), perm_type="column") >= 0
    )
    if annotations.shape != (914, 2) or matches != 878 or max_error > 1e-4:
        raise ValueError(
            "Independent source intensity or three-pixel one-to-one match disagrees."
        )
    return {
        "receipt": receipt,
        "os": platform.mac_ver()[0],
        "arch": platform.machine(),
        "field_sha256": EXPECTED["img_001.tif"],
        "exact_cli_bytes": len(table),
        "exact_full_precision_rows": len(original),
        "max_bilinear_error": max_error,
        "annotations": len(annotations),
        "matched_within_3_px": int(matches),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("packet", type=Path)
    print(json.dumps(replay(parser.parse_args().packet), indent=2, allow_nan=False))
