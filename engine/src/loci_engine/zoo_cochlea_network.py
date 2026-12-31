"""Fixed 3D U-Net from the CochleaNet descriptors, without a checkpoint loader."""

from __future__ import annotations

import math
import mmap

import numpy as np

# Absolute little-endian float32 spans in the four authenticated cell files,
# in storage order. The ribbon metadata is 64 bytes shorter. Its last kernel
# and bias have just one output. No archive contents or instructions are run.
# Each tuple is (kernel offset, bias offset), in OIzyx and O order respectively.
_LAYERS = (
    (9600, 13120),
    (13312, 123968),
    (124160, 345408),
    (345728, 788160),
    (788480, 1673280),
    (1673920, 3443520),
    (3444160, 6983232),
    (6984384, 14062400),
    (14063552, 28219456),
    (28221632, 56533312),
    (56535488, 70691392),
    (70692544, 77770560),
    (77771712, 81310784),
    (81311424, 83081024),
    (83081664, 83966528),
    (83966912, 84409408),
    (84409792, 84631104),
    (84631360, 84742080),
    (84742336, 85266752),
    (85267904, 85399104),
    (85399744, 85432640),
    (85433024, 85441344),
    (85441600, 85442112),
)
_WIDTHS = (32, 64, 128, 256)
_SCRATCH = 32 * 1024**2


def _layer(verified, ribbon, index, inputs, outputs):
    import torch

    def read(offset, *shape):
        a = np.frombuffer(verified, "<f4", math.prod(shape), offset).reshape(shape)
        if not np.isfinite(a).all():
            raise ValueError("Invalid CochleaNet weights")
        return torch.from_numpy(a.copy())

    weight, bias = _LAYERS[index]
    if ribbon:
        weight -= 64
        bias -= 320 if index == 22 else 64
    k = 3 if index < 18 else 1
    return read(weight, outputs, inputs, k, k, k), read(bias, outputs)


def _groups(x):
    # A single channel of the largest block is 16 MiB.
    return x.split(max(1, 2**22 // x[0, 0].numel()), dim=1)


def _buffer(channels, depth, height, width):
    """Release large scratch fields with their last tensor, outside the heap."""
    import torch

    shape = (1, channels, depth, height, width)
    storage = mmap.mmap(-1, 4 * math.prod(shape), access=mmap.ACCESS_WRITE)
    return torch.frombuffer(storage, dtype=torch.float32).view(shape)


def _pool(x, scale, check):
    from torch.nn import functional as f

    spatial = [n // s for n, s in zip(x.shape[2:], scale, strict=True)]
    y = _buffer(x.shape[1], *spatial)
    groups = _groups(x)
    for group, dst in zip(groups, y.split(groups[0].shape[1], dim=1), strict=True):
        check()
        dst.copy_(f.max_pool3d(group, scale))
    return y


def _project(x, sampler, scale, check):
    """Yield trilinear upsampling then the learned 1³ projection, in Z order."""
    from torch.nn import functional as f

    # One low-resolution context plane on each side covers both half-pixel
    # neighbours. The true front and back preserve PyTorch's edge extension.
    stride = scale[0]
    for z in range(x.shape[2]):
        check()
        lo = max(0, z - 1) if stride == 2 else z
        hi = z + stride
        up = f.interpolate(
            x[:, :, lo:hi], scale_factor=scale, mode="trilinear", align_corners=False
        )
        start = stride * (z - lo)
        projected = f.conv3d(up[:, :, start : start + stride], *sampler)
        del up
        yield projected


def _normalized_planes(x, sampler, scale, check):
    """Two passes avoid a full 512 MiB decoder projection plus its normalized copy."""
    import torch

    # The blocks have equal spatial size. Combine their population moments
    # in double, then apply the same ZYX statistics to every decoder plane.
    moments = []
    for block in _project(x, sampler, scale, check):
        variance, mean = torch.var_mean(block, dim=(2, 3, 4), correction=0, keepdim=True)
        moments.append((variance.double(), mean.double()))
    mean = sum(m for _, m in moments) / len(moments)
    variance = sum(v + (m - mean).square() for v, m in moments) / len(moments)
    inv = (variance + 1e-5).rsqrt().float()
    mean = mean.float()
    for block in _project(x, sampler, scale, check):
        yield from block.sub_(mean).mul_(inv).unbind(dim=2)


def _convolve(x, layer, check, planes=None):
    """InstanceNorm over full ZYX, zero-padded 3³ convolution, then ReLU.

    Reuse the input (or skip) as soon as its neighbours are in the three-plane
    window. Only the CPU convolution workspace is partitioned in Y. The true
    neighbours are copied across every internal stripe, including the first
    and last. Skip channels follow the normalized decoder channels.
    """
    from torch.nn import functional as f

    for group in _groups(x):
        check()
        group.copy_(f.instance_norm(group))
    kernel, bias = layer
    _, channels, depth, height, width = x.shape
    inputs = kernel.shape[1]
    out = x if channels == len(bias) else _buffer(len(bias), depth, height, width)
    window = x.new_zeros(1, inputs, 3, height, width)
    rows = max(1, _SCRATCH // (27 * inputs * width * x.element_size()))

    def fill(index, z):
        if planes is not None:
            window[:, :channels, index].copy_(next(planes))
        window[:, -channels:, index].copy_(x[:, :, z])

    fill(1, 0)
    for z in range(depth):
        if z + 1 < depth:
            fill(2, z + 1)
        else:
            window[:, :, 2].zero_()
        for y in range(0, height, rows):
            check()
            end = min(y + rows, height)
            slab = window[:, :, :, max(0, y - 1) : end + 1]
            if y == 0 or end == height:
                slab = f.pad(slab, (0, 0, int(y == 0), int(end == height)))
            out[:, :, z : z + 1, y:end] = f.conv3d(slab, kernel, bias, padding=(0, 0, 1)).relu_()
        window[:, :, 0].copy_(window[:, :, 1])
        window[:, :, 1].copy_(window[:, :, 2])
    return out


def forward(model, verified, x, check):
    """Use only the fixed architecture selected by the authenticated profile."""
    from torch.nn import functional as f

    def layer(index, inputs, outputs):
        check()
        return _layer(verified, len(model.outputs) == 1, index, inputs, outputs)

    def encode(i, field, width):
        field = _convolve(field, layer(2 * i, field.shape[1], width), check)
        return _convolve(field, layer(2 * i + 1, width, width), check)

    # A 64-plane skip alone costs 512 MiB. Recompute it from the private
    # standardized input after the smaller scales have been consumed.
    repeat = x.clone() if x.shape[2] == 64 else None
    skips = []
    scales = [(model.first_z_stride, 2, 2)] + [(2, 2, 2)] * 3
    for i, (width, scale) in enumerate(zip(_WIDTHS, scales, strict=True)):
        x = encode(i, x, width)
        if i or repeat is None:
            skips.append(x)
        x = _pool(x, scale, check)
    x = _convolve(x, layer(8, 256, 512), check)
    x = _convolve(x, layer(9, 512, 512), check)
    for i, width in enumerate(reversed(_WIDTHS)):
        planes = _normalized_planes(x, layer(18 + i, 2 * width, width), scales.pop(), check)
        skip = skips.pop() if skips else encode(0, repeat, width)
        x = _convolve(skip, layer(10 + 2 * i, 2 * width, width), check, planes)
        del planes, skip
        x = _convolve(x, layer(11 + 2 * i, width, width), check)
    return f.conv3d(x, *layer(22, 32, len(model.outputs)))
