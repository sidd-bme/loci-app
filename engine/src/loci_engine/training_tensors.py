"""Bounded, data-only safetensors I/O for fixed Loci training architectures.

This module implements a narrow, interoperable subset of the safetensors binary
format using only the Python standard library and NumPy:

* 8-byte little-endian unsigned header length ``N``.
* ``N`` bytes of UTF-8 JSON header beginning with ``{`` and optionally padded
  with trailing ASCII spaces (``0x20``) to an 8-byte boundary.
* Dense, C-order, little-endian raw tensor buffers covering ``[0, data_len]``
  with no holes, no overlaps, and no trailing bytes.
* Only finite ``F32``, ``F64``, ``I64``, ``I32``, and ``U8`` tensors, including
  0-D scalars (``shape == []``) and strictly positive dimensions (``d >= 1``).
* Atomic create-only writes that refuse overwrites and symbolic links, and
  single-descriptor reads that reject links/races and independently verify the
  expected lowercase SHA-256 digest before returning tensors.
"""

from __future__ import annotations

import ctypes
import errno
import hashlib
import hmac
import json
import os
import re
import secrets
import stat
import struct
import sys
from collections.abc import Callable, Mapping
from contextlib import contextmanager, suppress
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

DEFAULT_MAX_BYTES = 512 * 1024**2
MAX_WRITE_BYTES = DEFAULT_MAX_BYTES
MAX_HEADER_BYTES = 1 * 1024**2
MAX_TENSOR_COUNT = 4096
MAX_TENSOR_DIMS = 8
MAX_DIM_SIZE = 2**31 - 1
MAX_TENSOR_NAME_LENGTH = 256
MAX_METADATA_ENTRIES = 256
MAX_METADATA_KEY_LENGTH = 256
MAX_METADATA_VALUE_LENGTH = 4096

_CHUNK_BYTES = 1024 * 1024
_SHA256_RE = re.compile(r"[0-9a-f]{64}\Z")
_TENSOR_NAME_RE = re.compile(r"[A-Za-z0-9_](?:[A-Za-z0-9_./-]*[A-Za-z0-9_])?\Z")
_TENSOR_ENTRY_KEYS = frozenset({"dtype", "shape", "data_offsets"})
_DARWIN_SYSTEM_SYMLINKS = {
    "var": "private/var",
    "tmp": "private/tmp",
    "etc": "private/etc",
}


@dataclass(frozen=True, slots=True)
class _DtypeSpec:
    safetensors_name: str
    le_dtype: np.dtype[Any]
    native_dtype: np.dtype[Any]
    itemsize: int
    is_float: bool


_DTYPE_SPECS: tuple[_DtypeSpec, ...] = (
    _DtypeSpec("F32", np.dtype("<f4"), np.dtype(np.float32), 4, True),
    _DtypeSpec("F64", np.dtype("<f8"), np.dtype(np.float64), 8, True),
    _DtypeSpec("I64", np.dtype("<i8"), np.dtype(np.int64), 8, False),
    _DtypeSpec("I32", np.dtype("<i4"), np.dtype(np.int32), 4, False),
    _DtypeSpec("U8", np.dtype("<u1"), np.dtype(np.uint8), 1, False),
)
_SAFETENSORS_TO_SPEC: dict[str, _DtypeSpec] = {spec.safetensors_name: spec for spec in _DTYPE_SPECS}
_NUMPY_KIND_SIZE_TO_SPEC: dict[tuple[str, int], _DtypeSpec] = {
    (spec.le_dtype.kind, spec.itemsize): spec for spec in _DTYPE_SPECS
}

_DIR_OPEN_FLAGS = (
    os.O_RDONLY
    | getattr(os, "O_CLOEXEC", 0)
    | getattr(os, "O_DIRECTORY", 0)
    | getattr(os, "O_NOFOLLOW", 0)
)
_FILE_READ_FLAGS = (
    os.O_RDONLY
    | getattr(os, "O_CLOEXEC", 0)
    | getattr(os, "O_NOFOLLOW", 0)
    | getattr(os, "O_NONBLOCK", 0)
    | getattr(os, "O_BINARY", 0)
)
_FILE_CREATE_FLAGS = (
    os.O_WRONLY
    | os.O_CREAT
    | os.O_EXCL
    | getattr(os, "O_CLOEXEC", 0)
    | getattr(os, "O_NOFOLLOW", 0)
    | getattr(os, "O_BINARY", 0)
)
_POSIX_ANCHOR_SUPPORTED = (
    os.name == "posix"
    and hasattr(os, "O_NOFOLLOW")
    and hasattr(os, "O_DIRECTORY")
    and all(function in os.supports_dir_fd for function in (os.open, os.stat, os.unlink))
)

_AT_FDCWD = -2 if sys.platform == "darwin" else -100
_RENAME_NOREPLACE = 1
_RENAME_EXCL = 0x00000004


class TrainingTensorError(ValueError):
    """Raised when tensor I/O violates format, integrity, bounds, or safety rules."""


