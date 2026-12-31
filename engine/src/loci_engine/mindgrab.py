"""Local MindGrab skull stripping with the researcher's pinned CPU runtime."""

from __future__ import annotations

import ctypes
import gzip
import hashlib
import io
import math
import os
import platform
import re
import shutil
import stat
import struct
import subprocess
import sys
import tarfile
import tempfile
import time
import uuid
import zipfile
import zlib
from contextlib import ExitStack, contextmanager, suppress
from dataclasses import dataclass
from pathlib import Path, PureWindowsPath

import numpy as np

from .export import _open_directory_beneath, _rename_noreplace
from .file_fingerprint import _sha256_file_stable
from .medical_image import export_medical, inspect_medical, read_medical
from .research_data_export import _destination, _package_capability, _verify_files
from .research_project import ResearchProject, canonical_json, timestamp

VERSION = "1.1.3"
ARCHIVE_SIZE = 2_812_019
ARCHIVE_SHA256 = "8eaa48ae5db22215dd26fd5a75ede993a5b5f678ee7fa48b07cbf48f3a79a69d"
BINARY_MEMBER = "brainchop-1.1.3-macos-arm64/brainchop-mindgrab"
BINARY_SIZE = 952_272
BINARY_SHA256 = "e089402bc1559235d74df886ee62762ee0a41254fe00fcfbe92c7dc0bf9a163a"

WINDOWS_ARCHIVE_NAME = "brainchop-1.1.3-windows-x86_64.zip"
WINDOWS_ARCHIVE_URL = (
    "https://github.com/neuroneural/brainchop-core/releases/download/v1.1.3/" + WINDOWS_ARCHIVE_NAME
)
WINDOWS_ARCHIVE_SIZE = 12_351_657
WINDOWS_ARCHIVE_SHA256 = "34204c4a781068ab35c7ad4045817cf3f90e4c6aa4284131350ab793cdcab131"
WINDOWS_BINARY_MEMBER = "brainchop-1.1.3-windows-x86_64/brainchop-mindgrab.exe"
WINDOWS_BINARY_SIZE = 7_489_304
WINDOWS_BINARY_SHA256 = "07ffde595db377135cce94003b492d40a8aeabd45295cd227d688d9e503b728d"

MAX_VOXELS = 32 * 1024**2
MAX_BYTES = 256 * 1024**2
MASK_NAME = "brain-mask.nii.gz"
STRIPPED_NAME = "brain-stripped.nii.gz"

# Win32 IsProcessorFeaturePresent feature IDs covering OS-exposed x86-64-v3 capabilities
# on Windows 10 2004+ / Windows 11: SSE3, CMPXCHG16B, OSXSAVE, SSSE3, SSE4.1, SSE4.2, AVX, AVX2.
_WINDOWS_X86_64_V3_FEATURES = (13, 14, 17, 36, 37, 38, 39, 40)
_IMAGE_FILE_MACHINE_AMD64 = 0x8664


@dataclass(frozen=True)
class RuntimeSpec:
    platform: str
    archive_format: str
    archive_name: str
    archive_size: int
    archive_sha256: str
    binary_member: str
    binary_name: str
    binary_size: int
    binary_sha256: str


MACOS_RUNTIME = RuntimeSpec(
    platform="macos-arm64",
    archive_format="tar.gz",
    archive_name="brainchop-1.1.3-macos-arm64.tar.gz",
    archive_size=ARCHIVE_SIZE,
    archive_sha256=ARCHIVE_SHA256,
    binary_member=BINARY_MEMBER,
    binary_name="brainchop-mindgrab",
    binary_size=BINARY_SIZE,
    binary_sha256=BINARY_SHA256,
)
WINDOWS_RUNTIME = RuntimeSpec(
    platform="windows-x86_64",
    archive_format="zip",
    archive_name=WINDOWS_ARCHIVE_NAME,
    archive_size=WINDOWS_ARCHIVE_SIZE,
    archive_sha256=WINDOWS_ARCHIVE_SHA256,
    binary_member=WINDOWS_BINARY_MEMBER,
    binary_name="brainchop-mindgrab.exe",
    binary_size=WINDOWS_BINARY_SIZE,
    binary_sha256=WINDOWS_BINARY_SHA256,
)
RUNTIME_SPECS = {
    MACOS_RUNTIME.platform: MACOS_RUNTIME,
    WINDOWS_RUNTIME.platform: WINDOWS_RUNTIME,
}


