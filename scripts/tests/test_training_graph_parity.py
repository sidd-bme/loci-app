"""Independent parity and timing checks: loci_modeling.model.LociResidualUNet vs engine ONNX CPU."""

from __future__ import annotations

import os
import sys
import time
from pathlib import Path
from typing import Any

import numpy as np
import pytest

os.environ["ORT_DISABLE_TELEMETRY"] = "1"

# Gate optional runtime and training dependencies BEFORE importing loci_modeling.
torch = pytest.importorskip("torch")
pytest.importorskip("onnx")
pytest.importorskip("onnxruntime")

_ARCHITECTURES: tuple[str, ...] = ("compact", "large")
_PATCH_SIZES: tuple[int, ...] = (64, 128, 256, 512)

# Documented float32 inference parity tolerances (aligned with loci_modeling.export):
# tight enough to catch any weight, GroupNorm eps, SiLU, skip, stride, padding, or
# nearest-upsample mismatch while permitting normal float32 CPU accumulation differences
# between PyTorch CPU and ONNX Runtime CPUExecutionProvider.
PARITY_RTOL = 5e-4
PARITY_ATOL = 5e-5


def _load_modules() -> tuple[Any, Any, Any]:
    repo_root = Path(__file__).resolve().parents[2]
    for src_dir in (repo_root / "engine" / "src", repo_root / "modeling" / "src"):
        src_text = str(src_dir)
        if src_text not in sys.path:
            sys.path.insert(0, src_text)

    from loci_engine import training_graph
    from loci_modeling.contracts import ModelConfig
    from loci_modeling.model import LociResidualUNet

    return training_graph, ModelConfig, LociResidualUNet


def _build_reference_model(
    architecture: str,
    *,
    seed: int,
) -> tuple[Any, dict[str, np.ndarray]]:
    training_graph, model_config_cls, model_cls = _load_modules()
    spec = training_graph.ARCHITECTURES[architecture]
    config = model_config_cls(
        in_channels=spec.in_channels,
        base_channels=spec.base_channels,
        depth=spec.depth,
        group_norm_groups=spec.group_norm_groups,
        dropout=spec.dropout,
    )
    torch.manual_seed(seed)
    model = model_cls(config)

    # Populate all parameters with deterministic non-trivial values (including
    # non-zero conv biases, mixed-sign GroupNorm weights, and non-zero GroupNorm biases)
    # so every affine term and activation sign regime is exercised.
    generator = torch.Generator(device="cpu").manual_seed(seed + 1009)
    with torch.no_grad():
        for name, param in model.named_parameters():
            if name.endswith(".bias"):
                param.normal_(0.0, 0.2, generator=generator)
            elif name.endswith(".1.weight") and not name.startswith("head.1."):
                signs = torch.where(
                    torch.rand(param.shape, generator=generator) >= 0.5,
                    torch.ones(param.shape),
                    -torch.ones(param.shape),
                )
                mags = torch.empty(param.shape)
                mags.uniform_(0.4, 1.4, generator=generator)
                param.copy_(signs * mags)
            else:
                fan_in = float(np.prod(param.shape[1:]))
                std = float(np.sqrt(2.0 / max(fan_in, 1.0))) * 0.5
                param.normal_(0.0, std, generator=generator)

    model.to(device="cpu", dtype=torch.float32)
    model.eval()
    state = model.state_dict()
    weights = {k: v.detach().cpu().numpy().copy() for k, v in state.items()}
    return model, weights


