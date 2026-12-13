"""Optional training worker only. The inference worker never imports PyTorch.

This is the fixed, dropout-free subset of modeling/loci_modeling/model.py.
A parity check loads the same parameters into the original developer network.
There are no user-defined modules, training scripts or serialized Python objects.
"""

from __future__ import annotations

import torch
from torch import nn
from torch.nn import functional as F

from .training_config import ARCHITECTURES


def _conv(cin, cout):
    return nn.Sequential(
        nn.Conv2d(cin, cout, 3, padding=1, bias=False),
        nn.GroupNorm(8, cout),
        nn.SiLU(inplace=True),
    )


class _Block(nn.Module):
    def __init__(self, cin, cout):
        super().__init__()
        self.first = _conv(cin, cout)
        self.second = nn.Sequential(
            nn.Conv2d(cout, cout, 3, padding=1, bias=False), nn.GroupNorm(8, cout)
        )
        self.skip = nn.Identity() if cin == cout else nn.Conv2d(cin, cout, 1, bias=False)

    def forward(self, x):
        return F.silu(self.second(self.first(x)) + self.skip(x))


class _Up(nn.Module):
    def __init__(self, cin, cout):
        super().__init__()
        self.project = nn.Conv2d(cin, cout, 1)
        self.block = _Block(cout * 2, cout)

    def forward(self, x, skip):
        x = F.interpolate(x, size=skip.shape[-2:], mode="nearest")
        return self.block(torch.cat([self.project(x), skip], dim=1))


class _Down(nn.Module):
    def __init__(self, cin, cout):
        super().__init__()
        self.downsample = nn.Conv2d(cin, cout, 3, stride=2, padding=1)
        self.block = _Block(cout, cout)

    def forward(self, x):
        return self.block(self.downsample(x))


class CellNetwork(nn.Module):
    def __init__(self, architecture: str):
        super().__init__()
        width, depth = ARCHITECTURES[architecture]
        channels = [width * 2**level for level in range(depth)]
        self.stem = _Block(1, width)
        self.down_blocks = nn.ModuleList(_Down(c, c * 2) for c in channels[:-1])
        self.bottleneck_down = _Down(channels[-1], channels[-1] * 2)
        self.up_blocks = nn.ModuleList(_Up(c * 2, c) for c in reversed(channels))
        self.head = nn.Sequential(_conv(width, width), nn.Conv2d(width, 4, 1))
        for layer in self.modules():
            if isinstance(layer, nn.Conv2d):
                nn.init.kaiming_normal_(layer.weight, mode="fan_out", nonlinearity="relu")
                if layer.bias is not None:
                    nn.init.zeros_(layer.bias)

    def forward(self, x):
        skips = [self.stem(x)]
        for down in self.down_blocks:
            skips.append(down(skips[-1]))
        x = self.bottleneck_down(skips[-1])
        for up, skip in zip(self.up_blocks, reversed(skips), strict=True):
            x = up(x, skip)
        return self.head(x)


def instance_loss(output, target, valid):
    """Balanced BCE and Dice for masks and borders, smooth L1 on interior offsets.

    A source smaller than the training window contributes only its true pixels.
    """
    valid = valid.float()

    def mask_loss(logits, truth, bce, dice):
        positives = (truth * valid).sum()
        weight = ((valid.sum() - positives) / positives.clamp(min=1)).clamp(min=1, max=20)
        entropy = F.binary_cross_entropy_with_logits(
            logits, truth, pos_weight=weight, reduction="none"
        )
        entropy = (entropy * valid).sum() / valid.sum().clamp(min=1)
        probability = torch.sigmoid(logits) * valid
        dims = (1, 2)
        overlap = (probability * truth).sum(dim=dims)
        total = (probability + valid * truth).sum(dim=dims)
        return bce * entropy + dice * (1 - (2 * overlap + 1e-6) / (total + 1e-6)).mean()

    body = mask_loss(output[:, 0], target[:, 0], 1.0, 1.0)
    border = mask_loss(output[:, 1], target[:, 1], 0.6, 0.4)
    interior = target[:, 0] * (1 - target[:, 1]) * valid
    offsets = F.smooth_l1_loss(torch.tanh(output[:, 2:]), target[:, 2:], beta=0.1, reduction="none")
    return body + border + (offsets * interior[:, None]).sum() / (2 * interior.sum()).clamp(min=1)
