"""Fixed float32 NAFNet-GAN generator and storage layout for four BioImage.IO v0 files.

The numerical reader never opens an archive or interprets its metadata. The
independent reference tests compare these byte ranges with each ZIP directory.
"""

from __future__ import annotations

import hashlib
import math

import numpy as np

_WIDTHS = (16, 32, 64, 128)
_DEPTHS = (2, 2, 4, 8)
_MIDDLE = 12
_DECODER = 2


def _conv(name, out_channels, in_channels, kernel=1):
    yield f"{name}.weight", (out_channels, in_channels, kernel, kernel)
    yield f"{name}.bias", (out_channels,)


def _blocks(name, width, count):
    for i in range(count):
        prefix = f"{name}.{i}."
        for scale in ("beta", "gamma"):
            yield prefix + scale, (1, width, 1, 1)
        yield from _conv(prefix + "conv1", 2 * width, width)
        yield from _conv(prefix + "conv2", 2 * width, 1, 3)
        yield from _conv(prefix + "conv3", width, width)
        yield from _conv(prefix + "sca.1", width, width)
        yield from _conv(prefix + "conv4", 2 * width, width)
        yield from _conv(prefix + "conv5", width, width)
        for norm in ("norm1", "norm2"):
            yield prefix + norm + ".weight", (width,)
            yield prefix + norm + ".bias", (width,)


def _layout():
    """Storage order is module registration order, distinct from execution order."""
    yield from _conv("intro", 16, 1, 3)
    yield from _conv("ending", 1, 16, 3)
    for i, (width, depth) in enumerate(zip(_WIDTHS, _DEPTHS, strict=True)):
        yield from _blocks(f"encoder{i}", width, depth)
    for i, width in enumerate(_WIDTHS):
        yield from _conv(f"down{i}", 2 * width, width, 2)
    yield from _blocks("middle", 256, _MIDDLE)
    for i, width in enumerate(reversed(_WIDTHS)):
        yield f"up{i}.0.weight", (4 * width, 2 * width, 1, 1)
    for i, width in enumerate(reversed(_WIDTHS)):
        yield from _blocks(f"decoder{i}", width, _DECODER)


def read_state(model, checkpoint: bytes) -> dict[str, np.ndarray]:
    if (
        type(checkpoint) is not bytes
        or len(checkpoint) != model.bytes
        or hashlib.sha256(checkpoint).hexdigest() != model.sha256
    ):
        raise ValueError("NAFNet-GAN weights failed exact size or SHA-256 verification")
    # In these four files only, data/0 begins at byte 64. Each next payload
    # starts 128 bytes beyond the last 64-byte boundary at or before the end
    # of the previous one (124 bytes of gap after the scalar ending.bias).
    offset = 64
    state = {}
    for name, shape in _layout():
        count = math.prod(shape)
        values = np.frombuffer(checkpoint, dtype="<f4", count=count, offset=offset)
        if not np.isfinite(values).all():
            raise ValueError("Invalid NAFNet-GAN tensor values")
        state[name] = values.reshape(shape).copy()
        offset = (offset + values.nbytes) // 64 * 64 + 128
    if len(state) != 664 or offset != 29_570_432:
        raise ValueError("Unexpected NAFNet-GAN storage layout")
    return state


def forward(torch, state, image, check):
    """One full BCYX field, including the publisher's raw intensity wrapper."""
    f = torch.nn.functional

    def conv(x, name, *, padding=0, stride=1, groups=1, bias=True):
        return f.conv2d(
            x,
            state[name + ".weight"],
            state[name + ".bias"] if bias else None,
            padding=padding,
            stride=stride,
            groups=groups,
        )

    def norm(x, name):
        centered = x - x.mean(dim=1, keepdim=True)
        variance = centered.square().mean(dim=1, keepdim=True)
        scaled = centered / torch.sqrt(variance + 1e-6)
        weight = state[name + ".weight"].view(1, -1, 1, 1)
        bias = state[name + ".bias"].view(1, -1, 1, 1)
        return weight * scaled + bias

    def gate(x):
        left, right = x.chunk(2, dim=1)
        return left * right

    def blocks(x, name, depth):
        for i in range(depth):
            check()
            key = f"{name}.{i}."
            hidden = conv(norm(x, key + "norm1"), key + "conv1")
            hidden = gate(conv(hidden, key + "conv2", padding=1, groups=hidden.shape[1]))
            attention = conv(f.adaptive_avg_pool2d(hidden, 1), key + "sca.1")
            x = x + conv(hidden * attention, key + "conv3") * state[key + "beta"]
            hidden = gate(conv(norm(x, key + "norm2"), key + "conv4"))
            x = x + conv(hidden, key + "conv5") * state[key + "gamma"]
        return x

    low = image.amin()
    span = image.amax() - low
    normalized = (image - low) / span.clamp_min(1e-6)
    # The RDF restricts both axes to multiples of 16. Padding is then a no-op.
    x = conv(normalized, "intro", padding=1)
    skips = []
    for i, depth in enumerate(_DEPTHS):
        x = blocks(x, f"encoder{i}", depth)
        skips.append(x)
        x = conv(x, f"down{i}", stride=2)
    x = blocks(x, "middle", _MIDDLE)
    for i, skip in enumerate(reversed(skips)):
        x = f.pixel_shuffle(conv(x, f"up{i}.0", bias=False), 2)
        x = blocks(x + skip, f"decoder{i}", _DECODER)
    residual = conv(x, "ending", padding=1) + normalized
    if not torch.isfinite(residual).all().item():
        raise ValueError("Non-finite NAFNet-GAN prediction before clipping")
    return residual.clamp(0.0, 1.0) * span + low
