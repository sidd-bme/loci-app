"""One isolated training process for one authorized, immutable plan.

No Python entry points, local filenames, operator graphs or optimizer options
come from a model. The same function runs on the optional local worker and a
prepared remote target. Only this process changes PyTorch's global state.
"""

from __future__ import annotations

import math
import os
import platform
import sys
import time
from pathlib import Path

import numpy as np

from .training_checkpoint import (
    CHECKPOINT,
    best_epoch,
    commit_epoch,
    exclusive_run,
    finished,
    load_weights,
    restore,
    selected_weights,
    validate_state,
)
from .training_config import CPSAM, OPTIMIZER, SAMPLER, digest, training_threads
from .training_files import load_json, load_pair, save_json, validate_directory, validate_plan
from .training_pixels import pixel_hash, sample_patches


def _windows_peak_resident_bytes() -> int | None:
    """Peak working set for the current worker, the Windows counterpart to ru_maxrss."""
    import ctypes
    from ctypes import wintypes

    class ProcessMemoryCounters(ctypes.Structure):
        _fields_ = [
            ("cb", wintypes.DWORD),
            ("page_faults", wintypes.DWORD),
            ("peak_working_set", ctypes.c_size_t),
            ("working_set", ctypes.c_size_t),
            ("peak_paged_pool", ctypes.c_size_t),
            ("paged_pool", ctypes.c_size_t),
            ("peak_nonpaged_pool", ctypes.c_size_t),
            ("nonpaged_pool", ctypes.c_size_t),
            ("pagefile", ctypes.c_size_t),
            ("peak_pagefile", ctypes.c_size_t),
        ]

    try:
        kernel = ctypes.WinDLL("kernel32")
        current = kernel.GetCurrentProcess
        current.argtypes = []
        current.restype = wintypes.HANDLE
        query = kernel.K32GetProcessMemoryInfo
        query.argtypes = [wintypes.HANDLE, ctypes.POINTER(ProcessMemoryCounters), wintypes.DWORD]
        query.restype = wintypes.BOOL
        counters = ProcessMemoryCounters(cb=ctypes.sizeof(ProcessMemoryCounters))
        if query(current(), ctypes.byref(counters), counters.cb):
            return int(counters.peak_working_set) or None
    except (AttributeError, OSError):
        pass  # Resource telemetry must not stop the job.
    return None


def _memory(device):
    resident = None
    if sys.platform in {"linux", "darwin"}:
        import resource

        resident = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        if sys.platform == "linux":
            resident *= 1024
    elif sys.platform == "win32":
        resident = _windows_peak_resident_bytes()
    cuda = None
    if device == "cuda":
        import torch

        cuda = torch.cuda.max_memory_allocated()
    return {"peak_rss_bytes": resident, "peak_cuda_bytes": cuda}


def _initialize(config, *, previous_threads=None):
    import scipy
    import skimage
    import torch

    if torch.__version__.split("+")[0] != "2.13.0":
        raise ValueError("Install the verified Loci training runtime for this target")
    cuda = config["device"] == "cuda"
    if cuda and not torch.cuda.is_available():
        raise ValueError("CUDA is unavailable on this target. Choose CPU or another worker")
    if cuda and os.getenv("CUBLAS_WORKSPACE_CONFIG") not in (":4096:8", ":16:8"):
        raise ValueError("Start the CUDA worker with reproducible matrix multiplication enabled")
    # Earlier Windows checkpoints used one thread. Resume under the recorded
    # arithmetic, then verify the complete runtime and checkpoint before fitting.
    threads = training_threads(config, sys.platform, platform.machine(), str(torch.__version__))
    torch.set_num_threads(1 if previous_threads == 1 else threads)
    torch.use_deterministic_algorithms(True)
    torch.backends.cudnn.benchmark = False
    torch.backends.cudnn.deterministic = True
    torch.backends.mkldnn.deterministic = True
    torch.random.default_generator.manual_seed(config["seed"])
    if cuda:
        torch.cuda.manual_seed(config["seed"])
        torch.backends.cuda.matmul.allow_tf32 = False
        torch.backends.cudnn.allow_tf32 = False
        torch.cuda.reset_peak_memory_stats()
    return {
        "python": platform.python_version(),
        "platform": sys.platform,
        "machine": platform.machine(),
        "torch": str(torch.__version__),
        "numpy": np.__version__,
        "scipy": scipy.__version__,
        "skimage": skimage.__version__,
        "device": config["device"],
        "cpu": torch.backends.cpu.get_cpu_capability(),
        "accelerator": torch.cuda.get_device_name() if cuda else None,
        "cuda": torch.version.cuda if cuda else None,
        "cudnn": torch.backends.cudnn.version() if cuda else None,
        "cuda_work_space": os.getenv("CUBLAS_WORKSPACE_CONFIG") if cuda else None,
        "threads": torch.get_num_threads(),
        "deterministic": True,
    }


