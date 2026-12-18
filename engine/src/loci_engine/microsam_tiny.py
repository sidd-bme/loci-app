"""Fixed inference-only TinyViT (ViT-T) SAM architecture for µSAM checkpoints.

Provides ``build_tiny_sam()`` returning an unweighted ``segment_anything.modeling.Sam``
instance whose image encoder is the fixed 1024x1024 MobileSAM / TinyViT-5M backbone
paired with the standard SAM prompt encoder and mask decoder.

Upstream provenance and attribution
-----------------------------------
Derived from pinned MobileSAM commit ``f706ad9c4eb7f219c00d9050e46328518ffb65d2``
(Apache License, Version 2.0):
- ``mobile_sam/modeling/tiny_vit_sam.py``
  SHA-256 ``e6432ce8eee4727e921ab5b0530631fd71453f760247734f8fe63604cff4d303``
- ``mobile_sam/build_sam.py``
  SHA-256 ``bc195e97cdb20286b7312421f790cbb943659ca4bf5babb60dbebc6400cf32ed``

Original upstream copyright and license notices
-----------------------------------------------
TinyViT Model Architecture (MIT License):
    Copyright (c) 2022 Microsoft
    Copyright (c) Microsoft Corporation.
    Adapted from LeViT (https://github.com/facebookresearch/levit, Apache-2.0)
    and Swin Transformer (https://github.com/microsoft/swin-transformer, MIT).

    Permission is hereby granted, free of charge, to any person obtaining a copy
    of this software and associated documentation files (the "Software"), to deal
    in the Software without restriction, including without limitation the rights
    to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
    copies of the Software, and to permit persons to whom the Software is
    furnished to do so, subject to the following conditions:

    The above copyright notice and this permission notice shall be included in all
    copies or substantial portions of the Software.

    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
    IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
    FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
    AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
    LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
    OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
    SOFTWARE.

Segment Anything / MobileSAM ``build_sam.py`` (Apache License, Version 2.0):
    Copyright (c) Meta Platforms, Inc. and affiliates. All rights reserved.
    Licensed under the Apache License, Version 2.0
    (http://www.apache.org/licenses/LICENSE-2.0).

Summary of changes from upstream
--------------------------------
1. Fixed the architecture to the single 1024x1024 ViT-T inference graph
   (embed_dims=(64, 128, 160, 320), depths=(2, 2, 6, 2), num_heads=(2, 4, 5, 10),
   window_sizes=(7, 7, 14, 7)) while preserving original ``state_dict`` keys,
   including the unused ``norm_head`` and ``head`` classification weights for
   strict checkpoint loading.
2. Removed ``timm`` imports, model registry/factories, checkpoint download URLs,
   file loading/deserialization, and training-only paths (``DropPath``,
   ``Dropout``, gradient checkpointing, ``set_layer_lr_decay``,
   ``_init_weights``, ``no_weight_decay_keywords``, and ``Conv2d_BN.fuse``).
3. Removed the eval-mode ``ab`` attention-bias buffer cache in ``Attention.train``
   so ``forward`` always indexes live ``attention_biases[:, attention_bias_idxs]``
   and cannot retain stale biases across ``load_state_dict`` or parameter updates.
4. Deferred ``torch`` and ``segment_anything`` imports into ``build_tiny_sam()``
   so importing this module does not require PyTorch.
5. Constructed all parameters and buffers on CPU regardless of the caller's
   global default device, without relying on meta tensors.
"""

from __future__ import annotations

import functools
import itertools
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from segment_anything.modeling import Sam

__all__ = ["build_tiny_sam"]

MOBILESAM_COMMIT = "f706ad9c4eb7f219c00d9050e46328518ffb65d2"
TINY_VIT_SAM_SHA256 = "e6432ce8eee4727e921ab5b0530631fd71453f760247734f8fe63604cff4d303"
BUILD_SAM_SHA256 = "bc195e97cdb20286b7312421f790cbb943659ca4bf5babb60dbebc6400cf32ed"

_IMAGE_SIZE = 1024
_VIT_PATCH_SIZE = 16
_IMAGE_EMBEDDING_SIZE = _IMAGE_SIZE // _VIT_PATCH_SIZE
_PROMPT_EMBED_DIM = 256
_NUM_CLASSES = 1000
_DEPTHS = (2, 2, 6, 2)


