"""Minimal, path-free input to a fixed training adapter on a local or remote worker."""

from __future__ import annotations

import contextlib
import hashlib
import json
import os
import re
import secrets
import stat
from pathlib import Path

import numpy as np

from .training_config import (
    CPSAM,
    DECODER,
    OPTIMIZER,
    SAMPLER,
    SAMPLERS,
    TRANSFORM,
    adapter,
    digest,
    require_budget,
    settings,
)
from .training_pixels import pixel_hash, prepare_pair
from .training_tensors import (
    _anchored_parent,
    _fsync_fd,
    _rename_noreplace,
    _validate_path,
    _windows_directory,
    _windows_input,
    read_tensors,
    write_tensors,
)

FILE_LIMIT = 16 * 1024**2
FIELD_KEYS = {
    "id",
    "group_key",
    "split",
    "reference",
    "height",
    "width",
    "objects",
    "sha256",
    "size",
}
SCHEMA = "loci.cell-training/v1"
WEIGHT_LIMIT = 96 * 1024**2


def identifier(value, length=32):
    if (
        not isinstance(value, str)
        or len(value) != length
        or re.fullmatch("[0-9a-f]+", value) is None
    ):
        raise ValueError("Invalid training identifier")
    return value


def validate_directory(path: Path):
    # Only callers holding a trusted study or worker root construct paths.
    if os.name == "nt":
        with _windows_directory(path):
            return path
    if path.resolve(strict=True) != path.absolute() or not path.is_dir():
        raise ValueError("Training directory must be an ordinary directory")
    return path


def directory(parent: Path, name: str, *, create=False):
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}", name):
        raise ValueError("Invalid training directory")
    if os.name == "nt":
        with _windows_directory(parent) as anchor:
            anchor.child(name, create=create)
            anchor.verify()
            return parent / name
    path = validate_directory(parent) / name
    if create:
        path.mkdir(mode=0o700, exist_ok=True)
    return validate_directory(path)


def _read_record(path: Path) -> bytes:
    if os.name == "nt":
        with _windows_input(_validate_path(path)) as (fd, size, verify):
            if size > FILE_LIMIT:
                raise ValueError("Invalid training record")
            with os.fdopen(fd, "rb", closefd=False) as stream:
                content = stream.read(FILE_LIMIT + 1)
            if len(content) != size:
                raise ValueError("Training record changed")
            verify()
            return content

    validate_directory(path.parent)
    with _anchored_parent(path) as (anchor, name):
        parent_fd = anchor.fd if anchor else None
        target = name if anchor else path
        meta = os.stat(target, dir_fd=parent_fd, follow_symlinks=False)
        if not stat.S_ISREG(meta.st_mode) or meta.st_nlink != 1 or meta.st_size > FILE_LIMIT:
            raise ValueError("Invalid training record")
        flags = (
            os.O_RDONLY
            | getattr(os, "O_BINARY", 0)
            | getattr(os, "O_NOFOLLOW", 0)
            | getattr(os, "O_NONBLOCK", 0)
        )
        with os.fdopen(os.open(target, flags, dir_fd=parent_fd), "rb") as f:
            if not os.path.samestat(meta, os.fstat(f.fileno())):
                raise ValueError("Training record changed")
            content = f.read(FILE_LIMIT + 1)
            after = os.stat(target, dir_fd=parent_fd, follow_symlinks=False)
            if (
                len(content) != meta.st_size
                or not os.path.samestat(meta, after)
                or after.st_nlink != 1
                or after.st_size != meta.st_size
                or after.st_mtime_ns != meta.st_mtime_ns
                or after.st_ctime_ns != meta.st_ctime_ns
            ):
                raise ValueError("Training record changed")
            if anchor:
                anchor.verify()

    return content


def load_json(path: Path):
    content = _read_record(path)

    def unique(items):
        result = dict(items)
        if len(result) != len(items):
            raise ValueError("Duplicate training record member")
        return result

    data = json.loads(content, object_pairs_hook=unique)
    digest(data)  # reject nonfinite JSON numbers
    if type(data) is not dict:
        raise ValueError("Expected a training record")
    return data


