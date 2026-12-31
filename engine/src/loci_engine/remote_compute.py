"""Strict SSH adapters for manifested Loci research work.

The public API exposes fixed lifecycle operations, never a generic remote-shell
method.  OpenSSH remains the transport authority and uses the user's explicit
known-hosts file with strict host-key checking.  Scheduler and remote helper
commands are constructed only from validated typed values.
"""

from __future__ import annotations

import contextlib
import hashlib
import hmac
import json
import math
import os
import queue
import re
import shlex
import shutil
import signal
import stat
import subprocess
import tempfile
import threading
import time
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Any, Literal, Protocol, TypeAlias

from .file_fingerprint import identity as _file_identity

MAX_COMMAND_OUTPUT_BYTES = 1024 * 1024
MAX_LOG_BYTES = 1024 * 1024
MAX_MANIFEST_BYTES = 4 * 1024 * 1024
MAX_OUTPUT_MANIFEST_BYTES = MAX_COMMAND_OUTPUT_BYTES
MAX_STAGE_FILE_BYTES = 512 * 1024 * 1024 * 1024
_STAGE_BLOCK_BYTES = 1024 * 1024

_ALIAS = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
_HOST_LOOKUP = re.compile(r"^(?:[A-Za-z0-9._-]+|\[[A-Za-z0-9:._-]+\]:[1-9][0-9]{0,4})$")
_TOKEN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
if os.name == "nt":
    from .remote_compute_windows import WINDOWS_PINNED_SSH_OPTIONS as PINNED_SSH_OPTIONS
else:
    PINNED_SSH_OPTIONS = (
        "-o",
        "GlobalKnownHostsFile=/dev/null",
        "-o",
        "UpdateHostKeys=no",
        "-o",
        "ControlPath=none",
        "-o",
        "ClearAllForwardings=yes",
        "-o",
        "ForwardAgent=no",
    )


def _identity_options(path: Path) -> tuple[str, ...]:
    if os.name == "nt":
        from .remote_compute_windows import render_windows_identity_option

        return "-o", "IdentitiesOnly=yes", "-o", render_windows_identity_option(path)
    return "-o", "IdentitiesOnly=yes", "-i", str(path)


_REQUEST_KEY = re.compile(r"^[a-f0-9]{32}$")
_SHA256 = re.compile(r"^[a-f0-9]{64}$")
_HOST_FINGERPRINT = re.compile(r"^SHA256:[A-Za-z0-9+/]{20,100}={0,2}$")
_PBS_JOB_ID = (
    r"[0-9]{1,10}(?:\[[0-9]{0,10}\])?"
    r"(?:\.[A-Za-z0-9](?:[A-Za-z0-9_-]*[A-Za-z0-9])?)*"
)
_JOB_ID_PATTERNS = {
    "pbs": _PBS_JOB_ID,
    "pbspro": _PBS_JOB_ID,
    "slurm": r"[1-9][0-9]{0,9}(?:_[0-9]{1,10})?",
    "direct": r"(?!1$)[1-9][0-9]{0,9}",
}
_MEDIA_TYPE = re.compile(r"^[a-z][a-z0-9.+-]{0,63}/[A-Za-z0-9][A-Za-z0-9.+-]{0,127}$")
_REMOTE_PATH = re.compile(r"^/[A-Za-z0-9._/-]+$")
_RELATIVE_PATH = re.compile(r"^[A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+)*$")

Scheduler = Literal["direct", "pbs", "pbspro", "slurm"]
JobState = Literal["reserved", "submitted", "queued", "running", "finished", "failed", "unknown"]


def valid_remote_job_id(scheduler: str, job_id: object) -> bool:
    """Check a persisted identity against the same grammar used before remote commit."""
    return (
        isinstance(job_id, str)
        and len(job_id) <= 128
        and scheduler in _JOB_ID_PATTERNS
        and re.fullmatch(_JOB_ID_PATTERNS[scheduler], job_id) is not None
    )


class RemoteComputeError(RuntimeError):
    """Raised when a remote operation fails or returns untrusted data."""


@dataclass(frozen=True, slots=True)
class CommandResult:
    returncode: int
    stdout: str
    stderr: str


class CommandRunner(Protocol):
    def run(
        self,
        arguments: Sequence[str],
        *,
        input_bytes: bytes | None = None,
        timeout_seconds: int = 30,
        output_limit: int = MAX_COMMAND_OUTPUT_BYTES,
        file_size_limit: int | None = None,
    ) -> CommandResult: ...


def _stream_remaining(deadline: float, check) -> float:
    if check is not None:
        check()
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise RemoteComputeError("Remote stream transfer timed out")
    return remaining


class _StreamTransfer:
    """Supervise one binary pipe without blocking the caller's cancellation checks.

    Windows anonymous pipes cannot be selected. On both platforms a single
    worker owns the blocking I/O, including buffered flush and close. Only one
    operation can be outstanding. All file access and checks stay on the caller.
    """

    def __init__(self, timeout_seconds: float, check):
        if not math.isfinite(timeout_seconds) or timeout_seconds <= 0:
            raise ValueError("Stream timeout must be positive and finite")
        self.deadline = time.monotonic() + timeout_seconds
        self.check = check
        self.overflow = threading.Event()
        self.failed = threading.Event()
        self.stdout = bytearray()
        self.stderr = bytearray()
        self.requests: queue.Queue = queue.Queue(maxsize=2)  # One operation and a stop signal.
        self.replies: queue.Queue = queue.Queue(maxsize=1)
        self.threads: list[threading.Thread] = []

    def poll(self) -> float:
        remaining = _stream_remaining(self.deadline, self.check)
        if self.overflow.is_set():
            raise RemoteComputeError("A command returned more output than its bounded limit.")
        if self.failed.is_set():
            raise RemoteComputeError("Remote stream failed while reading command output")
        return min(0.1, remaining)

    def start(self, process, upload: bool, limit: int) -> None:
        self.process = process
        self.pipe = process.stdin if upload else process.stdout
        assert self.pipe is not None and process.stdout is not None and process.stderr is not None
        self._start(self._serve)
        self._start(self._drain, process.stderr, limit, self.stderr)
        if upload:
            self._start(self._drain, process.stdout, limit, self.stdout)

    def _start(self, target, *args) -> None:
        thread = threading.Thread(target=target, args=args, daemon=True)
        thread.start()
        self.threads.append(thread)

    def _drain(self, pipe, limit: int, sink: bytearray) -> None:
        try:
            reader = getattr(pipe, "read1", pipe.read)
            while chunk := reader(min(8192, limit + 1 - len(sink))):
                if len(sink) + len(chunk) > limit:
                    self.overflow.set()
                    break
                sink.extend(chunk)
        except (OSError, ValueError):
            self.failed.set()
        finally:
            with contextlib.suppress(OSError, ValueError):
                pipe.close()

    def _serve(self) -> None:
        try:
            while (request := self.requests.get()) is not None:
                operation, args = request
                self.replies.put_nowait(operation(*args))
        except BaseException as exc:
            self.replies.put_nowait(exc)
        finally:
            with contextlib.suppress(OSError, ValueError):
                self.pipe.close()

    def _io(self, operation, *args):
        timeout = self.poll()
        self.requests.put_nowait((operation, args))
        while True:
            try:
                reply = self.replies.get(timeout=timeout)
            except queue.Empty:
                timeout = self.poll()
                continue
            if isinstance(reply, BaseException):
                raise reply
            return reply

    def write(self, data: bytes) -> None:
        view = memoryview(data)
        while view:
            written = self._io(self.pipe.write, view[:65536])
            if not written or not 0 < written <= min(65536, len(view)):
                raise RemoteComputeError("Short write to remote staging stream")
            view = view[written:]

    def read_line(self) -> bytes:
        line = self._io(self.pipe.readline, 8193)
        if len(line) > 8192:
            raise RemoteComputeError("Remote output stream framing line exceeded its bound")
        if not line.endswith(b"\n"):
            raise RemoteComputeError("Remote output stream ended before framing header")
        return line

    def read_header(self, entry: OutputEntry) -> None:
        expected = f"{entry.relative_path}\t{entry.size_bytes}\t{entry.sha256}\n".encode("ascii")
        if self.read_line() != expected:
            raise RemoteComputeError("Remote output stream entry disagreed with verified manifest")

    def read_exact(self, size: int):
        reader = getattr(self.pipe, "read1", self.pipe.read)
        while size > 0:
            chunk = self._io(reader, min(65536, size))
            if not chunk:
                raise RemoteComputeError("Remote output stream was truncated before completion")
            size -= len(chunk)
            yield chunk

    def finish_upload(self) -> CommandResult:
        self._io(self.pipe.flush)
        self._io(self.pipe.close)
        return CommandResult(
            self._wait(),
            self.stdout.decode("utf-8", errors="replace"),
            self.stderr.decode("utf-8", errors="replace"),
        )

    def finish_download(self, count: int) -> None:
        if self.read_line() != f"LOCIDONE\t{count}\n".encode("ascii"):
            raise RemoteComputeError(
                "Remote output stream ended without a valid completion trailer"
            )
        if self._io(self.pipe.read, 1):
            raise RemoteComputeError("Remote output stream contained unexpected trailing bytes")
        if self._wait() != 0:
            raise RemoteComputeError("Remote output stream failed post-transfer verification")

    def _wait(self) -> int:
        for reader in self.threads[1:]:
            while reader.is_alive():
                reader.join(timeout=self.poll())
        while True:
            try:
                code = self.process.wait(timeout=self.poll())
                self.poll()
                return code
            except subprocess.TimeoutExpired:
                continue

    def close(self) -> None:
        self.requests.put_nowait(None)
        for thread in self.threads:
            thread.join(timeout=1)


class SubprocessRunner:
    """Run argument vectors without a local shell and with bounded captured output."""

    def receive_file(self, arguments: list[str], fd: int, size: int) -> None:
        """On Windows the owner writes exactly the approved bytes, never SCP."""
        from .remote_compute_windows import (
            OutputLimitExceededError,
            configured_command,
            run_windows_subprocess,
        )

        if (
            arguments[:1] != ["ssh"]
            or type(size) is not int
            or not 0 <= size <= MAX_STAGE_FILE_BYTES
        ):
            raise RemoteComputeError("Invalid Windows transfer request")
        try:
            # A RequestTTY setting in a researcher's config must not transform
            # binary SSH output, even when that setting is 'force'.
            with configured_command(["ssh", "-T", *arguments[1:]]) as command:
                code, _, _ = run_windows_subprocess(
                    command, timeout_seconds=600, stdout_file=(fd, size)
                )
        except InterruptedError:
            raise
        except (OutputLimitExceededError, OSError, ValueError, subprocess.TimeoutExpired) as exc:
            raise RemoteComputeError("Remote output transfer failed verification") from exc
        if code != 0:
            raise RemoteComputeError("The remote worker could not verify the requested output")

    def run(
        self,
        arguments: Sequence[str],
        *,
        input_bytes: bytes | None = None,
        timeout_seconds: int = 30,
        output_limit: int = MAX_COMMAND_OUTPUT_BYTES,
        file_size_limit: int | None = None,
        transfer_check=None,
    ) -> CommandResult:
        if not arguments:
            raise RemoteComputeError("A command argument vector cannot be empty.")
        if not 1 <= output_limit <= MAX_COMMAND_OUTPUT_BYTES:
            raise RemoteComputeError("Command output limit is outside the supported range.")
        command = list(arguments)
        if file_size_limit is not None:
            if os.name != "posix":
                raise RemoteComputeError(
                    "Bounded artifact transfer requires POSIX file-size limits"
                )
            if type(file_size_limit) is not int or not 1 <= file_size_limit <= MAX_STAGE_FILE_BYTES:
                raise RemoteComputeError("Artifact file-size limit is invalid")
            from .research_process import research_command

            # The fixed helper execs SCP in this same owned process group and
            # applies RLIMIT_FSIZE before it can write any transfer file.
            command = research_command(
                ["bounded-transfer", "--file-size-limit", str(file_size_limit), *command]
            )
        if os.name == "nt":
            if transfer_check is not None and input_bytes is not None:
                raise ValueError("A guarded upload may not take input")
            from .remote_compute_windows import (
                OutputLimitExceededError,
                configured_command,
                run_windows_subprocess,
            )

            try:
                with configured_command(command) as configured:
                    returncode, out, err = run_windows_subprocess(
                        configured,
                        input_bytes=input_bytes,
                        timeout_seconds=timeout_seconds,
                        output_limit=output_limit,
                        transfer_check=transfer_check,
                    )
            except InterruptedError:
                raise
            except OutputLimitExceededError as exc:
                raise RemoteComputeError(
                    "A command returned more output than its bounded limit."
                ) from exc
            except (OSError, subprocess.TimeoutExpired, ValueError) as exc:
                raise RemoteComputeError(f"Command transport failed: {arguments[0]}") from exc
            return CommandResult(
                returncode,
                out.decode("utf-8", errors="replace"),
                err.decode("utf-8", errors="replace"),
            )
        with tempfile.TemporaryFile() as stdout, tempfile.TemporaryFile() as stderr:
            try:
                if transfer_check is None:
                    completed = subprocess.run(
                        command,
                        input=input_bytes,
                        # The parent may be a JSON-RPC worker. SSH must never
                        # inherit that input pipe and consume another app request.
                        stdin=subprocess.DEVNULL if input_bytes is None else None,
                        stdout=stdout,
                        stderr=stderr,
                        check=False,
                        timeout=timeout_seconds,
                    )
                else:
                    if input_bytes is not None:
                        raise ValueError("A guarded upload may not take input")
                    transfer_check()
                    completed = subprocess.Popen(
                        command,
                        stdin=subprocess.DEVNULL,
                        stdout=stdout,
                        stderr=stderr,
                        start_new_session=os.name == "posix",
                    )
                    try:
                        deadline = time.monotonic() + timeout_seconds
                        while True:
                            try:
                                completed.wait(timeout=0.25)
                                break
                            except subprocess.TimeoutExpired:
                                if time.monotonic() >= deadline:
                                    raise
                                transfer_check()
                    except BaseException:
                        import contextlib
                        import signal

                        with contextlib.suppress(ProcessLookupError):
                            if os.name == "posix":
                                os.killpg(completed.pid, signal.SIGKILL)
                            else:
                                completed.kill()
                        completed.wait()
                        raise
            except InterruptedError:
                raise
            except (OSError, subprocess.TimeoutExpired) as exc:
                raise RemoteComputeError(f"Command transport failed: {arguments[0]}") from exc
            stdout.seek(0)
            stderr.seek(0)
            out = stdout.read(output_limit + 1)
            err = stderr.read(output_limit + 1)
        if len(out) > output_limit or len(err) > output_limit:
            raise RemoteComputeError("A command returned more output than its bounded limit.")
        return CommandResult(
            completed.returncode,
            out.decode("utf-8", errors="replace"),
            err.decode("utf-8", errors="replace"),
        )

    @staticmethod
    def _terminate_stream_process(process: Any, windows_job: Any = None) -> None:
        if windows_job is not None:
            with contextlib.suppress(OSError):
                windows_job.terminate(1)
        with contextlib.suppress(OSError, ProcessLookupError):
            if os.name == "posix" and process.returncode is None:
                # Keep the leader unreaped until all pipes have closed. A child
                # can still hold a pipe after the leader has exited.
                os.killpg(process.pid, signal.SIGKILL)
            elif process.poll() is None:
                process.kill()
        with contextlib.suppress(OSError, subprocess.TimeoutExpired):
            process.wait(timeout=5)
        if windows_job is not None:
            with contextlib.suppress(OSError):
                windows_job.close()

    @contextlib.contextmanager
    def _stream_exchange(
        self,
        arguments: Sequence[str],
        transfer: _StreamTransfer,
        *,
        upload: bool,
        output_limit: int = MAX_COMMAND_OUTPUT_BYTES,
    ):
        transfer.poll()
        try:
            with self._open_stream_process(arguments, stdin_pipe=upload) as (process, _job):
                transfer.start(process, upload, output_limit)
                if not upload and transfer.read_line() != b"LOCISTREAM1\n":
                    raise RemoteComputeError("Remote output stream has an invalid framing header")
                yield
        finally:
            # Terminate the owned process tree first. Closing a buffered pipe
            # from the caller can itself block waiting for a read/write lock.
            transfer.close()

    @contextlib.contextmanager
    def _open_stream_process(
        self,
        arguments: Sequence[str],
        *,
        stdin_pipe: bool,
    ):
        """Spawn one binary-safe SSH stream process with OS tree cleanup."""
        if not arguments or arguments[0] != "ssh":
            raise RemoteComputeError("Streaming transfer requires a pinned SSH command")
        # Force -T so user RequestTTY=force cannot corrupt binary streams.
        command = ["ssh", "-T", *arguments[1:]]
        windows_job = None
        process = None
        if os.name == "nt":
            from .remote_compute_windows import (
                WINDOWS_CREATION_FLAGS,
                WindowsProcessJob,
                configured_command,
                resolve_windows_executable,
                sanitize_windows_env,
                validate_windows_argv,
            )

            with configured_command(command) as configured:
                validated = validate_windows_argv(configured)
                executable = resolve_windows_executable(validated[0])
                resolved = [executable, *validated[1:]]
                validate_windows_argv(resolved)
                windows_job = WindowsProcessJob()
                try:
                    process = subprocess.Popen(
                        resolved,
                        executable=executable,
                        stdin=subprocess.PIPE if stdin_pipe else subprocess.DEVNULL,
                        stdout=subprocess.PIPE,
                        stderr=subprocess.PIPE,
                        env=sanitize_windows_env(),
                        shell=False,
                        close_fds=True,
                        creationflags=WINDOWS_CREATION_FLAGS,
                    )
                    windows_job.assign(process)
                    yield process, windows_job
                finally:
                    if process is not None:
                        self._terminate_stream_process(process, windows_job)
                    elif windows_job is not None:
                        with contextlib.suppress(OSError):
                            windows_job.close()
            return
        try:
            process = subprocess.Popen(
                command,
                stdin=subprocess.PIPE if stdin_pipe else subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                start_new_session=True,
                close_fds=True,
            )
            yield process, None
        finally:
            if process is not None:
                self._terminate_stream_process(process, None)

    def stream_stage(
        self,
        arguments: Sequence[str],
        entries: Sequence[StageEntry],
        manifest_bytes: bytes,
        manifest_sha: str,
        *,
        timeout_seconds: float = 3600,
        output_limit: int = MAX_COMMAND_OUTPUT_BYTES,
        check=None,
    ) -> CommandResult:
        """Stream verified local inputs over one pinned SSH connection."""
        transfer = _StreamTransfer(timeout_seconds, check)
        transfer.poll()
        if type(output_limit) is not int or not 1 <= output_limit <= MAX_COMMAND_OUTPUT_BYTES:
            raise RemoteComputeError("Command output limit is outside the supported range.")
        batch = _StageBatch.prepare(entries, manifest_bytes, manifest_sha, transfer.poll)
        try:
            with self._stream_exchange(arguments, transfer, upload=True, output_limit=output_limit):
                transfer.write(b"LOCISTREAM1\n")
                for source in batch.verified:
                    source.send(transfer)
                transfer.write(
                    f"staging-manifest.json\t{len(manifest_bytes)}\t{manifest_sha}\n".encode(
                        "ascii"
                    )
                )
                transfer.write(manifest_bytes)
                transfer.write(f"LOCIDONE\t{len(batch)}\n".encode("ascii"))
                return transfer.finish_upload()
        except InterruptedError:
            raise
        except OSError as exc:
            raise RemoteComputeError("Remote staging stream failed before verification") from exc

    def stream_retrieve(
        self,
        arguments: Sequence[str],
        entries: Sequence[OutputEntry],
        destination: Path,
        *,
        max_output_bytes: int | None = None,
        timeout_seconds: float = 3600,
        check=None,
    ) -> tuple[Path, ...]:
        """Retrieve verified outputs over one pinned SSH stream."""
        transfer = _StreamTransfer(timeout_seconds, check)
        transfer.poll()
        if not 1 <= len(entries) <= 10_000:
            raise RemoteComputeError("Invalid output stream file count")
        entries = tuple(entries)
        if any(type(e.size_bytes) is not int or e.size_bytes < 0 for e in entries):
            raise RemoteComputeError("Invalid output stream file size")
        total_bytes = sum(e.size_bytes for e in entries)
        if total_bytes > MAX_STAGE_FILE_BYTES or (
            max_output_bytes is not None and total_bytes > max_output_bytes
        ):
            raise RemoteComputeError("Remote output stream exceeded bounded transfer authority")
        if os.name == "nt":
            from .remote_compute_windows import _output_tree
            from .windows_files import create_directory, staged_file, staged_tree

            _output_tree(entries)
            with self._stream_exchange(arguments, transfer, upload=False):
                try:
                    with staged_tree(destination, ".loci-retrieve-", max_depth=64) as (
                        stage_path,
                        stage_parent_fd,
                    ):
                        dir_fds: dict[tuple[str, ...], int] = {(): stage_parent_fd}
                        try:
                            for entry in entries:
                                transfer.read_header(entry)
                                parts = tuple(PurePosixPath(entry.relative_path).parts)
                                prefix: tuple[str, ...] = ()
                                for comp in parts[:-1]:
                                    parent_fd = dir_fds[prefix]
                                    prefix = (*prefix, comp)
                                    if prefix not in dir_fds:
                                        dir_fds[prefix] = create_directory(parent_fd, comp)
                                with staged_file(
                                    dir_fds[parts[:-1]],
                                    parts[-1],
                                    expected=(entry.size_bytes, entry.sha256),
                                    check=transfer.poll,
                                ) as fd:
                                    for chunk in transfer.read_exact(entry.size_bytes):
                                        view = memoryview(chunk)
                                        while view:
                                            written = os.write(fd, view)
                                            if written <= 0:
                                                raise OSError("Short write to staged output")
                                            view = view[written:]
                            transfer.finish_download(len(entries))
                        finally:
                            for key, fd in list(dir_fds.items()):
                                if key:
                                    with contextlib.suppress(OSError):
                                        os.close(fd)
                except InterruptedError:
                    raise
                except RemoteComputeError:
                    raise
                except (OSError, ValueError, subprocess.TimeoutExpired) as exc:
                    raise RemoteComputeError(
                        "Could not verify the complete remote output on local NTFS"
                    ) from exc
            return tuple(
                destination.joinpath(*PurePosixPath(e.relative_path).parts) for e in entries
            )

        from .export import _rename_noreplace
        from .research_data_export import _package_stage

        destination = destination.parent.resolve(strict=True) / destination.name
        if destination.exists() or destination.is_symlink():
            raise ValueError("Output destination must be an absent absolute path")
        # Keep partial files under one pinned, private sibling until the
        # trailer, EOF, child status and every payload have all been verified.
        with _package_stage(destination, ".loci-retrieve-") as stage:
            records = {}
            with self._stream_exchange(arguments, transfer, upload=False):
                for entry in entries:
                    transfer.read_header(entry)
                    digest = hashlib.sha256()
                    written_bytes = 0
                    fd = _create_stream_output(stage.files, entry.relative_path)
                    with os.fdopen(fd, "wb") as sink:
                        for chunk in transfer.read_exact(entry.size_bytes):
                            sink.write(chunk)
                            digest.update(chunk)
                            written_bytes += len(chunk)
                        sink.flush()
                        os.fsync(sink.fileno())
                    if written_bytes != entry.size_bytes or not hmac.compare_digest(
                        digest.hexdigest(), entry.sha256
                    ):
                        raise RemoteComputeError(
                            "A retrieved output failed hash or size verification"
                        )
                    records[entry.relative_path] = {
                        "sha256": entry.sha256,
                        "size_bytes": written_bytes,
                    }
                transfer.finish_download(len(entries))
            stage.flush()
            stage.publish(records, _rename_noreplace, transfer.poll)
        return tuple(destination / name for name in records)


