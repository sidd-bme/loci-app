"""The fixed Nimbus V1 residual U-Net. Accept only the caller's verified bytes."""

from __future__ import annotations

import math

import numpy as np


def _layout() -> tuple[tuple[int, tuple[int, ...]], ...]:
    """Logical tensor shapes by V1 storage ID. No checkpoint metadata is parsed."""
    shapes = []

    def block(incoming, width):
        shapes.extend(((width, incoming, 1, 1), (width,)))
        for _ in range(2):
            # Kernel, bias, BN scale/bias/mean/variance, unused int64 batch count.
            shapes.extend([(width, width, 3, 3)] + [(width,)] * 5 + [()])

    for incoming, width in ((2, 64), (64, 128), (128, 256), (256, 512)):
        block(incoming, width)
    for width in (512, 256, 128, 64):
        shapes.extend(((2 * width, width, 2, 2), (width,)))
        block(2 * width, width)
    block(512, 1024)
    shapes.extend(((1, 64, 1, 1), (1,)))

    # The exact V1 archive stores data/0, data/1, data/10, data/100, ... .
    # Each payload starts on a 64-byte boundary. The descriptor, next local
    # header, name, alignment and any partial payload block together span
    # 192 bytes here (all payloads are 64-aligned sizes, or 4/8 bytes).
    offsets = [0] * len(shapes)
    offset = 23_104
    for index in sorted(range(len(shapes)), key=str):
        offsets[index] = offset
        shape = shapes[index]
        size = 4 * math.prod(shape) if shape else 8
        offset += (size // 64) * 64 + 192
    return tuple(zip(offsets, shapes, strict=True))


_TENSORS = _layout()
_STRIP_ELEMENTS = 1 << 20


def _tensor(verified: bytes, index: int):
    import torch

    offset, shape = _TENSORS[index]
    if not shape:
        raise ValueError("Nimbus training counters cannot be used for inference")
    values = np.frombuffer(verified, "<f4", count=math.prod(shape), offset=offset)
    if len(shape) == 4:
        # Last two logical axes come first in storage. The first logical
        # channel index varies fastest, also for transposed convolutions.
        a, b, h, w = shape
        values = values.reshape(h, w, b, a).transpose(3, 2, 0, 1)
    return torch.from_numpy(values.copy(order="C"))


def _reflect_conv(x, kernel, bias, check):
    """Keep a CPU 3x3 im2col buffer under 37 MiB even on the largest field."""
    from torch.nn import functional as f

    _, channels, height, width = x.shape
    step = _STRIP_ELEMENTS // (channels * width)
    padded = f.pad(x, (1, 1, 1, 1), mode="reflect")
    result = x.new_empty(x.shape)
    for start in range(0, height, step):
        check()
        stop = min(start + step, height)
        # Interior strip boundaries use actual neighbouring rows.
        result[:, :, start:stop] = f.conv2d(padded[:, :, start : stop + 2], kernel, bias)
    return result


def forward(verified: bytes, x, check):
    """One N=1, C=2 CPU float32 view, with both spatial sizes divisible by 16."""
    import torch
    from torch.nn import functional as f

    def read(index):
        return _tensor(verified, index)

    def residual(image, start):
        check()
        skip = f.conv2d(image, read(start), read(start + 1))
        y = skip
        for layer in (start + 2, start + 9):
            y = _reflect_conv(y, read(layer), read(layer + 1), check)
            y = f.batch_norm(
                y,
                running_mean=read(layer + 4),
                running_var=read(layer + 5),
                weight=read(layer + 2),
                bias=read(layer + 3),
                training=False,
                eps=1e-5,
            )
            y.relu_()
        return y.add_(skip)

    skips = []
    for start in (0, 16, 32, 48):
        x = residual(x, start)
        skips.append(x)
        x = f.max_pool2d(x, 2)
    x = residual(x, 136)
    for start in (64, 82, 100, 118):
        check()
        x = f.conv_transpose2d(x, read(start), read(start + 1), stride=2).relu_()
        x = torch.cat((skips.pop(), x), dim=1)
        x = residual(x, start + 2)
    check()
    return torch.sigmoid(f.conv2d(x, read(152), read(153)))
