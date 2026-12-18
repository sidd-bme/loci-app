"""Safe, bounded Windows x64 unpacker and base verifier for reviewed uv and CPython archives."""

from __future__ import annotations

import errno
import hashlib
import io
import os
import stat
import tarfile
import zipfile
import zlib
from collections import deque
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, closing, contextmanager, nullcontext, suppress
from pathlib import Path

from .runtime_provision_assets import Asset
from .windows_paths import extended_local_path, validate_component

# Official GitHub Release asset sizes and SHA-256 fingerprints.
UV = Asset(
    "uv-x86_64-pc-windows-msvc.zip",
    23572531,
    "fe0c7815acf4fc45f8a5eff58ed3cf7ae2e15c3cf1dceadbd10c816ec1690cc1",
    "https://github.com/astral-sh/uv/releases/download/0.11.7/uv-x86_64-pc-windows-msvc.zip",
)
PYTHON = Asset(
    "cpython-3.12.13+20260414-x86_64-pc-windows-msvc-install_only_stripped.tar.gz",
    21843913,
    "d785d2e901a8194dcdb8c23c2b37a46ed84fdc04e87398dc5b832644330de71e",
    "https://github.com/astral-sh/python-build-standalone/releases/download/20260414/"
    "cpython-3.12.13%2B20260414-x86_64-pc-windows-msvc-install_only_stripped.tar.gz",
)
UV_BINARY_SHA256 = "831730243cf7bbd496ff96353dcdba6f5d4dcbd22576af398130381ab44ac160"
PYTHON_SHA256 = "0dfbe445df3da9f94456d4e91d8feda5af587fe3cfb748e4c9fb62544909d385"
BASE_SHA256 = "648f443e7c62abda7c6cf8c2127e0e8f4392e4818ffb9492ac5d09778b63437c"

_CHUNK_BYTES = 1024 * 1024
_MAX_ARCHIVE_BYTES = 64 * 1024 * 1024
_MAX_UV_ENTRIES = 32
_MAX_UV_BYTES = 96 * 1024 * 1024
_MAX_PYTHON_FILES = 5000
_MAX_PYTHON_FILE_BYTES = 32 * 1024 * 1024
_MAX_PYTHON_BYTES = 128 * 1024 * 1024
_MAX_TREE_DEPTH = 16


def _poll(check: Callable[[], None] | None) -> None:
    if check is not None:
        check()


def _validate_component_name(name: str) -> None:
    validate_component(name)
    if "\x7f" in name:
        raise ValueError("Unsafe path component in runtime archive or tree.")
    try:
        name.encode("utf-8")
    except UnicodeEncodeError:
        raise ValueError("Non-UTF-8 path component in runtime archive or tree.") from None


def _windows_files():
    from . import windows_files as wf

    return wf


def _posix_open_dir(path: Path, *, parent_fd: int | None = None, name: str | None = None) -> int:
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    try:
        if parent_fd is None:
            fd = os.open(path, flags)
        else:
            assert name is not None
            fd = os.open(name, flags, dir_fd=parent_fd)
    except (InterruptedError, TimeoutError):
        raise
    except OSError as exc:
        if exc.errno in {errno.ENOENT, errno.ENOTDIR, errno.ELOOP}:
            raise ValueError(f"Required ordinary directory is unavailable: {path}") from None
        raise
    try:
        info = os.fstat(fd)
        if not stat.S_ISDIR(info.st_mode):
            raise ValueError(f"Expected a regular directory: {path}")
    except BaseException:
        os.close(fd)
        raise
    return fd


def _posix_open_regular(parent_fd: int, name: str, root_dev: int | None = None) -> int:
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    try:
        fd = os.open(name, flags, dir_fd=parent_fd)
    except (InterruptedError, TimeoutError):
        raise
    except OSError as exc:
        if exc.errno in {errno.ENOENT, errno.EISDIR, errno.ELOOP, errno.ENOTDIR}:
            raise ValueError(f"Required regular file is unavailable: {name}") from None
        raise
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise ValueError(f"Expected an ordinary single-link regular file: {name}")
        if root_dev is not None and info.st_dev != root_dev:
            raise ValueError(f"External file rejected outside target volume: {name}")
    except BaseException:
        os.close(fd)
        raise
    return fd


