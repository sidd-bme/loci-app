"""Fixed inference graph for two CAREamics 0.3.2 state layouts.

Read raw storages only. The model archive is never extracted, unpickled or executed.
See docs/design/ZOO_RESTORATION.md for the graph sources and storage audit.
"""

from __future__ import annotations

import hashlib
import io
import math
from zipfile import ZIP_STORED, ZipFile

import numpy as np

from .zoo_restore_profiles import Restorer

# SHA-256 of the opaque state metadata binds ordered names, CPU storage IDs,
# offsets, dtypes, shapes and strides. Only the final skip's input width differs.
_N2V_INDEX = "c154ac48190bcb42f6bb3be966fff5fe27cc73a8eb16d1ecf81fc1dbd56add41"
_N2V2_INDEX = "0f97f8b6521515610e0e5e6c87cb1dabf5cd12dd6c516040f586db1a0283905c"
_HEADER = {
    "weights/data.pkl",
    "weights/.format_version",
    "weights/.storage_alignment",
    "weights/byteorder",
    "weights/version",
    "weights/.data/serialization_id",
}
_ENC0 = "encoder.encoder_blocks.0"
_ENC1 = "encoder.encoder_blocks.2"
_BOTTOM = "decoder.bottleneck"
_DEC1 = "decoder.decoder_blocks.1"
_DEC0 = "decoder.decoder_blocks.3"


def _layout(n2v2: bool):
    """One contiguous, zero-offset storage per tensor, in reviewed storage order."""
    for prefix, inputs, middle, outputs in (
        (_ENC0, 1, 32, 32),
        (_ENC1, 32, 64, 64),
        (_BOTTOM, 64, 128, 64),
        (_DEC1, 128, 64, 32),
        (_DEC0, 32 if n2v2 else 64, 32, 32),
    ):
        yield f"{prefix}.conv1.weight", (middle, inputs, 3, 3)
        yield f"{prefix}.conv1.bias", (middle,)
        yield f"{prefix}.conv2.weight", (outputs, middle, 3, 3)
        yield f"{prefix}.conv2.bias", (outputs,)
        for index, width in ((1, middle), (2, outputs)):
            for key in ("weight", "bias", "running_mean", "running_var"):
                yield f"{prefix}.batch_norm{index}.{key}", (width,)
            yield f"{prefix}.batch_norm{index}.num_batches_tracked", ()
    yield "final_conv.weight", (1, 32, 1, 1)
    yield "final_conv.bias", (1,)


def read_state(model: Restorer, checkpoint: bytes) -> dict[str, np.ndarray]:
    """Authenticate the same bounded immutable snapshot used for storage reads."""
    if (
        type(checkpoint) is not bytes
        or len(checkpoint) != model.bytes
        or hashlib.sha256(checkpoint).hexdigest() != model.sha256
    ):
        raise ValueError("Restoration weights failed exact size or SHA-256 verification")
    layout = tuple(_layout(model.n2v2))
    names = _HEADER | {f"weights/data/{i}" for i in range(len(layout))}
    index = _N2V2_INDEX if model.n2v2 else _N2V_INDEX
    state = {}
    with ZipFile(io.BytesIO(checkpoint)) as archive:
        if (
            len(archive.infolist()) != len(names)
            or set(archive.namelist()) != names
            or any(info.compress_type != ZIP_STORED for info in archive.infolist())
            or archive.read("weights/byteorder") != b"little"
            or hashlib.sha256(archive.read("weights/data.pkl")).hexdigest() != index
        ):
            raise ValueError("Restoration checkpoint layout differs from the fixed graph")
        for i, (key, shape) in enumerate(layout):
            dtype = np.dtype("<f4" if shape else "<i8")
            info = archive.getinfo(f"weights/data/{i}")
            if info.file_size != math.prod(shape) * dtype.itemsize:
                raise ValueError("Restoration tensor size differs from the fixed graph")
            values = np.frombuffer(archive.read(info), dtype=dtype).reshape(shape)
            if not np.isfinite(values).all() or (
                key.endswith(("running_var", "num_batches_tracked")) and (values < 0).any()
            ):
                raise ValueError("Invalid restoration tensor values")
            state[key] = values.copy()
    return state


def forward(torch, state, image, *, n2v2: bool):
    """Compute one CPU BCYX window. All normalization uses frozen running statistics."""
    f = torch.nn.functional

    def block(x, prefix):
        for i in (1, 2):
            conv = f"{prefix}.conv{i}"
            norm = f"{prefix}.batch_norm{i}"
            x = f.conv2d(x, state[conv + ".weight"], state[conv + ".bias"], padding=1)
            x = f.batch_norm(
                x,
                state[norm + ".running_mean"],
                state[norm + ".running_var"],
                state[norm + ".weight"],
                state[norm + ".bias"],
                training=False,
                eps=1e-5,
            )
            x = f.relu(x)
        return x

    def pool(x):
        if not n2v2:
            return f.max_pool2d(x, 2, stride=2)
        # Normalized outer product of [1, 2, 1]. This buffer is absent from the archive.
        kernel = x.new_tensor([[1, 2, 1], [2, 4, 2], [1, 2, 1]]) / 16
        channels = x.shape[1]
        return f.conv2d(
            f.max_pool2d(x, 2, stride=1),
            kernel.repeat(channels, 1, 1, 1),
            stride=2,
            padding=1,
            groups=channels,
        )

    def up(x):
        return f.interpolate(x, scale_factor=2, mode="bilinear", align_corners=False)

    first = block(image, _ENC0)
    second = block(pool(first), _ENC1)
    bottom = block(pool(second), _BOTTOM)
    decoded = block(torch.cat((up(bottom), second), dim=1), _DEC1)
    top = up(decoded)
    if not n2v2:
        top = torch.cat((top, first), dim=1)
    return f.conv2d(block(top, _DEC0), state["final_conv.weight"], state["final_conv.bias"])
