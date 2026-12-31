"""The single prompt-free MobileSAM path used by Root Foundation.

SAM design by Meta Platforms, Inc. and affiliates (Apache-2.0). Reuse
Loci's TinyViT implementation and its notices. No upstream Python modules,
prompts, learned quality estimates or multimask selection are needed.
"""

from __future__ import annotations

import math

from .microsam_tiny import _tiny_vit_encoder_class


def _channel_norm(x, scale, offset):
    # SAM LayerNorm2d reduces the channels of each pixel, in NCHW layout.
    centered = x - x.mean(1, keepdim=True)
    unit = centered / (centered.square().mean(1, keepdim=True) + 1e-6).sqrt()
    return scale[:, None, None] * unit + offset[:, None, None]


def _encode(tile, state, check):
    import torch

    class ChannelNorm(torch.nn.LayerNorm):
        def forward(self, x):
            return _channel_norm(x, self.weight, self.bias)

    # Restore the caller's CPU RNG after constructing unweighted layers. The
    # nonpersistent window-position indices must be real CPU tensors.
    with torch.device("cpu"), torch.random.fork_rng(devices=[]):
        encoder = _tiny_vit_encoder_class(torch, ChannelNorm)()
    weights = {
        k.removeprefix("image_encoder."): v
        for k, v in state.items()
        if k.startswith("image_encoder.")
    }
    encoder.load_state_dict(weights, strict=True, assign=True)
    encoder.eval()
    for layer in encoder.layers:
        for block in layer.blocks:
            block.register_forward_pre_hook(lambda *_: check())
    check()
    return encoder(tile)


def _positions(frequencies):
    import torch

    # Pixel centres, x then y, mapped to [-1, 1] before the Fourier transform.
    axis = (torch.arange(64, device="cpu", dtype=torch.float32) + 0.5) / 32 - 1
    y, x = torch.meshgrid(axis, axis, indexing="ij")
    phase = (torch.stack((x, y), dim=-1) @ frequencies) * (2 * math.pi)
    return torch.cat((phase.sin(), phase.cos()), dim=-1).view(1, 4096, 256)


def _decode(features, state, check):
    import torch
    from torch.nn import functional as f

    def pair(key):
        return state[key + ".weight"], state[key + ".bias"]

    def norm(x, key):
        return f.layer_norm(x, (256,), *pair(key))

    def attend(key, query, keys, values):
        # Eight heads. Cross attention projects to 128 features, self attention to 256.
        def heads(x, projection):
            projected = f.linear(x, *pair(key + "." + projection + "_proj"))
            return projected.reshape(1, x.shape[1], 8, -1).transpose(1, 2)

        q, k, v = heads(query, "q"), heads(keys, "k"), heads(values, "v")
        dots = (q @ k.transpose(-2, -1)) / math.sqrt(q.shape[-1])
        mixed = (dots.softmax(-1) @ v).transpose(1, 2).flatten(2)
        return f.linear(mixed, *pair(key + ".out_proj"))

    position = _positions(state["prompt_encoder.pe_layer.positional_encoding_gaussian_matrix"])
    image = features.flatten(2).transpose(1, 2) + state["prompt_encoder.no_mask_embed.weight"]
    # All five output tokens interact even when only the first mask is read.
    tokens = torch.cat(
        (state["mask_decoder.iou_token.weight"], state["mask_decoder.mask_tokens.weight"])
    )[None]
    queries = tokens
    transformer = "mask_decoder.transformer."
    for i in range(2):
        check()
        layer = f"{transformer}layers.{i}."
        if i == 0:
            queries = attend(layer + "self_attn", queries, queries, queries)
        else:
            q = queries + tokens
            queries = queries + attend(layer + "self_attn", q, q, queries)
        queries = norm(queries, layer + "norm1")
        update = attend(
            layer + "cross_attn_token_to_image", queries + tokens, image + position, image
        )
        queries = norm(queries + update, layer + "norm2")
        hidden = f.linear(queries, *pair(layer + "mlp.lin1")).relu()
        queries = norm(queries + f.linear(hidden, *pair(layer + "mlp.lin2")), layer + "norm3")
        update = attend(
            layer + "cross_attn_image_to_token", image + position, queries + tokens, queries
        )
        image = norm(image + update, layer + "norm4")
    check()
    update = attend(
        transformer + "final_attn_token_to_image", queries + tokens, image + position, image
    )
    queries = norm(queries + update, transformer + "norm_final_attn")

    up = "mask_decoder.output_upscaling."
    plane = image.transpose(1, 2).reshape(1, 256, 64, 64)
    plane = f.conv_transpose2d(plane, *pair(up + "0"), stride=2)
    plane = f.gelu(_channel_norm(plane, *pair(up + "1")))
    plane = f.gelu(f.conv_transpose2d(plane, *pair(up + "3"), stride=2))
    mask = queries[:, 1]
    for i in range(3):
        mask = f.linear(mask, *pair(f"mask_decoder.output_hypernetworks_mlps.0.layers.{i}"))
        if i < 2:
            mask = mask.relu()
    return (mask[:, None] @ plane.flatten(2)).view(1, 1, 256, 256)


def forward(tile, state, check):
    import torch

    features = _encode(tile, state, check)
    check()
    if (
        features.shape != (1, 256, 64, 64)
        or features.dtype != torch.float32
        or features.device.type != "cpu"
        or not torch.isfinite(features).all().item()
    ):
        raise ValueError("Invalid Root Foundation image embedding")
    return _decode(features, state, check)
