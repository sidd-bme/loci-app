"""Fixed GelGenie ResNet-18 U-Net. The two verified archives supply only numerical data.

No script, pickle metadata, dynamic architecture or executable object is loaded.
See docs/design/ZOO_GELS.md for the storage layout, dependency bounds and parity checks.
"""

from __future__ import annotations

import io
import math
import zipfile
from collections.abc import Callable

import numpy as np

_TILE = 1088
_HALO = 320
_STRIPE_ELEMENTS = 2**19


def _weights(archive: bytes, root: str):
    import torch

    with zipfile.ZipFile(io.BytesIO(archive)) as z:

        def tensor(index, *shape):
            record = z.getinfo(f"{root}/data/{index}")
            if (
                record.compress_type != zipfile.ZIP_STORED
                or record.file_size != math.prod(shape) * 4
            ):
                raise ValueError("Unexpected GelGenie float32 storage")
            a = np.frombuffer(z.read(record), dtype="<f4").reshape(shape)
            if not np.isfinite(a).all():
                raise ValueError("Nonfinite GelGenie parameters")
            return torch.from_numpy(a.copy())

        # Each block has convolution weights, BN scale, offset, mean, variance,
        # then an unused int64 training counter. Only read the first five records.
        blocks = []

        def block(inputs, outputs, kernel=3):
            offset = len(blocks) * 6
            conv = tensor(offset, outputs, inputs, kernel, kernel)
            bn = tuple(tensor(offset + i, outputs) for i in range(1, 5))
            blocks.append((conv, *bn))

        block(1, 64, 7)
        for channels in (64, 128, 256, 512):
            previous = 64 if channels == 64 else channels // 2
            block(previous, channels)
            block(channels, channels)
            if previous != channels:
                block(previous, channels, 1)  # Residual projection
            block(channels, channels)
            block(channels, channels)
        for inputs, outputs in ((768, 256), (384, 128), (192, 64), (128, 32), (32, 16)):
            block(inputs, outputs)
            block(outputs, outputs)
        return blocks, tensor(180, 2, 16, 3, 3), tensor(181, 2)


def _conv(x, weight, bias=None, stride=1):
    from torch.nn.functional import conv2d

    kernel = weight.shape[-1]
    if stride != 1 or kernel != 3 or x.numel() <= _STRIPE_ELEMENTS:
        return conv2d(x, weight, bias, stride=stride, padding=kernel // 2)

    # Bound CPU im2col scratch, especially at the last two decoder levels.
    # A stride-one 3x3 convolution needs exactly one adjacent row on each side.
    _, channels, height, width = x.shape
    out = x.new_empty((1, weight.shape[0], height, width))
    rows = max(1, _STRIPE_ELEMENTS // (channels * width))
    for start in range(0, height, rows):
        stop = min(start + rows, height)
        top = max(start - 1, 0)
        part = conv2d(x[:, :, top : stop + 1], weight, bias, padding=1)
        out[:, :, start:stop] = part[:, :, start - top : stop - top]
    return out


def _forward(x, weights, check):
    import torch
    from torch.nn import functional as F

    blocks, head, bias = weights

    def layer(index, values, stride=1):
        check()
        conv, scale, offset, mean, variance = blocks[index]
        y = _conv(values, conv, stride=stride)
        return F.batch_norm(y, mean, variance, scale, offset, training=False, eps=1e-5)

    def residual(index, values, project=False):
        y = layer(index, values, stride=2 if project else 1).relu_()
        y = layer(index + 1, y)
        skip = layer(index + 2, values, stride=2) if project else values
        return y.add_(skip).relu_()

    x = layer(0, x, stride=2).relu_()
    skips = [x]
    x = F.max_pool2d(x, 3, stride=2, padding=1)
    x = residual(3, residual(1, x))
    for index in (5, 10, 15):
        skips.append(x)
        x = residual(index + 3, residual(index, x, project=True))
    for index in (20, 22, 24, 26, 28):
        x = F.interpolate(x, scale_factor=2, mode="nearest")
        if skips:
            x = torch.cat((x, skips.pop()), dim=1)
        x = layer(index, x).relu_()
        x = layer(index + 1, x).relu_()
    check()
    return _conv(x, head, bias)[0].numpy()


def _spans(size: int):
    # Keep every tile aligned to the five stride-two operations. The deepest
    # dependency reaches at most 311 px left/up and 280 px right/down.
    start = 0
    while start < size:
        first = max(start - _HALO, 0)
        last = min(first + _TILE, size)
        stop = last if last == size else last - _HALO
        yield start, stop, first, last
        start = stop


def _infer(archive: bytes, root: str, image: np.ndarray, check: Callable[[], None]) -> np.ndarray:
    """Run after checkpoint verification and plane normalization in zoo_gel.predict."""
    import torch

    weights = _weights(archive, root)
    check()
    height, width = image.shape
    dy, dx = (-height) % 32, (-width) % 32
    top, left = dy // 2, dx // 2
    padded = np.pad(image, ((top, dy - top), (left, dx - left)))
    result = np.empty((2, *padded.shape), dtype=np.float32)
    for y, end_y, y0, y1 in _spans(padded.shape[0]):
        for x, end_x, x0, x1 in _spans(padded.shape[1]):
            tile = torch.from_numpy(padded[None, None, y0:y1, x0:x1])
            logits = _forward(tile, weights, check)
            check()
            if logits.shape != (2, y1 - y0, x1 - x0) or logits.dtype != np.float32:
                raise ValueError("Unexpected GelGenie output tile")
            result[:, y:end_y, x:end_x] = logits[:, y - y0 : end_y - y0, x - x0 : end_x - x0]
    return result[:, top : top + height, left : left + width]
