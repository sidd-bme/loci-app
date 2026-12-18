"""Shared handle-relative filesystem operations on fixed local Windows x64 NTFS volumes.

NtCreateFile creates the stage and its handle in one call. Every subsequent
mutation names either that handle or one component relative to a held parent.
See Microsoft Learn's NtCreateFile, FILE_RENAME_INFORMATION and FILE_DISPOSITION_INFORMATION.
"""

import ctypes as ct
import hashlib
import msvcrt
import os
import re
import stat
import time
import uuid
from contextlib import ExitStack, contextmanager, suppress
from ctypes import wintypes as w
from pathlib import Path

from .windows_paths import (
    extended_local_path,
    local_io_path,
    validate_component,
    validate_windows_path,
)

_kernel = ct.WinDLL("kernel32", use_last_error=True)
_nt = ct.WinDLL("ntdll")
_advapi = ct.WinDLL("advapi32", use_last_error=True)


def _api(dll, name, result, *arguments):
    function = getattr(dll, name)
    function.restype = result
    function.argtypes = arguments
    return function


class _UnicodeString(ct.Structure):
    _fields_ = [("length", w.USHORT), ("maximum", w.USHORT), ("buffer", w.LPWSTR)]


class _Attributes(ct.Structure):
    _fields_ = [
        ("length", w.ULONG),
        ("parent", w.HANDLE),
        ("name", ct.POINTER(_UnicodeString)),
        ("flags", w.ULONG),
        ("security", w.LPVOID),
        ("quality", w.LPVOID),
    ]


class _IoStatus(ct.Structure):
    _fields_ = [("status", w.LPVOID), ("information", ct.c_size_t)]


class _Rename(ct.Structure):
    _fields_ = [
        ("replace", w.DWORD),
        ("parent", w.HANDLE),
        ("length", w.DWORD),
        ("filename", w.WCHAR * 1),
    ]


_create = _api(
    _nt,
    "NtCreateFile",
    w.LONG,
    ct.POINTER(w.HANDLE),
    w.DWORD,
    ct.POINTER(_Attributes),
    ct.POINTER(_IoStatus),
    w.LPVOID,
    w.ULONG,
    w.ULONG,
    w.ULONG,
    w.ULONG,
    w.LPVOID,
    w.ULONG,
)
_dos_error = _api(_nt, "RtlNtStatusToDosError", w.ULONG, w.LONG)
_close = _api(_kernel, "CloseHandle", w.BOOL, w.HANDLE)
_drive_type = _api(_kernel, "GetDriveTypeW", w.UINT, w.LPCWSTR)
_volume = _api(
    _kernel,
    "GetVolumeInformationByHandleW",
    w.BOOL,
    w.HANDLE,
    w.LPWSTR,
    w.DWORD,
    w.LPDWORD,
    w.LPDWORD,
    w.LPDWORD,
    w.LPWSTR,
    w.DWORD,
)
_final_name = _api(
    _kernel,
    "GetFinalPathNameByHandleW",
    w.DWORD,
    w.HANDLE,
    w.LPWSTR,
    w.DWORD,
    w.DWORD,
)
_set_info = _api(
    _nt,
    "NtSetInformationFile",
    w.LONG,
    w.HANDLE,
    ct.POINTER(_IoStatus),
    w.LPVOID,
    w.ULONG,
    ct.c_int,
)
_security = _api(
    _advapi,
    "ConvertStringSecurityDescriptorToSecurityDescriptorW",
    w.BOOL,
    w.LPCWSTR,
    w.DWORD,
    ct.POINTER(w.LPVOID),
    w.LPDWORD,
)
_free = _api(_kernel, "LocalFree", w.HANDLE, w.HANDLE)

_READ = 0x80000000
_WRITE = 0x40000000
_DELETE = 0x10000
_SYNC = 0x100000
_READ_ATTRIBUTES = 0x80
_TRAVERSE = 0x20
_SHARE_READ = 1
_SHARE_WRITE = 2
_SHARE_ALL = 7
_OPEN = 1
_CREATE = 2
_DIRECTORY = 1
_WRITE_THROUGH = 2
_NON_DIRECTORY = 0x40
_OPEN_REPARSE_POINT = 0x200000
_SYNCHRONOUS_IO_NONALERT = 0x20


def _checked(ok):
    if not ok:
        raise ct.WinError(ct.get_last_error())


