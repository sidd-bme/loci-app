"""Offline, data-only MitoSegNet replay. See docs/design/ZOO_MITOFLUO.md.

Read the named HDF5 tensors in a separate NumPy implementation. No Keras
model, training configuration, third-party model code or optimizer is loaded.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import platform
import time
from pathlib import Path
from tempfile import TemporaryDirectory

import h5py
import numpy as np
import tifffile
from loci_engine import zoo_mitofluo, zoo_mitofluo_network
from scipy.special import expit

WEIGHT_SHA = "6269a1cbfc95d550e416c1ab33fb9ebc3e2b725525dea5610d144bc7a84855fa"
IMAGE_SHA = "6f6449f95b950c90ac90c1f0b911b4af39ed239510824330e69d80fd7d9b3b69"
MODEL = "mitosegnet"
ATOL = 1e-3
MEAN_LIMIT = 1e-5


def _pinned(path, size, digest):
    with path.open("rb") as stream:
        data = stream.read(size + 1)
    if len(data) != size or hashlib.sha256(data).hexdigest() != digest:
        raise ValueError("Unexpected public replay input")
    return data


def _audit(root):
    """Bind every fixed byte span to a named, dense, unfiltered HDF5 dataset."""
    datasets = {}

    def collect(name, obj):
        if isinstance(obj, h5py.Dataset):
            datasets[name] = obj

    root.visititems(collect)

    def check(layer, parameter, offset, shape):
        d = datasets.pop(f"{layer}/{layer}/{parameter}:0")
        if (
            d.id.get_offset() != offset
            or d.shape != shape
            or d.dtype.str != "<f4"
            or d.chunks is not None
            or d.is_virtual
            or d.external
            or d.id.get_create_plist().get_nfilters()
        ):
            raise ValueError(f"Unexpected storage for {layer}/{parameter}")

    conv = zoo_mitofluo_network._CONV
    norm = zoo_mitofluo_network._NORM
    if len(conv) != 24 or len(norm) != 10 or len(datasets) != 88:
        raise ValueError("Unexpected MitoSegNet layout")
    for i, (k, inputs, outputs, kernel, bias) in enumerate(conv, 1):
        check(f"conv2d_{i}", "kernel", kernel, (k, k, inputs, outputs))
        check(f"conv2d_{i}", "bias", bias, (outputs,))
    for i, offsets in enumerate(norm, 1):
        names = ("gamma", "beta", "moving_mean", "moving_variance")
        for name, offset in zip(names, offsets, strict=True):
            check(f"batch_normalization_{i}", name, offset, (conv[i - 1][2],))
    if datasets:
        raise ValueError("Unaccounted inference tensors")


def _reference(root, tile):
    """Independent HWC cross-correlation as a sum of shifted matrix products."""

    def conv(x, number):
        name = f"conv2d_{number}"
        group = root[f"{name}/{name}"]
        w = group["kernel:0"][:]
        h, width, _ = x.shape
        result = np.empty((h, width, w.shape[3]), np.float32)
        result[:] = group["bias:0"][:]
        anchor = int(w.shape[0] == 3)
        for i, j in np.ndindex(w.shape[:2]):
            dy, dx = i - anchor, j - anchor
            y0, y1 = max(0, -dy), min(h, h - dy)
            x0, x1 = max(0, -dx), min(width, width - dx)
            for start in range(y0, y1, 64):
                stop = min(y1, start + 64)
                block = x[start + dy : stop + dy, x0 + dx : x1 + dx]
                result[start:stop, x0:x1] += block @ w[i, j]
        return result

    def normalize(x, number):
        name = f"batch_normalization_{number}"
        group = root[f"{name}/{name}"]
        z = x - group["moving_mean:0"][:]
        z /= np.sqrt(group["moving_variance:0"][:] + np.float32(0.001))
        z *= group["gamma:0"][:]
        z += group["beta:0"][:]
        return np.maximum(z, 0, out=z)

    def encode(x, first):
        linear = conv(normalize(conv(x, first), first), first + 1)
        activated = normalize(linear, first + 1)
        h, width, channels = activated.shape
        pooled = activated.reshape(h // 2, 2, width // 2, 2, channels).max(axis=(1, 3))
        return linear, pooled

    def relu(x, number):
        result = conv(x, number)
        return np.maximum(result, 0, out=result)

    def decode(x, skip, first):
        up = relu(x.repeat(2, axis=0).repeat(2, axis=1), first)
        joined = np.concatenate((skip, up), axis=2)
        del up
        features = relu(joined, first + 1)
        del joined
        return relu(features, first + 2)

    c2, pool = encode(tile[..., None].astype(np.float32) / 255, 1)
    c4, pool = encode(pool, 3)
    c6, pool = encode(pool, 5)
    c8, pool = encode(pool, 7)
    c9 = normalize(conv(pool, 9), 9)
    bottom = normalize(conv(c9, 10), 10)
    c13 = decode(bottom, c8, 11)
    del bottom, c8, pool, c9
    c16 = decode(c13, c6, 14)
    del c13, c6
    c19 = decode(c16, c4, 17)
    del c16, c4
    c22 = decode(c19, c2, 20)
    del c19, c2
    return expit(conv(relu(c22, 23), 24)[..., 0])


def _references(checkpoint, raw, field):
    # Exact geometry for the two known fields. Reflect with the edge duplicated,
    # independently of the engine's padding and crop calculations.
    def mirror(n, start):
        coord = np.arange(start, start + 656) % (2 * n)
        return np.minimum(coord, 2 * n - 1 - coord)

    columns = mirror(255, -200)
    with h5py.File(io.BytesIO(checkpoint), "r") as h5:
        weights = h5["model_weights"]
        _audit(weights)
        small = _reference(weights, raw[np.ix_(mirror(256, -200), columns)])
        # 1023 px with a 40 px exterior border, midpoint cut after row 510.
        top = _reference(weights, field[np.ix_(mirror(1023, -40), columns)])
        bottom = _reference(weights, field[np.ix_(mirror(1023, 407), columns)])
        stitched = np.vstack((top[40:551, 200:455], bottom[104:616, 200:455]))
    return small[200:456, 200:455], stitched


def _compare(checkpoint, raw, reference):
    started = time.monotonic()
    result = zoo_mitofluo.predict(MODEL, checkpoint, raw)
    elapsed = time.monotonic() - started
    if set(result) != {"mitochondria"}:
        raise ValueError("Unexpected prediction keys")
    actual = result["mitochondria"]
    np.testing.assert_allclose(actual, reference, rtol=0, atol=ATOL, strict=True, equal_nan=False)
    error = np.abs(actual.astype(np.float64) - reference)
    if error.mean() > MEAN_LIMIT or not (actual.min() < 0.5 < actual.max()):
        raise ValueError("Unexpected mean error or degenerate public replay")
    stats = {
        "pixels": actual.size,
        "max_absolute_error": float(error.max()),
        "mean_absolute_error": float(error.mean()),
        "max_absolute_limit": ATOL,
        "mean_absolute_limit": MEAN_LIMIT,
        "above_half": int((actual > 0.5).sum()),
        "crossings_at_half": int(np.count_nonzero((actual > 0.5) != (reference > 0.5))),
        "range": [float(actual.min()), float(actual.max())],
        "engine_seconds": elapsed,
        "actual_yx_sha256": hashlib.sha256(actual.tobytes()).hexdigest(),
        "reference_yx_sha256": hashlib.sha256(reference.tobytes()).hexdigest(),
    }
    return actual, stats


def _credit():
    return {
        "modelId": MODEL,
        "modelVersion": "MitoSegNet v1, Zenodo 3539340",
        "kind": "prediction",
        "subject": "MitoLandscape mitochondrial fluorescence, maximum-intensity projection crop",
        "dataset": "Image examples for MitoLandscape analysis pipeline",
        "sourceUrl": "https://doi.org/10.5281/zenodo.16037033",
        "publicationUrl": "https://doi.org/10.3389/fcell.2025.1668779",
        "sourceFile": "example_MITO.tif",
        "sourceFileUrl": "https://zenodo.org/api/records/16037033/files/example_MITO.tif/content",
        "sourceSha256": IMAGE_SHA,
        "sourceSpacingZYXum": [0.159452, 1_000_000 / 28_327_005, 1_000_000 / 28_327_005],
        "imageLicense": "CC BY 4.0",
        "licenseUrl": "https://creativecommons.org/licenses/by/4.0/",
        "attribution": (
            "Enrico Negri (2025), Image examples for MitoLandscape analysis pipeline, "
            "Zenodo v1. Virginia Fernández (data collection), Victor Borrell (supervision). "
            "CC BY 4.0. Loci cropped and maximum-projected the fluorescence stack and "
            "computed foreground scores with Christian Fischer (2019), MitoSegNet "
            "segmentation model, Zenodo v1, CC BY 4.0."
        ),
        "displayTransform": (
            "Zero-based ZYX [0:30, 832:1088, 0:255], maximum over Z. Native uint8 YX "
            "intensities. The prediction is a separate, spatially registered float32 plane."
        ),
        "predictionOrigin": "Local MitoSegNet scores, uncalibrated. No reference labels used.",
        "modelUrl": "https://doi.org/10.5281/zenodo.3539340",
        "modelPublicationUrl": "https://doi.org/10.1016/j.isci.2020.101601",
        "modelSha256": WEIGHT_SHA,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--weights", type=Path, required=True)
    parser.add_argument("--image", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if args.out.exists() or args.out.is_symlink():
        raise ValueError("Replay requires a fresh output directory")
    checkpoint = _pinned(args.weights, 372_759_392, WEIGHT_SHA)
    image = _pinned(args.image, 11_001_902, IMAGE_SHA)
    with tifffile.TiffFile(io.BytesIO(image)) as tif:
        series = tif.series[0]
        if series.axes != "ZYX" or series.shape != (30, 1437, 255) or series.dtype != np.uint8:
            raise ValueError("Unexpected public image layout")
        projection = series.asarray(maxworkers=1).max(axis=0)
    projection.setflags(write=False)
    raw, field = projection[832:1088], projection[288:1311]
    reference, stitched = _references(checkpoint, raw, field)
    import torch

    torch.set_num_threads(1)
    torch.set_num_interop_threads(1)
    prediction, stats = _compare(checkpoint, raw, reference)
    _, field_stats = _compare(checkpoint, field, stitched)
    report = {
        "platform": platform.platform(),
        "python": platform.python_version(),
        "torch": str(torch.__version__),
        "numpy": np.__version__,
        "h5py": h5py.__version__,
        "model_sha256": WEIGHT_SHA,
        "image_sha256": IMAGE_SHA,
        "inference_tensors": 88,
        "numpy_reference": stats,
        "two_tile_reference": {"source_y": [288, 1311], **field_stats},
        "files": {},
    }
    with TemporaryDirectory(dir=args.out.parent) as tmp:
        directory = Path(tmp)
        for name, plane in {"raw": raw, "mitochondria": prediction}.items():
            path = directory / f"{name}.tif"
            tifffile.imwrite(path, plane, photometric="minisblack", metadata={"axes": "YX"})
            np.testing.assert_array_equal(tifffile.imread(path), plane, strict=True)
            report["files"][path.name] = {
                "shape_yx": list(plane.shape),
                "dtype": str(plane.dtype),
                "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
            }
        for name, content in (("credit", _credit()), ("report", report)):
            (directory / f"{name}.json").write_text(
                json.dumps(content, ensure_ascii=False, indent=2, allow_nan=False) + "\n",
                encoding="utf-8",
            )
        directory.rename(args.out)
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
