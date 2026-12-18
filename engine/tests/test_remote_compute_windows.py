from __future__ import annotations

import ctypes
import hashlib
import json
import os
import shlex
import subprocess
import sys
import time
from pathlib import Path, PureWindowsPath
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

import loci_engine.remote_compute as remote_module
import loci_engine.remote_compute_windows as win_transport
from loci_engine.remote_compute import (
    ConnectionProfile,
    RemoteComputeClient,
    RemoteComputeError,
    SubprocessRunner,
)
from loci_engine.resource_limits import _ExtendedLimits, process_alive

FINGERPRINT = "SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="


class _FakeJob:
    def __init__(self) -> None:
        self.assigned: list[object] = []
        self.terminated: list[int] = []
        self.closed = False

    def assign(self, process: object) -> None:
        self.assigned.append(process)

    def terminate(self, exit_code: int = 1) -> None:
        self.terminated.append(exit_code)

    def close(self) -> None:
        self.closed = True


def _wait_until_dead(pid: int, timeout: float = 3.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if not process_alive(pid):
            return True
        time.sleep(0.05)
    return not process_alive(pid)


def test_windows_pinned_ssh_options_use_nul_device_and_preserve_posix() -> None:
    assert "GlobalKnownHostsFile=NUL" in win_transport.WINDOWS_PINNED_SSH_OPTIONS
    assert "GlobalKnownHostsFile=/dev/null" not in win_transport.WINDOWS_PINNED_SSH_OPTIONS
    for expected in (
        "UpdateHostKeys=no",
        "ControlPath=none",
        "ClearAllForwardings=yes",
        "ForwardAgent=no",
    ):
        assert expected in win_transport.WINDOWS_PINNED_SSH_OPTIONS
    if os.name == "posix":
        assert "GlobalKnownHostsFile=/dev/null" in remote_module.PINNED_SSH_OPTIONS
    else:
        assert remote_module.PINNED_SSH_OPTIONS == win_transport.WINDOWS_PINNED_SSH_OPTIONS


@pytest.mark.parametrize(
    ("raw_path", "expected_inner"),
    [
        (
            r"C:\Users\Alice Smith\AppData\Local\Loci\known_hosts",
            "C:/Users/Alice Smith/AppData/Local/Loci/known_hosts",
        ),
        (
            r"D:\Lab\Jürgen\实验室\known_hosts",
            "D:/Lab/Jürgen/实验室/known_hosts",
        ),
        (
            r"C:\Users\100%Lab\known_hosts",
            "C:/Users/100%%Lab/known_hosts",
        ),
    ],
)
def test_render_windows_known_hosts_option_handles_spaces_unicode_and_percent(
    raw_path: str, expected_inner: str
) -> None:
    option = win_transport.render_windows_known_hosts_option(PureWindowsPath(raw_path))
    assert option == f'UserKnownHostsFile="{expected_inner}"'
    assert shlex.split(option.split("=", 1)[1]) == [expected_inner]


@pytest.mark.parametrize(
    "unsafe",
    [
        "",
        "known_hosts",
        r"C:relative\known_hosts",
        r"\\server\share\known_hosts",
        r"//server/share/known_hosts",
        r"\\?\C:\Users\Alice\known_hosts",
        r"\\.\NUL",
        r"C:\Users\${USERPROFILE}\known_hosts",
        'C:\\Users\\Bad"Quote\\known_hosts',
        "C:\\Users\\line\nbreak\\known_hosts",
        "C:\\Users\\line\rbreak\\known_hosts",
        "C:\\Users\\null\x00byte\\known_hosts",
        "C:\\Users\\del\x7fchar\\known_hosts",
        "C:\\Users\\trailing\\",
        "C:/Users/trailing/",
    ],
)
def test_render_windows_known_hosts_option_rejects_unsafe_paths(unsafe: str) -> None:
    with pytest.raises(ValueError, match="OpenSSH path characters"):
        win_transport.render_windows_known_hosts_option(unsafe)


@pytest.mark.parametrize(
    "unsafe",
    [
        "relative.tif",
        r"C:relative.tif",
        r"\\server\share\image.tif",
        r"\\?\C:\data\image.tif",
        'C:\\data\\bad"quote.tif',
        "C:\\data\\bad\nline.tif",
        "C:\\data\\trailing\\",
    ],
)
def test_render_windows_scp_local_path_rejects_unsafe_paths(unsafe: str) -> None:
    with pytest.raises(ValueError, match="local Windows drive file path"):
        win_transport.render_windows_scp_local_path(unsafe)


def test_render_windows_scp_local_path_accepts_drive_paths_with_spaces_and_unicode() -> None:
    path = r"C:\Users\Jürgen Smith\100%Lab\sample image.tif"
    assert win_transport.render_windows_scp_local_path(path) == path


def test_validate_windows_argv_enforces_nul_control_and_cmdline_limit() -> None:
    with pytest.raises(ValueError, match="empty"):
        win_transport.validate_windows_argv([])
    with pytest.raises(ValueError, match="NUL"):
        win_transport.validate_windows_argv(["ssh", "bad\x00arg"])
    with pytest.raises(ValueError, match="executable"):
        win_transport.validate_windows_argv(["ssh\n", "host"])
    with pytest.raises(ValueError, match="CreateProcess limit"):
        win_transport.validate_windows_argv(
            ["ssh", "cluster-demo", "x" * (win_transport.MAX_WINDOWS_COMMAND_LINE_CHARS + 10)]
        )
    # Multiline Linux remote script stays valid below CreateProcess limit.
    remote_script = "python3 -c 'import sys\nprint(\"ok\")'"
    assert win_transport.validate_windows_argv(["ssh", "cluster-demo", remote_script]) == [
        "ssh",
        "cluster-demo",
        remote_script,
    ]


def test_resolve_windows_executable_prefers_safe_path_then_system32_and_blocks_scripts() -> None:
    existing = {
        r"C:\Program Files\OpenSSH\ssh.exe",
        r"C:\Windows\System32\OpenSSH\ssh.exe",
        r"C:\Windows\System32\OpenSSH\scp.exe",
        r"C:\Windows\System32\OpenSSH\ssh-keygen.exe",
        r"C:\Tools\ssh.bat",
        r"C:\Tools\ssh.cmd",
        r"C:\Python312\python.exe",
        r"C:\Python312\script.bat",
    }
    env = {
        "Path": r'.;;\\evil\share;C:\Tools;"C:\Program Files\OpenSSH"',
        "SystemRoot": r"C:\Windows",
    }
    check = existing.__contains__

    assert (
        win_transport.resolve_windows_executable("ssh", environ=env, is_file=check)
        == r"C:\Program Files\OpenSSH\ssh.exe"
    )
    assert (
        win_transport.resolve_windows_executable("scp", environ=env, is_file=check)
        == r"C:\Windows\System32\OpenSSH\scp.exe"
    )
    assert (
        win_transport.resolve_windows_executable("ssh-keygen", environ=env, is_file=check)
        == r"C:\Windows\System32\OpenSSH\ssh-keygen.exe"
    )
    assert (
        win_transport.resolve_windows_executable(
            r"C:\Python312\python.exe", environ=env, is_file=check
        )
        == r"C:\Python312\python.exe"
    )

    # Only relative/UNC entries and .bat/.cmd files -> must ignore them and fall back to System32.
    unsafe_path_env = {
        "PATH": r".;relative\bin;\\server\share;C:\Tools",
        "SystemRoot": r"C:\Windows",
    }
    assert (
        win_transport.resolve_windows_executable("ssh", environ=unsafe_path_env, is_file=check)
        == r"C:\Windows\System32\OpenSSH\ssh.exe"
    )

    # Batch scripts and bare shell commands are always rejected.
    with pytest.raises(ValueError, match=r"\.exe"):
        win_transport.resolve_windows_executable(
            r"C:\Python312\script.bat", environ=env, is_file=check
        )
    with pytest.raises(ValueError, match="local Windows drive"):
        win_transport.resolve_windows_executable("cmd", environ=env, is_file=check)
    with pytest.raises(FileNotFoundError, match="ssh.exe"):
        win_transport.resolve_windows_executable(
            "ssh", environ={"PATH": ""}, is_file=lambda _: False
        )


def test_sanitize_windows_env_strips_prompt_triggers_case_insensitively() -> None:
    dirty = {
        "USERPROFILE": r"C:\Users\Alice",
        "HOMEDRIVE": "C:",
        "HOMEPATH": r"\Users\Alice",
        "SSH_AUTH_SOCK": r"\\.\pipe\custom-agent",
        "SystemRoot": r"C:\Windows",
        "Path": r"C:\Windows\System32\OpenSSH",
        "PYTHONPATH": r"C:\Loci\engine\src",
        "Ssh_Askpass": r"C:\evil\askpass.exe",
        "SSH_ASKPASS_REQUIRE": "force",
        "display": ":0",
        "Git_Askpass": r"C:\Program Files\Git\askpass.exe",
        "VSCODE_GIT_ASKPASS_NODE": r"C:\node.exe",
        "PYTHONSTARTUP": r"C:\evil\startup.py",
        "PYTHONINSPECT": "1",
    }
    clean = win_transport.sanitize_windows_env(dirty)
    assert clean["USERPROFILE"] == r"C:\Users\Alice"
    assert clean["SSH_AUTH_SOCK"] == r"\\.\pipe\custom-agent"
    assert clean["PYTHONPATH"] == r"C:\Loci\engine\src"
    assert clean["SSH_ASKPASS_REQUIRE"] == "never"
    for forbidden in (
        "SSH_ASKPASS",
        "DISPLAY",
        "GIT_ASKPASS",
        "VSCODE_GIT_ASKPASS_NODE",
        "PYTHONSTARTUP",
        "PYTHONINSPECT",
    ):
        assert all(key.upper() != forbidden for key in clean)


def test_windows_process_job_sets_kill_on_close_without_breakaway() -> None:
    if ctypes.sizeof(ctypes.c_void_p) != 8:
        pytest.skip("Windows x64 is the supported desktop target")
    observed: dict[str, int] = {}

    def capture(_handle: int, kind: int, pointer: object, size: int) -> int:
        value = ctypes.cast(pointer, ctypes.POINTER(_ExtendedLimits)).contents
        observed.update(
            kind=kind,
            size=size,
            flags=value.BasicLimitInformation.LimitFlags,
        )
        return 1

    kernel = SimpleNamespace(
        CreateJobObjectW=Mock(return_value=777),
        SetInformationJobObject=Mock(side_effect=capture),
        AssignProcessToJobObject=Mock(return_value=1),
        TerminateJobObject=Mock(return_value=1),
        CloseHandle=Mock(return_value=1),
    )
    job = win_transport.WindowsProcessJob(kernel=kernel)
    assert observed == {"kind": 9, "size": 144, "flags": 0x2000}
    # Never allow breakaway flags (0x800 / 0x1000).
    assert observed["flags"] & 0x1800 == 0

    proc = SimpleNamespace(_handle=999, poll=Mock(return_value=None))
    job.assign(proc)
    kernel.AssignProcessToJobObject.assert_called_once_with(777, 999)
    job.terminate(1)
    kernel.TerminateJobObject.assert_called_once_with(777, 1)
    job.close()
    job.close()  # Idempotent close.
    kernel.CloseHandle.assert_called_once_with(777)

    bounded = win_transport.WindowsProcessJob(kernel=kernel, cpu_seconds=120, memory_bytes=8 << 30)
    assert observed["flags"] == 0x2000 | 0x200 | 0x4
    assert observed["flags"] & 0x1800 == 0
    bounded.close()
    for kwargs in ({"cpu_seconds": True}, {"cpu_seconds": 0}, {"memory_bytes": 9 << 30}):
        with pytest.raises(ValueError):
            win_transport.WindowsProcessJob(kernel=kernel, **kwargs)


def test_windows_process_job_fails_closed_on_live_assign_error_and_allows_exited() -> None:
    kernel = SimpleNamespace(
        CreateJobObjectW=Mock(return_value=111),
        SetInformationJobObject=Mock(return_value=0),
        AssignProcessToJobObject=Mock(return_value=1),
        TerminateJobObject=Mock(return_value=1),
        CloseHandle=Mock(return_value=1),
    )
    with pytest.raises(OSError, match="kill-on-close"):
        win_transport.WindowsProcessJob(kernel=kernel)
    kernel.CloseHandle.assert_called_once_with(111)

    kernel2 = SimpleNamespace(
        CreateJobObjectW=Mock(return_value=222),
        SetInformationJobObject=Mock(return_value=1),
        AssignProcessToJobObject=Mock(return_value=0),
        TerminateJobObject=Mock(return_value=1),
        CloseHandle=Mock(return_value=1),
    )
    job = win_transport.WindowsProcessJob(kernel=kernel2)
    live_proc = SimpleNamespace(_handle=333, poll=Mock(return_value=None))
    with pytest.raises(OSError, match="attach"):
        job.assign(live_proc)
    exited_proc = SimpleNamespace(_handle=333, poll=Mock(return_value=0))
    job.assign(exited_proc)
    job.close()


def test_run_windows_subprocess_passes_no_shell_creationflags_and_sanitized_env() -> None:
    captured: dict[str, object] = {}
    job = _FakeJob()

    class _FakeProc:
        def __init__(self) -> None:
            self._handle = 1234
            self.stdin = None
            self.stdout = None
            self.stderr = None
            self.returncode = 0

        def poll(self) -> int:
            return 0

        def wait(self, timeout: float | None = None) -> int:
            return 0

        def kill(self) -> None:
            pass

    def fake_popen(command: list[str], **kwargs: object) -> _FakeProc:
        captured["command"] = command
        captured["kwargs"] = kwargs
        return _FakeProc()

    code, out, err = win_transport.run_windows_subprocess(
        ["ssh", "-G", "--", "cluster-demo"],
        popen_factory=fake_popen,
        job_factory=lambda: job,
        environ={"USERPROFILE": r"C:\Users\Alice", "SSH_ASKPASS": r"C:\bad.exe", "DISPLAY": ":0"},
        executable_resolver=lambda _: r"C:\Windows\System32\OpenSSH\ssh.exe",
        include_creationflags=True,
    )
    assert (code, out, err) == (0, b"", b"")
    assert captured["command"] == [
        r"C:\Windows\System32\OpenSSH\ssh.exe",
        "-G",
        "--",
        "cluster-demo",
    ]
    kwargs = captured["kwargs"]
    assert isinstance(kwargs, dict)
    assert kwargs["executable"] == r"C:\Windows\System32\OpenSSH\ssh.exe"
    assert kwargs["shell"] is False
    assert kwargs["close_fds"] is True
    assert kwargs["stdin"] == subprocess.DEVNULL
    assert kwargs["creationflags"] == win_transport.WINDOWS_CREATION_FLAGS
    env = kwargs["env"]
    assert isinstance(env, dict)
    assert env["SSH_ASKPASS_REQUIRE"] == "never"
    assert "SSH_ASKPASS" not in env
    assert "DISPLAY" not in env
    assert len(job.assigned) == 1
    assert job.terminated == []
    assert job.closed is True


def test_run_windows_subprocess_binary_io_caps_streaming_and_cancellation() -> None:
    # Exercise real streaming threads with real Python subprocesses on macOS and Windows.
    payload = b"line1\nline2\r\n\x00\xff\xfe" * 20_000  # ~300 KiB raw binary with LF/CRLF/NUL
    expected_sha = hashlib.sha256(payload).hexdigest()
    job1 = _FakeJob()
    code, out, err = win_transport.run_windows_subprocess(
        [
            sys.executable,
            "-c",
            "import hashlib,sys; data=sys.stdin.buffer.read(); "
            "sys.stdout.buffer.write(hashlib.sha256(data).hexdigest().encode() + b'\\x80\\r\\n'); "
            "sys.stderr.buffer.write(b'err\\xfe\\n')",
        ],
        input_bytes=payload,
        timeout_seconds=10,
        output_limit=1024,
        job_factory=lambda: job1,
        executable_resolver=lambda p: p,
        include_creationflags=os.name == "nt",
    )
    assert code == 0
    assert out == expected_sha.encode() + b"\x80\r\n"
    assert err == b"err\xfe\n"
    assert job1.closed is True

    # Infinite stdout flood terminates immediately (well under 15s timeout).
    job2 = _FakeJob()
    started = time.monotonic()
    with pytest.raises(win_transport.OutputLimitExceededError):
        win_transport.run_windows_subprocess(
            [
                sys.executable,
                "-c",
                "import sys\nwhile True:\n    sys.stdout.buffer.write(b'\\xff' * 4096)\n"
                "    sys.stdout.buffer.flush()\n",
            ],
            timeout_seconds=15,
            output_limit=4096,
            job_factory=lambda: job2,
            executable_resolver=lambda p: p,
            include_creationflags=os.name == "nt",
        )
    assert time.monotonic() - started < 5.0
    assert job2.terminated == [1]
    assert job2.closed is True

    # Infinite stderr flood also terminates immediately.
    job3 = _FakeJob()
    started = time.monotonic()
    with pytest.raises(win_transport.OutputLimitExceededError):
        win_transport.run_windows_subprocess(
            [
                sys.executable,
                "-c",
                "import sys\nwhile True:\n    sys.stderr.buffer.write(b'e' * 4096)\n"
                "    sys.stderr.buffer.flush()\n",
            ],
            timeout_seconds=15,
            output_limit=1024,
            job_factory=lambda: job3,
            executable_resolver=lambda p: p,
            include_creationflags=os.name == "nt",
        )
    assert time.monotonic() - started < 5.0
    assert job3.terminated == [1]
    assert job3.closed is True

    # Timeout terminates the job and raises TimeoutExpired.
    job4 = _FakeJob()
    with pytest.raises(subprocess.TimeoutExpired):
        win_transport.run_windows_subprocess(
            [sys.executable, "-c", "import time; time.sleep(20)"],
            timeout_seconds=0.3,
            output_limit=1024,
            job_factory=lambda: job4,
            executable_resolver=lambda p: p,
            include_creationflags=os.name == "nt",
        )
    assert job4.terminated == [1]
    assert job4.closed is True

    # transfer_check cancellation raises InterruptedError and terminates the job.
    job5 = _FakeJob()
    calls = 0

    def cancel_on_second() -> None:
        nonlocal calls
        calls += 1
        if calls == 2:
            raise InterruptedError("cancelled transfer")

    with pytest.raises(InterruptedError, match="cancelled transfer"):
        win_transport.run_windows_subprocess(
            [sys.executable, "-c", "import time; time.sleep(20)"],
            timeout_seconds=10,
            output_limit=1024,
            transfer_check=cancel_on_second,
            job_factory=lambda: job5,
            executable_resolver=lambda p: p,
            include_creationflags=os.name == "nt",
        )
    assert calls == 2
    assert job5.terminated == [1]
    assert job5.closed is True

    # Guarded upload may not take input.
    with pytest.raises(ValueError, match="may not take input"):
        win_transport.run_windows_subprocess(
            [sys.executable, "-c", "pass"],
            input_bytes=b"x",
            transfer_check=lambda: None,
            job_factory=_FakeJob,
            executable_resolver=lambda p: p,
        )


def test_subprocess_runner_windows_dispatch_wraps_errors_and_blocks_file_size_limit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from contextlib import nullcontext

    from loci_engine import compute_targets_windows

    monkeypatch.setattr(remote_module, "os", SimpleNamespace(name="nt"))
    monkeypatch.setattr(compute_targets_windows, "alias_config", lambda: nullcontext("none"))
    runner = SubprocessRunner()

    with pytest.raises(RemoteComputeError, match="POSIX file-size limits"):
        runner.run(["scp", "a", "b"], file_size_limit=64)

    monkeypatch.setattr(
        win_transport,
        "run_windows_subprocess",
        lambda *args, **kwargs: (0, b"ok\xff", b"warn\xfe"),
    )
    result = runner.run(["ssh", "-G", "--", "cluster-demo"])
    assert result.returncode == 0
    assert result.stdout == "ok\ufffd"
    assert result.stderr == "warn\ufffd"

    def raise_overflow(*args: object, **kwargs: object) -> tuple[int, bytes, bytes]:
        raise win_transport.OutputLimitExceededError("too much")

    monkeypatch.setattr(win_transport, "run_windows_subprocess", raise_overflow)
    with pytest.raises(RemoteComputeError, match="more output than its bounded limit"):
        runner.run(["ssh", "-G", "--", "cluster-demo"])

    def raise_interrupt(*args: object, **kwargs: object) -> tuple[int, bytes, bytes]:
        raise InterruptedError("stop")

    monkeypatch.setattr(win_transport, "run_windows_subprocess", raise_interrupt)
    with pytest.raises(InterruptedError, match="stop"):
        runner.run(["ssh", "-G", "--", "cluster-demo"])

    def raise_timeout(*args: object, **kwargs: object) -> tuple[int, bytes, bytes]:
        raise subprocess.TimeoutExpired(["ssh"], 5)

    monkeypatch.setattr(win_transport, "run_windows_subprocess", raise_timeout)
    with pytest.raises(RemoteComputeError, match="Command transport failed: ssh"):
        runner.run(["ssh", "-G", "--", "cluster-demo"])


@pytest.mark.skipif(os.name != "nt", reason="Requires native Windows Job Objects")
def test_windows_native_timeout_kills_entire_process_tree_no_orphans(tmp_path: Path) -> None:
    pid_file = tmp_path / "grandchild.pid"
    script = (
        "import subprocess, sys, time\n"
        f"child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])\n"
        f"open({str(pid_file)!r}, 'w').write(str(child.pid))\n"
        "time.sleep(60)\n"
    )
    with pytest.raises(RemoteComputeError, match="Command transport failed"):
        SubprocessRunner().run([sys.executable, "-c", script], timeout_seconds=1)
    assert pid_file.is_file()
    grandchild_pid = int(pid_file.read_text().strip())
    assert _wait_until_dead(grandchild_pid), f"Orphaned grandchild PID {grandchild_pid} survived"


@pytest.mark.skipif(os.name != "nt", reason="Requires native Windows Job Objects")
def test_windows_native_transfer_check_cancel_kills_entire_process_tree(tmp_path: Path) -> None:
    pid_file = tmp_path / "grandchild-cancel.pid"
    pending_pid = pid_file.with_suffix(".pending")
    script = (
        "import os, subprocess, sys, time\n"
        "child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])\n"
        f"with open({str(pending_pid)!r}, 'w') as stream:\n"
        "    stream.write(str(child.pid))\n"
        f"os.replace({str(pending_pid)!r}, {str(pid_file)!r})\n"
        "time.sleep(60)\n"
    )
    checks = 0

    def cancel_after_spawn() -> None:
        nonlocal checks
        checks += 1
        if checks >= 2 and pid_file.is_file():
            raise InterruptedError("stop windows upload")

    with pytest.raises(InterruptedError, match="stop windows upload"):
        SubprocessRunner().run(
            [sys.executable, "-c", script],
            transfer_check=cancel_after_spawn,
            timeout_seconds=15,
        )
    assert pid_file.is_file()
    grandchild_pid = int(pid_file.read_text().strip())
    assert _wait_until_dead(grandchild_pid), f"Orphaned grandchild PID {grandchild_pid} survived"


@pytest.mark.skipif(os.name != "nt", reason="Requires native Windows Job Objects")
def test_windows_native_output_overflow_kills_infinite_tree_promptly(tmp_path: Path) -> None:
    pid_file = tmp_path / "grandchild-overflow.pid"
    script = (
        "import subprocess, sys\n"
        "child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])\n"
        f"open({str(pid_file)!r}, 'w').write(str(child.pid))\n"
        "while True:\n"
        "    sys.stdout.buffer.write(b'\\xff' * 4096)\n"
        "    sys.stdout.buffer.flush()\n"
    )
    started = time.monotonic()
    with pytest.raises(RemoteComputeError, match="more output than its bounded limit"):
        SubprocessRunner().run(
            [sys.executable, "-c", script],
            timeout_seconds=20,
            output_limit=4096,
        )
    assert time.monotonic() - started < 8.0
    assert pid_file.is_file()
    grandchild_pid = int(pid_file.read_text().strip())
    assert _wait_until_dead(grandchild_pid), f"Orphaned grandchild PID {grandchild_pid} survived"


@pytest.mark.skipif(os.name != "nt", reason="Requires native Windows Job Objects")
def test_windows_native_normal_exit_kills_detached_grandchild_on_job_close(tmp_path: Path) -> None:
    pid_file = tmp_path / "grandchild-detached.pid"
    script = (
        "import subprocess, sys\n"
        "child = subprocess.Popen(\n"
        "    [sys.executable, '-c', 'import time; time.sleep(60)'],\n"
        "    stdin=subprocess.DEVNULL,\n"
        "    stdout=subprocess.DEVNULL,\n"
        "    stderr=subprocess.DEVNULL,\n"
        ")\n"
        f"open({str(pid_file)!r}, 'w').write(str(child.pid))\n"
        "print('done')\n"
    )
    result = SubprocessRunner().run([sys.executable, "-c", script], timeout_seconds=10)
    assert result.returncode == 0
    assert result.stdout.strip() == "done"
    assert pid_file.is_file()
    grandchild_pid = int(pid_file.read_text().strip())
    assert _wait_until_dead(grandchild_pid), f"Detached grandchild PID {grandchild_pid} survived"


@pytest.mark.skipif(os.name != "nt", reason="Requires native Windows CreateProcessW")
def test_windows_native_binary_io_no_console_and_prompt_env_protection(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("SSH_ASKPASS", r"C:\evil\askpass.exe")
    monkeypatch.setenv("SSH_ASKPASS_REQUIRE", "force")
    monkeypatch.setenv("DISPLAY", ":0")
    payload = b"alpha\nbeta\r\ngamma\x00\xff" * 16_000
    expected_sha = hashlib.sha256(payload).hexdigest()
    probe = (
        "import ctypes, hashlib, json, os, sys\n"
        "data = sys.stdin.buffer.read()\n"
        "console = int(ctypes.windll.kernel32.GetConsoleWindow() or 0)\n"
        "doc = {\n"
        "    'sha': hashlib.sha256(data).hexdigest(),\n"
        "    'len': len(data),\n"
        "    'console': console,\n"
        "    'askpass': os.environ.get('SSH_ASKPASS'),\n"
        "    'require': os.environ.get('SSH_ASKPASS_REQUIRE'),\n"
        "    'display': os.environ.get('DISPLAY'),\n"
        "    'has_profile': bool(os.environ.get('USERPROFILE')),\n"
        "}\n"
        "sys.stdout.buffer.write(json.dumps(doc).encode())\n"
    )
    result = SubprocessRunner().run(
        [sys.executable, "-c", probe],
        input_bytes=payload,
        timeout_seconds=15,
    )
    assert result.returncode == 0
    observed = json.loads(result.stdout)
    assert observed == {
        "sha": expected_sha,
        "len": len(payload),
        "console": 0,
        "askpass": None,
        "require": "never",
        "display": None,
        "has_profile": True,
    }


@pytest.mark.skipif(os.name != "nt", reason="Requires native Windows executable validation")
def test_windows_native_rejects_batch_scripts_and_file_size_limit(tmp_path: Path) -> None:
    sentinel = tmp_path / "ran.txt"
    for suffix in (".bat", ".cmd"):
        script = tmp_path / f"ssh{suffix}"
        script.write_text(f'@echo ran > "{sentinel}"\r\n', encoding="utf-8")
        with pytest.raises(RemoteComputeError, match="Command transport failed"):
            SubprocessRunner().run([str(script)], timeout_seconds=5)
        assert not sentinel.exists()

    with pytest.raises(RemoteComputeError, match="POSIX file-size limits"):
        SubprocessRunner().run([sys.executable, "-c", "pass"], file_size_limit=64)


@pytest.mark.skipif(os.name != "nt", reason="Requires native Windows OpenSSH client")
def test_windows_native_openssh_alias_and_known_hosts_offline(tmp_path: Path) -> None:
    try:
        win_transport.resolve_windows_executable("ssh")
        win_transport.resolve_windows_executable("ssh-keygen")
    except FileNotFoundError:
        pytest.skip("Windows OpenSSH client executables are not installed on this host")

    # Generate an offline disposable test keypair purely to obtain a valid OpenSSH pubkey line.
    key_dir = tmp_path / "Application Support Jürgen 100%Lab"
    key_dir.mkdir()
    key_path = key_dir / "fixture_ed25519"
    gen = SubprocessRunner().run(
        ["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", str(key_path)],
        timeout_seconds=15,
    )
    assert gen.returncode == 0, gen.stderr
    pub_parts = (key_dir / "fixture_ed25519.pub").read_text(encoding="utf-8").split()
    known_hosts = key_dir / "known_hosts"
    known_hosts.write_text(
        f"[cluster.example.invalid]:2222 {pub_parts[0]} {pub_parts[1]}\n",
        encoding="utf-8",
    )

    # Read actual SHA256 fingerprint via real Windows ssh-keygen.exe.
    fp_res = SubprocessRunner().run(
        [
            "ssh-keygen",
            "-F",
            "[cluster.example.invalid]:2222",
            "-f",
            str(known_hosts),
            "-l",
            "-E",
            "sha256",
        ],
        timeout_seconds=15,
    )
    assert fp_res.returncode == 0, fp_res.stderr
    fingerprint = next(token for token in fp_res.stdout.split() if token.startswith("SHA256:"))

    ssh_config = key_dir / "ssh_config"
    ssh_config.write_text(
        "Host loci-win-alias\n  HostName cluster.example.invalid\n  Port 2222\n  User researcher\n",
        encoding="utf-8",
    )

    profile = ConnectionProfile(
        alias="loci-win-alias",
        known_host="[cluster.example.invalid]:2222",
        known_hosts_file=known_hosts,
        host_key_sha256=fingerprint,
        runtime_python="/home/user/miniconda3/bin/python3",
        remote_project_root="/home/user/loci-projects",
        remote_output_root="/scratch/user/loci-outputs",
        scheduler="pbspro",
        scheduler_bin_dir="/opt/pbs/bin",
        identity_file=key_path,
    )
    client = RemoteComputeClient(profile, SubprocessRunner())
    prefix = client._ssh_prefix()
    assert "GlobalKnownHostsFile=NUL" in prefix
    assert "BatchMode=yes" in prefix
    assert "StrictHostKeyChecking=yes" in prefix

    # Offline config evaluation (-G) proves real Win32-OpenSSH parses our alias and pinned options.
    ssh_g = SubprocessRunner().run(
        ["ssh", "-G", "-F", str(ssh_config), *prefix[1:]],
        timeout_seconds=15,
    )
    assert ssh_g.returncode == 0, ssh_g.stderr
    parsed: dict[str, str] = {}
    for line in ssh_g.stdout.splitlines():
        k, sep, v = line.partition(" ")
        if sep:
            parsed[k.lower()] = v.strip()
    assert parsed["hostname"] == "cluster.example.invalid"
    assert parsed["port"] == "2222"
    assert parsed["batchmode"] == "yes"
    assert parsed["stricthostkeychecking"] in {"yes", "true"}
    assert parsed["globalknownhostsfile"].lower() == "nul"
    assert Path(parsed["userknownhostsfile"]).resolve() == known_hosts.resolve()


def test_configured_transport_pins_alias_while_in_use(monkeypatch):
    from contextlib import contextmanager

    from loci_engine import compute_targets_windows

    held = False

    @contextmanager
    def pin():
        nonlocal held
        assert not held
        held = True
        try:
            yield PureWindowsPath(r"C:\QA space\.ssh\config")
        finally:
            held = False

    monkeypatch.setattr(compute_targets_windows, "alias_config", pin)
    for tool in ("ssh", "scp"):
        args = [tool, "-o", "BatchMode=yes", "--", "cluster"]
        with win_transport.configured_command(args) as command:
            assert held
            assert command == [tool, "-F", r"C:\QA space\.ssh\config", *args[1:]]
        assert not held
    for args in (["ssh-keygen", "-F", "host"], ["ssh", "-G", "-F", "none", "--", "host"]):
        with win_transport.configured_command(args) as command:
            assert command == args and not held


def test_identity_option_preserves_literal_percent_and_rejects_env():
    assert (
        win_transport.render_windows_identity_option(r"C:\QA clinic\%h\id_ed25519")
        == 'IdentityFile="C:/QA clinic/%%h/id_ed25519"'
    )
    with pytest.raises(ValueError, match="identity_file"):
        win_transport.render_windows_identity_option(r"C:\${USER}\key")


@pytest.mark.parametrize("difference", [-1, 0, 1])
def test_file_stream_is_binary_and_never_exceeds_manifest(tmp_path, difference):
    block = bytes(range(256))
    target = tmp_path / "Binary 資料"
    expected = len(block) * 8192
    size = expected + difference
    job = _FakeJob()
    with target.open("wb") as sink:

        def copy():
            return win_transport.run_windows_subprocess(
                [
                    sys.executable,
                    "-I",
                    "-B",
                    "-c",
                    f"import sys; sys.stdout.buffer.write((bytes(range(256))*8193)[:{size}])",
                ],
                timeout_seconds=15,
                output_limit=256,
                stdout_file=(sink.fileno(), expected),
                job_factory=lambda: job,
                executable_resolver=lambda p: p,
                include_creationflags=os.name == "nt",
            )

        if difference == 0:
            assert copy() == (0, b"", b"")
        else:
            with pytest.raises(
                OSError if difference < 0 else win_transport.OutputLimitExceededError
            ):
                copy()
    assert job.closed
    assert target.stat().st_size <= expected
    if not difference:
        assert target.read_bytes() == block * 8192


@pytest.mark.parametrize(
    "paths",
    [
        ("data/a", "DATA/b"),
        ("CON.txt",),
        ("foo", "FOO"),
        ("b/a", "b"),
        ("a", "a/b"),
        ("dir./f",),
        ("../a",),
        ("a:b",),
        ("dir/" * 64 + "f",),
    ],
)
def test_file_stream_rejects_windows_name_collisions_before_retrieving(paths):
    entries = [remote_module.OutputEntry(p, "f" * 64, 1, "text/plain") for p in paths]
    with pytest.raises(ValueError):
        win_transport._output_tree(entries)


@pytest.mark.skipif(os.name != "nt", reason="Native staged folder and NTFS publication")
@pytest.mark.parametrize("fault", ["none", "short", "wrong", "interrupt", "race"])
def test_native_bounded_retrieval_publishes_only_complete_output(tmp_path, fault):
    target = tmp_path / "local Windows 結果"
    body = b"binary\0\r\n\xff" * 4096
    digest = hashlib.sha256(body).hexdigest()
    entries = tuple(
        remote_module.OutputEntry(p, digest, len(body), "application/octet-stream")
        for p in ["a/pixels", "b/labels", "a/metadata"]
    )

    def receive(entry, fd):
        actual = body
        if entry == entries[-1]:
            if fault == "short":
                actual = actual[:-1]
            if fault == "wrong":
                actual = b"?" * len(body)
            if fault == "interrupt":
                raise InterruptedError
            if fault == "race":
                target.mkdir()
                (target / "foreign").write_bytes(b"preserve")
        assert os.write(fd, actual) == len(actual)

    if fault == "none":
        paths = win_transport.retrieve_manifest(target, entries, receive)
        assert paths == tuple(target / entry.relative_path for entry in entries)
        assert all(path.read_bytes() == body for path in paths)
    elif fault == "race":
        with pytest.raises(FileExistsError):
            win_transport.retrieve_manifest(target, entries, receive)
        assert list(target.iterdir()) == [target / "foreign"]
        assert (target / "foreign").read_bytes() == b"preserve"
    else:
        with pytest.raises(InterruptedError if fault == "interrupt" else ValueError):
            win_transport.retrieve_manifest(target, entries, receive)
        assert not target.exists()
    assert not list(tmp_path.glob(".loci-retrieve-*"))


@pytest.mark.skipif(os.name != "posix", reason="Runs the Linux host script locally")
def test_remote_control_stream_checks_ownership_and_digest_before_sending(tmp_path):
    content = bytes(range(256)) * 8193
    (tmp_path / "result").write_bytes(content)
    marker = {"schema": "loci.remote-run/v1", "request_key": "x", "request_sha256": "a" * 64}
    (tmp_path / ".loci-owned.json").write_text(json.dumps(marker))

    def request(key, digest):
        return subprocess.run(
            [
                sys.executable,
                "-I",
                "-B",
                "-c",
                remote_module._VERIFY_OUTPUT_SCRIPT,
                str(tmp_path),
                "result",
                digest,
                str(len(content)),
                key,
                "a" * 64,
                "stream",
            ],
            check=False,
            capture_output=True,
            timeout=15,
        )

    digest = hashlib.sha256(content).hexdigest()
    valid = request("x", digest)
    assert valid.returncode == 0 and valid.stdout == content
    for failure in (request("other", digest), request("x", "0" * 64)):
        assert failure.returncode != 0 and failure.stdout == b""


def test_native_child_has_independent_working_directory_and_error_budget(tmp_path):
    job = _FakeJob()
    script = "import sys; open('ran', 'xb').close(); sys.stderr.buffer.write(b'x'*33)"
    with pytest.raises(win_transport.OutputLimitExceededError):
        win_transport.run_windows_subprocess(
            [sys.executable, "-B", "-I", "-c", script],
            output_limit=4096,
            stderr_limit=32,
            cwd=tmp_path,
            job_factory=lambda: job,
            executable_resolver=lambda program: program,
            include_creationflags=os.name == "nt",
        )
    assert job.closed and (tmp_path / "ran").is_file()
