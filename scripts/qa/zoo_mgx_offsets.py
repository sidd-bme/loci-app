"""Offline metadata audit for the four byte-pinned ONNX containers.

Requires the optional ONNX package only for its protobuf types. Neither the
audit nor the worker executes an ONNX graph, resolves external data or loads
the publisher's TorchScript archive. See docs/design/ZOO_MGX.md.
"""

import argparse
import hashlib
import json
import math
from pathlib import Path

import onnx
from loci_engine.zoo_mgx import MODELS


def audit(root, model):
    path = root / model.artifact_id / model.filename
    if path.is_symlink() or not path.is_file() or path.stat().st_size != model.bytes:
        raise ValueError("Expected an original local ONNX file")
    with path.open("rb") as source:
        data = source.read(model.bytes + 1)
    if len(data) != model.bytes or hashlib.sha256(data).hexdigest() != model.sha256:
        raise ValueError("Wrong MorphoGraphX checkpoint")

    proto = onnx.load_model_from_string(data)
    graph = proto.graph
    assert [(op.domain, op.version) for op in proto.opset_import] == [("", 17)]
    assert not proto.functions and not graph.sparse_initializer
    assert len(graph.input) == len(graph.output) == 1
    rank = len(model.shape)
    for port in (*graph.input, *graph.output):
        tensor_type = port.type.tensor_type
        assert tensor_type.elem_type == onnx.TensorProto.FLOAT
        assert len(tensor_type.shape.dim) == rank + 2

    # In wire order, match the entire serialized tensor and locate its inline
    # raw_data suffix. Do not look up weight ranges in the product table here.
    tensors = {}
    position = 0

    def collect(key, tensor):
        nonlocal position
        assert not tensor.external_data and not tensor.data_location
        if tensor.data_type != onnx.TensorProto.FLOAT or not tensor.raw_data:
            return
        encoded = tensor.SerializeToString()
        assert encoded.endswith(tensor.raw_data)
        start = data.find(encoded[:90], position)
        assert start != -1 and data.startswith(encoded, start)
        position = start + len(encoded)
        assert len(tensor.raw_data) == math.prod(tensor.dims) * 4
        tensors[key] = (position - len(tensor.raw_data), tuple(tensor.dims))

    for node in graph.node:
        assert not node.domain
        if node.op_type == "Constant":
            collect(node.output[0], node.attribute[0].t)
    for tensor in graph.initializer:
        collect(tensor.name, tensor)

    # GroupNorm exports a per-channel affine Mul and Add after restoring
    # the channel axis. Identity aliases four biases in the multiscale nets.
    layers = []
    for node in graph.node:
        if node.op_type == "Identity":
            tensors[node.output[0]] = tensors[node.input[0]]
        elif node.op_type in ("Conv", "ConvTranspose"):
            weight, bias = (tensors[name] for name in node.input[1:])
            channels = weight[1][int(node.op_type == "ConvTranspose")]
            assert bias[1] == (channels,)
            layers.append([weight, bias])
        elif node.op_type in ("Mul", "Add") and node.input[1] in tensors:
            value = tensors[node.input[1]]
            if len(value[1]) == rank + 1:
                assert value[1] == (channels,) + (1,) * rank
                assert node.op_type == ("Mul" if len(layers[-1]) == 2 else "Add")
                layers[-1].append(value)

    layout = tuple(tuple(offset for offset, _ in row) for row in layers)
    assert layout == model.layout
    unique = set(entry for row in layers for entry in row)
    end = 0
    for offset, shape in sorted(unique):
        assert end <= offset
        end = offset + 4 * math.prod(shape)
        assert end <= model.bytes
    return {
        "model": model.profile_id,
        "onnx": onnx.__version__,
        "checkpoint_sha256": model.sha256,
        "convolutions": len(layout),
        "parameter_uses": sum(map(len, layout)),
        "distinct_ranges": len(unique),
        "float32_values": sum(math.prod(s) for _, s in unique),
        "layout_sha256": hashlib.sha256(repr(layout).encode()).hexdigest(),
    }


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Run with assertions enabled")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("model", choices=MODELS)
    args = parser.parse_args()
    print(json.dumps(audit(args.root, MODELS[args.model]), indent=2))
