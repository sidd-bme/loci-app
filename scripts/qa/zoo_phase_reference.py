"""Independent channels-last float64 reference for discreet-rooster v0.

Check the named HDF5 tensors against every fixed range. No model configuration
or downloaded code is executed. This module is only for the offline replay.
"""

import hashlib
import io

import h5py
import numpy as np
from loci_engine import zoo_phase as phase
from scipy.special import expit

CONFIG_SHA256 = "55c4769a3c2583c756488889d901be92978bb9b09082acc778702adef35830c0"


def verified_tensors(checkpoint):
    state = phase._weights(checkpoint, lambda: None)  # Pins the bytes before HDF5 parsing.
    tensors = {}
    with h5py.File(io.BytesIO(checkpoint), "r") as h5:
        assert h5.attrs["backend"] == "tensorflow"
        assert h5.attrs["keras_version"] == "2.2.4-tf"
        assert hashlib.sha256(h5.attrs["model_config"].encode()).hexdigest() == CONFIG_SHA256
        weights = h5["model_weights"]
        paths = set()

        def collect(name, item):
            if isinstance(item, h5py.Dataset):
                paths.add(name)

        weights.visititems(collect)
        for i, _, _, _, kernel, bias in phase._LAYERS:
            layer = f"conv2d_transpose_{i}" if i in (21, 22, 23) else f"conv2d_{i}"
            for name, offset, block in (
                ("kernel", kernel, state[i][0].transpose(2, 3, 1, 0)),
                ("bias", bias, state[i][1]),
            ):
                path = f"{layer}/{layer}/{name}:0"
                paths.remove(path)
                ds = weights[path]
                assert ds.dtype.str == "<f4" and ds.chunks is None and ds.id.get_offset() == offset
                array = ds[...]
                np.testing.assert_array_equal(array, block, strict=True)
                tensors[i, name] = array.astype(np.float64)
        assert not paths and len(tensors) == 36
    return tensors


def _conv(image, kernel, bias):
    """Zero-padded cross-correlation by channels-last patches in short strips."""
    height, width, channels = image.shape
    k, _, _, outputs = kernel.shape
    assert kernel.shape == (k, k, channels, outputs)
    padded = np.pad(image, ((k // 2,) * 2, (k // 2,) * 2, (0, 0)))
    windows = np.lib.stride_tricks.sliding_window_view(padded, (k, k), axis=(0, 1))
    result = np.empty((height, width, outputs), np.float64)
    for row in range(0, height, 12):
        strip = windows[row : row + 12].transpose(0, 1, 3, 4, 2)
        values = strip.reshape(-1, k * k * channels) @ kernel.reshape(-1, outputs)
        result[row : row + 12] = values.reshape(-1, width, outputs) + bias
    return result


def _pool(x):
    h, w, c = x.shape
    return x.reshape(h // 2, 2, w // 2, 2, c).mean(axis=(1, 3))


def _expand(x, kernel, bias):
    # Stride and support are both two. Each input supplies a disjoint 2 × 2 block.
    h, w, c = x.shape
    assert kernel.shape == (2, 2, len(bias), c)
    expanded = np.empty((2 * h, 2 * w, len(bias)), np.float64)
    for dy, dx in np.ndindex(2, 2):
        expanded[dy::2, dx::2] = x @ kernel[dy, dx].T + bias
    return expanded


def reference(tensors, raw):
    """Explicit topology from the authors' notebook and the audited graph."""

    def conv(x, i):
        y = _conv(x, tensors[i, "kernel"], tensors[i, "bias"])
        np.expm1(y, out=y, where=y < 0)  # ELU, alpha=1.
        return y

    def up(x, i, skip):
        y = _expand(x, tensors[i, "kernel"], tensors[i, "bias"])
        return np.concatenate((y, skip), axis=-1)

    lo, hi = np.percentile(raw, [0, 100])
    field = (raw[..., None].astype(np.float64) - lo) / (hi - lo + 1e-6)
    a = conv(conv(field, 105), 106)
    b = conv(conv(_pool(a), 107), 108)
    c = conv(conv(_pool(b), 109), 110)
    d = conv(conv(_pool(c), 111), 112)
    e = conv(conv(up(d, 21, c), 113), 114)
    f = conv(conv(up(e, 22, b), 115), 116)
    g = conv(conv(up(f, 23, a), 117), 118)
    logits = _conv(g, tensors[119, "kernel"], tensors[119, "bias"])
    assert np.isfinite(logits).all()
    return expit(logits[..., 0])
