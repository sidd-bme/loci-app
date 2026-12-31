"""GAT Hu v4.1. Fixed StarDist network on authenticated little-endian float32 spans."""

from __future__ import annotations

import hashlib
import math

import numpy as np

RAYS = 96
WEIGHT_BYTES = 5_804_296
WEIGHT_SHA256 = "24899e4ffa59ac532da3356e8ea7cc21d4759d17e0e444a01b0d82b320cfe610"
# Keras 2.3.1 weights_best.h5, in network order. Columns are the layer name,
# input/output widths, HWIO kernel offset and bias offset. verify_enteric.py
# audits every span against the named dataset without loading the saved model.
LAYERS = (
    ("conv2d_5", 1, 32, 10240, 11392),
    ("conv2d_6", 32, 32, 14336, 11520),
    ("down_level_0_no_0", 32, 32, 54640, 11648),
    ("down_level_0_no_1", 32, 32, 94416, 11776),
    ("down_level_1_no_0", 32, 64, 134848, 11904),
    ("down_level_1_no_1", 64, 64, 211864, 361368),
    ("down_level_2_no_0", 64, 128, 365464, 361624),
    ("down_level_2_no_1", 128, 128, 662720, 362136),
    ("middle_0", 128, 256, 1256464, 2438160),
    ("middle_2", 256, 128, 2442256, 362648),
    ("up_level_2_no_0", 256, 128, 3625368, 2439184),
    ("up_level_2_no_2", 128, 64, 4807792, 363160),
    ("up_level_1_no_0", 128, 64, 5107520, 2439696),
    ("up_level_1_no_2", 64, 32, 5405536, 12160),
    ("up_level_0_no_0", 64, 32, 5483704, 2439952),
    ("up_level_0_no_2", 32, 32, 5560208, 2440080),
    ("features", 32, 128, 5599832, 5749336),
    ("prob", 128, 1, 5749848, 5750360),
    ("dist", 128, RAYS, 5754872, 5750364),
)


def network(torch, verified: bytes, check):
    """Return probability and linear distances on the stride-two lattice."""
    if (
        type(verified) is not bytes
        or len(verified) != WEIGHT_BYTES
        or hashlib.sha256(verified).hexdigest() != WEIGHT_SHA256
    ):
        raise ValueError("GAT Hu weight SHA-256 mismatch")
    f = torch.nn.functional

    def tensor(offset, shape):
        span = np.frombuffer(verified, "<f4", count=math.prod(shape), offset=offset)
        if not np.isfinite(span).all():
            raise ValueError("Invalid GAT Hu weights")
        return torch.from_numpy(span.reshape(shape).copy())

    weights = []
    for name, cin, cout, kernel, bias in LAYERS:
        check()
        k = 1 if name in ("prob", "dist") else 3
        matrix = tensor(kernel, (k, k, cin, cout)).permute(3, 2, 0, 1)
        weights.append((matrix, tensor(bias, (cout,))))

    def conv(x, index):
        check()
        return f.conv2d(x, *weights[index], padding=1).relu_()

    def forward(x):
        x = conv(conv(x, 0), 1)
        skips = []
        for i in (2, 4, 6):
            x = conv(conv(f.max_pool2d(x, 2), i), i + 1)
            skips.append(x)
        x = conv(conv(f.max_pool2d(x, 2), 8), 9)
        for i in (10, 12, 14):
            x = torch.cat((f.interpolate(x, scale_factor=2, mode="nearest"), skips.pop()), dim=1)
            x = conv(conv(x, i), i + 1)
        x = conv(x, 16)
        check()
        prob = f.conv2d(x, *weights[17]).sigmoid_()
        distances = f.conv2d(x, *weights[18])
        return torch.cat((prob, distances), dim=1)

    return forward