def _open(parent, name, access, share, disposition, kind, security=None):
    if parent is not None:
        validate_component(name)
    length = len(name.encode("utf-16-le"))
    if not length or length > 65532:
        raise ValueError("Invalid Windows path component length")
    string = _UnicodeString(length, length + 2, name)
    flags = 0x40  # OBJ_CASE_INSENSITIVE
    if parent is not None:
        flags |= 0x1000  # OBJ_DONT_REPARSE during single-component lookup
    attributes = _Attributes(
        ct.sizeof(_Attributes), parent, ct.pointer(string), flags, security, None
    )
    if kind == _DIRECTORY and disposition == _CREATE:
        # NTFS write-through metadata applies to the eventual directory rename.
        options = _DIRECTORY | _WRITE_THROUGH
    else:
        # Open the reparse point itself, then verify type and attributes by
        # handle. No FILE_DIRECTORY_FILE hint is needed to inspect an ancestor.
        options = _OPEN_REPARSE_POINT
        if kind == _NON_DIRECTORY:
            options |= _NON_DIRECTORY
    handle = w.HANDLE()
    status = _create(
        ct.byref(handle),
        access | _SYNC,
        ct.byref(attributes),
        ct.byref(_IoStatus()),
        None,
        0,
        share,
        disposition,
        options | _SYNCHRONOUS_IO_NONALERT,
        None,
        0,
    )
    if status < 0:
        raise ct.WinError(_dos_error(status))
    # The CRT descriptor takes ownership of the handle and supplies os.fstat
    # and binary streams with the same semantics as the shared TIFF writer.
    writable = bool(access & _WRITE)
    try:
        fd = msvcrt.open_osfhandle(handle.value, os.O_BINARY | (os.O_RDWR if writable else 0))
    except BaseException:
        _close(handle)
        raise
    try:
        info = os.fstat(fd)
        is_dir = stat.S_ISDIR(info.st_mode)
        is_file = stat.S_ISREG(info.st_mode)
        ordinary_kind = (is_dir and kind != _NON_DIRECTORY) or (is_file and kind != _DIRECTORY)
        if (
            info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT
            or not ordinary_kind
            or not info.st_ino
        ):
            raise ValueError("Loci requires ordinary local files and directories")
        return fd
    except BaseException:
        os.close(fd)
        raise


def _keep(stack, fd):
    stack.callback(os.close, fd)
    return fd


def _root(stack, path):
    if _drive_type(path.anchor) != 3:  # DRIVE_FIXED
        raise ValueError("Loci requires a fixed local NTFS drive")
    root = _keep(
        stack,
        _open(
            None,
            "\\??\\" + path.anchor,
            _TRAVERSE | _READ_ATTRIBUTES,
            _SHARE_ALL,
            _OPEN,
            _DIRECTORY,
        ),
    )
    handle = msvcrt.get_osfhandle(root)
    filesystem = ct.create_unicode_buffer(32)
    _checked(_volume(handle, None, 0, None, None, None, filesystem, len(filesystem)))
    # VOLUME_NAME_GUID identifies local volumes. Require the drive letter to
    # denote the volume root itself (no network redirects or SUBST aliases).
    final = ct.create_unicode_buffer(128)
    count = _final_name(handle, final, len(final), 1)
    if (
        filesystem.value != "NTFS"
        or not 0 < count < len(final)
        or not re.fullmatch(r"\\\\\?\\Volume\{[0-9a-fA-F-]{36}\}\\", final.value)
    ):
        raise ValueError("Loci requires a direct drive letter on local NTFS")
    return root


def _pin_parent(stack, path, bindings):
    parent = _root(stack, path)
    directory = Path(path.anchor)
    bindings.append((directory, os.fstat(parent)))
    for part in path.parts[1:-1]:
        # Excluding write and delete sharing keeps each ordinary ancestor in
        # place. Children can still be created independently in the directory.
        parent = _keep(
            stack,
            _open(
                msvcrt.get_osfhandle(parent),
                part,
                _TRAVERSE | _READ_ATTRIBUTES,
                _SHARE_READ,
                _OPEN,
                _DIRECTORY,
            ),
        )
        directory = directory / part
        bindings.append((directory, os.fstat(parent)))
    return parent


def _set_file_info(fd, info, info_class):
    status = _set_info(
        msvcrt.get_osfhandle(fd), ct.byref(_IoStatus()), ct.byref(info), ct.sizeof(info), info_class
    )
    if status < 0:
        raise ct.WinError(_dos_error(status))