def _create_dir(parent_fd: int, name: str) -> int:
    _validate_component_name(name)
    if os.name == "nt":
        import msvcrt

        wf = _windows_files()
        try:
            return wf._open(
                msvcrt.get_osfhandle(parent_fd),
                name,
                wf._TRAVERSE | wf._READ_ATTRIBUTES,
                wf._SHARE_READ,
                wf._CREATE,
                wf._DIRECTORY,
            )
        except FileExistsError:
            raise ValueError(f"Conflicting directory already exists: {name}") from None
    try:
        os.mkdir(name, 0o700, dir_fd=parent_fd)
    except FileExistsError:
        raise ValueError(f"Conflicting directory already exists: {name}") from None
    return _posix_open_dir(Path(name), parent_fd=parent_fd, name=name)


def _open_existing_dir(parent_fd: int, name: str, root_dev: int) -> int:
    _validate_component_name(name)
    if os.name == "nt":
        import msvcrt

        wf = _windows_files()
        fd = wf._open(
            msvcrt.get_osfhandle(parent_fd),
            name,
            wf._TRAVERSE | wf._READ_ATTRIBUTES,
            wf._SHARE_READ,
            wf._OPEN,
            wf._DIRECTORY,
        )
    else:
        fd = _posix_open_dir(Path(name), parent_fd=parent_fd, name=name)
    try:
        info = os.fstat(fd)
        if not stat.S_ISDIR(info.st_mode) or info.st_dev != root_dev:
            raise ValueError(f"Unexpected directory identity: {name}")
    except BaseException:
        os.close(fd)
        raise
    return fd


def _create_file(parent_fd: int, name: str) -> int:
    _validate_component_name(name)
    if os.name == "nt":
        import msvcrt

        wf = _windows_files()
        try:
            return wf._open(
                msvcrt.get_osfhandle(parent_fd),
                name,
                wf._READ | wf._WRITE,
                wf._SHARE_READ,
                wf._CREATE,
                wf._NON_DIRECTORY,
            )
        except FileExistsError:
            raise ValueError(f"Conflicting file already exists: {name}") from None
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
    try:
        return os.open(name, flags, 0o600, dir_fd=parent_fd)
    except FileExistsError:
        raise ValueError(f"Conflicting file already exists: {name}") from None


def _open_regular_child(parent_fd: int, name: str, root_dev: int) -> int:
    _validate_component_name(name)
    if os.name == "nt":
        wf = _windows_files()
        try:
            fd = wf.open_regular(parent_fd, name)
        except FileNotFoundError:
            raise ValueError(f"Required regular file is missing: {name}") from None
        try:
            if os.fstat(fd).st_dev != root_dev:
                raise ValueError(f"External file rejected outside target volume: {name}")
        except BaseException:
            os.close(fd)
            raise
        return fd
    return _posix_open_regular(parent_fd, name, root_dev=root_dev)


def _list_dir_names(dir_path: Path, dir_fd: int) -> list[str]:
    if os.name == "nt":
        with os.scandir(dir_path) as entries:
            return [entry.name for entry in entries]
    with os.scandir(dir_fd) as entries:
        return [entry.name for entry in entries]


@contextmanager
def _pin_directory(path: Path, *, private: bool = False):
    path = Path(path)
    if os.name == "nt":
        wf = _windows_files()
        try:
            with wf.directory(path, create_leaf=False, private_leaf=private) as pinned:
                ext = extended_local_path(path)
                if not os.path.samestat(ext.lstat(), os.fstat(pinned.fd)):
                    raise ValueError(f"Directory changed during inspection: {path}")
                yield pinned.fd, ext, os.fstat(pinned.fd).st_dev, pinned.verify
        except FileNotFoundError:
            raise ValueError(f"Required directory does not exist: {path}") from None
    else:
        if path.is_symlink():
            raise ValueError(f"Symbolic link directory is not permitted: {path}")
        fd = _posix_open_dir(path)
        try:
            info = os.fstat(fd)
            current = path.lstat()
            if stat.S_ISLNK(current.st_mode) or not os.path.samestat(current, info):
                raise ValueError(f"Directory changed during inspection: {path}")

            def _verify() -> None:
                latest = path.lstat()
                if stat.S_ISLNK(latest.st_mode) or not os.path.samestat(latest, info):
                    raise ValueError(f"Directory changed during operation: {path}")

            yield fd, path, info.st_dev, _verify
        finally:
            os.close(fd)


