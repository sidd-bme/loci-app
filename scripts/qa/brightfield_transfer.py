"""Offline brightfield QA shared by the dense TYC and selective HeLa probes."""

import hashlib
import platform
import time
from dataclasses import asdict
from importlib.metadata import version
from pathlib import Path

import numpy as np
from loci_engine.models import SegmentationSettings
from loci_engine.quantitative import Geometry
from loci_engine.segment import segment_image
from loci_engine.training_pixels import pixel_hash
from loci_engine.transmitted_light import VERSION, segment_transmitted

from scripts.qa.real_fluorescence_prepare import reject_symlink_ancestors

WORKING_BYTES = 1024**3


def sha(data):
    return hashlib.sha256(data).hexdigest()


def new_run(output, script, packages):
    reject_symlink_ancestors(output)
    output.mkdir(mode=0o700)
    return {
        "axes": "YX",
        "python": platform.python_version(),
        "machine": platform.machine(),
        "versions": {
            name: version(name) for name in ("numpy", "scipy", "pillow", "scikit-image", *packages)
        },
        "scripts_sha256": {
            path.name: sha(path.read_bytes()) for path in (Path(__file__), Path(script))
        },
    }


def diameter(areas):
    """Nearest pixel to the pooled median equivalent circular diameter, train only."""
    return round(float(np.median(np.sqrt(4 * np.asarray(areas) / np.pi))))


def baselines(diameter_px, report):
    transmitted = {
        "method": "transmitted_light",
        "modality": "brightfield",
        "polarity": "dark",
        "diameter_px": diameter_px,
        "sensitivity": 0,
        "exclude_border": False,
        "add_seeds": [],
        "remove_seeds": [],
    }
    adaptive = SegmentationSettings(
        image_mode="brightfield", polarity="dark", expected_diameter_px=diameter_px
    )
    report["baselines"] = {
        "transmitted": transmitted,
        "algorithm_version": VERSION,
        "adaptive": asdict(adaptive),
    }
    return {
        "transmitted": lambda x: segment_transmitted(
            x, Geometry.diagonal((1, 1)), transmitted, working_bytes=WORKING_BYTES
        )[0],
        "adaptive": lambda x: segment_image(x, adaptive, working_bytes=WORKING_BYTES).labels,
    }


def repeat(predict, image):
    before = pixel_hash(image)
    first = pixel_hash(predict(image))
    start = time.perf_counter()
    labels = predict(image)
    seconds = time.perf_counter() - start
    if pixel_hash(labels) != first or pixel_hash(image) != before:
        raise ValueError("CPU prediction changed or source pixels mutated")
    if (
        type(labels) is not np.ndarray
        or labels.shape != image.shape
        or labels.dtype not in (np.int32, np.uint32)
        or labels.min() < 0
    ):
        raise ValueError("Expected nonnegative instance labels on the original YX grid")
    # Preserve the native typed hash. The engine agreement contract uses uint32.
    return labels.astype(np.uint32, copy=False), {
        "prediction_sha256": first,
        "dtype": labels.dtype.str,
        "repeat_seconds": seconds,
    }