class _AdamW:
    """The single-tensor AdamW equations, without executable optimizer state.

    A single step counter applies to every trainable weight. There are no
    optional or frozen layers in this adapter. Compare against the PyTorch
    implementation in the regression suite.
    """

    def __init__(self, model, rate):
        import torch

        self.parameters = dict(model.named_parameters())
        self.rate = rate
        self.steps = 0
        self.moment = {k: torch.zeros_like(p) for k, p in self.parameters.items()}
        self.variance = {k: torch.zeros_like(p) for k, p in self.parameters.items()}

    def step(self):
        import torch

        norm = torch.nn.utils.clip_grad_norm_(
            self.parameters.values(), OPTIMIZER["clip_norm"], error_if_nonfinite=True, foreach=False
        )
        if not math.isfinite(float(norm)):
            raise ValueError("Nonfinite training gradients")
        beta1, beta2 = OPTIMIZER["betas"]
        self.steps += 1
        step_size = self.rate / (1.0 - beta1**self.steps)
        scale = math.sqrt(1.0 - beta2**self.steps)
        with torch.no_grad():
            for k, p in self.parameters.items():
                if p.grad is None:
                    raise ValueError("A required trainable weight has no gradient")
                p.mul_(1.0 - self.rate * OPTIMIZER["weight_decay"])
                avg = self.moment[k].lerp_(p.grad, 1.0 - beta1)
                variance = self.variance[k].mul_(beta2).addcmul_(p.grad, p.grad, value=1.0 - beta2)
                denom = (variance.sqrt() / scale).add_(OPTIMIZER["eps"])
                p.addcdiv_(avg, denom, value=-step_size)


def _arrays(tensors):
    return {name: tensor.detach().cpu().numpy().copy() for name, tensor in tensors.items()}


def _install(model, weights):
    import torch

    model.load_state_dict({k: torch.from_numpy(v) for k, v in weights.items()}, strict=True)


def _batches(fields, config, read, epoch, training, check):
    # Validation has the same coordinates every epoch. Schedule order and
    # crops use distinct deterministic streams, independent of interruptions.
    rng = np.random.default_rng([config["seed"], 1 if training else 2, epoch if training else 0])
    order = rng.permutation(len(fields)) if training else range(len(fields))
    pending = []
    for i in order:
        check()
        image, labels = read(fields[i])
        for patch in sample_patches(image, labels, config, rng, training=training):
            pending.append(patch)
            if len(pending) == config["batch_size"]:
                yield tuple(np.stack(items) for items in zip(*pending, strict=True))
                pending.clear()
    if pending:
        yield tuple(np.stack(items) for items in zip(*pending, strict=True))


