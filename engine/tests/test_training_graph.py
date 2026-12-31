from __future__ import annotations

import builtins
import os
import subprocess
import sys
from pathlib import Path
from types import MappingProxyType

import numpy as np
import pytest

import loci_engine.training_graph as tg


def _zero_weights(architecture: str) -> dict[str, np.ndarray]:
    return {
        name: np.zeros(shape, dtype=np.float32)
        for name, shape in tg.expected_weight_shapes(architecture).items()
    }


def _random_weights(architecture: str, seed: int = 17) -> dict[str, np.ndarray]:
    rng = np.random.default_rng(seed)
    weights: dict[str, np.ndarray] = {}
    for name, shape in tg.expected_weight_shapes(architecture).items():
        if name.endswith(".1.weight") and ".head.1." not in name and not name.startswith("head.1."):
            values = rng.uniform(0.5, 1.5, size=shape).astype(np.float32)
        elif name.endswith(".bias"):
            values = rng.normal(0.0, 0.15, size=shape).astype(np.float32)
        else:
            fan_in = float(np.prod(shape[1:]))
            scale = float(np.sqrt(2.0 / max(fan_in, 1.0))) * 0.25
            values = rng.normal(0.0, scale, size=shape).astype(np.float32)
        weights[name] = values
    return weights


def _silu_np(values: np.ndarray) -> np.ndarray:
    x = values.astype(np.float64)
    return (x / (1.0 + np.exp(-x))).astype(np.float32)


