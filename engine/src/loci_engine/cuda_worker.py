"""Entrypoints for the verified Windows NVIDIA installation, never a general runner."""

import json
import math
import os
import sys
from pathlib import Path

TORCH_VERSION = "2.13.0+cu130"
CUDA_VERSION = "13.0"


def _check_torch(torch):
    if (
        str(torch.__version__) != TORCH_VERSION
        or torch.version.cuda != CUDA_VERSION
        or not torch.cuda.is_available()
        or torch.cuda.get_device_capability() < (7, 5)
    ):
        raise ValueError("The NVIDIA runtime or device is incompatible")


def _predict(torch, models, spec, settings, pixels, scale):
    from . import cellpose_backend as backend
    from .compute_resources import select_device
    from .windows_files import open_path

    required = backend._required_bytes(spec, settings, pixels)
    device, _, budget = select_device(torch, "cuda", required)
    if device != "cuda":
        raise MemoryError("Insufficient available GPU memory")

    torch.set_num_threads(2)
    torch.cuda.reset_peak_memory_stats()
    checkpoint = backend.managed_model_path(spec)
    # Retain a non-replaceable, non-writable handle throughout weight loading.
    with os.fdopen(open_path(checkpoint), "rb") as stream:
        if backend._hash_stream(stream) != (spec.sha256, spec.size_bytes):
            raise ValueError("The selected checkpoint changed")
        model = backend._model_for_device(
            models, torch, spec, checkpoint, device, use_bfloat16=False
        )
    if model.net.device.type != device or model.net.dtype != torch.float32:
        raise ValueError("The worker selected the wrong device or precision")

    tiles = 0

    def observe(_module, inputs, outputs):
        nonlocal tiles
        if not inputs[0].is_cuda or not outputs[0].is_cuda:
            raise ValueError("A Cellpose tile did not run on CUDA")
        tiles += int(inputs[0].shape[0])

    hook = model.net.register_forward_hook(observe)
    try:
        labels = backend._evaluate(model, pixels, settings, scale)
        torch.cuda.synchronize()
    finally:
        hook.remove()
    if tiles < 1:
        raise ValueError("No GPU evaluation occurred")
    observation = budget["observations"][0]
    return labels, {
        "torch": str(torch.__version__),
        "cuda": torch.version.cuda,
        "cudnn": torch.backends.cudnn.version(),
        "python": sys.version.split()[0],
        "device": torch.cuda.get_device_name(),
        "capability": list(torch.cuda.get_device_capability()),
        "cuda_tiles": tiles,
        "available_bytes": observation["available_bytes"],
        "total_bytes": observation["total_bytes"],
        "peak_allocated_bytes": torch.cuda.max_memory_allocated(),
        "peak_reserved_bytes": torch.cuda.max_memory_reserved(),
    }


def _cellpose(torch, work, digest):
    import numpy as np

    from . import cellpose_backend as backend
    from .models import CellposeSettings
    from .training_files import save_json
    from .training_tensors import read_tensors, write_tensors

    if backend._installed_cellpose_version() != backend.CELLPOSE_PACKAGE_VERSION:
        raise ValueError("Cellpose release changed")
    data, meta = read_tensors(work / "pixels.safetensors", sha256=digest)
    if set(data) != {"pixels"} or set(meta) != {"profile", "scale", "settings"}:
        raise ValueError("Invalid GPU image request")
    pixels = data["pixels"]
    spec = backend.resolve_cellpose_model_spec(meta["profile"])
    settings = CellposeSettings(**json.loads(meta["settings"]))
    settings.validate()
    scale = float(meta["scale"])
    if (
        settings.device not in ("cuda", "auto")
        or not math.isfinite(scale)
        or not 0 < scale <= 1
        or pixels.ndim != 3
        or not 1 <= pixels.shape[2] <= 4
        or max(pixels.shape[:2]) > settings.max_edge_px
        or pixels.dtype not in (np.dtype("uint8"), np.dtype("float32"))
    ):
        raise ValueError("Unexpected prepared image grid")

    models, _ = backend._import_runtime()
    labels, info = _predict(torch, models, spec, settings, pixels, scale)
    output = write_tensors(
        work / "labels.safetensors",
        {"labels": labels},
        metadata={"request": digest, "weights": spec.sha256},
    )
    save_json(work / "result.json", {"runtime": info, "labels": output})


def run(mode, arguments):
    import torch

    _check_torch(torch)
    if mode == "training":
        from .training_driver import child

        return child(arguments)
    if mode != "cellpose" or len(arguments) != 1:
        raise ValueError("Unsupported GPU operation")
    try:
        _cellpose(torch, Path.cwd(), arguments[0])
    except (MemoryError, torch.cuda.OutOfMemoryError):
        return 2
    return 0
