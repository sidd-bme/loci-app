"""Read one fixed, approved Cellpose-SAM base entirely as little-endian floats.

There is no general PyTorch loader here. The pinned April 2025 checkpoint stores
348 uncompressed, aligned tensors in lexical order of their storage IDs. The
fixed layout below is checked against the original upstream loader in the
opt-in parity test. Header and trailer bytes are opaque and only enter the
whole-file digest. Never dispatch a pickle opcode or extract an archive member.
"""

from __future__ import annotations

import hashlib
import os
import stat
from pathlib import Path

import numpy as np

from .cellpose_backend import CELLPOSE_SAM_WEBSITE_SPEC as ORIGINAL
from .cellpose_backend import managed_model_path
from .training_tensors import _anchored_parent, _file_identity

ARCHITECTURE = "cpsam_neck"
ADAPTER = "loci.cells-cpsam-neck/v1"
FIRST_TENSOR = 57088
TENSOR_GAP = 128
TENSOR_COUNT = 348
TILE = 256
LAYER_COUNT = 24
LAYERS = "encoder.neck+instance-head"
FROZEN = "encoder.patch_embed+encoder.pos_embed+encoder.blocks[0:24]"
NECK = {
    "encoder.neck.0.weight": (256, 1024, 1, 1),
    "encoder.neck.1.weight": (256,),
    "encoder.neck.1.bias": (256,),
    "encoder.neck.2.weight": (256, 256, 3, 3),
    "encoder.neck.3.weight": (256,),
    "encoder.neck.3.bias": (256,),
}
TRAINABLE = {
    **NECK,
    "out.weight": (256, 256, 1, 1),
    "out.bias": (256,),
}


def _storage():
    yield "W2", (192, 3, 8, 8)
    # These two storage blocks contain the full tensors behind stride-two views.
    yield "encoder.pos_embed", (1, 64, 64, 1024)
    yield "encoder.patch_embed.proj.weight", (1024, 3, 16, 16)
    yield "encoder.patch_embed.proj.bias", (1024,)
    for i in range(LAYER_COUNT):
        prefix = f"encoder.blocks.{i}."
        rel = 127 if i % 6 == 5 else 27
        yield prefix + "norm1.weight", (1024,)
        yield prefix + "norm1.bias", (1024,)
        yield prefix + "attn.rel_pos_h", (rel, 64)
        yield prefix + "attn.rel_pos_w", (rel, 64)
        for module, out_ch, in_ch in (
            ("attn.qkv", 3072, 1024),
            ("attn.proj", 1024, 1024),
            ("norm2", 1024, None),
            ("mlp.lin1", 4096, 1024),
            ("mlp.lin2", 1024, 4096),
        ):
            yield prefix + module + ".weight", ((out_ch, in_ch) if in_ch else (out_ch,))
            yield prefix + module + ".bias", (out_ch,)
    yield from NECK.items()
    yield "out.weight", (192, 256, 1, 1)
    yield "out.bias", (192,)


def _logical(name, block):
    if name == "encoder.pos_embed":
        return block[:, ::2, ::2, :].copy()
    if name == "encoder.patch_embed.proj.weight":
        return block[:, :, ::2, ::2].copy()
    return block


def _read(stream, *, check, verify_only):
    digest = hashlib.sha256()

    def fill(buf):
        data = memoryview(buf).cast("B")
        while data:
            if check:
                check()
            n = stream.readinto(data[: 4 * 1024**2])
            if not n:
                raise ValueError("Incomplete original Cellpose-SAM checkpoint")
            digest.update(data[:n])
            data = data[n:]

    tensors = {}
    if verify_only:
        remaining = ORIGINAL.size_bytes
        buf = bytearray(4 * 1024**2)
        while remaining:
            n = min(remaining, len(buf))
            fill(memoryview(buf)[:n])
            remaining -= n
    else:
        storage = list(_storage())
        fill(bytearray(FIRST_TENSOR))
        for i, index in enumerate(sorted(range(TENSOR_COUNT), key=str)):
            if i:
                fill(bytearray(TENSOR_GAP))
            name, shape = storage[index]
            block = np.empty(shape, dtype="<f4")
            fill(block)
            tensors[name] = _logical(name, block).astype(np.float32, copy=False)
        trailer = ORIGINAL.size_bytes - stream.tell()
        if not 0 < trailer < 64 * 1024:
            raise ValueError("Unexpected original Cellpose-SAM tensor layout")
        fill(bytearray(trailer))
    if stream.read(1) or digest.hexdigest() != ORIGINAL.sha256:
        raise ValueError("The original Cellpose-SAM checkpoint failed SHA-256 verification")
    return tensors