def _native_rename_function() -> tuple[Any, int] | None:
    if sys.platform == "darwin":
        name = "renameatx_np"
        flag = _RENAME_EXCL
    elif sys.platform.startswith("linux"):
        name = "renameat2"
        flag = _RENAME_NOREPLACE
    else:
        return None
    libc = ctypes.CDLL(None, use_errno=True)
    function = getattr(libc, name, None)
    if function is None:
        return None
    function.argtypes = [
        ctypes.c_int,
        ctypes.c_char_p,
        ctypes.c_int,
        ctypes.c_char_p,
        ctypes.c_uint,
    ]
    function.restype = ctypes.c_int
    return function, flag


_NATIVE_RENAME = _native_rename_function()


def _rename_noreplace(
    source: str | Path,
    destination: str | Path,
    *,
    src_dir_fd: int | None = None,
    dst_dir_fd: int | None = None,
) -> None:
    """Atomically publish ``source`` to ``destination``, failing if destination exists."""

    if _NATIVE_RENAME is not None:
        function, flag = _NATIVE_RENAME
        result = function(
            _AT_FDCWD if src_dir_fd is None else src_dir_fd,
            os.fsencode(source),
            _AT_FDCWD if dst_dir_fd is None else dst_dir_fd,
            os.fsencode(destination),
            flag,
        )
        if result == 0:
            return
        err = ctypes.get_errno()
        # Linux NFS can support link(2) but reject RENAME_NOREPLACE. Explicit
        # exclusions still apply. Do not fall back on EEXIST or permissions.
        if (
            err not in {errno.EINVAL, errno.ENOSYS, errno.EOPNOTSUPP}
            or src_dir_fd is None
            or src_dir_fd != dst_dir_fd
        ):
            raise OSError(err, os.strerror(err), os.fspath(destination))

    if os.name == "nt" and src_dir_fd is None and dst_dir_fd is None:
        os.rename(source, destination)
        return

    if src_dir_fd is not None and dst_dir_fd is not None and os.link in os.supports_dir_fd:
        os.link(
            source,
            destination,
            src_dir_fd=src_dir_fd,
            dst_dir_fd=dst_dir_fd,
            follow_symlinks=False,
        )
        os.unlink(source, dir_fd=src_dir_fd)
        return

    raise RuntimeError("Atomic no-replace publication is unavailable on this platform.")


def _fsync_fd(fd: int) -> None:
    # Windows has no portable directory flush, but regular files support _commit.
    if os.name != "nt" or stat.S_ISREG(os.fstat(fd).st_mode):
        os.fsync(fd)


def _inode(st: os.stat_result) -> tuple[int, int]:
    return (st.st_dev, st.st_ino)


def _file_identity(
    st: os.stat_result, *, cross_view: bool = False
) -> tuple[int, int, int, int, int, int, int]:
    # CPython 3.12 on Windows exposes creation time as path st_ctime but
    # ChangeTime on fstat. Use the explicit creation time when comparing
    # across APIs. Still compare each view's own change time across the read.
    stamp = (
        getattr(st, "st_birthtime_ns", st.st_ctime_ns)
        if cross_view and sys.platform == "win32"
        else st.st_ctime_ns
    )
    return (
        st.st_dev,
        st.st_ino,
        st.st_mode,
        st.st_size,
        st.st_mtime_ns,
        stamp,
        st.st_nlink,
    )


def _is_strict_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _windows_path(path: Path) -> Path:
    from .windows_paths import validate_windows_path

    # Preserve ordinary relative tensor paths, never drive-relative or rooted aliases.
    if not path.anchor:
        path = Path.cwd() / path
    try:
        validate_windows_path(path)
    except ValueError as exc:
        raise TrainingTensorError(str(exc)) from exc
    return path


def _validate_path(path: Path) -> Path:
    if not isinstance(path, Path):
        raise TrainingTensorError("path must be a pathlib.Path instance.")
    raw = os.fspath(path)
    if not raw or "\x00" in raw:
        raise TrainingTensorError("Tensor path must be non-empty and contain no NUL bytes.")
    if ".." in path.parts:
        raise TrainingTensorError("Tensor path must not contain parent-directory traversal.")
    if not path.name or path.name in {".", ".."} or "/" in path.name or "\\" in path.name:
        raise TrainingTensorError("Tensor path must specify a valid file name.")
    return _windows_path(path) if os.name == "nt" else path


def _validate_sha256(sha256: str) -> str:
    if not isinstance(sha256, str) or not _SHA256_RE.fullmatch(sha256):
        raise TrainingTensorError("sha256 must be a 64-character lowercase hexadecimal digest.")
    return sha256


def _validate_max_bytes(max_bytes: int) -> int:
    if not _is_strict_int(max_bytes) or max_bytes <= 0:
        raise TrainingTensorError("max_bytes must be a positive integer.")
    return max_bytes


def _validate_utf8_text(value: str, *, label: str) -> bytes:
    try:
        return value.encode("utf-8", errors="strict")
    except UnicodeEncodeError as exc:
        raise TrainingTensorError(f"{label} must be valid UTF-8 text.") from exc


def _has_control_chars(value: str) -> bool:
    return any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in value)


