"""Memory-bounded CPU ONNX inference adapter for adapted Cellpose-SAM models.

Runs the frozen 24-block ViT-L SAM feature grid (8x8 patch stride on one
256x256 grayscale tile) followed by the adapted Loci neck and 4-head pixel
shuffle readout using four small reusable standard ``ai.onnx`` CPU sessions.

Parameter arrays are passed as typed graph inputs so the serialized ONNX graphs
contain only tiny static shape and index constants—never a copy of the 1.2 GB
frozen encoder. No PyTorch, pickle, custom operators, or external tensor data
are used.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from types import MappingProxyType
from typing import TYPE_CHECKING, Any

import numpy as np

if TYPE_CHECKING:
    import onnxruntime as ort

TILE = 256
PATCH_SIZE = 8
GRID = TILE // PATCH_SIZE
TOKENS = GRID * GRID
HEADS = 16
HEAD_WIDTH = 64
CHANNELS = HEADS * HEAD_WIDTH
MLP_HIDDEN = 4096
NECK_CHANNELS = 256
OUTPUT_CHANNELS = 4
LAYER_COUNT = 24
GLOBAL_LAYER_STRIDE = 6
GLOBAL_LAYER_REMAINDER = 5
REL_POS_WINDOW_LENGTH = 27
REL_POS_GLOBAL_LENGTH = 127
REL_POS_LENGTHS: tuple[int, int] = (REL_POS_WINDOW_LENGTH, REL_POS_GLOBAL_LENGTH)
REL_POS_SPAN = 2 * GRID - 1
NORM_EPS = 1e-6

ONNX_OPSET_VERSION = 20
INTRA_THREADS = 4
ONNX_IR_VERSION = 9

_ALLOWED_ONNX_OPERATORS = frozenset(
    {
        "Add",
        "Conv",
        "DepthToSpace",
        "Gather",
        "Gelu",
        "Gemm",
        "LayerNormalization",
        "MatMul",
        "Mul",
        "Reshape",
        "Resize",
        "Softmax",
        "Split",
        "Transpose",
    }
)

STEM_WEIGHT_SHAPES: Mapping[str, tuple[int, ...]] = MappingProxyType(
    {
        "encoder.patch_embed.proj.weight": (CHANNELS, 3, PATCH_SIZE, PATCH_SIZE),
        "encoder.patch_embed.proj.bias": (CHANNELS,),
        "encoder.pos_embed": (1, GRID, GRID, CHANNELS),
    }
)

TRAINABLE_WEIGHT_SHAPES: Mapping[str, tuple[int, ...]] = MappingProxyType(
    {
        "encoder.neck.0.weight": (NECK_CHANNELS, CHANNELS, 1, 1),
        "encoder.neck.1.weight": (NECK_CHANNELS,),
        "encoder.neck.1.bias": (NECK_CHANNELS,),
        "encoder.neck.2.weight": (NECK_CHANNELS, NECK_CHANNELS, 3, 3),
        "encoder.neck.3.weight": (NECK_CHANNELS,),
        "encoder.neck.3.bias": (NECK_CHANNELS,),
        "out.weight": (NECK_CHANNELS, NECK_CHANNELS, 1, 1),
        "out.bias": (NECK_CHANNELS,),
    }
)

_BLOCK_PARAM_NAMES: tuple[str, ...] = (
    "norm1.weight",
    "norm1.bias",
    "attn.rel_pos_h",
    "attn.rel_pos_w",
    "attn.qkv.weight",
    "attn.qkv.bias",
    "attn.proj.weight",
    "attn.proj.bias",
    "norm2.weight",
    "norm2.bias",
    "mlp.lin1.weight",
    "mlp.lin1.bias",
    "mlp.lin2.weight",
    "mlp.lin2.bias",
)


class CpsamOrtError(ValueError):
    """Raised when Cellpose-SAM ORT inputs, weights, or ONNX graphs fail checks."""


def block_rel_pos_length(layer: int) -> int:
    """Return the pinned relative position table length for transformer block ``layer``."""

    if isinstance(layer, bool) or not isinstance(layer, int) or not 0 <= layer < LAYER_COUNT:
        raise CpsamOrtError(f"Block index must be in 0..{LAYER_COUNT - 1}, got {layer!r}")
    if layer % GLOBAL_LAYER_STRIDE == GLOBAL_LAYER_REMAINDER:
        return REL_POS_GLOBAL_LENGTH
    return REL_POS_WINDOW_LENGTH


def block_weight_shapes(rel_pos_length: int) -> dict[str, tuple[int, ...]]:
    """Return the exact parameter suffixes and shapes for one transformer block."""

    if isinstance(rel_pos_length, bool) or rel_pos_length not in REL_POS_LENGTHS:
        raise CpsamOrtError(
            f"Unsupported relative position length {rel_pos_length!r}; "
            f"expected one of {REL_POS_LENGTHS}"
        )
    return {
        "norm1.weight": (CHANNELS,),
        "norm1.bias": (CHANNELS,),
        "attn.rel_pos_h": (rel_pos_length, HEAD_WIDTH),
        "attn.rel_pos_w": (rel_pos_length, HEAD_WIDTH),
        "attn.qkv.weight": (3 * CHANNELS, CHANNELS),
        "attn.qkv.bias": (3 * CHANNELS,),
        "attn.proj.weight": (CHANNELS, CHANNELS),
        "attn.proj.bias": (CHANNELS,),
        "norm2.weight": (CHANNELS,),
        "norm2.bias": (CHANNELS,),
        "mlp.lin1.weight": (MLP_HIDDEN, CHANNELS),
        "mlp.lin1.bias": (MLP_HIDDEN,),
        "mlp.lin2.weight": (CHANNELS, MLP_HIDDEN),
        "mlp.lin2.bias": (CHANNELS,),
    }


def expected_original_shapes() -> dict[str, tuple[int, ...]]:
    """Return the 339 frozen encoder tensor names and shapes required from ``original``."""

    shapes = dict(STEM_WEIGHT_SHAPES)
    for layer in range(LAYER_COUNT):
        prefix = f"encoder.blocks.{layer}."
        for suffix, shape in block_weight_shapes(block_rel_pos_length(layer)).items():
            shapes[prefix + suffix] = shape
    return shapes


def _format_key_sample(keys: list[str], *, limit: int = 8) -> str:
    if len(keys) <= limit:
        return ", ".join(keys)
    return f"{', '.join(keys[:limit])}, ... ({len(keys)} total)"


def _validate_array(
    array: Any,
    *,
    name: str,
    shape: tuple[int, ...],
    require_contiguous: bool = False,
    checked_finite_ids: set[int] | None = None,
) -> np.ndarray:
    if not isinstance(array, np.ndarray) or isinstance(array, np.ma.MaskedArray):
        raise CpsamOrtError(f"{name!r} must be a numpy.ndarray, got {type(array).__name__}")
    if array.dtype != np.dtype(np.float32):
        raise CpsamOrtError(f"{name!r} must have dtype float32, got {array.dtype}")
    if tuple(array.shape) != shape:
        raise CpsamOrtError(f"{name!r} must have shape {shape}, got {tuple(array.shape)}")
    if require_contiguous and not array.flags.c_contiguous:
        raise CpsamOrtError(f"{name!r} must be C-contiguous")
    array_id = id(array)
    if checked_finite_ids is None or array_id not in checked_finite_ids:
        if not bool(np.isfinite(array).all()):
            raise CpsamOrtError(f"{name!r} contains non-finite values (NaN or Inf)")
        if checked_finite_ids is not None:
            checked_finite_ids.add(array_id)
    return array if array.flags.c_contiguous else np.ascontiguousarray(array)


def _validate_original(original: Mapping[str, np.ndarray]) -> dict[str, np.ndarray]:
    if not isinstance(original, Mapping):
        raise CpsamOrtError("original must be a mapping from tensor name to float32 ndarray")
    expected = expected_original_shapes()
    missing = sorted(key for key in expected if key not in original)
    if missing:
        raise CpsamOrtError(
            f"original is missing required frozen encoder keys: {_format_key_sample(missing)}"
        )
    validated: dict[str, np.ndarray] = {}
    checked_ids: set[int] = set()
    for key, shape in expected.items():
        validated[key] = _validate_array(
            original[key],
            name=key,
            shape=shape,
            checked_finite_ids=checked_ids,
        )
    return validated


def _validate_weights(weights: Mapping[str, np.ndarray]) -> dict[str, np.ndarray]:
    if not isinstance(weights, Mapping):
        raise CpsamOrtError("weights must be a mapping from parameter name to float32 ndarray")
    for key in weights:
        if not isinstance(key, str):
            raise CpsamOrtError(f"weight keys must be strings, got {type(key).__name__}")
    actual_keys = set(weights.keys())
    expected_keys = set(TRAINABLE_WEIGHT_SHAPES.keys())
    missing = sorted(expected_keys - actual_keys)
    unexpected = sorted(actual_keys - expected_keys)
    if missing or unexpected:
        parts: list[str] = []
        if missing:
            parts.append(f"missing keys: {_format_key_sample(missing)}")
        if unexpected:
            parts.append(f"unexpected keys: {_format_key_sample(unexpected)}")
        raise CpsamOrtError(f"weights keys do not match Cellpose-SAM adapter ({'; '.join(parts)})")
    return {
        key: _validate_array(weights[key], name=key, shape=shape)
        for key, shape in TRAINABLE_WEIGHT_SHAPES.items()
    }


def _import_onnx() -> Any:
    try:
        import onnx
    except ImportError as exc:
        raise RuntimeError(
            "Building Loci ONNX Cellpose-SAM graphs requires the optional 'onnx' dependency"
        ) from exc
    return onnx


def _import_onnxruntime() -> Any:
    try:
        import onnxruntime
    except ImportError as exc:
        raise RuntimeError(
            "Running Loci ONNX Cellpose-SAM graphs requires the optional 'onnxruntime' dependency"
        ) from exc
    onnxruntime.disable_telemetry_events()
    return onnxruntime


def _static_float_dims(value_info: Any, *, onnx: Any, label: str) -> tuple[int, ...]:
    tensor_type = value_info.type.tensor_type
    if tensor_type.elem_type != onnx.TensorProto.FLOAT:
        raise CpsamOrtError(f"ONNX {label} must have element type float32")
    dims: list[int] = []
    for dim in tensor_type.shape.dim:
        if dim.dim_param or dim.dim_value < 1:
            raise CpsamOrtError(f"ONNX {label} must have positive static dimensions")
        dims.append(int(dim.dim_value))
    return tuple(dims)


def _verify_onnx_model(
    model: Any,
    *,
    onnx: Any,
    expected_inputs: Mapping[str, tuple[int, ...]],
    expected_outputs: Mapping[str, tuple[int, ...]],
) -> None:
    if model.functions:
        raise CpsamOrtError("Generated ONNX graph must not define local functions")

    opset_imports = {entry.domain or "ai.onnx": entry.version for entry in model.opset_import}
    if opset_imports != {"ai.onnx": ONNX_OPSET_VERSION}:
        raise CpsamOrtError(
            f"Generated ONNX graph must import only ai.onnx opset {ONNX_OPSET_VERSION}"
        )

    for node in model.graph.node:
        if node.domain not in {"", "ai.onnx"}:
            raise CpsamOrtError(f"Custom ONNX operator domain is forbidden: {node.domain!r}")
        if node.op_type not in _ALLOWED_ONNX_OPERATORS:
            raise CpsamOrtError(f"Unexpected ONNX operator in graph: {node.op_type!r}")
        for attribute in node.attribute:
            if attribute.type in {attribute.GRAPH, attribute.GRAPHS}:
                raise CpsamOrtError("Nested ONNX graph attributes are forbidden")

    if model.graph.sparse_initializer:
        raise CpsamOrtError("Sparse ONNX initializers are not permitted")

    for tensor in model.graph.initializer:
        if getattr(tensor, "data_location", 0) == onnx.TensorProto.EXTERNAL or getattr(
            tensor, "external_data", ()
        ):
            raise CpsamOrtError("External ONNX tensor data is forbidden")

    try:
        onnx.checker.check_model(model, full_check=True)
        inferred = onnx.shape_inference.infer_shapes(model, strict_mode=True, data_prop=True)
    except Exception as exc:
        raise CpsamOrtError("ONNX checker or static shape inference failed") from exc

    actual_inputs = [
        (info.name, _static_float_dims(info, onnx=onnx, label=f"input {info.name!r}"))
        for info in inferred.graph.input
    ]
    actual_outputs = [
        (info.name, _static_float_dims(info, onnx=onnx, label=f"output {info.name!r}"))
        for info in inferred.graph.output
    ]
    if actual_inputs != list(expected_inputs.items()):
        raise CpsamOrtError("Generated ONNX input contract does not match specification")
    if actual_outputs != list(expected_outputs.items()):
        raise CpsamOrtError("Generated ONNX output contract does not match specification")

    for info in inferred.graph.value_info:
        _static_float_dims(info, onnx=onnx, label=f"intermediate {info.name!r}")


def _make_model(
    onnx: Any,
    *,
    name: str,
    nodes: list[Any],
    inputs: Mapping[str, tuple[int, ...]],
    outputs: Mapping[str, tuple[int, ...]],
    initializers: list[Any] | None = None,
) -> bytes:
    helper = onnx.helper
    tensor_float = onnx.TensorProto.FLOAT
    graph = helper.make_graph(
        nodes,
        name,
        inputs=[
            helper.make_tensor_value_info(tensor_name, tensor_float, list(shape))
            for tensor_name, shape in inputs.items()
        ],
        outputs=[
            helper.make_tensor_value_info(tensor_name, tensor_float, list(shape))
            for tensor_name, shape in outputs.items()
        ],
        initializer=initializers or [],
    )
    model = helper.make_model(
        graph,
        producer_name="loci-engine",
        ir_version=ONNX_IR_VERSION,
        opset_imports=[helper.make_opsetid("", ONNX_OPSET_VERSION)],
    )
    _verify_onnx_model(model, onnx=onnx, expected_inputs=inputs, expected_outputs=outputs)
    return bytes(model.SerializeToString())


def _build_stem_graph(
    onnx: Any,
) -> tuple[bytes, dict[str, tuple[int, ...]], dict[str, tuple[int, ...]]]:
    helper = onnx.helper
    inputs = {
        "tile": (1, 1, TILE, TILE),
        "patch_embed.proj.weight": (CHANNELS, 1, PATCH_SIZE, PATCH_SIZE),
        "patch_embed.proj.bias": (CHANNELS,),
        "pos_embed": (1, GRID, GRID, CHANNELS),
    }
    outputs = {"tokens": (1, GRID, GRID, CHANNELS)}
    nodes = [
        helper.make_node(
            "Conv",
            inputs=["tile", "patch_embed.proj.weight", "patch_embed.proj.bias"],
            outputs=["conv.out"],
            name="stem.patch_embed",
            kernel_shape=[PATCH_SIZE, PATCH_SIZE],
            strides=[PATCH_SIZE, PATCH_SIZE],
            pads=[0, 0, 0, 0],
            dilations=[1, 1],
            group=1,
        ),
        helper.make_node(
            "Transpose",
            inputs=["conv.out"],
            outputs=["nhwc.out"],
            name="stem.to_nhwc",
            perm=[0, 2, 3, 1],
        ),
        helper.make_node(
            "Add",
            inputs=["nhwc.out", "pos_embed"],
            outputs=["tokens"],
            name="stem.add_pos_embed",
        ),
    ]
    return (
        _make_model(onnx, name="loci_cpsam_stem", nodes=nodes, inputs=inputs, outputs=outputs),
        inputs,
        outputs,
    )


def _add_rel_pos_nodes(
    helper: Any,
    nodes: list[Any],
    *,
    axis_tag: str,
    table_input: str,
    pos_perm: list[int],
    out_perm: list[int],
    out_shape_const: str,
    out_name: str,
) -> None:
    p = f"rel_{axis_tag}"
    nodes.extend(
        [
            helper.make_node("Transpose", [table_input], [f"{p}.t"], name=f"{p}.t", perm=[1, 0]),
            helper.make_node("Reshape", [f"{p}.t", "c.rel_in"], [f"{p}.3d"], name=f"{p}.to_3d"),
            helper.make_node(
                "Resize",
                [f"{p}.3d", "", "", "c.rel_out"],
                [f"{p}.resized"],
                name=f"{p}.resize",
                mode="linear",
                coordinate_transformation_mode="half_pixel",
            ),
            helper.make_node(
                "Reshape", [f"{p}.resized", "c.rel_2d"], [f"{p}.2d"], name=f"{p}.to_2d"
            ),
            helper.make_node(
                "Transpose", [f"{p}.2d"], [f"{p}.span"], name=f"{p}.to_span", perm=[1, 0]
            ),
            helper.make_node(
                "Gather", [f"{p}.span", "c.rel_idx"], [f"{p}.grid"], name=f"{p}.gather", axis=0
            ),
            helper.make_node(
                "Transpose", [f"{p}.grid"], [f"{p}.grid_t"], name=f"{p}.grid_t", perm=[0, 2, 1]
            ),
            helper.make_node(
                "Transpose", ["positions"], [f"{p}.q_perm"], name=f"{p}.q_perm", perm=pos_perm
            ),
            helper.make_node(
                "Reshape", [f"{p}.q_perm", "c.g_hg_d"], [f"{p}.q_3d"], name=f"{p}.q_3d"
            ),
            helper.make_node(
                "MatMul", [f"{p}.q_3d", f"{p}.grid_t"], [f"{p}.mm"], name=f"{p}.matmul"
            ),
            helper.make_node("Reshape", [f"{p}.mm", "c.g_h_g_g"], [f"{p}.4d"], name=f"{p}.to_4d"),
            helper.make_node(
                "Transpose", [f"{p}.4d"], [f"{p}.aligned"], name=f"{p}.align", perm=out_perm
            ),
            helper.make_node(
                "Reshape", [f"{p}.aligned", out_shape_const], [out_name], name=f"{p}.to_5d"
            ),
        ]
    )


def _build_block_graph(
    onnx: Any,
    rel_pos_length: int,
) -> tuple[bytes, dict[str, tuple[int, ...]], dict[str, tuple[int, ...]]]:
    param_shapes = block_weight_shapes(rel_pos_length)
    helper = onnx.helper
    from_array = onnx.numpy_helper.from_array

    inputs: dict[str, tuple[int, ...]] = {"x": (1, GRID, GRID, CHANNELS), **param_shapes}
    outputs = {"y": (1, GRID, GRID, CHANNELS)}

    ix = np.arange(GRID, dtype=np.int64)
    rel_idx = np.ascontiguousarray(ix[:, None] - ix[None, :] + (GRID - 1), dtype=np.int64)
    initializers = [
        from_array(np.array([TOKENS, CHANNELS], dtype=np.int64), "c.tok_ch"),
        from_array(np.array([1, GRID, GRID, CHANNELS], dtype=np.int64), "c.grid_ch"),
        from_array(np.array([TOKENS, 3, HEADS, HEAD_WIDTH], dtype=np.int64), "c.qkv4"),
        from_array(np.array([HEADS, TOKENS, HEAD_WIDTH], dtype=np.int64), "c.htd"),
        from_array(np.array([HEADS, GRID, GRID, HEAD_WIDTH], dtype=np.int64), "c.pos"),
        from_array(np.array([GRID, HEADS * GRID, HEAD_WIDTH], dtype=np.int64), "c.g_hg_d"),
        from_array(np.array([GRID, HEADS, GRID, GRID], dtype=np.int64), "c.g_h_g_g"),
        from_array(np.array([HEADS, GRID, GRID, GRID, 1], dtype=np.int64), "c.rows5"),
        from_array(np.array([HEADS, GRID, GRID, 1, GRID], dtype=np.int64), "c.cols5"),
        from_array(np.array([HEADS, GRID, GRID, GRID, GRID], dtype=np.int64), "c.scores5"),
        from_array(np.array([HEADS, TOKENS, TOKENS], dtype=np.int64), "c.scores3"),
        from_array(np.array([1, HEAD_WIDTH, rel_pos_length], dtype=np.int64), "c.rel_in"),
        from_array(np.array([1, HEAD_WIDTH, REL_POS_SPAN], dtype=np.int64), "c.rel_out"),
        from_array(np.array([HEAD_WIDTH, REL_POS_SPAN], dtype=np.int64), "c.rel_2d"),
        from_array(rel_idx, "c.rel_idx"),
        from_array(np.array(HEAD_WIDTH**-0.5, dtype=np.float32), "c.q_scale"),
        from_array(np.array([1, 1, 1], dtype=np.int64), "c.split3"),
    ]

    nodes = [
        helper.make_node("Reshape", ["x", "c.tok_ch"], ["x2d"], name="block.x_to_2d"),
        helper.make_node(
            "LayerNormalization",
            ["x2d", "norm1.weight", "norm1.bias"],
            ["norm1"],
            name="block.norm1",
            axis=-1,
            epsilon=NORM_EPS,
        ),
        helper.make_node(
            "Gemm",
            ["norm1", "attn.qkv.weight", "attn.qkv.bias"],
            ["qkv"],
            name="block.attn_qkv",
            transB=1,
        ),
        helper.make_node("Reshape", ["qkv", "c.qkv4"], ["qkv4"], name="block.qkv_4d"),
        helper.make_node(
            "Transpose", ["qkv4"], ["qkv_perm"], name="block.qkv_perm", perm=[1, 2, 0, 3]
        ),
        helper.make_node(
            "Split", ["qkv_perm", "c.split3"], ["q1", "k1", "v1"], name="block.qkv_split", axis=0
        ),
        helper.make_node("Reshape", ["q1", "c.htd"], ["q"], name="block.q_3d"),
        helper.make_node("Reshape", ["k1", "c.htd"], ["k"], name="block.k_3d"),
        helper.make_node("Reshape", ["v1", "c.htd"], ["v"], name="block.v_3d"),
        helper.make_node("Mul", ["q", "c.q_scale"], ["q_scaled"], name="block.q_scale"),
        helper.make_node("Transpose", ["k"], ["k_t"], name="block.k_t", perm=[0, 2, 1]),
        helper.make_node("MatMul", ["q_scaled", "k_t"], ["scores"], name="block.scores"),
        helper.make_node("Reshape", ["scores", "c.scores5"], ["scores5"], name="block.scores_5d"),
        helper.make_node("Reshape", ["q", "c.pos"], ["positions"], name="block.positions"),
    ]
    _add_rel_pos_nodes(
        helper,
        nodes,
        axis_tag="h",
        table_input="attn.rel_pos_h",
        pos_perm=[1, 0, 2, 3],
        out_perm=[1, 0, 2, 3],
        out_shape_const="c.rows5",
        out_name="rows5",
    )
    nodes.append(helper.make_node("Add", ["scores5", "rows5"], ["scores5_h"], name="block.add_h"))
    _add_rel_pos_nodes(
        helper,
        nodes,
        axis_tag="w",
        table_input="attn.rel_pos_w",
        pos_perm=[2, 0, 1, 3],
        out_perm=[1, 2, 0, 3],
        out_shape_const="c.cols5",
        out_name="cols5",
    )
    nodes.extend(
        [
            helper.make_node("Add", ["scores5_h", "cols5"], ["scores5_hw"], name="block.add_w"),
            helper.make_node(
                "Reshape", ["scores5_hw", "c.scores3"], ["scores_biased"], name="block.scores_3d"
            ),
            helper.make_node("Softmax", ["scores_biased"], ["probs"], name="block.softmax", axis=2),
            helper.make_node("MatMul", ["probs", "v"], ["attended"], name="block.attend"),
            helper.make_node(
                "Transpose", ["attended"], ["att_t"], name="block.att_t", perm=[1, 0, 2]
            ),
            helper.make_node("Reshape", ["att_t", "c.tok_ch"], ["merged"], name="block.merge"),
            helper.make_node(
                "Gemm",
                ["merged", "attn.proj.weight", "attn.proj.bias"],
                ["proj"],
                name="block.attn_proj",
                transB=1,
            ),
            helper.make_node("Add", ["x2d", "proj"], ["skip"], name="block.skip_attn"),
            helper.make_node(
                "LayerNormalization",
                ["skip", "norm2.weight", "norm2.bias"],
                ["norm2"],
                name="block.norm2",
                axis=-1,
                epsilon=NORM_EPS,
            ),
            helper.make_node(
                "Gemm",
                ["norm2", "mlp.lin1.weight", "mlp.lin1.bias"],
                ["mlp_h"],
                name="block.mlp_lin1",
                transB=1,
            ),
            helper.make_node(
                "Gelu", ["mlp_h"], ["mlp_act"], name="block.mlp_gelu", approximate="none"
            ),
            helper.make_node(
                "Gemm",
                ["mlp_act", "mlp.lin2.weight", "mlp.lin2.bias"],
                ["mlp_out"],
                name="block.mlp_lin2",
                transB=1,
            ),
            helper.make_node("Add", ["skip", "mlp_out"], ["y2d"], name="block.skip_mlp"),
            helper.make_node("Reshape", ["y2d", "c.grid_ch"], ["y"], name="block.y_to_4d"),
        ]
    )
    return (
        _make_model(
            onnx,
            name=f"loci_cpsam_block_{rel_pos_length}",
            nodes=nodes,
            inputs=inputs,
            outputs=outputs,
            initializers=initializers,
        ),
        inputs,
        outputs,
    )


def _build_neck_graph(
    onnx: Any,
) -> tuple[bytes, dict[str, tuple[int, ...]], dict[str, tuple[int, ...]]]:
    helper = onnx.helper
    inputs: dict[str, tuple[int, ...]] = {
        "features": (1, CHANNELS, GRID, GRID),
        **TRAINABLE_WEIGHT_SHAPES,
    }
    outputs = {"logits": (1, OUTPUT_CHANNELS, TILE, TILE)}
    nodes = [
        helper.make_node(
            "Conv",
            inputs=["features", "encoder.neck.0.weight"],
            outputs=["neck0"],
            name="neck.conv0",
            kernel_shape=[1, 1],
            strides=[1, 1],
            pads=[0, 0, 0, 0],
            dilations=[1, 1],
            group=1,
        ),
        helper.make_node(
            "Transpose", ["neck0"], ["neck0_nhwc"], name="neck.n1_in", perm=[0, 2, 3, 1]
        ),
        helper.make_node(
            "LayerNormalization",
            ["neck0_nhwc", "encoder.neck.1.weight", "encoder.neck.1.bias"],
            ["neck1_nhwc"],
            name="neck.norm1",
            axis=-1,
            epsilon=NORM_EPS,
        ),
        helper.make_node(
            "Transpose", ["neck1_nhwc"], ["neck1"], name="neck.n1_out", perm=[0, 3, 1, 2]
        ),
        helper.make_node(
            "Conv",
            inputs=["neck1", "encoder.neck.2.weight"],
            outputs=["neck2"],
            name="neck.conv2",
            kernel_shape=[3, 3],
            strides=[1, 1],
            pads=[1, 1, 1, 1],
            dilations=[1, 1],
            group=1,
        ),
        helper.make_node(
            "Transpose", ["neck2"], ["neck2_nhwc"], name="neck.n3_in", perm=[0, 2, 3, 1]
        ),
        helper.make_node(
            "LayerNormalization",
            ["neck2_nhwc", "encoder.neck.3.weight", "encoder.neck.3.bias"],
            ["neck3_nhwc"],
            name="neck.norm3",
            axis=-1,
            epsilon=NORM_EPS,
        ),
        helper.make_node(
            "Transpose", ["neck3_nhwc"], ["neck3"], name="neck.n3_out", perm=[0, 3, 1, 2]
        ),
        helper.make_node(
            "Conv",
            inputs=["neck3", "out.weight", "out.bias"],
            outputs=["out_conv"],
            name="neck.out",
            kernel_shape=[1, 1],
            strides=[1, 1],
            pads=[0, 0, 0, 0],
            dilations=[1, 1],
            group=1,
        ),
        helper.make_node(
            "DepthToSpace",
            inputs=["out_conv"],
            outputs=["logits"],
            name="neck.pixel_shuffle",
            blocksize=PATCH_SIZE,
            mode="CRD",
        ),
    ]
    return (
        _make_model(onnx, name="loci_cpsam_neck", nodes=nodes, inputs=inputs, outputs=outputs),
        inputs,
        outputs,
    )


def _create_cpu_session(
    graph_bytes: bytes,
    *,
    ort: Any,
    expected_inputs: Mapping[str, tuple[int, ...]],
    expected_outputs: Mapping[str, tuple[int, ...]],
) -> ort.InferenceSession:
    if "CPUExecutionProvider" not in ort.get_available_providers():
        raise RuntimeError("This ONNX Runtime build has no CPUExecutionProvider")

    options = ort.SessionOptions()
    options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    # A small, fixed pool per operation. Sessions execute sequentially,
    # so their inactive workers should yield to the desktop.
    options.intra_op_num_threads = INTRA_THREADS
    options.add_session_config_entry("session.intra_op.allow_spinning", "0")
    options.inter_op_num_threads = 1
    options.enable_cpu_mem_arena = False
    options.enable_mem_pattern = False
    options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
    options.use_deterministic_compute = True
    options.add_session_config_entry("session.use_env_allocators", "0")

    try:
        session = ort.InferenceSession(
            graph_bytes,
            sess_options=options,
            providers=["CPUExecutionProvider"],
        )
    except Exception as exc:
        raise CpsamOrtError("ONNX Runtime rejected the verified Cellpose-SAM graph") from exc

    if session.get_providers() != ["CPUExecutionProvider"]:
        raise CpsamOrtError(f"Expected CPUExecutionProvider only, got {session.get_providers()!r}")

    actual_inputs = [(item.name, tuple(item.shape), item.type) for item in session.get_inputs()]
    actual_outputs = [(item.name, tuple(item.shape), item.type) for item in session.get_outputs()]
    want_inputs = [(name, shape, "tensor(float)") for name, shape in expected_inputs.items()]
    want_outputs = [(name, shape, "tensor(float)") for name, shape in expected_outputs.items()]
    if actual_inputs != want_inputs:
        raise CpsamOrtError("ONNX Runtime input contract does not match specification")
    if actual_outputs != want_outputs:
        raise CpsamOrtError("ONNX Runtime output contract does not match specification")

    return session


def create_predictor(
    original: Mapping[str, np.ndarray],
    weights: Mapping[str, np.ndarray],
    *,
    check: Callable[[], Any] | None = None,
    reference: Mapping[str, np.ndarray] | None = None,
) -> Callable[[np.ndarray], np.ndarray]:
    """Build a deterministic CPU predictor for an adapted Cellpose-SAM model.

    Parameters
    ----------
    original:
        Mapping providing the 339 frozen Cellpose-SAM encoder arrays (such as the
        348-tensor mapping returned by ``training_cpsam_data.original()``). Extra
        unused entries (e.g. ``W2``, original readout) are ignored. Arrays are
        referenced without copying when already C-contiguous ``float32``.
    weights:
        Mapping providing the exact eight validated ``TRAINABLE`` adapter arrays
        (``encoder.neck.*`` and ``out.*``) as finite ``float32`` arrays.
    reference:
        Optional second readout on the same fixed features. With a reference,
        channels 0..3 are the fitted model and 4..7 are the baseline.
    check:
        Optional zero-argument cancellation callback invoked before each of the
        24 transformer blocks.

    Returns
    -------
    Callable[[np.ndarray], np.ndarray]
        Predictor accepting one contiguous finite ``float32`` tile of shape
        ``(1, 1, 256, 256)`` and returning finite ``float32`` logits of shape
        ``(1, 4, 256, 256)`` (eight channels when comparing).
    """

    if check is not None and not callable(check):
        raise CpsamOrtError("check must be callable or None")

    validated_original = _validate_original(original)
    validated_weights = _validate_weights(weights)
    second = _validate_weights(reference) if reference is not None else None

    onnx = _import_onnx()
    ort = _import_onnxruntime()

    stem_bytes, stem_in, stem_out = _build_stem_graph(onnx)
    block27_bytes, block27_in, block27_out = _build_block_graph(onnx, REL_POS_WINDOW_LENGTH)
    block127_bytes, block127_in, block127_out = _build_block_graph(onnx, REL_POS_GLOBAL_LENGTH)
    neck_bytes, neck_in, neck_out = _build_neck_graph(onnx)

    stem_session = _create_cpu_session(
        stem_bytes, ort=ort, expected_inputs=stem_in, expected_outputs=stem_out
    )
    block_sessions = {
        REL_POS_WINDOW_LENGTH: _create_cpu_session(
            block27_bytes, ort=ort, expected_inputs=block27_in, expected_outputs=block27_out
        ),
        REL_POS_GLOBAL_LENGTH: _create_cpu_session(
            block127_bytes, ort=ort, expected_inputs=block127_in, expected_outputs=block127_out
        ),
    }
    neck_session = _create_cpu_session(
        neck_bytes, ort=ort, expected_inputs=neck_in, expected_outputs=neck_out
    )

    stem_feed = {
        # Normalized grayscale input occupies channel zero; channels 1 and 2 are zero.
        "patch_embed.proj.weight": np.ascontiguousarray(
            validated_original["encoder.patch_embed.proj.weight"][:, :1, :, :]
        ),
        "patch_embed.proj.bias": validated_original["encoder.patch_embed.proj.bias"],
        "pos_embed": validated_original["encoder.pos_embed"],
    }
    block_schedule: tuple[tuple[Any, dict[str, np.ndarray]], ...] = tuple(
        (
            block_sessions[block_rel_pos_length(layer)],
            {
                suffix: validated_original[f"encoder.blocks.{layer}.{suffix}"]
                for suffix in _BLOCK_PARAM_NAMES
            },
        )
        for layer in range(LAYER_COUNT)
    )
    neck_feed = dict(validated_weights)

    def predict(tile: np.ndarray) -> np.ndarray:
        checked_tile = _validate_array(
            tile,
            name="tile",
            shape=(1, 1, TILE, TILE),
            require_contiguous=True,
        )
        tokens = stem_session.run(["tokens"], {"tile": checked_tile, **stem_feed})[0]
        for block_session, params in block_schedule:
            if check is not None:
                check()
            tokens = block_session.run(["y"], {"x": tokens, **params})[0]
        features = np.ascontiguousarray(np.moveaxis(tokens, -1, 1))

        def head(arrays):
            return _validate_array(
                neck_session.run(["logits"], {"features": features, **arrays})[0],
                name="logits",
                shape=(1, OUTPUT_CHANNELS, TILE, TILE),
            )

        current = head(neck_feed)
        if second is None:
            return current
        if check is not None:
            check()
        return np.concatenate((current, head(second)), axis=1)

    return predict


__all__ = [
    "CHANNELS",
    "CpsamOrtError",
    "GLOBAL_LAYER_REMAINDER",
    "GLOBAL_LAYER_STRIDE",
    "GRID",
    "HEADS",
    "HEAD_WIDTH",
    "LAYER_COUNT",
    "MLP_HIDDEN",
    "NECK_CHANNELS",
    "NORM_EPS",
    "ONNX_IR_VERSION",
    "ONNX_OPSET_VERSION",
    "OUTPUT_CHANNELS",
    "PATCH_SIZE",
    "REL_POS_GLOBAL_LENGTH",
    "REL_POS_LENGTHS",
    "REL_POS_SPAN",
    "REL_POS_WINDOW_LENGTH",
    "STEM_WEIGHT_SHAPES",
    "TILE",
    "TOKENS",
    "TRAINABLE_WEIGHT_SHAPES",
    "block_rel_pos_length",
    "block_weight_shapes",
    "create_predictor",
    "expected_original_shapes",
]