def _create_stream_output(root_fd: int, relative_path: str) -> int:
    """Walk from the private POSIX staging handle without following links."""
    parts = PurePosixPath(_relative_path(relative_path, "output path")).parts
    if not parts:
        raise RemoteComputeError("A local output target is invalid")
    parent = os.dup(root_fd)
    try:
        for part in parts[:-1]:
            with contextlib.suppress(FileExistsError):
                os.mkdir(part, 0o700, dir_fd=parent)
            child = os.open(part, os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY, dir_fd=parent)
            os.close(parent)
            parent = child
        return os.open(
            parts[-1], os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=parent
        )
    finally:
        os.close(parent)


def _plain_absolute_path(value: str | Path, name: str) -> str:
    text = str(value)
    if not _REMOTE_PATH.fullmatch(text):
        raise ValueError(f"{name} must be a conservative absolute POSIX path")
    path = PurePosixPath(text)
    if (
        str(path) != text
        or any(part in {"", ".", ".."} for part in path.parts[1:])
        or len(path.parts) < 4
    ):
        raise ValueError(f"{name} must identify a specific directory below a user root")
    return str(path)


def _relative_path(value: str, name: str) -> str:
    if not _RELATIVE_PATH.fullmatch(value):
        raise ValueError(f"{name} must be a conservative relative path")
    path = PurePosixPath(value)
    if any(part in {"", ".", ".."} for part in path.parts):
        raise ValueError(f"{name} cannot contain empty, current, or parent components")
    return str(path)


def _sha(value: str, name: str) -> str:
    if not _SHA256.fullmatch(value):
        raise ValueError(f"{name} must be a lowercase SHA-256")
    return value


def _token(value: str, name: str) -> str:
    if not _TOKEN.fullmatch(value):
        raise ValueError(f"{name} contains unsupported characters")
    return value


def _known_hosts_option(path: Path) -> str:
    if os.name == "nt":
        from .remote_compute_windows import render_windows_known_hosts_option

        return render_windows_known_hosts_option(path)
    # -o values are parsed again by OpenSSH; an argv element alone does not
    # preserve a space-containing path (notably macOS Application Support).
    value = str(path)
    if any(ord(character) < 32 or ord(character) == 127 for character in value) or "${" in value:
        raise ValueError("known_hosts_file contains unsupported OpenSSH path characters")
    value = value.replace("%", "%%").replace("\\", "\\\\").replace('"', '\\"')
    return f'UserKnownHostsFile="{value}"'


def _local_scp_path(path: Path, name: str) -> str:
    if os.name == "nt":
        from .remote_compute_windows import render_windows_scp_local_path

        return render_windows_scp_local_path(path, name)
    return str(path)


@dataclass(frozen=True, slots=True)
class ConnectionProfile:
    alias: str
    known_host: str
    known_hosts_file: Path
    host_key_sha256: str
    runtime_python: str
    remote_project_root: str
    remote_output_root: str
    scheduler: Scheduler
    scheduler_bin_dir: str | None = None
    identity_file: Path | None = None
    queue: str | None = None
    account: str | None = None
    pbs_gpu_resource: str | None = None
    allow_direct_compute: bool = False
    remote_input_roots: tuple[str, ...] = ()
    connect_timeout_seconds: int = 10
    managed: dict[str, str] | None = None

    def validate(self) -> None:
        if not _ALIAS.fullmatch(self.alias):
            raise ValueError("SSH alias contains unsupported characters")
        if not _HOST_LOOKUP.fullmatch(self.known_host):
            raise ValueError("known_host must be an exact known_hosts lookup name")
        if not self.known_hosts_file.is_absolute() or not self.known_hosts_file.is_file():
            raise ValueError("known_hosts_file must be an existing absolute plain file")
        if self.known_hosts_file.is_symlink():
            raise ValueError("known_hosts_file cannot be a symlink")
        _known_hosts_option(self.known_hosts_file)
        if not _HOST_FINGERPRINT.fullmatch(self.host_key_sha256):
            raise ValueError("host_key_sha256 must be an OpenSSH SHA256 fingerprint")
        _plain_absolute_path(self.runtime_python, "runtime_python")
        if self.managed is not None:
            pin = self.managed
            if not isinstance(pin, dict) or set(pin) != {
                "root",
                "base",
                "python_sha256",
                "bundle_sha256",
                "runtime_sha256",
            }:
                raise ValueError("Invalid managed worker identity")
            root = _plain_absolute_path(pin["root"], "worker root")
            _plain_absolute_path(pin["base"], "base interpreter")
            for name in ("bundle_sha256", "python_sha256", "runtime_sha256"):
                _sha(pin[name], name)
            if self.runtime_python != root + "/runtime/bin/python":
                raise ValueError("Managed runtime path changed")
        project = _plain_absolute_path(self.remote_project_root, "remote_project_root")
        output = _plain_absolute_path(self.remote_output_root, "remote_output_root")
        if (
            project == output
            or PurePosixPath(project).is_relative_to(PurePosixPath(output))
            or (PurePosixPath(output).is_relative_to(PurePosixPath(project)))
        ):
            raise ValueError("Remote project and output roots must be separate trees")
        if self.scheduler not in {"direct", "pbs", "pbspro", "slurm"}:
            raise ValueError("Unsupported remote scheduler")
        if self.scheduler_bin_dir is not None:
            _plain_absolute_path(self.scheduler_bin_dir, "scheduler_bin_dir")
        if self.identity_file is not None:
            if not self.identity_file.is_absolute() or not self.identity_file.is_file():
                raise ValueError("identity_file must be an existing absolute file")
            if os.name == "nt":
                from .remote_compute_windows import validate_windows_local_path

                validate_windows_local_path(self.identity_file, "identity_file")
        for value, name in ((self.queue, "queue"), (self.account, "account")):
            if value is not None:
                _token(value, name)
        if self.pbs_gpu_resource is not None:
            _token(self.pbs_gpu_resource, "pbs_gpu_resource")
        if not isinstance(self.allow_direct_compute, bool):
            raise ValueError("allow_direct_compute must be boolean")
        if self.scheduler != "direct" and self.allow_direct_compute:
            raise ValueError("allow_direct_compute is valid only for a direct profile")
        if self.scheduler == "direct" and any(
            value is not None
            for value in (self.scheduler_bin_dir, self.queue, self.account, self.pbs_gpu_resource)
        ):
            raise ValueError("A direct profile cannot declare batch-scheduler fields")
        if (
            not isinstance(self.remote_input_roots, tuple)
            or len(self.remote_input_roots) > 16
            or any(not isinstance(value, str) for value in self.remote_input_roots)
        ):
            raise ValueError("remote_input_roots must be a tuple of at most 16 paths")
        resolved_inputs = [
            _plain_absolute_path(value, "remote_input_root") for value in self.remote_input_roots
        ]
        if len(set(resolved_inputs)) != len(resolved_inputs):
            raise ValueError("remote_input_roots must be unique")
        for index, remote_input in enumerate(resolved_inputs):
            input_path = PurePosixPath(remote_input)
            for other in map(PurePosixPath, resolved_inputs[index + 1 :]):
                if input_path.is_relative_to(other) or other.is_relative_to(input_path):
                    raise ValueError("Remote input roots must be separate trees")
            for managed in (PurePosixPath(project), PurePosixPath(output)):
                if (
                    input_path == managed
                    or input_path.is_relative_to(managed)
                    or managed.is_relative_to(input_path)
                ):
                    raise ValueError("Remote input roots must be separate from managed run roots")
        if not 1 <= self.connect_timeout_seconds <= 60:
            raise ValueError("connect_timeout_seconds must be between 1 and 60")

    def binary(self, name: str) -> str:
        _token(name, "scheduler command")
        return f"{self.scheduler_bin_dir}/{name}" if self.scheduler_bin_dir else name

    def run_root(self, request_key: str) -> str:
        if not _REQUEST_KEY.fullmatch(request_key):
            raise ValueError("request_key must contain 32 lowercase hexadecimal characters")
        return f"{self.remote_project_root}/.loci-runs/{request_key}"

    def output_root(self, request_key: str) -> str:
        if not _REQUEST_KEY.fullmatch(request_key):
            raise ValueError("request_key must contain 32 lowercase hexadecimal characters")
        return f"{self.remote_output_root}/.loci-runs/{request_key}"

    def cleanup_receipt_path(self, request_key: str) -> str:
        if not _REQUEST_KEY.fullmatch(request_key):
            raise ValueError("request_key must contain 32 lowercase hexadecimal characters")
        return f"{self.remote_project_root}/.loci-cleanups/{request_key}.json"


@dataclass(frozen=True, slots=True)
class ResourceRequest:
    cpus: int = 1
    memory_mb: int = 4096
    wall_minutes: int = 30
    gpus: int = 0

    def validate(self) -> None:
        for name, value, lower, upper in (
            ("cpus", self.cpus, 1, 256),
            ("memory_mb", self.memory_mb, 256, 2_097_152),
            ("wall_minutes", self.wall_minutes, 1, 7 * 24 * 60),
            ("gpus", self.gpus, 0, 16),
        ):
            if isinstance(value, bool) or not isinstance(value, int) or not lower <= value <= upper:
                raise ValueError(f"{name} must be an integer between {lower} and {upper}")

    @property
    def walltime(self) -> str:
        hours, minutes = divmod(self.wall_minutes, 60)
        return f"{hours:02d}:{minutes:02d}:00"


@dataclass(frozen=True, slots=True)
class RemoteRequest:
    request_key: str
    request_sha256: str
    project_id: str
    resources: ResourceRequest

    def validate(self) -> None:
        if not _REQUEST_KEY.fullmatch(self.request_key):
            raise ValueError("request_key must contain 32 lowercase hexadecimal characters")
        _sha(self.request_sha256, "request_sha256")
        if not _REQUEST_KEY.fullmatch(self.project_id):
            raise ValueError("project_id must contain 32 lowercase hexadecimal characters")
        self.resources.validate()