def _delete_on_close(fd, *, readonly=False):
    if readonly:
        # FileDispositionInformationEx. Ignore read-only for this deletion
        # only, without changing attributes on any other file or alias.
        _set_file_info(fd, w.ULONG(0x01 | 0x10), 64)
        return
    delete = ct.c_ubyte(1)
    _set_file_info(fd, delete, 13)  # FileDispositionInformation


def rename(fd, name, *, replace=False):
    """Change only the last component in the same pinned directory."""
    validate_component(name)
    data = name.encode("utf-16-le")
    buffer = ct.create_string_buffer(ct.sizeof(_Rename) + len(data))
    info = _Rename.from_buffer(buffer)
    info.replace = int(replace)
    info.parent = None
    info.length = len(data)
    ct.memmove(ct.addressof(buffer) + _Rename.filename.offset, data, len(data))
    _set_file_info(fd, buffer, 10)  # FileRenameInformation


def _private_create(parent, name, kind, access):
    # A protected DACL at creation avoids a race with inherited permissions.
    # OW is OWNER RIGHTS. Grant inheritance only to children of a directory.
    flags = "OICI" if kind == _DIRECTORY else ""
    dacl = f"D:P(A;{flags};FA;;;OW)(A;{flags};FA;;;SY)"
    descriptor = w.LPVOID()
    _checked(_security(dacl, 1, ct.byref(descriptor), None))
    try:
        return _open(
            msvcrt.get_osfhandle(parent), name, access, _SHARE_READ, _CREATE, kind, descriptor
        )
    finally:
        _free(descriptor)


def create_directory(parent, name):
    return _private_create(parent, name, _DIRECTORY, _READ | _DELETE)


def reopen_owned_directory(parent, name, created):
    fd = _open(msvcrt.get_osfhandle(parent), name, _READ | _DELETE, _SHARE_READ, _OPEN, _DIRECTORY)
    if not os.path.samestat(created, os.fstat(fd)):
        os.close(fd)
        raise ValueError("The original directory is unavailable for cleanup")
    return fd


def open_regular(parent, name, *, remove=False):
    """Pin a single file. Links, writers and replacement are excluded during use."""
    access = _READ | (_DELETE if remove else 0)
    return _open_single(parent, name, access, _SHARE_READ)


def _publish_file(parent, fd, name, *, replace, check=None, wait_for_readers=False):
    """Preserve the checked destination and staging handle across a short read."""
    original = None
    if replace:
        try:
            original = file_info(parent, name)
        except FileNotFoundError:
            replace = False
    # A supervisor polling progress holds a short no-delete pin. NTFS can
    # report either ACCESS_DENIED or SHARING_VIOLATION during the rename.
    # Only mutable records opt in. Never retry against a different target.
    delay = 0.002
    while True:
        if check:
            check()
        try:
            rename(fd, name, replace=replace)
            return
        except OSError as exc:
            if (
                not wait_for_readers
                or original is None
                or getattr(exc, "winerror", None) not in (5, 32)
                or delay > 0.128
            ):
                raise
        time.sleep(delay)
        delay *= 2
        current = file_info(parent, name)
        if (
            not os.path.samestat(current, original)
            or current.st_size != original.st_size
            or current.st_mtime_ns != original.st_mtime_ns
            or current.st_ctime_ns != original.st_ctime_ns
        ):
            raise ValueError("The destination changed while awaiting publication")


def publish_written_file(parent, temporary, name, *, replace):
    """Flush a path-only encoder's output and rename it within the pinned parent."""
    fd = _open_single(parent, temporary, _READ | _WRITE | _DELETE, _SHARE_READ)
    try:
        if not os.fstat(fd).st_size:
            raise ValueError("The encoder wrote an empty file")
        os.fsync(fd)
        _publish_file(parent, fd, name, replace=replace)
    finally:
        os.close(fd)


def open_database(parent, name):
    """Allow SQLite readers and writers while pinning the database against replacement."""
    return _open_single(parent, name, _READ, _SHARE_READ | _SHARE_WRITE)


def _open_single(parent, name, access, share):
    fd = _open(msvcrt.get_osfhandle(parent), name, access, share, _OPEN, _NON_DIRECTORY)
    if os.fstat(fd).st_nlink != 1:
        os.close(fd)
        raise ValueError("A regular file without links is required")
    return fd


def file_info(parent, name):
    fd = open_regular(parent, name)
    try:
        return os.fstat(fd)
    finally:
        os.close(fd)


