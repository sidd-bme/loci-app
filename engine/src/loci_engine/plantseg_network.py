"""Fixed GroupNorm U-Nets for the pinned PlantSeg family.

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


class BoundedConv2d(nn.Conv2d):
    def forward(self, x):
        # A 512-square skip connection with 192 channels would otherwise
        # materialize up to 1.7 GiB of temporary im2col memory on CPU.
        height, width = x.shape[2:]
        step = max(1, IM2COL_BYTES // (x.shape[1] * width * 9 * 4))
        if step >= height:
            return super().forward(x)
        y = x.new_empty((x.shape[0], self.out_channels, height, width))
        for start in range(0, height, step):
            stop = min(start + step, height)
            slab = x[:, :, max(0, start - 1) : stop + 1]
            if start == 0 or stop == height:
                slab = F.pad(slab, (0, 0, int(start == 0), int(stop == height)))
            y[:, :, start:stop] = F.conv2d(slab, self.weight, padding=(0, 1))
        return y


def _single(source, target, conv):
    return nn.Sequential(
        OrderedDict(
            groupnorm=nn.GroupNorm(8 if source >= 8 else 1, source),
            conv=conv(source, target, 3, padding=1, bias=False),
            ReLU=nn.ReLU(inplace=True),
        )
    )


def _block(source, middle, target, conv):
    module = nn.Sequential(
        OrderedDict(
            SingleConv1=_single(source, middle, conv), SingleConv2=_single(middle, target, conv)
        )
    )
    return nn.Sequential(OrderedDict(basic_module=module))


class OvulesUNet(nn.Module):
    def __init__(self, *, dimension=3, width=32, outputs=1):
        super().__init__()
        conv, final, self.pool = {
            2: (BoundedConv2d, nn.Conv2d, F.max_pool2d),
            3: (BoundedConv3d, nn.Conv3d, F.max_pool3d),
        }[dimension]
        sizes = [1, width, 2 * width, 4 * width, 8 * width]
        self.encoders = nn.ModuleList(
            _block(a, max(a, b // 2), b, conv) for a, b in zip(sizes[:-1], sizes[1:], strict=True)
        )
        self.decoders = nn.ModuleList(_block(3 * b, b, b, conv) for b in reversed(sizes[1:-1]))
        self.final_conv = final(width, outputs, 1)

    def forward(self, x, *, check=None):
        features = []
        for i, layer in enumerate(self.encoders):
            if check:
                check()
            x = layer(self.pool(x, 2) if i else x)
            if i < len(self.encoders) - 1:
                features.append(x)
        for layer in self.decoders:
            if check:
                check()
            skip = features.pop()
            x = F.interpolate(x, size=skip.shape[2:], mode="nearest")
            x = torch.cat((skip, x), dim=1)
            del skip
            x = layer(x)
        return self.final_conv(x).sigmoid()