@functools.lru_cache(maxsize=1)
def _tiny_vit_encoder_class(torch: Any, layer_norm_2d_cls: type[Any]) -> type[Any]:
    nn = torch.nn
    functional = torch.nn.functional

    class _Conv2dBN(nn.Sequential):
        def __init__(
            self,
            in_channels: int,
            out_channels: int,
            kernel_size: int = 1,
            stride: int = 1,
            padding: int = 0,
            groups: int = 1,
            bn_weight_init: float = 1.0,
        ) -> None:
            super().__init__()
            self.add_module(
                "c",
                nn.Conv2d(
                    in_channels,
                    out_channels,
                    kernel_size,
                    stride,
                    padding,
                    groups=groups,
                    bias=False,
                ),
            )
            bn = nn.BatchNorm2d(out_channels)
            nn.init.constant_(bn.weight, bn_weight_init)
            nn.init.constant_(bn.bias, 0.0)
            self.add_module("bn", bn)

    class _PatchEmbed(nn.Module):
        def __init__(self) -> None:
            super().__init__()
            self.patches_resolution = (256, 256)
            self.num_patches = 256 * 256
            self.in_chans = 3
            self.embed_dim = 64
            self.seq = nn.Sequential(
                _Conv2dBN(3, 32, kernel_size=3, stride=2, padding=1),
                nn.GELU(),
                _Conv2dBN(32, 64, kernel_size=3, stride=2, padding=1),
            )

        def forward(self, x: Any) -> Any:
            return self.seq(x)

    class _MBConv(nn.Module):
        def __init__(self, channels: int, hidden_channels: int) -> None:
            super().__init__()
            self.conv1 = _Conv2dBN(channels, hidden_channels, kernel_size=1)
            self.act1 = nn.GELU()
            self.conv2 = _Conv2dBN(
                hidden_channels,
                hidden_channels,
                kernel_size=3,
                stride=1,
                padding=1,
                groups=hidden_channels,
            )
            self.act2 = nn.GELU()
            self.conv3 = _Conv2dBN(
                hidden_channels,
                channels,
                kernel_size=1,
                bn_weight_init=0.0,
            )
            self.act3 = nn.GELU()

        def forward(self, x: Any) -> Any:
            shortcut = x
            x = self.act1(self.conv1(x))
            x = self.act2(self.conv2(x))
            x = self.conv3(x)
            x = x + shortcut
            return self.act3(x)

    class _PatchMerging(nn.Module):
        def __init__(
            self,
            input_resolution: tuple[int, int],
            dim: int,
            out_dim: int,
            stride: int,
        ) -> None:
            super().__init__()
            self.input_resolution = input_resolution
            self.dim = dim
            self.out_dim = out_dim
            self.act = nn.GELU()
            self.conv1 = _Conv2dBN(dim, out_dim, kernel_size=1, stride=1, padding=0)
            self.conv2 = _Conv2dBN(
                out_dim,
                out_dim,
                kernel_size=3,
                stride=stride,
                padding=1,
                groups=out_dim,
            )
            self.conv3 = _Conv2dBN(out_dim, out_dim, kernel_size=1, stride=1, padding=0)

        def forward(self, x: Any) -> Any:
            if x.ndim == 3:
                height, width = self.input_resolution
                batch = x.shape[0]
                x = x.reshape(batch, height, width, -1).permute(0, 3, 1, 2)
            x = self.act(self.conv1(x))
            x = self.act(self.conv2(x))
            x = self.conv3(x)
            return x.flatten(2).transpose(1, 2)

    class _ConvLayer(nn.Module):
        def __init__(self) -> None:
            super().__init__()
            self.dim = 64
            self.input_resolution = (256, 256)
            self.depth = 2
            self.blocks = nn.ModuleList([_MBConv(64, 256) for _ in range(2)])
            self.downsample = _PatchMerging((256, 256), dim=64, out_dim=128, stride=2)

        def forward(self, x: Any) -> Any:
            for block in self.blocks:
                x = block(x)
            return self.downsample(x)

    class _Mlp(nn.Module):
        def __init__(self, in_features: int, hidden_features: int) -> None:
            super().__init__()
            self.norm = nn.LayerNorm(in_features)
            self.fc1 = nn.Linear(in_features, hidden_features)
            self.fc2 = nn.Linear(hidden_features, in_features)
            self.act = nn.GELU()

        def forward(self, x: Any) -> Any:
            x = self.norm(x)
            x = self.fc1(x)
            x = self.act(x)
            return self.fc2(x)

    class _Attention(nn.Module):
        def __init__(
            self,
            dim: int,
            key_dim: int,
            num_heads: int,
            resolution: tuple[int, int],
        ) -> None:
            super().__init__()
            self.num_heads = num_heads
            self.scale = key_dim**-0.5
            self.key_dim = key_dim
            self.dim = dim
            self.norm = nn.LayerNorm(dim)
            self.qkv = nn.Linear(dim, dim * 3)
            self.proj = nn.Linear(dim, dim)

            points = list(itertools.product(range(resolution[0]), range(resolution[1])))
            num_points = len(points)
            attention_offsets: dict[tuple[int, int], int] = {}
            idxs: list[int] = []
            for p1 in points:
                for p2 in points:
                    offset = (abs(p1[0] - p2[0]), abs(p1[1] - p2[1]))
                    if offset not in attention_offsets:
                        attention_offsets[offset] = len(attention_offsets)
                    idxs.append(attention_offsets[offset])
            self.attention_biases = nn.Parameter(torch.zeros(num_heads, len(attention_offsets)))
            self.register_buffer(
                "attention_bias_idxs",
                torch.tensor(idxs, dtype=torch.long).view(num_points, num_points),
                persistent=False,
            )

        def forward(self, x: Any) -> Any:
            batch, num_tokens, _ = x.shape
            x = self.norm(x)
            qkv = self.qkv(x)
            q, k, v = qkv.reshape(batch, num_tokens, self.num_heads, -1).split(
                [self.key_dim, self.key_dim, self.key_dim], dim=3
            )
            q = q.permute(0, 2, 1, 3)
            k = k.permute(0, 2, 1, 3)
            v = v.permute(0, 2, 1, 3)

            # Index live attention_biases every forward so eval mode never holds a stale cache.
            attn = (q @ k.transpose(-2, -1)) * self.scale + self.attention_biases[
                :, self.attention_bias_idxs
            ]
            attn = attn.softmax(dim=-1)
            x = (attn @ v).transpose(1, 2).reshape(batch, num_tokens, self.dim)
            return self.proj(x)

    class _TinyViTBlock(nn.Module):
        def __init__(
            self,
            dim: int,
            input_resolution: tuple[int, int],
            num_heads: int,
            window_size: int,
        ) -> None:
            super().__init__()
            self.dim = dim
            self.input_resolution = input_resolution
            self.num_heads = num_heads
            self.window_size = window_size
            head_dim = dim // num_heads

            self.attn = _Attention(
                dim=dim,
                key_dim=head_dim,
                num_heads=num_heads,
                resolution=(window_size, window_size),
            )
            self.mlp = _Mlp(in_features=dim, hidden_features=dim * 4)
            self.local_conv = _Conv2dBN(
                dim,
                dim,
                kernel_size=3,
                stride=1,
                padding=1,
                groups=dim,
            )

        def forward(self, x: Any) -> Any:
            height, width = self.input_resolution
            batch, length, channels = x.shape
            if length != height * width or channels != self.dim:
                raise ValueError(
                    f"Expected block input shape (B, {height * width}, {self.dim}), "
                    f"got {tuple(x.shape)}"
                )
            res_x = x
            if height == self.window_size and width == self.window_size:
                x = self.attn(x)
            else:
                x = x.reshape(batch, height, width, channels)
                pad_b = (self.window_size - height % self.window_size) % self.window_size
                pad_r = (self.window_size - width % self.window_size) % self.window_size
                padding = pad_b > 0 or pad_r > 0

                if padding:
                    x = functional.pad(x, (0, 0, 0, pad_r, 0, pad_b))

                padded_h, padded_w = height + pad_b, width + pad_r
                num_win_h = padded_h // self.window_size
                num_win_w = padded_w // self.window_size
                x = (
                    x.view(
                        batch,
                        num_win_h,
                        self.window_size,
                        num_win_w,
                        self.window_size,
                        channels,
                    )
                    .transpose(2, 3)
                    .reshape(
                        batch * num_win_h * num_win_w,
                        self.window_size * self.window_size,
                        channels,
                    )
                )
                x = self.attn(x)
                x = (
                    x.view(
                        batch,
                        num_win_h,
                        num_win_w,
                        self.window_size,
                        self.window_size,
                        channels,
                    )
                    .transpose(2, 3)
                    .reshape(batch, padded_h, padded_w, channels)
                )
                if padding:
                    x = x[:, :height, :width].contiguous()
                x = x.reshape(batch, length, channels)

            x = res_x + x
            x = x.transpose(1, 2).reshape(batch, channels, height, width)
            x = self.local_conv(x)
            x = x.reshape(batch, channels, length).transpose(1, 2)
            return x + self.mlp(x)

    class _BasicLayer(nn.Module):
        def __init__(
            self,
            dim: int,
            input_resolution: tuple[int, int],
            depth: int,
            num_heads: int,
            window_size: int,
            out_dim: int | None,
            downsample_stride: int | None,
        ) -> None:
            super().__init__()
            self.dim = dim
            self.input_resolution = input_resolution
            self.depth = depth
            self.blocks = nn.ModuleList(
                [
                    _TinyViTBlock(
                        dim=dim,
                        input_resolution=input_resolution,
                        num_heads=num_heads,
                        window_size=window_size,
                    )
                    for _ in range(depth)
                ]
            )
            if out_dim is not None and downsample_stride is not None:
                self.downsample: Any = _PatchMerging(
                    input_resolution,
                    dim=dim,
                    out_dim=out_dim,
                    stride=downsample_stride,
                )
            else:
                self.downsample = None

        def forward(self, x: Any) -> Any:
            for block in self.blocks:
                x = block(x)
            if self.downsample is not None:
                x = self.downsample(x)
            return x

    class TinyViT(nn.Module):
        def __init__(self) -> None:
            super().__init__()
            self.img_size = _IMAGE_SIZE
            self.num_classes = _NUM_CLASSES
            self.depths = _DEPTHS
            self.num_layers = len(_DEPTHS)
            self.patches_resolution = (256, 256)

            self.patch_embed = _PatchEmbed()
            self.layers = nn.ModuleList(
                [
                    _ConvLayer(),
                    _BasicLayer(
                        dim=128,
                        input_resolution=(128, 128),
                        depth=2,
                        num_heads=4,
                        window_size=7,
                        out_dim=160,
                        downsample_stride=2,
                    ),
                    _BasicLayer(
                        dim=160,
                        input_resolution=(64, 64),
                        depth=6,
                        num_heads=5,
                        window_size=14,
                        out_dim=320,
                        downsample_stride=1,
                    ),
                    _BasicLayer(
                        dim=320,
                        input_resolution=(64, 64),
                        depth=2,
                        num_heads=10,
                        window_size=7,
                        out_dim=None,
                        downsample_stride=None,
                    ),
                ]
            )

            # Retained for strict state_dict loading of upstream checkpoints; unused in forward.
            self.norm_head = nn.LayerNorm(320)
            self.head = nn.Linear(320, _NUM_CLASSES)

            self.neck = nn.Sequential(
                nn.Conv2d(320, _PROMPT_EMBED_DIM, kernel_size=1, bias=False),
                layer_norm_2d_cls(_PROMPT_EMBED_DIM),
                nn.Conv2d(
                    _PROMPT_EMBED_DIM,
                    _PROMPT_EMBED_DIM,
                    kernel_size=3,
                    padding=1,
                    bias=False,
                ),
                layer_norm_2d_cls(_PROMPT_EMBED_DIM),
            )

        def forward_features(self, x: Any) -> Any:
            if x.ndim != 4 or tuple(x.shape[1:]) != (3, _IMAGE_SIZE, _IMAGE_SIZE):
                raise ValueError(
                    f"TinyViT expects (B, 3, {_IMAGE_SIZE}, {_IMAGE_SIZE}) input, "
                    f"got {tuple(x.shape)}"
                )
            x = self.patch_embed(x)
            for layer in self.layers:
                x = layer(x)
            batch, _, channels = x.size()
            x = x.reshape(batch, _IMAGE_EMBEDDING_SIZE, _IMAGE_EMBEDDING_SIZE, channels)
            x = x.permute(0, 3, 1, 2)
            return self.neck(x)

        def forward(self, x: Any) -> Any:
            return self.forward_features(x)

    return TinyViT


