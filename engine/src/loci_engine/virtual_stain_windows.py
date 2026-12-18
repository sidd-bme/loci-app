"""Handle-relative package publication on fixed local Windows x64 NTFS volumes."""

import ctypes as ct
import hashlib
import msvcrt
import os
import platform
import stat
import uuid
from contextlib import suppress
from ctypes import wintypes as w

from .windows_files import (
    _CREATE,
    _DELETE,
    _NON_DIRECTORY,
    _OPEN,
    _READ,
    _READ_ATTRIBUTES,
    _SHARE_READ,
    _WRITE,
    _delete_on_close,
    _keep,
    _open,
    _pin_parent,
    create_directory,
    rename,
)
from .windows_paths import local_io_path, validate_windows_path


class WindowsBundle:
    def __init__(self, target, inputs, stack, *, prefix=".loci-virtual-stain-"):
        if ct.sizeof(w.HANDLE) != 8 or platform.machine().lower() not in {"amd64", "x86_64"}:
            raise ValueError("The output package requires Windows x64")
        self.target = target
        self.stack = stack
        self.stage = None
        self.registered = False
        self.location = target.with_name(prefix + uuid.uuid4().hex)
        self.owned = {}
        for path in (target, *inputs):
            validate_windows_path(path)
        self.bindings = []
        self.parent = _pin_parent(stack, target, self.bindings)
        for path in inputs:
            parent = _pin_parent(stack, path, self.bindings)
            fd = _open(
                msvcrt.get_osfhandle(parent), path.name, _READ, _SHARE_READ, _OPEN, _NON_DIRECTORY
            )
            _keep(stack, fd)
            self.bindings.append((path, os.fstat(fd)))

    def guard(self):
        for path, pinned in self.bindings:
            current = local_io_path(path).lstat()
            if (
                current.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT
                or not os.path.samestat(pinned, current)
            ):
                raise ValueError("The output package input or destination location changed")
        if self.stage is not None:
            current = local_io_path(self.location).lstat()
            if (
                current.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT
                or not os.path.samestat(os.fstat(self.stage), current)
            ):
                raise ValueError("The output package bundle directory changed")

    def start(self):
        self.guard()
        self.stage = create_directory(self.parent, self.location.name)
        self.stack.callback(os.close, self.stage)
        self.stack.callback(self.rollback)
        self.guard()

    def _child(self, name, access, disposition):
        return _open(
            msvcrt.get_osfhandle(self.stage), name, access, _SHARE_READ, disposition, _NON_DIRECTORY
        )

    def create(self, name):
        fd = self._child(name, _READ | _WRITE, _CREATE)
        self.owned[name] = os.fstat(fd)
        return fd

    def file(self, name):
        return os.fdopen(self.create(name), "w+b")

    def read(self, name):
        return self._child(name, _READ, _OPEN)

    def verify(self, files, check=None):
        self.guard()
        if set(os.listdir(local_io_path(self.location))) != set(files):
            raise ValueError("The output package contains missing or unexpected files")
        for name, record in files.items():
            fd = self._child(name, _READ, _OPEN)
            with os.fdopen(fd, "rb") as stream:
                info = os.fstat(fd)
                digest = hashlib.sha256()
                if info.st_size != record["size_bytes"]:
                    raise ValueError("The size of a package file changed")
                while chunk := stream.read(1024**2):
                    if check:
                        check()
                    digest.update(chunk)
                if (
                    not os.path.samestat(self.owned[name], info)
                    or info.st_nlink != 1
                    or info.st_size != record["size_bytes"]
                    or digest.hexdigest() != record["sha256"]
                ):
                    raise ValueError("The output package artifact identity or checksum changed")

    def publish(self):
        self.guard()
        rename(self.stage, self.target.name)
        self.location = self.target
        self.guard()
        # NTFS directory rename requires closed child handles. Reacquire both
        # read locks before the path-based native reader and hold through commit.
        for name in self.owned:
            fd = self._child(name, _READ, _OPEN)
            _keep(self.stack, fd)
            if not os.path.samestat(self.owned[name], os.fstat(fd)):
                raise ValueError("The output package artifact changed during publication")

    def rollback(self):
        if self.registered:
            return
        for name, created in self.owned.items():
            with suppress(FileNotFoundError):
                # A replacement may be a directory or reparse point which
                # cannot be opened as a regular file. Leave it in place.
                if not os.path.samestat(created, local_io_path(self.location / name).lstat()):
                    continue
                fd = self._child(name, _READ_ATTRIBUTES | _DELETE, _OPEN)
                try:
                    if os.path.samestat(created, os.fstat(fd)):
                        _delete_on_close(fd)
                finally:
                    os.close(fd)
        # NTFS refuses disposition of nonempty directories. An unrelated file
        # introduced concurrently is never recursively removed.
        try:
            _delete_on_close(self.stage)
        except OSError as error:
            if error.winerror != 145:  # ERROR_DIR_NOT_EMPTY
                raise