class TrainingRequest(RemoteRequest):
    """Local launch policy. No extra wire fields or user-provided command flags."""

    __slots__ = ()


@dataclass(frozen=True, slots=True)
class StageEntry:
    local_path: Path
    remote_relative_path: str
    sha256: str
    size_bytes: int

    def validate(self) -> None:
        _relative_path(self.remote_relative_path, "remote_relative_path")
        _sha(self.sha256, "staged file SHA-256")
        if (
            not self.local_path.is_absolute()
            or self.local_path.is_symlink()
            or (not self.local_path.is_file())
        ):
            raise ValueError("Staged input must be an absolute plain local file")
        if type(self.size_bytes) is not int or not 0 <= self.size_bytes <= MAX_STAGE_FILE_BYTES:
            raise ValueError("Staged file size is outside the supported range")


@contextlib.contextmanager
def _stage_input(entry: StageEntry):
    """Open one plain input and bind both path and handle throughout this pass."""
    path = entry.local_path
    before = path.lstat()
    if not stat.S_ISREG(before.st_mode) or before.st_size != entry.size_bytes:
        raise RemoteComputeError("A staged input does not match its manifest identity")
    if os.name == "nt":
        from .windows_files import open_path

        fd = open_path(path)
    else:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        held = os.fstat(fd)
        signature = _file_identity(before)
        # The CRT and Windows pathname can report different ctime semantics.
        fields = 4 if os.name == "nt" else 5
        if not stat.S_ISREG(held.st_mode) or _file_identity(held)[:fields] != signature[:fields]:
            raise RemoteComputeError("A staged source changed during opening")
        with os.fdopen(fd, "rb", closefd=False) as stream:
            yield stream, signature
        if _file_identity(os.fstat(fd)) != _file_identity(held) or (
            _file_identity(path.lstat()) != signature
        ):
            raise RemoteComputeError("A staged source changed during transfer")
    finally:
        os.close(fd)


def _stage_blocks(stream, size: int, check):
    while size:
        check()
        length = min(size, _STAGE_BLOCK_BYTES)
        block = stream.read(length)
        if len(block) != length:
            raise RemoteComputeError("A staged input does not match its manifest identity")
        yield block
        size -= length
    if stream.read(1):
        raise RemoteComputeError("A staged source grew during transfer")


@dataclass(frozen=True, slots=True)
class _VerifiedStageInput:
    entry: StageEntry
    signature: tuple[int, ...]
    block_hashes: bytes

    @classmethod
    def verify(cls, entry: StageEntry, check) -> _VerifiedStageInput:
        check()
        digest = hashlib.sha256()
        # 32 bytes per MiB, at most 16 MiB plus one partial block per file
        # across the 512 GiB / 10,000-file stream. Hold just one file open.
        hashes = bytearray()
        with _stage_input(entry) as (stream, signature):
            for block in _stage_blocks(stream, entry.size_bytes, check):
                digest.update(block)
                hashes.extend(hashlib.sha256(block).digest())
        if not hmac.compare_digest(digest.hexdigest(), entry.sha256):
            raise RemoteComputeError("A staged input does not match its manifest identity")
        return cls(entry, signature, bytes(hashes))

    def send(self, transfer: _StreamTransfer) -> None:
        entry = self.entry
        with _stage_input(entry) as (stream, signature):
            if signature != self.signature:
                raise RemoteComputeError("A staged source changed after verification")
            transfer.write(
                f"{entry.remote_relative_path}\t{entry.size_bytes}\t{entry.sha256}\n".encode(
                    "ascii"
                )
            )
            offset = 0
            for block in _stage_blocks(stream, entry.size_bytes, transfer.poll):
                # Send exactly the immutable bytes just checked. An open file
                # descriptor alone cannot prevent concurrent in-place edits.
                digest = hashlib.sha256(block).digest()
                end = offset + len(digest)
                if not hmac.compare_digest(digest, self.block_hashes[offset:end]):
                    raise RemoteComputeError("A staged input does not match its manifest identity")
                transfer.write(block)
                offset = end


@dataclass(frozen=True, slots=True)
class StagingManifest:
    request_key: str
    request_sha256: str
    entries: tuple[StageEntry, ...]

    def validate(self) -> None:
        if not _REQUEST_KEY.fullmatch(self.request_key):
            raise ValueError("Invalid staging request key")
        _sha(self.request_sha256, "request_sha256")
        names: set[str] = set()
        for entry in self.entries:
            entry.validate()
            if entry.remote_relative_path in names:
                raise ValueError("Staging manifest contains duplicate destination paths")
            names.add(entry.remote_relative_path)

    def encoded(self) -> bytes:
        self.validate()
        document = {
            "schema": "loci.remote-staging/v1",
            "request_key": self.request_key,
            "request_sha256": self.request_sha256,
            "entries": [
                {
                    "path": entry.remote_relative_path,
                    "sha256": entry.sha256,
                    "size_bytes": entry.size_bytes,
                }
                for entry in self.entries
            ],
        }
        encoded = json.dumps(
            document, sort_keys=True, separators=(",", ":"), allow_nan=False
        ).encode()
        if len(encoded) > MAX_MANIFEST_BYTES:
            raise ValueError("Staging manifest exceeds the supported size")
        return encoded


class _StageBatch(Sequence[StageEntry]):
    """Carry preflight results across the runner boundary in manifest order."""

    def __init__(self, manifest: StagingManifest, check, *, expected=None):
        if not 1 <= len(manifest.entries) <= 10_000:
            raise RemoteComputeError("Invalid staging stream file count")
        self.entries = tuple(manifest.entries)
        frozen = StagingManifest(manifest.request_key, manifest.request_sha256, self.entries)
        self.encoded = frozen.encoded()
        self.sha256 = hashlib.sha256(self.encoded).hexdigest()
        if expected is not None and expected != (self.encoded, self.sha256):
            raise RemoteComputeError("Staging stream disagrees with the authorized manifest")
        self.total_bytes = sum(entry.size_bytes for entry in self.entries)
        if self.total_bytes > MAX_STAGE_FILE_BYTES:
            raise RemoteComputeError("Staged inputs exceed the supported aggregate byte limit")
        try:
            self.verified = tuple(_VerifiedStageInput.verify(e, check) for e in self.entries)
        except InterruptedError:
            raise
        except OSError as exc:
            raise RemoteComputeError("A staged source changed before transfer") from exc

    def __len__(self):
        return len(self.entries)

    def __getitem__(self, index):
        return self.entries[index]

    @classmethod
    def prepare(cls, entries, encoded: bytes, sha256: str, check) -> _StageBatch:
        # The low-level runner also accepts plain entries. Reconstruct the
        # canonical manifest so a valid file cannot be sent under another plan.
        if not isinstance(encoded, bytes) or len(encoded) > MAX_MANIFEST_BYTES:
            raise RemoteComputeError("Invalid staging manifest")
        if isinstance(entries, cls):
            if entries.encoded != encoded or entries.sha256 != sha256:
                raise RemoteComputeError("Staging stream disagrees with the authorized manifest")
            return entries
        if not 1 <= len(entries) <= 10_000:
            raise RemoteComputeError("Invalid staging stream file count")
        try:
            record = _parse_json(encoded.decode(), name="Staging manifest")
            manifest = StagingManifest(
                record["request_key"], record["request_sha256"], tuple(entries)
            )
        except (KeyError, TypeError, UnicodeError) as exc:
            raise RemoteComputeError("Invalid staging manifest") from exc
        return cls(manifest, check, expected=(encoded, sha256))


@dataclass(frozen=True, slots=True)
class RemoteSource:
    source_id: str
    relative_path: str
    sha256: str
    size_bytes: int
    permitted_root: str | None = None

    def validate(self) -> None:
        if not _REQUEST_KEY.fullmatch(self.source_id):
            raise ValueError("Remote source_id must contain 32 lowercase hexadecimal characters")
        _relative_path(self.relative_path, "remote source path")
        if self.permitted_root is not None:
            _plain_absolute_path(self.permitted_root, "remote source permitted_root")
        _sha(self.sha256, "remote source SHA-256")
        if (
            isinstance(self.size_bytes, bool)
            or not isinstance(self.size_bytes, int)
            or not 0 <= self.size_bytes <= MAX_STAGE_FILE_BYTES
        ):
            raise ValueError("Remote source size is outside the supported range")

    @property
    def location_key(self) -> tuple[str | None, str]:
        return self.permitted_root, self.relative_path


@dataclass(frozen=True, slots=True)
class RemoteRecipeTask:
    task_id: str
    source_id: str
    selection: dict[str, Any]
    recipe: dict[str, Any]
    operation: Literal["run_recipe"] = "run_recipe"
    channel_declarations: list[dict[str, Any]] | None = None

    def validate(self) -> None:
        if not _REQUEST_KEY.fullmatch(self.task_id):
            raise ValueError("Remote task_id must contain 32 lowercase hexadecimal characters")
        if not _REQUEST_KEY.fullmatch(self.source_id):
            raise ValueError("Remote task source_id is invalid")
        if self.operation != "run_recipe":
            raise ValueError("The remote worker accepts only the run_recipe operation")
        required = {"x", "y", "width", "height", "t", "c", "z", "level"}
        allowed = required | {"z_stop"}
        if (
            not isinstance(self.selection, dict)
            or not required <= set(self.selection)
            or (set(self.selection) - allowed)
        ):
            raise ValueError("Remote task selection fields are incomplete or unsupported")
        for name in required:
            value = self.selection[name]
            minimum = 1 if name in {"width", "height"} else 0
            if isinstance(value, bool) or not isinstance(value, int) or value < minimum:
                raise ValueError(f"Remote selection {name} is invalid")
        z_stop = self.selection.get("z_stop")
        if z_stop is not None and (
            isinstance(z_stop, bool) or not isinstance(z_stop, int) or z_stop <= self.selection["z"]
        ):
            raise ValueError("Remote selection z_stop must be greater than z")
        recipe_fields = {
            "steps",
            "segmentation",
            "measurement_channels",
            "gates",
            "working_bytes",
        }
        if not isinstance(self.recipe, dict) or set(self.recipe) != recipe_fields:
            raise ValueError("Remote recipe must use the shared run_recipe fields")
        working = self.recipe["working_bytes"]
        if (
            isinstance(working, bool)
            or not isinstance(working, int)
            or not 1 <= working <= 2 * 1024**3
        ):
            raise ValueError("Remote recipe working_bytes is outside the supported range")
        if not isinstance(self.recipe["steps"], list) or len(self.recipe["steps"]) > 100:
            raise ValueError("Remote recipe steps must be a bounded list")
        segmentation = self.recipe["segmentation"]
        if not isinstance(segmentation, dict) or segmentation.get("method") not in {
            "components",
            "watershed",
        }:
            raise ValueError("Remote segmentation method is unsupported")
        channels = self.recipe["measurement_channels"]
        if (
            not isinstance(channels, list)
            or len(channels) > 256
            or any(
                isinstance(item, bool) or not isinstance(item, int) or item < 0 for item in channels
            )
        ):
            raise ValueError("Remote measurement_channels are invalid")
        _validate_json_value(self.recipe, "remote recipe")
        if self.channel_declarations is not None:
            from .research_channels import validate_declarations

            validate_declarations(self.channel_declarations, len(self.channel_declarations))


REMOTE_CELLPOSE_RIGHTS_BASES = frozenset({"noncommercial-research", "written-commercial-clearance"})


@dataclass(frozen=True, slots=True)
class RemoteCellposeTask:
    """Path-free, exact-identity Cellpose task for a provisioned remote runtime."""

    task_id: str
    source_id: str
    selection: dict[str, Any]
    cellpose: dict[str, Any]
    operation: Literal["run_cellpose"] = "run_cellpose"
    channel_declarations: list[dict[str, Any]] | None = None

    def validate(self) -> None:
        if not _REQUEST_KEY.fullmatch(self.task_id):
            raise ValueError("Remote task_id must contain 32 lowercase hexadecimal characters")
        if not _REQUEST_KEY.fullmatch(self.source_id):
            raise ValueError("Remote task source_id is invalid")
        if self.operation != "run_cellpose":
            raise ValueError("A remote Cellpose task requires the run_cellpose operation")
        required_selection = {"x", "y", "width", "height", "t", "c", "z", "level"}
        if not isinstance(self.selection, dict) or set(self.selection) != required_selection:
            raise ValueError("Remote Cellpose selection must identify exactly one 2D plane")
        for name in required_selection:
            value = self.selection[name]
            minimum = 1 if name in {"width", "height"} else 0
            if isinstance(value, bool) or not isinstance(value, int) or value < minimum:
                raise ValueError(f"Remote selection {name} is invalid")

        fields = {
            "profile_id",
            "package_version",
            "artifact_id",
            "model_sha256",
            "model_size_bytes",
            "requested_device",
            "allow_cpu_fallback",
            "rights_basis",
            "settings",
            "measurement_channels",
            "gates",
            "working_bytes",
        }
        if not isinstance(self.cellpose, dict) or set(self.cellpose) != fields:
            raise ValueError("Remote Cellpose task has incomplete or unsupported fields")
        from dataclasses import asdict

        from .cellpose_backend import CELLPOSE_PACKAGE_VERSION, resolve_cellpose_model_spec
        from .models import CellposeSettings

        try:
            spec = resolve_cellpose_model_spec(self.cellpose["profile_id"])
        except (TypeError, ValueError) as exc:
            raise ValueError("Remote Cellpose profile is unsupported") from exc
        if (
            self.cellpose["package_version"] != CELLPOSE_PACKAGE_VERSION
            or self.cellpose["artifact_id"] != spec.artifact_id
            or self.cellpose["model_sha256"] != spec.sha256
            or self.cellpose["model_size_bytes"] != spec.size_bytes
        ):
            raise ValueError("Remote Cellpose runtime/model identity is not the pinned profile")
        requested_device = self.cellpose["requested_device"]
        if requested_device not in {"cpu", "cuda"}:
            raise ValueError("Remote Cellpose requested_device must be cpu or cuda")
        if not isinstance(self.cellpose["allow_cpu_fallback"], bool):
            raise ValueError("Remote Cellpose allow_cpu_fallback must be boolean")
        if self.cellpose["rights_basis"] not in REMOTE_CELLPOSE_RIGHTS_BASES:
            raise ValueError("Remote Cellpose rights_basis is unsupported")
        settings_value = self.cellpose["settings"]
        if not isinstance(settings_value, dict) or set(settings_value) != set(
            asdict(CellposeSettings())
        ):
            raise ValueError("Remote Cellpose settings must use the exact pinned settings schema")
        try:
            settings = CellposeSettings(**settings_value)
            settings.validate()
        except (TypeError, ValueError) as exc:
            raise ValueError("Remote Cellpose settings are invalid") from exc
        if settings.device != requested_device:
            raise ValueError("Remote Cellpose settings.device must match requested_device")
        working = self.cellpose["working_bytes"]
        if (
            isinstance(working, bool)
            or not isinstance(working, int)
            or not 1 <= working <= 2 * 1024**3
        ):
            raise ValueError("Remote Cellpose working_bytes is outside the supported range")
        channels = self.cellpose["measurement_channels"]
        if (
            not isinstance(channels, list)
            or len(channels) > 256
            or any(
                isinstance(item, bool) or not isinstance(item, int) or item < 0 for item in channels
            )
        ):
            raise ValueError("Remote Cellpose measurement_channels are invalid")
        if not isinstance(self.cellpose["gates"], list) or len(self.cellpose["gates"]) > 256:
            raise ValueError("Remote Cellpose gates must be a bounded list")
        _validate_json_value(self.cellpose, "remote Cellpose task")
        if self.channel_declarations is not None:
            from .research_channels import validate_declarations

            validate_declarations(self.channel_declarations, len(self.channel_declarations))


RemoteTask: TypeAlias = RemoteRecipeTask | RemoteCellposeTask