def _validate_tensor_name(name: object) -> str:
    if not isinstance(name, str):
        raise TrainingTensorError("Tensor names must be strings.")
    if not name or len(name) > MAX_TENSOR_NAME_LENGTH:
        raise TrainingTensorError(
            f"Tensor name length must be between 1 and {MAX_TENSOR_NAME_LENGTH} characters."
        )
    if name == "__metadata__":
        raise TrainingTensorError("Tensor name '__metadata__' is reserved.")
    if not _TENSOR_NAME_RE.fullmatch(name):
        raise TrainingTensorError(f"Invalid tensor name {name!r}.")
    if "//" in name or ".." in name or "./" in name or "/." in name:
        raise TrainingTensorError(f"Invalid path-like segment in tensor name {name!r}.")
    return name


def _validate_metadata(metadata: object) -> dict[str, str]:
    if not isinstance(metadata, Mapping):
        raise TrainingTensorError("metadata must be a mapping of string keys to string values.")
    items = list(metadata.items())
    if len(items) > MAX_METADATA_ENTRIES:
        raise TrainingTensorError(
            f"Metadata entry count ({len(items)}) exceeds maximum ({MAX_METADATA_ENTRIES})."
        )
    validated: dict[str, str] = {}
    for key, value in items:
        if not isinstance(key, str) or not isinstance(value, str):
            raise TrainingTensorError("Metadata keys and values must all be strings.")
        if not key or len(key) > MAX_METADATA_KEY_LENGTH:
            raise TrainingTensorError(
                f"Metadata key length must be between 1 and {MAX_METADATA_KEY_LENGTH}."
            )
        if _has_control_chars(key):
            raise TrainingTensorError(f"Metadata key {key!r} contains control characters.")
        if len(value) > MAX_METADATA_VALUE_LENGTH:
            raise TrainingTensorError(
                f"Metadata value for {key!r} exceeds maximum length ({MAX_METADATA_VALUE_LENGTH})."
            )
        if "\x00" in value:
            raise TrainingTensorError(f"Metadata value for {key!r} must not contain NUL bytes.")
        _validate_utf8_text(key, label=f"Metadata key {key!r}")
        _validate_utf8_text(value, label=f"Metadata value for {key!r}")
        if key in validated:
            raise TrainingTensorError(f"Duplicate metadata key {key!r}.")
        validated[key] = value
    return dict(sorted(validated.items()))


def _checked_nbytes(
    shape: tuple[int, ...],
    itemsize: int,
    *,
    limit_bytes: int,
    tensor_name: str,
) -> int:
    if len(shape) > MAX_TENSOR_DIMS:
        raise TrainingTensorError(
            f"Tensor {tensor_name!r} has {len(shape)} dimensions, exceeding maximum "
            f"({MAX_TENSOR_DIMS})."
        )
    for dim in shape:
        if not _is_strict_int(dim) or dim < 1 or dim > MAX_DIM_SIZE:
            raise TrainingTensorError(
                f"Tensor {tensor_name!r} has invalid dimension {dim!r}; "
                f"dimensions must be integers in [1, {MAX_DIM_SIZE}]."
            )
    numel = 1
    max_elements = limit_bytes // itemsize
    for dim in shape:
        if dim > max_elements or numel > max_elements // dim:
            raise TrainingTensorError(
                f"Tensor {tensor_name!r} byte size exceeds limit ({limit_bytes} bytes)."
            )
        numel *= dim
    total_bytes = numel * itemsize
    if total_bytes > limit_bytes:
        raise TrainingTensorError(
            f"Tensor {tensor_name!r} byte size exceeds limit ({limit_bytes} bytes)."
        )
    return total_bytes


def _spec_for_array(array: object, tensor_name: str) -> _DtypeSpec:
    if type(array) is not np.ndarray:
        raise TrainingTensorError(
            f"Tensor {tensor_name!r} must be a plain numpy.ndarray, got {type(array).__name__}."
        )
    dtype = array.dtype
    if dtype.fields is not None or dtype.subdtype is not None or dtype.hasobject:
        raise TrainingTensorError(f"Tensor {tensor_name!r} has unsupported dtype {dtype!r}.")
    spec = _NUMPY_KIND_SIZE_TO_SPEC.get((dtype.kind, dtype.itemsize))
    if spec is None:
        raise TrainingTensorError(
            f"Tensor {tensor_name!r} has unsupported dtype {dtype}; "
            "allowed dtypes are F32, F64, I64, I32, and U8."
        )
    return spec


