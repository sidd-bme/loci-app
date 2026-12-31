"""Fixed CPU graph for the two byte-pinned 0.6.0 best checkpoints.

Imported only inside the verified Torch context. The graph specifies each
little-endian float32 storage by index and shape. Never deserialize data.pkl,
execute a model, interpret YAML, or load the training checkpoint.
"""

import hashlib
import io
import math
from zipfile import ZIP_STORED, ZipFile

import numpy as np
import torch
from torch.nn import functional as F

_BEST_BYTES = 142_064_642
_IM2COL_BYTES = 128 * 1024**2


def _best(model, checkpoint, check):
    """The caller already verified the outer size and SHA-256. Check the exact inner ZIP."""
    payload = io.BytesIO()
    digest = hashlib.sha256()
    with ZipFile(io.BytesIO(checkpoint)) as archive:
        info = archive.getinfo(f"{model.artifact_id}/best.pt")
        if info.file_size != _BEST_BYTES:
            raise ValueError("Incorrect Spotiflow 3D best checkpoint size.")
        with archive.open(info) as source:
            while chunk := source.read(2**20):
                check()
                payload.write(chunk)
                digest.update(chunk)
    if payload.tell() != _BEST_BYTES or digest.hexdigest() != model.best_sha256:
        raise ValueError("Incorrect Spotiflow 3D best checkpoint digest.")
    return payload


def _tensor(storage, index, *shape):
    """Each used tensor has offset zero and one dedicated contiguous storage."""
    info = storage.getinfo(f"best/data/{index}")
    if info.compress_type != ZIP_STORED or info.file_size != math.prod(shape) * 4:
        raise ValueError("Incorrect Spotiflow 3D tensor layout.")
    values = np.empty(shape, dtype="<f4")
    with storage.open(info) as handle:
        size = handle.readinto(memoryview(values).cast("B"))
    if size != info.file_size or not np.isfinite(values).all():
        raise ValueError("Invalid Spotiflow 3D tensor.")
    return torch.from_numpy(values)


def _conv(x, kernel, bias, check):
    """Apply a 3³ convolution in Z slabs, with real neighbors on every internal edge."""
    depth, height, width = x.shape[2:]
    step = _IM2COL_BYTES // (x.size(1) * height * width * 27 * 4)
    if step < 1:
        raise ValueError("Spotiflow 3D convolution exceeds the plane budget.")
    if step >= depth:
        check()
        return F.conv3d(x, kernel, bias, padding=1)
    output = x.new_empty((1, kernel.size(0), depth, height, width))
    for first in range(0, depth, step):
        check()
        end = min(first + step, depth)
        context = x[:, :, max(0, first - 1) : end + 1]
        if first == 0 or end == depth:
            context = F.pad(context, (0, 0, 0, 0, int(first == 0), int(end == depth)))
        output[:, :, first:end] = F.conv3d(context, kernel, bias, padding=(0, 1, 1))
    return output


def _inference(storage, field, check):
    def tensor(index, *shape):
        return _tensor(storage, index, *shape)

    def block(x, start, widths):
        # Conv, BN scale/bias/mean/variance, then the unused training batch counter.
        for i, channels in enumerate(widths):
            check()
            base = start + i * 6
            kernel = tensor(base, channels, x.size(1), 3, 3, 3)
            x = _conv(x, kernel, None, check)
            scale, bias, mean, var = (tensor(base + j, channels) for j in range(1, 5))
            x = F.relu(F.batch_norm(x, mean, var, scale, bias, training=False))
        return x

    check()
    # Stride 2 with symmetric padding maps index i to input center 2*i.
    x = F.conv3d(
        torch.from_numpy(field)[None, None], tensor(211, 32, 1, 5, 5, 5), stride=2, padding=2
    )
    skips = []
    widths = (32, 64, 128, 256)
    for level, width in enumerate(widths):
        x = block(x, 18 * level, (width, width, width))
        skips.append(x)
        x = F.max_pool3d(x, 2)
    x = block(x, 72, (512, 512, 256))
    for level in reversed(range(len(widths))):
        width = widths[level]
        x = torch.cat((F.interpolate(x, scale_factor=2, mode="nearest"), skips.pop()), dim=1)
        x = block(x, 90 + 18 * level, (width, width, max(32, width // 2)))

    # Only the finest heatmap participates in decoding. Coarser training
    # heads (168–191, 193–196) are independent of it and of the flow.
    heat = x
    for i in (162, 164, 166):
        heat = F.leaky_relu(_conv(heat, tensor(i, 32, 32, 3, 3, 3), tensor(i + 1, 32), check))
    heat = F.conv3d(heat, tensor(192, 1, 32, 1, 1, 1))
    flow = block(x, 197, (32, 32))
    flow = _conv(flow, tensor(209, 4, 32, 3, 3, 3), tensor(210, 4), check)
    if not torch.isfinite(heat).all() or not torch.isfinite(flow).all():
        raise ValueError("Non-finite Spotiflow 3D logits.")
    return heat[0, 0].sigmoid().numpy(), F.normalize(flow, dim=1)[0].permute(1, 2, 3, 0).numpy()


def forward(model, checkpoint, field, check):
    with _best(model, checkpoint, check) as payload, ZipFile(payload) as storage:
        if storage.read("best/byteorder") != b"little":
            raise ValueError("Incorrect Spotiflow 3D tensor byte order.")
        return _inference(storage, field, check)