def _hash_open_regular(
    fd: int,
    *,
    expected_size: int | None = None,
    max_size: int | None = None,
    check: Callable[[], None] | None = None,
) -> tuple[bytes, int]:
    """Read and SHA-256 hash an already pinned, single-link regular file descriptor."""
    try:
        stream = os.fdopen(fd, "rb")
    except BaseException:
        os.close(fd)
        raise
    with stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise ValueError("Expected an ordinary single-link regular file.")
        if expected_size is not None and info.st_size != expected_size:
            raise ValueError("File size differs from the reviewed expectation.")
        if max_size is not None and info.st_size > max_size:
            raise ValueError("File exceeds the allowed size bound.")
        digest = hashlib.sha256()
        total = 0
        limit = expected_size if expected_size is not None else info.st_size
        while True:
            if total:
                _poll(check)
            chunk = stream.read(min(_CHUNK_BYTES, limit + 1 - total))
            if not chunk:
                break
            total += len(chunk)
            if total > limit:
                raise ValueError("File grew while being verified.")
            digest.update(chunk)
        if total != info.st_size or stream.read(1):
            raise ValueError("File changed while being verified.")
        return digest.digest(), total


def _read_verified_archive(cache: Path, asset: Asset, check: Callable[[], None]) -> bytes:
    """Open, size-check, and SHA-256-verify a cached archive through one locked stream."""
    _poll(check)
    _validate_component_name(asset.name)
    if asset.size <= 0 or asset.size > _MAX_ARCHIVE_BYTES:
        raise ValueError("Archive size specification is out of bounds.")
    with _pin_directory(cache, private=False) as (cache_fd, _cache_path, cache_dev, verify_cache):
        fd = _open_regular_child(cache_fd, asset.name, cache_dev)
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                raise ValueError(f"Cached archive must be a single-link regular file: {asset.name}")
            if info.st_size != asset.size:
                raise ValueError(f"Cached archive size mismatch for {asset.name}.")
            digest = hashlib.sha256()
            buf = bytearray()
            remaining = asset.size
            while remaining > 0:
                _poll(check)
                chunk = stream.read(min(_CHUNK_BYTES, remaining))
                if not chunk:
                    raise ValueError(f"Cached archive truncated while reading {asset.name}.")
                digest.update(chunk)
                buf.extend(chunk)
                remaining -= len(chunk)
            if stream.read(1) or len(buf) != asset.size:
                raise ValueError(f"Cached archive changed while reading {asset.name}.")
            if digest.hexdigest() != asset.sha256:
                raise ValueError(f"Cached archive SHA-256 mismatch for {asset.name}.")
        verify_cache()
        return bytes(buf)


