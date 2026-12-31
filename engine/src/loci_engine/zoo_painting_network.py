"""Fixed numeric layout and CPU EfficientNet-B0 through block6a_activation.

The caller pins the original immutable checkpoint before any numeric reads.
No model parser, augmentation, dropout or classifier is needed.
"""

from __future__ import annotations

import math

import numpy as np

# Keras block, depthwise kernel side, stride, input width, output width.
_BLOCKS = (
    ("block1a", 3, 1, 32, 16),
    ("block2a", 3, 2, 16, 24),
    ("block2b", 3, 1, 24, 24),
    ("block3a", 5, 2, 24, 40),
    ("block3b", 5, 1, 40, 40),
    ("block4a", 3, 2, 40, 80),
    ("block4b", 3, 1, 80, 80),
    ("block4c", 3, 1, 80, 80),
    ("block5a", 5, 1, 80, 112),
    ("block5b", 5, 1, 112, 112),
    ("block5c", 5, 1, 112, 112),
    ("block6a", 5, 2, 112, None),  # Stop immediately after the depthwise activation.
)

# Byte positions in Zenodo 7114558, grouped in network order. In each block:
# optional expansion + BN, depthwise + BN, SE reduce/expand with biases,
# projection + BN. Verify every name, offset and shape in the offline replay.
# fmt: off
_OFFSETS = {
    "stem": (17564504, 2960048, 2975712, 2979808, 3119216),
    "block1a": (
        2539896, 2539384, 2539512, 2539640, 2539768,
        2557568, 2541368, 2556544, 2541240,
        2550648, 2536848, 2541048, 2541112, 2541176,
    ),
    "block2a": (
        2585192, 2568520, 2580120, 2580504, 2580888,
        2572328, 2566984, 2567368, 2567752, 2568136,
        2614848, 2536912, 2610032, 2581560,
        2597160, 2568904, 2581272, 2581368, 2581464,
    ),
    "block2b": (
        2646880, 2628024, 2628600, 2641792, 2642368,
        2631936, 2623352, 2623928, 2624504, 2627448,
        2690232, 2541400, 2684008, 2642944,
        2666528, 2581944, 2582040, 2625080, 2625176,
    ),
    "block3a": (
        2730192, 2703984, 2704560, 2725392, 2725968,
        2707504, 2699312, 2699888, 2700464, 2703408,
        2782760, 2569000, 2776536, 2726544,
        2749840, 2629176, 2629336, 2643520, 2643680,
    ),
    "block3b": (
        2836808, 2828616, 2829576, 2832712, 2833672,
        2801256, 2792672, 2793632, 2796768, 2797728,
        2939840, 2625272, 2924096, 2935744,
        2882240, 2701040, 2701200, 2705136, 2705296,
    ),
    "block4a": (
        2981984, 2959088, 2973792, 2974752, 2977888,
        2962224, 2936704, 2954032, 2954992, 2958128,
        3121392, 2625312, 3105648, 3117296,
        3025192, 2727120, 2611568, 2616384, 2978848,
    ),
    "block4b": (
        3180984, 3169080, 3173176, 3175096, 3177016,
        3148440, 3136144, 3140240, 3142160, 3144080,
        3541776, 2794592, 3497232, 3537680,
        3339976, 2979168, 2979488, 3118256, 3118576,
    ),
    "block4c": (
        3630152, 3618248, 3622344, 3624264, 3626184,
        3597648, 3585328, 3589424, 3591344, 3593264,
        3992680, 2798688, 3948136, 3988584,
        3791208, 3118896, 3786136, 3786456, 3786776,
    ),
    "block5a": (
        4114128, 4102224, 4106320, 4108240, 4110160,
        4052016, 4040240, 4042160, 4046128, 4048048,
        4538408, 2830536, 4493864, 4534312,
        4275168, 3787096, 3787544, 4270408, 4270856,
    ),
    "block5b": (
        4685440, 4670592, 4675328, 4678016, 4680704,
        4600072, 4584808, 4589544, 4592232, 4594920,
        5381472, 2834632, 5299424, 5376736,
        4995040, 4271304, 4271752, 4990240, 4990688,
    ),
    "block5c": (
        5562848, 5548000, 5552736, 5555424, 5558112,
        5477152, 5462216, 5466952, 5469640, 5472328,
        6257792, 2937664, 6175744, 6253056,
        5871360, 4991136, 4991584, 5866232, 5866680,
    ),
    "block6a": (
        6437184, 6422336, 6427072, 6429760, 6432448,
        6352224, 6337376, 6342112, 6344800, 6347488,
    ),
}
# fmt: on