@dataclass(frozen=True, slots=True)
class RemoteWorkerRequest:
    """Exact canonical request consumed by ``research_cli remote-worker``."""

    request_key: str
    project_id: str
    resources: ResourceRequest
    sources: tuple[RemoteSource, ...]
    tasks: tuple[RemoteTask, ...]

    def encode(self, profile: ConnectionProfile) -> tuple[RemoteRequest, bytes]:
        if not _REQUEST_KEY.fullmatch(self.request_key):
            raise ValueError("Worker request_key must contain 32 lowercase hexadecimal characters")
        if not _REQUEST_KEY.fullmatch(self.project_id):
            raise ValueError("Worker project_id must contain 32 lowercase hexadecimal characters")
        self.resources.validate()
        if not self.sources or len(self.sources) > 10_000:
            raise ValueError("A remote worker request requires a bounded non-empty source list")
        if not self.tasks or len(self.tasks) > 10_000:
            raise ValueError("A remote worker request requires a bounded non-empty task list")
        source_ids: set[str] = set()
        source_paths: set[tuple[str | None, str]] = set()
        for source in self.sources:
            source.validate()
            if source.source_id in source_ids or source.location_key in source_paths:
                raise ValueError("Remote worker sources contain a duplicate identity or path")
            source_ids.add(source.source_id)
            source_paths.add(source.location_key)
        task_ids: set[str] = set()
        for task in self.tasks:
            task.validate()
            if task.task_id in task_ids:
                raise ValueError("Remote worker tasks contain duplicate identities")
            if task.source_id not in source_ids:
                raise ValueError("Remote worker task references an undeclared source")
            task_ids.add(task.task_id)
        cuda_tasks = [
            task
            for task in self.tasks
            if isinstance(task, RemoteCellposeTask) and task.cellpose["requested_device"] == "cuda"
        ]
        if cuda_tasks and self.resources.gpus < 1:
            raise ValueError("A CUDA Cellpose task requires at least one requested GPU")
        if self.resources.gpus and not cuda_tasks:
            raise ValueError("GPU resources require at least one CUDA Cellpose task")
        schema = (
            "loci.remote-worker-request/v2"
            if any(isinstance(task, RemoteCellposeTask) for task in self.tasks)
            else "loci.remote-worker-request/v1"
        )
        document = {
            "schema": schema,
            "request_key": self.request_key,
            "project_id": self.project_id,
            "output_root": profile.output_root(self.request_key),
            "resources": {
                "cpus": self.resources.cpus,
                "memory_mb": self.resources.memory_mb,
                "wall_minutes": self.resources.wall_minutes,
                "gpus": self.resources.gpus,
            },
            "sources": [
                {
                    "source_id": source.source_id,
                    "path": source.relative_path,
                    "sha256": source.sha256,
                    "size_bytes": source.size_bytes,
                    **(
                        {"permitted_root": source.permitted_root}
                        if source.permitted_root is not None
                        else {}
                    ),
                }
                for source in self.sources
            ],
            "tasks": [
                {
                    "task_id": task.task_id,
                    "operation": task.operation,
                    "source_id": task.source_id,
                    "selection": task.selection,
                    **(
                        {"recipe": task.recipe}
                        if isinstance(task, RemoteRecipeTask)
                        else {"cellpose": task.cellpose}
                    ),
                    **(
                        {"channel_declarations": task.channel_declarations}
                        if task.channel_declarations is not None
                        else {}
                    ),
                }
                for task in self.tasks
            ],
        }
        encoded = json.dumps(
            document, sort_keys=True, separators=(",", ":"), allow_nan=False
        ).encode()
        if len(encoded) > MAX_MANIFEST_BYTES:
            raise ValueError("Remote worker request exceeds the supported size")
        request = RemoteRequest(
            self.request_key,
            hashlib.sha256(encoded).hexdigest(),
            self.project_id,
            self.resources,
        )
        return request, encoded


@dataclass(frozen=True, slots=True)
class ConnectionReceipt:
    alias: str
    host_key_sha256: str
    operating_system: str
    runtime_version: str
    scheduler: Scheduler
    scheduler_version: str | None


@dataclass(frozen=True, slots=True)
class RemoteJobIdentity:
    request_key: str
    request_sha256: str
    scheduler: Scheduler
    remote_job_id: str | None
    state: JobState


@dataclass(frozen=True, slots=True)
class RemoteJobStatus:
    identity: RemoteJobIdentity
    state: JobState
    detail: str


@dataclass(frozen=True, slots=True)
class RemoteCleanupReceipt:
    request_key: str
    request_sha256: str
    scheduler: Scheduler
    remote_job_id: str
    owned_run_roots: int
    state: Literal["cleaned"]


@dataclass(frozen=True, slots=True)
class OutputEntry:
    relative_path: str
    sha256: str
    size_bytes: int
    media_type: str


@dataclass(frozen=True, slots=True)
class VerifiedOutputManifest:
    request_key: str
    request_sha256: str
    entries: tuple[OutputEntry, ...]


def _hash_file(path: Path, *, check=None) -> tuple[str, int]:
    try:
        before_path = path.lstat()
        descriptor = os.open(
            path,
            os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0),
        )
    except OSError as exc:
        raise RemoteComputeError("A staged source is no longer a plain file") from exc
    try:
        before = os.fstat(descriptor)
        if (
            not stat.S_ISREG(before_path.st_mode)
            or not stat.S_ISREG(before.st_mode)
            or (before.st_dev, before.st_ino) != (before_path.st_dev, before_path.st_ino)
            or before.st_size > MAX_STAGE_FILE_BYTES
        ):
            raise RemoteComputeError("A staged source is no longer a supported plain file")
        digest = hashlib.sha256()
        with os.fdopen(descriptor, "rb") as stream:
            descriptor = -1
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                if check:
                    check()
                digest.update(chunk)
            after = os.fstat(stream.fileno())
    finally:
        if descriptor >= 0:
            os.close(descriptor)
    try:
        after_path = path.lstat()
    except OSError as exc:
        raise RemoteComputeError("A staged source changed while it was hashed") from exc
    identity_before = (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns)
    identity_after = (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns)
    path_identity = (after_path.st_dev, after_path.st_ino)
    if identity_before != identity_after or path_identity != (after.st_dev, after.st_ino):
        raise RemoteComputeError("A staged source changed while it was hashed")
    return digest.hexdigest(), int(after.st_size)


def _validate_json_value(value: Any, name: str, *, depth: int = 0) -> None:
    if depth > 24:
        raise ValueError(f"{name} is nested too deeply")
    if value is None or isinstance(value, (str, bool, int)):
        if isinstance(value, str) and (
            len(value) > 16_384 or any(ord(character) < 32 for character in value)
        ):
            raise ValueError(f"{name} contains invalid text")
        return
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError(f"{name} contains a non-finite number")
        return
    if isinstance(value, list):
        if len(value) > 10_000:
            raise ValueError(f"{name} contains an oversized list")
        for item in value:
            _validate_json_value(item, name, depth=depth + 1)
        return
    if isinstance(value, dict):
        if len(value) > 1_000:
            raise ValueError(f"{name} contains an oversized object")
        for key, item in value.items():
            if (
                not isinstance(key, str)
                or not key
                or len(key) > 256
                or any(ord(character) < 32 for character in key)
            ):
                raise ValueError(f"{name} contains an invalid key")
            _validate_json_value(item, name, depth=depth + 1)
        return
    raise ValueError(f"{name} contains a non-JSON value")


def _parse_json(
    text: str,
    *,
    maximum: int = MAX_MANIFEST_BYTES,
    name: str = "Remote JSON",
) -> Any:
    if len(text.encode()) > maximum:
        raise RemoteComputeError(f"{name} exceeds the supported size")

    def pairs(items: list[tuple[str, Any]]) -> dict[str, Any]:
        result: dict[str, Any] = {}
        for key, value in items:
            if key in result:
                raise RemoteComputeError("Remote JSON contains duplicate keys")
            result[key] = value
        return result

    def reject_constant(_value: str) -> None:
        raise RemoteComputeError("Remote JSON contains a non-finite number")

    try:
        return json.loads(text, object_pairs_hook=pairs, parse_constant=reject_constant)
    except (TypeError, ValueError) as exc:
        if isinstance(exc, RemoteComputeError):
            raise
        raise RemoteComputeError("Remote JSON is malformed") from exc


_BASE_CHECK = r"""
import hashlib, os, sys
expected = sys.argv.pop(1)
with os.fdopen(os.open(sys.executable, os.O_RDONLY | os.O_NOFOLLOW), "rb") as base:
    if hashlib.file_digest(base, "sha256").hexdigest() != expected:
        raise SystemExit("The configured base Python has changed")
"""

_DISCOVERY_SCRIPT = r"""
import json,os,select,signal,subprocess,sys,time
runtime,scheduler,scheduler_binary,*roots=sys.argv[1:]
if scheduler not in {'direct','pbs','pbspro','slurm'} or not 2<=len(roots)<=18:
 raise SystemExit('Remote discovery arguments are invalid')
def version(command,label):
 try:
  process=subprocess.Popen(command,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,
   stderr=subprocess.PIPE,start_new_session=True)
 except OSError: raise SystemExit(label+' readiness probe failed')
 streams={process.stdout:bytearray(),process.stderr:bytearray()}; complete=False
 deadline=time.monotonic()+10
 try:
  pending=list(streams)
  while pending:
   remaining=deadline-time.monotonic()
   if remaining<=0: raise ValueError('deadline')
   readable,_,_=select.select(pending,[],[],remaining)
   if not readable: raise ValueError('deadline')
   for stream in readable:
    data=streams[stream]; chunk=os.read(stream.fileno(),4097-len(data))
    if not chunk: pending.remove(stream); continue
    data.extend(chunk)
    if len(data)>4096: raise ValueError('output limit')
  code=process.wait(timeout=max(0.001,deadline-time.monotonic())); complete=True
 except (OSError,ValueError,subprocess.TimeoutExpired):
  raise SystemExit(label+' readiness probe exceeded its output or time bound')
 finally:
  if not complete:
   try: os.killpg(process.pid,signal.SIGKILL)
   except ProcessLookupError: pass
   process.wait()
  for stream in streams: stream.close()
 stdout,stderr=(bytes(data) for data in streams.values())
 if code: raise SystemExit(label+' readiness probe failed')
 text=(stdout or stderr).decode('utf-8',errors='replace').strip()
 if not text: raise SystemExit(label+' readiness probe returned no version')
 return text
operating_system=version(['uname','-s'],'Operating system')
if operating_system!='Linux': raise SystemExit('The remote worker currently requires Linux')
runtime_version=version([runtime,'--version'],'Python runtime')
scheduler_version=None
if scheduler!='direct':
 scheduler_version=version([scheduler_binary,'--version'],'Scheduler')
for root in roots:
 if not os.path.isdir(root): raise SystemExit('An approved remote root is not a directory')
print(json.dumps({'schema':'loci.remote-discovery/v1','operating_system':operating_system,
 'runtime_version':runtime_version,'scheduler':scheduler,'scheduler_version':scheduler_version,
 'verified_root_count':len(roots)},sort_keys=True,separators=(',',':')))
""".strip()

_SETUP_SCRIPT = r"""
import os,stat,sys
project_root,*roots=sys.argv[1:]
for root in (project_root,*roots):
 s=os.lstat(root)
 if not stat.S_ISDIR(s.st_mode): raise SystemExit(40)
 runs=os.path.join(root,'.loci-runs')
 try: os.mkdir(runs,0o700)
 except FileExistsError:
  if not stat.S_ISDIR(os.lstat(runs).st_mode): raise SystemExit(41)
cleanups=os.path.join(project_root,'.loci-cleanups')
try: os.mkdir(cleanups,0o700)
except FileExistsError:
 if not stat.S_ISDIR(os.lstat(cleanups).st_mode): raise SystemExit(41)
print('READY')
""".strip()

_RESERVE_SCRIPT = r"""
import json,os,stat,sys
key,request_sha,project_root,output_root=sys.argv[1:]
marker={'schema':'loci.remote-run/v1','request_key':key,'request_sha256':request_sha}
payload=json.dumps(marker,sort_keys=True,separators=(',',':')).encode()
for base in (project_root,output_root):
 if not stat.S_ISDIR(os.lstat(base).st_mode): raise SystemExit(40)
 runs=os.path.join(base,'.loci-runs')
 if not stat.S_ISDIR(os.lstat(runs).st_mode): raise SystemExit(41)
 root=os.path.join(runs,key); created=False
 try: os.mkdir(root,0o700); created=True
 except FileExistsError:
  if not stat.S_ISDIR(os.lstat(root).st_mode): raise SystemExit(42)
 mark=os.path.join(root,'.loci-owned.json')
 if created:
  fd=os.open(mark,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
  with os.fdopen(fd,'wb') as f: f.write(payload); f.flush(); os.fsync(f.fileno())
 else:
  ms=os.lstat(mark)
  if not stat.S_ISREG(ms.st_mode) or ms.st_size>4096: raise SystemExit(43)
  fd=os.open(mark,os.O_RDONLY|os.O_NOFOLLOW); fs=os.fstat(fd)
  if not stat.S_ISREG(fs.st_mode) or (fs.st_dev,fs.st_ino)!=(ms.st_dev,ms.st_ino):
   os.close(fd); raise SystemExit(43)
  with os.fdopen(fd,'rb') as f: existing=f.read(4097)
  if existing!=payload: raise SystemExit(43)
print('RESERVED')
""".strip()

_RECEIVE_SCRIPT = r"""
import hashlib,json,os,stat,sys
root,relative,expected,size_text,temp,key,request_sha=sys.argv[1:]
if not stat.S_ISDIR(os.lstat(root).st_mode): raise SystemExit(42)
mark=os.path.join(root,'.loci-owned.json'); ms=os.lstat(mark)
if not stat.S_ISREG(ms.st_mode) or ms.st_size>4096: raise SystemExit(43)
fd=os.open(mark,os.O_RDONLY|os.O_NOFOLLOW); fs=os.fstat(fd)
if not stat.S_ISREG(fs.st_mode) or (fs.st_dev,fs.st_ino)!=(ms.st_dev,ms.st_ino):
 os.close(fd); raise SystemExit(43)
with os.fdopen(fd) as f: marker=json.load(f)
owned={'schema':'loci.remote-run/v1','request_key':key,'request_sha256':request_sha}
if marker!=owned: raise SystemExit(43)
size=int(size_text); base=os.path.realpath(root); source=os.path.join(root,temp)
s=os.lstat(source)
if not stat.S_ISREG(s.st_mode) or s.st_size!=size: raise SystemExit(44)
h=hashlib.sha256()
with open(source,'rb') as f:
 for block in iter(lambda:f.read(1048576),b''): h.update(block)
if h.hexdigest()!=expected: raise SystemExit(45)
parts=relative.split('/'); parent=root
for part in parts[:-1]:
 parent=os.path.join(parent,part)
 try: os.mkdir(parent,0o700)
 except FileExistsError:
  if not stat.S_ISDIR(os.lstat(parent).st_mode): raise SystemExit(46)
destination=os.path.join(root,*parts)
destination_parent=os.path.realpath(os.path.dirname(destination))
if os.path.commonpath((base,destination_parent))!=base: raise SystemExit(47)
try: ds=os.lstat(destination)
except FileNotFoundError: pass
else:
 if not stat.S_ISREG(ds.st_mode) or ds.st_size!=size: raise SystemExit(48)
 dh=hashlib.sha256()
 with open(destination,'rb') as f:
  for block in iter(lambda:f.read(1048576),b''): dh.update(block)
 if dh.hexdigest()!=expected: raise SystemExit(48)
 os.unlink(source); print('EXISTING'); raise SystemExit(0)
os.rename(source,destination); print('STAGED')
""".strip()

_STDIN_FILE_SCRIPT = r"""
import hashlib,json,os,stat,sys
root,name,expected,key,request_sha=sys.argv[1:]
if not stat.S_ISDIR(os.lstat(root).st_mode): raise SystemExit(42)
mark=os.path.join(root,'.loci-owned.json'); ms=os.lstat(mark)
if not stat.S_ISREG(ms.st_mode) or ms.st_size>4096: raise SystemExit(43)
fd=os.open(mark,os.O_RDONLY|os.O_NOFOLLOW); fs=os.fstat(fd)
if not stat.S_ISREG(fs.st_mode) or (fs.st_dev,fs.st_ino)!=(ms.st_dev,ms.st_ino):
 os.close(fd); raise SystemExit(43)
with os.fdopen(fd) as f: marker=json.load(f)
owned={'schema':'loci.remote-run/v1','request_key':key,'request_sha256':request_sha}
if marker!=owned: raise SystemExit(43)
data=sys.stdin.buffer.read(4194305)
if len(data)>4194304 or hashlib.sha256(data).hexdigest()!=expected: raise SystemExit(49)
path=os.path.join(root,name)
try: fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
except FileExistsError:
 s=os.lstat(path)
 if not stat.S_ISREG(s.st_mode): raise SystemExit(48)
 with open(path,'rb') as f: existing=f.read(4194305)
 if existing!=data: raise SystemExit(48)
 print('EXISTING'); raise SystemExit(0)
with os.fdopen(fd,'wb') as f: f.write(data); f.flush(); os.fsync(f.fileno())
print('STAGED')
""".strip()

