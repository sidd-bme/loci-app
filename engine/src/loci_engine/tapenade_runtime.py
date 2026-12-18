"""Verify the opt-in Tapenade interpreter and its importable bytes offline."""

import hashlib
import os
import stat
import sys
from importlib.metadata import distributions
from pathlib import Path
from time import monotonic

from . import runtime_windows

PYTHON_SHA256 = "36984af9f922aec72ba5b03e811ee92512268785007192e20f826cbd07cf8d04"
BASE_SHA256 = "f2a475f09e5cc648e0294a0d047d893367d5cc1cf023f343a478be061a87c813"
# Unmodified 20260414 python-build-standalone install_only_stripped archive.
# The original manual installation used uv's prefix-specific relocation.
PUBLISHER_BASE_SHA256 = "8d8211de37433daffa637655378d5602504a207e02ecc64dc07968ee53ecd292"
APPROVED_BASES = (BASE_SHA256, PUBLISHER_BASE_SHA256)
SITE_SHA256 = "c018dca0e9e454d71c955334810674cdb434d4cc6433c708192375a949def31b"
RUNTIME_VERSIONS = {
    "python": "3.12.13",
    "stardist": "0.9.2",
    "csbdeep": "0.8.2",
    "tensorflow": "2.16.2",
    "keras": "3.15.1",
    "numpy": "1.26.4",
    "h5py": "3.16.0",
    "scipy": "1.17.1",
    "scikit-image": "0.26.0",
    "tifffile": "2025.5.10",
}
MAX_FILES = 65000
MAX_BYTES = 2_000_000_000
HASH_CHUNK_BYTES = 1024**2


def check_cancel(callback):
    if callback is not None and callback():
        raise InterruptedError("Tapenade inference cancelled.")


def file_digest(path, *, poll=None):
    with os.fdopen(runtime_windows.open_read(path), "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode):
            raise ValueError("Tapenade requires regular local files.")
        if poll is None or info.st_size <= HASH_CHUNK_BYTES:
            return hashlib.file_digest(stream, "sha256").hexdigest()
        digest = hashlib.sha256()
        while block := stream.read(HASH_CHUNK_BYTES):
            poll()
            digest.update(block)
        return digest.hexdigest()


def tree_digest(root, *, stdlib=False, cancel_check=None):
    """Hash actual files, including native libraries, independent of installation path.

    Child CPython runs with -I -S and a fresh pycache prefix. Consequently its
    site hooks, user site, existing bytecode caches and base site-packages are
    absent from the import path. Exclude only installation/OS bookkeeping.
    """
    # A single TensorFlow library is hundreds of MB; one PyTorch include
    # directory holds thousands of files. Poll within both, without a disk
    # lookup for the cancellation marker on every small file.
    next_poll = 0.0

    def poll():
        nonlocal next_poll
        if cancel_check is not None and (now := monotonic()) >= next_poll:
            check_cancel(cancel_check)
            next_poll = now + 0.1

    entries = []
    total = 0
    for directory, dirs, files in os.walk(root, onerror=_walk_error):
        poll()
        parent = Path(directory)
        if stdlib and parent == root / "python3.12":
            dirs[:] = [d for d in dirs if d != "site-packages"]
        if stdlib and parent == root:
            dirs[:] = [d for d in dirs if d != "pkgconfig"]
        dirs[:] = [d for d in dirs if d != "__pycache__"]
        if any((parent / d).is_symlink() for d in dirs):
            raise ValueError("Unrecognized linked directory in Tapenade runtime.")
        for name in files:
            poll()
            if name == ".DS_Store" or (
                parent.name.endswith(".dist-info")
                and name in {"RECORD", "INSTALLER", "REQUESTED", "direct_url.json", "uv_cache.json"}
            ):
                continue
            path = parent / name
            info = path.lstat()
            if not stat.S_ISREG(info.st_mode) or (os.name == "nt" and info.st_nlink != 1):
                raise ValueError("Unrecognized storage in Tapenade runtime.")
            total += info.st_size
            if total > MAX_BYTES or len(entries) >= MAX_FILES:
                raise ValueError("Tapenade runtime exceeds the registered size limit.")
            file_sha = file_digest(path, poll=poll if cancel_check is not None else None)
            entries.append((str(path.relative_to(root)), file_sha))
    check_cancel(cancel_check)
    digest = hashlib.sha256()
    for name, sha in sorted(entries):
        digest.update(name.encode("utf-8") + b"\0" + bytes.fromhex(sha))
    return digest.hexdigest()


def _walk_error(_error):
    raise ValueError("Cannot inspect the complete Tapenade runtime.")


def supported():
    if os.name == "nt":
        return runtime_windows.supported() and "stardist" in runtime_windows.SITE_DIGESTS
    return sys.platform == "darwin" and os.uname().machine == "arm64"


def validate_runtime(directory, cancel_check=None):
    python, site, _ = validate_runtime_with_identity(directory, cancel_check)
    return python, site


def validate_runtime_with_identity(directory, cancel_check=None):
    # Never execute a program to discover its identity. Run the verified base
    # binary with an explicitly allowed site-packages directory and no site hooks.
    if os.name == "nt":
        return runtime_windows.validate("stardist", directory, cancel_check)
    if not supported():
        raise ValueError("This Tapenade runtime is qualified for Apple silicon macOS.")
    env = Path(directory).resolve(strict=True)
    if not env.is_dir():
        raise ValueError("Choose the directory of the supported Tapenade environment.")
    python = (env / "bin/python").resolve(strict=True)
    base = python.parent.parent
    stdlib = base / "lib/python3.12"
    site = env / "lib/python3.12/site-packages"
    if (
        python.name != "python3.12"
        or python.parent.name != "bin"
        or file_digest(python) != PYTHON_SHA256
        or os.path.lexists(base / "pyvenv.cfg")
        or os.path.lexists(base / "bin/pyvenv.cfg")
        or os.path.lexists(base / "lib/python312.zip")
        or stdlib.resolve(strict=True) != stdlib
        or site.resolve(strict=True) != site
    ):
        raise ValueError("The Tapenade interpreter is not the supported CPython distribution.")
    sha = tree_digest(base / "lib", stdlib=True, cancel_check=cancel_check)
    if sha not in APPROVED_BASES or tree_digest(site, cancel_check=cancel_check) != SITE_SHA256:
        raise ValueError("The selected runtime differs from the verified Tapenade environment.")
    versions = {d.metadata["Name"].lower(): d.version for d in distributions(path=[str(site)])}
    if any(versions.get(k) != v for k, v in RUNTIME_VERSIONS.items() if k != "python"):
        raise ValueError("Unexpected Tapenade dependency versions.")
    return python, site, sha