@dataclass
class _DirectoryAnchor:
    descriptors: list[int]
    links: list[tuple[int, str, int, tuple[int, int]]]

    @property
    def fd(self) -> int:
        return self.descriptors[-1]

    def step(self, name: str) -> None:
        parent = self.fd
        try:
            before = os.stat(name, dir_fd=parent, follow_symlinks=False)
        except FileNotFoundError:
            raise
        if stat.S_ISLNK(before.st_mode):
            raise TrainingTensorError(f"Refusing to traverse symbolic link directory {name!r}.")
        if not stat.S_ISDIR(before.st_mode):
            raise NotADirectoryError(errno.ENOTDIR, os.strerror(errno.ENOTDIR), name)
        try:
            child = os.open(name, _DIR_OPEN_FLAGS, dir_fd=parent)
        except OSError as exc:
            if exc.errno in {errno.ELOOP, errno.ENOTDIR}:
                raise TrainingTensorError(
                    f"Directory component {name!r} became a link or non-directory during open."
                ) from exc
            raise
        try:
            opened = os.fstat(child)
            if not stat.S_ISDIR(opened.st_mode) or _inode(opened) != _inode(before):
                raise TrainingTensorError(f"Directory component {name!r} changed during open.")
        except BaseException:
            os.close(child)
            raise
        self.descriptors.append(child)
        self.links.append((parent, name, child, _inode(opened)))

    def verify(self) -> None:
        for parent, name, descriptor, expected_inode in self.links:
            current = os.stat(name, dir_fd=parent, follow_symlinks=False)
            if (
                not stat.S_ISDIR(current.st_mode)
                or _inode(current) != expected_inode
                or _inode(os.fstat(descriptor)) != expected_inode
            ):
                raise TrainingTensorError("Parent directory changed during tensor operation.")

    def close(self) -> None:
        for descriptor in reversed(self.descriptors):
            os.close(descriptor)


def _normalize_darwin_root_parts(parts: tuple[str, ...]) -> tuple[str, ...]:
    if sys.platform == "darwin" and parts and parts[0] in _DARWIN_SYSTEM_SYMLINKS:
        expected_target = _DARWIN_SYSTEM_SYMLINKS[parts[0]]
        with suppress(OSError):
            if os.readlink(f"/{parts[0]}") == expected_target:
                return ("private", parts[0], *parts[1:])
    return parts


@contextmanager
def _anchored_parent(path: Path):
    """Open ``path.parent`` without traversing user symlinks and yield ``(anchor, name)``."""

    if not _POSIX_ANCHOR_SUPPORTED:
        _verify_non_posix_parent(path)
        yield None, path.name
        return

    if path.is_absolute():
        start_fd = os.open("/", _DIR_OPEN_FLAGS)
        parent_parts = _normalize_darwin_root_parts(path.parts[1:-1])
    else:
        start_fd = os.open(".", _DIR_OPEN_FLAGS)
        parent_parts = tuple(part for part in path.parts[:-1] if part not in {"", "."})

    anchor = _DirectoryAnchor([start_fd], [])
    try:
        for part in parent_parts:
            anchor.step(part)
        anchor.verify()
        yield anchor, path.name
    finally:
        anchor.close()


def _verify_non_posix_parent(path: Path) -> None:
    parent = path.parent
    if not parent.exists():
        raise FileNotFoundError(errno.ENOENT, os.strerror(errno.ENOENT), os.fspath(parent))
    if not parent.is_dir():
        raise NotADirectoryError(errno.ENOTDIR, os.strerror(errno.ENOTDIR), os.fspath(parent))
    current = parent
    while True:
        if current.is_symlink():
            raise TrainingTensorError(
                f"Refusing to traverse symbolic link directory {os.fspath(current)!r}."
            )
        next_parent = current.parent
        if next_parent == current:
            break
        current = next_parent


@contextmanager
def _windows_directory(path: Path):
    from .windows_files import directory

    path = _windows_path(path)
    if not path.name:
        raise TrainingTensorError("A private training directory is required.")
    try:
        with directory(path, private_leaf=True) as parent:
            yield parent
    except TrainingTensorError:
        raise
    except ValueError as exc:
        raise TrainingTensorError(str(exc)) from exc


@contextmanager
def _windows_input(path: Path):
    """Keep the entire private parent walk and single-link binary handle pinned."""
    from .windows_files import open_regular

    with _windows_directory(path.parent) as parent:
        try:
            fd = open_regular(parent.fd, path.name)
        except (ValueError, PermissionError) as exc:
            raise TrainingTensorError(
                "Expected an ordinary regular file without symbolic links or hard-linked aliases."
            ) from exc
        try:
            before = os.fstat(fd)
            if before.st_nlink != 1:
                raise TrainingTensorError("Refusing to read hard-linked training file.")

            def verify_stable() -> None:
                if _file_identity(os.fstat(fd)) != _file_identity(before):
                    raise TrainingTensorError("Training file changed during read.")
                parent.verify()

            yield fd, before.st_size, verify_stable
        finally:
            os.close(fd)


@contextmanager
def _windows_stage(parent, name: str, size: int, hasher: Any):
    """The streaming digest is complete only after the caller finishes writing."""
    from .windows_files import staged_file

    def verify_flushed() -> None:
        if os.fstat(fd).st_size != size:
            raise TrainingTensorError("Staged training file size changed.")
        os.lseek(fd, 0, os.SEEK_SET)
        with os.fdopen(fd, "rb", closefd=False) as stream:
            actual = hashlib.file_digest(stream, "sha256")
        if not hmac.compare_digest(actual.digest(), hasher.digest()):
            raise TrainingTensorError("Staged training file checksum changed.")
        parent.verify()

    with staged_file(parent.fd, name, check=verify_flushed) as fd:
        yield fd