def _layout():
    """Map (layer, weight) to its audited byte offset and Keras storage shape."""
    ranges = {}

    def add_group(name, items):
        for (layer, param, shape), offset in zip(items, _OFFSETS[name], strict=True):
            ranges[layer, param] = (offset, shape)

    def conv_bn(conv, bn, side, incoming, width, *, depthwise=False):
        if depthwise:
            yield conv, "depthwise_kernel", (side, side, incoming, 1)
        else:
            yield conv, "kernel", (side, side, incoming, width)
        for param in ("gamma", "beta", "moving_mean", "moving_variance"):
            yield bn, param, (width,)

    def block(name, side, incoming, width):
        hidden = incoming if name == "block1a" else incoming * 6
        if hidden != incoming:
            yield from conv_bn(name + "_expand_conv", name + "_expand_bn", 1, incoming, hidden)
        yield from conv_bn(name + "_dwconv", name + "_bn", side, hidden, hidden, depthwise=True)
        if width is None:
            return
        reduced = incoming // 4
        yield name + "_se_reduce", "kernel", (1, 1, hidden, reduced)
        yield name + "_se_reduce", "bias", (reduced,)
        yield name + "_se_expand", "kernel", (1, 1, reduced, hidden)
        yield name + "_se_expand", "bias", (hidden,)
        yield from conv_bn(name + "_project_conv", name + "_project_bn", 1, hidden, width)

    add_group("stem", conv_bn("stem_conv", "stem_bn", 3, 5, 32))
    for name, side, _, incoming, width in _BLOCKS:
        add_group(name, block(name, side, incoming, width))
    return ranges


_TENSORS = _layout()


def weights(verified: bytes, check):
    state = {}
    for key, (offset, shape) in _TENSORS.items():
        check()
        values = np.frombuffer(verified, "<f4", math.prod(shape), offset).reshape(shape)
        if not np.isfinite(values).all() or (key[1] == "moving_variance" and values.min() < 0):
            raise ValueError("Invalid DeepProfiler backbone weights.")
        if key[1] == "kernel":
            values = values.transpose(3, 2, 0, 1)  # HWIO -> OIHW
        elif key[1] == "depthwise_kernel":
            values = values.transpose(2, 3, 0, 1)  # HWIM -> I1HW, multiplier 1
        state[key] = values.astype(np.float32, order="C", copy=True)
    return state


def forward(torch, state, image, check):
    """One 1×5×128×128 float32 crop, fixed inference batch statistics."""
    f = torch.nn.functional

    def bn(x, name):
        return f.batch_norm(
            x,
            state[name, "moving_mean"],
            state[name, "moving_variance"],
            state[name, "gamma"],
            state[name, "beta"],
            training=False,
            eps=1e-3,
        )

    def spatial(x, name, stride, *, depthwise=False):
        kernel = state[name, "depthwise_kernel" if depthwise else "kernel"]
        half = kernel.shape[-1] // 2
        # SAME on even grids. At stride two the extra sample is on bottom/right.
        if stride == 2:
            x = f.pad(x, (half - 1, half, half - 1, half))
        return f.conv2d(
            x,
            kernel,
            stride=stride,
            padding=half if stride == 1 else 0,
            groups=x.shape[1] if depthwise else 1,
        )

    def se(x, name):
        return f.conv2d(x, state[name, "kernel"], state[name, "bias"])

    check()
    x = f.silu(bn(spatial(image, "stem_conv", 2), "stem_bn"))
    for name, _, stride, incoming, width in _BLOCKS:
        check()
        residual = x
        if name != "block1a":
            x = f.conv2d(x, state[name + "_expand_conv", "kernel"])
            x = f.silu(bn(x, name + "_expand_bn"))
        x = spatial(x, name + "_dwconv", stride, depthwise=True)
        x = f.silu(bn(x, name + "_bn"))
        if width is None:
            return x
        gate = f.silu(se(x.mean((2, 3), keepdim=True), name + "_se_reduce"))
        x = x * torch.sigmoid(se(gate, name + "_se_expand"))
        x = f.conv2d(x, state[name + "_project_conv", "kernel"])
        x = bn(x, name + "_project_bn")
        if stride == 1 and incoming == width:
            x = x + residual
    raise RuntimeError("Missing DeepProfiler block6a_activation.")
