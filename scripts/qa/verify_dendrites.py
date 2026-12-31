"""Offline reference for the six original DeepD3 models on a registered public field.

Run from the repository root with PYTHONPATH=engine/src. See ZOO_DENDRITES.md.
No framework loader, remote code, data acquisition or app is involved.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import platform
import tempfile
import time
from collections import Counter
from pathlib import Path

import h5py
import imagecodecs
import numpy as np
import tifffile
from loci_engine import zoo_dendrites as deepd3
from loci_engine import zoo_dendrites_weights as weights
from scipy.special import expit

_DATA = {
    "DeepD3_Benchmark.tif": (
        75_059_336,
        "efcb5539bb2219aa05082de7251367c535cb698919607a70e7ba77dd8b67b2a3",
    ),
    "Segmentation_U.mask": (
        434_416,
        "94dddb365749b7479dccb138947ee2b210ba8ffa77b009af0f592e257a1f5d61",
    ),
    "Segmentation_V.mask": (
        420_138,
        "219832fec0e72bc8f67ed04e7a5f5478bff985e78221eda04ac83e45d0facfff",
    ),
    "Segmentation_W.mask": (
        325_832,
        "24816688684d7fe78320fb131c1eb5987fc48ad6a2ba9fa000987cf2ccd3b926",
    ),
}
_Z, _Y, _X = 19, slice(8, 351), slice(268, 637)
_CREDIT = {
    "creators": [
        "Martin H P Fernholz",
        "Drago A Guggiana Nilo",
        "Tobias Bonhoeffer",
        "Andreas M Kist",
    ],
    "license": "CC BY 4.0",
    "license_url": "https://creativecommons.org/licenses/by/4.0/",
    "image_and_annotations": "DeepD3 Datasets 0.1.0, https://doi.org/10.5281/zenodo.7590773",
    "model_weights": "DeepD3 Model Zoo 0.1.0, https://doi.org/10.5281/zenodo.7590705",
    "paper": "https://doi.org/10.1371/journal.pcbi.1011774",
    "description": "Rat hippocampal CA1, two-photon fluorescence. One field from one volume.",
    "changes": (
        "Loci extracted DeepD3_Benchmark.tif[19, 8:351, 268:637] in zero-based ZYX, "
        "retained the native uint16 pixels and recorded the deposit's XY sampling. "
        "Separate float32 dendrite and spine prediction scores were computed on the crop. "
        "No resize, threshold, cleanup, projection or counting."
    ),
    "spacing_um_zyx": [0.5, 0.094, 0.094],
}
_MAX_ERROR = 1e-4
_MEAN_ERROR = 1e-6


def _require(condition, message):
    if not condition:
        raise ValueError(message)


def _read(path, size, sha256):
    with path.open("rb") as stream:
        content = stream.read(size + 1)
    _require(
        len(content) == size and hashlib.sha256(content).hexdigest() == sha256,
        f"Wrong public artifact: {path.name}",
    )
    return content


def _benchmark(folder):
    name = "DeepD3_Benchmark.tif"
    with tifffile.TiffFile(io.BytesIO(_read(folder / name, *_DATA[name]))) as tif:
        series = tif.series[0]
        _require(series.axes == "ZYX" and series.shape == (71, 366, 1444), "Unexpected grid")
        _require(series.dtype == np.uint16, "Unexpected raw dtype")
        image = tif.pages[_Z].asarray(maxworkers=1)[_Y, _X].copy()
    image.setflags(write=False)
    return image


def _annotation(folder, rater):
    # DeepD3 training/generator.py reads PiPrA's /mask as ZXY and transposes to ZYX.
    # Decode the five pinned chunks explicitly with the existing imagecodecs stack.
    name = f"Segmentation_{rater}.mask"
    with h5py.File(io.BytesIO(_read(folder / name, *_DATA[name])), "r") as file:
        mask = file["mask"]
        _require(
            mask.shape == (71, 1444, 366)
            and mask.dtype == np.uint8
            and mask.chunks == (1, 358, 366)
            and not mask.is_virtual
            and not mask.external,
            "Unexpected annotation layout",
        )
        chunks = []
        for x in range(0, 1444, 358):
            flag, data = mask.id.read_direct_chunk((_Z, x, 0))
            _require(flag == 0, "Missing Blosc filter")
            raw = imagecodecs.blosc_decode(data, numthreads=1, out=358 * 366)
            chunks.append(np.frombuffer(raw, np.uint8).reshape(358, 366))
        plane = np.concatenate(chunks)[:1444].T
        _require(plane.max() == 1, "Expected a binary annotation")
        return plane[_Y, _X].astype(bool)


def _named_weights(archive, profile):
    """Audit all numerical spans against named HDF5 storage, separately from inference."""
    tensors = {}
    for layer, key, shape, offset in weights.layout(profile.filters):
        item = archive[f"model_weights/{layer}/{layer}/{key}:0"]
        _require(
            item.shape == shape
            and item.dtype.str == "<f4"
            and item.chunks is None
            and not item.external
            and not item.is_virtual
            and item.id.get_create_plist().get_nfilters() == 0
            and item.id.get_offset() == offset
            and item.id.get_storage_size() == item.size * 4,
            f"Unexpected dataset for {layer}.{key}",
        )
        tensors[layer, key] = item[...]
    _require(len(tensors) == 133, "Missing or duplicate numerical dataset")
    return tensors


def _correlate(image, kernel):
    """HWC × HWIO cross-correlation with float64 sums, zero outside the full padded image."""
    h, w, c = image.shape
    k, kx, channels, outputs = kernel.shape
    _require(k == kx and k in (1, 3) and channels == c, "Unexpected convolution")
    if k == 1:
        return image @ kernel[0, 0]
    padded = np.pad(image, ((1, 1), (1, 1), (0, 0)))
    total = np.zeros((h, w, outputs), dtype=np.float64)
    for j, i in np.ndindex(3, 3):
        total += padded[j : j + h, i : i + w] @ kernel[j, i]
    return total


def _reference(content, profile, raw):
    """Independent NumPy arithmetic on the original named edges, never a Keras object."""
    with h5py.File(io.BytesIO(content), "r") as file:
        tensors = _named_weights(file, profile)
        graph = json.loads(file.attrs["model_config"])["config"]
    _require(graph["input_layers"] == [["input", 0, 0]], "Unexpected inputs")
    _require(graph["output_layers"] == [["dendrites", 0, 0], ["spines", 0, 0]], "Head order")
    layers = graph["layers"]
    _require(len(layers) == 106, "Unexpected graph size")
    edges = {
        layer["name"]: [item[0] for group in layer["inbound_nodes"] for item in group]
        for layer in layers
    }
    references = Counter(parent for inputs in edges.values() for parent in inputs)
    values = {}
    h, w = raw.shape
    x = raw.astype(np.float64)
    x = 2 * ((x - x.min()) / np.ptp(x)) - 1
    # Index the original pixels directly, including bottom/right reflection.
    y, xcol = np.ogrid[: ((h + 31) // 32) * 32, : ((w + 31) // 32) * 32]
    plane = x[np.minimum(y, 2 * h - 2 - y), np.minimum(xcol, 2 * w - 2 - xcol)]
    for layer in layers:
        key, op, cfg = layer["name"], layer["class_name"], layer["config"]
        args = [values[p] for p in edges[key]]
        a = args[0] if args else None
        if op == "InputLayer":
            result = plane[:, :, None]
        elif op == "Conv2D":
            _require(
                cfg["padding"] == "same"
                and cfg["strides"] == cfg["dilation_rate"] == [1, 1]
                and cfg["groups"] == 1
                and cfg["data_format"] == "channels_last",
                "Unsupported convolution",
            )
            result = _correlate(a, tensors[key, "kernel"])
            if cfg["use_bias"]:
                result += tensors[key, "bias"]
            if cfg["activation"] == "sigmoid":
                result = expit(result)
            else:
                _require(cfg["activation"] == "linear", "Unsupported activation")
        elif op == "BatchNormalization":
            mean = tensors[key, "moving_mean"]
            var = tensors[key, "moving_variance"].astype(np.float64)
            result = (a - mean) / np.sqrt(var + cfg["epsilon"])
            result = result * tensors[key, "gamma"] + tensors[key, "beta"]
        elif op == "Activation":
            _require(cfg["activation"] == "swish", "Unsupported activation")
            result = a * expit(a)
        elif op == "Add":
            result = a + args[1]
        elif op == "MaxPooling2D":
            _require(cfg["pool_size"] == cfg["strides"] == [2, 2], "Unsupported pooling")
            rows, cols, channels = a.shape
            result = a.reshape(rows // 2, 2, cols // 2, 2, channels).max(axis=(1, 3))
        elif op == "UpSampling2D":
            _require(cfg["interpolation"] == "nearest" and cfg["size"] == [2, 2], "Upsampling")
            result = a.repeat(2, axis=0).repeat(2, axis=1)
        elif op == "Concatenate":
            _require(cfg["axis"] == -1, "Unexpected concatenation axis")
            result = np.concatenate(args, axis=-1)
        else:
            raise ValueError("Unsupported operation in reference")
        values[key] = result
        for parent in edges[key]:
            references[parent] -= 1
            if not references[parent]:
                del values[parent]
    return {k: values[k + "s"][:h, :w, 0] for k in ("dendrite", "spine")}


def _save(folder, name, values):
    dest = folder / f"{name}.tif"
    tifffile.imwrite(
        dest,
        values,
        photometric="minisblack",
        metadata={"axes": "YX"},
        resolution=((5_000_000, 47), (5_000_000, 47)),
        resolutionunit="CENTIMETER",
    )
    with tifffile.TiffFile(dest) as file:
        _require(file.series[0].axes == "YX", "Unexpected exported axes")
        recovered = file.pages[0].asarray(maxworkers=1)
        np.testing.assert_array_equal(recovered, values, strict=True)
    return {
        "sha256": hashlib.sha256(dest.read_bytes()).hexdigest(),
        "pixels_sha256": hashlib.sha256(values.tobytes()).hexdigest(),
        "dtype": str(values.dtype),
        "shape_yx": list(values.shape),
        "min": values.min().item(),
        "max": values.max().item(),
    }


def _evaluate(folder, out, model, raw, raters):
    content = _read(folder / model.filename, model.bytes, model.sha256)
    start = time.perf_counter()
    actual = deepd3.predict(model.profile_id, content, raw)
    elapsed = time.perf_counter() - start
    reference = _reference(content, model, raw)
    _require(list(actual) == list(reference), "Unexpected prediction channels")
    dest = out / model.profile_id
    dest.mkdir()
    maps = {}
    for name, expected in reference.items():
        values = actual[name]
        _require(values.shape == raw.shape and values.dtype == np.float32, "Unregistered score")
        diff = np.abs(values - expected)
        maps[name] = {
            **_save(dest, name, values),
            "reference_sha256_f64": hashlib.sha256(expected.tobytes()).hexdigest(),
            "mean_absolute_error": float(diff.mean()),
            "max_absolute_error": float(diff.max()),
            "above_half": int((values > 0.5).sum()),
            "different_side_of_half": int(((values > 0.5) != (expected > 0.5)).sum()),
        }
        print(model.profile_id, name, "mean", diff.mean(), "max", diff.max(), flush=True)
        _require(
            diff.mean() <= _MEAN_ERROR and diff.max() <= _MAX_ERROR,
            f"Difference exceeds numerical target for {model.profile_id} {name}",
        )
    candidate = actual["spine"] > 0.5
    return {
        "artifact_id": model.artifact_id,
        "url": model.url,
        "sha256": model.sha256,
        "bytes": model.bytes,
        "version": model.version,
        "processing": model.processing,
        "storage_slots_checked": 133,
        "cpu_prediction_elapsed_seconds": elapsed,
        "scores": maps,
        "spine_pixel_iou_above_half": {
            r: float((candidate & m).sum() / (candidate | m).sum()) for r, m in raters.items()
        },
    }


def _replay(args, out):
    import torch

    torch.set_num_threads(1)
    torch.set_num_interop_threads(1)
    raw = _benchmark(args.source)
    masks = {r: _annotation(args.source, r) for r in "UVW"}
    report = {
        "credit": _CREDIT,
        "source": {
            name: {
                "url": f"https://zenodo.org/api/records/7590773/files/{name}/content",
                "bytes": size,
                "sha256": sha,
            }
            for name, (size, sha) in _DATA.items()
        },
        "software": {
            "python": platform.python_version(),
            "platform": platform.platform(),
            "torch": str(torch.__version__),
            "torch_git": torch.version.git_version,
            "numpy": np.__version__,
            "h5py": h5py.__version__,
            "tifffile": tifffile.__version__,
            "imagecodecs": imagecodecs.__version__,
        },
        "reference": "Independent NumPy float64 HWC, named numeric HDF5 tensors and graph edges",
        "max_error_limit": _MAX_ERROR,
        "mean_error_limit": _MEAN_ERROR,
        "spine_pixels_by_rater": {r: int(m.sum()) for r, m in masks.items()},
        "raw": _save(out, "raw", raw),
        "profiles": {
            p.profile_id: _evaluate(args.models, out, p, raw, masks) for p in deepd3.MODELS.values()
        },
    }
    np.testing.assert_array_equal(raw, _benchmark(args.source), strict=True)
    for name, obj in (("report", report), ("credit", _CREDIT)):
        (out / f"{name}.json").write_text(
            json.dumps(obj, indent=2, ensure_ascii=False, allow_nan=False) + "\n", encoding="utf-8"
        )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("models", "source", "out"):
        parser.add_argument(f"--{key}", type=Path, required=True)
    args = parser.parse_args()
    _require(not os.path.lexists(args.out), "Choose a fresh output directory")
    with tempfile.TemporaryDirectory(dir=args.out.parent) as temp:
        target = Path(temp) / "result"
        target.mkdir()
        _replay(args, target)
        _require(not os.path.lexists(args.out), "Output directory changed")
        target.rename(args.out)


if __name__ == "__main__":
    main()