_RUNTIME_SETUP_SCRIPT = r"""
import os,stat,sys
base,key=sys.argv[1:]
if not stat.S_ISDIR(os.lstat(base).st_mode): raise SystemExit(40)
cache=os.path.join(base,'.loci-runtime')
try: os.mkdir(cache,0o700)
except FileExistsError:
 if not stat.S_ISDIR(os.lstat(cache).st_mode): raise SystemExit(41)
root=os.path.join(cache,key); created=False
try: os.mkdir(root,0o700); created=True
except FileExistsError:
 if not stat.S_ISDIR(os.lstat(root).st_mode): raise SystemExit(42)
mark=os.path.join(root,'.loci-runtime-owned')
if created:
 fd=os.open(mark,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
 with os.fdopen(fd,'w') as f: f.write(key+'\n'); f.flush(); os.fsync(f.fileno())
else:
 s=os.lstat(mark)
 if not stat.S_ISREG(s.st_mode) or s.st_size>65: raise SystemExit(43)
 fd=os.open(mark,os.O_RDONLY|os.O_NOFOLLOW); fs=os.fstat(fd)
 if (fs.st_dev,fs.st_ino)!=(s.st_dev,s.st_ino): os.close(fd); raise SystemExit(43)
 with os.fdopen(fd) as f: value=f.read(66)
 if value!=key+'\n': raise SystemExit(43)
print('READY')
""".strip()

_RUNTIME_RECEIVE_SCRIPT = r"""
import hashlib,os,stat,sys
root,expected,size_text=sys.argv[1:]; name=expected+'.whl'; temp='.'+name
if not stat.S_ISDIR(os.lstat(root).st_mode): raise SystemExit(40)
source=os.path.join(root,temp); destination=os.path.join(root,name); size=int(size_text)
s=os.lstat(source)
if not stat.S_ISREG(s.st_mode) or s.st_size!=size: raise SystemExit(44)
h=hashlib.sha256()
with open(source,'rb') as f:
 for block in iter(lambda:f.read(1048576),b''): h.update(block)
if h.hexdigest()!=expected: raise SystemExit(45)
try: ds=os.lstat(destination)
except FileNotFoundError: os.rename(source,destination); print('STAGED')
else:
 if not stat.S_ISREG(ds.st_mode) or ds.st_size!=size: raise SystemExit(48)
 dh=hashlib.sha256()
 with open(destination,'rb') as f:
  for block in iter(lambda:f.read(1048576),b''): dh.update(block)
 if dh.hexdigest()!=expected: raise SystemExit(48)
 os.unlink(source); print('EXISTING')
""".strip()

_SUBMIT_SCRIPT = r"""
import json,os,re,stat,subprocess,sys,tempfile
root,log_root,key,request_sha,scheduler=sys.argv[1:6]; command=sys.argv[6:]
owned={'schema':'loci.remote-run/v1','request_key':key,'request_sha256':request_sha}
for candidate in (root,log_root):
 if not stat.S_ISDIR(os.lstat(candidate).st_mode): raise SystemExit(51)
 mark=os.path.join(candidate,'.loci-owned.json'); ms=os.lstat(mark)
 if not stat.S_ISREG(ms.st_mode) or ms.st_size>4096: raise SystemExit(51)
 fd=os.open(mark,os.O_RDONLY|os.O_NOFOLLOW); fs=os.fstat(fd)
 if not stat.S_ISREG(fs.st_mode) or (fs.st_dev,fs.st_ino)!=(ms.st_dev,ms.st_ino):
  os.close(fd); raise SystemExit(51)
 with os.fdopen(fd) as f: marker=json.load(f)
 if marker!=owned: raise SystemExit(51)
state_path=os.path.join(root,'submit.json')
reservation={'schema':'loci.remote-submit/v1','request_key':key,'request_sha256':request_sha,'scheduler':scheduler,'state':'submitting','remote_job_id':None}
try:
 fd=os.open(state_path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
 with os.fdopen(fd,'w') as f:
  json.dump(reservation,f,sort_keys=True,separators=(',',':'))
  f.flush(); os.fsync(f.fileno())
except FileExistsError:
 s=os.lstat(state_path)
 if not stat.S_ISREG(s.st_mode) or s.st_size>8192: raise SystemExit(55)
 with open(state_path) as f: print(f.read(8193)); raise SystemExit(0)
# An error after dispatch cannot rule out acceptance. Leave the reservation
# in place until a validated identity replaces it, even if the reply is lost.
if scheduler=='direct':
 out=open(os.path.join(log_root,'stdout.log'),'ab',buffering=0)
 err=open(os.path.join(log_root,'stderr.log'),'ab',buffering=0)
 process=subprocess.Popen(
  command,cwd=root,stdin=subprocess.DEVNULL,stdout=out,stderr=err,start_new_session=True
 )
 job_id=str(process.pid)
else:
 result=subprocess.run(command,cwd=root,stdin=subprocess.DEVNULL,capture_output=True,text=True,timeout=120,check=False)
 if result.returncode: raise RuntimeError(result.stderr[:1000])
 job_id=result.stdout.strip()
 if scheduler=='slurm' and ';' in job_id:
  job_id,cluster=job_id.split(';',1)
  if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}',cluster):
   raise RuntimeError('invalid Slurm cluster')
patterns=__JOB_ID_PATTERNS__
if scheduler not in patterns or len(job_id)>128 or not re.fullmatch(patterns[scheduler],job_id):
 raise RuntimeError('invalid job id')
reservation.update(state='submitted',remote_job_id=job_id)
fd,temp=tempfile.mkstemp(prefix='.submit-',dir=root)
with os.fdopen(fd,'w') as f:
 json.dump(reservation,f,sort_keys=True,separators=(',',':'))
 f.flush(); os.fsync(f.fileno())
os.replace(temp,state_path)
print(json.dumps(reservation,sort_keys=True,separators=(',',':')))
""".strip().replace("__JOB_ID_PATTERNS__", repr(_JOB_ID_PATTERNS))

_CLEANUP_SCRIPT = r"""
import json,os,shutil,stat,sys,tempfile
key,request_sha,scheduler,job_id,receipt_path,*roots=sys.argv[1:]
if len(roots)!=2: raise SystemExit(49)
owned={'schema':'loci.remote-run/v1','request_key':key,'request_sha256':request_sha}
base=os.path.dirname(receipt_path)
if os.path.basename(receipt_path)!=key+'.json': raise SystemExit(49)
bs=os.lstat(base)
if not stat.S_ISDIR(bs.st_mode): raise SystemExit(49)
common=os.path.commonpath((os.path.realpath(base),os.path.realpath(receipt_path)))
if common!=os.path.realpath(base): raise SystemExit(49)
def read_receipt():
 try: rs=os.lstat(receipt_path)
 except FileNotFoundError: return None
 if not stat.S_ISREG(rs.st_mode) or rs.st_size>8192: raise SystemExit(52)
 fd=os.open(receipt_path,os.O_RDONLY|os.O_NOFOLLOW); fs=os.fstat(fd)
 if not stat.S_ISREG(fs.st_mode) or (fs.st_dev,fs.st_ino)!=(rs.st_dev,rs.st_ino):
  os.close(fd); raise SystemExit(52)
 with os.fdopen(fd) as f: return json.load(f)
def validate_root(root,allow_absent):
 try: s=os.lstat(root)
 except FileNotFoundError:
  if allow_absent: return False
  raise SystemExit(50)
 if not stat.S_ISDIR(s.st_mode): raise SystemExit(50)
 mark=os.path.join(root,'.loci-owned.json'); ms=os.lstat(mark)
 if not stat.S_ISREG(ms.st_mode) or ms.st_size>4096: raise SystemExit(51)
 fd=os.open(mark,os.O_RDONLY|os.O_NOFOLLOW); fs=os.fstat(fd)
 if not stat.S_ISREG(fs.st_mode) or (fs.st_dev,fs.st_ino)!=(ms.st_dev,ms.st_ino):
  os.close(fd); raise SystemExit(51)
 with os.fdopen(fd) as f: marker=json.load(f)
 if marker!=owned: raise SystemExit(51)
 return True
def validate_submission(root):
 path=os.path.join(root,'submit.json'); s=os.lstat(path)
 if not stat.S_ISREG(s.st_mode) or s.st_size>8192: raise SystemExit(54)
 fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW); fs=os.fstat(fd)
 if not stat.S_ISREG(fs.st_mode) or (fs.st_dev,fs.st_ino)!=(s.st_dev,s.st_ino):
  os.close(fd); raise SystemExit(54)
 with os.fdopen(fd) as f: submit=json.load(f)
 if (submit.get('schema')!='loci.remote-submit/v1'
     or submit.get('request_key')!=key or submit.get('request_sha256')!=request_sha
     or submit.get('scheduler')!=scheduler or submit.get('remote_job_id')!=job_id
     or submit.get('state')!='submitted'):
  raise SystemExit(54)
def write_receipt(record):
 fd,temp=tempfile.mkstemp(prefix='.cleanup-',dir=base)
 try:
  with os.fdopen(fd,'w') as f:
   json.dump(record,f,sort_keys=True,separators=(',',':'))
   f.flush(); os.fsync(f.fileno())
  os.replace(temp,receipt_path)
 finally:
  try: os.unlink(temp)
  except FileNotFoundError: pass
expected={'schema':'loci.remote-cleanup/v1','request_key':key,'request_sha256':request_sha,'scheduler':scheduler,'remote_job_id':job_id,'owned_run_roots':2}
current=read_receipt()
if current is None:
 for root in roots: validate_root(root,False)
 validate_submission(roots[0])
 preparing={**expected,'state':'cleaning'}
 fd=os.open(receipt_path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
 with os.fdopen(fd,'w') as f:
  json.dump(preparing,f,sort_keys=True,separators=(',',':'))
  f.flush(); os.fsync(f.fileno())
 current=preparing
elif ({k:current.get(k) for k in expected}!=expected
      or current.get('state') not in {'cleaning','cleaned'}):
 raise SystemExit(52)
if current['state']=='cleaned':
 for root in roots:
  try: os.lstat(root)
  except FileNotFoundError: pass
  else: raise SystemExit(53)
 print(json.dumps(current,sort_keys=True,separators=(',',':'))); raise SystemExit(0)
present=[validate_root(root,True) for root in roots]
for root,exists in zip(roots,present):
 if exists: shutil.rmtree(root)
completed={**expected,'state':'cleaned'}
write_receipt(completed)
print(json.dumps(completed,sort_keys=True,separators=(',',':')))
""".strip()

_VERIFY_OUTPUT_SCRIPT = r"""
import hashlib,json,os,stat,sys
root,relative,expected,size_text,key,request_sha,*mode=sys.argv[1:]; size=int(size_text)
if mode not in ([],['stream']): raise SystemExit(49)
if not stat.S_ISDIR(os.lstat(root).st_mode): raise SystemExit(50)
mark=os.path.join(root,'.loci-owned.json'); ms=os.lstat(mark)
if not stat.S_ISREG(ms.st_mode) or ms.st_size>4096: raise SystemExit(51)
fd=os.open(mark,os.O_RDONLY|os.O_NOFOLLOW); fs=os.fstat(fd)
if not stat.S_ISREG(fs.st_mode) or (fs.st_dev,fs.st_ino)!=(ms.st_dev,ms.st_ino):
 os.close(fd); raise SystemExit(51)
with os.fdopen(fd) as f: marker=json.load(f)
owned={'schema':'loci.remote-run/v1','request_key':key,'request_sha256':request_sha}
if marker!=owned: raise SystemExit(51)
current=root
parts=relative.split('/')
for index,part in enumerate(parts):
 current=os.path.join(current,part); s=os.lstat(current)
 if index<len(parts)-1 and not stat.S_ISDIR(s.st_mode): raise SystemExit(52)
if not stat.S_ISREG(s.st_mode) or s.st_size!=size: raise SystemExit(53)
def signature(st): return (st.st_dev,st.st_ino,st.st_size,st.st_mtime_ns,st.st_ctime_ns)
with os.fdopen(os.open(current,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as f:
 if not stat.S_ISREG(os.fstat(f.fileno()).st_mode) or signature(s)!=signature(os.fstat(f.fileno())):
  raise SystemExit(53)
 if hashlib.file_digest(f,'sha256').hexdigest()!=expected: raise SystemExit(54)
 if mode:
  f.seek(0)
  remaining=size
  while remaining:
   block=f.read(min(1048576,remaining))
   if not block: raise SystemExit(54)
   sys.stdout.buffer.write(block)
   remaining-=len(block)
  sys.stdout.buffer.flush()
 if signature(s)!=signature(os.fstat(f.fileno())) or signature(s)!=signature(os.lstat(current)):
  raise SystemExit(54)
if not mode: print('VERIFIED')
""".strip()

_STAGE_STREAM_SCRIPT = r"""
import hashlib,json,os,re,stat,sys
root,key,request_sha,count_text,total_text,manifest_sha=sys.argv[1:]
expected_count=int(count_text); expected_total=int(total_text)
if not 1<=expected_count<=10000 or not 0<=expected_total<=549755813888: raise SystemExit(40)
if not stat.S_ISDIR(os.lstat(root).st_mode): raise SystemExit(42)
mark=os.path.join(root,'.loci-owned.json'); ms=os.lstat(mark)
if not stat.S_ISREG(ms.st_mode) or ms.st_size>4096: raise SystemExit(43)
fd=os.open(mark,os.O_RDONLY|os.O_NOFOLLOW); fs=os.fstat(fd)
if not stat.S_ISREG(fs.st_mode) or (fs.st_dev,fs.st_ino)!=(ms.st_dev,ms.st_ino):
 os.close(fd); raise SystemExit(43)
with os.fdopen(fd) as f: marker=json.load(f)
owned={'schema':'loci.remote-run/v1','request_key':key,'request_sha256':request_sha}
if marker!=owned: raise SystemExit(43)
base=os.path.realpath(root); rel_re=re.compile(r'^[A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+)*$')
sha_re=re.compile(r'^[a-f0-9]{64}$'); inp=sys.stdin.buffer
def read_line():
 line=inp.readline(8193)
 if not line or not line.endswith(b'\n') or len(line)>8192: raise SystemExit(44)
 return line[:-1].decode('ascii')
if read_line()!='LOCISTREAM1': raise SystemExit(44)
seen=set(); received_bytes=0; staged=[]; manifest_temp=None; manifest_size=0
def cleanup(paths):
 for p in paths:
  try: os.unlink(p)
  except FileNotFoundError: pass
temps=[]
try:
 for idx in range(expected_count+1):
  fields=read_line().split('\t')
  if len(fields)!=3: raise SystemExit(44)
  rel,size_s,expected=fields
  if not size_s.isdecimal() or not sha_re.fullmatch(expected): raise SystemExit(44)
  size=int(size_s)
  is_manifest=(idx==expected_count)
  if is_manifest:
   if rel!='staging-manifest.json' or size>4194304 or expected!=manifest_sha: raise SystemExit(49)
  else:
   if rel=='staging-manifest.json' or not rel_re.fullmatch(rel): raise SystemExit(46)
   parts=rel.split('/')
   if any(p in ('','.','..') for p in parts) or rel in seen: raise SystemExit(46)
   seen.add(rel); received_bytes+=size
   if received_bytes>expected_total: raise SystemExit(44)
  temp=os.path.join(root,f'.incoming-stream-{idx}-{expected[:16]}')
  tfd=os.open(temp,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
  temps.append(temp)
  h=hashlib.sha256(); rem=size
  with os.fdopen(tfd,'wb') as out:
   while rem:
    block=inp.read(min(1048576,rem))
    if not block: raise SystemExit(44)
    out.write(block); h.update(block); rem-=len(block)
   out.flush(); os.fsync(out.fileno())
  if h.hexdigest()!=expected: raise SystemExit(45)
  if is_manifest:
   manifest_temp=temp; manifest_size=size
  else:
   staged.append((rel,size,expected,temp))
 if read_line()!=f'LOCIDONE\t{expected_count}': raise SystemExit(44)
 if inp.read(1): raise SystemExit(49)
 for rel,size,expected,temp in staged:
  parts=rel.split('/'); parent=root
  for part in parts[:-1]:
   parent=os.path.join(parent,part)
   try: os.mkdir(parent,0o700)
   except FileExistsError:
    if not stat.S_ISDIR(os.lstat(parent).st_mode): raise SystemExit(46)
  dest=os.path.join(root,*parts)
  if os.path.commonpath((base,os.path.realpath(os.path.dirname(dest))))!=base: raise SystemExit(47)
  try: ds=os.lstat(dest)
  except FileNotFoundError:
   os.rename(temp,dest)
  else:
   if not stat.S_ISREG(ds.st_mode) or ds.st_size!=size: raise SystemExit(48)
   with os.fdopen(os.open(dest,os.O_RDONLY|os.O_NOFOLLOW),'rb') as f:
    if hashlib.file_digest(f,'sha256').hexdigest()!=expected: raise SystemExit(48)
   os.unlink(temp)
  temps.remove(temp)
 mdest=os.path.join(root,'staging-manifest.json')
 try: ms2=os.lstat(mdest)
 except FileNotFoundError:
  os.rename(manifest_temp,mdest)
 else:
  if not stat.S_ISREG(ms2.st_mode) or ms2.st_size!=manifest_size: raise SystemExit(48)
  with os.fdopen(os.open(mdest,os.O_RDONLY|os.O_NOFOLLOW),'rb') as f:
   if hashlib.file_digest(f,'sha256').hexdigest()!=manifest_sha: raise SystemExit(48)
  os.unlink(manifest_temp)
 temps.remove(manifest_temp)
finally:
 cleanup(temps)
print(f'STAGED {expected_count}')
""".strip()