def remove_owned(parent, name, created):
    """Delete an ordinary single-link file only while holding its original identity."""
    try:
        fd = open_regular(parent, name, remove=True)
    except FileNotFoundError:
        return
    try:
        if not os.path.samestat(created, os.fstat(fd)):
            raise ValueError("A file changed before cleanup. Its replacement was left in place.")
        _delete_on_close(fd)
    finally:
        os.close(fd)


class Directory:
    """One stable local path, held by handle through verification and use."""

    def __init__(self, stack, path):
        validate_windows_path(path)
        self.stack = stack
        self.path = Path(path.anchor)
        self.fd = _root(stack, path)
        self.bindings = [(self.path, os.fstat(self.fd))]

    def child(self, name, *, create=False, private=True):
        validate_component(name)
        access = _TRAVERSE | _READ_ATTRIBUTES
        if private:
            access |= 0x20000  # READ_CONTROL, for owner and discretionary ACL
        if create:
            try:
                child = _private_create(self.fd, name, _DIRECTORY, access)
            except FileExistsError:
                create = False
        if not create:
            child = _open(
                msvcrt.get_osfhandle(self.fd), name, access, _SHARE_READ, _OPEN, _DIRECTORY
            )
        _keep(self.stack, child)
        if private:
            _check_private(child)
        self.fd = child
        self.path = self.path / name
        self.bindings.append((self.path, os.fstat(child)))
        return child

    def verify(self):
        for path, pinned in self.bindings:
            current = local_io_path(path).lstat()
            if (
                current.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT
                or not os.path.samestat(pinned, current)
            ):
                raise ValueError("The selected directory changed")


@contextmanager
def directory(path, *, create_leaf=False, private_leaf=False):
    with ExitStack() as stack:
        parent = Directory(stack, path)
        for index, part in enumerate(path.parts[1:], start=1):
            leaf = index == len(path.parts) - 1
            parent.child(part, create=leaf and create_leaf, private=leaf and private_leaf)
        parent.verify()
        yield parent


def export_directory_identity(path, device, inode):
    """Bind libuv's directory identity to the full CPython ID on one NTFS handle."""
    if not isinstance(path, str) or not all(
        isinstance(value, str) and re.fullmatch(r"0|[1-9][0-9]{0,19}", value)
        for value in (device, inode)
    ):
        raise ValueError("Invalid export directory identity")
    with directory(Path(path)) as folder:
        info = os.fstat(folder.fd)
        # libuv may use the DWORD serial. Ask Windows directly rather than
        # truncating either identity or comparing the file index in isolation.
        serial = w.DWORD()
        handle = msvcrt.get_osfhandle(folder.fd)
        _checked(_volume(handle, None, 0, ct.byref(serial), None, None, None, 0))
        if device not in (str(serial.value), str(info.st_dev)) or inode != str(info.st_ino):
            raise ValueError("The selected export directory changed")
        folder.verify()
        return {"device": str(info.st_dev), "inode": str(info.st_ino)}


def allocation_unit(parent):
    """Get the actual cluster allocation size for small files on the destination volume."""
    disk_free_space = _api(
        _kernel, "GetDiskFreeSpaceW", w.BOOL, w.LPCWSTR, w.LPDWORD, w.LPDWORD, w.LPDWORD, w.LPDWORD
    )
    sectors, sector_bytes = w.DWORD(), w.DWORD()
    with directory(parent):
        _checked(
            disk_free_space(parent.anchor, ct.byref(sectors), ct.byref(sector_bytes), None, None)
        )
    cluster_bytes = sectors.value * sector_bytes.value
    if cluster_bytes < 1:
        raise ValueError("Cannot determine the destination allocation unit")
    return cluster_bytes


