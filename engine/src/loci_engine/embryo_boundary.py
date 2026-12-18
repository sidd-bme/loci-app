"""Pinned BioImage.IO powerful-fish 3D U-Net for live mouse embryo membranes.

The fixed functional graph implements the published UNet3D (gcr, five levels).
Group normalization spans the whole block. Only the local convolution is split
along Z to bound the CPU im2col workspace. No model-supplied code is imported.
"""

from __future__ import annotations

import hashlib
import io
import os

import numpy as np

from .instanseg_spec import EXPECTED_TORCH_GIT_VERSION, REQUIRED_RUNTIME_VERSIONS
from .pinned_checkpoint import PinnedCheckpoint

MODEL_ID = "mouse-embryo-live-3d"
SHAPE = (32, 128, 128)
DTYPES = {"uint8", "uint16", "float32"}
MODEL = PinnedCheckpoint(
    MODEL_ID,
    "unet-bce-dice-cell-boundary-311021.pytorch",
    65906813,
    "dc267bebbd34da4a66ae55c15a4e056ae883f0bcc30176e5548625491690baf7",
)
IDENTITY = {
    "schema": "loci.embryo-boundary-region/v1",
    "model_id": MODEL_ID,
    "model_source": "https://doi.org/10.5281/zenodo.7774490",
    "model_license": "MIT",
    "publication_doi": "10.15252/embj.2022113280",
    "checkpoint_sha256": MODEL.sha256,
    "rdf_sha256": "eb95df6189ffe6b8ba414962ba2dc394da6ac2f4ce56cea9aa770e41de9cfc0f",
    "upstream_architecture_sha256": (
        "2da9f7149e144b63fee715fb8fe5154e96bf9aa230d176c91e923d528ef0c4e1"
    ),
    "model_spacing_um_zyx": [1.0, 0.2, 0.2],
    "input_axes": "BCZYX",
    "output_axes": "BCZYX",
    "preprocessing": "float32 cast only; no normalization",
    "boundary_context": "single native crop; native zero-padded convolutions",
    "runtime_torch": REQUIRED_RUNTIME_VERSIONS["torch"],
    "runtime_torch_git": EXPECTED_TORCH_GIT_VERSION,
    "runtime_numpy": REQUIRED_RUNTIME_VERSIONS["numpy"],
    "device": "cpu",
    "threads": 1,
}


def status():
    from .instanseg_spec import runtime_metadata_status

    platform_supported = os.name == "nt" or (os.name == "posix" and hasattr(os, "O_NOFOLLOW"))
    runtime = runtime_metadata_status()["ready"]
    model = MODEL.ready() if platform_supported else False
    return {
        "model_id": MODEL_ID,
        "platform_supported": platform_supported,
        "runtime_ready": runtime,
        "model_ready": model,
        "ready": platform_supported and runtime and model,
    }


def install_checkpoint(path):
    try:
        MODEL.install(path)
    except InterruptedError:
        raise
    except (OSError, ValueError):
        raise ValueError("Choose the exact published mouse embryo checkpoint file") from None
    return status()


def array_digest(array):
    return hashlib.sha256(np.ascontiguousarray(array)).hexdigest()


def _predict(torch, weights, raw, check):
    f = torch.nn.functional
    channels = [32, 64, 128, 256, 512]
    used = set()

    def parameter(key, shape):
        tensor = weights[key]
        if (
            type(tensor) is not torch.Tensor
            or tuple(tensor.shape) != shape
            or tensor.dtype != torch.float32
            or tensor.device.type != "cpu"
        ):
            raise ValueError("Unexpected parameter in the verified embryo state dictionary")
        used.add(key)
        return tensor

    def conv(x, prefix, output_channels):
        check()
        inputs = x.shape[1]
        x = f.group_norm(
            x,
            1 if inputs < 8 else 8,
            parameter(prefix + ".groupnorm.weight", (inputs,)),
            parameter(prefix + ".groupnorm.bias", (inputs,)),
        )
        kernel = parameter(prefix + ".conv.weight", (output_channels, inputs, 3, 3, 3))
        # Each output slab needs precisely one neighboring input on either end.
        # The largest 2-plane im2col buffer is 324 MiB (96 x 27 x 2 x 128 x 128).
        depth = x.shape[2]
        out = x.new_empty((1, output_channels, depth, *x.shape[-2:]))
        for start in range(0, depth, 2):
            check()
            stop = min(start + 2, depth)
            slab = x[:, :, max(0, start - 1) : min(depth, stop + 1)]
            if start == 0 or stop == depth:
                slab = f.pad(slab, (0, 0, 0, 0, int(start == 0), int(stop == depth)))
            out[:, :, start:stop] = f.conv3d(slab, kernel, padding=(0, 1, 1)).relu_()
        return out

    x = torch.from_numpy(raw.astype(np.float32, copy=True))[None, None]
    skips = []
    for index, width in enumerate(channels):
        if index:
            x = f.max_pool3d(x, 2)
        prefix = f"encoders.{index}.basic_module"
        x = conv(x, prefix + ".SingleConv1", max(x.shape[1], width // 2))
        x = conv(x, prefix + ".SingleConv2", width)
        if index < len(channels) - 1:
            skips.append(x)
    for index, width in enumerate(reversed(channels[:-1])):
        skip = skips.pop()
        x = torch.cat([skip, f.interpolate(x, size=skip.shape[2:], mode="nearest")], dim=1)
        prefix = f"decoders.{index}.basic_module"
        x = conv(x, prefix + ".SingleConv1", width)
        x = conv(x, prefix + ".SingleConv2", width)
    x = f.conv3d(
        x, parameter("final_conv.weight", (1, 32, 1, 1, 1)), parameter("final_conv.bias", (1,))
    ).sigmoid_()
    if used != set(weights):
        raise ValueError("Unexpected state dictionary entries")
    check()
    return x[0, 0].numpy().copy()


def predict(raw, check):
    from .instanseg_backend import _EXECUTION_LOCK, _import_and_verify_runtime, _torch_cpu_execution

    if (
        not isinstance(raw, np.ndarray)
        or raw.shape != SHAPE
        or raw.dtype.name not in DTYPES
        or np.ma.isMaskedArray(raw)
        or not np.isfinite(raw).all()
    ):
        raise ValueError(
            "Select finite native uint8, uint16 or float32 data on a 32 × 128 × 128 ZYX grid"
        )
    check()
    if not _EXECUTION_LOCK.acquire(blocking=False):
        raise ValueError("The local CPU model worker is busy")
    try:
        torch, runtime = _import_and_verify_runtime()
        with _torch_cpu_execution(torch):
            with io.BytesIO(MODEL.read(cancel_check=check)) as stream:
                weights = torch.load(stream, map_location="cpu", weights_only=True)
            output = _predict(torch, weights, raw, check)
    finally:
        _EXECUTION_LOCK.release()
    if (
        output.dtype != np.float32
        or output.shape != SHAPE
        or not np.isfinite(output).all()
        or output.min() < 0
        or output.max() > 1
    ):
        raise ValueError("Invalid output from the pinned embryo boundary predictor")
    return output, runtime
