"""Windows x64 local OpenSSH transport for manifested Loci remote compute.

This module owns only host-side process execution, OpenSSH executable resolution,
safe Windows path/argv rendering, environment prompt protection, bounded binary
stream capture, and Job Object process-tree cancellation on Windows.
"""

from __future__ import annotations

import contextlib
import ctypes
import os
import re
import subprocess
import threading
import time
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path, PureWindowsPath
from typing import Any

from .resource_limits import _ExtendedLimits
from .windows_paths import validate_component

MAX_WINDOWS_COMMAND_LINE_CHARS = 32_760
MAX_JOB_MEMORY_BYTES = 8 << 30
CREATE_NEW_PROCESS_GROUP = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0x00000200)
CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
WINDOWS_CREATION_FLAGS = CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP

_JOB_OBJECT_EXTENDED_LIMIT_INFORMATION = 9
_JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000

_POLL_INTERVAL_SECONDS = 0.05
_TRANSFER_CHECK_INTERVAL_SECONDS = 0.25
_READ_CHUNK_BYTES = 8192
_WRITE_CHUNK_BYTES = 65536

_OPENSSH_BARE_NAMES = frozenset({"ssh", "scp", "ssh-keygen"})
_OPENSSH_EXE_NAMES = frozenset({"ssh.exe", "scp.exe", "ssh-keygen.exe"})
_WINDOWS_DRIVE_PREFIX = re.compile(r"^[A-Za-z]:[\\/]")

# On Windows, /dev/null is not the OS null device and could resolve to a file
# under <drive>:\dev\null. NUL is the reserved Win32 null device.
WINDOWS_PINNED_SSH_OPTIONS = (
    "-o",
    "GlobalKnownHostsFile=NUL",
    "-o",
    "UpdateHostKeys=no",
    "-o",
    "ControlPath=none",
    "-o",
    "ClearAllForwardings=yes",
    "-o",
    "ForwardAgent=no",
)

# Strip variables that can trigger interactive GUI/terminal prompts or preload
# untrusted code while preserving USERPROFILE/HOME/SSH_AUTH_SOCK/PATH/SystemRoot
# so user-defined OpenSSH aliases and ssh-agent continue to work.
_STRIPPED_ENV_UPPER = frozenset(
    {
        "DISPLAY",
        "DYLD_INSERT_LIBRARIES",
        "GIT_ASKPASS",
        "LD_PRELOAD",
        "PYTHONINSPECT",
        "PYTHONSTARTUP",
        "SSH_ASKPASS",
        "SSH_ASKPASS_REQUIRE",
        "VSCODE_GIT_ASKPASS_EXTRA_ARGS",
        "VSCODE_GIT_ASKPASS_MAIN",
        "VSCODE_GIT_ASKPASS_NODE",
    }
)

_KERNEL32_LOCK = threading.Lock()
_KERNEL32: Any = None


class OutputLimitExceededError(RuntimeError):
    """Raised when a subprocess writes more raw bytes than its configured cap."""


def _output_tree(entries):
    """Reject ambiguous Windows names and file/directory conflicts before transfer."""
    root = {}
    for entry in entries:
        parts = entry.relative_path.split("/")
        if len(parts) > 64:
            raise ValueError("Too many nested output folders")
        branch = root
        for index, name in enumerate(parts):
            validate_component(name)
            canonical = name.casefold()
            if index == len(parts) - 1:
                if canonical in branch:
                    raise ValueError("Conflicting remote output paths")
                branch[canonical] = (name, entry)
            else:
                saved, branch = branch.setdefault(canonical, (name, {}))
                if saved != name or not isinstance(branch, dict):
                    raise ValueError("Conflicting remote output paths")
    return root