def _epoch(model, optimizer, config, batches, *, training, report, check):
    import torch

    from .training_network import instance_loss

    model.train(training)
    loss_sum = 0.0
    count = 0
    for batch in batches:
        check()
        start = time.monotonic()
        x, targets, valid = (torch.from_numpy(part).to(config["device"]) for part in batch)
        with torch.set_grad_enabled(training):
            if training:
                model.zero_grad(set_to_none=True)
            y = model(x)
            loss = instance_loss(y, targets, valid)
            value = loss.detach().item()
            if not math.isfinite(value) or value < 0:
                raise ValueError("Nonfinite training loss. Review the learning rate and inputs")
            if training:
                loss.backward()
                check()
                optimizer.step()
        if count == 0 and config["device"] == "cuda":
            torch.cuda.synchronize()
        count += len(x)
        loss_sum += value * len(x)
        report(count, time.monotonic() - start, loss_sum / count)
    return loss_sum / count if count else None


def fit(
    root: Path,
    output: Path,
    expected_digest: str,
    *,
    resume=False,
    check=None,
    progress=None,
    remote=False,
):
    """Run a fixed plan on one worker. Resume always requires an explicit request."""
    check = check or (lambda: None)
    check()
    validate_directory(root)
    with exclusive_run(output):
        plan = load_json(root / "plan.json")
        estimate = validate_plan(plan, expected_digest)
        config = plan["config"]
        if type(resume) is not bool:
            raise ValueError("Choose whether to resume")
        if not resume and any(
            (output / p).exists() for p in ("last.json", "weights.safetensors", "complete.json")
        ):
            raise ValueError("This training folder already has a checkpoint. Resume it explicitly")
        return _run(root, output, plan, estimate, config, resume, check, progress, remote)


