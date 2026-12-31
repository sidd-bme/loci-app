"""Stream file bytes with the stable descriptor checks used by research artifacts."""

from __future__ import annotations

import hashlib
import os
import stat
from collections.abc import Callable
from pathlib import Path
from typing import Any

from .windows_paths import local_io_path


def identity(st):
    return st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns


def signature(path, limit):
    if os.name == "nt":
        from .windows_paths import extended_local_path

        path = extended_local_path(path)
    st = path.lstat()
    if (
        not path.is_absolute()
        or not stat.S_ISREG(st.st_mode)
        or (
            os.name == "nt"
            and (st.st_nlink != 1 or st.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT)
        )
        or path.resolve(strict=True) != path
        or not 0 < st.st_size <= limit
    ):
        raise ValueError("Choose a plain local input within the supported size budget")
    return identity(st)


def open_input(stack, path, limit):
    sig = signature(path, limit)
    if os.name == "nt":
        from .windows_files import directory, open_regular

        parent = stack.enter_context(directory(path.parent))
        fd = open_regular(parent.fd, path.name)
    else:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    stream = stack.enter_context(os.fdopen(fd, "rb"))
    held = identity(os.fstat(fd))
    # The CRT and pathname can expose different Windows ctime semantics.
    # Compare both path observations exactly with the file pinned throughout.
    if (held[:4] != sig[:4] or signature(path, limit) != sig) if os.name == "nt" else held != sig:
        raise ValueError("Input changed during opening")
    return stream, sig


def _sha256_stream(stream: Any, check: Callable[[], None] | None = None) -> tuple[str, int]:
    digest = hashlib.sha256()
    size = 0
    while chunk := stream.read(1024 * 1024):
        if check is not None:
            check()
        digest.update(chunk)
        size += len(chunk)
    return digest.hexdigest(), size


def sha256_rewound_stream(stream: Any) -> str:
    """Flush, hash a seekable binary stream from offset 0, and restore EOF position."""
    stream.flush()
    stream.seek(0)
    digest, _ = _sha256_stream(stream)
    stream.seek(0, os.SEEK_END)
    return digest


def _sha256_file_stable(
    path: Path, *, reject_symlink: bool, check: Callable[[], None] | None = None
) -> tuple[str, int]:
    path = local_io_path(path)
    before = path.lstat()
    if reject_symlink and stat.S_ISLNK(before.st_mode):
        raise ValueError(f"'{path.name}' must be a regular file, not a symbolic link")
    if not stat.S_ISREG(before.st_mode):
        raise ValueError(f"'{path.name}' must be a regular file")
    flags = os.O_RDONLY | getattr(os, "O_CLOEXEC", 0)
    if reject_symlink:
        flags |= getattr(os, "O_NOFOLLOW", 0)
    descriptor = os.open(path, flags)
    try:
        opened = os.fstat(descriptor)
        if (opened.st_dev, opened.st_ino) != (before.st_dev, before.st_ino):
            raise RuntimeError(f"'{path.name}' changed before it could be verified")
        with os.fdopen(descriptor, "rb", closefd=False) as stream:
            digest, size = _sha256_stream(stream, check=check)
    finally:
        os.close(descriptor)
    after = path.lstat()
    if (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns) != (
        before.st_dev,
        before.st_ino,
        before.st_size,
        before.st_mtime_ns,
    ):
        raise RuntimeError(f"'{path.name}' changed while it was being verified")
    return digest, size