def _default_runtime() -> RuntimeSpec:
    return WINDOWS_RUNTIME if os.name == "nt" else MACOS_RUNTIME


def validate_runtime_identity(runtime: object) -> RuntimeSpec:
    """Validate that a provenance runtime block matches one exact pinned MindGrab profile."""
    if not isinstance(runtime, dict):
        raise ValueError("Invalid MindGrab runtime provenance")
    platform_name = runtime.get("platform")
    if not isinstance(platform_name, str) or platform_name not in RUNTIME_SPECS:
        raise ValueError("Unknown MindGrab runtime platform")
    spec = RUNTIME_SPECS[platform_name]
    expected = {
        "archive_sha256": spec.archive_sha256,
        "executable_sha256": spec.binary_sha256,
        "upstream": "neuroneural/brainchop-core",
        "tag": "v" + VERSION,
        "member": spec.binary_member,
        "platform": spec.platform,
        "backend": "cpu",
        "threads": 2,
        "turbo": False,
        "border_mm": 0,
    }
    if set(runtime) != set(expected) or any(
        type(runtime[k]) is not type(v) or runtime[k] != v for k, v in expected.items()
    ):
        raise ValueError("MindGrab runtime provenance does not match its pinned platform identity")
    return spec


def _windows_native_x64() -> bool:
    try:
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        get_process = kernel.GetCurrentProcess
        get_process.argtypes, get_process.restype = [], ctypes.c_void_p
        is_wow64 = kernel.IsWow64Process2
        is_wow64.argtypes = [
            ctypes.c_void_p,
            ctypes.POINTER(ctypes.c_uint16),
            ctypes.POINTER(ctypes.c_uint16),
        ]
        is_wow64.restype = ctypes.c_int
        process_machine = ctypes.c_uint16()
        native_machine = ctypes.c_uint16()
        ok = is_wow64(get_process(), ctypes.byref(process_machine), ctypes.byref(native_machine))
        return (
            bool(ok)
            and process_machine.value == 0
            and native_machine.value == _IMAGE_FILE_MACHINE_AMD64
        )
    except (AttributeError, OSError):
        return False


def _windows_processor_feature(feature: int) -> bool:
    try:
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        fn = kernel.IsProcessorFeaturePresent
        fn.argtypes, fn.restype = [ctypes.c_uint32], ctypes.c_bool
        return bool(fn(feature))
    except (AttributeError, OSError):
        return False


def _check_windows_x86_64_v3() -> None:
    if not all(_windows_processor_feature(feature) for feature in _WINDOWS_X86_64_V3_FEATURES):
        raise ValueError("MindGrab 1.1.3 on Windows x64 requires an x86-64-v3 (AVX2) CPU")


def _host() -> RuntimeSpec:
    system = platform.system()
    if system == "Darwin":
        if platform.machine() == "arm64":
            version = platform.mac_ver()[0].split(".")
            if len(version) >= 2 and tuple(int(v) for v in version[:2]) >= (13, 2):
                return MACOS_RUNTIME
        raise ValueError("MindGrab 1.1.3 requires Apple silicon and macOS 13.2 or later")
    if system == "Windows":
        if (
            sys.maxsize <= 2**32
            or platform.machine().lower() not in {"amd64", "x86_64"}
            or not _windows_native_x64()
        ):
            raise ValueError("MindGrab 1.1.3 on Windows requires native 64-bit Windows x64")
        _check_windows_x86_64_v3()
        return WINDOWS_RUNTIME
    raise ValueError("MindGrab 1.1.3 requires Apple silicon macOS 13.2+ or Windows x64")


def _active_runtime() -> RuntimeSpec:
    spec = _host()
    return _default_runtime() if spec is None else spec


def _open_local_readonly(path: Path) -> int:
    if os.name == "nt":
        from .windows_files import open_path

        return open_path(path)
    return os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)