def build_tiny_sam() -> Sam:
    """Build an unweighted CPU inference-only SAM ViT-T (TinyViT) model.

    Constructs all parameters and buffers on CPU regardless of the caller's global
    default device, without using meta tensors. Callers supply a verified restricted
    ``state_dict`` and invoke ``model.load_state_dict(state, strict=True, assign=True)``
    followed by ``model.eval()``.
    """
    import torch
    from segment_anything.modeling import MaskDecoder, PromptEncoder, Sam, TwoWayTransformer
    from segment_anything.modeling.common import LayerNorm2d

    tiny_vit_cls = _tiny_vit_encoder_class(torch, LayerNorm2d)
    with torch.device("cpu"):
        model = Sam(
            image_encoder=tiny_vit_cls(),
            prompt_encoder=PromptEncoder(
                embed_dim=_PROMPT_EMBED_DIM,
                image_embedding_size=(_IMAGE_EMBEDDING_SIZE, _IMAGE_EMBEDDING_SIZE),
                input_image_size=(_IMAGE_SIZE, _IMAGE_SIZE),
                mask_in_chans=16,
            ),
            mask_decoder=MaskDecoder(
                num_multimask_outputs=3,
                transformer=TwoWayTransformer(
                    depth=2,
                    embedding_dim=_PROMPT_EMBED_DIM,
                    mlp_dim=2048,
                    num_heads=8,
                ),
                transformer_dim=_PROMPT_EMBED_DIM,
                iou_head_depth=3,
                iou_head_hidden_dim=256,
            ),
            pixel_mean=[123.675, 116.28, 103.53],
            pixel_std=[58.395, 57.12, 57.375],
        )
        model.eval()
    return model