def _make_asymmetric_edge_input(patch_size: int, *, seed: int) -> np.ndarray:
    """Create a deterministic [1, 1, S, S] float32 image with nonsymmetric edges and corners."""

    rng = np.random.default_rng(seed)
    yy, xx = np.mgrid[0:patch_size, 0:patch_size].astype(np.float32)
    y_norm = yy / np.float32(patch_size - 1)
    x_norm = xx / np.float32(patch_size - 1)

    noise = rng.standard_normal((patch_size, patch_size), dtype=np.float32)
    grad = np.float32(0.8) * y_norm - np.float32(0.5) * x_norm
    image = noise * np.float32(0.35) + grad

    # Nonsymmetric border bands and corner impulses catch any axis swap, flip,
    # padding mismatch, stride-2 phase error, or nearest-resize coordinate drift.
    image[0:3, :] += np.float32(1.75)
    image[-2:, :] -= np.float32(1.4)
    image[:, 0:1] += np.float32(2.25)
    image[:, -4:] -= np.float32(0.95)
    image[0, 0] = np.float32(3.5)
    image[patch_size - 1, patch_size - 2] = np.float32(-3.1)
    image[1:5, patch_size - 7 : patch_size - 2] += np.float32(1.8)
    image[patch_size // 3 : patch_size // 3 + 3, 2 : patch_size // 2] -= np.float32(1.6)

    reshaped = image.reshape(1, 1, patch_size, patch_size)
    return np.ascontiguousarray(reshaped, dtype=np.float32)


def _error_metrics(
    actual: np.ndarray,
    expected: np.ndarray,
) -> tuple[float, float, float, float]:
    diff = np.abs(actual - expected)
    max_abs = float(diff.max(initial=0.0))
    mean_abs = float(diff.mean())
    significant = np.abs(expected) >= np.float32(1e-2)
    if bool(np.any(significant)):
        rel = diff[significant] / np.abs(expected[significant])
        max_rel = float(rel.max(initial=0.0))
    else:
        max_rel = 0.0
    tol_budget = PARITY_ATOL + PARITY_RTOL * np.abs(expected)
    max_tol_ratio = float((diff / tol_budget).max(initial=0.0))
    return max_abs, mean_abs, max_rel, max_tol_ratio


@pytest.mark.parametrize("architecture", _ARCHITECTURES)
def test_state_dict_contract_matches_original_model(architecture: str) -> None:
    training_graph, _, _ = _load_modules()
    assert training_graph.SUPPORTED_ARCHITECTURES == _ARCHITECTURES
    assert training_graph.SUPPORTED_PATCH_SIZES == _PATCH_SIZES

    model, weights = _build_reference_model(architecture, seed=11)
    expected = training_graph.expected_weight_shapes(architecture)

    assert list(weights.keys()) == list(expected.keys())
    for key, expected_shape in expected.items():
        assert weights[key].dtype == np.float32
        assert tuple(weights[key].shape) == expected_shape
    assert sum(int(p.numel()) for p in model.parameters()) == sum(
        int(np.prod(shape)) for shape in expected.values()
    )


@pytest.mark.parametrize("architecture", _ARCHITECTURES)
@pytest.mark.parametrize("patch_size", _PATCH_SIZES)
def test_pytorch_and_ort_parity_with_nonsymmetric_edges(
    architecture: str,
    patch_size: int,
) -> None:
    training_graph, _, _ = _load_modules()
    seed = 2026 + (0 if architecture == "compact" else 100) + patch_size
    model, weights = _build_reference_model(architecture, seed=seed)
    image = _make_asymmetric_edge_input(patch_size, seed=seed + 17)

    previous_threads = torch.get_num_threads()
    torch.set_num_threads(1)
    try:
        with torch.inference_mode():
            expected = model(torch.from_numpy(image)).detach().cpu().numpy()
    finally:
        torch.set_num_threads(previous_threads)

    session = training_graph.create_session(
        architecture,
        weights,
        patch_size=patch_size,
    )
    actual_first = session.run(["logits"], {"image": image})[0]
    actual_second = session.run(["logits"], {"image": image})[0]

    assert expected.shape == (1, 4, patch_size, patch_size)
    assert actual_first.shape == (1, 4, patch_size, patch_size)
    assert actual_first.dtype == np.float32
    assert np.isfinite(expected).all()
    assert np.isfinite(actual_first).all()
    assert np.array_equal(actual_first, actual_second)

    max_abs, mean_abs, max_rel, max_tol_ratio = _error_metrics(actual_first, expected)
    np.testing.assert_allclose(
        actual_first,
        expected,
        rtol=PARITY_RTOL,
        atol=PARITY_ATOL,
        err_msg=(
            f"{architecture} {patch_size}x{patch_size} parity exceeded tolerance: "
            f"max_abs={max_abs:.6g}, mean_abs={mean_abs:.6g}, "
            f"max_rel={max_rel:.6g}, max_tol_ratio={max_tol_ratio:.6g}"
        ),
    )


@pytest.mark.parametrize("architecture", _ARCHITECTURES)
def test_pytorch_and_ort_parity_low_variance_eps_regime(architecture: str) -> None:
    """Exercise small-amplitude spatial variation where GroupNorm eps=1e-5 matters."""

    training_graph, _, _ = _load_modules()
    seed = 701 if architecture == "compact" else 702
    model, weights = _build_reference_model(architecture, seed=seed)
    base = _make_asymmetric_edge_input(64, seed=seed + 5)
    image = (np.float32(0.5) + base * np.float32(1e-3)).astype(np.float32)

    previous_threads = torch.get_num_threads()
    torch.set_num_threads(1)
    try:
        with torch.inference_mode():
            expected = model(torch.from_numpy(image)).detach().cpu().numpy()
    finally:
        torch.set_num_threads(previous_threads)

    session = training_graph.create_session(architecture, weights, patch_size=64)
    actual = session.run(["logits"], {"image": image})[0]

    np.testing.assert_allclose(actual, expected, rtol=PARITY_RTOL, atol=PARITY_ATOL)


@pytest.mark.parametrize("architecture", _ARCHITECTURES)
def test_report_max_errors_and_cpu_timings_256(
    architecture: str,
    record_property: Any,
) -> None:
    training_graph, _, _ = _load_modules()
    patch_size = 256
    repeats = 3
    seed = 9001 if architecture == "compact" else 9002
    model, weights = _build_reference_model(architecture, seed=seed)
    image = _make_asymmetric_edge_input(patch_size, seed=seed + 29)
    image_tensor = torch.from_numpy(image)

    session = training_graph.create_session(
        architecture,
        weights,
        patch_size=patch_size,
    )

    previous_threads = torch.get_num_threads()
    torch.set_num_threads(1)
    try:
        with torch.inference_mode():
            # Warmup
            expected = model(image_tensor).detach().cpu().numpy()
            pt_times_ms: list[float] = []
            for _ in range(repeats):
                t0 = time.perf_counter()
                expected = model(image_tensor).detach().cpu().numpy()
                pt_times_ms.append((time.perf_counter() - t0) * 1000.0)
    finally:
        torch.set_num_threads(previous_threads)

    # Warmup ORT
    actual_first = session.run(["logits"], {"image": image})[0]
    ort_times_ms: list[float] = []
    actual_last = actual_first
    for _ in range(repeats):
        t0 = time.perf_counter()
        actual_last = session.run(["logits"], {"image": image})[0]
        ort_times_ms.append((time.perf_counter() - t0) * 1000.0)

    assert np.array_equal(actual_first, actual_last)
    max_abs, mean_abs, max_rel, max_tol_ratio = _error_metrics(actual_first, expected)
    pt_median_ms = float(np.median(pt_times_ms))
    ort_median_ms = float(np.median(ort_times_ms))

    record_property("architecture", architecture)
    record_property("patch_size", patch_size)
    record_property("max_abs_error", max_abs)
    record_property("mean_abs_error", mean_abs)
    record_property("max_rel_error", max_rel)
    record_property("max_tol_ratio", max_tol_ratio)
    record_property("pytorch_cpu_median_ms", pt_median_ms)
    record_property("ort_cpu_median_ms", ort_median_ms)

    print(
        f"[training_graph_parity] arch={architecture} size={patch_size}x{patch_size} "
        f"max_abs={max_abs:.6e} mean_abs={mean_abs:.6e} max_rel(|y|>=1e-2)={max_rel:.6e} "
        f"max_tol_ratio={max_tol_ratio:.4f} rtol={PARITY_RTOL:g} atol={PARITY_ATOL:g} "
        f"pytorch_cpu_median_ms={pt_median_ms:.2f} ort_cpu_median_ms={ort_median_ms:.2f}"
    )

    np.testing.assert_allclose(
        actual_first,
        expected,
        rtol=PARITY_RTOL,
        atol=PARITY_ATOL,
    )
