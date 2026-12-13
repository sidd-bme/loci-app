"""Unit, contract, graph, cancellation, and NumPy-oracle tests for training_cpsam_ort."""

from __future__ import annotations

import ast
import builtins
import os
import subprocess
import sys
from collections.abc import Mapping
from pathlib import Path
from types import MappingProxyType
from typing import Any

import numpy as np
import pytest
from scipy.special import erf

import loci_engine.training_cpsam_ort as cpsam_ort

PARITY_RTOL = 5e-4
PARITY_ATOL = 1e-4


def _make_asymmetric_tile(seed: int = 101) -> np.ndarray:
    rng = np.random.default_rng(seed)
    yy, xx = np.mgrid[0 : cpsam_ort.TILE, 0 : cpsam_ort.TILE].astype(np.float32)
    y_norm = yy / np.float32(cpsam_ort.TILE - 1)
    x_norm = xx / np.float32(cpsam_ort.TILE - 1)
    tile = rng.standard_normal((cpsam_ort.TILE, cpsam_ort.TILE), dtype=np.float32) * np.float32(0.3)
    tile += np.float32(0.9) * y_norm - np.float32(0.6) * x_norm
    tile[0:5, :] += np.float32(1.8)
    tile[-3:, :] -= np.float32(1.4)
    tile[:, 0:2] += np.float32(2.1)
    tile[:, -6:] -= np.float32(1.1)
    tile[0, 0] = np.float32(3.4)
    tile[cpsam_ort.TILE - 1, cpsam_ort.TILE - 2] = np.float32(-3.2)
    return np.ascontiguousarray(
        tile.reshape(1, 1, cpsam_ort.TILE, cpsam_ort.TILE), dtype=np.float32
    )


