"""Private neck adaptation on a fixed Cellpose-SAM feature grid.

This module is loaded only in the opt-in training worker. One grayscale tile
produces one 32-square feature grid. The frozen parameters are non-persistent
buffers, never optimizer state or a copy in the study. The output layers
predict Loci's mask, boundary and centroid offsets, not Cellpose dynamics.
"""

from __future__ import annotations

import torch
from torch import nn
from torch.nn import functional as F

from .training_cpsam_data import LAYER_COUNT, NECK, TILE, original

_GRID = TILE // 8
_HEADS = 16
_WIDTH = 64
_CHANNELS = _HEADS * _WIDTH


class FrozenGrid(nn.Module):
    """Fixed global attention on the original 8x8-pixel patch grid."""

    def __init__(self, tensors: dict, check=None):
        super().__init__()
        self.check = check
        # The normalized scalar occupies channel zero. The other two input
        # channels are identically zero, so we omit their multiplies.
        for key, item in tensors.items():
            if key.startswith("encoder.") and key not in NECK:
                self.register_buffer(
                    key[8:].replace(".", "_"), torch.from_numpy(item), persistent=False
                )
        ix = torch.arange(_GRID)
        self.register_buffer("relative", ix[:, None] - ix[None, :] + _GRID - 1, persistent=False)

    def _position(self, table):
        # Each attention block uses the full image even when the pretrained
        # relative table originally described a smaller local window.
        span = 2 * _GRID - 1
        resized = F.interpolate(table.T.unsqueeze(0), size=span, mode="linear", align_corners=False)
        return resized[0].T[self.relative]

    def _block(self, x, i):
        base = "blocks_" + str(i) + "_"

        def value(name):
            return getattr(self, base + name)

        def affine(name):
            return value(name + "_weight"), value(name + "_bias")

        tokens = _GRID**2
        norm = F.layer_norm(x, (_CHANNELS,), *affine("norm1"), eps=1e-6)
        projections = F.linear(norm, *affine("attn_qkv"))
        q, k, v = projections.reshape(tokens, 3, _HEADS, _WIDTH).permute(1, 2, 0, 3).unbind()
        scores = torch.bmm(q * (_WIDTH**-0.5), k.transpose(1, 2))
        positions = q.reshape(_HEADS, _GRID, _GRID, _WIDTH)
        rows = torch.einsum("nyxd,yrd->nyxr", positions, self._position(value("attn_rel_pos_h")))
        cols = torch.einsum("nyxd,xcd->nyxc", positions, self._position(value("attn_rel_pos_w")))
        grid = scores.view(_HEADS, _GRID, _GRID, _GRID, _GRID)
        grid.add_(rows.unsqueeze(-1)).add_(cols.unsqueeze(-2))
        attended = torch.bmm(torch.softmax(scores, dim=2), v)
        del scores, grid
        merged = attended.transpose(0, 1).reshape_as(x)
        skip = x + F.linear(merged, *affine("attn_proj"))
        residual = F.layer_norm(skip, (_CHANNELS,), *affine("norm2"), eps=1e-6)
        hidden = F.gelu(F.linear(residual, *affine("mlp_lin1")))
        return skip + F.linear(hidden, *affine("mlp_lin2"))

    @torch.no_grad()
    def forward(self, x):
        if (
            x.ndim != 4
            or tuple(x.shape[1:]) != (1, TILE, TILE)
            or x.dtype != torch.float32
            or not x.shape[0]
        ):
            raise ValueError("Cellpose-SAM adaptation requires single-channel 256-pixel tiles")
        outputs = []
        # Bound attention storage to a single tile even when batching the neck.
        for tile in x.split(1):
            z = F.conv2d(
                tile, self.patch_embed_proj_weight[:, :1], self.patch_embed_proj_bias, stride=8
            )
            z = z.movedim(1, -1) + self.pos_embed
            for i in range(LAYER_COUNT):
                if self.check:
                    self.check()
                z = self._block(z, i)
            outputs.append(z.movedim(-1, 1))
        return torch.cat(outputs, dim=0) if len(outputs) > 1 else outputs[0]


class ChannelNorm(nn.Module):
    def __init__(self):
        super().__init__()
        self.weight = nn.Parameter(torch.ones(256))
        self.bias = nn.Parameter(torch.zeros(256))

    def forward(self, x):
        centered = x - x.mean(1, keepdim=True)
        scaled = centered / torch.sqrt(centered.square().mean(1, keepdim=True) + 1e-6)
        return scaled * self.weight[:, None, None] + self.bias[:, None, None]


def initial_decoder(tensors):
    """Transform the original readout into a starting point for Loci heads."""
    initial = {k: torch.from_numpy(tensors[k]) for k in NECK}
    for name in ("out.weight", "out.bias"):
        # Each contiguous block of 64 positions becomes one pixel channel.
        dy, dx, foreground = torch.from_numpy(tensors[name]).split(64)
        boundary = torch.full_like(foreground, -2.0 if name == "out.bias" else 0.0)
        initial[name] = torch.cat((foreground, boundary, dx / 5, dy / 5))
    return initial


class AdaptedCells(nn.Module):
    def __init__(self, *, path=None, check=None):
        super().__init__()
        tensors = original(path=path, check=check)
        self.features = FrozenGrid(tensors, check)
        self.encoder = nn.Module()
        self.encoder.neck = nn.Sequential(
            nn.Conv2d(_CHANNELS, 256, 1, bias=False),
            ChannelNorm(),
            nn.Conv2d(256, 256, 3, padding=1, bias=False),
            ChannelNorm(),
        )
        self.out = nn.Conv2d(256, 256, 1)
        self.load_state_dict(initial_decoder(tensors), strict=True)

    def forward(self, x):
        return F.pixel_shuffle(self.out(self.encoder.neck(self.features(x))), 8)