_RETRIEVE_STREAM_SCRIPT = r"""
import hashlib,json,os,stat,sys
root,key,request_sha,manifest_sha,count_text,total_text=sys.argv[1:]
expected_count=int(count_text); expected_total=int(total_text)
if not 1<=expected_count<=10000 or not 0<=expected_total<=549755813888: raise SystemExit(49)
if not stat.S_ISDIR(os.lstat(root).st_mode): raise SystemExit(50)
mark=os.path.join(root,'.loci-owned.json'); ms=os.lstat(mark)
if not stat.S_ISREG(ms.st_mode) or ms.st_size>4096: raise SystemExit(51)
fd=os.open(mark,os.O_RDONLY|os.O_NOFOLLOW); fs=os.fstat(fd)
if not stat.S_ISREG(fs.st_mode) or (fs.st_dev,fs.st_ino)!=(ms.st_dev,ms.st_ino):
 os.close(fd); raise SystemExit(51)
with os.fdopen(fd) as f: marker=json.load(f)
owned={'schema':'loci.remote-run/v1','request_key':key,'request_sha256':request_sha}
if marker!=owned: raise SystemExit(51)
mpath=os.path.join(root,'output-manifest.json'); mstat=os.lstat(mpath)
if not stat.S_ISREG(mstat.st_mode) or mstat.st_size>1048576: raise SystemExit(55)
mfd=os.open(mpath,os.O_RDONLY|os.O_NOFOLLOW); mfs=os.fstat(mfd)
if not stat.S_ISREG(mfs.st_mode) or (mfs.st_dev,mfs.st_ino)!=(mstat.st_dev,mstat.st_ino):
 os.close(mfd); raise SystemExit(55)
with os.fdopen(mfd,'rb') as f: raw_manifest=f.read(1048577)
if len(raw_manifest)>1048576 or hashlib.sha256(raw_manifest).hexdigest()!=manifest_sha:
 raise SystemExit(55)
doc=json.loads(raw_manifest.decode('utf-8'))
outputs=doc.get('outputs')
if not isinstance(outputs,list) or len(outputs)!=expected_count: raise SystemExit(55)
if sum(int(item['size_bytes']) for item in outputs)!=expected_total: raise SystemExit(55)
def signature(st): return (st.st_dev,st.st_ino,st.st_size,st.st_mtime_ns,st.st_ctime_ns)
out=sys.stdout.buffer; out.write(b'LOCISTREAM1\n')
for item in outputs:
 rel=item['path']; size=int(item['size_bytes']); expected=item['sha256']
 current=root; parts=rel.split('/')
 if any(p in ('','.','..') for p in parts): raise SystemExit(52)
 for index,part in enumerate(parts):
  current=os.path.join(current,part); s=os.lstat(current)
  if index<len(parts)-1 and not stat.S_ISDIR(s.st_mode): raise SystemExit(52)
 if not stat.S_ISREG(s.st_mode) or s.st_size!=size: raise SystemExit(53)
 with os.fdopen(os.open(current,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as f:
  fs2=os.fstat(f.fileno())
  if not stat.S_ISREG(fs2.st_mode) or signature(s)!=signature(fs2): raise SystemExit(53)
  if hashlib.file_digest(f,'sha256').hexdigest()!=expected: raise SystemExit(54)
  out.write(f'{rel}\t{size}\t{expected}\n'.encode('ascii'))
  f.seek(0); remaining=size
  while remaining:
   block=f.read(min(1048576,remaining))
   if not block: raise SystemExit(54)
   out.write(block); remaining-=len(block)
  if signature(s)!=signature(os.fstat(f.fileno())) or signature(s)!=signature(os.lstat(current)):
   raise SystemExit(54)
out.write(f'LOCIDONE\t{expected_count}\n'.encode('ascii')); out.flush()
""".strip()

_READ_OWNED_FILE_SCRIPT = r"""
import json,os,stat,sys
root,name,key,request_sha,limit_text=sys.argv[1:]; limit=int(limit_text)
if not stat.S_ISDIR(os.lstat(root).st_mode): raise SystemExit(42)
mark=os.path.join(root,'.loci-owned.json'); ms=os.lstat(mark)
if not stat.S_ISREG(ms.st_mode) or ms.st_size>4096: raise SystemExit(51)
fd=os.open(mark,os.O_RDONLY|os.O_NOFOLLOW); fs=os.fstat(fd)
if not stat.S_ISREG(fs.st_mode) or (fs.st_dev,fs.st_ino)!=(ms.st_dev,ms.st_ino):
 os.close(fd); raise SystemExit(51)
with os.fdopen(fd) as f: marker=json.load(f)
owned={'schema':'loci.remote-run/v1','request_key':key,'request_sha256':request_sha}
if marker!=owned: raise SystemExit(51)
path=os.path.join(root,name)
try: s=os.lstat(path)
except FileNotFoundError: raise SystemExit(58)
if not stat.S_ISREG(s.st_mode) or s.st_size>limit: raise SystemExit(55)
with open(path,'rb') as f: sys.stdout.buffer.write(f.read(limit+1))
""".strip()

_ASSERT_JOB_SCRIPT = r"""
import json,os,stat,sys
root,key,request_sha,scheduler,job_id,require_live=sys.argv[1:]
if not stat.S_ISDIR(os.lstat(root).st_mode): raise SystemExit(42)
mark=os.path.join(root,'.loci-owned.json'); ms=os.lstat(mark)
if not stat.S_ISREG(ms.st_mode) or ms.st_size>4096: raise SystemExit(51)
fd=os.open(mark,os.O_RDONLY|os.O_NOFOLLOW); fs=os.fstat(fd)
if not stat.S_ISREG(fs.st_mode) or (fs.st_dev,fs.st_ino)!=(ms.st_dev,ms.st_ino):
 os.close(fd); raise SystemExit(51)
with os.fdopen(fd) as f: marker=json.load(f)
owned={'schema':'loci.remote-run/v1','request_key':key,'request_sha256':request_sha}
if marker!=owned: raise SystemExit(51)
path=os.path.join(root,'submit.json'); s=os.lstat(path)
if not stat.S_ISREG(s.st_mode) or s.st_size>8192: raise SystemExit(55)
with open(path) as f: submit=json.load(f)
if submit.get('request_key')!=key or submit.get('request_sha256')!=request_sha: raise SystemExit(56)
if submit.get('schema')!='loci.remote-submit/v1' or submit.get('state')!='submitted':
 raise SystemExit(56)
if submit.get('scheduler')!=scheduler or submit.get('remote_job_id')!=job_id: raise SystemExit(56)
if scheduler=='direct':
 try:
  path='/proc/'+job_id+'/cmdline'; s=os.lstat(path)
  if not stat.S_ISREG(s.st_mode): raise SystemExit(56)
  with open(path,'rb') as f: command=f.read(65537)
 except FileNotFoundError:
  if require_live=='1': raise SystemExit(57)
 else:
  tokens=command.rstrip(b'\0').split(b'\0')
  expected=os.path.join(root,'request.json').encode()
  if len(command)>65536 or b'remote-worker' not in tokens or expected not in tokens:
   raise SystemExit(56)
print('BOUND')
""".strip()

_TAIL_OWNED_FILE_SCRIPT = r"""
import json,os,stat,sys
root,name,key,request_sha,limit_text=sys.argv[1:]; limit=int(limit_text)
if not stat.S_ISDIR(os.lstat(root).st_mode): raise SystemExit(42)
mark=os.path.join(root,'.loci-owned.json'); ms=os.lstat(mark)
if not stat.S_ISREG(ms.st_mode) or ms.st_size>4096: raise SystemExit(51)
fd=os.open(mark,os.O_RDONLY|os.O_NOFOLLOW); fs=os.fstat(fd)
if not stat.S_ISREG(fs.st_mode) or (fs.st_dev,fs.st_ino)!=(ms.st_dev,ms.st_ino):
 os.close(fd); raise SystemExit(51)
with os.fdopen(fd) as f: marker=json.load(f)
owned={'schema':'loci.remote-run/v1','request_key':key,'request_sha256':request_sha}
if marker!=owned: raise SystemExit(51)
path=os.path.join(root,name); s=os.lstat(path)
if not stat.S_ISREG(s.st_mode): raise SystemExit(55)
with open(path,'rb') as f:
 f.seek(max(0,s.st_size-limit)); sys.stdout.buffer.write(f.read(limit))
""".strip()


