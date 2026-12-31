"""Offline paired checks on every center crop from the two Zenodo test files."""

from __future__ import annotations

import argparse
import hashlib
import json
import platform
import time
from pathlib import Path

import numpy as np
import tifffile
from loci_engine import zoo_gel_network, zoo_scsplit_network
from loci_engine import zoo_scsplit as sc

# Folder, TIFF bytes and SHA-256, split shape, dtype, gallery field (zero-based).
SOURCES = {
    "scsplit-htlif24": (
        "HT_LIF24",
        310_281_802,
        "11ed79157711802fdfe87a2c19b59b005f0b8b35f3e1297470607dc7faa2d063",
        10,
        "float32",
        5,
    ),
    "scsplit-htt24": (
        "HT_T24",
        558_510_152,
        "9e43f316ce481cb37cf4d71b3dabccf6904fae7ea86e7209c6a9b41665c37dbf",
        36,
        "uint16",
        8,
    ),
}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def source(root, model):
    folder, size, sha, count, dtype, _ = SOURCES[model.profile_id]
    path = root / f"{folder}_test.tif"
    with path.open("rb") as file:
        if path.stat().st_size != size or hashlib.file_digest(file, "sha256").hexdigest() != sha:
            raise ValueError("Unexpected Zenodo test file.")
    # See the split READMEs. The last axis contains two separate acquisitions
    # and their optically mixed counterpart, even though TIFF tags say RGB.
    values = tifffile.memmap(path, mode="r")
    assert values.shape == (count, 1608, 1608, 3) and values.dtype.name == dtype
    return values


def crop(data, index):
    return tuple(data[index, 548:1060, 548:1060, k].copy(order="C") for k in range(3))


def metrics(triplet, estimates):
    """Inspect residual leakage after accounting for correlation between references."""
    first, second, mixture = (a.astype(np.float64).ravel() for a in triplet)
    results = {}
    for i, (key, yx) in enumerate(estimates.items()):
        own, other = (first, second) if i == 0 else (second, first)
        pred = yx.astype(np.float64).ravel()
        diff = pred - own
        # Multiple regression in SD units, with intercept. Remove the
        # linearly shared part of the other reference before taking a slope.
        a = (own - own.mean()) / own.std()
        b = (other - other.mean()) / other.std()
        residual = b - a * np.mean(a * b)
        c = np.corrcoef([pred, own, other, mixture])
        results[key] = {
            "rOwn": c[0, 1],
            "rOther": c[0, 2],
            "rRawOwn": c[3, 1],
            "rReferences": c[1, 2],
            "referenceSd": own.std(),
            "errorMean": diff.mean(),
            "rmse": np.sqrt(np.mean(diff**2)),
            "otherSlope": np.mean(diff * residual) / np.mean(residual**2) / own.std(),
            "negativePixels": int(np.count_nonzero(pred < 0)),
            "predictionSha256": digest(yx),
        }
    return results


def evaluate(root, model):
    data = source(root, model)
    checkpoint = (root / model.artifact_id / model.filename).read_bytes()
    records = []
    for index in range(len(data)):
        triplet = crop(data, index)
        before = digest(triplet[2])
        start = time.monotonic()
        result = sc.predict(model.profile_id, checkpoint, triplet[2])
        assert digest(triplet[2]) == before and tuple(result) == model.outputs
        records.append(
            {
                "index": index,
                "inputSha256": before,
                "seconds": time.monotonic() - start,
                "paired": metrics(triplet, result),
            }
        )
        if index == SOURCES[model.profile_id][-1]:
            # Same measured pixels, eight-pixel change of origin (one full
            # stride at the bottleneck). Discard 64 pixels at both borders.
            moved = data[index, 548:1060, 556:1068, 2].copy(order="C")
            np.testing.assert_array_equal(moved[:, :-8], triplet[2][:, 8:])
            alt = sc.predict(model.profile_id, checkpoint, moved)
            common = np.s_[64:448, 72:448]
            shifted = np.s_[64:448, 64:440]
            checks = {}
            for key in model.outputs:
                delta = result[key][common].astype("d") - alt[key][shifted]
                checks[key] = {
                    "rmse": np.sqrt(np.mean(delta**2)),
                    "maxAbs": np.max(abs(delta)),
                    "pixels": delta.size,
                    "predictionSha256": digest(alt[key]),
                }
            records[-1]["shiftX8"] = {"inputSha256": digest(moved), "outputs": checks}
        print(model.profile_id, index, round(records[-1]["seconds"], 2), flush=True)
    return records


def main():
    from loci_engine import instanseg_backend as runtime

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    args.out.mkdir(parents=True)
    _, versions = runtime._import_and_verify_runtime()
    for model in sc.MODELS.values():
        data = {
            "profile": model.profile_id,
            "platform": platform.platform(),
            "runtime": versions,
            "kernelSha256": {
                Path(module.__file__).name: digest(Path(module.__file__).read_bytes())
                for module in (sc, zoo_scsplit_network, zoo_gel_network)
            },
            "checkpoint": model.sha256,
            "source": SOURCES[model.profile_id][2],
            "cropYXHW": [548, 548, 512, 512],
            "fields": evaluate(args.root, model),
        }
        path = args.out / (model.profile_id + ".json")
        path.write_text(json.dumps(data, allow_nan=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
