"""Data-only private weights and crash-consistent epoch commits.

A checkpoint is a training state. A set of selected weights is a distinct,
inference-safe artifact. Neither loader accepts a Python object or a path from
inside a tensor header. A training plan identifies its optional parent by hash.
"""

from __future__ import annotations

import hashlib
import math
import os
import stat
import uuid
from contextlib import ExitStack, contextmanager, suppress
from pathlib import Path

import numpy as np

from .training_config import CPSAM, TRANSFORM, adapter, digest
from .training_files import (
    WEIGHT_LIMIT,
    identifier,
    load_json,
    save_json,
    validate_directory,
)
from .training_graph import expected_weight_shapes
from .training_tensors import (
    _validate_path,
    _windows_directory,
    _windows_input,
    read_tensors,
    write_tensors,
)

CHECKPOINT = "loci.training-checkpoint/v1"
FAMILIES = ("network", "moment", "variance", "best")
RNG = ("cpu_rng", "cuda_rng")


@contextmanager
def exclusive_run(root: Path):
    """One writer. A process death releases the OS lock without a stale lease."""
    with ExitStack() as stack:
        name = "training.lock"
        if os.name == "nt":
            import msvcrt

            from .windows_files import directory, open_regular, staged_file

            folder = _validate_path(root / name).parent
            if not folder.name:
                raise ValueError("A private training directory is required")
            parent = stack.enter_context(directory(folder, private_leaf=True))
            try:
                fd = open_regular(parent.fd, name)
            except FileNotFoundError:
                # Two first writers can race to publish the empty lock.
                with suppress(FileExistsError), staged_file(parent.fd, name, check=parent.verify):
                    pass
                fd = open_regular(parent.fd, name)
            stack.callback(os.close, fd)
            parent.verify()
        else:
            import fcntl

            path = validate_directory(root) / name
            if path.is_symlink():
                raise ValueError("Invalid training lock")
            flags = (
                os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
            )
            fd = os.open(path, flags, 0o600)
            stack.callback(os.close, fd)
            entry = os.fstat(fd)
            if (
                not stat.S_ISREG(entry.st_mode)
                or entry.st_nlink != 1
                or not os.path.samestat(entry, path.lstat())
            ):
                raise ValueError("Invalid training lock")
        try:
            if os.name == "nt":
                msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
            else:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            raise ValueError("Training is already running or cannot lock this folder") from exc
        yield


def _shapes(architecture):
    if architecture == CPSAM:
        from .training_cpsam_data import TRAINABLE

        return TRAINABLE
    return expected_weight_shapes(architecture)


def validate_weights(arrays: dict, architecture: str):
    shapes = _shapes(architecture)
    if set(arrays) != set(shapes):
        raise ValueError("Weights do not match the selected architecture")
    for key, shape in shapes.items():
        tensor = arrays[key]
        if (
            type(tensor) is not np.ndarray
            or tensor.shape != shape
            or tensor.dtype != np.float32
            or not np.isfinite(tensor).all()
        ):
            raise ValueError("Invalid model tensor")


def load_weights(path: Path, sha256: str, architecture: str):
    arrays, header = read_tensors(path, sha256=sha256, max_bytes=WEIGHT_LIMIT)
    validate_weights(arrays, architecture)
    fixed = {
        "role": "weights",
        "adapter": adapter(architecture),
        "architecture": architecture,
        "transform": TRANSFORM,
    }
    if set(header) != set(fixed) | {"epoch", "plan_sha256", "runtime_sha256"} or any(
        header[k] != value for k, value in fixed.items()
    ):
        raise ValueError("This is not a compatible Loci cell checkpoint")
    identifier(header["plan_sha256"], 64)
    identifier(header["runtime_sha256"], 64)
    epoch = header["epoch"]
    if (
        not epoch.isdigit()
        or len(epoch) > 4
        or str(int(epoch)) != epoch
        or not 1 <= int(epoch) <= 1000
    ):
        raise ValueError("Invalid selected epoch")
    return arrays, header


