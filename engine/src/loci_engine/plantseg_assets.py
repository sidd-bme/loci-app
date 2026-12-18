"""Install and read the pinned PlantSeg ds1x weights without loading model code."""

import hashlib
import os
import secrets
import stat
from contextlib import contextmanager, suppress
from importlib import metadata
from pathlib import Path

from . import plantseg_decoder_runtime as decoder
from .cellpose_backend import _default_model_home
from .plantseg_ovules import CPU_RUNTIME, WEIGHTS_BYTES, WEIGHTS_SHA256, check_cancel

CHECKPOINT = "unet3d-arabidopsis-ovules-confocal-ds1x.pytorch"
_FOLDER = "plantseg-ovules-7772553"


@contextmanager
def _store(create=False):
    root = _default_model_home() / _FOLDER
    if os.name == "nt":
        from .windows_files import managed_directory

        with managed_directory(root, create=create) as store:
            yield store.fd
            store.verify()
        return
    if create:
        root.mkdir(parents=True, mode=0o700, exist_ok=True)
    fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        yield fd
    finally:
        os.close(fd)


def _read_checkpoint(path, cancel_check, *, directory=None):
    check_cancel(cancel_check)
    if os.name == "nt":
        from .windows_files import open_path, open_regular

        fd = open_path(path) if directory is None else open_regular(directory, path)
    else:
        flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
        fd = os.open(path, flags, dir_fd=directory)
    with os.fdopen(fd, "rb") as stream:
        before = os.fstat(fd)
        if not stat.S_ISREG(before.st_mode) or before.st_size != WEIGHTS_BYTES:
            raise ValueError("Select the original PlantSeg ds1x checkpoint from Zenodo 7772553.")
        data = bytearray(WEIGHTS_BYTES)
        buffer = memoryview(data)
        offset = 0
        while offset < WEIGHTS_BYTES:
            check_cancel(cancel_check)
            size = stream.readinto(buffer[offset : offset + 1024**2])
            if not size:
                break
            offset += size
        after = os.fstat(fd)
        if (
            offset != WEIGHTS_BYTES
            or stream.read(1)
            or after.st_mtime_ns != before.st_mtime_ns
            or after.st_ctime_ns != before.st_ctime_ns
            or hashlib.sha256(data).hexdigest() != WEIGHTS_SHA256
        ):
            raise ValueError("The PlantSeg checkpoint differs from the verified ds1x weights.")
    check_cancel(cancel_check)
    return bytes(data)


def trusted_checkpoint(cancel_check=None) -> bytes:
    if not decoder.supported():
        raise ValueError("PlantSeg requires Windows x64 or Apple silicon macOS 14 or later.")
    try:
        with _store() as fd:
            return _read_checkpoint(CHECKPOINT, cancel_check, directory=fd)
    except InterruptedError:
        raise
    except OSError:
        raise ValueError("Select or download the verified PlantSeg ds1x checkpoint.") from None


def status():
    runtime = decoder.status()
    runtime_ready = model_ready = False
    if runtime["platform_supported"]:
        with suppress(metadata.PackageNotFoundError):
            runtime_ready = (
                runtime["runtime_ready"]
                and "TORCH_FORCE_NO_WEIGHTS_ONLY_LOAD" not in os.environ
                and all(
                    metadata.version(name) == CPU_RUNTIME[name]
                    for name in ("torch", "numpy", "scipy")
                )
            )
        with suppress(ValueError):
            trusted_checkpoint()
            model_ready = True
    return {
        "model_id": decoder.MODEL_ID,
        "platform_supported": runtime["platform_supported"],
        "runtime_ready": runtime_ready,
        "model_ready": model_ready,
        "ready": runtime_ready and model_ready,
    }


def install_checkpoint(path, cancel_check=None):
    if not decoder.supported():
        raise ValueError("PlantSeg requires Windows x64 or Apple silicon macOS 14 or later.")
    source = Path(path)
    if not source.is_absolute():
        raise ValueError("Choose a local PlantSeg ds1x checkpoint.")
    try:
        data = _read_checkpoint(source, cancel_check)
        with _store(create=True) as directory:
            if os.name == "nt":
                from .windows_files import staged_file

                with (
                    staged_file(
                        directory,
                        CHECKPOINT,
                        replace=True,
                        expected=(WEIGHTS_BYTES, WEIGHTS_SHA256),
                        check=lambda: check_cancel(cancel_check),
                    ) as fd,
                    os.fdopen(fd, "wb", closefd=False) as out,
                ):
                    out.write(data)
                return status()
            name = f".install-{secrets.token_hex(16)}"
            flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
            fd = os.open(name, flags, 0o600, dir_fd=directory)
            try:
                with os.fdopen(fd, "wb") as out:
                    out.write(data)
                    out.flush()
                    os.fsync(fd)
                check_cancel(cancel_check)
                os.replace(name, CHECKPOINT, src_dir_fd=directory, dst_dir_fd=directory)
                os.fsync(directory)
            finally:
                with suppress(FileNotFoundError):
                    os.unlink(name, dir_fd=directory)
    except InterruptedError:
        raise
    except OSError:
        raise ValueError("Could not install the selected PlantSeg checkpoint.") from None
    return status()
