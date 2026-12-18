"""Private NTFS storage for guided Linux worker downloads."""

import hashlib
import os
from contextlib import ExitStack, contextmanager

from . import windows_files as files
from .compute_bundle import BundleError
from .compute_download import _chunk, _part, _require
from .windows_paths import local_io_path

_MUTATE = files._READ | files._WRITE | files._DELETE


@contextmanager
def lock(project):
    # The settings root is already held for the entire dispatch. A private
    # empty file serializes downloads across processes. Its handle, not its
    # existence, is the lock, so a crashed worker cannot strand a download.
    parent = project.anchor
    name = ".worker-download.lock"
    try:
        fd = files.open_regular(parent.fd, name, remove=True)
    except FileNotFoundError:
        fd = files._private_create(
            parent.fd, name, files._NON_DIRECTORY, files._READ | files._DELETE
        )
    try:
        files.check_confidential(fd)
        _require(os.fstat(fd).st_size == 0)
        parent.verify()
        yield
        parent.verify()
    finally:
        os.close(fd)


@contextmanager
def inventory(root, selection, *, pending=None, clear=False):
    """Pin the complete, bounded inventory before any write or removal."""
    limits = {}
    for record in selection.records:
        limits[record["name"]] = limits[_part(root, record).name] = record["size"]
    with (
        files.directory(root, create_leaf=pending is not None, private_leaf=True) as folder,
        ExitStack() as stack,
    ):
        files.check_confidential(folder.fd)
        held = {}
        with os.scandir(local_io_path(root)) as entries:
            for entry in entries:
                name = entry.name
                _require(name in limits and name not in held, "Unexpected worker cache entry.")
                before = local_io_path(root / name).lstat()
                if name == pending:
                    fd = files._open_single(folder.fd, name, _MUTATE, files._SHARE_READ)
                else:
                    fd = files.open_regular(folder.fd, name, remove=clear)
                stack.callback(os.close, fd)
                files.check_confidential(fd)
                info = os.fstat(fd)
                _require(os.path.samestat(before, info) and info.st_size <= limits[name])
                held[name] = fd
        for record in selection.records:
            if record["name"] in held:
                _require(_part(root, record).name not in held)
                _require(
                    os.fstat(held[record["name"]]).st_size == record["size"],
                    "A saved worker file changed.",
                )
        folder.verify()
        yield folder, held


def _verified(fd, record):
    os.lseek(fd, 0, os.SEEK_SET)
    with os.fdopen(fd, "rb", closefd=False) as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    files.check_confidential(fd)
    info = os.fstat(fd)
    _require(info.st_nlink == 1 and info.st_size == record["size"])
    return digest == record["sha256"]


def _step(folder, held, selection, index, pending):
    record = selection.records[index]
    name = record["name"]
    if name in held:
        _require(
            _verified(held[name], record),
            "A saved worker file changed. Clear this download and try again.",
        )
        return record["size"]
    with ExitStack() as stack:
        fd = held.get(pending)
        if fd is None:
            fd = files._private_create(folder.fd, pending, files._NON_DIRECTORY, _MUTATE)
            stack.callback(os.close, fd)
            files.check_confidential(fd)
        offset = os.lseek(fd, 0, os.SEEK_END)
        raw = _chunk(selection, record, offset)
        folder.verify()
        files.check_confidential(folder.fd)
        files.check_confidential(fd)
        _require(os.fstat(fd).st_nlink == 1)
        if raw:
            _require(os.write(fd, raw) == len(raw))
        os.fsync(fd)
        info = os.fstat(fd)
        _require(info.st_size == offset + len(raw) and info.st_nlink == 1)
        if info.st_size < record["size"]:
            return info.st_size
        if not _verified(fd, record):
            files._delete_on_close(fd)
            raise BundleError("Worker download checksum mismatch. Retry this file.")
        folder.verify()
        files.rename(fd, name)
        return info.st_size


def update(project, root, selection, operation, index):
    pending = None
    if operation == "worker_download":
        pending = _part(root, selection.records[index]).name
    else:
        try:
            local_io_path(root).lstat()
        except FileNotFoundError:
            return index, {}
    clear = operation == "worker_clear"
    with inventory(root, selection, pending=pending, clear=clear) as (folder, held):
        if not clear:
            sizes = {name: os.fstat(fd).st_size for name, fd in held.items()}
            if pending is not None:
                record = selection.records[index]
                size = _step(folder, held, selection, index, pending)
                if size == record["size"]:
                    sizes.pop(pending, None)
                    sizes[record["name"]] = size
                    index += 1
                else:
                    sizes[pending] = size
            return index, sizes
        original = os.fstat(folder.fd)
        for fd in held.values():
            files._delete_on_close(fd)
    # The directory pin must close before acquiring DELETE access. Remove
    # only the same, now empty directory, never a replacement or its tree.
    fd = files.reopen_owned_directory(project.anchor.fd, root.name, original)
    try:
        files.check_confidential(fd)
        files._delete_on_close(fd)
    finally:
        os.close(fd)
    return index, {}
