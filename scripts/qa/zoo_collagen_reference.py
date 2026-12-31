"""Independent channels-last NumPy reference for the two pinned PSR checkpoints.

Only numerical datasets enter the calculation. The stored Keras description
has a reviewed hash and is never interpreted as a model. See ZOO_COLLAGEN.md.
"""

import hashlib
import io

import h5py
import numpy as np
from loci_engine import zoo_collagen as psr
from scipy.special import expit

CONFIG_SHA256 = "4efc9e6e546caadd54e7a48bc5060c274e0fd2ba1f31aab28e9321f79cfd367f"


def verified_tensors(model_id, data):
    """Match the engine's fixed ranges against all 26 named model datasets."""
    model = psr.MODELS[model_id]
    if (
        type(data) is not bytes
        or len(data) != model.bytes
        or hashlib.sha256(data).hexdigest() != model.sha256
    ):
        raise ValueError("Wrong PSR reference checkpoint")
    engine = psr._weights(model, data, lambda: None)
    named = {}
    with h5py.File(io.BytesIO(data), "r") as f:
        assert f.attrs["keras_version"] == "2.4.0"
        assert f.attrs["backend"] == "tensorflow"
        assert hashlib.sha256(f.attrs["model_config"].encode()).hexdigest() == CONFIG_SHA256
        weights = f["model_weights"]
        found = set()

        def count(name, obj):
            if isinstance(obj, h5py.Dataset):
                found.add(name)

        weights.visititems(count)
        for name, k, ins, outs, kernel_byte, bias_byte in psr._LAYERS:
            layer = f"unet_mini_{name}"
            for label, shape, offset, block in (
                ("kernel", (k, k, ins, outs), kernel_byte, engine[name][0].transpose(2, 3, 1, 0)),
                ("bias", (outs,), bias_byte, engine[name][1]),
            ):
                path = f"{layer}/{layer}/{label}:0"
                found.remove(path)
                dataset = weights[path]
                assert dataset.dtype.str == "<f4" and dataset.shape == shape
                assert dataset.chunks is None and dataset.id.get_offset() == offset
                tensor = dataset[...]
                np.testing.assert_array_equal(tensor, block, strict=True)
                named[name, label] = tensor
        assert not found and len(named) == 26
    return named


def _correlate(image, weight, bias):
    """Zero-padded HWIO cross-correlation, limiting the size of each patch matrix."""
    k, _, channels, outputs = weight.shape
    h, w, c = image.shape
    assert channels == c
    padded = np.pad(image, ((k // 2,) * 2, (k // 2,) * 2, (0, 0)))
    windows = np.lib.stride_tricks.sliding_window_view(padded, (k, k), axis=(0, 1))
    result = np.empty((h, w, outputs), np.float32)
    for start in range(0, h, 16):
        rows = windows[start : start + 16].transpose(0, 1, 3, 4, 2)
        patches = rows.reshape(-1, k * k * c)
        values = patches @ weight.reshape(-1, outputs) + bias
        result[start : start + 16] = values.reshape(-1, w, outputs)
    return result


def _pool(image):
    h, w, c = image.shape
    return image.reshape(h // 2, 2, w // 2, 2, c).max(axis=(1, 3))


def _bilinear(image):
    # For half-pixel centres and scale two, offsets alternate 1/4 left and right.
    for axis in (1, 0):
        values = np.moveaxis(image, axis, 0)
        doubled = np.empty((2 * len(values), *values.shape[1:]), np.float32)
        doubled[0], doubled[-1] = values[0], values[-1]
        doubled[1:-1:2] = 0.75 * values[:-1] + 0.25 * values[1:]
        doubled[2:-1:2] = 0.25 * values[:-1] + 0.75 * values[1:]
        image = np.moveaxis(doubled, 0, axis)
    return image


def reference(tensors, rgb):
    """The reviewed TensorFlow topology, evaluated directly in HWC order."""

    def conv(image, name):
        result = _correlate(image, tensors[name, "kernel"], tensors[name, "bias"])
        return np.maximum(result, 0, out=result)

    x = rgb.astype(np.float32) / 255
    a = conv(conv(x, "down0_0"), "down0_1")
    b = conv(conv(_pool(a), "down1_conv_0"), "down1_conv_1")
    c = conv(conv(_pool(b), "down2_conv_0"), "down2_conv_1")
    u = conv(_bilinear(c), "up0_conv_before_concat_0")
    u = conv(np.concatenate([u, b], axis=-1), "up0_conv_after_concat_0")
    u = conv(u, "up0_conv_after_concat_1")
    v = conv(_bilinear(u), "up1_conv_before_concat_0")
    v = conv(np.concatenate([v, a], axis=-1), "up1_conv_after_concat_0")
    v = conv(v, "up1_conv_after_concat_1")
    logits = _correlate(v, tensors["output", "kernel"], tensors["output", "bias"])
    assert np.isfinite(logits).all()
    return expit(logits[:, :, 0])
