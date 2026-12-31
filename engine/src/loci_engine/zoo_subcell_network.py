"""Fixed SubCellSeg v1 residual DynUNet. Read numeric data only after the pin check."""

from __future__ import annotations

import math

import numpy as np

# Absolute offsets of uncompressed little-endian float32 storage. The offline
# verifier independently reads the named tensors and checks all 75 spans.
# Each encoder row has two kernels, two (scale, bias) pairs, then the
# projection kernel and its (scale, bias). Convolutions use OIzyx ordering.
_ENCODER = (
    (20608, 24192, 134912, 135168, 135424, 135680, 135936, 136192, 136448),
    (136704, 358016, 800512, 800896, 801280, 801664, 802048, 810368, 810752),
    (811136, 1696000, 3465600, 3466240, 3466880, 3467520, 3468160, 3501056, 3501696),
    (3502336, 7041408, 14119424, 14120576, 14121728, 14122880, 14124032, 14255232, 14256384),
    (14257536, 23105024, 34164352, 34165760, 34167168, 34168576, 34169984, 34497792, 34499200),
)
# Transpose kernel (IOzyx), two convolution kernels, two (scale, bias) pairs.
_DECODER = (
    (34500608, 37122176, 51278080, 58356096, 58357248, 58358400, 58359552),
    (58360704, 59409408, 62948480, 64718080, 64718720, 64719360, 64720000),
    (64720640, 64982912, 65867776, 66310272, 66310656, 66311040, 66311424),
    (66311808, 66377472, 66598784, 66709504, 66709760, 66710016, 66710272),
)
_HEAD = (66710528, 66710784)
_WIDTHS = (32, 64, 128, 256, 320)
_SLAB_ELEMENTS = 1 << 20


def _tensor(verified, offset, shape):
    import torch

    values = np.frombuffer(verified, dtype="<f4", count=math.prod(shape), offset=offset)
    if not np.isfinite(values).all():
        raise ValueError("Non-finite SubCellSeg weights")
    return torch.from_numpy(values.reshape(shape).copy())


def _conv3(x, weight, stride, check):
    """Cross-correlate with a 3³ kernel and one zero voxel on each face.

    Bound even a 27-fold CPU im2col expansion to 108 MiB per call. Coordinate
    the real neighbouring Z planes by output index, including at stride two.
    Do not split the instance normalization which follows this operation.
    """
    from torch.nn import functional as f

    _, channels, depth, height, width = x.shape
    nz, ny, nx = ((side + stride - 1) // stride for side in (depth, height, width))
    step = max(1, _SLAB_ELEMENTS // (channels * ny * nx))
    out = x.new_empty(1, weight.shape[0], nz, ny, nx)
    for start in range(0, nz, step):
        check()
        end = min(start + step, nz)
        lo, hi = stride * start - 1, stride * (end - 1) + 2
        slab = x[:, :, max(0, lo) : min(depth, hi)]
        if lo < 0 or hi > depth:
            slab = f.pad(slab, (0, 0, 0, 0, max(0, -lo), max(0, hi - depth)))
        out[:, :, start:end] = f.conv3d(slab, weight, stride=stride, padding=(0, 1, 1))
    return out


def forward(verified: bytes, x, check):
    """Run one N=1, C=1, ZYX=32×128×128 block and return logits."""
    import torch
    from torch.nn import functional as f

    def read(offset, *shape):
        return _tensor(verified, offset, shape)

    def norm(y, scale, bias):
        check()
        return f.instance_norm(
            y, weight=read(scale, y.shape[1]), bias=read(bias, y.shape[1]), eps=1e-5
        )

    def pair(y, width, stride, first, second, a, b, c, d):
        y = _conv3(y, read(first, width, y.shape[1], 3, 3, 3), stride, check)
        y = f.leaky_relu_(norm(y, a, b), negative_slope=0.01)
        y = _conv3(y, read(second, width, width, 3, 3, 3), 1, check)
        return norm(y, c, d)

    skips = []
    for index, (width, row) in enumerate(zip(_WIDTHS, _ENCODER, strict=True)):
        stride = 2 if index else 1
        y = pair(x, width, stride, *row[:6])
        residual = f.conv3d(x, read(row[6], width, x.shape[1], 1, 1, 1), stride=stride)
        y.add_(norm(residual, *row[7:]))
        del residual
        x = f.leaky_relu_(y, negative_slope=0.01)
        if index < len(_DECODER):
            skips.append(x)

    for width, row in zip(reversed(_WIDTHS[:-1]), _DECODER, strict=True):
        check()
        up = f.conv_transpose3d(x, read(row[0], x.shape[1], width, 2, 2, 2), stride=2)
        x = torch.cat((up, skips.pop()), dim=1)
        del up
        # Decoder blocks have no residual. The upsampled channels come first.
        x = f.leaky_relu_(pair(x, width, 1, *row[1:]), negative_slope=0.01)
    check()
    return f.conv3d(x, read(_HEAD[0], 1, 32, 1, 1, 1), read(_HEAD[1], 1))