def retrieve_manifest(destination: Path, entries, receive) -> tuple[Path, ...]:
    """Publish all outputs together, using only created directories and files."""
    from .windows_files import create_directory, staged_file, staged_tree

    tree = _output_tree(entries)

    def fill(parent, path, branch):
        for name, item in branch.values():
            if isinstance(item, dict):
                fd = create_directory(parent, name)
                try:
                    fill(fd, path / name, item)
                finally:
                    os.close(fd)
            else:
                with staged_file(parent, name, expected=(item.size_bytes, item.sha256)) as fd:
                    receive(item, fd)
        if set(os.listdir(path)) != {name for name, _ in branch.values()}:
            raise ValueError("Unexpected file in private retrieval folder")

    with staged_tree(destination, ".loci-retrieve-", max_depth=64) as (path, parent):
        fill(parent, path, tree)
    return tuple(destination / entry.relative_path for entry in entries)


def _is_control_char(character: str) -> bool:
    code = ord(character)
    return code < 32 or code == 127


def validate_windows_local_path(path: Path | str, name: str) -> str:
    """Validate a local Windows drive-letter file path for OpenSSH/SCP argv."""
    value = os.fspath(path)
    if (
        not isinstance(value, str)
        or not value
        or any(_is_control_char(character) for character in value)
        or '"' in value
        or value.startswith(("\\\\", "//"))
        or not _WINDOWS_DRIVE_PREFIX.match(value)
        or value.endswith(("\\", "/"))
    ):
        raise ValueError(
            f"{name} must be a local Windows drive file path without unsafe characters"
        )
    return value


def render_windows_known_hosts_option(path: Path | str) -> str:
    """Render a strict UserKnownHostsFile option for Win32-OpenSSH.

    Forward slashes avoid backslash/quote re-parsing ambiguity between
    CreateProcessW, OpenSSH argv_split, and scp->ssh option forwarding, while
    escaping % prevents OpenSSH token expansion.
    """
    try:
        value = validate_windows_local_path(path, "known_hosts_file")
    except ValueError as exc:
        raise ValueError("known_hosts_file contains unsupported OpenSSH path characters") from exc
    if "${" in value:
        raise ValueError("known_hosts_file contains unsupported OpenSSH path characters")
    normalized = value.replace("\\", "/").replace("%", "%%")
    return f'UserKnownHostsFile="{normalized}"'


def render_windows_identity_option(path: Path | str) -> str:
    # -i probes the literal path before expanding tokens. Use the config form
    # so a literal percent sign has the same meaning for ssh and scp.
    value = validate_windows_local_path(path, "identity_file")
    if "${" in value:
        raise ValueError("identity_file contains unsupported OpenSSH path characters")
    normalized = value.replace("\\", "/").replace("%", "%%")
    return f'IdentityFile="{normalized}"'


@contextlib.contextmanager
def configured_command(arguments: list[str]):
    """Hold the checked alias file while OpenSSH reads it, including scp's child."""
    if arguments[0] not in {"ssh", "scp"} or arguments[:3] == ["ssh", "-G", "-F"]:
        # The alias importer has already pinned -G's file until dispatch ends.
        yield arguments
        return
    from .compute_targets_windows import alias_config

    with alias_config() as config:
        yield [arguments[0], "-F", str(config), *arguments[1:]]


def render_windows_scp_local_path(path: Path | str, name: str = "local path") -> str:
    """Validate and return a local Windows drive path safe for scp operands."""
    return validate_windows_local_path(path, name)


def validate_windows_argv(arguments: Sequence[str]) -> list[str]:
    """Validate an argument vector for shell-free CreateProcessW execution."""
    if not arguments:
        raise ValueError("A command argument vector cannot be empty.")
    rendered: list[str] = []
    for index, raw in enumerate(arguments):
        if not isinstance(raw, str):
            raise ValueError("Command arguments must be strings")
        if "\x00" in raw:
            raise ValueError("Command arguments cannot contain NUL bytes")
        if index == 0 and (not raw or any(_is_control_char(character) for character in raw)):
            raise ValueError("Command executable contains unsupported characters")
        rendered.append(raw)
    command_line = subprocess.list2cmdline(rendered)
    if len(command_line) > MAX_WINDOWS_COMMAND_LINE_CHARS:
        raise ValueError("Windows command line exceeds the supported CreateProcess limit")
    return rendered


