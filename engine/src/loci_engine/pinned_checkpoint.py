"""Anchor, verify, and atomically install a code-owned numerical model artifact."""

from __future__ import annotations

import hashlib
import io
import os
import stat
import sys
import uuid
from contextlib import contextmanager, suppress
from dataclasses import dataclass, field
from pathlib import Path

from .cellpose_backend import MODEL_HOME_ENV, _default_model_home
from .tissue_model_store import CHUNK_BYTES, _directory, _file, _flags, _identity, _path, _write


def _local_path(value):
    path = _path(value)
    # Native macOS pickers and temporary files use the system /var and /tmp aliases.
    if sys.platform == "darwin" and path.parts[1] in {"tmp", "var"}:
        alias = Path("/", path.parts[1])
        if alias.is_symlink() and alias.resolve() == Path("/private", path.parts[1]):
            return Path("/private", *path.parts[1:])
    return path


def _check(callback):
    if callback is not None and callback():
        raise InterruptedError("Checkpoint operation cancelled")


@dataclass
class PinnedCheckpoint:
    """Fixed application-owned location. Status never creates files or loads model code."""

    namespace: str
    filename: str
    size: int
    sha256: str
    _verified: tuple | None = field(default=None, init=False, repr=False, compare=False)

    @contextmanager
    def _store(self, *, create=False):
        override = os.environ.get(MODEL_HOME_ENV)
        home = _local_path(Path(override).expanduser() if override else _default_model_home())
        with _directory(Path(home.anchor)) as anchor:
            for component in home.parts[1:]:
                anchor.child(component, create=create, private=False)
            anchor.child(self.namespace, create=create)
            anchor.verify()
            yield anchor

    def _stream(self, parent, name, *, write=None, cancel_check=None, progress=None):
        _check(cancel_check)
        with _file(parent.fd, name, expected_bytes=self.size) as (descriptor, identity):
            digest = hashlib.sha256()
            count = 0
            while count < self.size:
                _check(cancel_check)
                chunk = os.read(descriptor, min(CHUNK_BYTES, self.size - count))
                if not chunk:
                    break
                digest.update(chunk)
                if write is not None:
                    write(chunk)
                count += len(chunk)
                if progress is not None:
                    progress(count, self.size)
            if count != self.size or os.read(descriptor, 1) or digest.hexdigest() != self.sha256:
                raise ValueError("The checkpoint differs from the exact published model")
        parent.verify()
        _check(cancel_check)
        return identity

    def ready(self):
        with suppress(OSError, ValueError), self._store() as store:
            with _file(store.fd, self.filename, expected_bytes=self.size) as (_, identity):
                # Windows creation time is not a change counter. Two same-size
                # writes can also share a last-write time on a fast local drive.
                if (os.name == "nt" or identity != self._verified) and (
                    self._stream(store, self.filename) != identity
                ):
                    raise ValueError("The managed model changed during verification")
            store.verify()
            self._verified = identity
            return True
        return False

    def read(self, *, cancel_check=None):
        try:
            with self._store() as store, io.BytesIO() as content:
                self._stream(store, self.filename, write=content.write, cancel_check=cancel_check)
                return content.getvalue()
        except FileNotFoundError:
            raise ValueError("Install the verified checkpoint for this model first") from None

    def install(self, path, *, cancel_check=None, progress=None):
        source = _local_path(path)
        _check(cancel_check)
        with _directory(source.parent) as selected, self._store(create=True) as store:
            if os.name == "nt":
                from .windows_files import staged_file

                def guard():
                    store.verify()
                    _check(cancel_check)

                with staged_file(
                    store.fd,
                    self.filename,
                    replace=True,
                    check=guard,
                    expected=(self.size, self.sha256),
                ) as descriptor:
                    self._stream(
                        selected,
                        source.name,
                        write=lambda data: _write(descriptor, data),
                        cancel_check=cancel_check,
                        progress=progress,
                    )
                self._verified = None
                return
            temporary = ".install-" + uuid.uuid4().hex
            descriptor = os.open(temporary, _flags(write=True), 0o600, dir_fd=store.fd)
            try:
                self._stream(
                    selected,
                    source.name,
                    write=lambda data: _write(descriptor, data),
                    cancel_check=cancel_check,
                    progress=progress,
                )
                os.fsync(descriptor)
                staged = self._stream(store, temporary, cancel_check=cancel_check)
                if _identity(os.fstat(descriptor)) != staged:
                    raise ValueError("The staged checkpoint changed during installation")
                _check(cancel_check)
                # Replace a damaged regular managed file after fully checking its replacement.
                # A symlink or directory at the managed name is never a valid installation.
                try:
                    existing = os.stat(self.filename, dir_fd=store.fd, follow_symlinks=False)
                except FileNotFoundError:
                    pass
                else:
                    if not stat.S_ISREG(existing.st_mode):
                        raise ValueError("The managed checkpoint must be a regular file")
                    source_entry = os.stat(source.name, dir_fd=selected.fd, follow_symlinks=False)
                    if os.path.samestat(existing, source_entry):
                        self._stream(store, self.filename, cancel_check=cancel_check)
                        return
                if _identity(os.stat(temporary, dir_fd=store.fd, follow_symlinks=False)) != staged:
                    raise ValueError("The staged checkpoint changed before publication")
                store.verify()
                _check(cancel_check)
                os.replace(temporary, self.filename, src_dir_fd=store.fd, dst_dir_fd=store.fd)
                os.fsync(store.fd)
            finally:
                try:
                    with suppress(FileNotFoundError):
                        if os.path.samestat(
                            os.fstat(descriptor),
                            os.stat(temporary, dir_fd=store.fd, follow_symlinks=False),
                        ):
                            os.unlink(temporary, dir_fd=store.fd)
                finally:
                    os.close(descriptor)
