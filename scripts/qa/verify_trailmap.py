"""Replay the public TRAILMAP validation crop offline. See docs/design/ZOO_TRAILMAP.md.

No TensorFlow or upstream code. A separate channels-last NumPy calculation
follows the pinned graph's JSON edges and reads the named HDF5 datasets.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import platform
import time
from collections import Counter
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import h5py
import numpy as np
import tifffile
from loci_engine import zoo_trailmap as tm
from loci_engine.pinned_checkpoint import PinnedCheckpoint
from scipy.special import expit

CHECKPOINT = "8d181a8ada8348ce57c9efd5672ee3911da610566b8a200bfcc6cac363a1dc59"
VOLUME = "b15ba2fd9008ede334ff14b3d4508e179d344f2907224dd900b0974c832abe4e"
LABELS = "ba42f4b7557acc914735cc73da34b971735bf2e599831a5f0d9fcb53f84e36b0"
CROP = np.s_[39:111, 44:116, 39:111]
PNNL_VOLUME = "fc2d4dbb75b4dd0a32c35565e1362e84f0ddc0e9bfa43c27e5db3f361059468e"
PNNL_LABELS = "c1dbfd69d189b5f7238bbd0a6fa3ae588fa04bff38431ba08443b322edb57ae9"
PNNL_NOTICE = "d4f00e9b9f73e0781094d371754e04d699895f4118cca26082e35886184019cf"
PNNL_REV = "11f32f59ff161e6e57628fbc453eb99e8b82ade3"
MAX_ERROR = 1e-4
MEAN_ERROR = 1e-6


def _audit(root):
    """Check each signed-off offset against the HDF5 storage declaration."""
    datasets = {}

    def collect(name, obj):
        if isinstance(obj, h5py.Dataset):
            datasets[name] = obj

    root.visititems(collect)

    def verify(name, i, field, offset, shape):
        layer = name if i == 0 else f"{name}_{i}"
        d = datasets.pop(f"{layer}/{layer}/{field}:0")
        if (
            d.id.get_offset() != offset
            or d.dtype.str != "<f4"
            or d.shape != shape
            or d.id.get_storage_size() != d.size * 4
            or d.external
            or d.is_virtual
            or d.chunks is not None
            or d.id.get_create_plist().get_nfilters()
        ):
            raise ValueError(f"Invalid storage for {layer}/{field}")

    if len(datasets) != 92 or len(tm._CONV) != 15 or len(tm._UP) != 3:
        raise ValueError("Unexpected TRAILMAP inference tensors")
    for i, (inputs, outputs, w, b, *norm) in enumerate(tm._CONV):
        size = 1 if i == 14 else 3
        verify("conv3d", i, "kernel", w, (size, size, size, inputs, outputs))
        verify("conv3d", i, "bias", b, (outputs,))
        if size == 3:
            names = ("gamma", "beta", "moving_mean", "moving_variance")
            for name, offset in zip(names, norm, strict=True):
                verify("batch_normalization", i, name, offset, (outputs,))
    for i, (channels, w, b) in enumerate(tm._UP):
        verify("conv3d_transpose", i, "kernel", w, (2, 2, 2, channels, channels))
        verify("conv3d_transpose", i, "bias", b, (channels,))
    if datasets:
        raise ValueError("Unverified TRAILMAP weights")


def _conv(x, kernel, bias, padding):
    """ZYXC float64 correlation as a sum of shifted matrix products."""
    if padding == "same":
        x = np.pad(x, ((1, 1), (1, 1), (1, 1), (0, 0)))
    elif padding != "valid":
        raise ValueError("Unexpected padding")
    depth, height, width = np.subtract(x.shape[:3], kernel.shape[:3]) + 1
    y = np.empty((depth, height, width, len(bias)), dtype=np.float64)
    y[:] = bias
    for dz, dy, dx in np.ndindex(kernel.shape[:3]):
        for start in range(0, depth, 8):
            stop = min(depth, start + 8)
            block = x[start + dz : stop + dz, dy : height + dy, dx : width + dx]
            out = y[start:stop].reshape(-1, len(bias))
            out += block.reshape(-1, x.shape[-1]) @ kernel[dz, dy, dx]
    return y


def _transpose(x, kernel, bias):
    """For kernel=stride=2 each output phase has exactly one contributing input."""
    y = np.empty((*np.multiply(x.shape[:3], 2), len(bias)), dtype=np.float64)
    for z, r, c in np.ndindex(2, 2, 2):
        values = x.reshape(-1, x.shape[-1]) @ kernel[z, r, c].T
        y[z::2, r::2, c::2] = (values + bias).reshape(*x.shape[:3], len(bias))
    return y


def _operation(layer, args, root):
    op, name, cfg = layer["class_name"], layer["name"], layer["config"]
    x = args[0]

    def read(field):
        return root[f"{name}/{name}/{field}:0"][:].astype(np.float64)

    if op in ("Conv3D", "Conv3DTranspose"):
        kernel, bias = read("kernel"), read("bias")
        if op == "Conv3D" and cfg["strides"] == [1, 1, 1]:
            y = _conv(x, kernel, bias, cfg["padding"])
        elif op == "Conv3DTranspose" and cfg["strides"] == [2, 2, 2]:
            y = _transpose(x, kernel, bias)
        else:
            raise ValueError("Unknown convolution")
        if cfg["activation"] == "relu":
            return np.maximum(y, 0, out=y)
        if cfg["activation"] == "sigmoid":
            return expit(y)
    if op == "BatchNormalization" and cfg["axis"] == [4]:
        y = x - read("moving_mean")
        y /= np.sqrt(read("moving_variance") + cfg["epsilon"])
        y *= read("gamma")
        y += read("beta")
        return y
    if op == "MaxPooling3D" and cfg["pool_size"] == cfg["strides"] == [2, 2, 2]:
        d, h, w, c = x.shape
        return x.reshape(d // 2, 2, h // 2, 2, w // 2, 2, c).max(axis=(1, 3, 5))
    if op == "Cropping3D":
        return x[tuple(slice(a, -b) for a, b in cfg["cropping"])]
    if op == "Concatenate" and cfg["axis"] == -1:
        return np.concatenate(args, axis=-1)
    raise ValueError(f"Unexpected operation in published TRAILMAP graph: {op}")


def _reference_tile(root, config, tile):
    layers = config["layers"]
    if len(layers) != 41 or layers[0]["class_name"] != "InputLayer":
        raise ValueError("Unexpected TRAILMAP graph")
    values = {config["input_layers"][0][0]: tile[..., None].astype(np.float64)}
    edges = [[edge[0] for edge in layer["inbound_nodes"][0]] for layer in layers[1:]]
    uses = Counter(name for group in edges for name in group)
    for layer, names in zip(layers[1:], edges, strict=True):
        values[layer["name"]] = _operation(layer, [values[n] for n in names], root)
        for name in names:
            uses[name] -= 1
            if not uses[name]:
                del values[name]
    return values[config["output_layers"][0][0]][..., 0]


def _reference(checkpoint, raw):
    if (
        len(checkpoint) != 229_205_928
        or hashlib.sha256(checkpoint).hexdigest() != CHECKPOINT
    ):
        raise ValueError("Not the pinned AXON checkpoint")
    result = np.full((72, 72, 72), np.nan, dtype=np.float64)
    with h5py.File(io.BytesIO(checkpoint), "r") as f:
        root = f["model_weights"]
        _audit(root)
        config = json.loads(f.attrs["model_config"])["config"]
        for z, y, x in np.ndindex(2, 2, 2):
            # Clamp sample coordinates instead of using the engine's edge padding.
            start = np.multiply((z, y, x), 36)
            indices = [np.clip(np.arange(a - 14, a + 50), 0, 71) for a in start]
            tile = raw[np.ix_(*indices)].astype(np.float32) / 65535
            region = tuple(slice(a, a + 36) for a in start)
            if tile.max() <= 0.01:
                raise ValueError(
                    "The public fixture must exercise the full graph on every tile"
                )
            result[region] = _reference_tile(root, config, tile)
    return result


def _sha(data):
    return hashlib.sha256(data).hexdigest()


def _pinned(path, limit, digest):
    with path.open("rb") as f:
        blob = f.read(limit + 1)
    if len(blob) > limit or _sha(blob) != digest:
        raise ValueError(f"Unexpected public replay input: {path.name}")
    return blob


def _stack(path, digest, shape, dtype):
    data = _pinned(path, 14_000_000, digest)
    with tifffile.TiffFile(io.BytesIO(data)) as f:
        series = f.series[0]
        if series.shape != shape or series.dtype != dtype or len(f.pages) != shape[0]:
            raise ValueError("Wrong public TIFF layout")
        return f.asarray(maxworkers=1)


def _fields(inputs):
    raw = _stack(
        inputs / "validation_example_volume.tif", VOLUME, (151, 160, 150), np.uint16
    )
    labels = _stack(
        inputs / "validation_example_label.tif", LABELS, raw.shape, np.uint8
    )
    yield "validation", raw[CROP], labels[CROP]
    raw = _stack(inputs / "cube1_188.tif", PNNL_VOLUME, (188,) * 3, np.uint16)
    labels = _stack(inputs / "cube1_label.tif", PNNL_LABELS, (160,) * 3, np.uint8)
    # Oostrom et al. provide a 14-voxel context margin on all sides of the labels.
    yield "pnnl", raw[58:130, 58:130, 58:130], labels[44:116, 44:116, 44:116]


def _diagnostics(scores, labels):
    if set(np.unique(labels)) != {0, 1, 2, 4}:
        raise ValueError("Check the sparse label convention")
    report = {}
    for label, name in ((1, "background"), (2, "axon"), (4, "ambiguous_edge")):
        values = scores[labels == label]
        report[name] = {
            "annotated": values.size,
            "above_half": int((values > 0.5).sum()),
        }
    report["annotated_z"] = np.flatnonzero(labels.any(axis=(1, 2))).tolist()
    report["unlabelled"] = int((labels == 0).sum())
    return report


def _compare(checkpoint, raw, labels):
    before = raw.copy()
    reference = _reference(checkpoint, raw)
    start = time.monotonic()
    result = tm.predict("trailmap-axon-210409", checkpoint, raw)
    elapsed = time.monotonic() - start
    np.testing.assert_array_equal(raw, before, strict=True)
    if result.keys() != {"axon"}:
        raise ValueError("Unexpected TRAILMAP output")
    actual = result["axon"]
    if (
        actual.shape != raw.shape
        or actual.dtype != np.float32
        or not 0 <= actual.min() < 0.5 < actual.max() <= 1
    ):
        raise ValueError("Invalid TRAILMAP score volume")
    error = np.abs(actual.astype(np.float64) - reference)
    if not (error.max() <= MAX_ERROR and error.mean() <= MEAN_ERROR):
        raise ValueError(
            f"TRAILMAP parity failed: max {error.max()}, mean {error.mean()}"
        )
    stats = {
        "raw_zyx_sha256": _sha(raw.tobytes()),
        "score_zyx_sha256": _sha(actual.tobytes()),
        "reference_f64_zyx_sha256": _sha(reference.tobytes()),
        "voxels": actual.size,
        "max_abs": float(error.max()),
        "mean_abs": float(error.mean()),
        "crossings_at_half": int(np.count_nonzero((actual > 0.5) != (reference > 0.5))),
        "range": [float(actual.min()), float(actual.max())],
        "above_half": int((actual > 0.5).sum()),
        "diagnostics": _diagnostics(actual, labels),
        "engine_seconds": elapsed,
    }
    return actual, stats


def _write_tiff(path, data, calibrated):
    metadata = {"axes": "ZYX"}
    if calibrated:
        for axis, step in zip("ZYX", (2.0, 1.866, 1.866), strict=True):
            metadata[f"PhysicalSize{axis}"] = step
            metadata[f"PhysicalSize{axis}Unit"] = "µm"
    tifffile.imwrite(
        path, data, ome=True, metadata=metadata, photometric="minisblack", maxworkers=1
    )
    with tifffile.TiffFile(path) as f:
        if f.series[0].axes != "ZYX":
            raise ValueError("Lost ZYX axes")
        np.testing.assert_array_equal(f.asarray(maxworkers=1), data, strict=True)


def _gallery(inputs, out, report):
    """Render one annotated native plane after full-volume prediction and parity checks."""
    from PIL import Image, features

    m = tm.MODEL
    folder = out / m.profile_id
    notice = _pinned(inputs / "pnnl-LICENSE.txt", 4096, PNNL_NOTICE).decode("utf-8")
    raw = tifffile.imread(out / "pnnl.ome.tif", maxworkers=1)
    scores = tifffile.imread(out / "pnnl-axon.ome.tif", maxworkers=1)
    field = report["fields"]["pnnl"]
    if (
        _sha(raw.tobytes()) != field["raw_zyx_sha256"]
        or _sha(scores.tobytes()) != field["score_zyx_sha256"]
    ):
        raise ValueError("Gallery inputs differ from the TRAILMAP check")
    z = 30
    gray = np.arcsinh((raw[z].astype(float) - 335) / 180) / np.arcsinh(
        (3000 - 335) / 180
    )
    gray = np.clip(gray, 0, 1)[..., None]
    source = np.rint(gray * [255, 255, 255]).astype(np.uint8)
    overlay = np.rint(gray * 80 + scores[z, ..., None] * [20, 159, 175]).astype(
        np.uint8
    )
    folder.mkdir()
    files = {}
    for name, pixels in (
        ("original", source),
        ("overlay", overlay),
        ("thumbnail", overlay),
    ):
        path = folder / f"{name}.webp"
        Image.fromarray(pixels).save(path, lossless=True, method=6)
        with Image.open(path) as saved:
            np.testing.assert_array_equal(np.asarray(saved), pixels, strict=True)
            files[path.name] = {
                "sha256": _sha(path.read_bytes()),
                "dimensionsXY": list(saved.size),
            }
    repo = f"https://github.com/pnnl/brain_ohsu/blob/{PNNL_REV}"
    credit = {
        "modelId": m.profile_id,
        "modelVersion": "TRAILMAP AXON 210409",
        "kind": "prediction",
        "subject": "Noradrenergic projections in cleared mouse brain, light-sheet fluorescence.",
        "attribution": (
            "Marjolein Oostrom et al. (2024), PNNL and OHSU, Cube 1. "
            "Copyright 2023 Battelle Memorial Institute. "
            "Loci cropped the volume and rendered TRAILMAP scores. "
            "Model by Drew Friedmann and Albert Pun."
        ),
        "imageLicense": "BSD-2-Clause",
        "licenseUrl": f"{repo}/LICENSE",
        "licenseNotice": notice,
        "sourceUrl": "https://doi.org/10.25584/2308772",
        "sourceAssetUrl": f"{repo}/data/testing/testing-original_test_1/volumes/cube1_188.tif",
        "publicationUrl": "https://doi.org/10.1371/journal.pone.0293856",
        "modelPublicationUrl": "https://doi.org/10.1073/pnas.1918465117",
        "displayTransform": (
            "Single XY plane at source Z index 88, zero-based. Grayscale uses an inverse "
            "hyperbolic sine window from 335 to 3000. Cyan shows the unthresholded axon "
            "score over dim grayscale. No projection or resampling."
        ),
        "predictionOrigin": (
            "Loci ran the AXON model on a native 72 × 72 × 72 block. This example has "
            "different sampling from the original study. Scores are uncalibrated. "
            "A crossing does not establish a connection."
        ),
        "modelLicense": m.terms,
        "modelUrl": m.rdf_url,
        "modelSource": m.url,
        "modelCheckpointSha256": m.sha256,
        "sourceFiles": {"cube1_188.tif": PNNL_VOLUME, "cube1_label.tif": PNNL_LABELS},
        "sourceAxes": "ZYX",
        "sourceShape": [188, 188, 188],
        "sourceDtype": "uint16",
        "sourceSpacingZYXum": [2.0, 1.866, 1.866],
        "inputCropZYXHalfOpen": [[58, 130], [58, 130], [58, 130]],
        "inputPixelSha256": field["raw_zyx_sha256"],
        "scoreSha256": {"axon": field["score_zyx_sha256"]},
        "zeroBasedZ": z,
        "cropYXHW": [0, 0, 72, 72],
        "reproduction": (
            "scripts/qa/verify_trailmap.py uses block Z index 30. Let g = "
            "clip(asinh((raw − 335)/180) / asinh(2665/180), 0, 1). "
            "Grayscale = 255g. Overlay RGB = 80g + axon × [20,159,175]. "
            "Round to nearest integer, ties to even. The thumbnail duplicates the overlay. "
            "Volume digests use C order ZYX little-endian uint16 and float32."
        ),
        "runtimeVersions": {
            **report["runtime"],
            "Pillow": Image.__version__,
            "libwebp": features.version("webp"),
        },
        "device": "cpu",
        "threads": 1,
        "files": files,
    }
    (folder / "credit.json").write_text(
        json.dumps(credit, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )


def verify(inputs: Path, out: Path):
    m = tm.MODEL
    out.mkdir()
    report = {"model": m.profile_id, "checkpoint_sha256": CHECKPOINT, "fields": {}}
    # Exercise the managed store without touching the operator's model home.
    with (
        TemporaryDirectory(dir=out) as home,
        patch.dict(os.environ, {"LOCI_MODEL_HOME": home}),
    ):
        pin = PinnedCheckpoint(m.profile_id, m.filename, m.bytes, m.sha256)
        pin.install(inputs / m.filename)
        if not pin.ready():
            raise ValueError("Managed TRAILMAP checkpoint did not verify")
        checkpoint = pin.read()
    for name, raw, labels in _fields(inputs):
        scores, stats = _compare(checkpoint, raw, labels)
        print(name, json.dumps(stats), flush=True)
        report["fields"][name] = stats
        _write_tiff(out / f"{name}.ome.tif", raw, name == "pnnl")
        _write_tiff(out / f"{name}-axon.ome.tif", scores, name == "pnnl")

    import torch

    report["runtime"] = {
        "python": platform.python_version(),
        "machine": platform.machine(),
        "numpy": np.__version__,
        "torch": str(torch.__version__),
        "torch_git": torch.version.git_version,
        "h5py": h5py.__version__,
        "tifffile": tifffile.__version__,
    }
    (out / "report.json").write_text(
        json.dumps(report, indent=2) + "\n", encoding="utf-8"
    )
    _gallery(inputs, out, report)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inputs", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    verify(args.inputs.resolve(strict=True), args.out.absolute())
