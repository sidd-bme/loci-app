"""Independent NumPy check from the KAIR v1.0 grayscale blind DnCNN release.

Only exact, pinned raw numeric data are used. This script never executes
the upstream model, constructs objects from its metadata or imports PyTorch.
"""

from __future__ import annotations

import math
import re
import struct

import numpy as np
from zoo_restore_reference import verified

KAIR_URL = "https://github.com/cszn/KAIR/releases/download/v1.0/dncnn_gray_blind.pth"
KAIR_SHA256 = "cc2ac7fa2f248a7f7a3da414a848326634511ec8b5adb7799e857ed788067bfe"


def read_kair(root):
    data = verified(root / "dncnn_gray_blind.pth", 2_668_897, KAIR_SHA256)
    # Match literal names and IDs in the pinned header. No pickle interpreter.
    cursor = 4893
    names, order = data[:cursor].split(b"\x80\x02]q\0(")
    entries = re.findall(
        rb"(model\.\d+\.(?:weight|bias)).{0,128}?X\r\0\0\0(\d{13})", names, re.DOTALL
    )
    ids = re.findall(rb"X\r\0\0\0(\d{13})", order)
    # The 20 even-numbered modules are convolutions, interleaved with ReLU.
    shapes = {}
    for i in range(0, 40, 2):
        width = 1 if i == 38 else 64
        shapes[f"model.{i}.weight".encode()] = (width, 1 if i == 0 else 64, 3, 3)
        shapes[f"model.{i}.bias".encode()] = (width,)
    lookup = {storage: name for name, storage in entries}
    if (
        [k for k, _ in entries] != list(shapes)
        or len(set(ids)) != len(ids)
        or len(ids) != 40
        or set(ids) != set(lookup)
    ):
        raise ValueError("KAIR storage identities differ")
    arrays = {}
    for storage in ids:
        name = lookup[storage]
        count = math.prod(shapes[name])
        if struct.unpack_from("<Q", data, cursor)[0] != count:
            raise ValueError("KAIR array size mismatch")
        arrays[name] = np.frombuffer(data, "<f4", count, cursor + 8).reshape(shapes[name])
        cursor += 8 + count * 4
    if cursor != len(data):
        raise ValueError("Unexpected KAIR payload length")
    return [
        (arrays[f"model.{i}.weight".encode()], arrays[f"model.{i}.bias".encode()])
        for i in range(0, 40, 2)
    ]


def predict(layers, image, *, descriptor=True):
    """Recompute each output pixel in float64, with independent YXC patch products."""
    lo, hi = np.percentile(image.astype(float), (0, 100))
    if descriptor:
        source = ((image - lo) / (hi - lo + 1e-6)).astype("f4").astype(float)
    elif (lo, hi) == (0, 1):
        # Diagnostic only, for the already unit-range published tensor.
        source = image.astype(float)
    else:
        raise ValueError("The graph-only comparison needs the unit-range test tensor")
    values = source[..., None]
    for i, (kernel, bias) in enumerate(layers):
        padded = np.pad(values, ((1, 1), (1, 1), (0, 0)))
        windows = np.lib.stride_tricks.sliding_window_view(padded, (3, 3), axis=(0, 1))
        filters = kernel.astype(float).reshape(len(bias), -1).T
        values = np.empty((*image.shape, len(bias)), dtype=float)
        for y in range(0, image.shape[0], 8):
            strip = windows[y : y + 8].reshape(-1, filters.shape[0])
            result = strip @ filters + bias
            values[y : y + 8] = result.reshape(-1, image.shape[1], len(bias))
        if i < len(layers) - 1:
            np.maximum(values, 0, out=values)
    return lo + (hi - lo) * np.clip(source - values[..., 0], 0, 1)