def _run(root, output, plan, estimate, config, resume, check, progress, remote):
    worker_path = output / "worker.json"
    prior = load_json(worker_path) if worker_path.exists() else None
    previous_threads = None
    if resume and prior is not None and isinstance(prior.get("runtime"), dict):
        previous_threads = prior["runtime"].get("threads")
    try:
        runtime = _initialize(config, previous_threads=previous_threads)
        import torch

        from .training_network import CellNetwork
    except ImportError as exc:
        raise ValueError("Install the optional training worker on this target") from exc

    started = time.monotonic()
    device = config["device"]
    train = [f for f in plan["fields"] if f["split"] == "train"]
    validation = [f for f in plan["fields"] if f["split"] == "validation"]
    plan_sha = digest(plan)
    runtime_sha = digest(runtime)
    previous = None
    curve = []
    best = None
    record = {
        "plan_sha256": plan_sha,
        "runtime": runtime,
        "runtime_sha256": runtime_sha,
        "estimate": estimate,
    }
    if prior is not None:
        if digest(prior) != digest(record):
            raise ValueError("This job was prepared on a different runtime or plan")
    else:
        save_json(worker_path, record)
    cache = {}
    allowance = min(4 * 1024**3, (config["working_bytes"] - estimate["peak_estimate_bytes"]) // 2)
    cache_enabled = sum(r["size"] for r in plan["fields"]) <= allowance

    def emit(stage, epoch, examples, total, *, loss=None, batch_seconds=None):
        check()
        if progress:
            progress(
                {
                    "stage": stage,
                    "epoch": epoch,
                    "epochs": config["epochs"],
                    "examples": examples,
                    "total": total,
                    "loss": loss,
                    "batch_seconds": batch_seconds,
                    "checkpoint_epoch": len(curve),
                    "best_epoch": best_epoch(curve) if curve else None,
                    "last": curve[-1] if curve else None,
                    "elapsed_seconds": time.monotonic() - started,
                    **_memory(device),
                }
            )

    def read(row):
        if row["id"] in cache:
            return cache[row["id"]]
        return load_pair(root, row, config)

    if plan["base"]:
        base, _ = load_weights(root / "base.safetensors", plan["base"], config["architecture"])
    # Build the order during mandatory verification. No extra image reads,
    # retained arrays or hash values in the remote manifest. Exact ties have
    # identical tensors and are interchangeable for sampling and reduction.
    order_keys = {}
    # Fail before the first update on any broken validation or training input.
    for i, row in enumerate(plan["fields"], 1):
        check()
        pair = load_pair(root, row, config)
        if plan["sampler"] == SAMPLER:
            order_keys[row["id"]] = (pixel_hash(pair[0]), pixel_hash(pair[1]))
        if cache_enabled:
            cache[row["id"]] = pair
        del pair
        emit("checking", 0, i, len(plan["fields"]))
    if order_keys:
        for partition in (train, validation):
            partition.sort(key=lambda row: order_keys[row["id"]])
        del order_keys

    if config["architecture"] == CPSAM:
        from .training_cpsam_data import remote_checkpoint
        from .training_cpsam_torch import AdaptedCells

        # The remote worker can only use the researcher's existing original
        # in its standard location. An RPC cannot designate any file or URL.
        path = remote_checkpoint() if remote else None
        model = AdaptedCells(path=path, check=check)
    else:
        model = CellNetwork(config["architecture"])
    if plan["base"]:
        _install(model, base)
        del base
    model.to(device)
    optimizer = _AdamW(model, config["learning_rate"])
    if resume:
        previous, blocks = restore(output, plan, runtime, estimate["steps_per_epoch"])
        state = previous["state"]
        curve = state["curve"].copy()
        _install(model, blocks["network"])
        for family in ("moment", "variance"):
            for k, v in blocks[family].items():
                getattr(optimizer, family)[k].copy_(torch.from_numpy(v))
        optimizer.steps = state["steps"]
        best = blocks["best"]
        for key in ("cpu_rng", "cuda_rng"):
            if key not in blocks:
                continue
            owner = torch.cuda if key == "cuda_rng" else torch
            value = torch.from_numpy(blocks[key])
            if owner.get_rng_state().shape != value.shape:
                raise ValueError("Incompatible random state in checkpoint")
            owner.set_rng_state(value)
        del blocks
    while not curve or not finished(curve, config):
        epoch = len(curve) + 1

        def run_stage(training, fields, epoch=epoch):
            stage = "training" if training else "validating"
            total = len(fields) * config["patches_per_field"]

            def report(n, seconds, loss):
                emit(stage, epoch, n, total, loss=loss, batch_seconds=seconds)

            batches = _batches(fields, config, read, epoch, training, check)
            return _epoch(
                model, optimizer, config, batches, training=training, report=report, check=check
            )

        train_loss = run_stage(True, train)
        validation_loss = run_stage(False, validation) if validation else None
        check()
        next_curve = [
            *curve,
            {"epoch": epoch, "train_loss": train_loss, "validation_loss": validation_loss},
        ]
        network = _arrays(model.state_dict())
        if best_epoch(next_curve) == epoch:
            best = network
        state = {
            "schema": CHECKPOINT,
            "plan_sha256": plan_sha,
            "runtime_sha256": runtime_sha,
            "architecture": config["architecture"],
            "steps": optimizer.steps,
            "curve": next_curve,
            "best_epoch": best_epoch(next_curve),
        }
        validate_state(state, plan, runtime, estimate["steps_per_epoch"])
        tensors = {
            "network": network,
            "best": best,
            "moment": _arrays(optimizer.moment),
            "variance": _arrays(optimizer.variance),
            "cpu_rng": torch.get_rng_state().numpy(),
        }
        if device == "cuda":
            tensors["cuda_rng"] = torch.cuda.get_rng_state().numpy()
        previous = commit_epoch(output, state, tensors, previous, check)
        curve = next_curve
        del tensors, network
        emit("checkpoint", epoch, epoch, config["epochs"])

    check()
    selected = selected_weights(output, previous["state"], best)
    result = {
        "schema": "loci.training-result/v1",
        **record,
        "curve": curve,
        "steps": optimizer.steps,
        "checkpoint_sha256": previous["sha256"],
        "model": selected,
        "selection": "minimum_validation_loss" if validation else "final_epoch",
        "stopped": "early_stopping" if len(curve) < config["epochs"] else "epoch_limit",
    }
    check()
    if (output / "complete.json").exists():
        if load_json(output / "complete.json") != result:
            raise ValueError("Training result differs from the saved receipt")
    else:
        save_json(output / "complete.json", result)
    emit("finished", len(curve), len(curve), len(curve))
    return result