def _extract_uv(stage_fd: int, stage_dev: int, data: bytes, check: Callable[[], None]) -> None:
    _poll(check)
    try:
        archive = zipfile.ZipFile(io.BytesIO(data), mode="r")
    except zipfile.BadZipFile:
        raise ValueError("Invalid Windows uv zip archive.") from None
    with archive:
        infos = archive.infolist()
        if not infos or len(infos) > _MAX_UV_ENTRIES:
            raise ValueError("Windows uv archive has an unexpected member count.")
        seen_folded: set[str] = set()
        uv_info: zipfile.ZipInfo | None = None
        for info in infos:
            _poll(check)
            if info.flag_bits & 0x1:
                raise ValueError("Encrypted entries are not permitted in uv archive.")
            if info.is_dir() or info.filename.endswith("/"):
                raise ValueError("Unexpected directory entry in uv archive.")
            mode = info.external_attr >> 16
            file_type = stat.S_IFMT(mode)
            if file_type not in (0, stat.S_IFREG):
                raise ValueError("Non-regular entry is not permitted in uv archive.")
            _validate_component_name(info.filename)
            folded = info.filename.casefold()
            if folded in seen_folded:
                raise ValueError("Duplicate or case-aliased entry in uv archive.")
            seen_folded.add(folded)
            if info.file_size < 0 or info.file_size > _MAX_UV_BYTES:
                raise ValueError("Entry size exceeds limit in uv archive.")
            if info.filename == "uv.exe":
                uv_info = info
        if uv_info is None or uv_info.file_size <= 0:
            raise ValueError("Windows uv archive does not contain uv.exe.")

        written = 0
        digest = hashlib.sha256()
        dst_fd = _create_file(stage_fd, "uv.exe")
        mode_str = "w+b" if os.name == "nt" else "wb"
        try:
            with archive.open(uv_info, "r") as src, os.fdopen(dst_fd, mode_str) as dst:
                dst_fd = -1
                while True:
                    _poll(check)
                    chunk = src.read(min(_CHUNK_BYTES, uv_info.file_size + 1 - written))
                    if not chunk:
                        break
                    written += len(chunk)
                    if written > uv_info.file_size or written > _MAX_UV_BYTES:
                        raise ValueError("Extracted uv.exe exceeded declared or bounded size.")
                    digest.update(chunk)
                    dst.write(chunk)
                dst.flush()
        except (InterruptedError, TimeoutError):
            raise
        except (zipfile.BadZipFile, zlib.error, EOFError, NotImplementedError, OSError):
            raise ValueError("Failed to read uv.exe from Windows uv archive.") from None
        finally:
            if dst_fd >= 0:
                os.close(dst_fd)

        if written != uv_info.file_size or digest.hexdigest() != UV_BINARY_SHA256:
            raise ValueError("Extracted uv.exe differs from its reviewed SHA-256 identity.")

    verify_fd = _open_regular_child(stage_fd, "uv.exe", stage_dev)
    disk_digest, disk_size = _hash_open_regular(
        verify_fd, expected_size=written, max_size=_MAX_UV_BYTES, check=check
    )
    if disk_size != written or disk_digest.hex() != UV_BINARY_SHA256:
        raise ValueError("On-disk uv.exe differs from its reviewed SHA-256 identity.")


def _parse_python_member_parts(name: str) -> tuple[str, ...]:
    if (
        not isinstance(name, str)
        or not name.startswith("python/")
        or name.endswith("/")
        or "\\" in name
        or "\x00" in name
    ):
        raise ValueError("Unexpected member path in Windows CPython archive.")
    rel = name[len("python/") :]
    parts = tuple(rel.split("/"))
    if not parts or len(parts) > _MAX_TREE_DEPTH:
        raise ValueError("Windows CPython archive member exceeds allowed directory depth.")
    for part in parts:
        _validate_component_name(part)
    return parts