def _write_all(fd: int, data: bytes | memoryview, hasher: Any) -> None:
    view = memoryview(data)
    offset = 0
    total = len(view)
    while offset < total:
        chunk = view[offset : offset + _CHUNK_BYTES]
        chunk_offset = 0
        chunk_len = len(chunk)
        while chunk_offset < chunk_len:
            written = os.write(fd, chunk[chunk_offset:])
            if written <= 0:
                raise OSError("Short write while writing tensor file.")
            chunk_offset += written
        hasher.update(chunk)
        offset += chunk_len


def _read_exact(fd: int, count: int, hasher: Any) -> bytes:
    if count == 0:
        return b""
    chunks: list[bytes] = []
    remaining = count
    while remaining > 0:
        chunk = os.read(fd, min(_CHUNK_BYTES, remaining))
        if not chunk:
            raise TrainingTensorError("Unexpected end of file while reading tensor file.")
        hasher.update(chunk)
        chunks.append(chunk)
        remaining -= len(chunk)
    return chunks[0] if len(chunks) == 1 else b"".join(chunks)


def _read_into_array(fd: int, array: np.ndarray, hasher: Any) -> None:
    view = memoryview(array).cast("B")
    offset = 0
    total = len(view)
    while offset < total:
        chunk = os.read(fd, min(_CHUNK_BYTES, total - offset))
        if not chunk:
            raise TrainingTensorError("Unexpected end of file while reading tensor payload.")
        hasher.update(chunk)
        end = offset + len(chunk)
        view[offset:end] = chunk
        offset = end


def _reject_duplicate_json_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise TrainingTensorError(f"Duplicate JSON key in tensor header: {key!r}.")
        result[key] = value
    return result


def _reject_json_constant(token: str) -> Any:
    raise TrainingTensorError(f"Non-standard JSON constant in tensor header: {token!r}.")


def _reject_json_float(token: str) -> Any:
    raise TrainingTensorError(f"Unexpected floating-point number in tensor header: {token!r}.")


@dataclass(frozen=True, slots=True)
class _ParsedTensorSpec:
    name: str
    spec: _DtypeSpec
    shape: tuple[int, ...]
    start: int
    end: int


def _parse_and_validate_header(
    header_bytes: bytes,
    *,
    data_section_size: int,
    max_bytes: int,
) -> tuple[list[_ParsedTensorSpec], dict[str, str]]:
    if not header_bytes or header_bytes[0:1] != b"{":
        raise TrainingTensorError("Safetensors header must begin with '{'.")
    if b"\x00" in header_bytes:
        raise TrainingTensorError("Safetensors header must not contain NUL bytes.")
    stripped = header_bytes.rstrip(b" ")
    if not stripped.endswith(b"}"):
        raise TrainingTensorError(
            "Safetensors header may only contain trailing ASCII space padding after '}'."
        )
    try:
        header_text = stripped.decode("utf-8", errors="strict")
    except UnicodeDecodeError as exc:
        raise TrainingTensorError("Safetensors header is not valid UTF-8.") from exc

    try:
        parsed = json.loads(
            header_text,
            object_pairs_hook=_reject_duplicate_json_keys,
            parse_constant=_reject_json_constant,
            parse_float=_reject_json_float,
        )
    except TrainingTensorError:
        raise
    except (json.JSONDecodeError, RecursionError, ValueError) as exc:
        raise TrainingTensorError(f"Malformed safetensors JSON header: {exc}") from exc

    if not isinstance(parsed, dict):
        raise TrainingTensorError("Safetensors header must be a JSON object.")

    metadata: dict[str, str] = {}
    if "__metadata__" in parsed:
        raw_metadata = parsed["__metadata__"]
        if not isinstance(raw_metadata, dict):
            raise TrainingTensorError("Safetensors '__metadata__' must be a JSON object.")
        metadata = _validate_metadata(raw_metadata)

    tensor_entries = [(key, value) for key, value in parsed.items() if key != "__metadata__"]
    if not tensor_entries:
        raise TrainingTensorError("Safetensors header must define at least one tensor.")
    if len(tensor_entries) > MAX_TENSOR_COUNT:
        raise TrainingTensorError(
            f"Tensor count ({len(tensor_entries)}) exceeds maximum ({MAX_TENSOR_COUNT})."
        )

    specs: list[_ParsedTensorSpec] = []
    for raw_name, raw_entry in tensor_entries:
        name = _validate_tensor_name(raw_name)
        if not isinstance(raw_entry, dict):
            raise TrainingTensorError(f"Tensor entry {name!r} must be a JSON object.")
        if set(raw_entry.keys()) != _TENSOR_ENTRY_KEYS:
            raise TrainingTensorError(
                f"Tensor entry {name!r} must have exact keys {sorted(_TENSOR_ENTRY_KEYS)}."
            )

        raw_dtype = raw_entry["dtype"]
        if not isinstance(raw_dtype, str) or raw_dtype not in _SAFETENSORS_TO_SPEC:
            raise TrainingTensorError(
                f"Tensor {name!r} has unsupported dtype {raw_dtype!r}; "
                "allowed dtypes are F32, F64, I64, I32, and U8."
            )
        dtype_spec = _SAFETENSORS_TO_SPEC[raw_dtype]

        raw_shape = raw_entry["shape"]
        if not isinstance(raw_shape, list):
            raise TrainingTensorError(f"Tensor {name!r} shape must be a list of integers.")
        shape_tuple = tuple(raw_shape)
        expected_nbytes = _checked_nbytes(
            shape_tuple,
            dtype_spec.itemsize,
            limit_bytes=min(data_section_size, max_bytes),
            tensor_name=name,
        )

        raw_offsets = raw_entry["data_offsets"]
        if (
            not isinstance(raw_offsets, list)
            or len(raw_offsets) != 2
            or not _is_strict_int(raw_offsets[0])
            or not _is_strict_int(raw_offsets[1])
        ):
            raise TrainingTensorError(
                f"Tensor {name!r} data_offsets must be a 2-element integer list [start, end]."
            )
        start, end = raw_offsets
        if start < 0 or end <= start or end > data_section_size:
            raise TrainingTensorError(
                f"Tensor {name!r} data_offsets [{start}, {end}] are out of bounds "
                f"for {data_section_size}-byte data section."
            )
        if end - start != expected_nbytes:
            raise TrainingTensorError(
                f"Tensor {name!r} byte length ({end - start}) does not match "
                f"dtype/shape size ({expected_nbytes})."
            )
        specs.append(
            _ParsedTensorSpec(
                name=name,
                spec=dtype_spec,
                shape=shape_tuple,
                start=start,
                end=end,
            )
        )

    specs.sort(key=lambda item: (item.start, item.end))
    cursor = 0
    for item in specs:
        if item.start < cursor:
            raise TrainingTensorError(
                f"Tensor {item.name!r} data_offsets [{item.start}, {item.end}] overlap "
                f"preceding data ending at {cursor}."
            )
        if item.start > cursor:
            raise TrainingTensorError(
                f"Gap in tensor data_offsets between {cursor} and {item.start} "
                f"before tensor {item.name!r}."
            )
        cursor = item.end
    if cursor != data_section_size:
        raise TrainingTensorError(
            f"Tensor data_offsets end at {cursor}, leaving {data_section_size - cursor} "
            "unindexed trailing bytes."
        )

    return specs, metadata


