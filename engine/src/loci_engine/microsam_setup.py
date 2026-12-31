"""Local setup for BioImage.IO v3 interactive µSAM checkpoints."""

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
from . import microsam_variants as variants
from .cellpose_backend import MODEL_HOME_ENV, _default_model_home
from .microsam_variants import DEFAULT_MODEL_ID, Variant
from .tissue_model_store import (
    CHUNK_BYTES,
    _directory,
    _file,
    _flags,
    _identity,
    _regular_info,
    _write,
)

_DEFAULT_VARIANT = variants.variant(DEFAULT_MODEL_ID)
_STORE = _DEFAULT_VARIANT.store
_FILENAME = _DEFAULT_VARIANT.filename
# Status polling can reuse one verified inode per variant. Inference always reads and hashes bytes.
_verified_status_identities: dict[str, tuple[object, ...]] = {}


def _checkpoint_error(spec: Variant) -> str:
    backbone = spec.architecture.removeprefix("vit_").upper()
    modality = "EM organelles" if spec.is_em else "LM"
    return f"Select the exact {spec.repository} v3 µSAM ViT-{backbone} {modality} checkpoint."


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
def _store(spec: Variant, *, create=False):
    # Resolve components through directory descriptors, including the configured model home.
    # _default_model_home normally resolves overrides, which would hide symlinks in that path.
    override = os.environ.get(MODEL_HOME_ENV)
    home = _path(Path(override).expanduser() if override else _default_model_home())
    with _directory(Path(home.anchor)) as anchor:
        for name in home.parts[1:]:
            anchor.child(name, create=create, private=False)
        anchor.child(spec.store, create=create)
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


def _stream(
    parent,
    name,
    *,
    spec: Variant | None = None,
    write=None,
    cancel_check=None,
    progress=None,
):
    """Only pass verified content to the caller. Bound every read, including the final EOF."""
    spec = variants.variant(DEFAULT_MODEL_ID) if spec is None else spec
    _check(cancel_check)
    with _file(parent.fd, name, expected_bytes=spec.weights_bytes) as (fd, identity):
        digest = hashlib.sha256()
        size = 0
        while size < spec.weights_bytes:
            _check(cancel_check)
            chunk = os.read(fd, min(CHUNK_BYTES, spec.weights_bytes - size))
            if not chunk:
                break
            digest.update(chunk)
            if write:
                write(chunk)
            size += len(chunk)
            if progress:
                progress(size, spec.weights_bytes)
        if (
            size != spec.weights_bytes
            or os.read(fd, 1)
            or digest.hexdigest() != spec.weights_sha256
        ):
            raise ValueError(_checkpoint_error(spec))
    parent.verify()
    _check(cancel_check)
    return identity


def _status(spec: Variant, model_ready: bool):
    runtime_ready = (
        os.name == "nt" or (os.open in os.supports_dir_fd and hasattr(os, "O_NOFOLLOW"))
    ) and model.runtime_installed()
    return {
        "model_id": spec.model_id,
        "model_ready": model_ready,
        "runtime_ready": runtime_ready,
        "ready": model_ready and runtime_ready,
    }


def status(*, model_id: str = DEFAULT_MODEL_ID):
    """Path-free installed state. Querying the profile creates no files and does no setup."""
    spec = variants.variant(model_id)
    model_ready = False
    with suppress(OSError, ValueError), _store(spec) as store:
        with _file(store.fd, spec.filename, expected_bytes=spec.weights_bytes) as (_, identity):
            key = (
                spec.model_id,
                spec.store,
                spec.filename,
                _identity(os.fstat(store.fd)),
                identity,
                spec.weights_bytes,
                spec.weights_sha256,
            )
            if (
                _verified_status_identities.get(spec.model_id) != key
                and _stream(store, spec.filename, spec=spec) != identity
            ):
                raise ValueError("The managed µSAM checkpoint changed during verification.")
        store.verify()
        _verified_status_identities[spec.model_id] = key
        model_ready = True
    if not model_ready:
        _verified_status_identities.pop(spec.model_id, None)
    return _status(spec, model_ready)


