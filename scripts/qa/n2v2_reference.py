"""Numerical audit for Zenodo 7386107. This offline research tool does not publish study results.

Use `publisher` in an isolated N2V 0.3.2 / TensorFlow 2.10.0 reference environment.
Use `compare` in the Loci engine environment with that reference directory. Both
commands require the exact public weights, config, RDF, input/output tensors and
Zenodo 21028053 validation.tif; they never fetch software, data or model files.
The separate `context` diagnostic also requires the original train.tif.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import stat
import tempfile
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path

import h5py
import numpy as np
import tifffile

FILES = {
    "weights_best.h5": (
        1403272,
        "9982979ea1ffe1b7878213468faa53a98cf0a0fc59f431eec4e3fefed581962f",
    ),
    "config.json": (
        761,
        "659dc750a85adc6029e6755f682ea74eeaa6736756dafe42fb39c70f6eb31a23",
    ),
    "inputs.npy": (
        262272,
        "1ed185b7bb28d09055285c288fac73481674770342e162f400f00d65b3f13a8e",
    ),
    "outputs.npy": (
        262272,
        "5c4f969571845cfceb7ba7662f51e73c34946c209bf479bb9c0b35cee9222d19",
    ),
    "rdf.yaml": (
        1653,
        "85dec6b5f9ad04a19ceae3e2f4c109a63119f45502c225dbec318204590d7264",
    ),
    "validation.tif": (
        3184296,
        "6f5cd80d4e7f086432458987ee09c7623b2f0c98568bdf2f05b747d804abfabb",
    ),
}
MEAN = np.float32(39180.38)
STD = np.float32(18693.227)
ABS_TOLERANCE = 0.05


TRAINING_TIFF = (
    16_900_336,
    "8be263564a12381bcc0fc69c4271728f3a794aeed78ef85be5fac95e78f5ff73",
)


def read_inputs(directory, manifest=FILES):
    files = {}
    for name, (size, digest) in manifest.items():
        with os.fdopen(
            os.open(directory / name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb"
        ) as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_size != size:
                raise ValueError(f"Unexpected file type or length for {name}")
            data = stream.read(size + 1)
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError(f"Unrecognized bytes for {name}")
        files[name] = data
    return files


def field(files, name):
    data = np.load(io.BytesIO(files[name]), allow_pickle=False)
    if (
        data.shape != (1, 256, 256, 1)
        or data.dtype != np.float32
        or not np.isfinite(data).all()
    ):
        raise ValueError("The publisher's reference tensor contract changed")
    return data[0, :, :, 0]


def validation_field(files):
    image = tifffile.imread(io.BytesIO(files["validation.tif"]))
    if image.shape != (471, 1690) or image.dtype != np.float32:
        raise ValueError("Unexpected publisher validation field")
    return image[100:356, 400:656].copy()


def exact_tensor(h5, layer, name, shape):
    # A fixed digest is checked before opening these opaque bytes. Walk only
    # explicit internal links, and read fixed-size inline float32 datasets.
    node = h5
    for part in (layer, layer, name + ":0"):
        if not isinstance(node, h5py.Group) or not isinstance(
            node.get(part, getlink=True), h5py.HardLink
        ):
            raise TypeError(f"Unexpected HDF5 link at {layer}/{name}")
        node = node[part]
    if (
        not isinstance(node, h5py.Dataset)
        or node.shape != shape
        or node.dtype != np.dtype("float32")
        or node.is_virtual
        or node.external
        or node.id.get_create_plist().get_nfilters()
    ):
        raise ValueError(f"Unexpected storage profile for {layer}/{name}")
    array = node[...]
    if not np.isfinite(array).all():
        raise ValueError("Non-finite checkpoint tensor")
    return array


def convolution(x, kernel, bias):
    n, _, channels, outputs = kernel.shape
    y, width = x.shape[:2]
    if n == 1:
        return x @ kernel[0, 0] + bias
    padded = np.pad(x, ((1, 1), (1, 1), (0, 0)))
    windows = np.lib.stride_tricks.sliding_window_view(
        padded, (3, 3), axis=(0, 1)
    ).transpose(0, 1, 3, 4, 2)
    weights = kernel.reshape(n * n * channels, outputs)
    out = np.empty((y, width, outputs), dtype=np.float32)
    # Bound im2col to eight rows at a time. Never materialize a full 3x3 patch volume.
    for start in range(0, y, 8):
        stripe = np.ascontiguousarray(windows[start : start + 8]).reshape(
            -1, weights.shape[0]
        )
        out[start : start + 8] = (stripe @ weights + bias).reshape(-1, width, outputs)
    return out


def max_blur_pool(x, kernel):
    # TensorFlow SAME pads on the trailing edge for a 2x2 stride-1 max pool
    # and for the 3x3 stride-2 blur on this even-sized input.
    padded = np.pad(x, ((0, 1), (0, 1), (0, 0)), constant_values=-np.inf)
    maximum = np.maximum.reduce(
        [
            padded[y : y + x.shape[0], i : i + x.shape[1]]
            for y in range(2)
            for i in range(2)
        ]
    )
    maximum = np.pad(maximum, ((0, 1), (0, 1), (0, 0)))
    result = np.zeros_like(x[::2, ::2])
    for y in range(3):
        for i in range(3):
            result += (
                maximum[y : y + x.shape[0] : 2, i : i + x.shape[1] : 2]
                * kernel[y, i, :, 0]
            )
    return result


def array_forward(checkpoint, field_yx):
    if (
        field_yx.shape != (256, 256)
        or field_yx.dtype != np.float32
        or not np.isfinite(field_yx).all()
    ):
        raise ValueError(
            "This numerical audit accepts one finite float32 256 × 256 plane"
        )
    if hashlib.sha256(checkpoint).hexdigest() != FILES["weights_best.h5"][1]:
        raise ValueError("Unknown N2V2 checkpoint")
    with h5py.File(io.BytesIO(checkpoint), "r") as weights:

        def block(x, name, bn_index, outputs):
            layer = "channel_0" + name
            k = exact_tensor(weights, layer, "kernel", (3, 3, x.shape[-1], outputs))
            bias = exact_tensor(weights, layer, "bias", (outputs,))
            bn = "batch_normalization" + (f"_{bn_index}" if bn_index else "")
            mean, var, gamma, beta = [
                exact_tensor(weights, bn, n, (outputs,))
                for n in ("moving_mean", "moving_variance", "gamma", "beta")
            ]
            z = convolution(x, k, bias)
            return np.maximum(
                (z - mean) * (gamma / np.sqrt(var + np.float32(0.001))) + beta, 0
            )

        def pool(x, i):
            blur = exact_tensor(
                weights, "channel_0max_" + str(i), "blur_kernel", (3, 3, x.shape[-1], 1)
            )
            return max_blur_pool(x, blur)

        def upsample(x):
            return x.repeat(2, axis=0).repeat(2, axis=1)

        x = block(field_yx[..., None], "down_level_0_no_0", 0, 32)
        x = pool(block(x, "down_level_0_no_1", 1, 32), 0)
        x = block(x, "down_level_1_no_0", 2, 64)
        skip = block(x, "down_level_1_no_1", 3, 64)
        x = block(pool(skip, 1), "middle_0", 4, 128)
        x = block(x, "middle_2", 5, 64)
        x = np.concatenate((upsample(x), skip), axis=-1)
        x = block(x, "up_level_1_no_0", 6, 64)
        x = block(x, "up_level_1_no_2", 7, 32)
        x = block(upsample(x), "up_level_0_no_0", 8, 32)
        x = block(x, "up_level_0_no_2", 9, 32)
        k = exact_tensor(weights, "conv2d", "kernel", (1, 1, 32, 1))
        return convolution(x, k, exact_tensor(weights, "conv2d", "bias", (1,)))[..., 0]


def publisher(files, directory):
    import tensorflow as tf
    from n2v.models import N2V

    if (
        tf.__version__ != "2.10.0"
        or version("keras") != "2.10.0"
        or version("n2v") != "0.3.2"
        or version("csbdeep") != "0.7.2"
    ):
        raise ValueError("Use the documented reference versions")
    tf.config.set_visible_devices([], "GPU")
    tf.config.threading.set_intra_op_parallelism_threads(1)
    tf.config.threading.set_inter_op_parallelism_threads(1)
    with tempfile.TemporaryDirectory() as tmp:
        model_dir = Path(tmp) / "n2v2"
        model_dir.mkdir()
        for name in ["config.json", "weights_best.h5"]:
            (model_dir / name).write_bytes(files[name])
        model = N2V(config=None, name="n2v2", basedir=tmp)
        sample = field(files, "inputs.npy")
        for key, data in [("wrapper", sample), ("validation", validation_field(files))]:
            pred = model.predict(data.copy(), axes="YX", n_tiles=None, tta=False)
            np.save(directory / f"{key}.npy", pred, allow_pickle=False)
        # The public napari filtering function defaults to four tiles on each
        # spatial axis, an explicit singleton channel and no augmentation.
        tiled = model.predict(sample[..., None], axes="YXC", n_tiles=(4, 4, 1))
        np.save(directory / "plugin-tiled.npy", tiled[..., 0], allow_pickle=False)
        # A distinct documented wrapper option; no fitted transforms or threshold search.
        tta = model.predict(sample.copy(), axes="YX", n_tiles=None, tta=True)
        np.save(directory / "wrapper-tta.npy", tta, allow_pickle=False)
    try:
        version("tensorflow-macos")
        tf_distribution = "tensorflow-macos"
    except PackageNotFoundError:
        tf_distribution = "tensorflow"
    (directory / "runtime.json").write_text(
        json.dumps(
            {
                n: version(n)
                for n in [
                    tf_distribution,
                    "keras",
                    "n2v",
                    "csbdeep",
                    "numpy",
                    "h5py",
                ]
            },
            indent=2,
        )
        + "\n"
    )


def metrics(prediction, reference):
    if (
        prediction.shape != reference.shape
        or not np.isfinite(prediction).all()
        or not np.isfinite(reference).all()
    ):
        raise ValueError("Compared arrays must be finite and aligned")
    d = prediction.astype(np.float64) - reference.astype(np.float64)
    a = np.abs(d)
    return {
        "n": int(d.size),
        "signed_mean": float(d.mean()),
        "mae": float(a.mean()),
        "rmse": float(np.sqrt(np.mean(d**2))),
        "signed_min": float(d.min()),
        "signed_max": float(d.max()),
        "abs_quantiles": {
            str(q): float(np.percentile(a, q))
            for q in (0, 1, 5, 25, 50, 75, 90, 95, 99, 99.9, 100)
        },
        "absolute_error_bins": {
            str(t): int(np.count_nonzero(a <= t))
            for t in (0, 0.03125, ABS_TOLERANCE, 1, 10, 100, 500, 1000, 5000)
        },
        "prediction_range": [float(prediction.min()), float(prediction.max())],
    }


def predict_with_context(source, start, pad_before, predict):
    """Stitch four 128-pixel cores with real context on a fixed stride-four lattice."""
    output = np.empty((256, 256), np.float32)
    for y in (0, 128):
        for x in (0, 128):
            source_y, source_x = start[0] + y, start[1] + x
            # Each 256x256 tile starts on the supplied padded-image pooling lattice.
            # The central core is at least 61 real pixels from any artificial tile edge.
            top = source_y - 64 - ((source_y - 64 + pad_before[0]) % 4)
            left = source_x - 64 - ((source_x - 64 + pad_before[1]) % 4)
            tile = source[top : top + 256, left : left + 256]
            if top < 0 or left < 0 or tile.shape != (256, 256):
                raise ValueError(
                    "Insufficient registered source context for this comparison"
                )
            iy, ix = source_y - top, source_x - left
            output[y : y + 128, x : x + 128] = predict(tile)[
                iy : iy + 128, ix : ix + 128
            ]
    return output


def context_errors(prediction, reference):
    delta = np.abs(prediction.astype(np.float64) - reference.astype(np.float64))
    if prediction.shape != reference.shape or not np.isfinite(delta).all():
        raise ValueError("Compared fields must be finite and aligned")
    return {
        "pixels": int(delta.size),
        "within_atol": int(np.count_nonzero(delta <= ABS_TOLERANCE)),
        "mae": float(delta.mean()),
        "rmse": float(np.sqrt(np.mean(delta**2))),
        "max_abs_error": float(delta.max()),
    }


def compare_context(files):
    source = tifffile.imread(io.BytesIO(files["train.tif"]))
    if source.shape != (2500, 1690) or source.dtype != np.float32:
        raise ValueError("Unexpected original SEM training field")
    sample = field(files, "inputs.npy")
    target = field(files, "outputs.npy")
    start = (1400, 300)
    np.testing.assert_array_equal(sample, source[1400:1656, 300:556])

    def predict(tile):
        return array_forward(files["weights_best.h5"], (tile - MEAN) / STD) * STD + MEAN

    local = predict(sample)
    # CSBDeep 0.7.2 PadAndCropResizer.before pads each spatial dimension to a
    # multiple of four, placing floor(total_padding/2) before the first pixel.
    pad_before = tuple(((-axis) % 4) // 2 for axis in source.shape)
    results = {}
    for name, padding in (
        ("roi_pooling_origin", (0, 0)),
        ("full_source_pooling_origin", pad_before),
    ):
        context = predict_with_context(source, start, padding, predict)

        center = np.s_[32:-32, 32:-32]
        results[name] = {
            "pad_before_yx": list(padding),
            "vs_deposited_output": context_errors(context, target),
            "center_vs_deposited_output": context_errors(
                context[center], target[center]
            ),
            "center_vs_roi_only_graph": context_errors(context[center], local[center]),
        }
    return {
        "runtime": {n: version(n) for n in ["numpy", "h5py", "tifffile"]},
        "training_file_sha256": TRAINING_TIFF[1],
        "weights_sha256": FILES["weights_best.h5"][1],
        "output_file_sha256": FILES["outputs.npy"][1],
        "source_shape_yx": list(source.shape),
        "crop_bounds_yx": [[1400, 1656], [300, 556]],
        "rtol": 0,
        "atol": ABS_TOLERANCE,
        "context_comparisons": results,
    }


def compare(files, directory):
    sample = field(files, "inputs.npy")
    target = field(files, "outputs.npy")
    weights = files["weights_best.h5"]
    official = np.load(directory / "wrapper.npy", allow_pickle=False)
    validation = validation_field(files)
    reference = np.load(directory / "validation.npy", allow_pickle=False)
    own = array_forward(weights, (sample - MEAN) / STD) * STD + MEAN
    own_validation = array_forward(weights, (validation - MEAN) / STD) * STD + MEAN
    # Literal single-image interpretation of the RDF per-dataset preprocessor.
    # The RDF supplies no output postprocessor or acquisition-wide statistics.
    rdf = array_forward(
        weights, (sample - sample.mean()) / (sample.std() + np.float32(1e-6))
    )
    report = {
        "publisher_runtime": json.loads((directory / "runtime.json").read_text()),
        "numeric_runtime": {n: version(n) for n in ["numpy", "h5py", "tifffile"]},
        "weights_sha256": FILES["weights_best.h5"][1],
        "wrapper_vs_deposit": metrics(official, target),
        "wrapper_interior_vs_deposit": metrics(
            official[32:-32, 32:-32], target[32:-32, 32:-32]
        ),
        "plugin_tiled_vs_deposit": metrics(
            np.load(directory / "plugin-tiled.npy", allow_pickle=False), target
        ),
        "wrapper_tta_vs_deposit": metrics(
            np.load(directory / "wrapper-tta.npy", allow_pickle=False), target
        ),
        "single_field_rdf_vs_deposit": metrics(rdf, target),
        "array_vs_wrapper": metrics(own, official),
        "validation_array_vs_wrapper": metrics(own_validation, reference),
        "reference_range": [float(target.min()), float(target.max())],
    }
    report["agreement_at_absolute_tolerance"] = {
        "atol": ABS_TOLERANCE,
        "rtol": 0,
        "all_pixels": {
            key: result["abs_quantiles"]["100"] <= ABS_TOLERANCE
            for key, result in report.items()
            if isinstance(result, dict) and "abs_quantiles" in result
        },
    }
    np.save(
        directory / "signed-residual.npy",
        official.astype(np.float64) - target.astype(np.float64),
        allow_pickle=False,
    )
    (directory / "comparison.json").write_text(
        json.dumps(report, indent=2, allow_nan=False) + "\n"
    )
    return report["agreement_at_absolute_tolerance"]["all_pixels"]


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("mode", choices=["publisher", "compare", "context"])
    p.add_argument("--inputs", type=Path, required=True)
    p.add_argument("--results", type=Path, required=True)
    args = p.parse_args()
    manifest = (
        FILES if args.mode != "context" else {**FILES, "train.tif": TRAINING_TIFF}
    )
    files = read_inputs(args.inputs, manifest)
    args.results.mkdir(parents=True, exist_ok=True)
    if args.mode == "context":
        report = compare_context(files)
        (args.results / "context-comparison.json").write_text(
            json.dumps(report, indent=2, allow_nan=False) + "\n"
        )
        if not any(
            row["vs_deposited_output"]["max_abs_error"] <= ABS_TOLERANCE
            for row in report["context_comparisons"].values()
        ):
            p.exit(
                2,
                "Neither registered source-context replay reproduced the deposited output.\n",
            )
        return
    if args.mode == "publisher":
        publisher(files, args.results)
        return
    agreement = compare(files, args.results)
    if not agreement["wrapper_vs_deposit"]:
        p.exit(
            2,
            "Deposited reference mismatch. See comparison.json and signed-residual.npy.\n",
        )
    if not (agreement["array_vs_wrapper"] and agreement["validation_array_vs_wrapper"]):
        p.exit(
            3,
            "Independent graph exceeds its reference tolerance. See comparison.json.\n",
        )


if __name__ == "__main__":
    main()