def _drain_and_check_digest(
    fd: int,
    *,
    hasher: Any,
    bytes_read: int,
    expected_size: int,
    expected_sha256: str,
    verify_stable: Callable[[], None],
) -> None:
    remaining = expected_size - bytes_read
    while remaining > 0:
        chunk = os.read(fd, min(_CHUNK_BYTES, remaining))
        if not chunk:
            raise TrainingTensorError("Tensor file changed or truncated while reading.")
        hasher.update(chunk)
        remaining -= len(chunk)
    if os.read(fd, 1):
        raise TrainingTensorError("Tensor file grew while being read.")
    verify_stable()
    if not hmac.compare_digest(hasher.hexdigest(), expected_sha256):
        raise TrainingTensorError("Tensor file SHA-256 digest mismatch.")


def write_tensors(
    path: Path,
    tensors: Mapping[str, np.ndarray],
    *,
    metadata: dict[str, str],
) -> str:
    """Atomically create a bounded safetensors file and return its lowercase SHA-256."""

    target_path = _validate_path(path)
    validated_metadata = _validate_metadata(metadata)
    if not isinstance(tensors, Mapping):
        raise TrainingTensorError("tensors must be a mapping of tensor names to numpy arrays.")

    raw_items = list(tensors.items())
    if not raw_items:
        raise TrainingTensorError("tensors must contain at least one tensor.")
    if len(raw_items) > MAX_TENSOR_COUNT:
        raise TrainingTensorError(
            f"Tensor count ({len(raw_items)}) exceeds maximum ({MAX_TENSOR_COUNT})."
        )

    validated_entries: list[tuple[str, _DtypeSpec, tuple[int, ...], int, np.ndarray]] = []
    seen_names: set[str] = set()
    total_data_bytes = 0
    for raw_name, raw_array in raw_items:
        name = _validate_tensor_name(raw_name)
        if name in seen_names:
            raise TrainingTensorError(f"Duplicate tensor name {name!r}.")
        seen_names.add(name)
        spec = _spec_for_array(raw_array, name)
        shape = tuple(int(dim) for dim in raw_array.shape)
        nbytes = _checked_nbytes(
            shape,
            spec.itemsize,
            limit_bytes=MAX_WRITE_BYTES,
            tensor_name=name,
        )
        if total_data_bytes + nbytes > MAX_WRITE_BYTES:
            raise TrainingTensorError(
                f"Total tensor payload exceeds maximum write size ({MAX_WRITE_BYTES} bytes)."
            )
        total_data_bytes += nbytes
        validated_entries.append((name, spec, shape, nbytes, raw_array))

    validated_entries.sort(key=lambda entry: entry[0])

    prepared_arrays: list[np.ndarray] = []
    header: dict[str, Any] = {}
    if validated_metadata:
        header["__metadata__"] = validated_metadata

    offset = 0
    for name, spec, shape, nbytes, raw_array in validated_entries:
        contiguous = np.array(raw_array, dtype=spec.le_dtype, order="C", copy=True)
        if contiguous.shape != shape or contiguous.nbytes != nbytes:
            raise TrainingTensorError(f"Tensor {name!r} changed shape or size during copy.")
        if spec.is_float and not bool(np.all(np.isfinite(contiguous))):
            raise TrainingTensorError(f"Tensor {name!r} contains non-finite values.")
        header[name] = {
            "dtype": spec.safetensors_name,
            "shape": list(shape),
            "data_offsets": [offset, offset + nbytes],
        }
        offset += nbytes
        prepared_arrays.append(contiguous)

    header_json = json.dumps(
        header,
        ensure_ascii=False,
        separators=(",", ":"),
        allow_nan=False,
    ).encode("utf-8")
    pad = (-len(header_json)) % 8
    header_bytes = header_json + (b" " * pad)
    if len(header_bytes) > MAX_HEADER_BYTES:
        raise TrainingTensorError(
            f"Serialized header size ({len(header_bytes)} bytes) exceeds maximum "
            f"({MAX_HEADER_BYTES} bytes)."
        )
    expected_total_bytes = 8 + len(header_bytes) + total_data_bytes
    if expected_total_bytes > MAX_WRITE_BYTES:
        raise TrainingTensorError(
            f"Total tensor file size ({expected_total_bytes} bytes) exceeds maximum "
            f"({MAX_WRITE_BYTES} bytes)."
        )
    length_prefix = struct.pack("<Q", len(header_bytes))

    hasher = hashlib.sha256()

    def write_payload(tmp_fd: int) -> None:
        _write_all(tmp_fd, length_prefix, hasher)
        _write_all(tmp_fd, header_bytes, hasher)
        for array in prepared_arrays:
            _write_all(tmp_fd, memoryview(array).cast("B"), hasher)

    if os.name == "nt":
        with (
            _windows_directory(target_path.parent) as parent,
            _windows_stage(parent, target_path.name, expected_total_bytes, hasher) as fd,
        ):
            write_payload(fd)
        return hasher.hexdigest()

    with _anchored_parent(target_path) as (anchor, target_name):
        parent_fd = None if anchor is None else anchor.fd
        try:
            existing = (
                os.stat(target_name, dir_fd=parent_fd, follow_symlinks=False)
                if parent_fd is not None
                else os.lstat(target_path)
            )
        except FileNotFoundError:
            existing = None
        if existing is not None:
            if stat.S_ISLNK(existing.st_mode):
                raise TrainingTensorError("Refusing to write to or replace a symbolic link.")
            raise FileExistsError(errno.EEXIST, os.strerror(errno.EEXIST), os.fspath(target_path))

        tmp_name = f".loci-tensors-{secrets.token_hex(16)}.tmp"
        tmp_path = target_path.parent / tmp_name
        tmp_fd: int | None = None
        tmp_created = False
        published = False

        try:
            if parent_fd is not None:
                tmp_fd = os.open(tmp_name, _FILE_CREATE_FLAGS, 0o600, dir_fd=parent_fd)
            else:
                tmp_fd = os.open(tmp_path, _FILE_CREATE_FLAGS, 0o600)
            tmp_created = True

            write_payload(tmp_fd)
            _fsync_fd(tmp_fd)
            written_stat = os.fstat(tmp_fd)
            if (
                not stat.S_ISREG(written_stat.st_mode)
                or written_stat.st_nlink != 1
                or written_stat.st_size != expected_total_bytes
            ):
                raise TrainingTensorError("Staged tensor file integrity check failed.")
            os.close(tmp_fd)
            tmp_fd = None

            if anchor is not None:
                anchor.verify()
                _rename_noreplace(
                    tmp_name,
                    target_name,
                    src_dir_fd=anchor.fd,
                    dst_dir_fd=anchor.fd,
                )
                published = True
                _fsync_fd(anchor.fd)
            else:
                _verify_non_posix_parent(target_path)
                _rename_noreplace(tmp_path, target_path)
                published = True
        finally:
            if tmp_fd is not None:
                os.close(tmp_fd)
            if tmp_created and not published:
                with suppress(OSError):
                    if parent_fd is not None:
                        os.unlink(tmp_name, dir_fd=parent_fd)
                    else:
                        os.unlink(tmp_path)

    return hasher.hexdigest()