def remote_checkpoint() -> Path:
    """Resolve the cluster's user-home mount, never the supplied model tree."""
    home = Path.home().resolve(strict=True)
    if not home.is_dir() or (hasattr(os, "geteuid") and home.stat().st_uid != os.geteuid()):
        raise ValueError("A private home directory is required on this worker")
    # The descriptor walk in original() must still verify .cellpose, models
    # and the file. A scheduler may expose the home mount through /home.
    return home / ".cellpose" / "models" / "cpsam"


def original(*, path: Path | None = None, check=None, verify_only=False):
    """`path` is reserved for a trusted worker staging location, never an RPC argument."""
    path = managed_model_path(ORIGINAL.profile_id) if path is None else path
    flags = (
        os.O_RDONLY
        | getattr(os, "O_BINARY", 0)
        | getattr(os, "O_NOFOLLOW", 0)
        | getattr(os, "O_NONBLOCK", 0)
    )
    try:
        if os.name == "nt":
            from .training_tensors import _validate_path, _windows_input

            with _windows_input(_validate_path(path)) as (fd, size, verify):
                if size != ORIGINAL.size_bytes:
                    raise ValueError("Install the original Cellpose-SAM checkpoint in Model Zoo")
                with os.fdopen(fd, "rb", closefd=False) as stream:
                    tensors = _read(stream, check=check, verify_only=verify_only)
                verify()
                return tensors
        with _anchored_parent(path) as (anchor, name):
            parent = anchor.fd if anchor else None
            target = name if anchor else path
            info = os.stat(target, dir_fd=parent, follow_symlinks=False)
            if (
                not stat.S_ISREG(info.st_mode)
                or info.st_nlink != 1
                or info.st_size != ORIGINAL.size_bytes
            ):
                raise ValueError("Install the original Cellpose-SAM checkpoint in Model Zoo")
            before = _file_identity(info)
            with os.fdopen(os.open(target, flags, dir_fd=parent), "rb") as stream:
                opened = os.fstat(stream.fileno())
                if _file_identity(opened, cross_view=True) != _file_identity(info, cross_view=True):
                    raise ValueError("Original Cellpose-SAM checkpoint was replaced")
                tensors = _read(stream, check=check, verify_only=verify_only)
                if anchor:
                    anchor.verify()
                if _file_identity(opened) != _file_identity(
                    os.fstat(stream.fileno())
                ) or before != _file_identity(
                    os.stat(target, dir_fd=parent, follow_symlinks=False)
                ):
                    raise ValueError("Original Cellpose-SAM checkpoint changed during verification")
            return tensors
    except InterruptedError:
        raise
    except OSError as exc:
        raise ValueError(
            "Install and verify the original Cellpose-SAM checkpoint in Model Zoo"
        ) from exc


def original_status(*, check=None):
    """Verify the managed bytes only. Never authorize a later run from this result."""
    from .training_config import pretrained_contract

    try:
        original(check=check, verify_only=True)
    except InterruptedError:
        raise
    except (OSError, ValueError) as exc:
        # The pinned descriptor walk distinguishes absence without following
        # a failed path a second time or disclosing filesystem details.
        state = "missing" if isinstance(exc.__cause__ or exc, FileNotFoundError) else "invalid"
    else:
        state = "verified"
    return {"profile": pretrained_contract(), "state": state}
