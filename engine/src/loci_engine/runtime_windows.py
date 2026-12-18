"""Pinned x64 Windows runtimes. Only the explicit installer runs the bootstrap tools."""

import hashlib
import os
import stat
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path

from . import runtime_provision_assets as assets
from . import runtime_windows_archives as archives
from .windows_paths import extended_local_path

PLATFORM = "Windows-x64"


@dataclass(frozen=True)
class Profile:
    lock_sha256: str
    wheel_count: int
    total_bytes: int
    required_free_bytes: int


PROFILES = {
    "stardist": Profile(
        "eabc3b3fd08da01c7bb45cc74f11cc7f5a20f3a93f170fb2ff0f336cad025845",
        59,
        602978828,
        4096 * 1024**2,
    ),
    "spotiflow": Profile(
        "0cf59fcc9ff7faaacdaeba7a42c03ed71107f18e5bb21fed8a66d452294d9681",
        93,
        327643356,
        2560 * 1024**2,
    ),
    "plantseg": Profile(
        "e5382ea5707d36863440ff333dff6bc70aac1bc58669fac80417a48e0d98b62c",
        48,
        203843515,
        1536 * 1024**2,
    ),
    "cuda": Profile(
        "612a6213e05a5808f7ede74c33c4cd3490111d3da1245f8da0f9cd25b4b85fdd",
        34,
        2_281_907_144,
        12 * 1024**3,
    ),
}


def supported():
    return (
        sys.platform == "win32"
        and sys.maxsize > 2**32
        and sys.winver.startswith("3.12")
        and (getattr(sys.implementation, "_multiarch", "") == "win-amd64" or "AMD64" in sys.version)
    )


def manifest(name):
    profile = PROFILES[name]
    raw, downloads = assets.manifest(name, profile.lock_sha256, profile.wheel_count, windows=True)
    if sum(a.size for a in downloads) != profile.total_bytes:
        raise ValueError("Unexpected Windows download inventory.")
    return raw, downloads