def _env_lookup(environ: Mapping[str, str], target_upper: str) -> str | None:
    for key, value in environ.items():
        if key.upper() == target_upper:
            return value
    return None


def _default_is_file(candidate: str) -> bool:
    try:
        return Path(candidate).is_file()
    except OSError:
        return False


def resolve_windows_executable(
    program: str,
    *,
    environ: Mapping[str, str] | None = None,
    is_file: Callable[[str], bool] | None = None,
) -> str:
    """Resolve an OpenSSH or explicit absolute .exe without shell or CWD lookup.

    Never resolves .bat/.cmd/.com/.ps1 scripts or relative/UNC PATH entries.
    """
    if not isinstance(program, str) or not program or any(_is_control_char(c) for c in program):
        raise ValueError("Command executable contains unsupported characters")
    env = os.environ if environ is None else environ
    check_file = _default_is_file if is_file is None else is_file
    lowered = program.lower()

    if lowered in _OPENSSH_BARE_NAMES or lowered in _OPENSSH_EXE_NAMES:
        exe_name = lowered if lowered.endswith(".exe") else f"{lowered}.exe"
        path_value = _env_lookup(env, "PATH") or ""
        for raw_entry in path_value.split(";"):
            entry = raw_entry.strip().strip('"')
            if (
                not entry
                or any(_is_control_char(c) for c in entry)
                or entry.startswith(("\\\\", "//"))
                or not _WINDOWS_DRIVE_PREFIX.match(entry)
            ):
                continue
            candidate = str(PureWindowsPath(entry) / exe_name)
            if check_file(candidate):
                return candidate
        for root_key in ("SYSTEMROOT", "WINDIR"):
            root = (_env_lookup(env, root_key) or "").strip().strip('"')
            if (
                root
                and not any(_is_control_char(c) for c in root)
                and not root.startswith(("\\\\", "//"))
                and _WINDOWS_DRIVE_PREFIX.match(root)
            ):
                candidate = str(PureWindowsPath(root) / "System32" / "OpenSSH" / exe_name)
                if check_file(candidate):
                    return candidate
        raise FileNotFoundError(f"OpenSSH executable not found: {exe_name}")

    # Non-OpenSSH executables (e.g. sys.executable in tests or frozen worker)
    # must be explicit absolute drive-letter .exe files, never batch/shell scripts.
    validate_windows_local_path(program, "executable")
    if PureWindowsPath(program).suffix.lower() != ".exe":
        raise ValueError("Windows command transport requires a native .exe executable")
    if not check_file(program):
        raise FileNotFoundError(f"Executable not found: {program}")
    return program


def sanitize_windows_env(environ: Mapping[str, str] | None = None) -> dict[str, str]:
    """Return a child environment that blocks SSH askpass/GUI prompts."""
    source = os.environ if environ is None else environ
    sanitized: dict[str, str] = {}
    for key, value in source.items():
        if key.upper() in _STRIPPED_ENV_UPPER:
            continue
        sanitized[key] = value
    sanitized["SSH_ASKPASS_REQUIRE"] = "never"
    return sanitized


def _load_kernel32() -> Any:
    global _KERNEL32
    if os.name != "nt":
        raise OSError("Windows Job Objects are only available on Windows")
    with _KERNEL32_LOCK:
        if _KERNEL32 is None:
            kernel = ctypes.WinDLL("kernel32", use_last_error=True)
            _configure_kernel32(kernel)
            _KERNEL32 = kernel
        return _KERNEL32