def _make_asymmetric_tokens(seed: int = 202) -> np.ndarray:
    rng = np.random.default_rng(seed)
    g, c = cpsam_ort.GRID, cpsam_ort.CHANNELS
    tokens = rng.normal(0.0, 0.35, (1, g, g, c)).astype(np.float32)
    # Uneven edge channels and directional gradients expose axis/transpose mistakes.
    ch_scale = np.linspace(0.3, 1.9, c, dtype=np.float32)
    tokens *= ch_scale[None, None, None, :]
    tokens[:, 0:2, :, : c // 3] += np.float32(1.7)
    tokens[:, -3:, :, c // 2 :] -= np.float32(1.4)
    tokens[:, :, 0:1, ::2] += np.float32(2.0)
    tokens[:, :, -4:, 1::2] -= np.float32(1.2)
    tokens[:, 0, g - 1, 7] = np.float32(4.2)
    tokens[:, g - 2, 1, c - 5] = np.float32(-3.9)
    return np.ascontiguousarray(tokens, dtype=np.float32)


def _make_block_params(rel_pos_length: int, seed: int) -> dict[str, np.ndarray]:
    rng = np.random.default_rng(seed)
    c = cpsam_ort.CHANNELS
    h = cpsam_ort.MLP_HIDDEN
    w = cpsam_ort.HEAD_WIDTH
    # Strongly asymmetric, non-palindromic, distinct h vs w tables catch resize and axis errors.
    ramp = np.linspace(-0.75, 1.15, rel_pos_length, dtype=np.float32)[:, None]
    rel_h = rng.normal(0.0, 0.15, (rel_pos_length, w)).astype(np.float32) + ramp
    rel_w = rng.normal(0.0, 0.15, (rel_pos_length, w)).astype(np.float32) - np.float32(0.8) * ramp
    rel_h[0, :] += np.float32(1.2)
    rel_w[-1, :] -= np.float32(1.1)
    return {
        "norm1.weight": rng.uniform(0.6, 1.4, (c,)).astype(np.float32),
        "norm1.bias": rng.normal(0.0, 0.08, (c,)).astype(np.float32),
        "attn.rel_pos_h": np.ascontiguousarray(rel_h, dtype=np.float32),
        "attn.rel_pos_w": np.ascontiguousarray(rel_w, dtype=np.float32),
        "attn.qkv.weight": rng.normal(0.0, 0.015, (3 * c, c)).astype(np.float32),
        "attn.qkv.bias": rng.normal(0.0, 0.04, (3 * c,)).astype(np.float32),
        "attn.proj.weight": rng.normal(0.0, 0.015, (c, c)).astype(np.float32),
        "attn.proj.bias": rng.normal(0.0, 0.03, (c,)).astype(np.float32),
        "norm2.weight": rng.uniform(0.6, 1.4, (c,)).astype(np.float32),
        "norm2.bias": rng.normal(0.0, 0.08, (c,)).astype(np.float32),
        "mlp.lin1.weight": rng.normal(0.0, 0.015, (h, c)).astype(np.float32),
        "mlp.lin1.bias": rng.normal(0.0, 0.04, (h,)).astype(np.float32),
        "mlp.lin2.weight": rng.normal(0.0, 0.015, (c, h)).astype(np.float32),
        "mlp.lin2.bias": rng.normal(0.0, 0.03, (c,)).astype(np.float32),
    }


def _make_trainable_weights(seed: int = 303) -> dict[str, np.ndarray]:
    rng = np.random.default_rng(seed)
    # Give each of the 4 pixel-shuffle output groups distinct scale/bias to verify CRD ordering.
    out_w = rng.normal(0.0, 0.04, (256, 256, 1, 1)).astype(np.float32)
    out_b = rng.normal(0.0, 0.1, (256,)).astype(np.float32)
    for head_idx, shift in enumerate((0.4, -1.8, 0.25, -0.35)):
        sl = slice(head_idx * 64, (head_idx + 1) * 64)
        out_w[sl] *= np.float32(0.7 + 0.3 * head_idx)
        out_b[sl] += np.float32(shift)
    return {
        "encoder.neck.0.weight": rng.normal(0.0, 0.025, (256, 1024, 1, 1)).astype(np.float32),
        "encoder.neck.1.weight": rng.uniform(-1.3, 1.3, (256,)).astype(np.float32),
        "encoder.neck.1.bias": rng.normal(0.0, 0.12, (256,)).astype(np.float32),
        "encoder.neck.2.weight": rng.normal(0.0, 0.02, (256, 256, 3, 3)).astype(np.float32),
        "encoder.neck.3.weight": rng.uniform(-1.3, 1.3, (256,)).astype(np.float32),
        "encoder.neck.3.bias": rng.normal(0.0, 0.12, (256,)).astype(np.float32),
        "out.weight": np.ascontiguousarray(out_w, dtype=np.float32),
        "out.bias": np.ascontiguousarray(out_b, dtype=np.float32),
    }


def _make_shared_original(
    seed: int = 404,
    *,
    include_unused_original_keys: bool = False,
) -> dict[str, np.ndarray]:
    """Allocate a memory-bounded synthetic original mapping reusing 2 base blocks (~96 MiB)."""

    rng = np.random.default_rng(seed)
    b27 = _make_block_params(cpsam_ort.REL_POS_WINDOW_LENGTH, seed + 1)
    b127 = _make_block_params(cpsam_ort.REL_POS_GLOBAL_LENGTH, seed + 2)
    proj_w = rng.normal(0.0, 0.04, (cpsam_ort.CHANNELS, 3, 8, 8)).astype(np.float32)
    # Non-zero channels 1 & 2 prove the adapter uses only channel 0 as in FrozenGrid.
    proj_w[:, 1:, :, :] = np.float32(12.5)
    original: dict[str, np.ndarray] = {
        "encoder.patch_embed.proj.weight": np.ascontiguousarray(proj_w, dtype=np.float32),
        "encoder.patch_embed.proj.bias": rng.normal(0.0, 0.05, (cpsam_ort.CHANNELS,)).astype(
            np.float32
        ),
        "encoder.pos_embed": rng.normal(
            0.0, 0.1, (1, cpsam_ort.GRID, cpsam_ort.GRID, cpsam_ort.CHANNELS)
        ).astype(np.float32),
    }
    for layer in range(cpsam_ort.LAYER_COUNT):
        prefix = f"encoder.blocks.{layer}."
        base = b127 if cpsam_ort.block_rel_pos_length(layer) == 127 else b27
        for suffix, array in base.items():
            if suffix == "mlp.lin2.bias":
                # Distinct tiny bias per layer so every block index 0..23 matters.
                layer_bias = array + np.float32((layer - 11.5) * 0.004)
                original[prefix + suffix] = np.ascontiguousarray(layer_bias, dtype=np.float32)
            else:
                original[prefix + suffix] = array

    if include_unused_original_keys:
        original["W2"] = np.zeros((192, 3, 8, 8), dtype=np.float32)
        for key, shape in cpsam_ort.TRAINABLE_WEIGHT_SHAPES.items():
            if key.startswith("encoder.neck."):
                original[key] = np.zeros(shape, dtype=np.float32)
        original["out.weight"] = np.zeros((192, 256, 1, 1), dtype=np.float32)
        original["out.bias"] = np.zeros((192,), dtype=np.float32)

    return original


# ---- Independent NumPy reference oracle (no PyTorch) ----


def _np_layer_norm(x: np.ndarray, weight: np.ndarray, bias: np.ndarray) -> np.ndarray:
    x64 = x.astype(np.float64)
    mean = x64.mean(axis=-1, keepdims=True)
    var = np.mean((x64 - mean) ** 2, axis=-1, keepdims=True)
    normed = (x64 - mean) / np.sqrt(var + cpsam_ort.NORM_EPS)
    return (normed * weight.astype(np.float64) + bias.astype(np.float64)).astype(np.float32)


def _np_resize_rel_pos(table: np.ndarray) -> np.ndarray:
    rel_len = table.shape[0]
    span = cpsam_ort.REL_POS_SPAN
    coords = np.clip(
        (np.arange(span, dtype=np.float64) + 0.5) * (rel_len / float(span)) - 0.5,
        0.0,
        float(rel_len - 1),
    )
    lo = np.floor(coords).astype(np.int64)
    hi = np.minimum(lo + 1, rel_len - 1)
    frac = (coords - lo)[:, None]
    resized = table[lo].astype(np.float64) * (1.0 - frac) + table[hi].astype(np.float64) * frac
    ix = np.arange(cpsam_ort.GRID, dtype=np.int64)
    rel_idx = ix[:, None] - ix[None, :] + (cpsam_ort.GRID - 1)
    return resized[rel_idx].astype(np.float32)


def _np_stem(
    tile: np.ndarray,
    proj_weight: np.ndarray,
    proj_bias: np.ndarray,
    pos_embed: np.ndarray,
) -> np.ndarray:
    g, p = cpsam_ort.GRID, cpsam_ort.PATCH_SIZE
    patches = tile[0, 0].reshape(g, p, g, p).transpose(0, 2, 1, 3).reshape(g * g, p * p)
    w_ch0 = proj_weight[:, 0, :, :].reshape(cpsam_ort.CHANNELS, p * p)
    conv = patches.astype(np.float64) @ w_ch0.astype(np.float64).T + proj_bias.astype(np.float64)
    return (conv.reshape(1, g, g, cpsam_ort.CHANNELS) + pos_embed.astype(np.float64)).astype(
        np.float32
    )


def _np_block(x: np.ndarray, params: Mapping[str, np.ndarray]) -> np.ndarray:
    g, h, d, c = cpsam_ort.GRID, cpsam_ort.HEADS, cpsam_ort.HEAD_WIDTH, cpsam_ort.CHANNELS
    t = cpsam_ort.TOKENS
    x2d = x.reshape(t, c)
    norm1 = _np_layer_norm(x2d, params["norm1.weight"], params["norm1.bias"])
    qkv = (
        norm1.astype(np.float64) @ params["attn.qkv.weight"].astype(np.float64).T
        + params["attn.qkv.bias"].astype(np.float64)
    ).astype(np.float32)
    qkv = qkv.reshape(t, 3, h, d).transpose(1, 2, 0, 3)
    q, k, v = qkv[0], qkv[1], qkv[2]
    scores = np.matmul((q * np.float32(d**-0.5)).astype(np.float64), k.transpose(0, 2, 1))
    positions = q.reshape(h, g, g, d).astype(np.float64)
    rel_h = _np_resize_rel_pos(params["attn.rel_pos_h"]).astype(np.float64)
    rel_w = _np_resize_rel_pos(params["attn.rel_pos_w"]).astype(np.float64)
    rows = np.einsum("nyxd,yrd->nyxr", positions, rel_h)
    cols = np.einsum("nyxd,xcd->nyxc", positions, rel_w)
    grid = scores.reshape(h, g, g, g, g) + rows[..., None] + cols[..., None, :]
    logits = grid.reshape(h, t, t)
    shifted = logits - logits.max(axis=2, keepdims=True)
    probs = np.exp(shifted)
    probs /= probs.sum(axis=2, keepdims=True)
    attended = np.matmul(probs, v.astype(np.float64)).transpose(1, 0, 2).reshape(t, c)
    proj = (
        attended @ params["attn.proj.weight"].astype(np.float64).T
        + params["attn.proj.bias"].astype(np.float64)
    ).astype(np.float32)
    skip = (x2d.astype(np.float64) + proj.astype(np.float64)).astype(np.float32)
    norm2 = _np_layer_norm(skip, params["norm2.weight"], params["norm2.bias"])
    fc1 = norm2.astype(np.float64) @ params["mlp.lin1.weight"].astype(np.float64).T + params[
        "mlp.lin1.bias"
    ].astype(np.float64)
    gelu = 0.5 * fc1 * (1.0 + erf(fc1 / np.sqrt(2.0)))
    fc2 = gelu @ params["mlp.lin2.weight"].astype(np.float64).T + params["mlp.lin2.bias"].astype(
        np.float64
    )
    return (skip.astype(np.float64) + fc2).reshape(1, g, g, c).astype(np.float32)


def _np_channel_norm(x: np.ndarray, weight: np.ndarray, bias: np.ndarray) -> np.ndarray:
    nhwc = x.transpose(0, 2, 3, 1)
    return _np_layer_norm(nhwc, weight, bias).transpose(0, 3, 1, 2)


def _np_neck(features: np.ndarray, weights: Mapping[str, np.ndarray]) -> np.ndarray:
    g = cpsam_ort.GRID
    f64 = features.astype(np.float64)
    # 1x1 conv: [1, 1024, 32, 32] -> [1, 256, 32, 32]
    w0 = weights["encoder.neck.0.weight"].reshape(256, 1024).astype(np.float64)
    n0 = (w0 @ f64[0].reshape(1024, g * g)).reshape(1, 256, g, g).astype(np.float32)
    n1 = _np_channel_norm(n0, weights["encoder.neck.1.weight"], weights["encoder.neck.1.bias"])
    # 3x3 pad-1 conv via im2col
    padded = np.pad(n1.astype(np.float64), ((0, 0), (0, 0), (1, 1), (1, 1)), mode="constant")
    w2 = weights["encoder.neck.2.weight"].astype(np.float64)
    n2 = np.zeros((1, 256, g, g), dtype=np.float64)
    for dy in range(3):
        for dx in range(3):
            patch = padded[0, :, dy : dy + g, dx : dx + g].reshape(256, g * g)
            n2[0] += (w2[:, :, dy, dx] @ patch).reshape(256, g, g)
    n3 = _np_channel_norm(
        n2.astype(np.float32), weights["encoder.neck.3.weight"], weights["encoder.neck.3.bias"]
    )
    w_out = weights["out.weight"].reshape(256, 256).astype(np.float64)
    b_out = weights["out.bias"].astype(np.float64)[:, None]
    pre = (w_out @ n3[0].astype(np.float64).reshape(256, g * g) + b_out).reshape(1, 256, g, g)
    # PixelShuffle(8) == CRD DepthToSpace
    r = cpsam_ort.PATCH_SIZE
    return (
        pre.reshape(1, 4, r, r, g, g)
        .transpose(0, 1, 4, 2, 5, 3)
        .reshape(1, 4, g * r, g * r)
        .astype(np.float32)
    )


# ---- Tests ----


def test_import_is_lazy_and_avoids_torch_pickle_onnx() -> None:
    source = Path(cpsam_ort.__file__).read_text(encoding="utf-8")
    tree = ast.parse(source)
    imported: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            imported.update(alias.name.split(".")[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module:
            imported.add(node.module.split(".")[0])
    assert "torch" not in imported
    assert "pickle" not in imported

    engine_src = Path(cpsam_ort.__file__).resolve().parents[1]
    env = {
        **os.environ,
        "PYTHONPATH": str(engine_src),
        "PYTHONDONTWRITEBYTECODE": "1",
    }
    code = (
        "import sys\n"
        "import loci_engine.training_cpsam_ort as m\n"
        "for forbidden in ('torch', 'onnx', 'onnxruntime'):\n"
        "    assert forbidden not in sys.modules, f'unexpectedly imported {forbidden}'\n"
        "assert len(m.expected_original_shapes()) == 339\n"
        "assert len(m.TRAINABLE_WEIGHT_SHAPES) == 8\n"
    )
    completed = subprocess.run(
        [sys.executable, "-B", "-c", code],
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr


def test_expected_shapes_and_table_length_schedule() -> None:
    shapes = cpsam_ort.expected_original_shapes()
    assert len(shapes) == 339
    assert shapes["encoder.patch_embed.proj.weight"] == (1024, 3, 8, 8)
    assert shapes["encoder.patch_embed.proj.bias"] == (1024,)
    assert shapes["encoder.pos_embed"] == (1, 32, 32, 1024)
    global_layers = {5, 11, 17, 23}
    for layer in range(24):
        expected_len = 127 if layer in global_layers else 27
        assert cpsam_ort.block_rel_pos_length(layer) == expected_len
        assert shapes[f"encoder.blocks.{layer}.attn.rel_pos_h"] == (expected_len, 64)
        assert shapes[f"encoder.blocks.{layer}.attn.rel_pos_w"] == (expected_len, 64)

    with pytest.raises(cpsam_ort.CpsamOrtError):
        cpsam_ort.block_rel_pos_length(-1)
    with pytest.raises(cpsam_ort.CpsamOrtError):
        cpsam_ort.block_rel_pos_length(24)
    with pytest.raises(cpsam_ort.CpsamOrtError):
        cpsam_ort.block_rel_pos_length(True)
    with pytest.raises(cpsam_ort.CpsamOrtError):
        cpsam_ort.block_weight_shapes(63)


def test_validation_rejects_bad_original_weights_and_check() -> None:
    original = _make_shared_original(seed=10)
    weights = _make_trainable_weights(seed=11)

    with pytest.raises(cpsam_ort.CpsamOrtError, match="check must be callable"):
        cpsam_ort.create_predictor(original, weights, check="not_callable")  # type: ignore[arg-type]

    with pytest.raises(cpsam_ort.CpsamOrtError, match="original must be a mapping"):
        cpsam_ort.create_predictor([], weights)  # type: ignore[arg-type]

    with pytest.raises(cpsam_ort.CpsamOrtError, match="weights must be a mapping"):
        cpsam_ort.create_predictor(original, [])  # type: ignore[arg-type]

    missing_orig = dict(original)
    missing_orig.pop("encoder.blocks.5.attn.rel_pos_h")
    with pytest.raises(cpsam_ort.CpsamOrtError, match="missing required frozen encoder keys"):
        cpsam_ort.create_predictor(missing_orig, weights)

    swapped_table = dict(original)
    swapped_table["encoder.blocks.5.attn.rel_pos_h"] = original["encoder.blocks.0.attn.rel_pos_h"]
    with pytest.raises(cpsam_ort.CpsamOrtError, match="must have shape"):
        cpsam_ort.create_predictor(swapped_table, weights)

    non_finite_orig = dict(original)
    bad_bias = original["encoder.patch_embed.proj.bias"].copy()
    bad_bias[3] = np.nan
    non_finite_orig["encoder.patch_embed.proj.bias"] = bad_bias
    with pytest.raises(cpsam_ort.CpsamOrtError, match="non-finite"):
        cpsam_ort.create_predictor(non_finite_orig, weights)

    extra_weight = {**weights, "unexpected": np.zeros((1,), dtype=np.float32)}
    with pytest.raises(cpsam_ort.CpsamOrtError, match="unexpected keys"):
        cpsam_ort.create_predictor(original, extra_weight)

    missing_weight = dict(weights)
    missing_weight.pop("out.bias")
    with pytest.raises(cpsam_ort.CpsamOrtError, match="missing keys"):
        cpsam_ort.create_predictor(original, missing_weight)

    wrong_dtype = {**weights, "out.bias": weights["out.bias"].astype(np.float64)}
    with pytest.raises(cpsam_ort.CpsamOrtError, match="dtype float32"):
        cpsam_ort.create_predictor(original, wrong_dtype)

    masked_weight = {**weights, "out.bias": np.ma.array(weights["out.bias"], mask=False)}
    with pytest.raises(cpsam_ort.CpsamOrtError, match="numpy.ndarray"):
        cpsam_ort.create_predictor(original, masked_weight)  # type: ignore[arg-type]

    bad_key_weight: dict[Any, Any] = {**weights, 42: np.zeros((1,), dtype=np.float32)}
    with pytest.raises(cpsam_ort.CpsamOrtError, match="keys must be strings"):
        cpsam_ort.create_predictor(original, bad_key_weight)


@pytest.mark.parametrize("missing_pkg", ["onnx", "onnxruntime"])
def test_handles_absent_optional_dependencies_gracefully(
    monkeypatch: pytest.MonkeyPatch,
    missing_pkg: str,
) -> None:
    original = _make_shared_original(seed=20)
    weights = _make_trainable_weights(seed=21)
    real_import = builtins.__import__

    def fake_import(name: str, *args: Any, **kwargs: Any) -> Any:
        if name == missing_pkg or name.startswith(missing_pkg + "."):
            raise ImportError(f"simulated missing {missing_pkg}")
        return real_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", fake_import)
    with pytest.raises(RuntimeError, match=missing_pkg):
        cpsam_ort.create_predictor(original, weights)


def _max_rss_mib() -> float:
    from loci_engine.training_fit import _memory

    peak = _memory("cpu")["peak_rss_bytes"]
    assert peak and peak > 0
    return peak / 1024**2


def test_onnx_graphs_are_deterministic_standard_and_weight_free() -> None:
    onnx = pytest.importorskip("onnx")

    graphs = [
        ("stem", lambda: cpsam_ort._build_stem_graph(onnx)),
        ("block_27", lambda: cpsam_ort._build_block_graph(onnx, 27)),
        ("block_127", lambda: cpsam_ort._build_block_graph(onnx, 127)),
        ("neck", lambda: cpsam_ort._build_neck_graph(onnx)),
    ]
    for label, builder in graphs:
        first_bytes, _, _ = builder()
        second_bytes, _, _ = builder()
        assert first_bytes == second_bytes, f"{label} serialization is not deterministic"
        # No large weight initializers may ever be serialized into the graph protobuf.
        assert len(first_bytes) < 32 * 1024, f"{label} graph unexpectedly large: {len(first_bytes)}"
        model = onnx.load_from_string(first_bytes)
        assert not model.functions
        assert not model.graph.sparse_initializer
        for node in model.graph.node:
            assert node.domain in {"", "ai.onnx"}
            assert node.op_type in cpsam_ort._ALLOWED_ONNX_OPERATORS

    # Verify _verify_onnx_model rejects custom domains, disallowed ops, and external data.
    stem_bytes, stem_in, stem_out = cpsam_ort._build_stem_graph(onnx)
    bad_domain = onnx.load_from_string(stem_bytes)
    bad_domain.graph.node[0].domain = "com.microsoft"
    with pytest.raises(cpsam_ort.CpsamOrtError, match="Custom ONNX operator domain"):
        cpsam_ort._verify_onnx_model(
            bad_domain, onnx=onnx, expected_inputs=stem_in, expected_outputs=stem_out
        )

    bad_op = onnx.load_from_string(stem_bytes)
    bad_op.graph.node[0].op_type = "Loop"
    with pytest.raises(cpsam_ort.CpsamOrtError, match="Unexpected ONNX operator"):
        cpsam_ort._verify_onnx_model(
            bad_op, onnx=onnx, expected_inputs=stem_in, expected_outputs=stem_out
        )

    bad_ext = onnx.load_from_string(stem_bytes)
    ext_tensor = onnx.numpy_helper.from_array(np.array([1.0], dtype=np.float32), "ext")
    ext_tensor.data_location = onnx.TensorProto.EXTERNAL
    bad_ext.graph.initializer.append(ext_tensor)
    with pytest.raises(cpsam_ort.CpsamOrtError, match="External ONNX tensor data"):
        cpsam_ort._verify_onnx_model(
            bad_ext, onnx=onnx, expected_inputs=stem_in, expected_outputs=stem_out
        )


def test_ort_session_options_telemetry_off_and_missing_cpu_ep(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pytest.importorskip("onnx")
    ort = pytest.importorskip("onnxruntime")

    original = _make_shared_original(seed=30)
    weights = _make_trainable_weights(seed=31)

    telemetry_calls = 0
    captured_options: list[Any] = []
    captured_providers: list[Any] = []
    real_disable = ort.disable_telemetry_events
    real_session = ort.InferenceSession

    def spy_disable() -> None:
        nonlocal telemetry_calls
        telemetry_calls += 1
        real_disable()

    def spy_session(graph_bytes: bytes, *, sess_options: Any, providers: Any) -> Any:
        captured_options.append(sess_options)
        captured_providers.append(list(providers))
        return real_session(graph_bytes, sess_options=sess_options, providers=providers)

    monkeypatch.setattr(ort, "disable_telemetry_events", spy_disable)
    monkeypatch.setattr(ort, "InferenceSession", spy_session)

    cpsam_ort.create_predictor(original, weights)
    assert telemetry_calls == 1
    assert len(captured_options) == 4  # stem + block(27) + block(127) + neck
    assert captured_providers == [["CPUExecutionProvider"]] * 4
    for opts in captured_options:
        assert opts.execution_mode == ort.ExecutionMode.ORT_SEQUENTIAL
        assert opts.intra_op_num_threads == 4
        assert opts.get_session_config_entry("session.intra_op.allow_spinning") == "0"
        assert opts.inter_op_num_threads == 1
        assert opts.enable_cpu_mem_arena is False
        assert opts.enable_mem_pattern is False
        assert opts.graph_optimization_level == ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
        assert opts.use_deterministic_compute is True

    monkeypatch.setattr(ort, "get_available_providers", lambda: [])
    with pytest.raises(RuntimeError, match="CPUExecutionProvider"):
        cpsam_ort.create_predictor(original, weights)


def test_stem_block_and_neck_match_independent_numpy_oracle() -> None:
    onnx = pytest.importorskip("onnx")
    ort = pytest.importorskip("onnxruntime")
    ort.disable_telemetry_events()

    # 1. Stem: verify channel-0 projection ignores non-zero channels 1 and 2.
    stem_bytes, stem_in, stem_out = cpsam_ort._build_stem_graph(onnx)
    stem_sess = cpsam_ort._create_cpu_session(
        stem_bytes, ort=ort, expected_inputs=stem_in, expected_outputs=stem_out
    )
    tile = _make_asymmetric_tile(seed=51)
    rng = np.random.default_rng(52)
    proj_w = rng.normal(0.0, 0.05, (1024, 3, 8, 8)).astype(np.float32)
    proj_w[:, 1:, :, :] = np.float32(99.0)
    proj_b = rng.normal(0.0, 0.05, (1024,)).astype(np.float32)
    pos_embed = rng.normal(0.0, 0.1, (1, 32, 32, 1024)).astype(np.float32)

    stem_expected = _np_stem(tile, proj_w, proj_b, pos_embed)
    stem_actual = stem_sess.run(
        ["tokens"],
        {
            "tile": tile,
            "patch_embed.proj.weight": np.ascontiguousarray(proj_w[:, :1, :, :]),
            "patch_embed.proj.bias": proj_b,
            "pos_embed": pos_embed,
        },
    )[0]
    np.testing.assert_allclose(stem_actual, stem_expected, rtol=PARITY_RTOL, atol=PARITY_ATOL)

    # 2. Individual transformer blocks for BOTH table lengths (27 and 127) and uneven edges.
    tokens = _make_asymmetric_tokens(seed=53)
    for rel_len in cpsam_ort.REL_POS_LENGTHS:
        block_bytes, block_in, block_out = cpsam_ort._build_block_graph(onnx, rel_len)
        block_sess = cpsam_ort._create_cpu_session(
            block_bytes, ort=ort, expected_inputs=block_in, expected_outputs=block_out
        )
        params = _make_block_params(rel_len, seed=54 + rel_len)
        expected_y = _np_block(tokens, params)
        actual_y = block_sess.run(["y"], {"x": tokens, **params})[0]
        np.testing.assert_allclose(actual_y, expected_y, rtol=PARITY_RTOL, atol=PARITY_ATOL)

        # Orientation sensitivity check: swapping rel_pos_h and rel_pos_w must fail parity.
        swapped = {
            **params,
            "attn.rel_pos_h": params["attn.rel_pos_w"],
            "attn.rel_pos_w": params["attn.rel_pos_h"],
        }
        swapped_y = block_sess.run(["y"], {"x": tokens, **swapped})[0]
        assert float(np.abs(swapped_y - expected_y).max()) > 1e-2

    # 3. Neck + out + pixel_shuffle with uneven edge channels and 4 distinct head offsets.
    neck_bytes, neck_in, neck_out = cpsam_ort._build_neck_graph(onnx)
    neck_sess = cpsam_ort._create_cpu_session(
        neck_bytes, ort=ort, expected_inputs=neck_in, expected_outputs=neck_out
    )
    features = np.ascontiguousarray(np.moveaxis(tokens, -1, 1))
    weights = _make_trainable_weights(seed=55)
    expected_logits = _np_neck(features, weights)
    actual_logits = neck_sess.run(["logits"], {"features": features, **weights})[0]
    np.testing.assert_allclose(actual_logits, expected_logits, rtol=PARITY_RTOL, atol=PARITY_ATOL)


def test_create_predictor_end_to_end_determinism_cancellation_and_memory() -> None:
    pytest.importorskip("onnx")
    pytest.importorskip("onnxruntime")

    rss_before_mib = _max_rss_mib()
    original = MappingProxyType(_make_shared_original(seed=77, include_unused_original_keys=True))
    assert len(original) == 348
    weights = MappingProxyType(_make_trainable_weights(seed=78))
    tile = _make_asymmetric_tile(seed=79)

    # Check cancellation stops cleanly before the requested block index.
    cancel_calls = 0

    def cancel_on_fourth() -> None:
        nonlocal cancel_calls
        cancel_calls += 1
        if cancel_calls == 4:
            raise InterruptedError("cancelled mid-encoder")

    cancelling_predict = cpsam_ort.create_predictor(original, weights, check=cancel_on_fourth)
    with pytest.raises(InterruptedError, match="cancelled mid-encoder"):
        cancelling_predict(tile)
    assert cancel_calls == 4

    # Full 24-block run with call counting and input validation.
    block_checks = 0

    def count_check() -> None:
        nonlocal block_checks
        block_checks += 1

    predict = cpsam_ort.create_predictor(original, weights, check=count_check)

    # Reject bad tiles before running any blocks.
    with pytest.raises(cpsam_ort.CpsamOrtError, match="must be C-contiguous"):
        predict(tile.transpose(0, 1, 3, 2))
    with pytest.raises(cpsam_ort.CpsamOrtError, match="must have shape"):
        predict(np.zeros((1, 3, 256, 256), dtype=np.float32))
    with pytest.raises(cpsam_ort.CpsamOrtError, match="dtype float32"):
        predict(tile.astype(np.float64))
    nan_tile = tile.copy()
    nan_tile[0, 0, 10, 10] = np.nan
    with pytest.raises(cpsam_ort.CpsamOrtError, match="non-finite"):
        predict(nan_tile)
    assert block_checks == 0

    first = predict(tile)
    assert block_checks == cpsam_ort.LAYER_COUNT
    second = predict(tile)
    assert block_checks == 2 * cpsam_ort.LAYER_COUNT

    assert first.shape == (1, 4, 256, 256)
    assert first.dtype == np.float32
    assert first.flags.c_contiguous
    assert np.isfinite(first).all()
    assert np.array_equal(first, second)

    # Verify against independent NumPy 24-block reference.
    z = _np_stem(
        tile,
        original["encoder.patch_embed.proj.weight"],
        original["encoder.patch_embed.proj.bias"],
        original["encoder.pos_embed"],
    )
    for layer in range(cpsam_ort.LAYER_COUNT):
        prefix = f"encoder.blocks.{layer}."
        block_params = {
            suffix: original[prefix + suffix] for suffix in cpsam_ort._BLOCK_PARAM_NAMES
        }
        z = _np_block(z, block_params)
    expected = _np_neck(np.moveaxis(z, -1, 1), weights)
    np.testing.assert_allclose(first, expected, rtol=PARITY_RTOL, atol=PARITY_ATOL)

    # Fail closed if extreme finite weights overflow logits to non-finite values.
    overflow_weights = {
        **weights,
        "encoder.neck.3.bias": np.full((256,), 10.0, dtype=np.float32),
        "out.weight": np.full((256, 256, 1, 1), 1e38, dtype=np.float32),
    }
    overflow_predict = cpsam_ort.create_predictor(original, overflow_weights)
    with pytest.raises(cpsam_ort.CpsamOrtError, match="non-finite"):
        overflow_predict(tile)

    # Bounded test memory beyond imports (< 600 MiB).
    rss_after_mib = _max_rss_mib()
    assert rss_after_mib - rss_before_mib < 600.0