class RemoteComputeClient:
    """Fixed remote-compute lifecycle for one validated connection profile."""

    def __init__(self, profile: ConnectionProfile, runner: CommandRunner | None = None) -> None:
        profile.validate()
        self.profile = profile
        self.runner = runner or SubprocessRunner()
        self._connection_receipt: ConnectionReceipt | None = None
        self._last_output_manifest_sha256: tuple[VerifiedOutputManifest, str] | None = None

    def _require_tested_connection(self) -> None:
        if self._connection_receipt is None:
            raise RemoteComputeError(
                "Run test_connection successfully before remote setup, transfer, or execution"
            )

    def _ssh_prefix(self) -> list[str]:
        profile = self.profile
        arguments = [
            "ssh",
            "-o",
            "BatchMode=yes",
            "-o",
            "StrictHostKeyChecking=yes",
            "-o",
            _known_hosts_option(profile.known_hosts_file),
            "-o",
            f"ConnectTimeout={profile.connect_timeout_seconds}",
            *PINNED_SSH_OPTIONS,
        ]
        if profile.identity_file is not None:
            arguments.extend(_identity_options(profile.identity_file))
        arguments.extend(("--", profile.alias))
        return arguments

    def _scp_prefix(self) -> list[str]:
        profile = self.profile
        arguments = [
            "scp",
            "-p",
            "-o",
            "BatchMode=yes",
            "-o",
            "StrictHostKeyChecking=yes",
            "-o",
            _known_hosts_option(profile.known_hosts_file),
            "-o",
            f"ConnectTimeout={profile.connect_timeout_seconds}",
            *PINNED_SSH_OPTIONS,
        ]
        if profile.identity_file is not None:
            arguments.extend(_identity_options(profile.identity_file))
        arguments.append("--")
        return arguments

    def _ssh(
        self,
        command: Sequence[str],
        *,
        input_bytes: bytes | None = None,
        timeout: int = 30,
        output_limit: int = MAX_COMMAND_OUTPUT_BYTES,
        check: bool = True,
    ) -> CommandResult:
        if not command:
            raise RemoteComputeError("Remote command cannot be empty")
        remote = shlex.join(list(command))
        if len(remote.encode()) > 64 * 1024:
            raise RemoteComputeError("Remote command exceeds the supported size")
        result = self.runner.run(
            [*self._ssh_prefix(), remote],
            input_bytes=input_bytes,
            timeout_seconds=timeout,
            output_limit=output_limit,
        )
        if check and result.returncode != 0:
            detail = result.stderr.strip() or result.stdout.strip() or "no diagnostic"
            raise RemoteComputeError(
                f"Remote command failed ({result.returncode}): {detail[:1000]}"
            )
        return result

    def verify_host_identity(self) -> str:
        config = self.runner.run(
            ["ssh", "-G", "--", self.profile.alias],
            output_limit=64 * 1024,
        )
        if config.returncode != 0:
            raise RemoteComputeError("OpenSSH could not resolve the configured alias")
        values: dict[str, str] = {}
        for line in config.stdout.splitlines():
            key, separator, value = line.partition(" ")
            if separator and key in {"hostname", "port", "hostkeyalias"}:
                values[key] = value.strip()
        hostname = values.get("hostname", "")
        port = values.get("port", "22")
        host_key_alias = values.get("hostkeyalias", "")
        if host_key_alias.lower() == "none":
            host_key_alias = ""
        if not hostname or not port.isdecimal() or not 1 <= int(port) <= 65_535:
            raise RemoteComputeError("OpenSSH returned an invalid alias destination")
        lookup = host_key_alias if host_key_alias.lower() not in {"", "none"} else hostname
        if port != "22" and not host_key_alias:
            lookup = f"[{hostname}]:{port}"
        if lookup != self.profile.known_host:
            raise RemoteComputeError(
                "The SSH alias destination does not match the pinned known_host"
            )
        result = self.runner.run(
            [
                "ssh-keygen",
                "-F",
                self.profile.known_host,
                "-f",
                str(self.profile.known_hosts_file),
                "-l",
                "-E",
                "sha256",
            ],
            output_limit=64 * 1024,
        )
        if result.returncode != 0:
            raise RemoteComputeError("The configured host is absent from the selected known_hosts")
        fingerprints = set(re.findall(r"SHA256:[A-Za-z0-9+/]+={0,2}", result.stdout))
        if self.profile.host_key_sha256 not in fingerprints:
            raise RemoteComputeError("The configured host-key fingerprint is not in known_hosts")
        return self.profile.host_key_sha256

    def _verify_managed_worker(self) -> None:
        if self.profile.managed is not None:
            from .compute_installer import VERIFY_SCRIPT

            pin = self.profile.managed
            verified = self._ssh(
                (
                    pin["base"],
                    "-I",
                    "-B",
                    "-c",
                    VERIFY_SCRIPT,
                    pin["root"],
                    pin["bundle_sha256"],
                    pin["python_sha256"],
                    pin["runtime_sha256"],
                ),
                timeout=180,
                check=False,
            )
            if (
                verified.returncode
                or _parse_json(verified.stdout, maximum=4096, name="Worker inventory").get(
                    "runtime_sha256"
                )
                != pin["runtime_sha256"]
            ):
                raise RemoteComputeError(
                    "The installed worker changed. Check setup again before using this target."
                )

    def _control(self, script: str) -> tuple[str, ...]:
        """Use only the base interpreter for managed file and scheduler I/O.

        Polling must remain possible even if the installed worker has disappeared.
        No code from that installation executes until the full check succeeds.
        """
        pin = self.profile.managed
        if not pin:
            return (self.profile.runtime_python, "-c", script)
        return (pin["base"], "-I", "-B", "-c", _BASE_CHECK + script, pin["python_sha256"])

    def discover(self) -> ConnectionReceipt:
        self._connection_receipt = None
        fingerprint = self.verify_host_identity()
        roots = (
            self.profile.remote_project_root,
            self.profile.remote_output_root,
            *self.profile.remote_input_roots,
        )
        scheduler_binary = (
            self.profile.binary("qstat")
            if self.profile.scheduler in {"pbs", "pbspro"}
            else self.profile.binary("sinfo")
            if self.profile.scheduler == "slurm"
            else ""
        )
        # Every operation still verifies the pinned destination and current remote
        # facts. One fixed read-only probe avoids paying SSH startup for each fact.
        result = self._ssh(
            (
                *self._control(_DISCOVERY_SCRIPT),
                self.profile.managed["base"]
                if self.profile.managed
                else self.profile.runtime_python,
                self.profile.scheduler,
                scheduler_binary,
                *roots,
            ),
            timeout=30,
            output_limit=64 * 1024,
        )
        record = _parse_json(result.stdout, maximum=64 * 1024, name="Remote discovery receipt")
        if (
            not isinstance(record, dict)
            or set(record)
            != {
                "schema",
                "operating_system",
                "runtime_version",
                "scheduler",
                "scheduler_version",
                "verified_root_count",
            }
            or record["schema"] != "loci.remote-discovery/v1"
            or record["operating_system"] != "Linux"
            or record["scheduler"] != self.profile.scheduler
            or type(record["verified_root_count"]) is not int
            or record["verified_root_count"] != len(roots)
            or not isinstance(record["runtime_version"], str)
            or not 1 <= len(record["runtime_version"].encode()) <= 4096
            or (self.profile.scheduler == "direct" and record["scheduler_version"] is not None)
            or (
                self.profile.scheduler != "direct"
                and (
                    not isinstance(record["scheduler_version"], str)
                    or not 1 <= len(record["scheduler_version"].encode()) <= 4096
                )
            )
        ):
            raise RemoteComputeError("Remote discovery receipt is incomplete or mismatched")
        receipt = ConnectionReceipt(
            self.profile.alias,
            fingerprint,
            record["operating_system"],
            record["runtime_version"],
            self.profile.scheduler,
            record["scheduler_version"],
        )
        self._connection_receipt = receipt
        return receipt

    def test_connection(self) -> ConnectionReceipt:
        """Verify the pinned host, Linux runtime, scheduler, and approved roots."""

        return self.discover()

    def setup_roots(self) -> None:
        """Create only Loci's private namespace below two approved existing roots."""

        self._require_tested_connection()
        self._ssh(
            (
                *self._control(_SETUP_SCRIPT),
                self.profile.remote_project_root,
                self.profile.remote_output_root,
            )
        )

    def test_runtime(self) -> str:
        """Require the configured runtime to expose the fixed remote-worker contract."""

        self._require_tested_connection()
        self._verify_managed_worker()
        result = self._ssh(
            (
                self.profile.runtime_python,
                "-m",
                "loci_engine.research_cli",
                "remote-worker",
                "--help",
            ),
            output_limit=64 * 1024,
        )
        return result.stdout.strip()

    def check_training_runtime(self, *, sampler: str) -> None:
        """Probe availability without loading Torch, touching a GPU or installing on login."""
        from .training_config import SAMPLERS

        if type(sampler) is not str or sampler not in SAMPLERS:
            raise RemoteComputeError("Unsupported training sampler. No images sent.")
        self._require_tested_connection()
        self._verify_managed_worker()
        probe = (
            "from importlib.util import find_spec; from importlib.metadata import version; "
            "import loci_engine.training_config as cfg; "
            f"print('READY' if {sampler!r} in getattr(cfg, 'SAMPLERS', (cfg.SAMPLER,)) and "
            "find_spec('loci_engine.training_transport') and "
            "find_spec('torch') and version('torch').split('+')[0]=='2.13.0' else 'UNAVAILABLE')"
        )
        result = self._ssh(
            (self.profile.runtime_python, "-I", "-B", "-c", probe), check=False, output_limit=8192
        )
        if result.returncode or result.stdout.strip() != "READY":
            raise RemoteComputeError(
                "Update the Loci training worker and check Torch 2.13.0. No images sent."
            )

    def check_training_base(self, expected: str) -> None:
        """Verify the existing fixed checkpoint before staging any study bytes."""
        from .training_cpsam_data import ORIGINAL

        if expected != ORIGINAL.sha256:
            raise RemoteComputeError("Training requires the approved Cellpose-SAM original")
        self._require_tested_connection()
        self._verify_managed_worker()
        # The command and path policy are fixed. This runs on the login host
        # without loading Torch, initializing a GPU or downloading a model.
        probe = (
            "from loci_engine.training_cpsam_data import ORIGINAL,original,remote_checkpoint; "
            "original(path=remote_checkpoint(),verify_only=True); print(ORIGINAL.sha256)"
        )
        result = self._ssh(
            (self.profile.runtime_python, "-I", "-B", "-c", probe), check=False, output_limit=8192
        )
        if result.returncode or result.stdout.strip() != expected:
            raise RemoteComputeError(
                "Check the training worker and the original Cellpose-SAM file at "
                "~/.cellpose/models/cpsam on this target. No images sent."
            )

    def training_record(self, identity: RemoteJobIdentity, name: str) -> dict | None:
        self._require_tested_connection()
        self._validate_identity(identity, require_job=True)
        if name not in {"progress.json", "last.json", "training-error.json"}:
            raise ValueError("Invalid remote training record")
        limit = 256 * 1024 if name == "last.json" else 8192
        response = self._ssh(
            (
                *self._control(_READ_OWNED_FILE_SCRIPT),
                self.profile.output_root(identity.request_key),
                name,
                identity.request_key,
                identity.request_sha256,
                str(limit),
            ),
            output_limit=limit,
            check=False,
        )
        if response.returncode == 58:
            return None
        if response.returncode:
            raise RemoteComputeError("Could not read this job's training record")
        value = _parse_json(response.stdout, maximum=limit)
        if type(value) is not dict:
            raise RemoteComputeError("Invalid remote training record")
        return value

    def provision_runtime(self, wheel: Path, expected_sha256: str) -> str:
        """Install one pre-hashed local wheel into a hash-addressed remote venv.

        This method never contacts a package index.  The configured Python must
        already include ``venv`` and ``pip`` support.
        """

        self._require_tested_connection()
        if self.profile.managed:
            raise RemoteComputeError("Use the offline setup plan to change a managed worker")
        _sha(expected_sha256, "wheel SHA-256")
        if not wheel.is_absolute() or wheel.is_symlink() or not wheel.is_file():
            raise ValueError("Runtime wheel must be an absolute plain local file")
        actual, size = _hash_file(wheel)
        if not hmac.compare_digest(actual, expected_sha256):
            raise RemoteComputeError("Runtime wheel does not match its declared SHA-256")
        runtime_root = f"{self.profile.remote_project_root}/.loci-runtime/{expected_sha256}"
        self._ssh(
            (
                *self._control(_RUNTIME_SETUP_SCRIPT),
                self.profile.remote_project_root,
                expected_sha256,
            )
        )
        incoming = f"{self.profile.remote_project_root}/.loci-runtime/.{expected_sha256}.whl"
        transfer = self.runner.run(
            [
                *self._scp_prefix(),
                _local_scp_path(wheel, "runtime wheel"),
                f"{self.profile.alias}:{incoming}",
            ],
            timeout_seconds=600,
        )
        if transfer.returncode:
            raise RemoteComputeError("Secure copy failed while staging the runtime wheel")
        self._ssh(
            (
                *self._control(_RUNTIME_RECEIVE_SCRIPT),
                f"{self.profile.remote_project_root}/.loci-runtime",
                expected_sha256,
                str(size),
            ),
            timeout=600,
        )
        self._ssh((self.profile.runtime_python, "-m", "venv", runtime_root), timeout=600)
        runtime = f"{runtime_root}/bin/python"
        self._ssh(
            (
                runtime,
                "-m",
                "pip",
                "install",
                "--no-index",
                "--no-deps",
                f"{self.profile.remote_project_root}/.loci-runtime/{expected_sha256}.whl",
            ),
            timeout=600,
        )
        self._ssh((runtime, "-m", "loci_engine.research_cli", "remote-worker", "--help"))
        return runtime

    def reserve(self, request: RemoteRequest) -> RemoteJobIdentity:
        self._require_tested_connection()
        request.validate()
        self._ssh(
            (
                *self._control(_RESERVE_SCRIPT),
                request.request_key,
                request.request_sha256,
                self.profile.remote_project_root,
                self.profile.remote_output_root,
            )
        )
        return RemoteJobIdentity(
            request.request_key,
            request.request_sha256,
            self.profile.scheduler,
            None,
            "reserved",
        )

    def stage(self, manifest: StagingManifest, *, check=None) -> str:
        self._require_tested_connection()
        run_root = self.profile.run_root(manifest.request_key)
        # A single image and its manifest also share the same verified channel.
        if manifest.entries and callable(getattr(self.runner, "stream_stage", None)):
            deadline = time.monotonic() + 3600
            batch = _StageBatch(manifest, lambda: _stream_remaining(deadline, check))
            remote = shlex.join(
                [
                    *self._control(_STAGE_STREAM_SCRIPT),
                    run_root,
                    manifest.request_key,
                    manifest.request_sha256,
                    str(len(batch)),
                    str(batch.total_bytes),
                    batch.sha256,
                ]
            )
            result = self.runner.stream_stage(  # type: ignore[attr-defined]
                [*self._ssh_prefix(), remote],
                batch,
                batch.encoded,
                batch.sha256,
                timeout_seconds=_stream_remaining(deadline, check),
                check=check,
            )
            if result.returncode != 0 or result.stdout.strip() != f"STAGED {len(batch)}":
                detail = result.stderr.strip() or result.stdout.strip() or "no diagnostic"
                raise RemoteComputeError(
                    f"Remote streamed staging failed ({result.returncode}): {detail[:1000]}"
                )
            return batch.sha256
        encoded = manifest.encoded()
        manifest_sha = hashlib.sha256(encoded).hexdigest()
        for entry in manifest.entries:
            actual, size = _hash_file(entry.local_path, check=check)
            if not hmac.compare_digest(actual, entry.sha256) or size != entry.size_bytes:
                raise RemoteComputeError("A staged input does not match its manifest identity")
            temp_name = f".incoming-{entry.sha256}"
            transfer = self.runner.run(
                [
                    *self._scp_prefix(),
                    _local_scp_path(entry.local_path, "staged input"),
                    f"{self.profile.alias}:{run_root}/{temp_name}",
                ],
                timeout_seconds=3600,
                **(
                    {"transfer_check": check}
                    if check and isinstance(self.runner, SubprocessRunner)
                    else {}
                ),
            )
            if check:
                check()
            if transfer.returncode:
                raise RemoteComputeError("Secure copy failed while staging an input")
            self._ssh(
                (
                    *self._control(_RECEIVE_SCRIPT),
                    run_root,
                    entry.remote_relative_path,
                    entry.sha256,
                    str(entry.size_bytes),
                    temp_name,
                    manifest.request_key,
                    manifest.request_sha256,
                ),
                timeout=600,
            )
        self._ssh(
            (
                *self._control(_STDIN_FILE_SCRIPT),
                run_root,
                "staging-manifest.json",
                manifest_sha,
                manifest.request_key,
                manifest.request_sha256,
            ),
            input_bytes=encoded,
        )
        return manifest_sha

    def _worker_command(self, request: RemoteRequest, runtime: str) -> list[str]:
        # Resolve training modules exactly as the pre-transfer sampler and base
        # checks do, even on sites with global PYTHONPATH or user packages.
        isolated = isinstance(request, TrainingRequest)
        if isolated and runtime != self.profile.runtime_python:
            raise RemoteComputeError("Use the training interpreter that passed the worker check")
        return [
            runtime,
            *(("-I", "-B") if isolated else ()),
            "-m",
            "loci_engine.research_cli",
            "remote-worker",
            "--request",
            f"{self.profile.run_root(request.request_key)}/request.json",
        ]

    def build_script(self, request: RemoteRequest, runtime_python: str | None = None) -> bytes:
        request.validate()
        runtime = _plain_absolute_path(
            runtime_python or self.profile.runtime_python, "remote worker runtime"
        )
        output = f"{self.profile.output_root(request.request_key)}/stdout.log"
        error = f"{self.profile.output_root(request.request_key)}/stderr.log"
        worker = shlex.join(self._worker_command(request, runtime))
        lines = ["#!/bin/sh"]
        if self.profile.scheduler in {"pbs", "pbspro"}:
            lines.extend(
                (
                    f"#PBS -N loci_{request.request_key[:12]}",
                    f"#PBS -o {output}",
                    f"#PBS -e {error}",
                )
            )
            if self.profile.queue:
                lines.append(f"#PBS -q {self.profile.queue}")
            if self.profile.account:
                lines.append(f"#PBS -A {self.profile.account}")
            lines.append(f"#PBS -l walltime={request.resources.walltime}")
            if self.profile.scheduler == "pbspro":
                select = (
                    f"select=1:ncpus={request.resources.cpus}:mem={request.resources.memory_mb}mb"
                )
                if request.resources.gpus:
                    select += f":ngpus={request.resources.gpus}"
                lines.append(f"#PBS -l {select}")
            else:
                lines.extend(
                    (
                        f"#PBS -l nodes=1:ppn={request.resources.cpus}",
                        f"#PBS -l mem={request.resources.memory_mb}mb",
                    )
                )
                if request.resources.gpus:
                    if not self.profile.pbs_gpu_resource:
                        raise ValueError(
                            "Classic PBS GPU requests require a validated site resource name"
                        )
                    lines.append(
                        f"#PBS -l {self.profile.pbs_gpu_resource}={request.resources.gpus}"
                    )
        elif self.profile.scheduler == "slurm":
            lines.extend(
                (
                    f"#SBATCH --job-name=loci_{request.request_key[:12]}",
                    f"#SBATCH --output={output}",
                    f"#SBATCH --error={error}",
                    f"#SBATCH --cpus-per-task={request.resources.cpus}",
                    f"#SBATCH --mem={request.resources.memory_mb}M",
                    f"#SBATCH --time={request.resources.walltime}",
                )
            )
            if request.resources.gpus:
                lines.append(f"#SBATCH --gpus={request.resources.gpus}")
            if self.profile.queue:
                lines.append(f"#SBATCH --partition={self.profile.queue}")
            if self.profile.account:
                lines.append(f"#SBATCH --account={self.profile.account}")
        lines.extend(("set -eu", "umask 077"))
        if self.profile.managed:
            from .compute_installer import VERIFY_SCRIPT

            pin = self.profile.managed
            if runtime != self.profile.runtime_python:
                raise RemoteComputeError("A managed worker cannot be overridden")
            # Validate on the allocated node, after queueing, immediately before
            # executing worker code. The scheduler reads the script at submission.
            command = shlex.join(
                [
                    pin["base"],
                    "-I",
                    "-B",
                    "-",
                    pin["root"],
                    pin["bundle_sha256"],
                    pin["python_sha256"],
                    pin["runtime_sha256"],
                ]
            )
            lines.extend((command + " > /dev/null <<'LOCI_VERIFY'", VERIFY_SCRIPT, "LOCI_VERIFY"))
        lines.append(f"exec {worker}")
        return ("\n".join(lines) + "\n").encode()

    def stage_request_and_script(
        self, request: RemoteRequest, request_document: bytes, runtime_python: str | None = None
    ) -> tuple[str, str]:
        self._require_tested_connection()
        request.validate()
        if len(request_document) > MAX_MANIFEST_BYTES:
            raise ValueError("Remote request document exceeds the supported size")
        if not hmac.compare_digest(
            hashlib.sha256(request_document).hexdigest(), request.request_sha256
        ):
            raise ValueError("Remote request document does not match request_sha256")
        run_root = self.profile.run_root(request.request_key)
        script = self.build_script(request, runtime_python)
        for name, payload in (("request.json", request_document), ("job.sh", script)):
            digest = hashlib.sha256(payload).hexdigest()
            self._ssh(
                (
                    *self._control(_STDIN_FILE_SCRIPT),
                    run_root,
                    name,
                    digest,
                    request.request_key,
                    request.request_sha256,
                ),
                input_bytes=payload,
            )
        return request.request_sha256, hashlib.sha256(script).hexdigest()

    def _submission_command(self, request: RemoteRequest, runtime_python: str | None) -> list[str]:
        run_root = self.profile.run_root(request.request_key)
        script = f"{run_root}/job.sh"
        if self.profile.scheduler in {"pbs", "pbspro"}:
            return [self.profile.binary("qsub"), script]
        if self.profile.scheduler == "slurm":
            return [self.profile.binary("sbatch"), "--parsable", script]
        if not self.profile.allow_direct_compute:
            raise RemoteComputeError(
                "Direct remote compute requires an explicitly approved non-login-node profile"
            )
        runtime = _plain_absolute_path(
            runtime_python or self.profile.runtime_python, "remote worker runtime"
        )
        return self._worker_command(request, runtime)

    def submit(
        self, request: RemoteRequest, *, runtime_python: str | None = None
    ) -> RemoteJobIdentity:
        self._require_tested_connection()
        request.validate()
        run_root = self.profile.run_root(request.request_key)
        if self.profile.managed:
            if runtime_python and runtime_python != self.profile.runtime_python:
                raise RemoteComputeError("A managed worker cannot be overridden")
            if self.profile.scheduler == "direct":
                self._verify_managed_worker()
        command = self._submission_command(request, runtime_python)
        result = self._ssh(
            (
                *self._control(_SUBMIT_SCRIPT),
                run_root,
                self.profile.output_root(request.request_key),
                request.request_key,
                request.request_sha256,
                self.profile.scheduler,
                *command,
            ),
            timeout=180,
            output_limit=64 * 1024,
        )
        return self._parse_job_identity(result.stdout, request)

    def _parse_job_identity(self, text: str, request: RemoteRequest) -> RemoteJobIdentity:
        record = _parse_json(text.strip())
        if not isinstance(record, dict) or record.get("schema") != "loci.remote-submit/v1":
            raise RemoteComputeError("Remote submission state has an invalid schema")
        if (
            record.get("request_key") != request.request_key
            or record.get("request_sha256") != request.request_sha256
        ):
            raise RemoteComputeError("Remote submission state belongs to another request")
        if record.get("scheduler") != self.profile.scheduler:
            raise RemoteComputeError("Remote submission scheduler identity changed")
        state = record.get("state")
        if state == "submitting":
            return RemoteJobIdentity(
                request.request_key, request.request_sha256, self.profile.scheduler, None, "unknown"
            )
        if state == "failed":
            raise RemoteComputeError("The reserved remote submission failed")
        job_id = record.get("remote_job_id")
        if state != "submitted" or not valid_remote_job_id(self.profile.scheduler, job_id):
            raise RemoteComputeError("Remote submission state contains an invalid job identity")
        return RemoteJobIdentity(
            request.request_key, request.request_sha256, self.profile.scheduler, job_id, "submitted"
        )

    def reconnect(self, request: RemoteRequest) -> RemoteJobIdentity:
        self._require_tested_connection()
        request.validate()
        run_root = self.profile.run_root(request.request_key)
        result = self._ssh(
            (
                *self._control(_READ_OWNED_FILE_SCRIPT),
                run_root,
                "submit.json",
                request.request_key,
                request.request_sha256,
                str(64 * 1024),
            ),
            output_limit=64 * 1024,
        )
        return self._parse_job_identity(result.stdout, request)

    def status(self, identity: RemoteJobIdentity) -> RemoteJobStatus:
        self._require_tested_connection()
        self._validate_identity(identity, require_job=True)
        self._assert_remote_job(identity)
        assert identity.remote_job_id is not None
        if identity.scheduler in {"pbs", "pbspro"}:
            flag = "-fx" if identity.scheduler == "pbspro" else "-f"
            result = self._ssh(
                (self.profile.binary("qstat"), flag, identity.remote_job_id),
                output_limit=256 * 1024,
                check=False,
            )
            if result.returncode != 0:
                return RemoteJobStatus(identity, "unknown", "PBS status query failed")
            detail = result.stdout.strip()
            match = re.search(r"\bjob_state\s*=\s*([A-Z])\b", detail)
            mapping: dict[str, JobState] = {
                "Q": "queued",
                "H": "queued",
                "R": "running",
                "E": "running",
                "F": "finished",
                "C": "finished",
            }
            state = mapping.get(match.group(1), "unknown") if match else "unknown"
            exit_status = re.search(r"\bExit_status\s*=\s*(-?\d+)\b", detail)
            if state == "finished" and exit_status and int(exit_status.group(1)) != 0:
                state = "failed"
        elif identity.scheduler == "slurm":
            result = self._ssh(
                (
                    self.profile.binary("squeue"),
                    "--noheader",
                    "--jobs",
                    identity.remote_job_id,
                    "--format=%T",
                ),
                output_limit=64 * 1024,
                check=False,
            )
            if result.returncode != 0:
                return RemoteJobStatus(identity, "unknown", "Slurm queue query failed")
            detail = result.stdout.strip()
            if not detail:
                result = self._ssh(
                    (
                        self.profile.binary("sacct"),
                        "--noheader",
                        "--parsable2",
                        "--jobs",
                        identity.remote_job_id,
                        "--format=State",
                    ),
                    output_limit=64 * 1024,
                    check=False,
                )
                if result.returncode != 0:
                    return RemoteJobStatus(identity, "unknown", "Slurm accounting query failed")
                detail = result.stdout.strip()
            token = detail.splitlines()[0].strip().upper() if detail else ""
            token = token.split("|", 1)[0].split("+", 1)[0]
            if token in {"PENDING", "CONFIGURING"}:
                state = "queued"
            elif token in {"RUNNING", "COMPLETING"}:
                state = "running"
            elif token in {"COMPLETED"}:
                state = "finished"
            elif token in {"FAILED", "CANCELLED", "TIMEOUT", "OUT_OF_MEMORY"}:
                state = "failed"
            else:
                state = "unknown"
        else:
            result = self._ssh(("ps", "-p", identity.remote_job_id, "-o", "stat="), check=False)
            detail = result.stdout.strip()
            if result.returncode == 0 and detail:
                state = "running"
            elif result.returncode == 1 and not detail and not result.stderr.strip():
                # Only a clean ps miss indicates process exit. A failed remote read
                # cannot distinguish an unavailable host from an absent manifest.
                manifest_result = self._ssh(
                    (
                        *self._control(_READ_OWNED_FILE_SCRIPT),
                        self.profile.output_root(identity.request_key),
                        "output-manifest.json",
                        identity.request_key,
                        identity.request_sha256,
                        str(MAX_OUTPUT_MANIFEST_BYTES),
                    ),
                    output_limit=MAX_OUTPUT_MANIFEST_BYTES,
                    check=False,
                )
                if manifest_result.returncode == 0:
                    verify_output_manifest(manifest_result.stdout, identity)
                    state = "finished"
                    detail = "Direct process exited and its output manifest is verified"
                elif manifest_result.returncode == 58:
                    # The helper checked the ownership marker before reporting ENOENT.
                    error_result = self._ssh(
                        (
                            *self._control(_TAIL_OWNED_FILE_SCRIPT),
                            self.profile.output_root(identity.request_key),
                            "stderr.log",
                            identity.request_key,
                            identity.request_sha256,
                            str(64 * 1024),
                        ),
                        output_limit=64 * 1024,
                        check=False,
                    )
                    if error_result.returncode == 0 and error_result.stdout.strip():
                        state = "failed"
                        detail = error_result.stdout.strip()
                    else:
                        state = "unknown"
                        detail = "Direct process exited without a confirmed result or diagnostic"
                else:
                    state = "unknown"
                    detail = "Direct process output could not be checked"
            else:
                state = "unknown"
                detail = "Direct process status could not be checked"
        return RemoteJobStatus(identity, state, detail[:MAX_COMMAND_OUTPUT_BYTES])

    def logs(
        self, identity: RemoteJobIdentity, *, stderr: bool = False, limit: int = 64 * 1024
    ) -> str:
        self._require_tested_connection()
        self._validate_identity(identity, require_job=False)
        if identity.remote_job_id is not None:
            self._assert_remote_job(identity)
        if not 1 <= limit <= MAX_LOG_BYTES:
            raise ValueError("Remote log limit must be between 1 byte and 1 MiB")
        name = "stderr.log" if stderr else "stdout.log"
        result = self._ssh(
            (
                *self._control(_TAIL_OWNED_FILE_SCRIPT),
                self.profile.output_root(identity.request_key),
                name,
                identity.request_key,
                identity.request_sha256,
                str(limit),
            ),
            output_limit=limit,
            check=False,
        )
        if result.returncode not in {0, 1}:
            raise RemoteComputeError("Remote bounded log read failed")
        return result.stdout

    def cancel(self, identity: RemoteJobIdentity) -> None:
        self._require_tested_connection()
        self._validate_identity(identity, require_job=True)
        self._assert_remote_job(identity, require_live_process=True)
        assert identity.remote_job_id is not None
        if identity.scheduler in {"pbs", "pbspro"}:
            command = (self.profile.binary("qdel"), identity.remote_job_id)
        elif identity.scheduler == "slurm":
            command = (self.profile.binary("scancel"), identity.remote_job_id)
        else:
            command = ("kill", "-TERM", identity.remote_job_id)
        self._ssh(command, output_limit=64 * 1024)

    def _validate_identity(self, identity: RemoteJobIdentity, *, require_job: bool) -> None:
        if not _REQUEST_KEY.fullmatch(identity.request_key):
            raise ValueError("Remote identity has an invalid request key")
        _sha(identity.request_sha256, "remote identity request SHA-256")
        if identity.scheduler != self.profile.scheduler:
            raise ValueError("Remote identity belongs to another scheduler profile")
        if (require_job or identity.remote_job_id is not None) and not valid_remote_job_id(
            identity.scheduler, identity.remote_job_id
        ):
            raise ValueError("Remote identity does not contain a valid job id")

    def _assert_remote_job(
        self, identity: RemoteJobIdentity, *, require_live_process: bool = False
    ) -> None:
        assert identity.remote_job_id is not None
        self._ssh(
            (
                *self._control(_ASSERT_JOB_SCRIPT),
                self.profile.run_root(identity.request_key),
                identity.request_key,
                identity.request_sha256,
                identity.scheduler,
                identity.remote_job_id,
                "1" if require_live_process else "0",
            ),
            output_limit=4096,
        )

    def fetch_output_manifest(self, identity: RemoteJobIdentity) -> VerifiedOutputManifest:
        self._require_tested_connection()
        self._validate_identity(identity, require_job=False)
        output_root = self.profile.output_root(identity.request_key)
        result = self._ssh(
            (
                *self._control(_READ_OWNED_FILE_SCRIPT),
                output_root,
                "output-manifest.json",
                identity.request_key,
                identity.request_sha256,
                str(MAX_OUTPUT_MANIFEST_BYTES),
            ),
            output_limit=MAX_OUTPUT_MANIFEST_BYTES,
        )
        verified = verify_output_manifest(result.stdout, identity)
        manifest_sha = hashlib.sha256(result.stdout.encode("utf-8")).hexdigest()
        self._last_output_manifest_sha256 = (verified, manifest_sha)
        return verified

    def retrieve_outputs(
        self,
        identity: RemoteJobIdentity,
        destination: Path,
        *,
        expected_manifest: VerifiedOutputManifest | None = None,
        max_output_bytes: int | None = None,
        check=None,
    ) -> tuple[Path, ...]:
        """Retrieve verified plain outputs into one absent local directory."""

        manifest = self.fetch_output_manifest(identity)
        bounded = expected_manifest is not None or max_output_bytes is not None
        if bounded and (
            not isinstance(expected_manifest, VerifiedOutputManifest)
            or type(max_output_bytes) is not int
            or max_output_bytes < 1
            or manifest != expected_manifest
            or sum(entry.size_bytes for entry in manifest.entries) > max_output_bytes
            or any(entry.size_bytes < 1 for entry in manifest.entries)
        ):
            raise RemoteComputeError(
                "Refetched output manifest exceeds or differs from bounded transfer authority"
            )
        if not destination.is_absolute() or destination.exists() or destination.is_symlink():
            raise ValueError("Output destination must be an absent absolute path")
        manifest_sha = (
            self._last_output_manifest_sha256[1]
            if self._last_output_manifest_sha256 is not None
            and self._last_output_manifest_sha256[0] == manifest
            else None
        )
        if (
            manifest.entries
            and manifest_sha is not None
            and callable(getattr(self.runner, "stream_retrieve", None))
        ):
            total_bytes = sum(entry.size_bytes for entry in manifest.entries)
            remote_root = self.profile.output_root(identity.request_key)
            remote = shlex.join(
                [
                    *self._control(_RETRIEVE_STREAM_SCRIPT),
                    remote_root,
                    identity.request_key,
                    identity.request_sha256,
                    manifest_sha,
                    str(len(manifest.entries)),
                    str(total_bytes),
                ]
            )
            return self.runner.stream_retrieve(  # type: ignore[attr-defined]
                [*self._ssh_prefix(), remote],
                manifest.entries,
                destination,
                max_output_bytes=max_output_bytes if bounded else None,
                timeout_seconds=3600,
                check=check,
            )
        if os.name == "nt" and isinstance(self.runner, SubprocessRunner):
            from .remote_compute_windows import retrieve_manifest

            def receive(entry, fd):
                remote = shlex.join(
                    [
                        *self._control(_VERIFY_OUTPUT_SCRIPT),
                        self.profile.output_root(identity.request_key),
                        entry.relative_path,
                        entry.sha256,
                        str(entry.size_bytes),
                        identity.request_key,
                        identity.request_sha256,
                        "stream",
                    ]
                )
                self.runner.receive_file([*self._ssh_prefix(), remote], fd, entry.size_bytes)

            try:
                return retrieve_manifest(destination, manifest.entries, receive)
            except InterruptedError:
                raise
            except (ValueError, OSError) as exc:
                raise RemoteComputeError(
                    "Could not verify the complete remote output on local NTFS"
                ) from exc
        parent = destination.parent.resolve(strict=True)
        destination = parent / destination.name
        destination.mkdir(mode=0o700)
        created: list[Path] = []
        try:
            remote_root = self.profile.output_root(identity.request_key)
            for index, entry in enumerate(manifest.entries):
                verify_command = (
                    *self._control(_VERIFY_OUTPUT_SCRIPT),
                    remote_root,
                    entry.relative_path,
                    entry.sha256,
                    str(entry.size_bytes),
                    identity.request_key,
                    identity.request_sha256,
                )
                self._ssh(verify_command, timeout=600)
                incoming = destination / f".incoming-{index}"
                transfer = self.runner.run(
                    [
                        *self._scp_prefix(),
                        f"{self.profile.alias}:{remote_root}/{entry.relative_path}",
                        _local_scp_path(incoming, "retrieved output"),
                    ],
                    timeout_seconds=3600,
                    **({"file_size_limit": entry.size_bytes} if bounded else {}),
                )
                if transfer.returncode:
                    raise RemoteComputeError("Secure copy failed while retrieving an output")
                actual, size = _hash_file(incoming)
                if not hmac.compare_digest(actual, entry.sha256) or size != entry.size_bytes:
                    raise RemoteComputeError("A retrieved output failed hash or size verification")
                self._ssh(verify_command, timeout=600)
                target = destination.joinpath(*PurePosixPath(entry.relative_path).parts)
                current = destination
                for component in PurePosixPath(entry.relative_path).parts[:-1]:
                    current = current / component
                    if current.exists():
                        if current.is_symlink() or not current.is_dir():
                            raise RemoteComputeError("A local output parent was replaced or linked")
                    else:
                        current.mkdir(mode=0o700)
                if target.exists() or target.is_symlink():
                    raise RemoteComputeError("A local output target already exists")
                os.replace(incoming, target)
                created.append(target)
            return tuple(created)
        except BaseException:
            shutil.rmtree(destination)
            raise

    def cleanup(self, identity: RemoteJobIdentity) -> RemoteCleanupReceipt:
        """Delete only two exact run roots carrying matching Loci ownership markers."""

        self._require_tested_connection()
        self._validate_identity(identity, require_job=True)
        assert identity.remote_job_id is not None
        run_root = self.profile.run_root(identity.request_key)
        output_root = self.profile.output_root(identity.request_key)
        result = self._ssh(
            (
                *self._control(_CLEANUP_SCRIPT),
                identity.request_key,
                identity.request_sha256,
                identity.scheduler,
                identity.remote_job_id,
                self.profile.cleanup_receipt_path(identity.request_key),
                run_root,
                output_root,
            ),
            timeout=600,
            output_limit=8192,
        )
        record = _parse_json(result.stdout.strip())
        expected = {
            "schema": "loci.remote-cleanup/v1",
            "request_key": identity.request_key,
            "request_sha256": identity.request_sha256,
            "scheduler": identity.scheduler,
            "remote_job_id": identity.remote_job_id,
            "owned_run_roots": 2,
            "state": "cleaned",
        }
        if not isinstance(record, dict) or record != expected:
            raise RemoteComputeError("Remote cleanup returned an invalid ownership receipt")
        return RemoteCleanupReceipt(
            identity.request_key,
            identity.request_sha256,
            identity.scheduler,
            identity.remote_job_id,
            2,
            "cleaned",
        )


