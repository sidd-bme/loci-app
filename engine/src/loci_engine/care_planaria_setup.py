"""Offline import of the original CSBDeep Planaria ZIP for a single local profile."""

import hashlib
import os
import stat
import sys
import tempfile
import uuid
from contextlib import ExitStack, contextmanager, suppress
from pathlib import Path

from . import care_planaria_spec as spec
from . import runtime_windows
from . import tapenade_backend as shared
from .cellpose_backend import MODEL_HOME_ENV, _default_model_home
from .tissue_model_store import (
    CHUNK_BYTES,
    _directory,
    _file,
    _flags,
    _identity,
    _path,
    _regular_info,
    _write,
)

_NAMESPACE = "care-planaria-csbdeep-v1"
_FILENAME = "model-planaria.zip"


class _WrongDigest(ValueError):
    pass


def _local_path(value):
    path = _path(value)
    if not path.name or path.anchor == "//":
        raise ValueError("Choose an absolute local CARE checkpoint location.")
    # Native macOS file pickers can return the system /tmp and /var aliases.
    if sys.platform == "darwin" and path.parts[1] in {"tmp", "var"}:
        alias = Path("/", path.parts[1])
        if alias.is_symlink() and alias.resolve() == Path("/private", path.parts[1]):
            return Path("/private", *path.parts[1:])
    return path


def _check(check):
    if check is not None and check():
        raise InterruptedError("CARE checkpoint setup cancelled.")


def _model_home():
    override = os.environ.get(MODEL_HOME_ENV)
    # Read the override before the default helper resolves any mutable symlinks.
    return _local_path(Path(override).expanduser() if override else _default_model_home())


@contextmanager
def _store(*, create=False):
    home = _model_home()
    with _directory(Path(home.anchor)) as anchor:
        for i, part in enumerate(home.parts[1:], 1):
            anchor.child(part, create=create, private=(i == len(home.parts) - 1))
        anchor.child(_NAMESPACE, create=create)
        anchor.verify()
        yield anchor


def _read_archive(parent, name, check=None, progress=None):
    _check(check)
    with _file(parent.fd, name, expected_bytes=spec.ARCHIVE_SIZE) as (fd, _):
        chunks = bytearray()
        while len(chunks) < spec.ARCHIVE_SIZE:
            block = os.read(fd, min(CHUNK_BYTES, spec.ARCHIVE_SIZE - len(chunks)))
            if not block:
                break
            chunks.extend(block)
            if progress is not None:
                progress(len(chunks), spec.ARCHIVE_SIZE)
            _check(check)
        if len(chunks) != spec.ARCHIVE_SIZE or os.read(fd, 1):
            raise ValueError("Incomplete CARE checkpoint ZIP.")
        data = bytes(chunks)
        if hashlib.sha256(data).hexdigest() != spec.ARCHIVE_SHA256:
            raise _WrongDigest(
                "Choose the original CSBDeep Planaria model ZIP with its exact SHA-256."
            )
    parent.verify()
    return data


def _runtime():
    # The existing StarDist installer owns this registration. Its interpreter
    # and importable bytes are reverified by the numerical runner before use.
    with _directory(_model_home(), private_leaf=True) as home:
        home.child(shared._store().name)
        directory = shared._registered()
        home.verify()
    with _directory(directory):
        if runtime_windows.present(directory):
            return directory
    raise ValueError("Choose or install the verified shared StarDist CPU runtime.")


def _status(model_ready):
    supported = shared.supported()
    runtime_ready = False
    if supported:
        with suppress(OSError, ValueError):
            _runtime()
            runtime_ready = True
    return {
        "model_id": spec.MODEL_ID,
        "platform_supported": supported,
        "runtime_ready": runtime_ready,
        "model_ready": model_ready,
        "ready": model_ready and runtime_ready,
    }


def status():
    """Hash the model and check for a registered, present shared runtime."""
    model_ready = False
    with suppress(OSError, ValueError), _store() as store:
        _read_archive(store, _FILENAME)
        model_ready = True
    return _status(model_ready)


def _existing(store):
    try:
        info = _regular_info(store.fd, _FILENAME)
    except FileNotFoundError:
        return None
    if not stat.S_ISREG(info.st_mode):
        raise ValueError("The managed CARE checkpoint must be a regular file.")
    return info


def _publish(store, data, check):
    if os.name == "nt":
        from .windows_files import staged_file

        def guard():
            store.verify()
            _check(check)

        with staged_file(
            store.fd,
            _FILENAME,
            replace=True,
            check=guard,
            expected=(spec.ARCHIVE_SIZE, spec.ARCHIVE_SHA256),
        ) as fd:
            _write(fd, data)
        return
    name = f".care-{uuid.uuid4().hex}.part"
    fd = os.open(name, _flags(write=True), 0o600, dir_fd=store.fd)
    try:
        _write(fd, data)
        os.fsync(fd)
        staged = _identity(os.fstat(fd))
        _read_archive(store, name, check)
        _check(check)
        store.verify()
        _existing(store)
        if staged != _identity(os.stat(name, dir_fd=store.fd, follow_symlinks=False)):
            raise ValueError("The staged CARE checkpoint was replaced.")
        os.replace(name, _FILENAME, src_dir_fd=store.fd, dst_dir_fd=store.fd)
        os.fsync(store.fd)
    finally:
        try:
            with suppress(FileNotFoundError):
                current = os.stat(name, dir_fd=store.fd, follow_symlinks=False)
                if os.path.samestat(os.fstat(fd), current):
                    os.unlink(name, dir_fd=store.fd)
        finally:
            os.close(fd)


def install_model(path, *, cancel_check=None, progress=None):
    """Verify a selected local ZIP and atomically install it. Progress receives bytes and total."""
    _check(cancel_check)
    source = _local_path(path)
    try:
        with _directory(source.parent) as selected:
            data = _read_archive(selected, source.name, cancel_check, progress)
        with _store(create=True) as store:
            present = _existing(store)
            if present is not None and present.st_size == spec.ARCHIVE_SIZE:
                try:
                    _read_archive(store, _FILENAME, cancel_check)
                except _WrongDigest:
                    pass  # Repair a damaged regular checkpoint from the verified source.
                else:
                    return _status(True)
            _publish(store, data, cancel_check)
    except InterruptedError:
        raise
    except OSError:
        raise ValueError("CARE could not import the selected local model ZIP.") from None
    return _status(True)


@contextmanager
def installed_inputs(*, cancel_check=None):
    """Yield private (archive, registered_runtime) paths for run_care_planaria_region only.

    Hold a snapshot of verified bytes for the whole call, even if the managed
    file is replaced. The runner independently hashes its actual ZIP and runtime.
    Use these paths within the context; never serialize them to the renderer.
    """
    with ExitStack() as cleanup:
        try:
            _check(cancel_check)
            if not shared.supported():
                raise ValueError(
                    "The shared CARE CPU runtime needs Apple silicon macOS or Windows x64."
                )
            runtime = _runtime()
            with _store() as store:
                data = _read_archive(store, _FILENAME, cancel_check)
            scratch = cleanup.enter_context(tempfile.TemporaryDirectory(prefix="loci-care-input-"))
            archive = Path(scratch) / _FILENAME
            archive.write_bytes(data)
            _check(cancel_check)
        except InterruptedError:
            raise
        except OSError:
            raise ValueError(
                "Install the local CARE model ZIP and shared StarDist CPU runtime."
            ) from None
        yield archive, runtime
