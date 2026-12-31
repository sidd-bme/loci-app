"""One fixed scSplit export topology and contiguous numeric ranges for both releases.

Three U-Nets share the same block pattern, with sinusoidal conditioning only
on the two generators. No index, model description or serialized graph is read.
"""

from __future__ import annotations

import math

import numpy as np


def _shapes():
    """Float32 storages in numeric order, independently checked against both snapshots."""

    def conv(inputs, outputs, size=3):
        yield (outputs, inputs, size, size)
        yield (outputs,)

    def block(inputs, outputs):
        yield (inputs,)
        yield (inputs,)
        yield from conv(inputs, outputs)

    def residual(inputs, outputs, conditioned):
        if conditioned:
            yield (outputs, 16)
            yield (outputs,)
        yield from block(inputs, outputs)
        yield from block(outputs, outputs)
        if inputs != outputs:
            yield from conv(inputs, outputs, 1)

    # Three scalar training parameters precede the regressor.
    yield from ((), (), ())
    for conditioned in (False, True, True):
        if conditioned:
            yield from ((8,), (64, 16), (64,), (16, 64), (16,))
        yield from conv(1, 16)
        for width in (16, 32, 64, 128):
            yield from residual(max(width // 2, 16), width, conditioned)
            if width != 128:
                yield from conv(width, width)
        yield from residual(128, 128, conditioned)
        yield from ((128,), (128,), (384, 128, 1, 1))
        yield from conv(128, 128, 1)
        yield from residual(128, 128, conditioned)
        for width in (128, 64, 32, 16):
            yield from residual(min(width * 2, 128) + width, width, conditioned)
            yield from residual(width + max(width // 2, 16), width, conditioned)
            if width != 16:
                yield from conv(width, width)
        yield from block(16, 1)
        if not conditioned:
            yield from conv(1, 1, 7)


def _layout(start: int):
    # Both files store 542 uncompressed tensors, in lexical order by storage
    # number. Each payload begins 128 bytes after the previous one's final
    # 64-byte block boundary. The two layouts differ by 64 bytes throughout.
    shapes = tuple(_shapes())
    offsets = [0] * len(shapes)
    offset = start
    for index in sorted(range(len(shapes)), key=str):
        offsets[index] = offset
        offset += 128 + (math.prod(shapes[index]) * 4 // 64) * 64
    if len(shapes) != 542 or offset - start != 29_254_720:
        raise ValueError("Unexpected scSplit storage layout.")
    return tuple(zip(offsets, shapes, strict=True))


def _parameters(torch, model, content):
    # The public entry point authenticates the immutable buffer before this read.
    for offset, shape in _layout(model.start)[3:]:
        a = np.frombuffer(content, "<f4", math.prod(shape), offset).reshape(shape)
        if not np.isfinite(a).all():
            raise ValueError("Non-finite scSplit weights.")
        yield torch.from_numpy(a.copy())


def _attention(torch, x, qkv, check):
    # One head, all 4096 positions. Chunk only the queries, so each softmax
    # still sees every key. At most 256 × 4096 scores per matrix.
    q, k, v = qkv[0].flatten(1).chunk(3, dim=0)
    result = torch.empty_like(q)
    for start in range(0, q.shape[1], 256):
        check()
        span = slice(start, start + 256)
        scores = (q[:, span].T @ k) / math.sqrt(q.shape[0])
        result[:, span] = (scores.softmax(dim=1) @ v.T).T
    return result.reshape_as(x)


def _unet(torch, x, weights, rng, check, time=None):
    from .zoo_gel_network import _conv

    f = torch.nn.functional

    def pair():
        return next(weights), next(weights)

    def swish(y):
        return y * y.sigmoid()

    def block(y, *, dropout=False):
        check()
        y = swish(f.group_norm(y, 16, *pair()))
        if dropout:
            # The v0 test tensors retain dropout in the second block of
            # each residual. Draw on our own stream, never the global one.
            keep = 0.8 if time is None else 0.9
            mask = torch.empty_like(y).bernoulli_(keep, generator=rng)
            y.mul_(mask.div_(keep))
        return _conv(y, *pair())

    def residual(y, width):
        embed = f.linear(conditioning, *pair()) if conditioning is not None else None
        h = block(y)
        if embed is not None:
            h.add_(embed[:, :, None, None])
        h = block(h, dropout=True)
        if y.shape[1] != width:
            y = _conv(y, *pair())
        return h.add_(y)

    conditioning = None
    if time is not None:
        angle = (time * next(weights))[None]
        embedding = torch.cat((angle.sin(), angle.cos()), dim=1)
        conditioning = swish(f.linear(swish(f.linear(embedding, *pair())), *pair()))

    x = _conv(x, *pair())
    skips = [x]
    for width in (16, 32, 64, 128):
        x = residual(x, width)
        skips.append(x)
        if width < 128:
            x = _conv(x, *pair(), stride=2)
            skips.append(x)

    x = residual(x, 128)
    qkv = _conv(f.group_norm(x, 16, *pair()), next(weights))
    x.add_(_conv(_attention(torch, x, qkv, check), *pair()))
    x = residual(x, 128)
    for width in (128, 64, 32, 16):
        for _ in range(2):
            x = residual(torch.cat((x, skips.pop()), dim=1), width)
        if width > 16:
            check()
            x = _conv(f.interpolate(x, scale_factor=2, mode="nearest"), *pair())
    return block(x)


def _sample_stream(torch):
    # The publisher seeds before constructing the layers. Reproduce the
    # uniform draws consumed by every conv/linear weight and bias without
    # instantiating a module. The three QKV projections are bias-free.
    rng = torch.Generator(device="cpu").manual_seed(0)
    left = 7_281_557
    while left:
        count = min(left, 262144)
        torch.rand(count, dtype=torch.float32, device="cpu", generator=rng)
        left -= count
    return rng


def _times(torch, x, weights, rng, check):
    from itertools import islice

    regressor = tuple(islice(weights, 157))
    mask = torch.nn.functional.conv2d(x, next(weights), next(weights), padding=3).sigmoid()

    def ratio():
        # Same parameters, different dropout masks. The export does not
        # forward training scale augmentation to the regressor constructor.
        reg = _unet(torch, x, iter(regressor), rng, check)
        return reg.relu_().mul_(mask).sum() / mask.sum()

    times = (ratio().item(), (1 - ratio()).item())
    if not all(0 < t < 1 for t in times):
        raise ValueError("scSplit requires a resolvable two-component mixture.")
    return times


def _forward(torch, model, content, x, check):
    weights = _parameters(torch, model, content)
    rng = _sample_stream(torch)
    times = _times(torch, x, weights, rng, check)

    # Publisher inference starts each generator with N(0, (0.01 * time)^2).
    def draw():
        return torch.randn(x.shape, generator=rng, device="cpu", dtype=x.dtype)

    predictions = []
    for index, time in enumerate(times):
        check()
        scale = x.new_tensor(time) * 0.01
        noisy = x + draw() * scale
        result = _unet(torch, noisy, weights, rng, check, time)
        fraction = time / x.new_tensor([time])
        result = fraction * result + (1 - fraction) * noisy
        # For a single inverse step delta/time = 1. The terminal draw has
        # coefficient zero, but advances the stream before the second head.
        if not index:
            draw()
        predictions.append(result * model.output_sd[index] + model.output_mean[index])
    if next(weights, None) is not None:
        raise ValueError("Unexpected trailing scSplit parameters.")
    return tuple(predictions)
