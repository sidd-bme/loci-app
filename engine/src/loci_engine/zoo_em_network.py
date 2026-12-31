"""Bounded inference for the pinned EM U-Nets. No archive or object deserializer."""

from __future__ import annotations

import math
import mmap

import numpy as np

# Byte offsets of contiguous little-endian (weight, bias) pairs in weights.pt.
# In module order: 8 encoder, 2 base, 8 decoder, 4 upsampler, 1 output.
# scripts/qa/zoo_em.py independently checks these against named ZIP storages.
_OFFSETS = {
    "shivering-raccoon": (
        (9_152, 11_520),
        (73_164_608, 109_889_152),
        (113_548_480, 114_009_408),
        (114_009_984, 114_599_872),
        (114_600_448, 115_780_160),
        (11_904, 2_371_328),
        (2_372_480, 7_091_200),
        (7_093_376, 16_530_688),
        (16_532_864, 35_407_360),
        (35_411_584, 73_160_448),
        (73_312_192, 92_186_688),
        (92_188_864, 101_626_176),
        (101_628_352, 106_347_072),
        (106_348_224, 108_707_648),
        (108_708_800, 109_888_576),
        (109_889_536, 110_479_488),
        (110_480_128, 110_775_168),
        (110_775_552, 110_923_136),
        (110_923_520, 113_020_800),
        (113_022_976, 113_547_392),
        (113_843_520, 113_974_720),
        (113_975_360, 114_008_256),
        (114_008_640, 114_009_280),
    ),
    "kind-seashell": (
        (9_216, 16_192),
        (219_445_632, 329_603_264),
        (335_326_976, 336_377_728),
        (336_378_304, 338_147_840),
        (338_148_416, 341_687_424),
        (16_576, 7_094_592),
        (7_095_744, 21_251_648),
        (21_253_824, 49_565_504),
        (49_567_680, 106_190_912),
        (106_195_136, 219_441_472),
        (219_888_128, 276_511_360),
        (276_513_536, 304_825_216),
        (304_827_392, 318_983_296),
        (318_984_448, 326_062_464),
        (326_063_616, 329_602_688),
        (329_603_648, 331_373_248),
        (331_373_888, 332_258_752),
        (332_259_136, 332_701_632),
        (332_702_016, 334_799_296),
        (334_801_472, 335_325_888),
        (336_211_840, 336_343_040),
        (336_343_680, 336_376_576),
        (336_376_960, 336_377_600),
    ),
    "willing-hedgehog": (
        (18_293_440, 62_213_184),
        (17_740_224, 62_213_440),
        (62_214_720, 18_297_024),
        (17_850_944, 62_213_696),
        (20_067_008, 62_214_080),
        (18_297_408, 50_060_352),
        (9_792, 20_952_512),
        (55_132_736, 54_596_928),
        (3_548_864, 17_704_768),
        (21_617_472, 62_211_008),
        (62_436_032, 76_591_936),
        (76_593_088, 83_671_104),
        (51_057_856, 83_672_512),
        (83_673_152, 51_057_216),
        (50_061_376, 50_060_992),
        (21_174_976, 54_606_400),
        (20_953_664, 50_946_240),
        (50_946_496, 55_132_352),
        (54_606_784, 55_131_200),
        (49_929_152, 20_951_872),
        (17_706_944, 17_739_840),
        (54_598_080, 62_210_752),
        (83_672_256, 55_132_608),
    ),
    "organized-badger": (
        (12_989_376, 7_531_840),
        (41_307_328, 41_420_352),
        (41_420_608, 9_792),
        (10_176, 8_564_288),
        (8_564_672, 14_762_944),
        (14_763_584, 9_449_536),
        (9_450_176, 41_418_048),
        (30_689_088, 41_419_200),
        (71_282_624, 85_438_528),
        (42_970_944, 85_440_704),
        (16_533_184, 7_530_688),
        (452_672, 37_767_104),
        (37_768_256, 41_641_920),
        (12_993_344, 41_642_560),
        (41_643_200, 42_970_560),
        (42_528_064, 7_532_096),
        (7_643_200, 8_553_664),
        (7_532_480, 7_864_512),
        (7_864_768, 8_553_920),
        (8_389_184, 8_555_072),
        (8_520_384, 8_553_280),
        (8_555_712, 8_564_032),
        (12_992_960, 12_989_248),
    ),
}