def _hash_local_file(path: Path) -> tuple[str, int]:
    if os.name != "nt":
        return _sha256_file_stable(path, reject_symlink=True)
    with os.fdopen(_open_local_readonly(path), "rb") as reader:
        info = os.fstat(reader.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise ValueError(f"'{path.name}' must be a regular file")
        digest = hashlib.sha256()
        size = 0
        while chunk := reader.read(1024**2):
            digest.update(chunk)
            size += len(chunk)
        if size != info.st_size or reader.read(1):
            raise RuntimeError(f"'{path.name}' changed while it was being verified")
        return digest.hexdigest(), size


@contextmanager
def _scratch_dir(prefix: str):
    with tempfile.TemporaryDirectory(prefix=prefix) as raw:
        base = Path(raw).resolve(strict=True)
        if os.name == "nt":
            from .windows_files import directory

            work = base / "work"
            with directory(work, create_leaf=True, private_leaf=True):
                pass
            yield work
        else:
            yield base


def _extract_binary_bytes(payload: bytes, spec: RuntimeSpec) -> bytes:
    if spec.archive_format == "tar.gz":
        try:
            with tarfile.open(fileobj=io.BytesIO(payload), mode="r:gz") as bundle:
                member = bundle.getmember(spec.binary_member)
                if not member.isfile() or member.size != spec.binary_size:
                    raise ValueError("MindGrab embedded executable is invalid")
                stream = bundle.extractfile(member)
                if stream is None:
                    raise ValueError("MindGrab embedded executable is invalid")
                with stream:
                    executable_bytes = stream.read(spec.binary_size + 1)
        except (tarfile.TarError, EOFError, KeyError):
            raise ValueError("MindGrab embedded executable is invalid") from None
    elif spec.archive_format == "zip":
        try:
            with zipfile.ZipFile(io.BytesIO(payload), mode="r") as bundle:
                folded = spec.binary_member.casefold()
                matches = [info for info in bundle.infolist() if info.filename.casefold() == folded]
                if len(matches) != 1 or matches[0].filename != spec.binary_member:
                    raise ValueError("MindGrab embedded executable is invalid")
                member = matches[0]
                mode = member.external_attr >> 16
                file_type = stat.S_IFMT(mode)
                if (
                    member.flag_bits & 0x1
                    or member.is_dir()
                    or member.filename.endswith("/")
                    or file_type not in (0, stat.S_IFREG)
                    or member.file_size != spec.binary_size
                ):
                    raise ValueError("MindGrab embedded executable is invalid")
                with bundle.open(member, "r") as stream:
                    executable_bytes = stream.read(spec.binary_size + 1)
        except (zipfile.BadZipFile, zlib.error, EOFError, NotImplementedError, KeyError):
            raise ValueError("MindGrab embedded executable is invalid") from None
    else:
        raise ValueError("Unsupported MindGrab runtime archive format")
    if (
        len(executable_bytes) != spec.binary_size
        or hashlib.sha256(executable_bytes).hexdigest() != spec.binary_sha256
    ):
        raise ValueError("MindGrab embedded executable fingerprint does not match")
    return executable_bytes


def _write_executable(scratch: Path, spec: RuntimeSpec, executable_bytes: bytes) -> Path:
    if os.name == "nt":
        from .windows_files import directory, staged_file

        with (
            directory(scratch) as folder,
            staged_file(
                folder.fd,
                spec.binary_name,
                check=folder.verify,
                expected=(spec.binary_size, spec.binary_sha256),
            ) as fd,
            os.fdopen(fd, "wb", closefd=False) as stream,
        ):
            stream.write(executable_bytes)
        return scratch / spec.binary_name
    executable = scratch / spec.binary_name
    executable.write_bytes(executable_bytes)
    executable.chmod(0o500)
    return executable


def _runtime(archive: Path, scratch: Path, *, spec: RuntimeSpec | None = None) -> Path:
    active = _default_runtime() if spec is None else spec
    if not archive.is_absolute():
        raise ValueError("Select the original local MindGrab runtime archive")
    if os.name == "nt":
        from .windows_paths import validate_windows_path

        validate_windows_path(archive)
    if archive.resolve(strict=True) != archive:
        raise ValueError("Select the original local MindGrab runtime archive")
    with os.fdopen(_open_local_readonly(archive), "rb") as handle:
        sb = os.fstat(handle.fileno())
        if not stat.S_ISREG(sb.st_mode) or sb.st_size != active.archive_size:
            raise ValueError("MindGrab release archive has the wrong size or file type")
        payload = handle.read(active.archive_size + 1)
    if (
        len(payload) != active.archive_size
        or hashlib.sha256(payload).hexdigest() != active.archive_sha256
    ):
        raise ValueError("MindGrab release archive fingerprint does not match version 1.1.3")
    # Only these authenticated bytes enter archive parsing. Never extract paths from the archive.
    executable_bytes = _extract_binary_bytes(payload, active)
    return _write_executable(scratch, active, executable_bytes)


def _source(project: ResearchProject, source_id: str, expected: str) -> dict:
    source = project.source(source_id, verify=True)
    if source["sha256"] != expected:
        raise ValueError("MindGrab source identity differs from the selected image")
    meta = source["metadata"]
    if (
        source.get("source_kind") != "medical"
        or meta.get("format") != "nifti"
        or not isinstance(source.get("private_medical_selection"), str)
        or len(meta["shape"]) != 3
        or min(meta["shape"]) < 2
    ):
        raise ValueError(
            "MindGrab requires a registered single-file 3D structural head MRI in NIfTI format"
        )
    if (
        math.prod(meta["shape"]) > MAX_VOXELS
        or source["size_bytes"] > MAX_BYTES
        or meta["estimated_decoded_bytes"] > MAX_BYTES
    ):
        raise ValueError("MindGrab input exceeds 32 Mi voxels or 256 MiB")
    # The publisher conforms to a centred, anatomically aligned 256³ grid at 1 mm.
    # Include the contribution of every image axis to each physical axis for oblique scans.
    basis = np.asarray(meta["geometry"]["affine"], dtype=np.float64)[:3, :3]
    extent_mm = np.abs(basis) @ np.asarray(meta["shape"][::-1])
    if np.any(extent_mm > 256.001):
        raise ValueError("The MRI field of view extends beyond MindGrab's 256 mm grid")
    return source


def _snapshot(source: dict, scratch: Path):
    original = Path(source["private_medical_selection"])
    if not original.is_absolute() or original.resolve(strict=True) != original:
        raise ValueError("The registered MRI must be a plain local file")
    compressed = original.name.lower().endswith(".nii.gz")
    snapshot = scratch / ("registered.nii.gz" if compressed else "registered.nii")
    digest = hashlib.sha256()
    remaining = source["size_bytes"]
    with os.fdopen(_open_local_readonly(original), "rb") as reader:
        before = os.fstat(reader.fileno())
        if not stat.S_ISREG(before.st_mode) or before.st_size != remaining:
            raise ValueError("The registered MRI changed before inference")
        with snapshot.open("xb") as writer:
            while remaining:
                block = reader.read(min(remaining, 1024**2))
                if not block:
                    raise ValueError("The registered MRI is truncated")
                digest.update(block)
                writer.write(block)
                remaining -= len(block)
        if reader.read(1):
            raise ValueError("The registered MRI changed size")
    opener = gzip.open if compressed else open
    with opener(snapshot, "rb") as data:
        header = data.read(348)
    if (
        len(header) != 348
        or header[344:348] != b"n+1\0"
        or header[123] & 7 != 2
        or header[:4] not in {struct.pack("<i", 348), struct.pack(">i", 348)}
    ):
        raise ValueError("MindGrab requires a single-file NIfTI-1 with millimetre spatial units")
    # The fingerprint covers the encoded file independently of this private snapshot name.
    info = inspect_medical(snapshot)
    metadata = source["metadata"]
    if (
        info.source_identity != "sha256:" + source["sha256"]
        or info.shape != tuple(metadata["shape"])
        or info.dtype != metadata["dtype"]
        or info.estimated_decoded_bytes != metadata["estimated_decoded_bytes"]
        or canonical_json(info.geometry.to_dict()) != canonical_json(metadata["geometry"])
    ):
        raise ValueError(
            "MindGrab MRI fingerprint or spatial grid disagrees with the registered image"
        )
    volume = read_medical(snapshot, expected_identity=info, max_decoded_bytes=MAX_BYTES)
    return volume, digest.hexdigest(), _spatial_fields(header)


def _spatial_fields(header):
    """Read native spatial fields, including the independent qform and sform codes."""
    order = "<" if header[:4] == struct.pack("<i", 348) else ">"
    qcode, scode = struct.unpack_from(order + "2h", header, 252)
    fields = [(76, "4f"), (252, "2h")]  # qfac, XYZ spacing and the two reference-space codes
    if qcode:
        fields.append((256, "6f"))  # quaternion and offset
    if scode:
        fields.append((280, "12f"))  # full sform matrix rows
    return [
        (offset, fmt, struct.unpack_from(order + fmt, header, offset)) for offset, fmt in fields
    ]


def _export_native(path, values, volume, spatial_fields, *, labels=False):
    # Write a fresh header to avoid copying identifiers/extensions. Restore spatial semantics
    # explicitly because the generic medical writer labels its newly constructed forms as scanner.
    uncompressed = path.with_suffix("")
    export_medical(
        uncompressed, values, volume.geometry, labels=labels, max_decoded_bytes=MAX_BYTES
    )
    with uncompressed.open("rb") as reader, path.open("xb") as file:
        header = bytearray(reader.read(348))
        order = "<" if header[:4] == struct.pack("<i", 348) else ">"
        for offset, fmt, field in spatial_fields:
            struct.pack_into(order + fmt, header, offset, *field)
        with gzip.GzipFile(
            filename="", mode="wb", fileobj=file, mtime=0, compresslevel=6
        ) as writer:
            writer.write(header)
            shutil.copyfileobj(reader, writer, 1024**2)
    info = inspect_medical(path)
    if (
        info.shape != values.shape
        or info.dtype != values.dtype.name
        or info.geometry.frame != volume.geometry.frame
        or info.geometry.unit != "mm"
        or not np.allclose(info.geometry.affine, volume.geometry.affine, atol=1e-5, rtol=1e-7)
    ):
        raise ValueError("MindGrab export did not preserve the native NIfTI spatial reference")


def _windows_env(scratch: Path) -> dict[str, str]:
    raw_root = os.environ.get("SYSTEMROOT") or os.environ.get("WINDIR")
    if not raw_root:
        raise ValueError("Windows system root is unavailable")
    use_windows_path = os.name == "nt" or bool(re.match(r"^[A-Za-z]:[\\/]", raw_root))
    system = PureWindowsPath(raw_root) if use_windows_path else Path(raw_root)
    values = {
        "SystemRoot": str(system),
        "WINDIR": str(system),
        "SystemDrive": system.drive,
        "PATH": str(system / "System32"),
        "LC_ALL": "C",
        "CUDA_VISIBLE_DEVICES": "",
    }
    for key in ("HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "TMPDIR"):
        values[key] = str(scratch)
    return values


def _run_windows_predict(
    executable: Path,
    scratch: Path,
    command: list[str],
    *,
    check=None,
    expected_sha256: str | None = WINDOWS_BINARY_SHA256,
    timeout_seconds: float = 600,
    popen_factory=None,
    job_factory=None,
    executable_resolver=None,
) -> None:
    from .remote_compute_windows import (
        OutputLimitExceededError,
        WindowsProcessJob,
        run_windows_subprocess,
    )
    from .runtime_windows import _spawn_external
    from .windows_files import directory, open_regular

    env = _windows_env(scratch)
    spawn = _spawn_external if popen_factory is None else popen_factory
    cpu_seconds = min(86400, max(1, int(math.ceil(timeout_seconds * 2))))
    make_job = (
        (lambda: WindowsProcessJob(cpu_seconds=cpu_seconds, memory_bytes=8 << 30))
        if job_factory is None
        else job_factory
    )
    with (
        directory(executable.parent) as folder,
        os.fdopen(open_regular(folder.fd, executable.name), "rb") as pinned,
    ):
        if (
            expected_sha256 is not None
            and hashlib.file_digest(pinned, "sha256").hexdigest() != expected_sha256
        ):
            raise ValueError("MindGrab embedded executable changed before inference")
        folder.verify()
        try:
            code, _, _ = run_windows_subprocess(
                command,
                cwd=scratch,
                environ=env,
                popen_factory=spawn,
                job_factory=make_job,
                executable_resolver=executable_resolver,
                timeout_seconds=timeout_seconds,
                transfer_check=check,
                output_limit=1024 * 1024,
            )
        except subprocess.TimeoutExpired:
            raise ValueError("MindGrab exceeded its ten-minute CPU limit") from None
        except OutputLimitExceededError:
            raise ValueError(
                "The verified MindGrab process exceeded its diagnostic output limit"
            ) from None
        except InterruptedError:
            raise
        except OSError:
            raise ValueError("The verified MindGrab process could not start") from None
    if check is not None:
        check()
    if code != 0:
        raise ValueError("The verified MindGrab process could not complete inference")


def _predict(executable: Path, scratch: Path, image: Path, *, check=None, limits=None) -> Path:
    output = scratch / "prediction.nii.gz"
    command = [
        str(executable),
        "-cpu",
        "2",
        "--no-turbo",
        "--mask",
        str(output),
        "-o",
        str(scratch / "upstream-stripped.nii.gz"),
        str(image),
    ]
    if os.name == "nt":
        _run_windows_predict(
            executable,
            scratch,
            command,
            check=check,
            job_factory=limits.windows_job if limits is not None else None,
        )
        return output
    if limits is not None:
        # Recheck the private copy after input preparation, immediately before spawn.
        spec = MACOS_RUNTIME
        if (
            executable != scratch / spec.binary_name
            or executable.lstat().st_nlink != 1
            or _hash_local_file(executable) != (spec.binary_sha256, spec.binary_size)
        ):
            raise ValueError("MindGrab embedded executable changed before inference")
    deadline = time.monotonic() + 600
    try:
        process = subprocess.Popen(
            command,
            cwd=scratch,
            env={"PATH": "/usr/bin:/bin", "LC_ALL": "C", "TMPDIR": str(scratch)},
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    except OSError:
        raise ValueError("The verified MindGrab process could not start") from None
    try:
        while True:
            if check is not None:
                check()
            if limits is not None:
                limits.check_child(process)
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise ValueError("MindGrab exceeded its ten-minute CPU limit")
            try:
                code = process.wait(timeout=min(0.25, remaining))
                break
            except subprocess.TimeoutExpired:
                continue
        if code != 0:
            raise ValueError("The verified MindGrab process could not complete inference")
        if limits is not None:
            limits.check_peak()
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()
    return output


def _mask(path: Path, volume):
    info = inspect_medical(path)
    if (
        info.format != "nifti"
        or info.dtype != "uint8"
        or info.shape != volume.array.shape
        or info.encoded_bytes > MAX_BYTES
        or info.geometry.frame != "LPS"
        or info.geometry.unit != "mm"
        or not np.allclose(info.geometry.affine, volume.geometry.affine, atol=1e-5, rtol=1e-7)
    ):
        raise ValueError("MindGrab mask geometry or dtype differs from the registered MRI")
    data = read_medical(path, expected_identity=info, max_decoded_bytes=MAX_BYTES).array
    if np.max(data) > 1:
        raise ValueError("MindGrab must produce a binary brain mask with voxel values 0 and 1")
    return data


def _publish(target, parent_fd, outputs, records, verify_source):
    """Copy only the fixed artifacts and publish all three with an exclusive directory rename."""
    stage = ".loci-mindgrab-" + uuid.uuid4().hex
    os.mkdir(stage, 0o700, dir_fd=parent_fd)
    stage_fd = os.open(stage, os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent_fd)
    published = False
    try:
        for filename in records:
            with (outputs / filename).open("rb") as reader:
                flags = os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW
                with os.fdopen(os.open(filename, flags, 0o600, dir_fd=stage_fd), "wb") as writer:
                    shutil.copyfileobj(reader, writer, 1024**2)
                    writer.flush()
                    os.fsync(writer.fileno())
        _verify_files(stage_fd, records)
        os.fsync(stage_fd)
        verify_source()
        if (
            target.parent.resolve(strict=True) != target.parent
            or not os.path.samestat(os.fstat(parent_fd), target.parent.lstat())
            or not os.path.samestat(
                os.fstat(stage_fd), os.stat(stage, dir_fd=parent_fd, follow_symlinks=False)
            )
        ):
            raise ValueError("MindGrab export destination changed before publication")
        _rename_noreplace(stage, target.name, src_dir_fd=parent_fd, dst_dir_fd=parent_fd)
        published = True
        os.fsync(parent_fd)
    finally:
        if not published:
            for name in records:
                with suppress(FileNotFoundError):
                    os.unlink(name, dir_fd=stage_fd)
            with suppress(FileNotFoundError):
                if os.path.samestat(
                    os.fstat(stage_fd), os.stat(stage, dir_fd=parent_fd, follow_symlinks=False)
                ):
                    os.rmdir(stage, dir_fd=parent_fd)
        os.close(stage_fd)


def _publish_windows(target, expected_parent_stat, outputs, records, verify_source):
    """Copy fixed artifacts into a pinned NTFS staging folder and publish atomically."""
    from .research_data_export import _package_stage

    with _package_stage(target, ".loci-mindgrab-") as stage:
        if not os.path.samestat(expected_parent_stat, os.fstat(stage.files.parent)):
            raise ValueError("MindGrab export destination changed before publication")
        for filename in records:
            with (
                (outputs / filename).open("rb") as reader,
                os.fdopen(stage.create(filename), "wb") as writer,
            ):
                shutil.copyfileobj(reader, writer, 1024**2)
                writer.flush()
                os.fsync(writer.fileno())
        stage.flush()
        _verify_files(stage.files, records)
        verify_source()
        if not os.path.samestat(expected_parent_stat, os.fstat(stage.files.parent)):
            raise ValueError("MindGrab export destination changed before publication")
        stage.publish(records, _rename_noreplace, None)


def _predict_native(source, runtime_archive, scratch, *, check=None, limits=None):
    executable = _runtime(Path(runtime_archive), scratch)
    volume, raw_sha256, spatial_fields = _snapshot(source, scratch)
    # A newly written, canonical header supplies only verified image geometry to the runtime.
    input_image = scratch / "input.nii"
    export_medical(input_image, volume.array, volume.geometry, max_decoded_bytes=MAX_BYTES)
    if check is not None:
        check()
    options = {"check": check} if check else {}
    if limits is not None:
        options["limits"] = limits
    output = _predict(executable, scratch, input_image, **options)
    mask = _mask(output, volume)
    return volume, mask, raw_sha256, spatial_fields


def _preview_source_checked(project, request) -> tuple[dict, RuntimeSpec]:
    if (
        set(request)
        != {"project_id", "source_id", "source_sha256", "confirmed_structural_head_mri"}
        or request["confirmed_structural_head_mri"] is not True
        or project.meta["project_id"] != request["project_id"]
    ):
        raise ValueError("Confirm the structural MRI in this study")
    spec = _active_runtime()
    return _source(project, request["source_id"], request["source_sha256"]), spec


def preview_source(project, request):
    source, _ = _preview_source_checked(project, request)
    return source


def preview(workbench, request, archive, check, *, limits=None):
    from .render import _display_float, _preview_rgb, png_data_url, render_overlay_rgb

    source, spec = _preview_source_checked(workbench.project, request)
    with _scratch_dir("loci-mindgrab-preview-") as scratch:
        volume, mask, raw_hash, _ = _predict_native(
            source, archive, scratch, check=check, limits=limits
        )
        _, after_spec = _preview_source_checked(workbench.project, request)
        if after_spec != spec:
            raise ValueError("MindGrab runtime platform changed during preview")
        check()
        z = mask.shape[0] // 2
        raw = _display_float(volume.array[z])
        binary = mask[z].astype(np.uint32)
        return {
            "request": request,
            "source_z": z,
            "geometry": volume.geometry.to_dict(),
            "receipt": {
                "model": "MindGrab",
                "version": VERSION,
                "platform": spec.platform,
                "archive_sha256": spec.archive_sha256,
                "executable_sha256": spec.binary_sha256,
                "raw_sha256": raw_hash,
                "mask_pixels_sha256": hashlib.sha256(np.ascontiguousarray(mask)).hexdigest(),
                "shape_zyx": list(mask.shape),
                "brain_voxels": int(np.count_nonzero(mask)),
            },
            "raw": png_data_url(_preview_rgb(raw, max_edge=512)),
            "predicted": png_data_url(render_overlay_rgb(raw, binary, max_edge=512)),
        }


def _extract(project, source_id, source_sha256, runtime_archive, destination):
    spec = _active_runtime()
    _package_capability()
    target = _destination(project, destination)
    source = _source(project, source_id, source_sha256)
    with ExitStack() as stack:
        parent_fd = None
        parent_stat = None
        if os.name == "nt":
            from .windows_files import directory

            with directory(target.parent) as pinned:
                parent_stat = os.fstat(pinned.fd)
        else:
            root_fd = os.open("/", os.O_DIRECTORY)
            stack.callback(os.close, root_fd)
            parent_fd = _open_directory_beneath(root_fd, target.parent.parts[1:])
            stack.callback(os.close, parent_fd)
        scratch = stack.enter_context(_scratch_dir("loci-mindgrab-"))
        volume, mask, raw_sha256, spatial_fields = _predict_native(source, runtime_archive, scratch)
        _export_native(scratch / MASK_NAME, mask, volume, spatial_fields, labels=True)
        # Use the original native samples. Backend resampling is only used for the predicted mask.
        stripped = np.where(mask, volume.array, np.zeros((), dtype=volume.array.dtype))
        _export_native(scratch / STRIPPED_NAME, stripped, volume, spatial_fields)
        records = {}
        for filename in (MASK_NAME, STRIPPED_NAME):
            digest, size = _hash_local_file(scratch / filename)
            records[filename] = {"sha256": digest, "size_bytes": size}
        count = int(np.count_nonzero(mask))
        voxel_mm3 = abs(float(np.linalg.det(np.asarray(volume.geometry.affine)[:3, :3])))
        receipt = {
            "model": "MindGrab",
            "version": VERSION,
            "source_id": source_id,
            "source_sha256": source_sha256,
            "mask_sha256": records[MASK_NAME]["sha256"],
            "stripped_sha256": records[STRIPPED_NAME]["sha256"],
            "brain_voxels": count,
            "voxel_count": mask.size,
            "volume_mm3": count * voxel_mm3,
            "shape_zyx": list(mask.shape),
        }
        provenance = {
            "schema": "loci.mindgrab-extraction/v1",
            **receipt,
            "created_at": timestamp(),
            "project_id": project.meta["project_id"],
            "source_file_sha256": raw_sha256,
            "source_identity_kind": source["identity_kind"],
            "source_dtype": str(volume.array.dtype),
            "nifti_reference": "native qform and sform reference codes and transforms preserved",
            "geometry": volume.geometry.to_dict(),
            "voxel_volume_mm3": voxel_mm3,
            "medical_reader": volume.runtime_identity,
            "runtime": {
                "archive_sha256": spec.archive_sha256,
                "executable_sha256": spec.binary_sha256,
                "upstream": "neuroneural/brainchop-core",
                "tag": "v" + VERSION,
                "member": spec.binary_member,
                "platform": spec.platform,
                "backend": "cpu",
                "threads": 2,
                "turbo": False,
                "border_mm": 0,
            },
            "foreground": "predicted brain mask, 1 inside and 0 outside",
            "stripped_values": "original decoded MRI signal inside mask, zero outside",
            "files": dict(records),
        }
        contents = (canonical_json(provenance) + "\n").encode("utf-8")
        (scratch / "provenance.json").write_bytes(contents)
        records["provenance.json"] = {
            "sha256": hashlib.sha256(contents).hexdigest(),
            "size_bytes": len(contents),
        }

        def verify_source():
            return _source(project, source_id, source_sha256)

        if os.name == "nt":
            _publish_windows(target, parent_stat, scratch, records, verify_source)
        else:
            _publish(target, parent_fd, scratch, records, verify_source)
        return receipt


def extract(
    project: ResearchProject,
    source_id: str,
    source_sha256: str,
    runtime_archive: str,
    destination: str,
) -> dict:
    """Run the fixed model on a registered MRI and export a new, source-bound NIfTI pair."""
    try:
        return _extract(project, source_id, source_sha256, runtime_archive, destination)
    except InterruptedError:
        raise
    except OSError:
        raise ValueError(
            "MindGrab could not read the selected files or publish a new output folder"
        ) from None
