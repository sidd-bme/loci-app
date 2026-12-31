"""Fixed MitoSegNet v1 graph. Only read numeric spans of the verified Zenodo bytes."""

from __future__ import annotations

import math

import numpy as np

# Contiguous little-endian float32 model_weights datasets in the exact v1 file.
# conv2d_1…24 in order (kernel size, inputs, outputs, HWIO offset, bias offset).
# scripts/qa/verify_mitofluo.py independently checks these against named HDF5 data.
_CONV = (
    (3, 1, 64, 38_904, 41_208),
    (3, 64, 64, 49_416, 42_488),
    (3, 64, 128, 207_192, 200_944),
    (3, 128, 128, 511_360, 506_744),
    (3, 128, 256, 1_111_408, 2_293_104),
    (3, 256, 256, 2_303_656, 4_665_000),
    (3, 256, 512, 4_676_200, 9_396_840),
    (3, 512, 512, 9_412_408, 18_851_640),
    (3, 512, 1024, 18_867_712, 37_744_128),
    (3, 1024, 1024, 37_769_936, 75_520_720),
    (2, 1024, 512, 75_547_032, 83_937_688),
    (3, 1024, 512, 83_941_784, 102_818_200),
    (3, 512, 512, 102_822_296, 112_259_480),
    (2, 512, 256, 112_264_688, 114_363_888),
    (3, 512, 256, 114_367_984, 114_364_912),
    (3, 256, 256, 119_089_176, 121_450_520),
    (2, 256, 128, 121_454_616, 1_105_872),
    (3, 256, 128, 121_982_024, 121_451_544),
    (3, 128, 128, 123_164_760, 121_452_056),
    (2, 128, 64, 123_758_176, 123_891_296),
    (3, 128, 64, 123_895_392, 123_891_552),
    (3, 64, 64, 124_192_592, 123_891_808),
    (3, 64, 2, 124_343_136, 123_892_064),
    (1, 2, 1, 123_892_072, 123_892_080),
)
# batch_normalization_1…10 (gamma, beta, moving mean, moving variance offsets).
_NORM = (
    (41_464, 41_720, 41_976, 42_232),
    (42_744, 43_000, 200_432, 200_688),
    (201_456, 201_968, 505_720, 506_232),
    (507_256, 1_104_336, 1_104_848, 1_105_360),
    (2_294_128, 2_297_200, 2_298_224, 2_299_248),
    (4_666_024, 4_669_096, 4_670_120, 4_671_144),
    (9_400_936, 9_402_984, 9_405_032, 9_407_080),
    (18_855_736, 18_857_784, 18_859_832, 18_861_880),
    (37_750_272, 37_754_368, 37_758_464, 37_762_560),
    (75_526_864, 75_530_960, 75_535_056, 75_539_152),
)


def _convolve(torch, image, weight, bias, check, *, expand=False, skip=None):
    """TensorFlow SAME, including the bottom/right pad for even kernels.

    Bound the CPU convolution workspace by processing output strips. Each
    strip sees the real neighbouring rows, with zero padding only at tile edges.
    Expand or concatenate decoder features within the strip to avoid retaining
    an extra 656 × 656 × 128 float32 tensor.
    """
    f = torch.nn.functional
    _, _, height, width = image.shape
    if expand:
        height *= 2
        width *= 2
    size = weight.shape[-1]
    before = (size - 1) // 2
    after = size - 1 - before
    result = image.new_empty((1, height, width, weight.shape[0])).permute(0, 3, 1, 2)
    for start in range(0, height, 32):
        check()
        end = min(height, start + 32)
        lo, hi = start - before, end + after
        first, last = max(0, lo), min(hi, height)
        if expand:
            source = image[:, :, first // 2 : (last + 1) // 2]
            up = f.interpolate(source, scale_factor=2, mode="nearest")
            strip = up[:, :, first % 2 : first % 2 + last - first]
        else:
            strip = image[:, :, first:last]
        if skip is not None:
            strip = torch.cat((skip[:, :, first:last], strip), dim=1)
        strip = f.pad(strip, (before, after, max(0, -lo), max(0, hi - height)))
        result[:, :, start:end] = f.conv2d(strip, weight, bias)
    return result


def network(verified: bytes, check):
    """Build a CPU forward pass from fixed offsets after exact snapshot verification."""
    import torch

    f = torch.nn.functional

    def tensor(offset, shape):
        span = np.frombuffer(verified, "<f4", count=math.prod(shape), offset=offset)
        if not np.isfinite(span).all():
            raise ValueError("Non-finite MitoSegNet weights")
        return torch.from_numpy(span.reshape(shape).copy())

    kernels, norms = [], []
    for k, inputs, outputs, weights, bias in _CONV:
        check()
        kernel = tensor(weights, (k, k, inputs, outputs)).permute(3, 2, 0, 1)
        kernels.append((kernel, tensor(bias, (outputs,))))
    for i, offsets in enumerate(_NORM):
        params = tuple(tensor(offset, (_CONV[i][2],)) for offset in offsets)
        if (params[3] < 0).any().item():
            raise ValueError("Negative MitoSegNet running variance")
        norms.append(params)

    def conv(x, index, *, expand=False, skip=None):
        return _convolve(torch, x, *kernels[index - 1], check, expand=expand, skip=skip)

    def activate(x, index):
        gamma, beta, mean, variance = norms[index - 1]
        return f.batch_norm(x, mean, variance, gamma, beta, training=False, eps=0.001).relu_()

    def forward(x):
        skips = []
        for i in (1, 3, 5, 7, 9):
            x = activate(conv(x, i), i)
            x = conv(x, i + 1)
            # The deposited skip inputs are the *linear* conv2d_2/4/6/8 outputs.
            if i != 9:
                skips.append(x)
            x = activate(x, i + 1)
            if i != 9:
                x = f.max_pool2d(x, 2)

        for i in (11, 14, 17, 20):
            x = conv(x, i, expand=True).relu_()
            x = conv(x, i + 1, skip=skips.pop()).relu_()
            x = conv(x, i + 2).relu_()
        return conv(conv(x, 23).relu_(), 24)

    return forward
