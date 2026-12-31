"""Independent offline arithmetic for the rat BF export, without a graph interpreter.

Use only the exact publisher file. Locate tensors by serialized name and shape,
independently of the engine's offsets. Use YXC NumPy matrix products and SciPy
interpolation for the complete field. See docs/design/ZOO_MYELIN.md for replay.
"""

import hashlib
import math

import numpy as np
from numpy.lib.stride_tricks import sliding_window_view
from scipy.ndimage import zoom
from scipy.special import expit

SHA256 = "4bbffb3500575b36b272825ba66f53c591ae71b265f854bf2d106de14984e8a5"


def _varint(value):
    # Encode a known positive size. Never decode a length from the file.
    result = bytearray()
    while value >= 128:
        result.append(128 | (value & 127))
        value >>= 7
    result.append(value)
    return bytes(result)


def _specs():
    groups = []
    previous = 1
    for i, width in enumerate((64, 128, 256, 512)):
        groups.append((f"encoder.down_path.{3 * i}", previous, width))
        previous = width
    groups.append(("encoder.conv_bottom", 512, 512))
    for i, width in enumerate((512, 256, 128, 64)):
        groups.append((f"decoder.up_path.{2 * i}.downconv", previous + width, width))
        previous = width
    for name, inputs, outputs in groups:
        for j in (1, 2):
            yield f"{name}.conv{j}", inputs, outputs
            inputs = outputs
    yield "decoder.last_conv", 64, 3


def named_arrays(content):
    if (
        type(content) is not bytes
        or len(content) != 78_425_560
        or hashlib.sha256(content).hexdigest() != SHA256
    ):
        raise ValueError("Expected the pinned rat BF export")
    specs = {}
    for name, inputs, outputs in _specs():
        specs[name + ".weight"] = (outputs, inputs, 3, 3)
        specs[name + ".bias"] = (outputs,)
        if outputs != 3:
            for key in ("weight", "bias", "running_mean", "running_var"):
                specs[name + "_bn." + key] = (outputs,)

    values, offsets = {}, {}
    end = 0
    for name, shape in sorted(specs.items()):
        # TensorProto dims, FLOAT, name and raw_data length. The 110 inline
        # initializers in this snapshot are in lexicographic order.
        count = math.prod(shape)
        prefix = b"".join(b"\x08" + _varint(n) for n in shape)
        prefix += b"\x10\x01\x42" + _varint(len(name)) + name.encode("ascii")
        prefix += b"\x4a" + _varint(4 * count)
        offset = content.index(prefix, end) + len(prefix)
        end = offset + count * 4
        offsets[name] = offset
        values[name] = np.frombuffer(content, "<f4", count, offset).reshape(shape)
    layout = []
    for name, inputs, outputs in _specs():
        row = [inputs, outputs, offsets[name + ".weight"], offsets[name + ".bias"]]
        if outputs != 3:
            for key in ("weight", "bias", "running_mean", "running_var"):
                row.append(offsets[name + "_bn." + key])
        layout.append(tuple(row))
    return values, tuple(layout)


def _linear(x, weights, bias):
    height, width, channels = x.shape
    result = np.empty((height, width, bias.size), dtype=np.float32)
    kernel = np.ascontiguousarray(weights.reshape(bias.size, -1).T)
    padded = np.pad(x, ((1, 1), (1, 1), (0, 0)))
    patches = sliding_window_view(padded, (3, 3), axis=(0, 1))
    rows = max(1, 2**20 // (9 * width * channels))
    for y in range(0, height, rows):
        # Each row of the product contains a flattened CYX neighborhood.
        block = patches[y : y + rows].reshape(-1, kernel.shape[0])
        result[y : y + rows] = (block @ kernel).reshape(-1, width, bias.size)
    result += bias
    return result


def reference(raw, values):
    def pair(x, prefix):
        for i in (1, 2):
            name = prefix + ".conv" + str(i)
            x = _linear(x, values[name + ".weight"], values[name + ".bias"])
            np.maximum(x, 0, out=x)
            norm = name + "_bn."
            x -= values[norm + "running_mean"]
            x /= np.sqrt(values[norm + "running_var"] + np.float32(1e-5))
            x *= values[norm + "weight"]
            x += values[norm + "bias"]
        return x

    field = raw.astype(np.float32, order="C")
    x = ((field - np.mean(field)) / np.std(field, ddof=0))[..., None]
    skips = []
    for i in (0, 3, 6, 9):
        x = pair(x, f"encoder.down_path.{i}")
        skips.append(x)
        h, w, c = x.shape
        x = x.reshape(h // 2, 2, w // 2, 2, c).max(axis=(1, 3))
    x = pair(x, "encoder.conv_bottom")
    for i in (0, 2, 4, 6):
        x = zoom(x, (2, 2, 1), order=1, prefilter=False, grid_mode=False)
        x = np.concatenate((x, skips.pop()), axis=2)
        x = pair(x, f"decoder.up_path.{i}.downconv")
    logits = _linear(x, values["decoder.last_conv.weight"], values["decoder.last_conv.bias"])
    output = expit(logits)
    return {"axon": output[..., 1].copy(), "myelin": output[..., 2].copy()}
