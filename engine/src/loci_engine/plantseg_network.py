"""Fixed GroupNorm / concatenating U-Net architecture for PlantSeg ovules ds1x.

Loaded lazily inside the CPU worker. No architecture or Python module is loaded from
the model package. Chunked convolutions bound the host's temporary im2col storage.
"""

from collections import OrderedDict

import torch
from torch import nn
from torch.nn import functional as F

IM2COL_BYTES = 160 * 1024**2


class BoundedConv3d(nn.Conv3d):
    def forward(self, x):
        # GroupNorm has already seen the full patch. Split only the local 3x3x3
        # convolution, retaining its true one-voxel halo at every interior slab.
        depth, height, width = x.shape[2:]
        bytes_per_plane = x.shape[1] * height * width * 27 * 4
        step = max(1, min(depth, IM2COL_BYTES // bytes_per_plane))
        if step == depth:
            return super().forward(x)
        y = x.new_empty((1, self.out_channels, depth, height, width))
        for start in range(0, depth, step):
            stop = min(start + step, depth)
            slab = x[:, :, max(0, start - 1) : min(stop + 1, depth)]
            if start == 0 or stop == depth:
                slab = F.pad(slab, (0, 0, 0, 0, int(start == 0), int(stop == depth)))
            y[:, :, start:stop] = F.conv3d(slab, self.weight, padding=(0, 1, 1))
        return y


def _single(source, target):
    return nn.Sequential(
        OrderedDict(
            groupnorm=nn.GroupNorm(8 if source >= 8 else 1, source),
            conv=BoundedConv3d(source, target, 3, padding=1, bias=False),
            ReLU=nn.ReLU(inplace=True),
        )
    )


def _block(source, middle, target):
    module = nn.Sequential(
        OrderedDict(SingleConv1=_single(source, middle), SingleConv2=_single(middle, target))
    )
    return nn.Sequential(OrderedDict(basic_module=module))


class OvulesUNet(nn.Module):
    def __init__(self):
        super().__init__()
        self.encoders = nn.ModuleList(
            _block(a, max(a, b // 2), b) for a, b in ((1, 32), (32, 64), (64, 128), (128, 256))
        )
        self.decoders = nn.ModuleList(_block(3 * b, b, b) for b in (128, 64, 32))
        self.final_conv = nn.Conv3d(32, 1, 1)

    def forward(self, x):
        features = []
        for i, layer in enumerate(self.encoders):
            x = layer(F.max_pool3d(x, 2) if i else x)
            features.append(x)
        for layer, skip in zip(self.decoders, reversed(features[:-1]), strict=True):
            x = F.interpolate(x, size=skip.shape[2:], mode="nearest")
            x = layer(torch.cat((skip, x), dim=1))
        return self.final_conv(x).sigmoid()
