"""Inference-only reproducible CPU ONNX adapter for LociResidualUNet.

Builds standard ``ai.onnx`` inference graphs directly from ONNX helper operators
for the exact ``LociResidualUNet`` architecture defined in
``loci_modeling.model`` (``in_channels=1``, ``group_norm_groups=8``,
``dropout=0``) without importing or depending on PyTorch.

Supported architectures:
- ``compact``: ``base_channels=8``, ``depth=3``
- ``large``: ``base_channels=24``, ``depth=4``

Supported fixed square patch sizes: ``64``, ``128``, ``256``, ``512``.
Input tensor: ``image`` with fixed shape ``[1, 1, S, S]`` (``float32``).
Output tensor: ``logits`` with fixed shape ``[1, 4, S, S]`` (``float32``),
ordered as ``(foreground_logit, boundary_logit, offset_x, offset_y)``.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from types import MappingProxyType
from typing import TYPE_CHECKING, Any

import numpy as np

if TYPE_CHECKING:
    import onnxruntime as ort

IN_CHANNELS = 1
GROUP_NORM_GROUPS = 8
GROUP_NORM_EPS = 1e-5
DROPOUT = 0.0

INPUT_NAME = "image"
OUTPUT_NAME = "logits"
OUTPUT_CHANNELS: tuple[str, str, str, str] = (
    "foreground_logit",
    "boundary_logit",
    "offset_x",
    "offset_y",
)
SUPPORTED_PATCH_SIZES: tuple[int, ...] = (64, 128, 256, 512)

ONNX_OPSET_VERSION = 17
ONNX_IR_VERSION = 8

_ALLOWED_ONNX_OPERATORS = frozenset(
    {
        "Add",
        "Concat",
        "Conv",
        "InstanceNormalization",
        "Mul",
        "Reshape",
        "Resize",
        "Sigmoid",
    }
)


class TrainingGraphError(ValueError):
    """Raised when architecture, patch size, weights, or graph checks fail."""


@dataclass(frozen=True, slots=True)
class ArchitectureSpec:
    """Immutable specification of a supported LociResidualUNet variant."""

    name: str
    in_channels: int
    base_channels: int
    depth: int
    group_norm_groups: int
    dropout: float

    @property
    def channels(self) -> tuple[int, ...]:
        return tuple(self.base_channels * (2**level) for level in range(self.depth))

    @property
    def bottleneck_channels(self) -> int:
        return self.channels[-1] * 2


ARCHITECTURES: Mapping[str, ArchitectureSpec] = MappingProxyType(
    {
        "compact": ArchitectureSpec(
            name="compact",
            in_channels=IN_CHANNELS,
            base_channels=8,
            depth=3,
            group_norm_groups=GROUP_NORM_GROUPS,
            dropout=DROPOUT,
        ),
        "large": ArchitectureSpec(
            name="large",
            in_channels=IN_CHANNELS,
            base_channels=24,
            depth=4,
            group_norm_groups=GROUP_NORM_GROUPS,
            dropout=DROPOUT,
        ),
    }
)
SUPPORTED_ARCHITECTURES: tuple[str, ...] = tuple(ARCHITECTURES.keys())


def _normalization_groups(channels: int, requested: int) -> int:
    for groups in range(min(channels, requested), 0, -1):
        if channels % groups == 0:
            return groups
    return 1


def get_architecture_spec(architecture: str) -> ArchitectureSpec:
    """Return the validated specification for a supported architecture key."""

    if not isinstance(architecture, str) or architecture not in ARCHITECTURES:
        supported = ", ".join(SUPPORTED_ARCHITECTURES)
        raise TrainingGraphError(
            f"Unsupported architecture {architecture!r}; expected one of: {supported}"
        )
    return ARCHITECTURES[architecture]


def _append_conv_norm_act_shapes(
    shapes: dict[str, tuple[int, ...]],
    prefix: str,
    in_channels: int,
    out_channels: int,
) -> None:
    shapes[f"{prefix}.0.weight"] = (out_channels, in_channels, 3, 3)
    shapes[f"{prefix}.1.weight"] = (out_channels,)
    shapes[f"{prefix}.1.bias"] = (out_channels,)


def _append_residual_block_shapes(
    shapes: dict[str, tuple[int, ...]],
    prefix: str,
    in_channels: int,
    out_channels: int,
) -> None:
    _append_conv_norm_act_shapes(shapes, f"{prefix}.first", in_channels, out_channels)
    shapes[f"{prefix}.second.0.weight"] = (out_channels, out_channels, 3, 3)
    shapes[f"{prefix}.second.1.weight"] = (out_channels,)
    shapes[f"{prefix}.second.1.bias"] = (out_channels,)
    if in_channels != out_channels:
        shapes[f"{prefix}.skip.weight"] = (out_channels, in_channels, 1, 1)


def _append_down_block_shapes(
    shapes: dict[str, tuple[int, ...]],
    prefix: str,
    in_channels: int,
    out_channels: int,
) -> None:
    shapes[f"{prefix}.downsample.weight"] = (out_channels, in_channels, 3, 3)
    shapes[f"{prefix}.downsample.bias"] = (out_channels,)
    _append_residual_block_shapes(shapes, f"{prefix}.block", out_channels, out_channels)


def _append_up_block_shapes(
    shapes: dict[str, tuple[int, ...]],
    prefix: str,
    in_channels: int,
    skip_channels: int,
    out_channels: int,
) -> None:
    shapes[f"{prefix}.project.weight"] = (out_channels, in_channels, 1, 1)
    shapes[f"{prefix}.project.bias"] = (out_channels,)
    _append_residual_block_shapes(
        shapes,
        f"{prefix}.block",
        out_channels + skip_channels,
        out_channels,
    )


def expected_weight_shapes(architecture: str) -> dict[str, tuple[int, ...]]:
    """Return the exact state_dict parameter names and shapes for ``architecture``."""

    spec = get_architecture_spec(architecture)
    channels = spec.channels
    bottleneck_channels = spec.bottleneck_channels
    shapes: dict[str, tuple[int, ...]] = {}

    _append_residual_block_shapes(shapes, "stem", spec.in_channels, channels[0])
    for index in range(len(channels) - 1):
        _append_down_block_shapes(
            shapes,
            f"down_blocks.{index}",
            channels[index],
            channels[index + 1],
        )
    _append_down_block_shapes(shapes, "bottleneck_down", channels[-1], bottleneck_channels)

    current_channels = bottleneck_channels
    for index, skip_channels in enumerate(reversed(channels)):
        _append_up_block_shapes(
            shapes,
            f"up_blocks.{index}",
            current_channels,
            skip_channels,
            skip_channels,
        )
        current_channels = skip_channels

    _append_conv_norm_act_shapes(shapes, "head.0", channels[0], channels[0])
    shapes["head.1.weight"] = (len(OUTPUT_CHANNELS), channels[0], 1, 1)
    shapes["head.1.bias"] = (len(OUTPUT_CHANNELS),)
    return shapes


def _validate_patch_size(patch_size: int, spec: ArchitectureSpec) -> int:
    if isinstance(patch_size, bool) or not isinstance(patch_size, int):
        raise TrainingGraphError(
            f"patch_size must be an integer in {SUPPORTED_PATCH_SIZES}, got {patch_size!r}"
        )
    if patch_size not in SUPPORTED_PATCH_SIZES:
        raise TrainingGraphError(
            f"Unsupported patch_size {patch_size}; expected one of {SUPPORTED_PATCH_SIZES}"
        )
    divisor = 2**spec.depth
    if patch_size % divisor != 0:
        raise TrainingGraphError(
            f"patch_size {patch_size} must be divisible by 2**depth ({divisor})"
        )
    return patch_size


def _format_key_sample(keys: list[str], *, limit: int = 8) -> str:
    if len(keys) <= limit:
        return ", ".join(keys)
    shown = ", ".join(keys[:limit])
    return f"{shown}, ... ({len(keys)} total)"


def _validate_weights(
    spec: ArchitectureSpec,
    weights: Mapping[str, np.ndarray],
) -> dict[str, np.ndarray]:
    if not isinstance(weights, Mapping):
        raise TrainingGraphError("weights must be a mapping from parameter name to float32 ndarray")
    for key in weights:
        if not isinstance(key, str):
            raise TrainingGraphError(f"weight keys must be strings, got {type(key).__name__}")

    expected = expected_weight_shapes(spec.name)
    actual_keys = set(weights.keys())
    expected_keys = set(expected.keys())
    missing = sorted(expected_keys - actual_keys)
    unexpected = sorted(actual_keys - expected_keys)
    if missing or unexpected:
        parts: list[str] = []
        if missing:
            parts.append(f"missing keys: {_format_key_sample(missing)}")
        if unexpected:
            parts.append(f"unexpected keys: {_format_key_sample(unexpected)}")
        raise TrainingGraphError(
            f"weights keys do not match architecture {spec.name!r} ({'; '.join(parts)})"
        )

    validated: dict[str, np.ndarray] = {}
    float32_dtype = np.dtype(np.float32)
    for key, expected_shape in expected.items():
        array = weights[key]
        if not isinstance(array, np.ndarray) or isinstance(array, np.ma.MaskedArray):
            raise TrainingGraphError(
                f"weight {key!r} must be a numpy.ndarray, got {type(array).__name__}"
            )
        if array.dtype != float32_dtype:
            raise TrainingGraphError(f"weight {key!r} must have dtype float32, got {array.dtype}")
        if tuple(array.shape) != expected_shape:
            raise TrainingGraphError(
                f"weight {key!r} must have shape {expected_shape}, got {tuple(array.shape)}"
            )
        if not bool(np.isfinite(array).all()):
            raise TrainingGraphError(f"weight {key!r} contains non-finite values (NaN or Inf)")
        validated[key] = np.ascontiguousarray(array)
    return validated


def _import_onnx() -> Any:
    try:
        import onnx
    except ImportError as exc:
        raise RuntimeError(
            "Building Loci ONNX training graphs requires the optional 'onnx' dependency"
        ) from exc
    return onnx


def _import_onnxruntime() -> Any:
    try:
        import onnxruntime
    except ImportError as exc:
        raise RuntimeError(
            "Running Loci ONNX training graphs requires the optional 'onnxruntime' dependency"
        ) from exc
    onnxruntime.disable_telemetry_events()
    return onnxruntime


class _GraphBuilder:
    """Deterministic builder for standard ai.onnx LociResidualUNet graphs."""

    def __init__(
        self,
        *,
        onnx: Any,
        spec: ArchitectureSpec,
        weights: Mapping[str, np.ndarray],
        patch_size: int,
    ) -> None:
        self._onnx = onnx
        self._helper = onnx.helper
        self._numpy_helper = onnx.numpy_helper
        self._spec = spec
        self._weights = weights
        self._patch_size = patch_size
        self._nodes: list[Any] = []
        self._initializers: list[Any] = []
        self._initializer_names: set[str] = set()

    def _add_initializer(self, name: str, array: np.ndarray) -> str:
        if name not in self._initializer_names:
            tensor = self._numpy_helper.from_array(np.ascontiguousarray(array), name=name)
            self._initializers.append(tensor)
            self._initializer_names.add(name)
        return name

    def _conv(
        self,
        inputs_name: str,
        *,
        node_name: str,
        weight_key: str,
        bias_key: str | None,
        kernel_size: int,
        stride: int,
        padding: int,
        output_name: str | None = None,
    ) -> str:
        weight_init = self._add_initializer(weight_key, self._weights[weight_key])
        op_inputs = [inputs_name, weight_init]
        if bias_key is not None:
            op_inputs.append(self._add_initializer(bias_key, self._weights[bias_key]))
        out = output_name if output_name is not None else f"{node_name}.out"
        self._nodes.append(
            self._helper.make_node(
                "Conv",
                inputs=op_inputs,
                outputs=[out],
                name=node_name,
                kernel_shape=[kernel_size, kernel_size],
                strides=[stride, stride],
                pads=[padding, padding, padding, padding],
                dilations=[1, 1],
                group=1,
            )
        )
        return out

    def _group_norm(
        self,
        inputs_name: str,
        *,
        prefix: str,
        channels: int,
        spatial: int,
    ) -> str:
        groups = _normalization_groups(channels, self._spec.group_norm_groups)
        weight_key = f"{prefix}.weight"
        bias_key = f"{prefix}.bias"

        if channels == groups:
            # When num_groups == num_channels, GroupNorm is exact per-channel
            # InstanceNormalization with the same affine scale, bias, and epsilon.
            scale_init = self._add_initializer(weight_key, self._weights[weight_key])
            bias_init = self._add_initializer(bias_key, self._weights[bias_key])
            out = f"{prefix}.out"
            self._nodes.append(
                self._helper.make_node(
                    "InstanceNormalization",
                    inputs=[inputs_name, scale_init, bias_init],
                    outputs=[out],
                    name=f"{prefix}.inorm",
                    epsilon=GROUP_NORM_EPS,
                )
            )
            return out

        channels_per_group = channels // groups
        shape_in_name = self._add_initializer(
            f"_const.shape.1_{groups}_{channels_per_group * spatial}_{spatial}",
            np.array([1, groups, channels_per_group * spatial, spatial], dtype=np.int64),
        )
        shape_out_name = self._add_initializer(
            f"_const.shape.1_{channels}_{spatial}_{spatial}",
            np.array([1, channels, spatial, spatial], dtype=np.int64),
        )
        ones_name = self._add_initializer(
            f"_const.gn_ones.{groups}",
            np.ones((groups,), dtype=np.float32),
        )
        zeros_name = self._add_initializer(
            f"_const.gn_zeros.{groups}",
            np.zeros((groups,), dtype=np.float32),
        )

        reshaped_in = f"{prefix}.reshape_in.out"
        self._nodes.append(
            self._helper.make_node(
                "Reshape",
                inputs=[inputs_name, shape_in_name],
                outputs=[reshaped_in],
                name=f"{prefix}.reshape_in",
            )
        )

        normed = f"{prefix}.inorm.out"
        self._nodes.append(
            self._helper.make_node(
                "InstanceNormalization",
                inputs=[reshaped_in, ones_name, zeros_name],
                outputs=[normed],
                name=f"{prefix}.inorm",
                epsilon=GROUP_NORM_EPS,
            )
        )

        reshaped_out = f"{prefix}.reshape_out.out"
        self._nodes.append(
            self._helper.make_node(
                "Reshape",
                inputs=[normed, shape_out_name],
                outputs=[reshaped_out],
                name=f"{prefix}.reshape_out",
            )
        )

        scale_4d = self._add_initializer(
            f"{weight_key}.4d",
            self._weights[weight_key].reshape(1, channels, 1, 1),
        )
        bias_4d = self._add_initializer(
            f"{bias_key}.4d",
            self._weights[bias_key].reshape(1, channels, 1, 1),
        )

        scaled = f"{prefix}.mul.out"
        self._nodes.append(
            self._helper.make_node(
                "Mul",
                inputs=[reshaped_out, scale_4d],
                outputs=[scaled],
                name=f"{prefix}.mul",
            )
        )

        out = f"{prefix}.out"
        self._nodes.append(
            self._helper.make_node(
                "Add",
                inputs=[scaled, bias_4d],
                outputs=[out],
                name=f"{prefix}.add",
            )
        )
        return out

    def _silu(self, inputs_name: str, *, prefix: str) -> str:
        sigmoid_out = f"{prefix}.sigmoid.out"
        out = f"{prefix}.out"
        self._nodes.append(
            self._helper.make_node(
                "Sigmoid",
                inputs=[inputs_name],
                outputs=[sigmoid_out],
                name=f"{prefix}.sigmoid",
            )
        )
        self._nodes.append(
            self._helper.make_node(
                "Mul",
                inputs=[inputs_name, sigmoid_out],
                outputs=[out],
                name=f"{prefix}.mul",
            )
        )
        return out

    def _conv_norm_act(
        self,
        inputs_name: str,
        *,
        prefix: str,
        out_channels: int,
        spatial: int,
    ) -> str:
        conv_out = self._conv(
            inputs_name,
            node_name=f"{prefix}.0",
            weight_key=f"{prefix}.0.weight",
            bias_key=None,
            kernel_size=3,
            stride=1,
            padding=1,
        )
        norm_out = self._group_norm(
            conv_out,
            prefix=f"{prefix}.1",
            channels=out_channels,
            spatial=spatial,
        )
        return self._silu(norm_out, prefix=f"{prefix}.2")

    def _residual_block(
        self,
        inputs_name: str,
        *,
        prefix: str,
        in_channels: int,
        out_channels: int,
        spatial: int,
    ) -> str:
        if in_channels == out_channels:
            residual = inputs_name
        else:
            residual = self._conv(
                inputs_name,
                node_name=f"{prefix}.skip",
                weight_key=f"{prefix}.skip.weight",
                bias_key=None,
                kernel_size=1,
                stride=1,
                padding=0,
            )

        hidden = self._conv_norm_act(
            inputs_name,
            prefix=f"{prefix}.first",
            out_channels=out_channels,
            spatial=spatial,
        )
        hidden = self._conv(
            hidden,
            node_name=f"{prefix}.second.0",
            weight_key=f"{prefix}.second.0.weight",
            bias_key=None,
            kernel_size=3,
            stride=1,
            padding=1,
        )
        hidden = self._group_norm(
            hidden,
            prefix=f"{prefix}.second.1",
            channels=out_channels,
            spatial=spatial,
        )

        added = f"{prefix}.add.out"
        self._nodes.append(
            self._helper.make_node(
                "Add",
                inputs=[hidden, residual],
                outputs=[added],
                name=f"{prefix}.add",
            )
        )
        return self._silu(added, prefix=f"{prefix}.activation")

    def _down_block(
        self,
        inputs_name: str,
        *,
        prefix: str,
        out_channels: int,
        out_spatial: int,
    ) -> str:
        downsampled = self._conv(
            inputs_name,
            node_name=f"{prefix}.downsample",
            weight_key=f"{prefix}.downsample.weight",
            bias_key=f"{prefix}.downsample.bias",
            kernel_size=3,
            stride=2,
            padding=1,
        )
        return self._residual_block(
            downsampled,
            prefix=f"{prefix}.block",
            in_channels=out_channels,
            out_channels=out_channels,
            spatial=out_spatial,
        )

    def _up_block(
        self,
        inputs_name: str,
        skip_name: str,
        *,
        prefix: str,
        skip_channels: int,
        out_channels: int,
        out_spatial: int,
    ) -> str:
        scales_name = self._add_initializer(
            "_const.resize_scales_2x",
            np.array([1.0, 1.0, 2.0, 2.0], dtype=np.float32),
        )
        upsampled = f"{prefix}.resize.out"
        self._nodes.append(
            self._helper.make_node(
                "Resize",
                inputs=[inputs_name, "", scales_name],
                outputs=[upsampled],
                name=f"{prefix}.resize",
                mode="nearest",
                coordinate_transformation_mode="asymmetric",
                nearest_mode="floor",
            )
        )
        projected = self._conv(
            upsampled,
            node_name=f"{prefix}.project",
            weight_key=f"{prefix}.project.weight",
            bias_key=f"{prefix}.project.bias",
            kernel_size=1,
            stride=1,
            padding=0,
        )
        concatenated = f"{prefix}.concat.out"
        self._nodes.append(
            self._helper.make_node(
                "Concat",
                inputs=[projected, skip_name],
                outputs=[concatenated],
                name=f"{prefix}.concat",
                axis=1,
            )
        )
        return self._residual_block(
            concatenated,
            prefix=f"{prefix}.block",
            in_channels=out_channels + skip_channels,
            out_channels=out_channels,
            spatial=out_spatial,
        )

    def build_model(self) -> Any:
        channels = self._spec.channels
        bottleneck_channels = self._spec.bottleneck_channels
        spatial = self._patch_size

        skips: list[str] = [
            self._residual_block(
                INPUT_NAME,
                prefix="stem",
                in_channels=self._spec.in_channels,
                out_channels=channels[0],
                spatial=spatial,
            )
        ]

        current_spatial = spatial
        for index in range(len(channels) - 1):
            current_spatial //= 2
            skips.append(
                self._down_block(
                    skips[-1],
                    prefix=f"down_blocks.{index}",
                    out_channels=channels[index + 1],
                    out_spatial=current_spatial,
                )
            )

        current_spatial //= 2
        current = self._down_block(
            skips[-1],
            prefix="bottleneck_down",
            out_channels=bottleneck_channels,
            out_spatial=current_spatial,
        )

        for index, (skip_name, skip_channels) in enumerate(
            zip(reversed(skips), reversed(channels), strict=True)
        ):
            current_spatial *= 2
            current = self._up_block(
                current,
                skip_name,
                prefix=f"up_blocks.{index}",
                skip_channels=skip_channels,
                out_channels=skip_channels,
                out_spatial=current_spatial,
            )

        current = self._conv_norm_act(
            current,
            prefix="head.0",
            out_channels=channels[0],
            spatial=spatial,
        )
        self._conv(
            current,
            node_name="head.1",
            weight_key="head.1.weight",
            bias_key="head.1.bias",
            kernel_size=1,
            stride=1,
            padding=0,
            output_name=OUTPUT_NAME,
        )

        tensor_float = self._onnx.TensorProto.FLOAT
        graph = self._helper.make_graph(
            self._nodes,
            f"loci_residual_unet_{self._spec.name}_{spatial}",
            inputs=[
                self._helper.make_tensor_value_info(
                    INPUT_NAME,
                    tensor_float,
                    [1, self._spec.in_channels, spatial, spatial],
                )
            ],
            outputs=[
                self._helper.make_tensor_value_info(
                    OUTPUT_NAME,
                    tensor_float,
                    [1, len(OUTPUT_CHANNELS), spatial, spatial],
                )
            ],
            initializer=self._initializers,
        )
        return self._helper.make_model(
            graph,
            producer_name="loci-engine",
            ir_version=ONNX_IR_VERSION,
            opset_imports=[self._helper.make_opsetid("", ONNX_OPSET_VERSION)],
        )


def _static_tensor_dims(value_info: Any, *, onnx: Any, label: str) -> tuple[int, ...]:
    tensor_type = value_info.type.tensor_type
    if tensor_type.elem_type != onnx.TensorProto.FLOAT:
        raise TrainingGraphError(f"ONNX {label} must have element type float32")
    dims: list[int] = []
    for dim in tensor_type.shape.dim:
        if dim.dim_param or dim.dim_value < 1:
            raise TrainingGraphError(f"ONNX {label} must have positive static dimensions")
        dims.append(int(dim.dim_value))
    return tuple(dims)


def _verify_onnx_model(model: Any, *, onnx: Any, patch_size: int) -> None:
    if model.functions:
        raise TrainingGraphError("Generated ONNX graph must not define local functions")

    opset_imports = {entry.domain or "ai.onnx": entry.version for entry in model.opset_import}
    if opset_imports != {"ai.onnx": ONNX_OPSET_VERSION}:
        raise TrainingGraphError(
            f"Generated ONNX graph must import only ai.onnx opset {ONNX_OPSET_VERSION}"
        )

    for node in model.graph.node:
        if node.domain not in {"", "ai.onnx"}:
            raise TrainingGraphError(f"Custom ONNX operator domain is forbidden: {node.domain!r}")
        if node.op_type not in _ALLOWED_ONNX_OPERATORS:
            raise TrainingGraphError(f"Unexpected ONNX operator in graph: {node.op_type!r}")
        for attribute in node.attribute:
            if attribute.type in {attribute.GRAPH, attribute.GRAPHS}:
                raise TrainingGraphError("Nested ONNX graph attributes are forbidden")

    if model.graph.sparse_initializer:
        raise TrainingGraphError("Sparse ONNX initializers are not permitted")

    for tensor in model.graph.initializer:
        if getattr(tensor, "data_location", 0) == onnx.TensorProto.EXTERNAL or getattr(
            tensor, "external_data", ()
        ):
            raise TrainingGraphError("External ONNX tensor data is forbidden")

    try:
        onnx.checker.check_model(model, full_check=True)
        inferred = onnx.shape_inference.infer_shapes(model, strict_mode=True, data_prop=True)
    except Exception as exc:
        raise TrainingGraphError("ONNX checker or static shape inference failed") from exc

    if len(inferred.graph.input) != 1 or len(inferred.graph.output) != 1:
        raise TrainingGraphError("Generated ONNX graph must expose exactly one input and output")

    graph_input = inferred.graph.input[0]
    graph_output = inferred.graph.output[0]
    if graph_input.name != INPUT_NAME or graph_output.name != OUTPUT_NAME:
        raise TrainingGraphError("Generated ONNX input/output tensor names do not match contract")

    input_dims = _static_tensor_dims(graph_input, onnx=onnx, label="input")
    output_dims = _static_tensor_dims(graph_output, onnx=onnx, label="output")
    expected_input = (1, IN_CHANNELS, patch_size, patch_size)
    expected_output = (1, len(OUTPUT_CHANNELS), patch_size, patch_size)
    if input_dims != expected_input:
        raise TrainingGraphError(
            f"Generated ONNX input shape {input_dims} differs from expected {expected_input}"
        )
    if output_dims != expected_output:
        raise TrainingGraphError(
            f"Generated ONNX output shape {output_dims} differs from expected {expected_output}"
        )

    for info in inferred.graph.value_info:
        _static_tensor_dims(info, onnx=onnx, label=f"intermediate {info.name!r}")


def build_graph(
    architecture: str,
    weights: Mapping[str, np.ndarray],
    *,
    patch_size: int,
) -> bytes:
    """Build and verify a self-contained ONNX inference graph for ``LociResidualUNet``.

    Parameters
    ----------
    architecture:
        Supported architecture key (``"compact"`` or ``"large"``).
    weights:
        Mapping from exact PyTorch ``LociResidualUNet.state_dict()`` parameter
        names to finite ``numpy.float32`` arrays with exact shapes.
    patch_size:
        Fixed square spatial input/output size; must be one of ``64``, ``128``,
        ``256``, or ``512``.

    Returns
    -------
    bytes
        Deterministically serialized standard ``ai.onnx`` protobuf bytes with
        inline initializers and verified static shapes.
    """

    spec = get_architecture_spec(architecture)
    validated_patch_size = _validate_patch_size(patch_size, spec)
    validated_weights = _validate_weights(spec, weights)

    onnx = _import_onnx()
    builder = _GraphBuilder(
        onnx=onnx,
        spec=spec,
        weights=validated_weights,
        patch_size=validated_patch_size,
    )
    model = builder.build_model()
    _verify_onnx_model(model, onnx=onnx, patch_size=validated_patch_size)
    return bytes(model.SerializeToString())


def create_session(
    architecture: str,
    weights: Mapping[str, np.ndarray],
    *,
    patch_size: int,
) -> ort.InferenceSession:
    """Build a verified graph and return a single-thread deterministic CPU ORT session."""

    graph_bytes = build_graph(architecture, weights, patch_size=patch_size)
    ort = _import_onnxruntime()

    if "CPUExecutionProvider" not in ort.get_available_providers():
        raise RuntimeError("This ONNX Runtime build has no CPUExecutionProvider")

    options = ort.SessionOptions()
    options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    options.intra_op_num_threads = 1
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
        raise TrainingGraphError("ONNX Runtime rejected the verified training graph") from exc

    if session.get_providers() != ["CPUExecutionProvider"]:
        raise TrainingGraphError(
            f"Expected CPUExecutionProvider only, got {session.get_providers()!r}"
        )

    session_inputs = session.get_inputs()
    session_outputs = session.get_outputs()
    if len(session_inputs) != 1 or len(session_outputs) != 1:
        raise TrainingGraphError("ONNX Runtime exposed an unexpected input/output count")

    expected_input_shape = [1, IN_CHANNELS, patch_size, patch_size]
    expected_output_shape = [1, len(OUTPUT_CHANNELS), patch_size, patch_size]
    if (
        session_inputs[0].name != INPUT_NAME
        or session_inputs[0].shape != expected_input_shape
        or session_inputs[0].type != "tensor(float)"
    ):
        raise TrainingGraphError("ONNX Runtime input contract does not match specification")
    if (
        session_outputs[0].name != OUTPUT_NAME
        or session_outputs[0].shape != expected_output_shape
        or session_outputs[0].type != "tensor(float)"
    ):
        raise TrainingGraphError("ONNX Runtime output contract does not match specification")

    return session


__all__ = [
    "ARCHITECTURES",
    "ArchitectureSpec",
    "DROPOUT",
    "GROUP_NORM_EPS",
    "GROUP_NORM_GROUPS",
    "INPUT_NAME",
    "IN_CHANNELS",
    "ONNX_IR_VERSION",
    "ONNX_OPSET_VERSION",
    "OUTPUT_CHANNELS",
    "OUTPUT_NAME",
    "SUPPORTED_ARCHITECTURES",
    "SUPPORTED_PATCH_SIZES",
    "TrainingGraphError",
    "build_graph",
    "create_session",
    "expected_weight_shapes",
    "get_architecture_spec",
]
