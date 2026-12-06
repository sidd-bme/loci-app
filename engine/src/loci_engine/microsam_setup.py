"""Local setup for the BioImage.IO diplomatic-bug v3 interactive ViT-B checkpoint."""

from __future__ import annotations

import errno
import hashlib
import io
import os
import stat
import sys
import uuid
from contextlib import contextmanager, suppress
from pathlib import Path

from . import microsam_prompt as model
from .cellpose_backend import MODEL_HOME_ENV, _default_model_home
from .tissue_model_store import CHUNK_BYTES, _directory, _file, _flags, _identity, _write

_STORE = "microsam-vit-b-lm-v3"
_FILENAME = "vit_b.pt"
# Status polling can reuse one verified inode. Inference always reads and hashes its own bytes.
_verified_status_identity = None


def _path(value):
    if not isinstance(value, (str, Path)):
        raise ValueError("Choose a local µSAM checkpoint file.")
    path = Path(value)
    if not path.is_absolute() or ".." in path.parts or not path.name:
        raise ValueError("Choose an absolute local µSAM checkpoint location.")
    # macOS returns both /var and /private/var for native temporary downloads.
    # Normalize only the two system-owned aliases, retaining no-follow checks below them.
    if sys.platform == "darwin" and path.parts[1] in {"tmp", "var"}:
        alias = Path("/", path.parts[1])
        if alias.is_symlink() and alias.resolve() == Path("/private", path.parts[1]):
            path = Path("/private", *path.parts[1:])
    return path


@contextmanager
def _store(*, create=False):
    # Resolve components through directory descriptors, including the configured model home.
    # _default_model_home normally resolves overrides, which would hide symlinks in that path.
    override = os.environ.get(MODEL_HOME_ENV)
    home = _path(Path(override).expanduser() if override else _default_model_home())
    with _directory(Path(home.anchor)) as anchor:
        for name in home.parts[1:]:
            anchor.child(name, create=create, private=False)
        anchor.child(_STORE, create=create)
        anchor.verify()
        yield anchor


@contextmanager
def _setup_io():
    try:
        yield
    except InterruptedError:
        raise
    except OSError as exc:
        if exc.errno == errno.ENOSPC:
            raise ValueError("There is not enough free space for the µSAM checkpoint.") from None
        raise ValueError("Loci could not access the selected or managed µSAM checkpoint.") from None


def _check(cancel_check):
    if cancel_check and cancel_check():
        raise InterruptedError("µSAM checkpoint setup cancelled.")


def _stream(parent, name, *, write=None, cancel_check=None, progress=None):
    """Only pass verified content to the caller. Bound every read, including the final EOF."""
    _check(cancel_check)
    with _file(parent.fd, name, expected_bytes=model.WEIGHTS_BYTES) as (fd, identity):
        digest = hashlib.sha256()
        size = 0
        while size < model.WEIGHTS_BYTES:
            _check(cancel_check)
            chunk = os.read(fd, min(CHUNK_BYTES, model.WEIGHTS_BYTES - size))
            if not chunk:
                break
            digest.update(chunk)
            if write:
                write(chunk)
            size += len(chunk)
            if progress:
                progress(size, model.WEIGHTS_BYTES)
        if (
            size != model.WEIGHTS_BYTES
            or os.read(fd, 1)
            or digest.hexdigest() != model.WEIGHTS_SHA256
        ):
            raise ValueError("Select the exact diplomatic-bug v3 µSAM ViT-B LM checkpoint.")
    parent.verify()
    _check(cancel_check)
    return identity


def _status(model_ready):
    runtime_ready = (
        os.open in os.supports_dir_fd and hasattr(os, "O_NOFOLLOW") and model.runtime_installed()
    )
    return {
        "model_id": model.MODEL_ID,
        "model_ready": model_ready,
        "runtime_ready": runtime_ready,
        "ready": model_ready and runtime_ready,
    }


def status():
    """Path-free installed state. Querying the profile creates no files and does no setup."""
    global _verified_status_identity
    model_ready = False
    with suppress(OSError, ValueError), _store() as store:
        with _file(store.fd, _FILENAME, expected_bytes=model.WEIGHTS_BYTES) as (_, identity):
            key = (identity, model.WEIGHTS_SHA256)
            if key != _verified_status_identity and _stream(store, _FILENAME) != identity:
                raise ValueError("The managed µSAM checkpoint changed during verification.")
        store.verify()
        _verified_status_identity = key
        model_ready = True
    return _status(model_ready)


def require_checkpoint(*, cancel_check=None) -> bytes:
    """Return the verified immutable bytes consumed by the restricted box-prompt runner."""
    with _setup_io(), _store() as store, io.BytesIO() as data:
        _stream(store, _FILENAME, write=data.write, cancel_check=cancel_check)
        return data.getvalue()


def install_checkpoint(path, *, cancel_check=None, progress=None):
    """Stream one explicitly selected file to a private, atomically published managed copy.

    progress(completed_bytes, total_bytes) reports copy progress. Publication follows verification.
    Cancellation is honored through the last check before publication.
    """
    source = _path(path)
    _check(cancel_check)
    with _setup_io(), _directory(source.parent) as selected, _store(create=True) as store:
        # Do not replace links, directories or other non-regular objects at the fixed name.
        try:
            existing = os.stat(_FILENAME, dir_fd=store.fd, follow_symlinks=False)
        except FileNotFoundError:
            pass
        else:
            if not stat.S_ISREG(existing.st_mode):
                raise ValueError("The managed µSAM checkpoint must be a regular file.")
            if os.path.samestat(
                existing, os.stat(source.name, dir_fd=selected.fd, follow_symlinks=False)
            ):
                _stream(selected, source.name, cancel_check=cancel_check, progress=progress)
                store.verify()
                return _status(True)

        temporary = f".microsam-{uuid.uuid4().hex}.part"
        fd = os.open(temporary, _flags(write=True), 0o600, dir_fd=store.fd)
        try:
            _stream(
                selected,
                source.name,
                write=lambda chunk: _write(fd, chunk),
                cancel_check=cancel_check,
                progress=progress,
            )
            os.fsync(fd)
            staged = _identity(os.fstat(fd))
            _stream(store, temporary, cancel_check=cancel_check)
            if staged != _identity(os.stat(temporary, dir_fd=store.fd, follow_symlinks=False)):
                raise ValueError("The staged µSAM checkpoint changed during setup.")
            _check(cancel_check)
            os.replace(temporary, _FILENAME, src_dir_fd=store.fd, dst_dir_fd=store.fd)
            os.fsync(store.fd)
        finally:
            try:
                with suppress(FileNotFoundError):
                    current = os.stat(temporary, dir_fd=store.fd, follow_symlinks=False)
                    if os.path.samestat(os.fstat(fd), current):
                        os.unlink(temporary, dir_fd=store.fd)
            finally:
                os.close(fd)
    return _status(True)