def selected_weights(root: Path, state: dict, weights: dict) -> dict:
    """Re-enter safely after loss of the reply, including between file and receipt."""
    path = root / "weights.safetensors"
    architecture = state["architecture"]
    header = {
        "role": "weights",
        "adapter": adapter(architecture),
        "architecture": architecture,
        "transform": TRANSFORM,
        "plan_sha256": state["plan_sha256"],
        "runtime_sha256": state["runtime_sha256"],
        "epoch": str(state["best_epoch"]),
    }
    validate_weights(weights, architecture)
    with ExitStack() as stack:
        if os.name == "nt":
            path = _validate_path(path)
            sha = None
            try:
                pinned = stack.enter_context(_windows_input(path))
            except FileNotFoundError:
                sha = write_tensors(path, weights, metadata=header)
                pinned = stack.enter_context(_windows_input(path))
            fd, size, verify = pinned
            if size > WEIGHT_LIMIT:
                raise ValueError("Cannot reuse this existing model")
            if sha is None:
                with os.fdopen(fd, "rb", closefd=False) as stream:
                    sha = hashlib.file_digest(stream, "sha256").hexdigest()
        elif path.exists():
            if (
                path.is_symlink()
                or not path.is_file()
                or path.stat().st_size > WEIGHT_LIMIT
                or path.stat().st_nlink != 1
            ):
                raise ValueError("Cannot reuse this existing model")
            with path.open("rb") as stream:
                sha = hashlib.file_digest(stream, "sha256").hexdigest()
        else:
            sha = write_tensors(path, weights, metadata=header)
        stored, metadata = load_weights(path, sha, architecture)
        if metadata != header or any(not np.array_equal(stored[k], v) for k, v in weights.items()):
            raise ValueError("Selected model differs from the committed checkpoint")
        if os.name == "nt":
            verify()
        else:
            size = path.stat().st_size
        return {"sha256": sha, "bytes": size, "epoch": state["best_epoch"]}


def best_epoch(curve: list[dict]) -> int:
    """Keep the earliest tied minimum. No validation means use the last epoch."""
    if curve[-1]["validation_loss"] is None:
        return len(curve)
    return min(range(len(curve)), key=lambda i: curve[i]["validation_loss"]) + 1


def finished(curve: list[dict], config: dict):
    waited = len(curve) - best_epoch(curve)
    return len(curve) == config["epochs"] or 0 < config["patience"] <= waited


def validate_state(state, plan, runtime, steps_per_epoch):
    validate_history(state, plan, digest(runtime), steps_per_epoch)


def validate_history(state, plan, runtime_digest, steps_per_epoch):
    """Validate reported history. Only restore() verifies the tensors and live runtime."""
    fixed = {
        "schema": CHECKPOINT,
        "plan_sha256": digest(plan),
        "runtime_sha256": runtime_digest,
        "architecture": plan["config"]["architecture"],
    }
    if (
        type(state) is not dict
        or set(state) != set(fixed) | {"curve", "steps", "best_epoch"}
        or any(state[k] != v for k, v in fixed.items())
    ):
        raise ValueError("This checkpoint belongs to a different training plan or runtime")
    curve = state["curve"]
    config = plan["config"]
    if type(curve) is not list or not 1 <= len(curve) <= config["epochs"]:
        raise ValueError("Invalid training history")
    validation = any(r["split"] == "validation" for r in plan["fields"])
    for i, item in enumerate(curve, 1):
        if (
            type(item) is not dict
            or set(item) != {"epoch", "train_loss", "validation_loss"}
            or type(item["epoch"]) is not int
            or item["epoch"] != i
        ):
            raise ValueError("Invalid training history")
        for key in ("train_loss", "validation_loss"):
            v = item[key]
            if key == "validation_loss" and not validation and v is None:
                continue
            if (
                type(v) is not float
                or v < 0
                or not math.isfinite(v)
                or not validation
                and key == "validation_loss"
            ):
                raise ValueError("Invalid training loss")
        if i < len(curve) and finished(curve[:i], config):
            raise ValueError("Checkpoint runs beyond the stopping rule")
    if (
        type(state["steps"]) is not int
        or state["steps"] != len(curve) * steps_per_epoch
        or type(state["best_epoch"]) is not int
        or state["best_epoch"] != best_epoch(curve)
    ):
        raise ValueError("Invalid checkpoint progress")


