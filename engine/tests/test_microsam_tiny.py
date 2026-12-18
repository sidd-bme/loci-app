from __future__ import annotations

import inspect
import os
import subprocess
import sys
from pathlib import Path

import pytest

_SRC_DIR = Path(__file__).resolve().parents[1] / "src"


def _require_optional_runtime():
    torch = pytest.importorskip("torch")
    segment_anything = pytest.importorskip("segment_anything")
    return torch, segment_anything


def test_import_does_not_require_or_load_torch_or_segment_anything() -> None:
    script = """
import builtins
import sys

blocked = {"torch", "segment_anything", "timm"}
real_import = builtins.__import__

def guarded_import(name, globals=None, locals=None, fromlist=(), level=0):
    root = name.split(".", 1)[0]
    if root in blocked:
        raise ImportError(f"blocked optional import: {name}")
    return real_import(name, globals, locals, fromlist, level)

builtins.__import__ = guarded_import
import loci_engine.microsam_tiny as mod

assert hasattr(mod, "build_tiny_sam")
assert callable(mod.build_tiny_sam)
for forbidden in blocked:
    assert forbidden not in sys.modules
"""
    env = {
        **os.environ,
        "PYTHONDONTWRITEBYTECODE": "1",
        "PYTHONPATH": str(_SRC_DIR),
    }
    proc = subprocess.run(
        [sys.executable, "-B", "-c", script],
        capture_output=True,
        text=True,
        env=env,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr or proc.stdout


def test_public_surface_is_minimal_and_unweighted() -> None:
    from loci_engine import microsam_tiny

    assert microsam_tiny.__all__ == ["build_tiny_sam"]
    sig = inspect.signature(microsam_tiny.build_tiny_sam)
    assert len(sig.parameters) == 0
    for forbidden in ("sam_model_registry", "register_tiny_vit_model", "load_checkpoint"):
        assert not hasattr(microsam_tiny, forbidden)


def test_build_tiny_sam_constructs_on_cpu_regardless_of_default_device() -> None:
    torch, segment_anything = _require_optional_runtime()
    from loci_engine.microsam_tiny import build_tiny_sam

    torch.set_default_device("meta")
    try:
        model_from_global = build_tiny_sam()
    finally:
        torch.set_default_device(None)

    with torch.device("meta"):
        model_from_ctx = build_tiny_sam()

    for model in (model_from_global, model_from_ctx):
        assert isinstance(model, segment_anything.modeling.Sam)
        assert model.training is False
        assert model.device.type == "cpu"
        assert model.image_encoder.img_size == 1024
        assert all(p.device.type == "cpu" and not p.is_meta for p in model.parameters())
        assert all(b.device.type == "cpu" and not b.is_meta for b in model.buffers())

    assert type(model_from_global.image_encoder) is type(model_from_ctx.image_encoder)


def test_state_dict_keys_shapes_and_strict_assign_reload() -> None:
    torch, _ = _require_optional_runtime()
    from loci_engine.microsam_tiny import build_tiny_sam

    model = build_tiny_sam()
    encoder_state = model.image_encoder.state_dict()
    full_state = model.state_dict()

    # Exact MobileSAM / TinyViT-5M image encoder key count (including unused classification head).
    assert len(encoder_state) == 302
    assert tuple(encoder_state["patch_embed.seq.0.c.weight"].shape) == (32, 3, 3, 3)
    assert tuple(encoder_state["patch_embed.seq.2.c.weight"].shape) == (64, 32, 3, 3)
    assert tuple(encoder_state["layers.0.blocks.0.conv1.c.weight"].shape) == (256, 64, 1, 1)
    assert tuple(encoder_state["layers.0.downsample.conv2.c.weight"].shape) == (128, 1, 3, 3)
    assert model.image_encoder.layers[0].downsample.conv2.c.stride == (2, 2)
    assert tuple(encoder_state["layers.1.blocks.0.attn.attention_biases"].shape) == (4, 49)
    assert tuple(encoder_state["layers.1.downsample.conv2.c.weight"].shape) == (160, 1, 3, 3)
    assert model.image_encoder.layers[1].downsample.conv2.c.stride == (2, 2)
    assert tuple(encoder_state["layers.2.blocks.0.attn.attention_biases"].shape) == (5, 196)
    assert tuple(encoder_state["layers.2.downsample.conv2.c.weight"].shape) == (320, 1, 3, 3)
    assert model.image_encoder.layers[2].downsample.conv2.c.stride == (1, 1)
    assert tuple(encoder_state["layers.3.blocks.0.attn.attention_biases"].shape) == (10, 49)
    assert model.image_encoder.layers[3].downsample is None

    # Unused classification head keys must remain present for strict upstream state loading.
    assert tuple(encoder_state["norm_head.weight"].shape) == (320,)
    assert tuple(encoder_state["norm_head.bias"].shape) == (320,)
    assert tuple(encoder_state["head.weight"].shape) == (1000, 320)
    assert tuple(encoder_state["head.bias"].shape) == (1000,)

    # Neck projection keys matching SAM prompt embedding dimension (256).
    assert tuple(encoder_state["neck.0.weight"].shape) == (256, 320, 1, 1)
    assert tuple(encoder_state["neck.1.weight"].shape) == (256,)
    assert tuple(encoder_state["neck.2.weight"].shape) == (256, 256, 3, 3)
    assert tuple(encoder_state["neck.3.weight"].shape) == (256,)

    # Non-persistent buffers and legacy eval cache must not appear in state_dict.
    assert "pixel_mean" not in full_state
    assert "pixel_std" not in full_state
    assert not any(key.endswith(".attention_bias_idxs") for key in full_state)
    assert not any(key.endswith(".ab") for key in full_state)

    # Strict reload with assign=True must bind the supplied tensors directly.
    replacement = {}
    for idx, (key, tensor) in enumerate(full_state.items()):
        if tensor.is_floating_point():
            fill = float((idx % 17) - 8) * 0.01
            replacement[key] = torch.full_like(tensor, fill)
        else:
            replacement[key] = tensor.clone() + 1

    incompatible = model.load_state_dict(replacement, strict=True, assign=True)
    assert incompatible.missing_keys == []
    assert incompatible.unexpected_keys == []
    model.eval()

    reloaded_state = model.state_dict()
    for key, expected in replacement.items():
        actual = reloaded_state[key]
        assert torch.equal(actual, expected)
        assert actual.data_ptr() == expected.data_ptr()
    assert all(b.device.type == "cpu" and not b.is_meta for b in model.buffers())

    # Strict loading must fail closed when unused classification weights are missing or extra.
    missing_head = dict(replacement)
    missing_head.pop("image_encoder.head.weight")
    with pytest.raises(RuntimeError):
        model.load_state_dict(missing_head, strict=True, assign=True)

    extra_key = {**replacement, "image_encoder.unexpected": torch.zeros(1)}
    with pytest.raises(RuntimeError):
        model.load_state_dict(extra_key, strict=True, assign=True)
    del missing_head, extra_key, replacement, full_state, encoder_state, model


def test_attention_contract_exact_arithmetic_and_bias_refresh() -> None:
    torch, _ = _require_optional_runtime()
    from loci_engine.microsam_tiny import build_tiny_sam

    model = build_tiny_sam()
    model.eval()

    generator = torch.Generator(device="cpu").manual_seed(2026)

    def _expected_offset_indices(window_size: int):
        points = [(r, c) for r in range(window_size) for c in range(window_size)]
        offsets: dict[tuple[int, int], int] = {}
        idxs: list[int] = []
        for r1, c1 in points:
            for r2, c2 in points:
                offset = (abs(r1 - r2), abs(c1 - c2))
                if offset not in offsets:
                    offsets[offset] = len(offsets)
                idxs.append(offsets[offset])
        num_points = len(points)
        return torch.tensor(idxs, dtype=torch.long).view(num_points, num_points)

    def _reference_attention(attn_mod, x):
        batch, num_tokens, _ = x.shape
        x_norm = attn_mod.norm(x)
        qkv = attn_mod.qkv(x_norm)
        q, k, v = qkv.reshape(batch, num_tokens, attn_mod.num_heads, -1).split(
            [attn_mod.key_dim, attn_mod.key_dim, attn_mod.key_dim], dim=3
        )
        q = q.permute(0, 2, 1, 3)
        k = k.permute(0, 2, 1, 3)
        v = v.permute(0, 2, 1, 3)
        bias = attn_mod.attention_biases[:, attn_mod.attention_bias_idxs]
        scores = (q @ k.transpose(-2, -1)) * (attn_mod.key_dim**-0.5) + bias
        weights = scores.softmax(dim=-1)
        out = (weights @ v).transpose(1, 2).reshape(batch, num_tokens, attn_mod.dim)
        return attn_mod.proj(out)

    for layer_idx, window_size, num_heads, dim in (
        (1, 7, 4, 128),
        (2, 14, 5, 160),
        (3, 7, 10, 320),
    ):
        attn = model.image_encoder.layers[layer_idx].blocks[0].attn
        assert not hasattr(attn, "ab")
        idxs = attn.attention_bias_idxs
        num_tokens = window_size * window_size
        assert idxs.dtype == torch.long
        assert idxs.device.type == "cpu"
        assert tuple(idxs.shape) == (num_tokens, num_tokens)
        assert torch.equal(idxs, _expected_offset_indices(window_size))
        assert torch.equal(idxs, idxs.T)
        assert torch.all(torch.diagonal(idxs) == 0)
        assert tuple(attn.attention_biases.shape) == (num_heads, num_tokens)

        x = torch.randn((1, num_tokens, dim), generator=generator)
        with torch.inference_mode():
            y_initial = attn(x)
            ref_initial = _reference_attention(attn, x)
        assert torch.allclose(y_initial, ref_initial, atol=1e-6, rtol=1e-5)

        # Reload with assign=True while remaining in eval() mode (never calling .eval() again).
        updated = {k: v.clone() for k, v in attn.state_dict().items()}
        updated["attention_biases"] = (
            torch.randn((num_heads, num_tokens), generator=generator) * 2.5
        )
        attn.load_state_dict(updated, strict=True, assign=True)
        assert attn.training is False
        assert not hasattr(attn, "ab")

        with torch.inference_mode():
            y_reloaded = attn(x)
            ref_reloaded = _reference_attention(attn, x)
        assert not torch.allclose(y_initial, y_reloaded, atol=1e-4)
        assert torch.allclose(y_reloaded, ref_reloaded, atol=1e-6, rtol=1e-5)

        # Non-uniform in-place parameter mutation in eval mode must take effect immediately.
        delta = torch.randn((num_heads, num_tokens), generator=generator) * 2.0
        with torch.no_grad():
            attn.attention_biases.add_(delta)
            y_mutated = attn(x)
            ref_mutated = _reference_attention(attn, x)
        assert not torch.allclose(y_reloaded, y_mutated, atol=1e-4)
        assert torch.allclose(y_mutated, ref_mutated, atol=1e-6, rtol=1e-5)

        # Toggling train() / eval() must never create a stale cache or alter output.
        attn.train(True)
        attn.eval()
        assert not hasattr(attn, "ab")
        with torch.inference_mode():
            y_after_toggle = attn(x)
        assert torch.equal(y_mutated, y_after_toggle)


def test_end_to_end_forward_shapes_unused_head_and_stage_reload() -> None:
    torch, _ = _require_optional_runtime()
    from loci_engine.microsam_tiny import build_tiny_sam

    model = build_tiny_sam()
    model.eval()

    # Fail closed on non-1024 spatial inputs or non-RGB channel counts.
    with torch.inference_mode():
        with pytest.raises(ValueError, match="1024"):
            model.image_encoder(torch.zeros((1, 3, 512, 512)))
        with pytest.raises(ValueError, match="1024"):
            model.image_encoder(torch.zeros((1, 1, 1024, 1024)))

    # Assert unused classification modules are never invoked during forward.
    def _fail_if_called(_module, _inputs):
        raise AssertionError("Unused classification head must not execute during forward")

    h_norm = model.image_encoder.norm_head.register_forward_pre_hook(_fail_if_called)
    h_head = model.image_encoder.head.register_forward_pre_hook(_fail_if_called)
    try:
        generator = torch.Generator(device="cpu").manual_seed(7)
        image = torch.randn((1, 3, 1024, 1024), generator=generator)
        with torch.inference_mode():
            embeddings = model.image_encoder(image)
            assert tuple(embeddings.shape) == (1, 256, 64, 64)
            assert embeddings.dtype == torch.float32
            assert embeddings.device.type == "cpu"
            assert bool(torch.isfinite(embeddings).all())

            box = torch.tensor([[100.0, 120.0, 320.0, 410.0]], dtype=torch.float32)
            sparse_pe, dense_pe = model.prompt_encoder(points=None, boxes=box, masks=None)
            low_res_masks, iou_preds = model.mask_decoder(
                image_embeddings=embeddings,
                image_pe=model.prompt_encoder.get_dense_pe(),
                sparse_prompt_embeddings=sparse_pe,
                dense_prompt_embeddings=dense_pe,
                multimask_output=False,
            )
            assert tuple(low_res_masks.shape) == (1, 1, 256, 256)
            assert tuple(iou_preds.shape) == (1, 1)
            assert bool(torch.isfinite(low_res_masks).all())
            assert bool(torch.isfinite(iou_preds).all())
    finally:
        h_norm.remove()
        h_head.remove()

    # Exact reload determinism on the final stage + neck without a second 1024x1024 pass.
    stage3 = model.image_encoder.layers[3]
    neck = model.image_encoder.neck
    stage3_input = torch.randn((1, 64 * 64, 320), generator=generator)
    saved_state = {k: v.clone() for k, v in model.state_dict().items()}
    with torch.inference_mode():
        feat_before = stage3(stage3_input).reshape(1, 64, 64, 320).permute(0, 3, 1, 2)
        out_before = neck(feat_before)

    model.load_state_dict(saved_state, strict=True, assign=True)
    model.eval()
    with torch.inference_mode():
        feat_reloaded = stage3(stage3_input).reshape(1, 64, 64, 320).permute(0, 3, 1, 2)
        out_reloaded = neck(feat_reloaded)
    assert torch.equal(out_before, out_reloaded)
