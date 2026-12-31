"""Offline parity on one exact CC0 CellBinDB mouse liver field per invocation."""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import time
import zlib
from pathlib import Path

import cv2
import numpy as np
import tifffile
import zoo_nimbus_reference as ref
from loci_engine import instanseg_backend as runtime
from loci_engine import zoo_nimbus as model
from loci_engine import zoo_nimbus_network as net

# Only the two named public mouse fields from Zenodo 15370205. Pin their
# exact HTTP ranges and TIFF members, avoiding a mixed-species download.
_PAIRS = {
    "16798a1c1b88eedec93b0f630a0a696461350a0553ad1bc71048184671d0dca0": (
        "X98655X5-x10240_y15360_w256_h256",
        (149, 55453, "f9dc634d9aa0777b6bc2562a70a3919eca3778822df57a757af9be0fb39c4b04"),
        (55627, 65866, "82a6e0087b84d513dc2ef587fe812938a1110f6c42c87ccd07ae83e05796967d"),
    ),
    "86ba7048e3e4a1af5255db56a32130975f2701f708fcb834b1b9aaf27d0e02dc": (
        "ZU511-x16457_y17527_w256_h256",
        (143, 58985, "6a2d31e856e8e71a14abf4c2682fc323977bfbc7f6de5a1a62a406376ce7177b"),
        (59153, 65985, "56ab017e8832de474d8484c6baa2731d2eb28006003b7e14b1c10b1582793913"),
    ),
}


def _read(path, limit):
    if path.is_symlink() or not path.is_file() or path.stat().st_size > limit:
        raise ValueError("Expected a bounded local input file")
    with path.open("rb") as f:
        return f.read(limit + 1)


def _fixture(pair):
    digest = hashlib.sha256(pair).hexdigest()
    if digest not in _PAIRS:
        raise ValueError("Unknown CellBinDB field bytes")
    name, *members = _PAIRS[digest]
    originals = {}
    arrays = []
    for (start, stop, expected), suffix in zip(members, ("img", "instancemask"), strict=True):
        data = zlib.decompress(pair[start:stop], -15)
        if hashlib.sha256(data).hexdigest() != expected:
            raise ValueError("Incorrect TIFF member")
        originals[f"{name}-{suffix}.tif"] = data
        arrays.append(tifffile.imread(io.BytesIO(data), maxworkers=1))
    return name, originals, arrays


def _errors(actual, expected, limit=None):
    diff = np.abs(actual.astype(np.float64) - expected)
    maximum, mean = float(diff.max()), float(diff.mean())
    if limit is not None and not (maximum <= limit and mean <= 1e-6):
        raise ValueError(f"Nimbus parity failed with max {maximum}, mean {mean}")
    return {"max_abs": maximum, "mean_abs": mean}


def verify(weights, pair, out):
    cv2.setNumThreads(1)
    name, originals, (raw, labels) = _fixture(pair)
    params = ref.named_parameters(weights)
    prepared, scale = ref.prepare(raw, labels)
    x, cells, settings = model._prepare(raw, labels)
    np.testing.assert_array_equal(prepared, x.transpose(1, 2, 0), strict=True)
    np.testing.assert_equal(settings["normalization_value"], scale)
    np.testing.assert_array_equal(cells, labels)
    (field, ids, scores), (_, _, distinct) = ref.reference(prepared, labels, params)
    paper_input, paper_scale = ref.prepare(raw, labels, q=0.9999)
    paper_scores = (
        scores if scale == paper_scale else ref.reference(paper_input, labels, params)[0][2]
    )

    with runtime._EXECUTION_LOCK:
        torch, _ = runtime._import_and_verify_runtime()
        with runtime._torch_cpu_execution(torch):
            indices = (i for i, (_, shape) in enumerate(net._TENSORS) if shape)
            for i, (key, value) in zip(indices, params.items(), strict=True):
                actual = net._tensor(weights, i).numpy()
                if (
                    actual.dtype != value.dtype
                    or not np.isfinite(value).all()
                    or not np.array_equal(actual, value)
                ):
                    raise ValueError(f"Incorrect Nimbus storage {i} ({key})")
            del params
            native_field = model._score_field(torch, weights, x, lambda: None)
    timings = []
    previous = None
    for _ in range(2):
        start = time.perf_counter()
        result = model.predict(
            weights, raw, labels, marker="mIF membrane", single_field_dataset=True
        )
        timings.append(time.perf_counter() - start)
        np.testing.assert_array_equal(result.object_ids, ids, strict=True)
        if previous is not None:
            np.testing.assert_array_equal(previous.scores, result.scores, strict=True)
            np.testing.assert_equal(previous.metadata, result.metadata)
        previous = result
    shapes = [s for _, s in net._TENSORS if s]
    report = {
        "field": name,
        "source": "https://doi.org/10.5281/zenodo.15370205",
        "files": {file: hashlib.sha256(data).hexdigest() for file, data in originals.items()},
        "metadata": result.metadata,
        "reference": "independent NumPy implementation of Nimbus-Inference 0.0.5",
        "checked_tensors": len(shapes),
        "checked_floats": int(sum(np.prod(s) for s in shapes)),
        "times_seconds": timings,
        "scores_min_mean_max": [float(f(result.scores)) for f in (np.min, np.mean, np.max)],
        "pixels": _errors(native_field, field, 1e-4),
        "cells": _errors(result.scores, scores, 1e-5),
        "distinct_rotations_vs_release": _errors(distinct, scores),
        "q9999_vs_release": _errors(paper_scores, scores),
        "q9999_normalizer": paper_scale,
    }
    output = json.dumps(report, allow_nan=False, indent=2)
    out.mkdir(mode=0o700)
    for filename, data in originals.items():
        (out / filename).write_bytes(data)
    np.savez(
        out / "reference.npz",
        raw=raw,
        labels=labels,
        prepared=prepared,
        object_ids=ids,
        scores=scores,
        field_scores=field,
        distinct_rotation_scores=distinct,
        q9999_scores=paper_scores,
    )
    np.savez(out / "native.npz", object_ids=result.object_ids, scores=result.scores)
    (out / "report.json").write_text(output + "\n", encoding="utf-8")
    print(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--weights", type=Path, required=True)
    parser.add_argument("--pair", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    verify(_read(args.weights, ref.SIZE), _read(args.pair, 66_001), args.out)
