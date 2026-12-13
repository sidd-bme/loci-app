"""Reproducible CPU engineering check, without research data or downloads.

Run in a fresh process with engine/src on PYTHONPATH. Times cover segmentation
only. Peak RSS includes interpreter startup, fixture and whole-field reference.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import platform
import resource
import sys
import time
from unittest.mock import patch

import numpy as np
from loci_engine import transmitted_light as tl
from loci_engine.quantitative import Geometry


def field() -> np.ndarray:
    rng = np.random.default_rng(109)
    h, w = 2076, 3088
    plane = rng.normal(0, 340, size=(h, w)).astype(np.float32)
    plane += 35000 + 3 * np.arange(w, dtype=np.float32)
    y, x = np.ogrid[-33:34, -33:34]
    for cy, cx in zip(rng.integers(34, h - 34, 1050), rng.integers(34, w - 34, 1050), strict=True):
        radius = rng.integers(17, 28)
        r = np.hypot(y, x)
        crop = plane[cy - 33 : cy + 34, cx - 33 : cx + 34]
        crop[r < radius] -= 13000
        crop[(r >= radius) & (r < radius + 3)] += 4100
    return np.clip(plane, 0, 65535).astype(np.uint16)


def fingerprint(a):
    return hashlib.sha256(memoryview(np.ascontiguousarray(a)).cast("B")).hexdigest()


def profile(repeats, modality):
    image = field()
    original = fingerprint(image)
    geometry = Geometry.diagonal((1.0, 1.0), "pixel")
    settings = dict(
        method="transmitted_light",
        modality=modality,
        polarity="dark",
        sensitivity=0,
        diameter_px=44,
        exclude_border=False,
        add_seeds=[],
        remove_seeds=[],
    )
    timings = {}

    def record(stage, fn):
        def timed(*a, **kw):
            start = time.perf_counter()
            value = fn(*a, **kw)
            timings.setdefault(stage, []).append(time.perf_counter() - start)
            return value

        return timed

    def run(tile):
        return tl.segment_transmitted(
            image, geometry, settings, working_bytes=2 * 1024**3, tile_size=tile
        )

    reference, meta, points = run(4096)
    if meta["count"] < 500:
        raise AssertionError("Dense engineering fixture produced too few objects")
    with (
        patch.object(tl, "_features", record("local_filters", tl._features)),
        patch.object(tl, "_support", record("support", tl._support)),
        patch.object(tl, "_centres", record("centres", tl._centres)),
        patch.object(tl, "watershed", record("watershed", tl.watershed)),
    ):
        for _ in range(repeats):
            labels, rec, seeds = record("end_to_end", run)(1024)
            if not np.array_equal(reference, labels) or meta != rec or points != seeds:
                raise AssertionError("Tiled or repeated segmentation differs from the whole field")
            del labels
    if fingerprint(image) != original:
        raise AssertionError("Input mutation")
    return dict(
        version=tl.VERSION,
        machine=platform.machine(),
        os=platform.platform(),
        settings=settings,
        shape_yx=image.shape,
        source_sha256=original,
        count=meta["count"],
        repeats=repeats,
        reference_tile=4096,
        measured_tile=1024,
        identical=True,
        label_sha256=fingerprint(reference),
        label_bytes=reference.nbytes,
        peak_process_bytes=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        * (1 if sys.platform == "darwin" else 1024),
        seconds={
            k: {"median": float(np.median(v)), "p95": float(np.percentile(v, 95)), "samples": v}
            for k, v in timings.items()
        },
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repeats", type=int, default=5, choices=range(1, 101))
    parser.add_argument(
        "--modality", choices=["brightfield", "phase_contrast"], default="brightfield"
    )
    args = parser.parse_args()
    print(json.dumps(profile(args.repeats, args.modality), indent=2))