def _workspace(*shape):
    """Return large float32 buffers to the OS when the last view goes away."""
    import torch

    # Anonymous memory only. The heap allocator may otherwise retain a whole
    # 512 MiB skip across the bottleneck even after we drop its last reference.
    return torch.frombuffer(mmap.mmap(-1, math.prod(shape) * 4), dtype=torch.float32).view(shape)


def _params(model, verified, layer):
    """Read just one convolution at a time from the already verified immutable bytes."""
    import torch

    def read(offset, shape):
        values = np.frombuffer(verified, "<f4", math.prod(shape), offset)
        if not np.isfinite(values).all():
            raise ValueError("Non-finite EM model parameters")
        if values.nbytes < 8 << 20:
            return torch.from_numpy(values.reshape(shape).copy())
        param = _workspace(*shape)
        np.copyto(param.numpy(), values.reshape(shape))
        return param

    width = model.width
    if layer < 10:
        out = width << (layer // 2)
        channels = 1 if layer == 0 else out if layer % 2 else out // 2
    elif layer < 18:
        out = width << ((17 - layer) // 2)
        channels = out if layer % 2 else 2 * out
    elif layer < 22:
        out = width << (21 - layer)
        channels = 2 * out
    else:
        channels, out = width, len(model.outputs)
    kernel = (3 if layer < 18 else 1,) * len(model.shape)
    weight, bias = _OFFSETS[model.artifact_id][layer]
    return read(weight, (out, channels, *kernel)), read(bias, (out,))


def _groups(x, spatial_elements):
    # Instance norms and max pools are independent across channels.
    return x.split(max(1, (1 << 20) // spatial_elements), dim=1)


def _normalize(x, check):
    from torch.nn import functional as f

    for group in _groups(x, math.prod(x.shape[2:])):
        check()
        group.copy_(f.instance_norm(group, eps=1e-5))


def _pool(x, scale, check):
    from torch.nn import functional as f

    pool = f.max_pool2d if x.ndim == 4 else f.max_pool3d
    spatial = tuple(n // s for n, s in zip(x.shape[2:], scale, strict=True))
    out = _workspace(1, x.shape[1], *spatial)
    for group, dest in zip(
        _groups(x, math.prod(spatial)), _groups(out, math.prod(spatial)), strict=True
    ):
        check()
        dest.copy_(pool(group, scale))
    return out


def _interpolate(x, scale):
    from torch.nn import functional as f

    mode = "bilinear" if x.ndim == 4 else "trilinear"
    return f.interpolate(x, scale_factor=scale, mode=mode, align_corners=False)


def _upsampler(low, scale, check):
    """Get global instance statistics before streaming normalized decoder strips."""
    import torch

    axes = tuple(range(2, low.ndim))
    means, variances = [], []
    for group in _groups(low, math.prod(low.shape[2:]) * math.prod(scale)):
        check()
        var, mean = torch.var_mean(_interpolate(group, scale), axes, correction=0, keepdim=True)
        means.append(mean)
        variances.append(var)
    mean = torch.cat(means, dim=1)
    inv_std = torch.rsqrt(torch.cat(variances, dim=1) + 1e-5)

    def strip(first, last):
        # Y doubles at every level. Keep one real coarse row on each side
        # so that interpolation clamps only at the outer image boundary.
        start = max(0, first // 2 - 1)
        stop = (last + 1) // 2 + 1
        expanded = _interpolate(low[..., start:stop, :], scale)
        return expanded[..., first - 2 * start : last - 2 * start, :].sub_(mean).mul_(inv_std)

    return strip


# Bound 3-D im2col to 27 MiB. The Y strip also bounds decoder concatenation
# and the deferred output. Keep the true one-sample Y and Z halos.
_COLUMN_ELEMENTS = 1 << 18


def _conv_strip(strip, weight, bias, check):
    from torch.nn import functional as f

    if strip.ndim == 4:
        return f.conv2d(strip, weight, bias, padding=(0, 1))
    _, channels, depth, rows, width = strip.shape
    step = max(1, _COLUMN_ELEMENTS // (channels * (rows - 2) * width))
    if step >= depth:
        return f.conv3d(strip, weight, bias, padding=(1, 0, 1))
    out = strip.new_empty(1, weight.shape[0], depth, rows - 2, width)
    for z in range(0, depth, step):
        check()
        end = min(z + step, depth)
        slab = strip[:, :, max(0, z - 1) : end + 1]
        if z == 0 or end == depth:
            slab = f.pad(slab, (0, 0, 0, 0, int(z == 0), int(end == depth)))
        out[:, :, z:end] = f.conv3d(slab, weight, bias, padding=(0, 0, 1))
    return out


def _conv(x, weight, bias, check, up=None):
    """Apply a padded 3×3 or 3×3×3 convolution followed by ReLU."""
    import torch
    from torch.nn import functional as f

    height, width = x.shape[-2:]
    depth = x.shape[2] if x.ndim == 5 else 1
    elements = min(_COLUMN_ELEMENTS, (2 << 20) // depth)
    rows = max(1, elements // (width * max(weight.shape[:2])))
    # All supported heights are powers of two. Keep strip sizes uniform so
    # a short final GEMM does not change the accumulation order at one edge.
    rows = 1 << (rows.bit_length() - 1)
    # Reuse the skip or preceding activation when possible. Delay each write
    # until the next strip has read the last input row from its neighbour.
    dest = x if x.shape[1] == weight.shape[0] else _workspace(1, weight.shape[0], *x.shape[2:])
    previous = None
    for y in range(0, height, rows):
        check()
        end = min(y + rows, height)
        lo, hi = max(0, y - 1), min(height, end + 1)
        strip = x[..., lo:hi, :]
        if up is not None:
            strip = torch.cat((up(lo, hi), strip), dim=1)
        if y == 0 or end == height:
            strip = f.pad(strip, (0, 0, int(y == 0), int(end == height)))
        current = _conv_strip(strip, weight, bias, check).relu_()
        if previous is not None:
            dest[..., y - rows : y, :] = previous
        previous = current
    dest[..., y:end, :] = previous
    return dest


def _project(x, weight, bias):
    """Apply a 1×1 projection with the output written directly to scratch space."""
    import torch

    out = _workspace(1, weight.shape[0], *x.shape[2:])
    torch.addmm(bias[:, None], weight.flatten(1), x[0].flatten(1), out=out[0].flatten(1))
    return out


def forward(model, verified, field, check):
    """Evaluate one whole reference block, returning the logits before sigmoid."""

    def params(layer):
        check()
        return _params(model, verified, layer)

    def block(x, first, up=None):
        _normalize(x, check)
        x = _conv(x, *params(first), check, up)
        _normalize(x, check)
        return _conv(x, *params(first + 1), check)

    scales = [(2,) * len(model.shape)] * 4
    # The 64-channel 3D network pools only in XY at its first two levels.
    # Recompute its 512 MiB outer skip in the decoder instead of retaining it.
    recompute = model.artifact_id == "kind-seashell"
    if recompute:
        scales[:2] = [(1, 2, 2)] * 2
    skips = []
    x = field.clone()
    for i, scale in enumerate(scales):
        x = block(x, 2 * i)
        skips.append(None if recompute and i == 0 else x)
        x = _pool(x, scale, check)
    x = block(x, 8)
    for i, scale in enumerate(reversed(scales)):
        # A pointwise affine projection commutes with linear interpolation.
        # Apply it at the coarse size to avoid a 1 GiB expanded feature volume.
        x = _project(x, *params(18 + i))
        skip = skips.pop()
        if skip is None:
            skip = block(field.clone(), 0)
        x = block(skip, 10 + 2 * i, _upsampler(x, scale, check))
        del skip
    return _project(x, *params(22))