def _group_norm_np(
    values: np.ndarray,
    weight: np.ndarray,
    bias: np.ndarray,
    *,
    groups: int = 8,
    eps: float = 1e-5,
) -> np.ndarray:
    n, c, h, w = values.shape
    grouped = values.astype(np.float64).reshape(n, groups, c // groups, h, w)
    mean = grouped.mean(axis=(2, 3, 4), keepdims=True)
    var = np.mean((grouped - mean) ** 2, axis=(2, 3, 4), keepdims=True)
    normalized = ((grouped - mean) / np.sqrt(var + eps)).reshape(n, c, h, w)
    scaled = normalized * weight.astype(np.float64).reshape(1, c, 1, 1)
    shifted = scaled + bias.astype(np.float64).reshape(1, c, 1, 1)
    return shifted.astype(np.float32)


def test_import_does_not_require_torch_or_eagerly_import_onnx() -> None:
    engine_src = Path(tg.__file__).resolve().parents[1]
    env = {
        **os.environ,
        "PYTHONPATH": str(engine_src),
        "PYTHONDONTWRITEBYTECODE": "1",
    }
    code = (
        "import sys\n"
        "import loci_engine.training_graph as tg\n"
        "assert 'torch' not in sys.modules\n"
        "assert 'onnx' not in sys.modules\n"
        "assert 'onnxruntime' not in sys.modules\n"
        "assert tg.SUPPORTED_ARCHITECTURES == ('compact', 'large')\n"
        "assert tg.SUPPORTED_PATCH_SIZES == (64, 128, 256, 512)\n"
    )
    completed = subprocess.run(
        [sys.executable, "-B", "-c", code],
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr


def test_expected_weight_shapes_match_architecture_specs() -> None:
    compact = tg.expected_weight_shapes("compact")
    large = tg.expected_weight_shapes("large")

    assert len(compact) == 63
    assert sum(int(np.prod(shape)) for shape in compact.values()) == 164_780
    assert len(large) == 80
    assert sum(int(np.prod(shape)) for shape in large.values()) == 5_940_412

    assert compact["stem.first.0.weight"] == (8, 1, 3, 3)
    assert compact["stem.skip.weight"] == (8, 1, 1, 1)
    assert "stem.first.0.bias" not in compact
    assert "down_blocks.0.block.skip.weight" not in compact
    assert "bottleneck_down.block.skip.weight" not in compact
    assert compact["down_blocks.0.downsample.bias"] == (16,)
    assert compact["up_blocks.0.project.bias"] == (32,)
    assert compact["up_blocks.0.block.skip.weight"] == (32, 64, 1, 1)
    assert compact["head.0.0.weight"] == (8, 8, 3, 3)
    assert "head.0.0.bias" not in compact
    assert compact["head.1.weight"] == (4, 8, 1, 1)
    assert compact["head.1.bias"] == (4,)

    assert large["stem.first.0.weight"] == (24, 1, 3, 3)
    assert large["down_blocks.2.downsample.weight"] == (192, 96, 3, 3)
    assert large["bottleneck_down.downsample.weight"] == (384, 192, 3, 3)
    assert large["up_blocks.3.block.skip.weight"] == (24, 48, 1, 1)
    assert large["head.1.weight"] == (4, 24, 1, 1)


@pytest.mark.parametrize("architecture", ["", "medium", "COMPACT", "tiny", None, 123])
def test_rejects_unsupported_architecture(architecture: object) -> None:
    weights = _zero_weights("compact")
    with pytest.raises(tg.TrainingGraphError, match="Unsupported architecture"):
        tg.build_graph(architecture, weights, patch_size=64)  # type: ignore[arg-type]


@pytest.mark.parametrize(
    "patch_size",
    [0, -64, 16, 32, 48, 63, 65, 96, 100, 192, 384, 513, 1024, True, False, 256.0, "256", None],
)
def test_rejects_unsupported_patch_size(patch_size: object) -> None:
    weights = _zero_weights("compact")
    with pytest.raises(tg.TrainingGraphError, match="patch_size"):
        tg.build_graph("compact", weights, patch_size=patch_size)  # type: ignore[arg-type]


@pytest.mark.parametrize("bad_weights", [None, [], [("stem.skip.weight", np.zeros(1))], "weights"])
def test_rejects_non_mapping_weights(bad_weights: object) -> None:
    with pytest.raises(tg.TrainingGraphError, match="mapping"):
        tg.build_graph("compact", bad_weights, patch_size=64)  # type: ignore[arg-type]


def test_rejects_non_string_weight_key() -> None:
    weights: dict[object, np.ndarray] = dict(_zero_weights("compact"))
    weights[42] = np.zeros((1,), dtype=np.float32)
    with pytest.raises(tg.TrainingGraphError, match="weight keys must be strings"):
        tg.build_graph("compact", weights, patch_size=64)  # type: ignore[arg-type]


def test_rejects_missing_and_extra_weight_keys() -> None:
    missing = _zero_weights("compact")
    missing.pop("head.1.bias")
    with pytest.raises(tg.TrainingGraphError, match="missing keys: head.1.bias"):
        tg.build_graph("compact", missing, patch_size=64)

    extra = _zero_weights("compact")
    extra["stem.first.0.bias"] = np.zeros((8,), dtype=np.float32)
    with pytest.raises(tg.TrainingGraphError, match="unexpected keys: stem.first.0.bias"):
        tg.build_graph("compact", extra, patch_size=64)

    forbidden_skip = _zero_weights("compact")
    forbidden_skip["down_blocks.0.block.skip.weight"] = np.zeros((16, 16, 1, 1), dtype=np.float32)
    with pytest.raises(tg.TrainingGraphError, match="unexpected keys"):
        tg.build_graph("compact", forbidden_skip, patch_size=64)

    # Passing compact weights for large must fail strict key validation.
    with pytest.raises(tg.TrainingGraphError, match="missing keys"):
        tg.build_graph("large", _zero_weights("compact"), patch_size=64)


@pytest.mark.parametrize(
    "bad_value",
    [
        [0.0, 0.0, 0.0, 0.0],
        0.0,
        None,
        np.ma.array(np.zeros((4,), dtype=np.float32), mask=[True, False, False, False]),
    ],
)
def test_rejects_non_ndarray_or_masked_weight_values(bad_value: object) -> None:
    weights: dict[str, object] = dict(_zero_weights("compact"))
    weights["head.1.bias"] = bad_value
    with pytest.raises(tg.TrainingGraphError, match="head.1.bias"):
        tg.build_graph("compact", weights, patch_size=64)  # type: ignore[arg-type]


@pytest.mark.parametrize("bad_dtype", [np.float64, np.float16, np.int32, np.uint8, np.bool_, ">f4"])
def test_rejects_non_float32_weights(bad_dtype: object) -> None:
    weights = _zero_weights("compact")
    weights["head.1.bias"] = np.zeros((4,), dtype=bad_dtype)
    with pytest.raises(tg.TrainingGraphError, match="dtype float32"):
        tg.build_graph("compact", weights, patch_size=64)


@pytest.mark.parametrize(
    ("key", "bad_shape"),
    [
        ("head.1.bias", (4, 1)),
        ("head.1.weight", (4, 8, 3, 3)),
        ("stem.first.0.weight", (1, 8, 3, 3)),
        ("stem.first.1.weight", (16,)),
    ],
)
def test_rejects_mismatched_weight_shape(key: str, bad_shape: tuple[int, ...]) -> None:
    weights = _zero_weights("compact")
    weights[key] = np.zeros(bad_shape, dtype=np.float32)
    with pytest.raises(tg.TrainingGraphError, match="shape"):
        tg.build_graph("compact", weights, patch_size=64)


@pytest.mark.parametrize("bad_scalar", [np.nan, np.inf, -np.inf])
def test_rejects_non_finite_weights(bad_scalar: float) -> None:
    weights = _zero_weights("compact")
    weights["stem.second.0.weight"][0, 0, 1, 1] = np.float32(bad_scalar)
    with pytest.raises(tg.TrainingGraphError, match="non-finite"):
        tg.build_graph("compact", weights, patch_size=64)


def test_missing_optional_dependencies_raise_clear_runtime_errors(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    real_import = builtins.__import__

    def block_onnx(name: str, *args: object, **kwargs: object) -> object:
        if name == "onnx" or name.startswith("onnx."):
            raise ImportError("simulated missing onnx")
        return real_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", block_onnx)
    with pytest.raises(RuntimeError, match="onnx"):
        tg.build_graph("compact", _zero_weights("compact"), patch_size=64)

    monkeypatch.setattr(builtins, "__import__", real_import)
    pytest.importorskip("onnx")

    def block_ort(name: str, *args: object, **kwargs: object) -> object:
        if name == "onnxruntime" or name.startswith("onnxruntime."):
            raise ImportError("simulated missing onnxruntime")
        return real_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", block_ort)
    with pytest.raises(RuntimeError, match="onnxruntime"):
        tg.create_session("compact", _zero_weights("compact"), patch_size=64)


@pytest.mark.parametrize("architecture", tg.SUPPORTED_ARCHITECTURES)
@pytest.mark.parametrize("patch_size", tg.SUPPORTED_PATCH_SIZES)
def test_build_graph_invariants_across_architectures_and_patch_sizes(
    architecture: str,
    patch_size: int,
) -> None:
    onnx = pytest.importorskip("onnx")

    weights = _zero_weights(architecture)
    graph_bytes = tg.build_graph(architecture, weights, patch_size=patch_size)
    assert isinstance(graph_bytes, bytes)
    assert len(graph_bytes) > 0

    model = onnx.load_from_string(graph_bytes)
    onnx.checker.check_model(model, full_check=True)
    inferred = onnx.shape_inference.infer_shapes(model, strict_mode=True, data_prop=True)

    assert not model.functions
    assert not model.graph.sparse_initializer
    assert {entry.domain or "ai.onnx": entry.version for entry in model.opset_import} == {
        "ai.onnx": tg.ONNX_OPSET_VERSION
    }
    assert model.ir_version == tg.ONNX_IR_VERSION

    allowed_ops = {
        "Add",
        "Concat",
        "Conv",
        "InstanceNormalization",
        "Mul",
        "Reshape",
        "Resize",
        "Sigmoid",
    }
    inorm_count = 0
    resize_count = 0
    for node in model.graph.node:
        assert node.domain in {"", "ai.onnx"}
        assert node.op_type in allowed_ops
        for attribute in node.attribute:
            assert attribute.type not in {attribute.GRAPH, attribute.GRAPHS}
        if node.op_type == "InstanceNormalization":
            inorm_count += 1
            attrs = {attr.name: attr for attr in node.attribute}
            assert attrs["epsilon"].f == pytest.approx(tg.GROUP_NORM_EPS, rel=0.0, abs=1e-12)
        elif node.op_type == "Resize":
            resize_count += 1
            attrs = {attr.name: attr for attr in node.attribute}
            assert attrs["mode"].s == b"nearest"
            assert attrs["coordinate_transformation_mode"].s == b"asymmetric"
            assert attrs["nearest_mode"].s == b"floor"

    spec = tg.get_architecture_spec(architecture)
    assert resize_count == spec.depth
    # 2 GroupNorms per ResidualBlock (stem + (depth-1) down + bottleneck + depth up) + 1 in head
    expected_gn_layers = 2 * (1 + (spec.depth - 1) + 1 + spec.depth) + 1
    assert inorm_count == expected_gn_layers

    for tensor in model.graph.initializer:
        assert getattr(tensor, "data_location", 0) != onnx.TensorProto.EXTERNAL
        assert not getattr(tensor, "external_data", ())

    assert len(inferred.graph.input) == 1
    assert len(inferred.graph.output) == 1
    inp = inferred.graph.input[0]
    out = inferred.graph.output[0]
    assert inp.name == "image"
    assert out.name == "logits"
    assert inp.type.tensor_type.elem_type == onnx.TensorProto.FLOAT
    assert out.type.tensor_type.elem_type == onnx.TensorProto.FLOAT
    assert [d.dim_value for d in inp.type.tensor_type.shape.dim] == [1, 1, patch_size, patch_size]
    assert [d.dim_value for d in out.type.tensor_type.shape.dim] == [1, 4, patch_size, patch_size]

    # Every inferred intermediate tensor must have fully resolved positive static dimensions.
    assert len(inferred.graph.value_info) > 0
    for info in inferred.graph.value_info:
        dims = info.type.tensor_type.shape.dim
        assert len(dims) > 0
        for dim in dims:
            assert not dim.dim_param
            assert dim.dim_value > 0


def test_build_graph_is_byte_deterministic_and_handles_readonly_fortran_weights() -> None:
    pytest.importorskip("onnx")

    weights = _random_weights("compact", seed=7)
    reversed_weights = MappingProxyType(dict(reversed(list(weights.items()))))

    fortran_readonly: dict[str, np.ndarray] = {}
    snapshots: dict[str, bytes] = {}
    for key, arr in weights.items():
        converted = np.asfortranarray(arr.copy())
        converted.flags.writeable = False
        fortran_readonly[key] = converted
        snapshots[key] = arr.tobytes()

    bytes_a = tg.build_graph("compact", weights, patch_size=64)
    bytes_b = tg.build_graph("compact", reversed_weights, patch_size=64)
    bytes_c = tg.build_graph("compact", fortran_readonly, patch_size=64)

    assert bytes_a == bytes_b == bytes_c
    for key, arr in weights.items():
        assert arr.tobytes() == snapshots[key]


def test_create_session_enforces_deterministic_single_thread_cpu_and_fixed_shape() -> None:
    pytest.importorskip("onnx")
    ort = pytest.importorskip("onnxruntime")

    weights = _random_weights("compact", seed=19)
    session_a = tg.create_session("compact", weights, patch_size=64)
    session_b = tg.create_session("compact", weights, patch_size=64)

    assert session_a.get_providers() == ["CPUExecutionProvider"]
    options = session_a.get_session_options()
    assert options.intra_op_num_threads == 1
    assert options.inter_op_num_threads == 1
    assert options.execution_mode == ort.ExecutionMode.ORT_SEQUENTIAL
    assert options.use_deterministic_compute is True
    assert options.graph_optimization_level == ort.GraphOptimizationLevel.ORT_ENABLE_BASIC

    inputs = session_a.get_inputs()
    outputs = session_a.get_outputs()
    assert len(inputs) == 1
    assert len(outputs) == 1
    assert (inputs[0].name, inputs[0].shape, inputs[0].type) == (
        "image",
        [1, 1, 64, 64],
        "tensor(float)",
    )
    assert (outputs[0].name, outputs[0].shape, outputs[0].type) == (
        "logits",
        [1, 4, 64, 64],
        "tensor(float)",
    )

    rng = np.random.default_rng(101)
    sample = rng.standard_normal((1, 1, 64, 64), dtype=np.float32)
    out_1 = session_a.run(["logits"], {"image": sample})[0]
    out_2 = session_a.run(["logits"], {"image": sample})[0]
    out_3 = session_b.run(["logits"], {"image": sample})[0]

    assert out_1.shape == (1, 4, 64, 64)
    assert out_1.dtype == np.float32
    assert np.isfinite(out_1).all()
    assert np.array_equal(out_1, out_2)
    assert np.array_equal(out_1, out_3)

    # Fixed spatial, batch, and channel dimensions must be enforced by ORT.
    for bad_shape in [(1, 1, 128, 128), (2, 1, 64, 64), (1, 3, 64, 64)]:
        bad_input = np.zeros(bad_shape, dtype=np.float32)
        with pytest.raises(Exception, match="invalid dimensions"):
            session_a.run(["logits"], {"image": bad_input})


def test_numeric_zero_weights_with_known_head_bias() -> None:
    pytest.importorskip("onnx")
    pytest.importorskip("onnxruntime")

    weights = _zero_weights("compact")
    expected_bias = np.array([0.25, -0.5, 1.5, -2.0], dtype=np.float32)
    weights["head.1.bias"] = expected_bias.copy()

    session = tg.create_session("compact", weights, patch_size=64)
    image = np.linspace(-3.0, 4.0, 64 * 64, dtype=np.float32).reshape(1, 1, 64, 64)
    logits = session.run(["logits"], {"image": image})[0]

    expected = np.broadcast_to(expected_bias.reshape(1, 4, 1, 1), (1, 4, 64, 64))
    np.testing.assert_allclose(logits, expected, rtol=0.0, atol=1e-6)


@pytest.mark.parametrize("architecture", tg.SUPPORTED_ARCHITECTURES)
def test_numeric_analytical_skip_silu_and_group_norm_eps(architecture: str) -> None:
    """Verify skip residual, SiLU, head GroupNorm(eps=1e-5), and final 1x1 conv analytically.

    In ``compact`` (channels=8, groups=8), head.0.1 uses direct InstanceNormalization.
    In ``large`` (channels=24, groups=8), head.0.1 uses reshaped per-group InstanceNormalization.
    Using a tiny-amplitude input near sqrt(eps) verifies that epsilon=1e-5 is preserved
    accurately in both code paths without depending on PyTorch.
    """

    pytest.importorskip("onnx")
    pytest.importorskip("onnxruntime")

    spec = tg.get_architecture_spec(architecture)
    c0 = spec.base_channels
    final_up = f"up_blocks.{spec.depth - 1}"
    weights = _zero_weights(architecture)

    # Stem path: skip 1x1 carries the input directly into SiLU(skip(x) + stem.second.1.bias).
    stem_skip = np.linspace(0.5, 1.5, c0, dtype=np.float32)
    stem_gn_bias = np.linspace(-0.2, 0.3, c0, dtype=np.float32)
    weights["stem.skip.weight"] = stem_skip.reshape(c0, 1, 1, 1)
    weights["stem.second.1.bias"] = stem_gn_bias.copy()

    # Final up block skip 1x1 extracts the skip half [c0 : 2*c0] of Concat([project, skip]).
    up_skip_diag = np.linspace(0.8, 1.2, c0, dtype=np.float32)
    up_skip_weight = np.zeros((c0, 2 * c0, 1, 1), dtype=np.float32)
    for channel in range(c0):
        up_skip_weight[channel, c0 + channel, 0, 0] = up_skip_diag[channel]
    up_gn_bias = np.linspace(0.1, -0.1, c0, dtype=np.float32)
    weights[f"{final_up}.block.skip.weight"] = up_skip_weight
    weights[f"{final_up}.block.second.1.bias"] = up_gn_bias.copy()

    # Head ConvNormAct: identity 3x3 center kernel scaled down to 1e-3 so variance ~ 1e-6,
    # directly sensitive to GroupNorm eps=1e-5.
    head_conv = np.zeros((c0, c0, 3, 3), dtype=np.float32)
    for channel in range(c0):
        head_conv[channel, channel, 1, 1] = np.float32(1e-3)
    head_gn_weight = np.linspace(0.7, 1.4, c0, dtype=np.float32)
    head_gn_bias = np.linspace(-0.3, 0.4, c0, dtype=np.float32)
    weights["head.0.0.weight"] = head_conv
    weights["head.0.1.weight"] = head_gn_weight.copy()
    weights["head.0.1.bias"] = head_gn_bias.copy()

    # Final 1x1 projection to 4 output logits.
    rng = np.random.default_rng(31)
    head_w = rng.normal(0.0, 0.4, size=(4, c0, 1, 1)).astype(np.float32)
    head_b = np.array([0.1, -0.2, 0.3, -0.4], dtype=np.float32)
    weights["head.1.weight"] = head_w
    weights["head.1.bias"] = head_b

    # Non-symmetric spatial input.
    yy, xx = np.mgrid[0:64, 0:64].astype(np.float32)
    image = ((yy / 63.0) * 1.5 - (xx / 63.0) * 0.9 + 0.2).reshape(1, 1, 64, 64).astype(np.float32)

    # Pure-NumPy analytical reference.
    stem_out = _silu_np(image * stem_skip.reshape(1, c0, 1, 1) + stem_gn_bias.reshape(1, c0, 1, 1))
    up_out = _silu_np(
        stem_out * up_skip_diag.reshape(1, c0, 1, 1) + up_gn_bias.reshape(1, c0, 1, 1)
    )
    head_conv_out = up_out * np.float32(1e-3)
    head_norm_out = _group_norm_np(
        head_conv_out,
        head_gn_weight,
        head_gn_bias,
        groups=spec.group_norm_groups,
        eps=tg.GROUP_NORM_EPS,
    )
    head_act_out = _silu_np(head_norm_out)
    expected = np.tensordot(head_w[:, :, 0, 0], head_act_out, axes=([1], [1])).transpose(
        1, 0, 2, 3
    ).astype(np.float32) + head_b.reshape(1, 4, 1, 1)

    session = tg.create_session(architecture, weights, patch_size=64)
    actual = session.run(["logits"], {"image": image})[0]

    np.testing.assert_allclose(actual, expected, rtol=1e-4, atol=1e-5)

    # Cross-check that eps=1e-5 truly distinguishes this output from eps=0 or eps=1e-3.
    wrong_eps_norm = _group_norm_np(
        head_conv_out,
        head_gn_weight,
        head_gn_bias,
        groups=spec.group_norm_groups,
        eps=1e-3,
    )
    wrong_eps_expected = np.tensordot(
        head_w[:, :, 0, 0], _silu_np(wrong_eps_norm), axes=([1], [1])
    ).transpose(1, 0, 2, 3).astype(np.float32) + head_b.reshape(1, 4, 1, 1)
    assert float(np.max(np.abs(actual - wrong_eps_expected))) > 1e-2


def test_numeric_nearest_doubling_and_stride2_asymmetric_alignment() -> None:
    """Verify exact nearest 2x upsampling and stride-2 alignment on an asymmetric impulse.

    Routes channel 0 through stem.skip -> down_blocks.0.downsample (stride 2) ->
    down_blocks.1.downsample (stride 2) -> bottleneck_down.downsample (stride 2) ->
    up_blocks.0/1/2 (nearest 2x + project + block.skip on projected half) -> head.
    Stride-2 3x3 conv with pad=1 and center-tap kernel [1, 1] samples even indices
    (0, 2, 4, ...), so an impulse at (8, 16) downsamples by 8x to (1, 2) and
    nearest-upsamples by 8x to the exact uniform 8x8 block [8:16, 16:24].
    """

    pytest.importorskip("onnx")
    pytest.importorskip("onnxruntime")

    weights = _zero_weights("compact")
    # Route a single non-negative channel cleanly via skip connections (positive activations).
    weights["stem.skip.weight"][0, 0, 0, 0] = 1.0
    weights["down_blocks.0.downsample.weight"][0, 0, 1, 1] = 1.0
    weights["down_blocks.1.downsample.weight"][0, 0, 1, 1] = 1.0
    weights["bottleneck_down.downsample.weight"][0, 0, 1, 1] = 1.0
    weights["up_blocks.0.project.weight"][0, 0, 0, 0] = 1.0
    weights["up_blocks.0.block.skip.weight"][0, 0, 0, 0] = 1.0
    weights["up_blocks.1.project.weight"][0, 0, 0, 0] = 1.0
    weights["up_blocks.1.block.skip.weight"][0, 0, 0, 0] = 1.0
    weights["up_blocks.2.project.weight"][0, 0, 0, 0] = 1.0
    weights["up_blocks.2.block.skip.weight"][0, 0, 0, 0] = 1.0
    # Pass channel 0 through head.0 conv (center tap) -> GroupNorm -> SiLU -> head.1
    weights["head.0.0.weight"][0, 0, 1, 1] = 1.0
    weights["head.0.1.weight"][0] = 1.0
    weights["head.1.weight"][0, 0, 0, 0] = 1.0

    image = np.zeros((1, 1, 64, 64), dtype=np.float32)
    # Asymmetric impulse at row 8, col 16 (divisible by 8, breaks transpose/flip symmetry).
    image[0, 0, 8, 16] = 4.0

    session = tg.create_session("compact", weights, patch_size=64)
    logits = session.run(["logits"], {"image": image})[0]

    channel_0 = logits[0, 0]
    active_block = channel_0[8:16, 16:24]
    outside_mask = np.ones((64, 64), dtype=bool)
    outside_mask[8:16, 16:24] = False

    # Nearest 2x repeated three times must produce an exact uniform 8x8 block at [8:16, 16:24].
    assert np.allclose(active_block, active_block[0, 0], rtol=0.0, atol=1e-6)
    assert np.allclose(channel_0[outside_mask], channel_0[0, 0], rtol=0.0, atol=1e-6)
    assert float(active_block[0, 0]) > float(channel_0[0, 0]) + 1.0
    # Channels 1..3 have zero head weights and zero biases.
    np.testing.assert_allclose(logits[0, 1:], 0.0, rtol=0.0, atol=1e-6)


@pytest.mark.parametrize("patch_size", tg.SUPPORTED_PATCH_SIZES)
def test_compact_runs_all_supported_patch_sizes(patch_size: int) -> None:
    pytest.importorskip("onnx")
    pytest.importorskip("onnxruntime")

    weights = _random_weights("compact", seed=55)
    session = tg.create_session("compact", weights, patch_size=patch_size)
    rng = np.random.default_rng(patch_size)
    image = rng.standard_normal((1, 1, patch_size, patch_size), dtype=np.float32)

    logits = session.run(["logits"], {"image": image})[0]
    assert logits.shape == (1, 4, patch_size, patch_size)
    assert logits.dtype == np.float32
    assert np.isfinite(logits).all()


@pytest.mark.parametrize("architecture", ["compact", "large"])
def test_shared_cpu_session_preserves_every_stitched_logit(architecture):
    pytest.importorskip("onnx")
    pytest.importorskip("onnxruntime")
    from loci_engine.training_models import tile_predictor
    from loci_engine.training_pixels import tiled_logits

    cfg = {"architecture": architecture, "patch_size": 64}
    forward = tile_predictor(cfg, _random_weights(architecture))
    plane = np.random.default_rng(2026).random((81, 143), dtype=np.float32)
    expected = tiled_logits(plane, 64, forward)
    assert np.ptp(expected) > 0
    for workers in (2, 3):
        actual = tiled_logits(plane, 64, forward, concurrent_tiles=workers)
        assert expected.tobytes() == actual.tobytes()


def test_all_loci_runtime_factories_disable_platform_telemetry(monkeypatch):
    pytest.importorskip("onnx")
    ort = pytest.importorskip("onnxruntime")
    from loci_engine import model_packages, training_graph

    calls = []
    monkeypatch.setattr(ort, "disable_telemetry_events", lambda: calls.append("disable"))
    assert training_graph._import_onnxruntime() is ort
    assert calls == ["disable"]
    assert model_packages._runtime()[1] is ort
    assert calls == ["disable", "disable"]
