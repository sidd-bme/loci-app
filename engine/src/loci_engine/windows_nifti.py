"""Give SimpleITK's narrow NIfTI file API a short ASCII path on local NTFS."""

import ctypes
import hashlib
import os
import tempfile
import uuid
from contextlib import ExitStack, contextmanager
from pathlib import Path

from .windows_paths import extended_local_path, validate_windows_path

if os.name == "nt":
    from . import windows_files as files


def _parent(stack, path):
    # Validate before any resolution. Walk by handle even when MAX_PATH would
    # prevent a path-based stat of one of the ancestors.
    validate_windows_path(path)
    return files._pin_parent(stack, path, [])


def _compatible(path):
    return str(path).isascii() and len(str(path)) < 248


def _short_directory(path):
    get_short = ctypes.WinDLL("kernel32", use_last_error=True).GetShortPathNameW
    get_short.argtypes = (ctypes.c_wchar_p, ctypes.c_wchar_p, ctypes.c_uint32)
    get_short.restype = ctypes.c_uint32
    buffer = ctypes.create_unicode_buffer(32768)
    size = get_short(str(extended_local_path(path)), buffer, len(buffer))
    if not 0 < size < len(buffer):
        raise OSError("No Windows short path")
    return Path(buffer.value.removeprefix("\\\\?\\"))


@contextmanager
def _scratch(suffix):
    # Request an alias only for the temporary root. Never shorten user names
    # (8.3 aliases may be absent, non-ASCII or lose the compound suffix).
    with ExitStack() as stack:
        root = Path(tempfile.gettempdir())
        name = "loci-" + uuid.uuid4().hex
        leaf = "image" + suffix
        parent = _parent(stack, root / name)
        if not _compatible(root / name / leaf):
            root = _short_directory(root)
            alias = _parent(stack, root / name)
            if not os.path.samestat(os.fstat(parent), os.fstat(alias)):
                raise ValueError("Temporary directory alias mismatch")
        path = root / name / leaf
        if not _compatible(path):
            raise ValueError("No compatible Windows temporary directory")
        folder = files.create_directory(parent, name)
        stack.callback(os.close, folder)
        stack.callback(files._delete_on_close, folder)
        files.check_confidential(folder)
        if not os.path.samestat(os.fstat(folder), path.parent.lstat()):
            raise ValueError("Temporary directory changed")
        stack.callback(path.unlink, missing_ok=True)
        yield path


def _copy_checked(reader, writer):
    """Copy encoded bytes, verifying the destination before use or publication."""
    digest = hashlib.sha256()
    while block := reader.read(1024**2):
        digest.update(block)
        writer.write(block)
    writer.flush()
    writer.seek(0)
    if (
        os.fstat(reader.fileno()).st_size != os.fstat(writer.fileno()).st_size
        or hashlib.file_digest(writer, "sha256").digest() != digest.digest()
    ):
        raise OSError("NIfTI copy verification failed")


@contextmanager
def source(path):
    if not path.anchor:
        path = path.absolute()
    with ExitStack() as stack:
        parent = _parent(stack, path)
        reader = stack.enter_context(os.fdopen(files.open_regular(parent, path.name), "rb"))
        if _compatible(path):
            yield path
            return
        suffix = ".nii.gz" if path.name.lower().endswith(".nii.gz") else ".nii"
        with _scratch(suffix) as temporary:
            with temporary.open("x+b") as writer:
                _copy_checked(reader, writer)
            yield temporary


@contextmanager
def output(path, suffix, *, overwrite):
    if not path.anchor:
        path = path.absolute()
    with ExitStack() as stack:
        parent = _parent(stack, path)
        try:
            files.file_info(parent, path.name)
        except FileNotFoundError:
            pass
        else:
            if not overwrite:
                raise FileExistsError
        # Include the sibling temporary name in the limit. Short, ordinary
        # paths use the existing same-directory writer without a second copy.
        temporary = path.with_name("." + uuid.uuid4().hex + ".tmp" + suffix)
        if _compatible(path) and _compatible(temporary):
            try:
                yield temporary
                # MoveFileEx attempts to reopen the pinned parent for writing.
                # Rename the verified child by handle without releasing the pin.
                files.publish_written_file(parent, temporary.name, path.name, replace=overwrite)
            except BaseException:
                temporary.unlink(missing_ok=True)
                raise
            return
        # Discard the private copy before committing the locked sibling. A
        # failed write, verification, copy or cleanup cancels publication.
        with (
            files.staged_file(parent, path.name, replace=overwrite) as fd,
            _scratch(suffix) as temporary,
        ):
            yield temporary
            with temporary.open("rb") as reader, os.fdopen(fd, "w+b", closefd=False) as writer:
                _copy_checked(reader, writer)