def _extract_python(stage_fd: int, stage_dev: int, data: bytes, check: Callable[[], None]) -> None:
    _poll(check)
    dir_stack: list[tuple[str, int]] = []
    created_dirs: set[tuple[str, ...]] = set()
    seen_paths: dict[tuple[str, ...], tuple[tuple[str, ...], bool]] = {}
    file_count = 0
    total_bytes = 0
    has_python_exe = False
    mode_str = "w+b" if os.name == "nt" else "wb"

    try:
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
            python_fd = _create_dir(stage_fd, "python")
            try:
                while True:
                    _poll(check)
                    try:
                        member = archive.next()
                    except (InterruptedError, TimeoutError):
                        raise
                    except (tarfile.TarError, EOFError, zlib.error, OSError):
                        raise ValueError("Corrupt or truncated Windows CPython archive.") from None
                    if member is None:
                        break

                    if (
                        not member.isreg()
                        or member.type not in (tarfile.REGTYPE, tarfile.AREGTYPE)
                        or member.linkname
                    ):
                        raise ValueError("Non-regular member is not permitted in CPython archive.")
                    if member.size < 0 or member.size > _MAX_PYTHON_FILE_BYTES:
                        raise ValueError("Member size exceeds limit in CPython archive.")

                    file_count += 1
                    if file_count > _MAX_PYTHON_FILES:
                        raise ValueError("CPython archive exceeds maximum allowed file count.")
                    if total_bytes + member.size > _MAX_PYTHON_BYTES:
                        raise ValueError(
                            "CPython archive exceeds maximum allowed uncompressed size."
                        )

                    parts = _parse_python_member_parts(member.name)

                    for depth in range(1, len(parts)):
                        prefix = parts[:depth]
                        folded_prefix = tuple(part.casefold() for part in prefix)
                        existing = seen_paths.get(folded_prefix)
                        if existing is not None:
                            prev_exact, prev_is_dir = existing
                            if not prev_is_dir or prev_exact != prefix:
                                raise ValueError(
                                    "CPython archive contains conflicting or aliased paths."
                                )
                        else:
                            seen_paths[folded_prefix] = (prefix, True)

                    folded_file = tuple(part.casefold() for part in parts)
                    if folded_file in seen_paths:
                        raise ValueError(
                            "CPython archive contains duplicate or case-aliased entries."
                        )
                    seen_paths[folded_file] = (parts, False)

                    dir_parts = parts[:-1]
                    common = 0
                    while (
                        common < len(dir_stack)
                        and common < len(dir_parts)
                        and dir_stack[common][0] == dir_parts[common]
                    ):
                        common += 1
                    while len(dir_stack) > common:
                        _, old_fd = dir_stack.pop()
                        os.close(old_fd)
                    for depth in range(common, len(dir_parts)):
                        parent_fd = dir_stack[-1][1] if dir_stack else python_fd
                        comp = dir_parts[depth]
                        prefix = dir_parts[: depth + 1]
                        if prefix in created_dirs:
                            child_fd = _open_existing_dir(parent_fd, comp, stage_dev)
                        else:
                            child_fd = _create_dir(parent_fd, comp)
                            created_dirs.add(prefix)
                        dir_stack.append((comp, child_fd))

                    parent_fd = dir_stack[-1][1] if dir_stack else python_fd
                    src = archive.extractfile(member)
                    if src is None:
                        raise ValueError("Cannot read regular member from CPython archive.")

                    written = 0
                    dst_fd = _create_file(parent_fd, parts[-1])
                    try:
                        with src, os.fdopen(dst_fd, mode_str) as dst:
                            dst_fd = -1
                            while True:
                                if written:
                                    _poll(check)
                                chunk = src.read(min(_CHUNK_BYTES, member.size + 1 - written))
                                if not chunk:
                                    break
                                written += len(chunk)
                                if (
                                    written > member.size
                                    or total_bytes + written > _MAX_PYTHON_BYTES
                                ):
                                    raise ValueError(
                                        "CPython archive member exceeded declared or total size."
                                    )
                                dst.write(chunk)
                    except (InterruptedError, TimeoutError):
                        raise
                    except (tarfile.TarError, EOFError, zlib.error, OSError):
                        raise ValueError("Failed to extract member from CPython archive.") from None
                    finally:
                        if dst_fd >= 0:
                            os.close(dst_fd)

                    if written != member.size:
                        raise ValueError("CPython archive member was truncated.")
                    total_bytes += written
                    if parts == ("python.exe",):
                        has_python_exe = True
            finally:
                while dir_stack:
                    _, old_fd = dir_stack.pop()
                    os.close(old_fd)
                os.close(python_fd)
    except (InterruptedError, TimeoutError):
        raise
    except (tarfile.TarError, EOFError, zlib.error, OSError):
        raise ValueError("Invalid Windows CPython tar.gz archive.") from None

    if file_count == 0 or not has_python_exe:
        raise ValueError("CPython archive is missing python/python.exe.")