def read_tensors(
    path: Path,
    *,
    sha256: str,
    max_bytes: int = DEFAULT_MAX_BYTES,
) -> tuple[dict[str, np.ndarray], dict[str, str]]:
    """Verify SHA-256 and safely read a bounded safetensors file from one descriptor."""

    target_path = _validate_path(path)
    expected_sha256 = _validate_sha256(sha256)
    byte_limit = _validate_max_bytes(max_bytes)

    if os.name == "nt":
        with _windows_input(target_path) as (fd, file_size, verify_stable):
            return _read_tensor_payload(fd, file_size, expected_sha256, byte_limit, verify_stable)

    with _anchored_parent(target_path) as (anchor, target_name):
        parent_fd = None if anchor is None else anchor.fd
        before = (
            os.stat(target_name, dir_fd=parent_fd, follow_symlinks=False)
            if parent_fd is not None
            else os.lstat(target_path)
        )
        if stat.S_ISLNK(before.st_mode):
            raise TrainingTensorError("Refusing to read tensor file through a symbolic link.")
        if not stat.S_ISREG(before.st_mode):
            raise TrainingTensorError("Tensor path must be a regular file.")
        if before.st_nlink != 1:
            raise TrainingTensorError("Refusing to read hard-linked tensor file.")

        try:
            fd = (
                os.open(target_name, _FILE_READ_FLAGS, dir_fd=parent_fd)
                if parent_fd is not None
                else os.open(target_path, _FILE_READ_FLAGS)
            )
        except OSError as exc:
            if exc.errno == errno.ELOOP:
                raise TrainingTensorError(
                    "Refusing to read tensor file through a symbolic link."
                ) from exc
            raise

        try:
            opened = os.fstat(fd)
            if not stat.S_ISREG(opened.st_mode):
                raise TrainingTensorError("Opened tensor descriptor is not a regular file.")
            if opened.st_nlink != 1:
                raise TrainingTensorError("Refusing to read hard-linked tensor file.")
            opened_identity = _file_identity(opened)
            if _file_identity(opened, cross_view=True) != _file_identity(before, cross_view=True):
                raise TrainingTensorError("Tensor file changed while being opened.")

            def verify_stable() -> None:
                after_fd = os.fstat(fd)
                try:
                    after_path = (
                        os.stat(target_name, dir_fd=parent_fd, follow_symlinks=False)
                        if parent_fd is not None
                        else os.lstat(target_path)
                    )
                except FileNotFoundError as exc:
                    raise TrainingTensorError("Tensor file was removed during read.") from exc
                if _file_identity(after_fd) != opened_identity or _file_identity(
                    after_path
                ) != _file_identity(before):
                    raise TrainingTensorError("Tensor file changed during read.")
                if anchor is not None:
                    anchor.verify()

            return _read_tensor_payload(
                fd, opened.st_size, expected_sha256, byte_limit, verify_stable
            )
        finally:
            os.close(fd)