def verify_output_manifest(text: str, identity: RemoteJobIdentity) -> VerifiedOutputManifest:
    """Validate an untrusted remote output manifest without touching output files."""

    record = _parse_json(
        text,
        maximum=MAX_OUTPUT_MANIFEST_BYTES,
        name="Output manifest",
    )
    if not isinstance(record, dict) or set(record) != {
        "schema",
        "request_key",
        "request_sha256",
        "outputs",
    }:
        raise RemoteComputeError("Output manifest has unexpected fields")
    if record["schema"] != "loci.remote-output/v1":
        raise RemoteComputeError("Output manifest has an unsupported schema")
    if record["request_key"] != identity.request_key or record["request_sha256"] != (
        identity.request_sha256
    ):
        raise RemoteComputeError("Output manifest is not bound to this remote request")
    outputs = record["outputs"]
    if not isinstance(outputs, list) or len(outputs) > 10_000:
        raise RemoteComputeError("Output manifest has an invalid output list")
    entries: list[OutputEntry] = []
    paths: set[str] = set()
    for item in outputs:
        if not isinstance(item, dict) or set(item) != {
            "path",
            "sha256",
            "size_bytes",
            "media_type",
        }:
            raise RemoteComputeError("Output manifest entry has unexpected fields")
        try:
            relative = _relative_path(item["path"], "output path")
            digest = _sha(item["sha256"], "output SHA-256")
            media_type_value = item["media_type"]
            if not isinstance(media_type_value, str) or not _MEDIA_TYPE.fullmatch(media_type_value):
                raise ValueError("output media type is invalid")
            media_type = media_type_value
        except (TypeError, ValueError) as exc:
            raise RemoteComputeError("Output manifest entry is invalid") from exc
        size = item["size_bytes"]
        if (
            isinstance(size, bool)
            or not isinstance(size, int)
            or not 0 <= size <= MAX_STAGE_FILE_BYTES
        ):
            raise RemoteComputeError("Output manifest entry size is invalid")
        if relative in paths:
            raise RemoteComputeError("Output manifest contains duplicate paths")
        paths.add(relative)
        entries.append(OutputEntry(relative, digest, size, media_type))
    return VerifiedOutputManifest(identity.request_key, identity.request_sha256, tuple(entries))