def _open_tree_entry(path: Path, parent_fd: int, name: str, root_dev: int):
    """Pin one child against both its directory entry and the installation volume."""
    windows = os.name == "nt"
    try:
        current = os.lstat(path / name) if windows else os.lstat(name, dir_fd=parent_fd)
    except (InterruptedError, TimeoutError):
        raise
    except OSError:
        raise ValueError("Cannot inspect runtime tree entry.") from None
    if windows and current.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise ValueError("Runtime tree contains a link or reparse point.")
    if stat.S_ISLNK(current.st_mode):
        raise ValueError("Runtime tree contains a symbolic link.")
    is_dir = stat.S_ISDIR(current.st_mode)
    if not (is_dir or stat.S_ISREG(current.st_mode)):
        raise ValueError("Runtime tree contains an unsupported entry type.")
    if windows:
        import msvcrt

        wf = _windows_files()
        try:
            fd = wf._open(
                msvcrt.get_osfhandle(parent_fd),
                name,
                (wf._TRAVERSE | wf._READ_ATTRIBUTES) if is_dir else wf._READ,
                wf._SHARE_READ,
                wf._OPEN,
                wf._DIRECTORY if is_dir else wf._NON_DIRECTORY,
            )
        except (InterruptedError, TimeoutError):
            raise
        except OSError:
            raise ValueError("Cannot open runtime tree entry.") from None
    elif is_dir:
        fd = _posix_open_dir(path / name, parent_fd=parent_fd, name=name)
    else:
        fd = _posix_open_regular(parent_fd, name, root_dev=root_dev)
    try:
        held = os.fstat(fd)
        if not os.path.samestat(current, held) or held.st_dev != root_dev:
            raise ValueError("Runtime tree entry changed or left its volume.")
        return fd, held
    except BaseException:
        os.close(fd)
        raise


_OPEN_AHEAD = 4


def _verification_pool():
    if os.name == "nt":
        return ThreadPoolExecutor(max_workers=_OPEN_AHEAD)
    return nullcontext()


def _pinned_entries(pool, path, parent_fd, names, root_dev, check):
    """Overlap slow NTFS opens. Hashing, budget accounting and polling stay on one thread."""
    if pool is None or len(names) == 1:
        for name in names:
            _poll(check)
            yield name, _open_tree_entry(path, parent_fd, name, root_dev)
        return

    # Pending handles belong to this directory until yielded. Always drain
    # before closing the parent, including on cancellation or a bad sibling.
    pending = deque()
    remaining = iter(names)
    try:
        for name in names:
            _poll(check)
            while len(pending) < _OPEN_AHEAD and (sibling := next(remaining, None)) is not None:
                pending.append(pool.submit(_open_tree_entry, path, parent_fd, sibling, root_dev))
            yield name, pending.popleft().result()
    finally:
        for future in pending:
            if not future.cancel():
                with suppress(Exception):
                    os.close(future.result()[0])


