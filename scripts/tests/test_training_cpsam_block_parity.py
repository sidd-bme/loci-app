"""PyTorch vs ONNX Runtime CPU parity and timing checks for Cellpose-SAM adaptation."""

from __future__ import annotations

import os
import sys
import time
from pathlib import Path
from typing import Any

import numpy as np
import pytest

os.environ["ORT_DISABLE_TELEMETRY"] = "1"

# Gate optional dependencies before importing engine or PyTorch reference modules.
torch = pytest.importorskip("torch")
onnx = pytest.importorskip("onnx")
ort = pytest.importorskip("onnxruntime")

_REPO_ROOT = Path(__file__).resolve().parents[2]
_ENGINE_SRC = str(_REPO_ROOT / "engine" / "src")
if _ENGINE_SRC not in sys.path:
    sys.path.insert(0, _ENGINE_SRC)

import loci_engine.training_cpsam_ort as cpsam_ort  # noqa: E402

cpsam_data = pytest.importorskip("loci_engine.training_cpsam_data")
cpsam_torch = pytest.importorskip("loci_engine.training_cpsam_torch")

PARITY_RTOL = 5e-4
PARITY_ATOL = 1e-4


def _max_rss_mib() -> float:
    try:
        import resource
    except ImportError:
        return float("nan")  # No POSIX memory counter in the Windows diagnostic.
    raw = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return raw / (1024.0 * 1024.0) if sys.platform == "darwin" else raw / 1024.0


def _error_metrics(actual: np.ndarray, expected: np.ndarray) -> tuple[float, float, float]:
    diff = np.abs(actual - expected)
    max_abs = float(diff.max(initial=0.0))
    mean_abs = float(diff.mean())
    significant = np.abs(expected) >= np.float32(1e-2)
    max_rel = (
        float((diff[significant] / np.abs(expected[significant])).max(initial=0.0))
        if bool(np.any(significant))
        else 0.0
    )
    return max_abs, mean_abs, max_rel


def _make_asymmetric_tile(seed: int) -> np.ndarray:
    rng = np.random.default_rng(seed)
    yy, xx = np.mgrid[0 : cpsam_ort.TILE, 0 : cpsam_ort.TILE].astype(np.float32)
    tile = rng.standard_normal((cpsam_ort.TILE, cpsam_ort.TILE), dtype=np.float32) * np.float32(0.3)
    y_norm = yy / np.float32(255.0)
    x_norm = xx / np.float32(255.0)
    tile += np.float32(0.85) * y_norm - np.float32(0.55) * x_norm
    tile[0:5, :] += np.float32(1.9)
    tile[-3:, :] -= np.float32(1.5)
    tile[:, 0:2] += np.float32(2.2)
    tile[:, -6:] -= np.float32(1.1)
    tile[0, 0] = np.float32(3.6)
    tile[255, 254] = np.float32(-3.3)
    return np.ascontiguousarray(
        tile.reshape(1, 1, cpsam_ort.TILE, cpsam_ort.TILE), dtype=np.float32
    )