def _visit_tree(folder, parent_fd, depth, *, remove):
    # Bound open handles by depth, not chunk count. Every mutation uses an
    # already checked handle. Never descend through a junction during cleanup.
    with os.scandir(folder) as entries:
        for entry in entries:
            current = os.lstat(entry.path)
            if current.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                raise ValueError("Staged output contains a linked entry")
            is_dir = stat.S_ISDIR(current.st_mode)
            if (is_dir and not depth) or (not is_dir and not stat.S_ISREG(current.st_mode)):
                raise ValueError("Staged output contains an unexpected entry")
            readonly = not is_dir and bool(
                current.st_file_attributes & stat.FILE_ATTRIBUTE_READONLY
            )
            access = _READ | (_DELETE if remove else 0 if is_dir or readonly else _WRITE)
            kind = _DIRECTORY if is_dir else _NON_DIRECTORY
            fd = _open(
                msvcrt.get_osfhandle(parent_fd), entry.name, access, _SHARE_READ, _OPEN, kind
            )
            try:
                held = os.fstat(fd)
                if not os.path.samestat(current, held) or (not is_dir and held.st_nlink != 1):
                    raise ValueError("Staged output contains a replaced or linked entry")
                if is_dir:
                    _visit_tree(entry.path, fd, depth - 1, remove=remove)
                elif readonly and not remove:
                    # ObjectTableWriter flushes before setting read-only. Do
                    # not reopen immutable tables for write or skip arbitrary
                    # read-only files. Verify the entire content identity.
                    if not re.fullmatch(r"[0-9a-f]{64}\.sqlite3", entry.name):
                        raise ValueError("Unexpected read-only artifact")
                    with os.fdopen(fd, "rb", closefd=False) as stream:
                        if hashlib.file_digest(stream, "sha256").hexdigest() != entry.name[:64]:
                            raise ValueError("A read-only object table changed")
                elif not remove:
                    os.fsync(fd)
                if remove:
                    _delete_on_close(fd, readonly=readonly)
            finally:
                os.close(fd)


def flush_tree(folder, stage_fd, *, max_depth):
    """Flush every staged file before the caller repeats its scientific checks."""
    if not os.path.samestat(folder.lstat(), os.fstat(stage_fd)):
        raise ValueError("Staged output changed before verification")
    _visit_tree(folder, stage_fd, max_depth, remove=False)


@contextmanager
def staged_tree(target, prefix, *, max_depth, reopen_parent=False):
    """For formats that require path-based libraries and nested files, e.g. Zarr."""
    validate_windows_path(target)
    with directory(target.parent) as parent:
        stage = target.with_name(prefix + uuid.uuid4().hex)
        location = extended_local_path(stage)
        # Readers that re-open every ancestor without FILE_SHARE_DELETE (e.g.
        # policy validation) cannot traverse a directory held for rename.
        # In that case pin it for reading first, then require the same file ID
        # on the exclusive rename handle. Never clean up a substituted tree.
        fd = (
            _private_create(parent.fd, stage.name, _DIRECTORY, _READ)
            if reopen_parent
            else create_directory(parent.fd, stage.name)
        )
        try:
            try:
                yield location, fd
            finally:
                if reopen_parent:
                    original = os.fstat(fd)
                    os.close(fd)
                    fd = None
                    fd = reopen_owned_directory(parent.fd, stage.name, original)
            parent.verify()
            if not os.path.samestat(location.lstat(), os.fstat(fd)):
                raise ValueError("Staged output changed before publication")
            # Created with FILE_WRITE_THROUGH. No file below it remains open.
            rename(fd, target.name)
        except BaseException:
            with suppress(OSError, ValueError):
                if fd is not None and os.path.samestat(location.lstat(), os.fstat(fd)):
                    _visit_tree(location, fd, max_depth, remove=True)
                    _delete_on_close(fd)
            raise
        finally:
            if fd is not None:
                os.close(fd)


@contextmanager
def staged_file(
    parent,
    name,
    *,
    replace=False,
    check=None,
    expected=None,
    wait_for_readers=False,
    discard_on_exit=False,
):
    """Flush, optionally re-hash, then publish the same locked file.

    The staged handle excludes other writers and renames. Failed or cancelled
    writes are discarded by handle. The final check precedes the only rename.
    """
    validate_component(name)
    temporary = ".loci-" + uuid.uuid4().hex + ".part"
    fd = _private_create(parent, temporary, _NON_DIRECTORY, _READ | _WRITE | _DELETE)
    published = False
    delete_pending = False
    try:
        # Large downloads can outlive the app. Let NTFS discard an unfinished
        # file if the worker is terminated without unwinding this context.
        if discard_on_exit:
            _delete_on_close(fd)
            delete_pending = True
        yield fd
        os.fsync(fd)
        if expected is not None:
            size, digest = expected
            if os.fstat(fd).st_size != size:
                raise ValueError("Staged file has an unexpected size")
            os.lseek(fd, 0, os.SEEK_SET)
            sha = hashlib.sha256()
            while chunk := os.read(fd, 1024 * 1024):
                if check:
                    check()
                sha.update(chunk)
            if sha.hexdigest() != digest:
                raise ValueError("Staged file checksum changed")
        if delete_pending:
            # NTFS can report zero links while deletion is pending. Keep that
            # protection through verification, then check the same held handle.
            _set_file_info(fd, ct.c_ubyte(0), 13)  # Clear FileDispositionInformation for rename.
            delete_pending = False
        if os.fstat(fd).st_nlink != 1:
            raise ValueError("Staged file acquired another link")
        # Never accept a directory, reparse point or hard-linked destination
        # for intentional repair. NtSetInformationFile does not follow a link.
        _publish_file(
            parent, fd, name, replace=replace, check=check, wait_for_readers=wait_for_readers
        )
        published = True
    finally:
        try:
            if not published and not delete_pending:
                _delete_on_close(fd)
        finally:
            os.close(fd)