def _read_tensor_payload(
    fd: int,
    file_size: int,
    expected_sha256: str,
    byte_limit: int,
    verify_stable: Callable[[], None],
) -> tuple[dict[str, np.ndarray], dict[str, str]]:
    """Parse the same bounded format from a pinned input or a locked NTFS stage."""
    if file_size > byte_limit:
        raise TrainingTensorError(
            f"Tensor file size ({file_size} bytes) exceeds max_bytes ({byte_limit})."
        )

    hasher = hashlib.sha256()
    bytes_read = 0

    if file_size < 8:
        _drain_and_check_digest(
            fd,
            hasher=hasher,
            bytes_read=0,
            expected_size=file_size,
            expected_sha256=expected_sha256,
            verify_stable=verify_stable,
        )
        raise TrainingTensorError("Safetensors file is truncated (fewer than 8 bytes).")

    raw_length = _read_exact(fd, 8, hasher)
    bytes_read += 8
    (header_len,) = struct.unpack("<Q", raw_length)

    header_error: TrainingTensorError | None = None
    specs: list[_ParsedTensorSpec] = []
    metadata: dict[str, str] = {}

    if header_len < 2:
        header_error = TrainingTensorError(
            f"Safetensors header length ({header_len}) is too small."
        )
    elif header_len > MAX_HEADER_BYTES:
        header_error = TrainingTensorError(
            f"Safetensors header length ({header_len} bytes) exceeds maximum "
            f"({MAX_HEADER_BYTES} bytes)."
        )
    elif 8 + header_len > file_size:
        header_error = TrainingTensorError(
            f"Safetensors header length ({header_len}) exceeds file size ({file_size})."
        )
    else:
        header_bytes = _read_exact(fd, header_len, hasher)
        bytes_read += header_len
        data_section_size = file_size - 8 - header_len
        try:
            specs, metadata = _parse_and_validate_header(
                header_bytes,
                data_section_size=data_section_size,
                max_bytes=byte_limit,
            )
        except TrainingTensorError as exc:
            header_error = exc

    if header_error is not None:
        _drain_and_check_digest(
            fd,
            hasher=hasher,
            bytes_read=bytes_read,
            expected_size=file_size,
            expected_sha256=expected_sha256,
            verify_stable=verify_stable,
        )
        raise header_error

    arrays: dict[str, np.ndarray] = {}
    for item in specs:
        array = np.empty(item.shape, dtype=item.spec.le_dtype, order="C")
        _read_into_array(fd, array, hasher)
        bytes_read += item.end - item.start
        if sys.byteorder != "little":
            array = np.ascontiguousarray(array, dtype=item.spec.native_dtype)
        arrays[item.name] = array

    if bytes_read != file_size or os.read(fd, 1):
        raise TrainingTensorError("Tensor file size changed during read.")

    verify_stable()

    if not hmac.compare_digest(hasher.hexdigest(), expected_sha256):
        raise TrainingTensorError("Tensor file SHA-256 digest mismatch.")

    for item in specs:
        if item.spec.is_float and not bool(np.all(np.isfinite(arrays[item.name]))):
            raise TrainingTensorError(f"Tensor {item.name!r} contains non-finite values.")

    return arrays, metadata