def save_json(path: Path, data: dict, *, replace=False):
    content = json.dumps(data, allow_nan=False, sort_keys=True, separators=(",", ":")).encode()
    if len(content) > FILE_LIMIT:
        raise ValueError("Training record is too large")
    if os.name == "nt":
        from .windows_files import staged_file

        path = _validate_path(path)
        with (
            _windows_directory(path.parent) as parent,
            staged_file(
                parent.fd,
                path.name,
                replace=replace,
                wait_for_readers=replace,
                check=parent.verify,
                expected=(len(content), hashlib.sha256(content).hexdigest()),
            ) as fd,
            os.fdopen(fd, "wb", closefd=False) as stream,
        ):
            stream.write(content)
        return
    validate_directory(path.parent)
    with _anchored_parent(path) as (anchor, name):
        parent_fd = anchor.fd if anchor else None
        target = name if anchor else path
        tmp_name = ".record-" + secrets.token_hex(16)
        temp = tmp_name if anchor else path.parent / tmp_name
        fd = os.open(
            temp,
            os.O_CREAT | os.O_WRONLY | os.O_EXCL | getattr(os, "O_BINARY", 0),
            0o600,
            dir_fd=parent_fd,
        )
        try:
            with os.fdopen(fd, "wb") as f:
                f.write(content)
                f.flush()
                os.fsync(f.fileno())
                saved = os.fstat(f.fileno())
            staged = os.stat(temp, dir_fd=parent_fd, follow_symlinks=False)
            if not os.path.samestat(staged, saved) or staged.st_nlink != 1:
                raise ValueError("Staged training record changed")
            if anchor:
                anchor.verify()
            if replace:
                try:
                    old = os.stat(target, dir_fd=parent_fd, follow_symlinks=False)
                except FileNotFoundError:
                    old = None
                if old and (old.st_nlink != 1 or not stat.S_ISREG(old.st_mode)):
                    raise ValueError("Unexpected link in training directory")
                os.replace(temp, target, src_dir_fd=parent_fd, dst_dir_fd=parent_fd)
            else:
                _rename_noreplace(temp, target, src_dir_fd=parent_fd, dst_dir_fd=parent_fd)
            if anchor:
                _fsync_fd(anchor.fd)
        finally:
            with contextlib.suppress(FileNotFoundError):
                os.unlink(temp, dir_fd=parent_fd)


def _pair_size(path: Path, *, written: bool) -> int:
    if os.name == "nt":
        with _windows_input(path) as (_, size, verify):
            verify()
            return size
    return path.stat().st_size if written else path.lstat().st_size


def write_pair(root: Path, row: dict, config: dict, image: np.ndarray, labels: np.ndarray) -> dict:
    """Write only actively selected pixels. Test fields never cross this boundary."""
    if row["split"] not in ("train", "validation"):
        raise ValueError("Test pixels cannot be used during model development")
    key = identifier(row["id"])
    if (
        image.shape != (row["height"], row["width"])
        or labels.shape != image.shape
        or pixel_hash(image) != row["image_sha256"]
        or pixel_hash(labels) != row["labels_sha256"]
        or np.count_nonzero(np.unique(labels)) != row["objects"]
    ):
        raise ValueError("Pixels or labels changed since the training dataset was frozen")
    x, mask = prepare_pair(image, labels, config)
    path = root / f"{key}.safetensors"
    # Int32 is a bit-preserving view. Retain sparse uint32 IDs, including the high bit.
    sha = write_tensors(
        path,
        {"image": x, "instances": mask.view(np.int32)},
        metadata={"id": key, "transform": TRANSFORM},
    )
    return {k: row[k] for k in ("id", "split", "reference", "height", "width", "objects")} | {
        "group_key": hashlib.sha256(row["group"].encode()).hexdigest(),
        "sha256": sha,
        "size": _pair_size(path, written=True),
    }