_get_security = _api(
    _advapi,
    "GetSecurityInfo",
    w.DWORD,
    w.HANDLE,
    w.DWORD,
    w.DWORD,
    ct.POINTER(w.LPVOID),
    w.LPVOID,
    ct.POINTER(w.LPVOID),
    w.LPVOID,
    ct.POINTER(w.LPVOID),
)
_token_info = _api(
    _advapi, "GetTokenInformation", w.BOOL, w.HANDLE, w.DWORD, w.LPVOID, w.DWORD, w.LPDWORD
)
_get_ace = _api(_advapi, "GetAce", w.BOOL, w.LPVOID, w.DWORD, ct.POINTER(w.LPVOID))
_sid_string = _api(_advapi, "ConvertSidToStringSidW", w.BOOL, w.LPVOID, ct.POINTER(w.LPWSTR))


def _sid(sid):
    result = w.LPWSTR()
    _checked(_sid_string(sid, ct.byref(result)))
    try:
        return result.value
    finally:
        _free(ct.cast(result, w.LPVOID))


def check_confidential(fd):
    """Require a user-owned file with no grants outside the local trusted principals."""
    _check_private(fd, confidential=True)


def check_program(fd):
    """Also permit system and administrator ownership for a selected program."""
    _check_private(fd, installed_program=True)


def _check_private(fd, *, confidential=False, installed_program=False):
    """Require owner control, restricting reads too for confidential data."""
    owner, acl, descriptor = w.LPVOID(), w.LPVOID(), w.LPVOID()
    # SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION.
    error = _get_security(
        msvcrt.get_osfhandle(fd),
        1,
        5,
        ct.byref(owner),
        None,
        ct.byref(acl),
        None,
        ct.byref(descriptor),
    )
    if error:
        raise ct.WinError(error)
    try:
        # TokenUser with the Windows 10+ GetCurrentProcessToken pseudo-handle.
        # TOKEN_USER starts with a PSID followed by attributes, then the SID bytes.
        user = ct.create_string_buffer(256)
        _checked(_token_info(-4, 1, user, len(user), ct.byref(w.DWORD())))
        current = _sid(w.LPVOID.from_buffer(user))
        owners = {current}
        if installed_program:
            owners.update(("S-1-5-18", "S-1-5-32-544"))  # LocalSystem, Administrators
        if not owner or _sid(owner) not in owners or not acl:
            raise ValueError("The managed directory needs a private user account location")
        trusted = {current, "S-1-3-4", "S-1-5-18", "S-1-5-32-544"}
        forbidden = 0xFFFFFFFF if confidential else 0x500D0156
        count = w.WORD.from_address(acl.value + 4).value  # ACL.AceCount
        for index in range(count):
            ace = w.LPVOID()
            _checked(_get_ace(acl, index, ct.byref(ace)))
            kind, flags = (ct.c_ubyte * 2).from_address(ace.value)
            if flags & 8 or kind in (1, 6, 10, 12):  # inherit-only or denied
                continue
            # Reject unfamiliar grant types, or write/delete/owner/ACL rights
            # granted beyond the owner, System and local administrators.
            if kind != 0 or (
                w.DWORD.from_address(ace.value + 4).value & forbidden
                and _sid(ace.value + 8) not in trusted
            ):
                if confidential:
                    raise ValueError("Use a private file accessible only to the current account")
                raise ValueError("The managed directory must be privately writable")
    finally:
        _free(descriptor)


@contextmanager
def managed_directory(path, *, create=False):
    """Open the model home one component at a time, including missing parents."""
    with ExitStack() as stack:
        anchor = Directory(stack, path)
        for index, part in enumerate(path.parts[1:], start=1):
            anchor.child(part, create=create, private=index == len(path.parts) - 1)
        anchor.verify()
        yield anchor


def open_path(path):
    """Return a locked read descriptor after a non-following path walk."""
    path = Path(path)
    with directory(path.parent) as parent:
        return open_regular(parent.fd, path.name)