def _make_asymmetric_tokens(seed: int) -> np.ndarray:
    rng = np.random.default_rng(seed)
    g, c = cpsam_ort.GRID, cpsam_ort.CHANNELS
    tokens = rng.normal(0.0, 0.35, (1, g, g, c)).astype(np.float32)
    # Uneven channel amplitudes and asymmetric edges catch axis, padding, or resize bugs.
    ch_scale = np.linspace(0.25, 2.0, c, dtype=np.float32)
    tokens *= ch_scale[None, None, None, :]
    tokens[:, 0:2, :, : c // 3] += np.float32(1.75)
    tokens[:, -3:, :, c // 2 :] -= np.float32(1.45)
    tokens[:, :, 0:1, ::2] += np.float32(2.1)
    tokens[:, :, -4:, 1::2] -= np.float32(1.25)
    tokens[:, 0, g - 1, 7] = np.float32(4.0)
    tokens[:, g - 2, 1, c - 5] = np.float32(-3.8)
    return np.ascontiguousarray(tokens, dtype=np.float32)


def _make_block_params(rel_pos_length: int, seed: int) -> dict[str, np.ndarray]:
    rng = np.random.default_rng(seed)
    c, h, w = cpsam_ort.CHANNELS, cpsam_ort.MLP_HIDDEN, cpsam_ort.HEAD_WIDTH
    ramp = np.linspace(-0.7, 1.1, rel_pos_length, dtype=np.float32)[:, None]
    rel_h = rng.normal(0.0, 0.15, (rel_pos_length, w)).astype(np.float32) + ramp
    rel_w = rng.normal(0.0, 0.15, (rel_pos_length, w)).astype(np.float32) - np.float32(0.85) * ramp
    rel_h[0, :] += np.float32(1.1)
    rel_w[-1, :] -= np.float32(1.0)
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


def _make_trainable_weights(seed: int) -> dict[str, np.ndarray]:
    rng = np.random.default_rng(seed)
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


def _make_shared_original(seed: int) -> dict[str, np.ndarray]:
    rng = np.random.default_rng(seed)
    b27 = _make_block_params(27, seed + 1)
    b127 = _make_block_params(127, seed + 2)
    proj_w = rng.normal(0.0, 0.04, (1024, 3, 8, 8)).astype(np.float32)
    proj_w[:, 1:, :, :] = np.float32(9.0)
    tensors: dict[str, np.ndarray] = {
        "encoder.patch_embed.proj.weight": np.ascontiguousarray(proj_w, dtype=np.float32),
        "encoder.patch_embed.proj.bias": rng.normal(0.0, 0.05, (1024,)).astype(np.float32),
        "encoder.pos_embed": rng.normal(0.0, 0.1, (1, 32, 32, 1024)).astype(np.float32),
    }
    for layer in range(cpsam_data.LAYER_COUNT):
        prefix = f"encoder.blocks.{layer}."
        base = b127 if layer % 6 == 5 else b27
        for suffix, array in base.items():
            if suffix == "mlp.lin2.bias":
                tensors[prefix + suffix] = np.ascontiguousarray(
                    array + np.float32((layer - 11.5) * 0.004), dtype=np.float32
                )
            else:
                tensors[prefix + suffix] = array
    return tensors


def test_contract_matches_pinned_cpsam_data_layout() -> None:
    assert cpsam_ort.TILE == cpsam_data.TILE
    assert cpsam_ort.LAYER_COUNT == cpsam_data.LAYER_COUNT
    assert dict(cpsam_ort.TRAINABLE_WEIGHT_SHAPES) == dict(cpsam_data.TRAINABLE)

    storage = list(cpsam_data._storage())
    assert len(storage) == cpsam_data.TENSOR_COUNT

    expected_from_data: dict[str, tuple[int, ...]] = {}
    for name, raw_shape in storage:
        if name.startswith("encoder.") and name not in cpsam_data.NECK:
            if name == "encoder.pos_embed":
                logical_shape = (raw_shape[0], raw_shape[1] // 2, raw_shape[2] // 2, raw_shape[3])
            elif name == "encoder.patch_embed.proj.weight":
                logical_shape = (raw_shape[0], raw_shape[1], raw_shape[2] // 2, raw_shape[3] // 2)
            else:
                logical_shape = raw_shape
            expected_from_data[name] = logical_shape

    assert cpsam_ort.expected_original_shapes() == expected_from_data


def test_stem_and_neck_parity_against_torch() -> None:
    ort.disable_telemetry_events()
    prev_threads = torch.get_num_threads()
    torch.set_num_threads(1)
    try:
        # 1. Patch projection + pos_embed
        tile = _make_asymmetric_tile(seed=501)
        rng = np.random.default_rng(502)
        proj_w = rng.normal(0.0, 0.05, (1024, 3, 8, 8)).astype(np.float32)
        proj_w[:, 1:, :, :] = np.float32(42.0)
        proj_b = rng.normal(0.0, 0.05, (1024,)).astype(np.float32)
        pos_embed = rng.normal(0.0, 0.1, (1, 32, 32, 1024)).astype(np.float32)

        with torch.inference_mode():
            t0 = time.perf_counter()
            t_conv = torch.nn.functional.conv2d(
                torch.from_numpy(tile),
                torch.from_numpy(proj_w)[:, :1],
                torch.from_numpy(proj_b),
                stride=8,
            )
            expected_stem = (t_conv.movedim(1, -1) + torch.from_numpy(pos_embed)).numpy()
            pt_stem_ms = (time.perf_counter() - t0) * 1000.0

        stem_bytes, stem_in, stem_out = cpsam_ort._build_stem_graph(onnx)
        stem_sess = cpsam_ort._create_cpu_session(
            stem_bytes, ort=ort, expected_inputs=stem_in, expected_outputs=stem_out
        )
        t0 = time.perf_counter()
        actual_stem = stem_sess.run(
            ["tokens"],
            {
                "tile": tile,
                "patch_embed.proj.weight": np.ascontiguousarray(proj_w[:, :1, :, :]),
                "patch_embed.proj.bias": proj_b,
                "pos_embed": pos_embed,
            },
        )[0]
        ort_stem_ms = (time.perf_counter() - t0) * 1000.0
        max_abs, mean_abs, max_rel = _error_metrics(actual_stem, expected_stem)
        print(
            f"[cpsam_parity] stem max_abs={max_abs:.3e} mean_abs={mean_abs:.3e} "
            f"max_rel={max_rel:.3e} pt_ms={pt_stem_ms:.2f} ort_ms={ort_stem_ms:.2f}"
        )
        np.testing.assert_allclose(actual_stem, expected_stem, rtol=PARITY_RTOL, atol=PARITY_ATOL)

        # 2. Neck + out + pixel_shuffle
        weights = _make_trainable_weights(seed=503)
        features = np.ascontiguousarray(np.moveaxis(_make_asymmetric_tokens(seed=504), -1, 1))
        neck_mod = torch.nn.Sequential(
            torch.nn.Conv2d(1024, 256, 1, bias=False),
            cpsam_torch.ChannelNorm(),
            torch.nn.Conv2d(256, 256, 3, padding=1, bias=False),
            cpsam_torch.ChannelNorm(),
        )
        out_mod = torch.nn.Conv2d(256, 256, 1)
        neck_mod.load_state_dict(
            {
                k[len("encoder.neck.") :]: torch.from_numpy(v)
                for k, v in weights.items()
                if k.startswith("encoder.neck.")
            },
            strict=True,
        )
        out_mod.load_state_dict(
            {
                "weight": torch.from_numpy(weights["out.weight"]),
                "bias": torch.from_numpy(weights["out.bias"]),
            },
            strict=True,
        )

        with torch.inference_mode():
            t0 = time.perf_counter()
            expected_neck = torch.nn.functional.pixel_shuffle(
                out_mod(neck_mod(torch.from_numpy(features))), 8
            ).numpy()
            pt_neck_ms = (time.perf_counter() - t0) * 1000.0

        neck_bytes, neck_in, neck_out = cpsam_ort._build_neck_graph(onnx)
        neck_sess = cpsam_ort._create_cpu_session(
            neck_bytes, ort=ort, expected_inputs=neck_in, expected_outputs=neck_out
        )
        t0 = time.perf_counter()
        actual_neck = neck_sess.run(["logits"], {"features": features, **weights})[0]
        ort_neck_ms = (time.perf_counter() - t0) * 1000.0
        max_abs, mean_abs, max_rel = _error_metrics(actual_neck, expected_neck)
        print(
            f"[cpsam_parity] neck max_abs={max_abs:.3e} mean_abs={mean_abs:.3e} "
            f"max_rel={max_rel:.3e} pt_ms={pt_neck_ms:.2f} ort_ms={ort_neck_ms:.2f}"
        )
        np.testing.assert_allclose(actual_neck, expected_neck, rtol=PARITY_RTOL, atol=PARITY_ATOL)
    finally:
        torch.set_num_threads(prev_threads)


@pytest.mark.parametrize(("layer_idx", "rel_len"), [(0, 27), (5, 127)])
def test_individual_transformer_block_parity_against_torch(
    layer_idx: int,
    rel_len: int,
) -> None:
    ort.disable_telemetry_events()
    params = _make_block_params(rel_len, seed=600 + rel_len)
    tokens = _make_asymmetric_tokens(seed=601 + layer_idx)
    block_tensors = {f"encoder.blocks.{layer_idx}.{k}": v for k, v in params.items()}

    prev_threads = torch.get_num_threads()
    torch.set_num_threads(1)
    try:
        frozen = cpsam_torch.FrozenGrid(block_tensors)
        with torch.inference_mode():
            t0 = time.perf_counter()
            expected = frozen._block(torch.from_numpy(tokens), layer_idx).numpy()
            pt_ms = (time.perf_counter() - t0) * 1000.0
    finally:
        torch.set_num_threads(prev_threads)

    block_bytes, block_in, block_out = cpsam_ort._build_block_graph(onnx, rel_len)
    block_sess = cpsam_ort._create_cpu_session(
        block_bytes, ort=ort, expected_inputs=block_in, expected_outputs=block_out
    )
    t0 = time.perf_counter()
    actual = block_sess.run(["y"], {"x": tokens, **params})[0]
    ort_ms = (time.perf_counter() - t0) * 1000.0

    max_abs, mean_abs, max_rel = _error_metrics(actual, expected)
    print(
        f"[cpsam_parity] block(layer={layer_idx}, rel={rel_len}) "
        f"max_abs={max_abs:.3e} mean_abs={mean_abs:.3e} max_rel={max_rel:.3e} "
        f"pt_ms={pt_ms:.1f} ort_ms={ort_ms:.1f}"
    )
    np.testing.assert_allclose(actual, expected, rtol=PARITY_RTOL, atol=PARITY_ATOL)


def test_full_24_block_predictor_parity_against_torch(record_property: Any) -> None:
    rss_before_mib = _max_rss_mib()
    original = _make_shared_original(seed=700)
    weights = _make_trainable_weights(seed=701)
    tile = _make_asymmetric_tile(seed=702)

    neck_mod = torch.nn.Sequential(
        torch.nn.Conv2d(1024, 256, 1, bias=False),
        cpsam_torch.ChannelNorm(),
        torch.nn.Conv2d(256, 256, 3, padding=1, bias=False),
        cpsam_torch.ChannelNorm(),
    )
    out_mod = torch.nn.Conv2d(256, 256, 1)
    neck_mod.load_state_dict(
        {
            k[len("encoder.neck.") :]: torch.from_numpy(v)
            for k, v in weights.items()
            if k.startswith("encoder.neck.")
        },
        strict=True,
    )
    out_mod.load_state_dict(
        {
            "weight": torch.from_numpy(weights["out.weight"]),
            "bias": torch.from_numpy(weights["out.bias"]),
        },
        strict=True,
    )

    prev_threads = torch.get_num_threads()
    torch.set_num_threads(1)
    try:
        pt_checks = 0

        def pt_check() -> None:
            nonlocal pt_checks
            pt_checks += 1

        frozen = cpsam_torch.FrozenGrid(original, check=pt_check)
        with torch.inference_mode():
            t0 = time.perf_counter()
            features = frozen(torch.from_numpy(tile))
            expected = torch.nn.functional.pixel_shuffle(out_mod(neck_mod(features)), 8).numpy()
            pt_ms = (time.perf_counter() - t0) * 1000.0
    finally:
        torch.set_num_threads(prev_threads)

    ort_checks = 0

    def ort_check() -> None:
        nonlocal ort_checks
        ort_checks += 1

    t_build = time.perf_counter()
    predict = cpsam_ort.create_predictor(original, weights, check=ort_check)
    build_ms = (time.perf_counter() - t_build) * 1000.0

    t0 = time.perf_counter()
    actual = predict(tile)
    ort_ms = (time.perf_counter() - t0) * 1000.0

    assert pt_checks == cpsam_data.LAYER_COUNT
    assert ort_checks == cpsam_data.LAYER_COUNT
    assert actual.shape == (1, 4, 256, 256)
    assert actual.dtype == np.float32
    assert actual.flags.c_contiguous

    max_abs, mean_abs, max_rel = _error_metrics(actual, expected)
    rss_delta_mib = _max_rss_mib() - rss_before_mib
    record_property("max_abs_error", max_abs)
    record_property("mean_abs_error", mean_abs)
    record_property("max_rel_error", max_rel)
    record_property("session_build_ms", build_ms)
    record_property("pytorch_cpu_ms", pt_ms)
    record_property("ort_cpu_ms", ort_ms)
    record_property("rss_delta_mib", rss_delta_mib)
    print(
        f"[cpsam_parity] full_24_blocks max_abs={max_abs:.3e} mean_abs={mean_abs:.3e} "
        f"max_rel={max_rel:.3e} build_ms={build_ms:.1f} pt_ms={pt_ms:.1f} "
        f"ort_ms={ort_ms:.1f} rss_delta_mib={rss_delta_mib:.1f}"
    )

    np.testing.assert_allclose(actual, expected, rtol=PARITY_RTOL, atol=PARITY_ATOL)
    assert rss_delta_mib < 600.0
