"""Metadata-only Windows inventory access on fixed local NTFS."""

import msvcrt
import os
import stat
from contextlib import ExitStack, contextmanager

from .virtual_stain_bundle import validate_windows_path
from .virtual_stain_windows import (
    _DIRECTORY,
    _NON_DIRECTORY,
    _OPEN,
    _READ,
    _READ_ATTRIBUTES,
    _SHARE_ALL,
    _SHARE_READ,
    _TRAVERSE,
    _keep,
    _open,
    _root,
)


def _plain(info):
    return (
        not info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT
        and (stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode))
        and info.st_ino != 0
    )


class WindowsStorageDirectory:
    def __init__(self, path, descriptor):
        self.path = path
        self.descriptor = descriptor

    def info(self):
        return os.fstat(self.descriptor)

    def entries(self):
        # Every ancestor including this directory is held without write/delete
        # sharing. Children can be listed while that directory stays pinned.
        return os.scandir(self.path)

    def entry_info(self, entry):
        path = self.path / entry.name
        validate_windows_path(path)
        # Directory listing supplies names only. Read IDs, kind and size from
        # an open-reparse-point handle relative to the pinned parent.
        fd = self._open_child(entry.name, None, _READ_ATTRIBUTES, _SHARE_ALL)
        try:
            opened = os.fstat(fd)
            if not _plain(opened):
                raise ValueError("Inventory file changed during inspection")
            return opened
        finally:
            os.close(fd)

    def _open_child(self, name, kind, access, share):
        return _open(msvcrt.get_osfhandle(self.descriptor), name, access, share, _OPEN, kind)

    @contextmanager
    def child(self, entry):
        fd = self._open_child(entry.name, _DIRECTORY, _TRAVERSE | _READ_ATTRIBUTES, _SHARE_READ)
        try:
            child = WindowsStorageDirectory(self.path / entry.name, fd)
            current = child.path.lstat()
            if not _plain(current) or not os.path.samestat(current, child.info()):
                raise ValueError("Inventory directory changed during inspection")
            yield child
        finally:
            os.close(fd)

    def database_info(self, name):
        try:
            fd = self._open_child(name, _NON_DIRECTORY, _READ_ATTRIBUTES, _SHARE_ALL)
        except ValueError:
            raise ValueError("Study database or journal is linked or unavailable") from None
        try:
            return os.fstat(fd)
        finally:
            os.close(fd)

    @contextmanager
    def hold_database(self, names):
        # SQLite is opened by filename. Keep the main database and present
        # sidecars from being swapped or opened for write during the read.
        # Do not wait on sharing violations from an active writer.
        with ExitStack() as stack:
            for index, name in enumerate(names):
                try:
                    fd = self._open_child(name, _NON_DIRECTORY, _READ, _SHARE_READ)
                except FileNotFoundError:
                    if index == 0:
                        raise ValueError("Study database is missing") from None
                    continue
                except ValueError:
                    raise ValueError("Study database or journal is linked or unavailable") from None
                _keep(stack, fd)
                if not os.path.samestat(self.database_info(name), os.fstat(fd)):
                    raise ValueError("Study database changed before inspection")
            yield


@contextmanager
def windows_study_directory(path):
    validate_windows_path(path)
    with ExitStack() as stack:
        try:
            descriptor = _root(stack, path)
        except ValueError:
            raise ValueError("Study storage requires a fixed local NTFS volume") from None
        root_info = os.fstat(descriptor)
        # Use a relative native open for every component. Resolving the path
        # first would erase junctions that must be rejected.
        for name in path.parts[1:]:
            try:
                child = _open(
                    msvcrt.get_osfhandle(descriptor),
                    name,
                    _TRAVERSE | _READ_ATTRIBUTES,
                    _SHARE_READ,
                    _OPEN,
                    _DIRECTORY,
                )
            except ValueError:
                raise ValueError("Study directory is linked or unavailable") from None
            descriptor = _keep(stack, child)
            if os.fstat(descriptor).st_dev != root_info.st_dev:
                raise ValueError("Study directory leaves its local NTFS volume")
        yield WindowsStorageDirectory(path, descriptor)
