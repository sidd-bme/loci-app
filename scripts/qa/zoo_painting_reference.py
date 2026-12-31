"""Offline, independent float64 Cell Painting reference on two pinned public fields.

Read named numeric datasets only from the authenticated checkpoint. Rebuild
the computation with channels-last NumPy and SciPy. No external source code,
graph or classifier is loaded. See docs/design/ZOO_PAINTING.md for inputs.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import tempfile
import time
from pathlib import Path

import h5py
import numpy as np
import scipy
import tifffile
from loci_engine import zoo_painting as painting
from loci_engine import zoo_painting_network as network
from scipy.ndimage import map_coordinates
from scipy.special import expit

CHECKPOINT = "87b756f579336d606fd3d387b04bd2d422f9d410e5635a5d6b2cda7615833e73"
LAYERS = "43e4f1b9cc191700bc6e1d6a4b6c03a013b31173766f9fbaca0cd1e19cf2b72c"
CHANNELS = ("DNA", "RNA", "ER", "AGP", "Mito")
# Verified against the Gallery Image.csv, in training configuration order.
CONTROL = (
    (5, "80e5e4cac68e8017046a75d9a97db47fe9913c90530c57f693477abb50d6a96e"),
    (3, "16a22a29e2cca6f768e5cc49da61694bb4f503a7009245fea3a13e05ecc10459"),
    (4, "cb7f3c13b9af939e72d5b11642ad5b988bb49116c3a0457763b1869b6bc7bbc8"),
    (2, "8c6f365582a082a2951b51cec5c250c5380788f6270d7d049020fe31900c465e"),
    (1, "cb7992e3834a886c2bf80e9eb12464790fcfc8bb1f7012f84ecf103304cec820"),
)
# Exact v0.5.1 *file* order, deliberately restricted to the pool5 regression.
RELEASE = (
    (5, "f2d39441ce5b2639bdd498acdd925a12108aeb13a5bad77c8f4f2c8cd308e108"),
    (4, "6a9edb7a0669e8d789ad07864d0cb23cd5e2f7e440ffcaa21fa58cabcceebc34"),
    (3, "b8ce4c77b896e32e283564465c8db577a1470ef71745b5543c18277f19616267"),
    (1, "0aeb11905e4e6ce3b7c9ae481cf0551eafe3e958ac9d3a1c85c7524ed1fe3e08"),
    (2, "0ae5aa09ccfdbcbdaa44cdf464a1e2768c0617a0d942b49aa3d120834e7ea0f5"),
)
CONTROL_CSV = "18f65f8bd7c340462297520d1dfb0eff8b5f87c87c66fd8a6fb9ac7349afe990"
CONTROL_IMAGE = "af9ac4e40085925a66217a0020a9b4b4f77e7d3d7328eaef41d1f82ae620bef2"
RELEASE_CSV = "686703ca334a1fc201a9c01ddf798eb0d88d62cd27914b57f2f579521e43fc8e"
ATOL = 1e-4


def _digest(data):
    return hashlib.sha256(data).hexdigest()


def _read(path, digest, limit=4_000_000):
    with path.open("rb") as stream:
        data = stream.read(limit + 1)
    if len(data) > limit or _digest(data) != digest:
        raise ValueError(f"Unexpected input for {path.name}")
    return data


def _csv(path, digest):
    return list(csv.DictReader(io.StringIO(_read(path, digest).decode())))


def _fixture(root, *, release):
    directory = root / ("A01-1" if release else "BR00117011")
    column = 1 if release else 2
    count = 109 if release else 45
    channels = RELEASE if release else CONTROL
    if not release:
        (record,) = _csv(directory / "Image.csv", CONTROL_IMAGE)
        assert record["Metadata_Plate"] == "BR00117011" and record["Metadata_Well"] == "A02"
        assert record["Metadata_Site"] == "1" and record["ImageNumber"] == "10"
    planes = []
    for k, (i, digest) in enumerate(channels):
        name = f"r01c{column:02d}f01p01-ch{i}sk1fk1fl1.tiff"
        if not release:
            assert record["FileName_Orig" + CHANNELS[k]] == name
        with tifffile.TiffFile(io.BytesIO(_read(directory / name, digest))) as tif:
            (series,) = tif.series
            assert series.axes == "YX" and series.shape == (1080, 1080)
            assert series.dtype == np.uint16
            planes.append(series.asarray(maxworkers=1))
    rows = _csv(directory / "Nuclei.csv", RELEASE_CSV if release else CONTROL_CSV)
    assert len(rows) == count and {r["ImageNumber"] for r in rows} == ({"1"} if release else {"10"})
    ids = np.array([int(r["ObjectNumber"]) for r in rows], dtype=np.uint32)
    np.testing.assert_array_equal(ids, np.arange(1, count + 1))
    centers = np.array([[float(r["AreaShape_Center_" + a]) for a in "YX"] for r in rows])
    locations = [[float(r["Location_Center_" + a]) for a in "YX"] for r in rows]
    np.testing.assert_array_equal(centers, locations)
    return np.stack(planes), centers, ids


def verified_tensors(checkpoint):
    """Cross-check production ranges, read independent reference values by name."""
    if (
        type(checkpoint) is not bytes
        or len(checkpoint) != 19_236_600
        or _digest(checkpoint) != CHECKPOINT
    ):
        raise ValueError("Unexpected Cell Painting CNN V1 checkpoint")
    tensors = {}
    native = network.weights(checkpoint, lambda: None)
    with h5py.File(io.BytesIO(checkpoint), "r") as archive:
        assert (
            archive.attrs["backend"] == "tensorflow" and archive.attrs["keras_version"] == "2.5.0"
        )
        layers = list(archive.attrs["layer_names"])
        assert _digest("\n".join(layers).encode()) == LAYERS and set(layers) == set(archive.keys())
        paths = set()

        def collect(name, item):
            if isinstance(item, h5py.Dataset):
                paths.add(name)

        archive.visititems(collect)
        assert len(paths) == 311
        required = True
        for layer in layers:
            for name in archive[layer].attrs["weight_names"]:
                param = name.split("/")[-1].removesuffix(":0")
                path = f"{layer}/{layer}_1/{param}:0"
                assert path == f"{layer}/{name}"
                paths.remove(path)
                ds = archive[path]
                assert ds.chunks is None and ds.dtype.str == "<f4"
                if layer == "ClassProb":
                    assert (
                        not required and ds.shape == {"kernel": (1280, 490), "bias": (490,)}[param]
                    )
                    continue
                key = layer, param
                values = ds[...]
                assert np.isfinite(values).all()
                tensors[key] = values.astype(np.float64)
                if not required:
                    continue
                assert network._TENSORS[key] == (ds.id.get_offset(), ds.shape)
                actual = native.pop(key)
                if param == "kernel":
                    actual = actual.transpose(2, 3, 1, 0)
                if param == "depthwise_kernel":
                    actual = actual.transpose(2, 3, 0, 1)
                np.testing.assert_array_equal(actual, values, strict=True)
            if layer == "block6a_activation":
                required = False
        assert not paths and not native and len(tensors) == 309 and len(network._TENSORS) == 219
    return tensors


def crop_reference(field, center):
    # Reconstruct the release's four normalized float32 box coordinates.
    shape = np.asarray(field.shape[1:], dtype=np.float32)
    box = np.stack((center - 64, center + 64)).astype(np.float32) / shape
    stride = (box[1] - box[0]) * (shape - 1) / 127
    grid = np.indices((128, 128), dtype=np.float32)
    coords = grid * stride[:, None, None] + (box[0] * (shape - 1))[:, None, None]
    outside = (coords < 0) | (coords > (shape - 1)[:, None, None])
    planes = [
        map_coordinates(plane, coords, output=np.float64, order=1, mode="constant", cval=0)
        for plane in field
    ]
    x = np.stack(planes, axis=-1)
    x = (x - np.min(x, axis=(0, 1))) / (np.ptp(x, axis=(0, 1)) + 1e-7)
    return x, int(np.count_nonzero(outside.any(axis=0)))


def _same(x, kernel, stride):
    """Channels-last sliding windows with TF SAME output geometry."""
    side = kernel.shape[0]
    length = (len(x) + stride - 1) // stride
    total = (length - 1) * stride + side - len(x)
    pad = (total // 2, total - total // 2)
    padded = np.pad(x, (pad, pad, (0, 0)))
    windows = np.lib.stride_tricks.sliding_window_view(padded, (side, side), axis=(0, 1))
    patches = windows[::stride, ::stride]
    if kernel.shape[-1] == 1:
        return np.einsum("hwcij,ijc->hwc", patches, kernel[..., 0])
    return np.einsum("hwcij,ijco->hwo", patches, kernel, optimize=True)


def reference(weights, crop, *, release=False):
    """Float64 B0 using only HDF5 names, independently specified stages and no torch."""

    def swish(x):
        return x * expit(x)

    def norm(x, name):
        centered = x - weights[name, "moving_mean"]
        adjusted = centered / np.sqrt(weights[name, "moving_variance"] + 0.001)
        return adjusted * weights[name, "gamma"] + weights[name, "beta"]

    def point(x, name):
        return x @ weights[name, "kernel"][0, 0]

    x = swish(norm(_same(crop, weights["stem_conv", "kernel"], 2), "stem_bn"))
    for stage, repeats in enumerate(("a", "ab", "ab", "abc", "abc", "abcd", "a"), start=1):
        for repeat in repeats:
            base = f"block{stage}{repeat}_"
            skip = x
            if stage != 1:
                x = swish(norm(point(x, base + "expand_conv"), base + "expand_bn"))
            stride = 2 if stage in (2, 3, 4, 6) and repeat == "a" else 1
            y = _same(x, weights[base + "dwconv", "depthwise_kernel"], stride)
            x = swish(norm(y, base + "bn"))
            if base == "block6a_" and not release:
                assert x.shape == (4, 4, 672)
                return x.mean(axis=(0, 1))
            squeeze = (
                point(x.mean(axis=(0, 1)), base + "se_reduce") + weights[base + "se_reduce", "bias"]
            )
            gate = point(swish(squeeze), base + "se_expand") + weights[base + "se_expand", "bias"]
            x = norm(point(x * expit(gate), base + "project_conv"), base + "project_bn")
            if repeat != "a":
                x = x + skip
    assert release and x.shape == (4, 4, 320)
    return swish(norm(point(x, "top_conv"), "top_bn")).mean(axis=(0, 1))


def _release_test(weights, root):
    """Replay the ten upstream spot checks and two aggregate checks, fixture order only."""
    field, centers, _ = _fixture(root, release=True)
    actual = np.stack(
        [reference(weights, crop_reference(field, c)[0], release=True) for c in centers]
    )
    assert actual.shape == (109, 1280) and np.isfinite(actual).all()
    expected = np.array(
        [
            [-0.03095404, -0.00573806, 0.11657361, -0.11692496, 2.05769897],
            [-0.06177977, -0.05242480, 0.55334610, -0.10083556, -0.14802243],
        ]
    )
    stats = [float(actual.mean()), float(actual.std())]
    np.testing.assert_allclose(actual[:2, :5], expected, rtol=0, atol=ATOL)
    np.testing.assert_allclose(stats, [0.195951, 0.635050], rtol=0, atol=ATOL)
    return {
        "fixture": "BR00116991 A01 site 1, v0.5.1 numerical file order only",
        "file_channels": [i for i, _ in RELEASE],
        "shape": list(actual.shape),
        "spot_values": actual[:2, :5].tolist(),
        "max_spot_error": float(abs(actual[:2, :5] - expected).max()),
        "mean": stats[0],
        "std": stats[1],
    }


def _replay(root, output):
    if output.exists() or output.is_symlink():
        raise FileExistsError(output)
    checkpoint = _read(root / "Cell_Painting_CNN_v1.hdf5", CHECKPOINT, 19_236_600)
    weights = verified_tensors(checkpoint)
    field, centers, ids = _fixture(root, release=False)
    start = time.perf_counter()
    native = painting.predict(checkpoint, field, centers, channels=CHANNELS)
    seconds = time.perf_counter() - start
    assert native.metadata["layer"] == "block6a_activation"
    assert native.features.shape == (45, 672) and native.features.dtype == np.float32
    assert native.features.min() < 0 and native.features.max() > 1
    rows = []
    crop_error = 0.0
    for index, center in enumerate(centers):
        crop, padding = crop_reference(field, center)
        assert native.metadata["padded_pixels"][index] == padding
        production, padded = painting._crop(field, center)
        assert padded == padding and np.isfinite(production).all()
        difference = abs(crop - np.moveaxis(production, 0, -1))
        crop_error = max(crop_error, float(difference.max()))
        rows.append(reference(weights, crop))
    expected = np.stack(rows)
    assert np.isfinite(expected).all() and crop_error < 1e-6
    np.testing.assert_allclose(native.features, expected, rtol=0, atol=ATOL)
    # Cancel inside the network, then demonstrate recovery and row-order stability.
    calls = 0

    def cancel():
        nonlocal calls
        calls += 1
        return calls >= len(network._TENSORS) + 10

    try:
        painting.predict(checkpoint, field, centers, channels=CHANNELS, cancel_check=cancel)
    except InterruptedError:
        pass
    else:
        raise AssertionError("Expected cancellation during inference")
    recovered = painting.predict(checkpoint, field, centers[::-1], channels=CHANNELS)
    np.testing.assert_array_equal(native.features, recovered.features[::-1], strict=True)
    assert native.metadata["source_sha256"] == _digest(field)
    assert native.metadata["centers_yx_float64_sha256"] == _digest(centers)
    assert native.metadata["features_sha256"] == _digest(native.features)
    report = {
        "code_sha256": {
            path.name: _digest(path.read_bytes())
            for path in (Path(__file__), Path(painting.__file__), Path(network.__file__))
        },
        "scipy": scipy.__version__,
        "tifffile": tifffile.__version__,
        "h5py": h5py.__version__,
        "atol": ATOL,
        "rtol": 0,
        "verified_named_native_tensors": len(network._TENSORS),
        "qa_only_pool5": _release_test(weights, root),
        "control": {
            "fixture": "BR00117011 A02 site 1",
            "file_channels": [i for i, _ in CONTROL],
            "image_csv_sha256": CONTROL_IMAGE,
            "nuclei_csv_sha256": CONTROL_CSV,
            "native": native.metadata,
            "native_call_seconds": seconds,
            "padded_cell_count": int(np.count_nonzero(native.metadata["padded_pixels"])),
            "max_abs_crop_error": crop_error,
            "reference_float64_sha256": _digest(expected),
            "compared": int(expected.size),
            "max_abs_feature_error": float(abs(native.features - expected).max()),
            "mean_abs_feature_error": float(abs(native.features - expected).mean()),
            "min_feature": float(native.features.min()),
            "max_feature": float(native.features.max()),
            "identical_after_cancellation_and_row_reversal": True,
        },
    }
    # Only publish the two numeric archives together with their verified receipt.
    with tempfile.TemporaryDirectory(dir=output.parent) as temp:
        staged = Path(temp) / "evidence"
        staged.mkdir()
        for kind, features in (("reference", expected), ("native", native.features)):
            destination = staged / f"BR00117011-A02-1-{kind}.npz"
            np.savez(destination, object_ids=ids, centers_yx=centers, features=features)
            with np.load(destination, allow_pickle=False) as saved:
                np.testing.assert_array_equal(saved["object_ids"], ids, strict=True)
                np.testing.assert_array_equal(saved["centers_yx"], centers, strict=True)
                np.testing.assert_array_equal(saved["features"], features, strict=True)
            report["control"][kind + "_npz_sha256"] = _digest(destination.read_bytes())
        receipt = json.dumps(report, allow_nan=False, indent=2, sort_keys=True)
        (staged / "report.json").write_text(receipt + "\n", encoding="utf-8")
        staged.rename(output)
    print(receipt)


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Run reference checks without Python optimization")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inputs", type=Path)
    parser.add_argument("output", type=Path, help="New local evidence directory")
    args = parser.parse_args()
    _replay(args.inputs, args.output)