def _configure_kernel32(kernel: Any) -> None:
    signatures = {
        "CreateJobObjectW": ([ctypes.c_void_p, ctypes.c_wchar_p], ctypes.c_void_p),
        "SetInformationJobObject": (
            [ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p, ctypes.c_uint32],
            ctypes.c_int,
        ),
        "AssignProcessToJobObject": ([ctypes.c_void_p, ctypes.c_void_p], ctypes.c_int),
        "TerminateJobObject": ([ctypes.c_void_p, ctypes.c_uint32], ctypes.c_int),
        "CloseHandle": ([ctypes.c_void_p], ctypes.c_int),
    }
    for name, (arguments, result) in signatures.items():
        function = getattr(kernel, name)
        function.argtypes, function.restype = arguments, result


class WindowsProcessJob:
    """Owned Windows Job Object guaranteeing process-tree termination without orphans."""

    def __init__(
        self,
        kernel: Any = None,
        *,
        cpu_seconds: int | None = None,
        memory_bytes: int | None = None,
    ) -> None:
        if cpu_seconds is not None and (
            type(cpu_seconds) is not int or not 1 <= cpu_seconds <= 86400
        ):
            raise ValueError("Invalid Windows worker CPU limit")
        if memory_bytes is not None and (
            type(memory_bytes) is not int or not 64 << 20 <= memory_bytes <= MAX_JOB_MEMORY_BYTES
        ):
            raise ValueError("Invalid Windows worker memory limit")
        if kernel is None:
            self._kernel = _load_kernel32()
        else:
            _configure_kernel32(kernel)
            self._kernel = kernel
        handle = self._kernel.CreateJobObjectW(None, None)
        if not handle:
            raise OSError("Cannot create the Windows transport process-tree Job Object")
        limits = _ExtendedLimits()
        limits.BasicLimitInformation.LimitFlags = _JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if cpu_seconds is not None:
            limits.BasicLimitInformation.LimitFlags |= 0x4  # JOB_OBJECT_LIMIT_JOB_TIME
            limits.BasicLimitInformation.PerJobUserTimeLimit = cpu_seconds * 10_000_000
        if memory_bytes is not None:
            limits.BasicLimitInformation.LimitFlags |= 0x200  # JOB_OBJECT_LIMIT_JOB_MEMORY
            limits.JobMemoryLimit = memory_bytes
        try:
            if not self._kernel.SetInformationJobObject(
                handle,
                _JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
                ctypes.byref(limits),
                ctypes.sizeof(limits),
            ):
                raise OSError("Cannot configure Windows transport Job Object kill-on-close")
        except BaseException:
            self._kernel.CloseHandle(handle)
            raise
        self._handle: Any = handle

    def assign(self, process: Any) -> None:
        if self._handle is None:
            raise OSError("Windows transport Job Object handle is closed")
        raw_handle = getattr(process, "_handle", None)
        if raw_handle is None:
            raise OSError("Subprocess did not expose a Windows process handle")
        if not self._kernel.AssignProcessToJobObject(self._handle, int(raw_handle)):
            # A process that already exited before assignment cannot leak children.
            if process.poll() is not None:
                return
            raise OSError("Cannot attach transport subprocess to Windows Job Object")

    def terminate(self, exit_code: int = 1) -> None:
        if self._handle is not None:
            self._kernel.TerminateJobObject(self._handle, exit_code)

    def close(self) -> None:
        handle = self._handle
        if handle is not None:
            self._handle = None
            self._kernel.CloseHandle(handle)


def _read_bounded(
    stream: Any,
    limit: int,
    sink: bytearray | int,
    overflow: threading.Event,
    done: threading.Event,
    wake: threading.Event,
    failed: threading.Event | None = None,
) -> None:
    reader = getattr(stream, "read1", stream.read)
    try:
        received = 0
        while True:
            chunk = reader(min(_READ_CHUNK_BYTES, limit + 1 - received))
            if not chunk:
                break
            received += len(chunk)
            if received > limit:
                overflow.set()
                wake.set()
                break
            if isinstance(sink, bytearray):
                sink.extend(chunk)
            else:
                pending = memoryview(chunk)
                while pending:
                    written = os.write(sink, pending)
                    if written <= 0:
                        raise OSError("Short write to the private transfer file")
                    pending = pending[written:]
        if failed is not None and received < limit:
            failed.set()
    except (OSError, ValueError):
        if failed is not None:
            failed.set()
    finally:
        if isinstance(sink, int):
            with contextlib.suppress(OSError):
                os.close(sink)
        with contextlib.suppress(OSError, ValueError):
            stream.close()
        done.set()
        wake.set()


