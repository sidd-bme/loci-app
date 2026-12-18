"""Single-process, opt-in CPU/CUDA precision benchmark on one fixed public BBBC034 field.

This records the publisher's continuous outputs and instance IDs before any
comparison. It never approves a new output as a reference. Each configuration
gets a fresh process, no network, and an independent output directory.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import platform
import socket
import stat
import sys
import time
from pathlib import Path

import numpy as np
import tifffile
from loci_engine import cellpose_backend as backend
from loci_engine.models import CellposeSettings

FIELD_SHA = "ded1dd77c403a75616c687216a8d0109ee613951ee67cbe12b19d2ac161d7223"
ROI = (slice(192, 448), slice(320, 576))
SHAPE = (256, 256)


def _array_sha256(array):
    # The isolated CUDA runtime carries no study or database dependencies.
    header = json.dumps(
        {"shape": list(array.shape), "dtype": str(array.dtype)},
        sort_keys=True,
        separators=(",", ":"),
    ).encode()
    return hashlib.sha256(header + np.ascontiguousarray(array).tobytes()).hexdigest()


def _read_field(source):
    with source.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != FIELD_SHA:
            raise ValueError("Expected the canonical public BBBC034 field")
        stream.seek(0)
        with tifffile.TiffFile(stream) as tif:
            if tif.series[0].axes != "CYX":
                raise ValueError("Unexpected input axes")
            image = tif.series[0].asarray()
    fields = image[(slice(0, 2), *ROI)].copy()
    if fields.dtype != np.uint16 or fields.shape != (2, *SHAPE):
        raise ValueError("Unexpected channel grids")
    return fields


def measurements(labels, raw):
    if (
        labels.dtype != np.uint32
        or raw.dtype != np.uint16
        or labels.shape != SHAPE
        or raw.shape != SHAPE
        or labels.max() > 1024
    ):
        raise ValueError("Invalid BBBC034 measurement grids")
    return [
        {
            "id": int(index),
            "area_px": int(pixels.size),
            "sum": int(pixels.sum(dtype=np.uint64)),
            "mean": float(pixels.mean()),
        }
        for index in np.unique(labels)
        if index and (pixels := raw[labels == index]).size
    ]


def compare(reference, candidate, raw):
    """Separate index permutations, contour motion and second-channel measurements."""
    from loci_engine.training_metrics import field_scores
    from scipy.optimize import linear_sum_assignment

    ref = measurements(reference, raw)
    pred = measurements(candidate, raw)
    ids = [o["id"] for o in ref]
    targets = [o["id"] for o in pred]
    pairs = np.zeros((len(ids), len(targets)), dtype=np.int64)
    common = (reference > 0) & (candidate > 0)
    if common.any():
        np.add.at(
            pairs,
            (np.searchsorted(ids, reference[common]), np.searchsorted(targets, candidate[common])),
            1,
        )
    totals = np.array([o["area_px"] for o in ref])[:, None] + np.array([o["area_px"] for o in pred])
    iou = pairs / (totals - pairs)
    rows, cols = linear_sum_assignment(iou, maximize=True)
    matches = [
        {"reference": ref[i], "candidate": pred[j], "iou": float(iou[i, j])}
        for i, j in zip(rows, cols, strict=True)
        if pairs[i, j]
    ]
    return {
        "reference_sha256": _array_sha256(reference),
        "candidate_sha256": _array_sha256(candidate),
        "id_pixels_changed": int(np.count_nonzero(reference != candidate)),
        "foreground_pixels_changed": int(np.count_nonzero((reference > 0) != (candidate > 0))),
        "pixels_changed_after_assignment": int(
            np.count_nonzero((reference > 0) | (candidate > 0)) - pairs[rows, cols].sum()
        ),
        "scores": field_scores(reference, candidate),
        "matched_objects": matches,
    }


def _offline(event, args):
    if event in {"socket.connect", "socket.getaddrinfo"} and (
        event == "socket.getaddrinfo" or args[0].family in (socket.AF_INET, socket.AF_INET6)
    ):
        raise PermissionError("Network forbidden in this local CPU/CUDA comparison")


class _Evaluation:
    def __init__(self, model):
        self.model = model

    def eval(self, *args, **kwargs):
        result = self.model.eval(*args, **kwargs)
        flow, logits = result[1][1:3]
        if flow.shape != (2, *SHAPE) or logits.shape != SHAPE:
            raise ValueError("Unexpected flow or cell probability grid")
        self.planes = np.concatenate((flow, logits[None])).astype("<f4")
        if not np.isfinite(self.planes).all():
            raise ValueError("Non-finite Cellpose output")
        return result


def profile(args):
    sys.addaudithook(_offline)
    if backend._installed_cellpose_version() != backend.CELLPOSE_PACKAGE_VERSION:
        raise ValueError("Expected the locked Cellpose release")
    image, raw = _read_field(args.source)
    spec = backend.resolve_cellpose_model_spec(args.profile)
    checkpoint = args.checkpoint.absolute()
    root = args.output.absolute()
    if checkpoint.name != spec.artifact_id:
        raise ValueError("Expected the original registered checkpoint name")
    root.mkdir(mode=0o700)
    if os.name == "nt":
        from loci_engine.windows_files import open_path

        fd = open_path(checkpoint)
    else:
        fd = os.open(checkpoint, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(fd)
        if (
            not stat.S_ISREG(info.st_mode)
            or info.st_nlink != 1
            or info.st_size != spec.size_bytes
            or hashlib.file_digest(stream, "sha256").hexdigest() != spec.sha256
            or not os.path.samestat(info, checkpoint.lstat())
        ):
            raise ValueError("Wrong registered Cellpose checkpoint")
        os.environ.update(
            CELLPOSE_LOCAL_MODELS_PATH=str(root), TORCH_HOME=str(root), HF_HUB_OFFLINE="1"
        )
        start = time.perf_counter()
        models, torch = backend._import_runtime()
        torch.set_num_threads(args.threads)
        cuda = args.device == "cuda"
        if cuda:
            if not torch.cuda.is_available():
                raise ValueError("No CUDA device available")
            torch.cuda.reset_peak_memory_stats()
        settings = CellposeSettings(device=args.device, batch_size=1)
        prepared, scale, _ = backend._prepare_for_model(image, settings.max_edge_px)
        if scale != 1:
            raise ValueError("Field must remain on its native grid")

        def refuse(*_a, **_kw):
            raise ValueError("Publisher download fallback is forbidden")

        models.cache_model_path = refuse
        before_load = time.perf_counter()
        model = models.CellposeModel(
            pretrained_model=str(checkpoint),
            device=torch.device(args.device),
            use_bfloat16=args.precision == "bfloat16",
        )
        if cuda:
            torch.cuda.synchronize()
        loaded = time.perf_counter()
        if (
            not os.path.samestat(info, checkpoint.lstat())
            or info.st_mtime_ns != os.fstat(fd).st_mtime_ns
            or model.net.device.type != args.device
            or model.net.dtype != getattr(torch, args.precision)
        ):
            raise ValueError("Device, precision or checkpoint identity changed")
    receipt = {
        "source_sha256": FIELD_SHA,
        "checkpoint_sha256": spec.sha256,
        "profile": args.profile,
        "host": [platform.system(), platform.machine()],
        "device": args.device,
        "precision": args.precision,
        "prepared_sha256": _array_sha256(prepared),
        "threads": torch.get_num_threads(),
        "torch": str(torch.__version__),
        "cuda": torch.version.cuda,
        "gpu": torch.cuda.get_device_name() if cuda else None,
        "import_s": before_load - start,
        "load_s": loaded - before_load,
        "runs": [],
    }
    evaluation = _Evaluation(model)
    tile_calls = []

    def tile(_module, inputs, outputs):
        if inputs[0].device.type != args.device or outputs[0].device.type != args.device:
            raise ValueError("Cellpose tile ran on an unexpected device")
        tile_calls.append(int(inputs[0].shape[0]))

    hook = model.net.register_forward_hook(tile)
    try:
        for i in range(args.repeat):
            tile_calls.clear()
            t0 = time.perf_counter()
            labels = backend._evaluate(evaluation, prepared, settings, scale).astype("<u4")
            if cuda:
                torch.cuda.synchronize()
            dt = time.perf_counter() - t0
            if _array_sha256(prepared) != receipt["prepared_sha256"]:
                raise ValueError("Inference changed the prepared input")
            if not tile_calls:
                raise ValueError("Missing native inference")
            run = {
                "eval_s": dt,
                "tiles": sum(tile_calls),
                "labels_sha256": _array_sha256(labels),
                "flow_yx_logit_sha256": _array_sha256(evaluation.planes),
                "peak_cuda_bytes": torch.cuda.max_memory_allocated() if cuda else None,
            }
            if i == 0:
                np.save(root / "labels.npy", labels, allow_pickle=False)
                np.save(root / "flow_yx_logit.npy", evaluation.planes, allow_pickle=False)
                receipt["channel_1"] = measurements(labels, raw)
            receipt["runs"].append(run)
            print(json.dumps(run, allow_nan=False), flush=True)
    finally:
        hook.remove()
    (root / "profile.json").write_text(json.dumps(receipt, indent=2, allow_nan=False), "utf8")
    if len({r["labels_sha256"] for r in receipt["runs"]}) > 1:
        raise ValueError("Repeated inference changed the native labels")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("checkpoint", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--profile", choices=tuple(backend.CELLPOSE_MODEL_SPECS), required=True)
    parser.add_argument("--threads", default=2, type=int, choices=range(1, 17))
    parser.add_argument("--precision", choices=("float32", "bfloat16"), required=True)
    parser.add_argument("--device", choices=("cpu", "cuda"), required=True)
    parser.add_argument("--repeat", type=int, choices=range(1, 11), default=2)
    profile(parser.parse_args())
