"""Independent NumPy SubCellSeg reference using named tensors in the v1 archive.

The only pickle operation is disassembly of pinned metadata. There is no VM,
object construction from opcodes, Torch loader or imported model code.
"""

from __future__ import annotations

import hashlib
import io
import math
import pickletools
from itertools import product
from zipfile import ZIP_STORED, ZipFile

import numpy as np
from scipy.special import expit

SIZE = 66_716_405
SHA256 = "858689a3c2fcdf84422c5b375011ad2d822bd8fc556e2ebe48b49603fef89300"


def named_tensors(data):
    """Read the 75 canonical storages. Ignore the 73 duplicate skip-layer names."""
    if type(data) is not bytes or len(data) != SIZE or hashlib.sha256(data).hexdigest() != SHA256:
        raise ValueError("Unexpected SubCellSeg release")
    params = {}
    with ZipFile(io.BytesIO(data)) as archive:
        if archive.read("megaseg_v1/byteorder") != b"little" or len(archive.infolist()) != 81:
            raise ValueError("Unexpected storage layout")
        ops = list(pickletools.genops(archive.read("megaseg_v1/data.pkl")))
        names = [
            i
            for i, (op, arg, _) in enumerate(ops)
            if op.name == "BINUNICODE" and arg.startswith("backbone.")
        ]
        if len(names) != 148 or not all(
            ops[i][1].startswith("backbone.skip_layers.") for i in names[75:]
        ):
            raise ValueError("Unexpected SubCellSeg layer list")
        for index, start in enumerate(names[:75]):
            key = ops[start][1].removeprefix("backbone.")
            group = ops[start + 1 : names[index + 1]]
            ids = [s for op, s, _ in group if op.name == "BINUNICODE" and s.isdecimal()]
            integers = [n for op, n, _ in group if op.name.startswith("BININT")]
            count, offset, *layout = integers
            shape = tuple(layout[: len(layout) // 2])
            block = archive.getinfo(f"megaseg_v1/data/{index}")
            if (
                ids != [str(index)]
                or key in params
                or offset != 0
                or len(shape) not in (1, 5)
                or count != math.prod(shape)
                or layout[len(shape) :] != [math.prod(shape[i + 1 :]) for i in range(len(shape))]
                or block.compress_type != ZIP_STORED
                or block.file_size != count * 4
            ):
                raise ValueError(f"Unexpected storage for {key}")
            params[key] = np.frombuffer(archive.read(block), "<f4").reshape(shape)
    return params


def audit_offsets(data, params):
    """Cross-check the native reader separately from the numerical reference."""
    from loci_engine import zoo_subcell_network as graph

    offsets = [n for row in (*graph._ENCODER, *graph._DECODER, graph._HEAD) for n in row]
    for offset, (name, actual) in zip(offsets, params.items(), strict=True):
        expected = graph._tensor(data, offset, actual.shape).numpy()
        np.testing.assert_array_equal(expected, actual, err_msg=name)


def _filter(x, kernel, stride):
    """Channel-last correlation as a sum over shifts, with no Torch operations."""
    output, channels, k, _, _ = kernel.shape
    assert x.shape[-1] == channels and kernel.shape[2:] == (k, k, k)
    if k == 1:
        return x[::stride, ::stride, ::stride] @ kernel[:, :, 0, 0, 0].T.copy()
    shape = tuple((n + stride - 1) // stride for n in x.shape[:3])
    data = np.pad(x, ((1, 1), (1, 1), (1, 1), (0, 0)))
    result = np.zeros((*shape, output), np.float32)
    for z, y, col in product(range(k), repeat=3):
        cells = data[
            z : z + x.shape[0] : stride,
            y : y + x.shape[1] : stride,
            col : col + x.shape[2] : stride,
        ]
        matrix = kernel[:, :, z, y, col].T.copy()
        for start in range(0, shape[0], 4):
            result[start : start + 4] += cells[start : start + 4] @ matrix
    return result


def _expand(x, kernel):
    """Stride equals kernel size. Each source position contributes to its own 2³ cube."""
    out = np.empty((*[2 * n for n in x.shape[:3]], kernel.shape[1]), np.float32)
    for z, y, col in product(range(2), repeat=3):
        out[z::2, y::2, col::2] = x @ kernel[:, :, z, y, col].copy()
    return out


def reference(raw, params):
    """Apply the released architecture independently, accumulating moments in float64."""
    remaining = params.copy()

    def layer(x, prefix, index, stride=1):
        kernel = remaining.pop(f"{prefix}.conv{index}.conv.weight")
        y = _filter(x, kernel, stride)
        y -= y.mean(axis=(0, 1, 2), dtype=np.float64)
        variance = np.einsum("zyxc,zyxc->c", y, y, dtype=np.float64) / math.prod(y.shape[:3])
        y *= remaining.pop(f"{prefix}.norm{index}.weight") / np.sqrt(variance + 1e-5)
        y += remaining.pop(f"{prefix}.norm{index}.bias")
        return y

    def activate(x):
        np.multiply(x, np.float32(0.01), where=x < 0, out=x)
        return x

    x = raw.astype(np.float64)
    x = ((x - x.mean()) / x.std()).astype(np.float32)[..., None]
    path = ["input_block", "downsamples.0", "downsamples.1", "downsamples.2", "bottleneck"]
    skips = []
    for i, block in enumerate(path):
        step = 1 if not i else 2
        skip = layer(x, block, 3, step)
        branch = activate(layer(x, block, 1, step))
        skip += layer(branch, block, 2)
        x = activate(skip)
        if i < 4:
            skips.append(x)
        del branch, skip
    for i in range(4):
        key = f"upsamples.{i}"
        up = _expand(x, remaining.pop(key + ".transp_conv.conv.weight"))
        pair = np.concatenate((up, skips.pop()), axis=-1)
        del up
        x = activate(layer(pair, key + ".conv_block", 1))
        del pair
        x = activate(layer(x, key + ".conv_block", 2))
    logits = _filter(x, remaining.pop("output_block.conv.conv.weight"), 1)
    logits += remaining.pop("output_block.conv.conv.bias")
    if remaining:
        raise ValueError("Unused SubCellSeg parameters")
    return expit(logits[..., 0])