def _write_input(stream: Any, payload: bytes) -> None:
    try:
        view = memoryview(payload)
        offset = 0
        while offset < len(view):
            written = stream.write(view[offset : offset + _WRITE_CHUNK_BYTES])
            if written is None:
                offset += _WRITE_CHUNK_BYTES
            elif written == 0:
                break
            else:
                offset += written
        stream.flush()
    except (BrokenPipeError, OSError, ValueError):
        pass
    finally:
        with contextlib.suppress(OSError, ValueError):
            stream.close()


def run_windows_subprocess(
    arguments: Sequence[str],
    *,
    input_bytes: bytes | None = None,
    timeout_seconds: float = 30,
    output_limit: int = 1024 * 1024,
    stderr_limit: int | None = None,
    cwd: Path | None = None,
    transfer_check: Callable[[], None] | None = None,
    stdout_file: tuple[int, int] | None = None,
    popen_factory: Callable[..., Any] = subprocess.Popen,
    job_factory: Callable[[], Any] | None = None,
    environ: Mapping[str, str] | None = None,
    executable_resolver: Callable[[str], str] | None = None,
    include_creationflags: bool | None = None,
) -> tuple[int, bytes, bytes]:
    """Execute one local transport command on Windows with strict bounds and tree cleanup."""
    if transfer_check is not None and input_bytes is not None:
        raise ValueError("A guarded upload may not take input")
    if (
        isinstance(timeout_seconds, bool)
        or not isinstance(timeout_seconds, (int, float))
        or timeout_seconds <= 0
    ):
        raise ValueError("Command timeout must be positive")
    if stderr_limit is None:
        stderr_limit = output_limit
    if any(type(limit) is not int or limit < 1 for limit in (output_limit, stderr_limit)):
        raise ValueError("Command output limit must be a positive integer")
    if stdout_file is not None and (
        input_bytes is not None or any(type(x) is not int or x < 0 for x in stdout_file)
    ):
        raise ValueError("Expected a file descriptor and a nonnegative byte count")
    validated = validate_windows_argv(arguments)
    resolved_executable = (
        resolve_windows_executable(validated[0], environ=environ)
        if executable_resolver is None
        else executable_resolver(validated[0])
    )
    command = [resolved_executable, *validated[1:]]
    # Re-check command line length after substituting the resolved .exe path.
    validate_windows_argv(command)
    if transfer_check is not None:
        transfer_check()
    child_env = sanitize_windows_env(environ)
    use_creationflags = (
        (os.name == "nt") if include_creationflags is None else include_creationflags
    )

    job = (WindowsProcessJob if job_factory is None else job_factory)()
    process: Any = None
    stdout_thread: threading.Thread | None = None
    stderr_thread: threading.Thread | None = None
    stdin_thread: threading.Thread | None = None
    stdout_buf = bytearray()
    stderr_buf = bytearray()
    overflow = threading.Event()
    stdout_done = threading.Event()
    write_failed = threading.Event()
    stderr_done = threading.Event()
    wake = threading.Event()
    finished_cleanly = False

    try:
        popen_kwargs: dict[str, Any] = {
            "executable": resolved_executable,
            "stdin": subprocess.PIPE if input_bytes is not None else subprocess.DEVNULL,
            "stdout": subprocess.PIPE,
            "stderr": subprocess.PIPE,
            "env": child_env,
            "shell": False,
            "close_fds": True,
        }
        if cwd is not None:
            popen_kwargs["cwd"] = cwd
        if use_creationflags:
            popen_kwargs["creationflags"] = WINDOWS_CREATION_FLAGS
        process = popen_factory(command, **popen_kwargs)
        job.assign(process)

        if process.stdout is not None:
            # The reader owns a duplicate, never a descriptor the caller could
            # reuse after a timeout. No remote process has a file handle.
            sink = stdout_buf if stdout_file is None else os.dup(stdout_file[0])
            limit = output_limit if stdout_file is None else stdout_file[1]
            stdout_thread = threading.Thread(
                target=_read_bounded,
                args=(
                    process.stdout,
                    limit,
                    sink,
                    overflow,
                    stdout_done,
                    wake,
                    write_failed if stdout_file is not None else None,
                ),
                daemon=True,
            )
            try:
                stdout_thread.start()
            except BaseException:
                if isinstance(sink, int):
                    os.close(sink)
                stdout_thread = None
                raise
        else:
            if stdout_file is not None:
                raise OSError("No pipe for the requested output")
            stdout_done.set()

        if process.stderr is not None:
            stderr_thread = threading.Thread(
                target=_read_bounded,
                args=(process.stderr, stderr_limit, stderr_buf, overflow, stderr_done, wake),
                daemon=True,
            )
            stderr_thread.start()
        else:
            stderr_done.set()

        if input_bytes is not None and process.stdin is not None:
            stdin_thread = threading.Thread(
                target=_write_input,
                args=(process.stdin, input_bytes),
                daemon=True,
            )
            stdin_thread.start()

        deadline = time.monotonic() + timeout_seconds
        next_check = time.monotonic() + _TRANSFER_CHECK_INTERVAL_SECONDS
        while True:
            wake.clear()
            if overflow.is_set():
                raise OutputLimitExceededError(
                    "A command returned more output than its bounded limit."
                )
            if write_failed.is_set():
                raise OSError("Remote output was truncated or could not be written")
            now = time.monotonic()
            if process.poll() is not None and stdout_done.is_set() and stderr_done.is_set():
                break
            if now >= deadline:
                raise subprocess.TimeoutExpired(command, timeout_seconds)
            if transfer_check is not None and now >= next_check:
                transfer_check()
                next_check = time.monotonic() + _TRANSFER_CHECK_INTERVAL_SECONDS
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise subprocess.TimeoutExpired(command, timeout_seconds)
            step = min(_POLL_INTERVAL_SECONDS, remaining)
            if transfer_check is not None:
                step = min(step, max(0.005, next_check - time.monotonic()))
            if stdout_done.is_set() and stderr_done.is_set():
                with contextlib.suppress(subprocess.TimeoutExpired):
                    process.wait(timeout=step)
            else:
                wake.wait(timeout=step)

        if overflow.is_set() or len(stdout_buf) > output_limit or len(stderr_buf) > stderr_limit:
            raise OutputLimitExceededError("A command returned more output than its bounded limit.")
        if write_failed.is_set():
            raise OSError("Remote output was truncated or could not be written")
        returncode = process.wait(timeout=1)
        finished_cleanly = True
        return returncode, bytes(stdout_buf), bytes(stderr_buf)
    finally:
        if not finished_cleanly or (process is not None and process.poll() is None):
            with contextlib.suppress(OSError):
                job.terminate(1)
            if process is not None:
                with contextlib.suppress(OSError, ProcessLookupError):
                    if process.poll() is None:
                        process.kill()
                with contextlib.suppress(OSError, subprocess.TimeoutExpired):
                    process.wait(timeout=5)
        # Closing the Job Object handle enforces JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        # so even after a normal exit no detached grandchild process can survive.
        with contextlib.suppress(OSError):
            job.close()
        for thread in (stdin_thread, stdout_thread, stderr_thread):
            if thread is not None:
                thread.join(timeout=2.0)
        if process is not None:
            for stream in (process.stdin, process.stdout, process.stderr):
                if stream is not None and not getattr(stream, "closed", False):
                    with contextlib.suppress(OSError, ValueError, RuntimeError):
                        stream.close()