def _environment(work):
    system = Path(os.environ["SYSTEMROOT"])
    values = {
        "SystemRoot": str(system),
        "WINDIR": str(system),
        "SystemDrive": system.drive,
        "PATH": str(system / "System32"),
        "COMSPEC": str(system / "System32" / "cmd.exe"),
        "PYTHONDONTWRITEBYTECODE": "1",
        "PYTHONUTF8": "1",
    }
    for key in ("HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "TMPDIR"):
        values[key] = str(work)
    return values


def _poller(check):
    # NTFS installations include many thousands of small headers. Bound disk
    # checks of the cancellation file, without skipping long reads.
    next_check = 0.0

    def poll():
        nonlocal next_check
        if check and (now := time.monotonic()) >= next_check:
            if check():
                raise InterruptedError("Runtime verification cancelled.")
            next_check = now + 0.075

    return poll


def _install_args(env, cache, lock):
    return [
        str(env / "uv.exe"),
        "--no-config",
        "--no-python-downloads",
        "--no-cache",
        "--offline",
        "pip",
        "install",
        "--no-index",
        "--no-deps",
        "--link-mode",
        "copy",
        "--only-binary",
        ":all:",
        "--require-hashes",
        "--find-links",
        str(cache),
        "--python",
        str(env / "python" / "python.exe"),
        "--target",
        str(env / "site"),
        "-r",
        str(lock),
    ]


def _remove_launchers(site):
    # Generated console launchers contain absolute development paths. Inference
    # always uses the verified interpreter with -I -S, never a console entry point.
    for name in ("Scripts", "bin"):
        folder = site / name
        try:
            info = folder.lstat()
        except FileNotFoundError:
            continue
        if (
            not stat.S_ISDIR(info.st_mode)
            or info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT
        ):
            raise ValueError("Unexpected runtime script directory.")
        for entry in folder.iterdir():
            item = entry.lstat()
            if (
                item.st_nlink != 1
                or not stat.S_ISREG(item.st_mode)
                or item.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT
            ):
                raise ValueError("Unexpected runtime script entry.")
            entry.unlink()
        folder.rmdir()


def build_site(name, cache, env, check, *, on_install=None, diagnostic=None):
    """Build an unpublished site from the approved lock, with no network resolution."""
    from . import windows_files as files
    from .remote_compute_windows import run_windows_subprocess

    if not supported():
        raise ValueError("The selected runtime needs Windows x64.")
    raw, _ = manifest(name)
    poll = _poller(check)
    check()
    with (
        files.managed_directory(cache) as downloads,
        files.managed_directory(env, create=True) as destination,
    ):
        archives.unpack_windows(cache, env, poll)
        if on_install:
            on_install()
        check()
        with tempfile.TemporaryDirectory(dir=env, prefix="uv-") as temporary:
            work = Path(temporary)
            lock = work / "wheels.txt"
            lock.write_bytes(raw)
            with os.fdopen(files.open_regular(destination.fd, "uv.exe"), "rb") as uv:
                if hashlib.file_digest(uv, "sha256").hexdigest() != archives.UV_BINARY_SHA256:
                    raise ValueError("The runtime installer changed before use.")
                downloads.verify()
                destination.verify()
                code, _, error = run_windows_subprocess(
                    _install_args(env, cache, lock),
                    cwd=work,
                    environ=_environment(work),
                    executable_resolver=lambda path: path,
                    popen_factory=_spawn_external,
                    timeout_seconds=300,
                    transfer_check=check,
                    output_limit=256 * 1024,
                )
            check()
            if code:
                if diagnostic:
                    diagnostic(error.decode("utf-8", "replace")[-2000:])
                raise ValueError("The verified offline Windows installation failed.")
        destination.verify()
        (env / "uv.exe").unlink()
        _remove_launchers(env / "site")
        archives.verify_base(env / "python", poll)
        destination.verify()
        check()


def inspect_environment(env, check=None, *, cuda=False):
    """Return the import tree digest, never starting the selected interpreter."""
    from . import windows_files as files

    env = Path(env)
    poll = _poller(check)
    with files.managed_directory(env) as root:
        if set(os.listdir(extended_local_path(env))) != {"python", "site"}:
            raise ValueError("Unexpected files in the selected Windows environment.")
        archives.verify_base(env / "python", poll)
        site_sha = archives.site_digest(env / "site", poll, cuda=cuda)
        root.verify()
    if check and check():
        raise InterruptedError("Runtime verification cancelled.")
    return site_sha


# Each entry is added only after repeatable independent installations from the
# matching Windows lock. A missing pin disables registration and execution.
SITE_DIGESTS = {
    "cuda": "edb810e740b7b9a5e9a27634a3be82d446eb1bfdecafd496ac34c557724b4aa2",
    "plantseg": "1fc7e24f81ccf18bc59d5f27e656de4bfd3186ff7d822a3744988aaba797f607",
    "spotiflow": "5b6065bca98af3605ce274bdcb853281f2b90b064f32515698507f8286d31603",
    "stardist": "ac03e0189845a71eff0aaeec8fbfe1284cb452388eb7b194d6be1dcb7120a6f3",
}


def local_site(name, macos_digest):
    if os.name != "nt":
        return macos_digest
    try:
        return SITE_DIGESTS[name]
    except KeyError:
        raise ValueError("This Windows runtime is awaiting verification.") from None


def validate(name, directory, check=None):
    """Validate on every use, including after an explicitly registered directory moves."""
    expected = local_site(name, None)
    if not supported() or not expected:
        raise ValueError("Unsupported Windows runtime.")
    env = Path(directory)
    if inspect_environment(env, check, cuda=name == "cuda") != expected:
        raise ValueError("Select the exact verified Windows environment.")
    return env / "python" / "python.exe", env / "site", archives.BASE_SHA256


def present(directory):
    """A lightweight registration hint. Only validate() authorizes execution."""
    if os.name != "nt":
        return (directory / "bin/python").is_file()
    from .windows_files import directory as pin
    from .windows_files import open_regular

    with pin(directory, private_leaf=True) as root:
        root.child("python", private=False)
        os.close(open_regular(root.fd, "python.exe"))
        root.verify()
    return True


def store(path, create):
    from .windows_files import managed_directory

    if create or os.path.lexists(path):
        with managed_directory(path, create=create):
            pass
    return path


def publish(folder, name, data, *, wait_for_readers=False):
    from .windows_files import directory, staged_file

    expected = len(data), hashlib.sha256(data).hexdigest()
    with (
        directory(folder, private_leaf=True) as parent,
        staged_file(
            parent.fd,
            name,
            replace=True,
            check=parent.verify,
            expected=expected,
            wait_for_readers=wait_for_readers,
        ) as fd,
        os.fdopen(fd, "wb", closefd=False) as stream,
    ):
        stream.write(data)


def _spawn_external(*args, **kwargs):
    """Keep the PyInstaller worker's private DLLs out of independent interpreters."""
    if not getattr(sys, "frozen", False):
        return subprocess.Popen(*args, **kwargs)
    # https://pyinstaller.org/en/stable/common-issues-and-pitfalls.html
    # Each worker processes one RPC at a time. Limit the process-wide change
    # to CreateProcess itself and restore the actual previous DLL directory.
    import ctypes as ct

    kernel = ct.WinDLL("kernel32", use_last_error=True)
    get_directory = kernel.GetDllDirectoryW
    get_directory.argtypes, get_directory.restype = [ct.c_uint32, ct.c_wchar_p], ct.c_uint32
    set_directory = kernel.SetDllDirectoryW
    set_directory.argtypes, set_directory.restype = [ct.c_wchar_p], ct.c_int
    previous = ct.create_unicode_buffer(32768)
    if get_directory(len(previous), previous) >= len(previous) or not set_directory(None):
        raise OSError("Cannot isolate the Windows runtime DLL search path.")
    child = None
    try:
        child = subprocess.Popen(*args, **kwargs)
        return child
    finally:
        if not set_directory(previous.value or None):
            if child is not None:
                child.kill()
                child.wait()
            raise OSError("Cannot restore the application DLL search path.")


def execute(command, work, env, check, timeout, label, *, cpu_seconds=None):
    """Launch only the built-in isolated program. The Job Object bounds the whole process tree."""
    from .remote_compute_windows import (
        OutputLimitExceededError,
        WindowsProcessJob,
        run_windows_subprocess,
    )

    def guard():
        if check is not None and check():
            raise InterruptedError(f"{label} inference cancelled.")

    # -I ignores PYTHONUTF8. Force UTF-8 for model paths, JSON and CSV on every
    # Windows display language, leaving the original isolated flags in place.
    argv = [command[0], "-X", "utf8", *command[1:]]
    try:
        code, _, _ = run_windows_subprocess(
            argv,
            cwd=work,
            executable_resolver=lambda path: path,
            popen_factory=_spawn_external,
            job_factory=lambda: WindowsProcessJob(cpu_seconds=cpu_seconds, memory_bytes=8 << 30),
            environ={**env, **_environment(work)},
            timeout_seconds=timeout,
            transfer_check=guard,
            output_limit=1024 * 1024,
        )
    except subprocess.TimeoutExpired:
        raise TimeoutError(f"{label} exceeded its CPU inference time budget.") from None
    except OutputLimitExceededError:
        raise ValueError(f"{label} exceeded its diagnostic output limit.") from None
    guard()
    if code:
        raise ValueError(f"The verified {label} Windows CPU worker could not complete inference.")


def identity(name, base_sha, mac_site, mac_python):
    """Bind receipt components to the originating interpreter on either reading host."""
    if base_sha == archives.BASE_SHA256:
        if name not in SITE_DIGESTS:
            raise ValueError("Unverified Windows runtime identity.")
        return {
            "python_sha256": archives.PYTHON_SHA256,
            "runtime_files_sha256": SITE_DIGESTS[name],
        }
    return {"python_sha256": mac_python, "runtime_files_sha256": mac_site}


def approved(name, base_sha, mac_bases):
    return base_sha in mac_bases or (base_sha == archives.BASE_SHA256 and name in SITE_DIGESTS)


def open_read(path):
    if os.name == "nt":
        from .windows_files import open_path

        return open_path(path)
    return os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