def require_checkpoint(*, model_id: str = DEFAULT_MODEL_ID, cancel_check=None) -> bytes:
    """Return the verified immutable bytes consumed by the restricted box-prompt runner."""
    spec = variants.variant(model_id)
    _check(cancel_check)
    with _setup_io(), _store(spec) as store, io.BytesIO() as data:
        _stream(store, spec.filename, spec=spec, write=data.write, cancel_check=cancel_check)
        return data.getvalue()


def verify_checkpoint(*, model_id: str, cancel_check=None) -> None:
    """Verify the full pinned file without buffering bytes when reusing a study embedding."""
    spec = variants.variant(model_id)
    _check(cancel_check)
    with _setup_io(), _store(spec) as store:
        _stream(store, spec.filename, spec=spec, cancel_check=cancel_check)


def install_checkpoint(path, *, model_id: str = DEFAULT_MODEL_ID, cancel_check=None, progress=None):
    """Stream one explicitly selected file to a private, atomically published managed copy.

    progress(completed_bytes, total_bytes) reports copy progress. Publication follows verification.
    Cancellation is honored through the last check before publication.
    """
    spec = variants.variant(model_id)
    source = _path(path)
    _check(cancel_check)
    with _setup_io(), _directory(source.parent) as selected:
        # Fail closed on non-regular files, wrong byte length or wrong digest before creating store.
        _stream(selected, source.name, spec=spec, cancel_check=cancel_check)
        with _store(spec, create=True) as store:
            # Do not replace links, directories or other non-regular objects at the fixed name.
            try:
                existing = _regular_info(store.fd, spec.filename)
            except FileNotFoundError:
                pass
            else:
                if not stat.S_ISREG(existing.st_mode):
                    raise ValueError("The managed µSAM checkpoint must be a regular file.")
                if os.path.samestat(existing, _regular_info(selected.fd, source.name)):
                    _stream(
                        selected,
                        source.name,
                        spec=spec,
                        cancel_check=cancel_check,
                        progress=progress,
                    )
                    store.verify()
                    _verified_status_identities.pop(spec.model_id, None)
                    return _status(spec, True)

            if os.name == "nt":
                from .windows_files import staged_file

                def guard():
                    store.verify()
                    _check(cancel_check)

                with staged_file(
                    store.fd,
                    spec.filename,
                    replace=True,
                    check=guard,
                    expected=(spec.weights_bytes, spec.weights_sha256),
                ) as fd:
                    _stream(
                        selected,
                        source.name,
                        spec=spec,
                        write=lambda chunk: _write(fd, chunk),
                        cancel_check=cancel_check,
                        progress=progress,
                    )
                _verified_status_identities.pop(spec.model_id, None)
                return _status(spec, True)
            temporary = f".microsam-{uuid.uuid4().hex}.part"
            fd = os.open(temporary, _flags(write=True), 0o600, dir_fd=store.fd)
            try:
                _stream(
                    selected,
                    source.name,
                    spec=spec,
                    write=lambda chunk: _write(fd, chunk),
                    cancel_check=cancel_check,
                    progress=progress,
                )
                os.fsync(fd)
                staged = _identity(os.fstat(fd))
                _stream(store, temporary, spec=spec, cancel_check=cancel_check)
                if staged != _identity(os.stat(temporary, dir_fd=store.fd, follow_symlinks=False)):
                    raise ValueError("The staged µSAM checkpoint changed during setup.")
                _check(cancel_check)
                os.replace(temporary, spec.filename, src_dir_fd=store.fd, dst_dir_fd=store.fd)
                os.fsync(store.fd)
                _verified_status_identities.pop(spec.model_id, None)
            finally:
                try:
                    with suppress(FileNotFoundError):
                        current = os.stat(temporary, dir_fd=store.fd, follow_symlinks=False)
                        if os.path.samestat(os.fstat(fd), current):
                            os.unlink(temporary, dir_fd=store.fd)
                finally:
                    os.close(fd)
    return _status(spec, True)
