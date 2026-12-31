"""Fixed, inference-only 2D networks for Daniel Franco-Barranco's BiaPy v0 records.

Loci implementations of the two layouts exported by BiaPy 3.6.3. Module
registration order is significant. Each state tensor occupies one numbered,
contiguous little-endian ZIP member in the six pinned files. See ZOO_BIAPY.md.
"""

from __future__ import annotations

import io
import sys
from zipfile import ZIP_STORED, ZipFile

import torch
from torch import nn
from torch.nn import functional as F


def _conv_bn(source: int, target: int, kernel: int) -> nn.Sequential:
    return nn.Sequential(
        nn.Conv2d(source, target, kernel, padding=kernel // 2),
        nn.BatchNorm2d(target),
    )


class _MultiRes(nn.Module):
    def __init__(self, source: int, width: int):
        super().__init__()
        a, b, c = (int(width * 1.67 * part) for part in (0.167, 0.333, 0.5))
        self.channels = a + b + c
        self.skip = _conv_bn(source, self.channels, 1)
        self.first = _conv_bn(source, a, 3)
        self.second = _conv_bn(a, b, 3)
        self.third = _conv_bn(b, c, 3)
        self.merged = nn.BatchNorm2d(self.channels)
        self.output = nn.BatchNorm2d(self.channels)

    def forward(self, x):
        a = F.relu(self.first(x))
        b = F.relu(self.second(a))
        c = F.relu(self.third(b))
        features = self.merged(torch.cat((a, b, c), dim=1))
        return F.relu(self.output(features + self.skip(x)))


class _ResidualPath(nn.Module):
    def __init__(self, source: int, width: int, depth: int):
        super().__init__()
        inputs = [source] + [width] * (depth - 1)
        self.projections = nn.ModuleList(_conv_bn(n, width, 1) for n in inputs)
        self.filters = nn.ModuleList(_conv_bn(n, width, 3) for n in inputs)
        self.norms = nn.ModuleList(nn.BatchNorm2d(width) for _ in inputs)

    def forward(self, x):
        for projection, conv, norm in zip(self.projections, self.filters, self.norms, strict=True):
            # This export reuses one extra BN both before and after the residual sum.
            branch = F.relu(norm(F.relu(conv(x))))
            x = F.relu(norm(branch + projection(x)))
        return x


class _MultiResUNet(nn.Module):
    def __init__(self, channels: int):
        super().__init__()
        widths = (32, 64, 128, 256)
        self.encoder = nn.ModuleList()
        source = 1
        for index, width in enumerate(widths):
            block = _MultiRes(source, width)
            source = block.channels
            path = _ResidualPath(source, width, len(widths) - index)
            self.encoder.append(nn.ModuleList((block, path)))
        self.bridge = _MultiRes(source, 512)
        source = self.bridge.channels
        self.decoder = nn.ModuleList()
        for width in reversed(widths):
            up = nn.ConvTranspose2d(source, width, 2, stride=2)
            block = _MultiRes(width * 2, width)
            self.decoder.append(nn.ModuleList((up, block)))
            source = block.channels
        self.head = _conv_bn(source, channels, 1)

    def forward(self, x):
        skips = []
        for block, path in self.encoder:
            features = block(x)
            x = F.max_pool2d(features, 2)
            skips.append(path(features))
        x = self.bridge(x)
        for up, block in self.decoder:
            x = block(torch.cat((up(x), skips.pop()), dim=1))
        return self.head(x)


class _Residual(nn.Module):
    def __init__(self, source: int, target: int):
        super().__init__()
        pre = [] if source == 1 else [nn.BatchNorm2d(source), nn.ELU()]
        self.branch = nn.Sequential(
            *pre,
            _conv_bn(source, target, 3),
            nn.ELU(),
            nn.Conv2d(target, target, 3, padding=1),
        )
        self.skip = _conv_bn(source, target, 3)

    def forward(self, x):
        return self.branch(x) + self.skip(x)


class _Pyramid(nn.Module):
    def __init__(self, source: int, target: int):
        super().__init__()
        self.scales = nn.ModuleList(
            nn.Sequential(
                nn.Conv2d(source, target, 3, dilation=d, padding=d),
                nn.ReLU(),
                nn.BatchNorm2d(target),
            )
            for d in (6, 12, 18)
        )
        self.mix = nn.Conv2d(3 * target, target, 1)

    def forward(self, x):
        return self.mix(torch.cat([scale(x) for scale in self.scales], dim=1))


class _Attention(nn.Module):
    def __init__(self, skip: int, depth: int):
        super().__init__()
        self.high = nn.Sequential(
            nn.BatchNorm2d(skip), nn.ReLU(), nn.Conv2d(skip, depth, 3, padding=1), nn.MaxPool2d(2)
        )
        self.low = nn.Sequential(
            nn.BatchNorm2d(depth), nn.ReLU(), nn.Conv2d(depth, depth, 3, padding=1)
        )
        self.gate = nn.Sequential(nn.BatchNorm2d(depth), nn.ReLU(), nn.Conv2d(depth, 1, 1))

    def forward(self, skip, x):
        return self.gate(self.high(skip) + self.low(x)) * x


class _ResUNetPP(nn.Module):
    def __init__(self, channels: int):
        super().__init__()
        widths = (16, 32, 64)
        self.encoder = nn.ModuleList([_Residual(1, 16), *(_Residual(n, n * 2) for n in widths)])
        self.excitation = nn.ModuleList(
            nn.Sequential(
                nn.AdaptiveAvgPool2d(1),
                nn.Flatten(),
                nn.Linear(n, n // 16, bias=False),
                nn.ReLU(),
                nn.Linear(n // 16, n, bias=False),
                nn.Sigmoid(),
            )
            for n in widths
        )
        self.bridge = _Pyramid(128, 256)
        self.decoder = nn.ModuleList()
        self.attention = nn.ModuleList()
        for n in reversed(widths):
            up = nn.ConvTranspose2d(4 * n, 4 * n, 2, stride=2)
            self.decoder.append(nn.ModuleList((up, _Residual(5 * n, 2 * n))))
            self.attention.append(_Attention(n, 4 * n))
        self.head = nn.Sequential(_Pyramid(32, 16), nn.Conv2d(16, channels, 1))

    def forward(self, x):
        skips = []
        for i, block in enumerate(self.encoder):
            x = block(x)
            if i < len(self.excitation):
                x = x * self.excitation[i](x)[:, :, None, None]
            if i:
                x = F.max_pool2d(x, 2)
            if i < len(self.excitation):
                skips.append(x)
        x = self.bridge(x)
        for (up, block), attention in zip(self.decoder, self.attention, strict=True):
            skip = skips.pop()
            x = block(torch.cat((up(attention(skip, x)), skip), dim=1))
        return self.head(x)


def network(architecture: str, channels: int, verified: bytes) -> nn.Module:
    """Assign fixed tensor slots after the caller has verified the entire immutable ZIP.

    No pickle reader, checkpoint classes, dynamic imports or code from the model.
    The local graph determines all shapes, dtypes and allocations.
    """
    if sys.byteorder != "little" or torch.get_default_dtype() != torch.float32:
        raise ValueError("BiaPy requires a little-endian float32 CPU runtime")
    with torch.device("meta"):
        model = {"multiresunet": _MultiResUNet, "resunetpp": _ResUNetPP}[architecture](channels)
    state = model.state_dict()
    with ZipFile(io.BytesIO(verified)) as archive:
        # Four non-tensor entries, including data.pkl which is never read.
        if (
            len(archive.infolist()) != len(state) + 4
            or archive.read("checkpoint/byteorder") != b"little"
        ):
            raise ValueError("Unexpected BiaPy checkpoint layout")
        for i, (name, template) in enumerate(state.items()):
            info = archive.getinfo(f"checkpoint/data/{i}")
            if info.compress_type != ZIP_STORED or info.file_size != template.nbytes:
                raise ValueError("Unexpected BiaPy tensor storage")
            raw = bytearray(archive.read(info))
            value = torch.frombuffer(raw, dtype=template.dtype).view(template.shape)
            if not torch.isfinite(value).all().item():
                raise ValueError("Non-finite BiaPy checkpoint tensor")
            state[name] = value
    model.load_state_dict(state, strict=True, assign=True)
    return model.eval()