def _unpack(arrays, config):
    rng = set(RNG if config["device"] == "cuda" else RNG[:1])
    names = _shapes(config["architecture"])
    if set(arrays) != rng | {family + "/" + k for family in FAMILIES for k in names}:
        raise ValueError("Incomplete training state")
    result = {}
    for family in FAMILIES:
        block = {k: arrays[family + "/" + k] for k in names}
        validate_weights(block, config["architecture"])
        if family == "variance" and any(a.min() < 0 for a in block.values()):
            raise ValueError("Invalid optimizer variance")
        result[family] = block
    for name in rng:
        a = arrays[name]
        if a.dtype != np.uint8 or a.ndim != 1 or a.size > 64 * 1024:
            raise ValueError("Invalid saved random state")
        result[name] = a
    return result


def _file(root, key):
    return root / ("checkpoint-" + identifier(key) + ".safetensors")


def restore(root: Path, plan, runtime, steps_per_epoch):
    item = load_json(root / "last.json")
    if set(item) != {"state", "key", "sha256"}:
        raise ValueError("Incomplete checkpoint receipt")
    state = item["state"]
    validate_state(state, plan, runtime, steps_per_epoch)
    arrays, header = read_tensors(
        _file(root, item["key"]), sha256=identifier(item["sha256"], 64), max_bytes=128 * 1024**2
    )
    if header != {"schema": CHECKPOINT, "state": digest(state)}:
        raise ValueError("Checkpoint history does not match the saved tensors")
    return item, _unpack(arrays, plan["config"])


def _retire_windows(path, identity, sha):
    """Only discard the verified bytes on the original file, by that same handle."""
    from .windows_files import _delete_on_close, open_regular

    with _windows_directory(path.parent) as parent:
        fd = open_regular(parent.fd, path.name, remove=True)
        try:
            info = os.fstat(fd)
            if not os.path.samestat(identity, info) or info.st_size > 128 * 1024**2:
                return
            with os.fdopen(fd, "rb", closefd=False) as stream:
                if hashlib.file_digest(stream, "sha256").hexdigest() != sha:
                    return
            parent.verify()
            if os.fstat(fd).st_nlink == 1:
                _delete_on_close(fd)
        finally:
            os.close(fd)


def commit_epoch(root, state, blocks, previous, check):
    """Commit a new epoch before retiring the previous owned checkpoint."""
    if os.name == "nt" and previous:
        with _windows_input(_file(root, previous["key"])) as (fd, _, verify):
            old_identity = os.fstat(fd)
            verify()
    key = uuid.uuid4().hex
    payload = {family + "/" + k: v for family in FAMILIES for k, v in blocks[family].items()}
    payload.update({k: blocks[k] for k in RNG if k in blocks})
    check()
    path = _file(root, key)
    sha = write_tensors(path, payload, metadata={"schema": CHECKPOINT, "state": digest(state)})
    record = {"key": key, "sha256": sha, "state": state}
    identity = None
    publishing = False
    try:
        with ExitStack() as stack:
            if os.name == "nt":
                fd, _, verify = stack.enter_context(_windows_input(path))
                identity = os.fstat(fd)
            # Re-read before publishing the pointer, including on network filesystems.
            saved, metadata = read_tensors(path, sha256=sha, max_bytes=128 * 1024**2)
            if metadata != {"schema": CHECKPOINT, "state": digest(state)} or any(
                not np.array_equal(v, saved[k]) for k, v in payload.items()
            ):
                raise ValueError("Checkpoint did not pass readback")
            check()
            if previous and load_json(root / "last.json") != previous:
                raise ValueError("Training state changed while an epoch was running")
            if os.name == "nt":
                verify()
            # A failed receipt write may already have published the pointer.
            publishing = True
            save_json(root / "last.json", record, replace=bool(previous))
    except BaseException:
        if publishing:
            raise
        if os.name == "nt" and identity is not None:
            with suppress(OSError, ValueError):
                _retire_windows(path, identity, sha)
        elif os.name != "nt":
            path.unlink(missing_ok=True)
        raise
    if previous:
        old = _file(root, previous["key"])
        if os.name == "nt":
            with suppress(OSError, ValueError):
                _retire_windows(old, old_identity, previous["sha256"])
        elif not old.is_symlink() and old.is_file() and old.stat().st_nlink == 1:
            old.unlink()
    return record