def load_pair(root: Path, row: dict, config: dict):
    factor = config["downsample"]
    shape = tuple((row[k] + factor - 1) // factor for k in ("height", "width"))
    path = root / (identifier(row["id"]) + ".safetensors")
    if row["size"] != _pair_size(path, written=False):
        raise ValueError("Training field size changed")
    data, metadata = read_tensors(path, sha256=identifier(row["sha256"], 64), max_bytes=row["size"])
    if set(data) != {"image", "instances"} or metadata != {"id": row["id"], "transform": TRANSFORM}:
        raise ValueError("Training field identity changed")
    x, y = data["image"], data["instances"]
    if (
        x.shape != shape
        or y.shape != shape
        or x.dtype != np.float32
        or y.dtype != np.int32
        or x.min() < 0
        or x.max() > 1
        or np.count_nonzero(np.unique(y)) != row["objects"]
    ):
        raise ValueError("Incorrect training grid or label identity")
    return x, y.view(np.uint32)


def make_plan(config, split_digest, fields, *, base=None, sampler=SAMPLER):
    """No filenames, source metadata, group names, rights text or test IDs on the worker."""
    plan = {
        "schema": SCHEMA,
        "config": settings(config),
        "split_digest": identifier(split_digest, 64),
        "fields": sorted(fields, key=lambda row: row["id"]),
        "adapter": adapter(config["architecture"]),
        "base": base,
        "transform": TRANSFORM,
        "optimizer": dict(OPTIMIZER),
        "decoder": DECODER,
        "sampler": sampler,
    }
    validate_plan(plan, digest(plan))
    return plan


def validate_plan(plan: dict, expected_digest: str):
    if type(plan) is not dict or digest(plan) != identifier(expected_digest, 64):
        raise ValueError("The authorized training plan changed")
    config = settings(plan.get("config"))
    if plan.get("sampler") not in SAMPLERS:
        raise ValueError("Unsupported training sampler")
    fixed = {
        "schema": SCHEMA,
        "adapter": adapter(config["architecture"]),
        "transform": TRANSFORM,
        "optimizer": OPTIMIZER,
        "decoder": DECODER,
        "sampler": plan["sampler"],
    }
    if set(plan) != set(fixed) | {"config", "split_digest", "fields", "base"} or any(
        digest(plan[k]) != digest(v) for k, v in fixed.items()
    ):
        raise ValueError("Unsupported training adapter or optimizer")
    identifier(plan["split_digest"], 64)
    if plan["base"] is not None:
        if config["architecture"] == CPSAM:
            raise ValueError("Start each new round from the verified original Cellpose-SAM")
        identifier(plan["base"], 64)
    fields = plan["fields"]
    if type(fields) is not list or not 1 <= len(fields) <= 4096:
        raise ValueError("Choose at most 4096 training and validation fields")
    last = ""
    partitions = {}
    for row in fields:
        if type(row) is not dict or set(row) != FIELD_KEYS:
            raise ValueError("Invalid training field")
        key = identifier(row["id"])
        group = identifier(row["group_key"], 64)
        identifier(row["sha256"], 64)
        if (
            last >= key
            or row["split"] not in ("train", "validation")
            or partitions.setdefault(group, row["split"]) != row["split"]
            or row["reference"] not in ("teacher", "reviewed")
        ):
            raise ValueError("Invalid training partition or reference")
        last = key
        for k, lo, hi in (
            ("width", 8, 65536),
            ("height", 8, 65536),
            ("objects", 0, 1_000_000),
            ("size", 1, 512 * 1024**2),
        ):
            if type(row[k]) is not int or not lo <= row[k] <= hi:
                raise ValueError("Training field exceeds the supported range")
        factor = config["downsample"]
        area = ((row["height"] + factor - 1) // factor) * ((row["width"] + factor - 1) // factor)
        if (
            row["width"] * row["height"] > 64 * 1024**2
            or row["size"] > 8 * area + 4096
            or row["size"] <= 8 * area
            or row["objects"] > area
        ):
            raise ValueError("Training payload disagrees with the expected grid")
    if not any(r["objects"] for r in fields if r["split"] == "train"):
        raise ValueError("Training requires at least one foreground cell")
    return require_budget(config, fields)