def _tree_digest(base: Path, check: Callable[[], None] | None, *, site: bool, cuda=False) -> str:
    """Hash pinned base and site trees with the same relative-name and byte encoding."""
    _poll(check)
    max_files = 65_000 if site else _MAX_PYTHON_FILES
    max_file_bytes = 1536 * 1024**2 if site else _MAX_PYTHON_FILE_BYTES
    max_total_bytes = 3 * 1024**3 if site else _MAX_PYTHON_BYTES
    if site and cuda:
        # The CUDA wheel contains multiple independently verified NVIDIA DLLs.
        max_file_bytes = 3 * 1024**3
        max_total_bytes = 9 * 1024**3
    max_depth = 32 if site else _MAX_TREE_DEPTH
    entries: list[tuple[str, bytes]] = []
    python_exe_sha: str | None = None
    total_bytes = 0

    with _pin_directory(base, private=False) as (root_fd, root_path, root_dev, verify_root):

        def walk(dir_path: Path, dir_fd: int, rel_parts: tuple[str, ...]) -> None:
            nonlocal python_exe_sha, total_bytes
            _poll(check)
            if len(rel_parts) >= max_depth:
                raise ValueError("Runtime tree exceeds maximum allowed depth.")

            names = _list_dir_names(dir_path, dir_fd)
            if not names:
                raise ValueError("Runtime tree contains an unexpected empty directory.")

            seen_folded: set[str] = set()
            for name in names:
                _validate_component_name(name)
                folded = name.casefold()
                if folded in seen_folded:
                    raise ValueError("Runtime tree contains duplicate case-aliased entries.")
                seen_folded.add(folded)

            with closing(
                _pinned_entries(pool, dir_path, dir_fd, sorted(names), root_dev, check)
            ) as opened:
                for name, (fd, held) in opened:
                    child_rel = (*rel_parts, name)
                    if stat.S_ISDIR(held.st_mode):
                        try:
                            walk(dir_path / name, fd, child_rel)
                        finally:
                            os.close(fd)
                    else:
                        if len(entries) >= max_files:
                            os.close(fd)
                            raise ValueError("Runtime tree exceeds maximum allowed file count.")
                        if held.st_nlink != 1:
                            os.close(fd)
                            raise ValueError("Runtime tree contains a hard-linked file.")
                        if held.st_size > max_file_bytes:
                            os.close(fd)
                            raise ValueError("Runtime tree file exceeds allowed size bound.")
                        if total_bytes + held.st_size > max_total_bytes:
                            os.close(fd)
                            raise ValueError("Runtime tree exceeds maximum allowed total size.")
                        file_hash, file_size = _hash_open_regular(
                            fd,
                            expected_size=held.st_size,
                            max_size=max_file_bytes,
                            check=check,
                        )
                        total_bytes += file_size
                        if total_bytes > max_total_bytes:
                            raise ValueError("Runtime tree exceeds maximum allowed total size.")
                        rel_posix = "/".join(child_rel)
                        if rel_posix == "python.exe":
                            python_exe_sha = file_hash.hex()
                        # uv writes machine-dependent launcher hashes and cache origins
                        # here. Bind the filenames, hash every executable/importable file.
                        if (
                            site
                            and len(child_rel) == 2
                            and child_rel[0].endswith(".dist-info")
                            and name in {"RECORD", "uv_cache.json", "direct_url.json"}
                        ):
                            file_hash = bytes(32)
                        entries.append((rel_posix, file_hash))

        with _verification_pool() as pool:
            walk(root_path, root_fd, ())
        verify_root()

    _poll(check)
    if not site and python_exe_sha != PYTHON_SHA256:
        raise ValueError("Base python.exe differs from the reviewed CPython distribution.")

    tree_hash = hashlib.sha256()
    for rel_posix, raw_hash in sorted(entries, key=lambda item: item[0]):
        tree_hash.update(rel_posix.encode("utf-8") + b"\0" + raw_hash)
    return tree_hash.hexdigest()


def site_digest(site: Path, check: Callable[[], None] | None = None, *, cuda=False) -> str:
    """Measure a wheel-only installation before it is added to sys.path."""
    return _tree_digest(site, check, site=True, cuda=cuda)


def verify_base(base: Path, check: Callable[[], None] | None = None) -> str:
    """Verify the complete unpacked Windows CPython base tree and return BASE_SHA256."""
    digest = _tree_digest(base, check, site=False)
    if digest != BASE_SHA256:
        raise ValueError("Runtime tree differs from the reviewed CPython distribution.")
    return digest


def unpack_windows(cache: Path, stage: Path, check: Callable[[], None]) -> None:
    """Verify cached Windows archives and unpack uv.exe and python/ into an empty stage."""
    _poll(check)
    cache = Path(cache)
    stage = Path(stage)

    with ExitStack() as stack:
        stage_fd, stage_path, stage_dev, verify_stage = stack.enter_context(
            _pin_directory(stage, private=True)
        )
        if _list_dir_names(stage_path, stage_fd):
            raise ValueError("Staging directory must be empty.")

        uv_bytes = _read_verified_archive(cache, UV, check)
        python_bytes = _read_verified_archive(cache, PYTHON, check)

        _extract_uv(stage_fd, stage_dev, uv_bytes, check)
        del uv_bytes

        _extract_python(stage_fd, stage_dev, python_bytes, check)
        del python_bytes

        verify_base(stage / "python", check=check)

        stage_names = _list_dir_names(stage_path, stage_fd)
        if set(stage_names) != {"uv.exe", "python"} or len(stage_names) != 2:
            raise ValueError("Staging directory contains unexpected entries.")
        verify_stage()
    _poll(check)
