"""Offline checks for owned agent CLI workers and their Windows job handles."""

import os
import subprocess
import sys
import tempfile
import time
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock

import pytest

from loci_engine import agent_remote as remote
from loci_engine import remote_compute_windows as transport
from loci_engine.research_mcp import JobSupervisor


@pytest.fixture
def windows(monkeypatch):
    system = SimpleNamespace(name="nt", environ={}, path=os.path, read=Mock(return_value=b""))
    monkeypatch.setattr(remote, "os", system)
    monkeypatch.setattr(
        remote, "sys", SimpleNamespace(executable="venv.exe", _base_executable="python.exe")
    )
    job = Mock()
    monkeypatch.setattr(transport, "WindowsProcessJob", lambda: job)
    process = Mock(stdin=MagicMock(), poll=Mock(return_value=None))
    spawn = Mock(return_value=process)
    monkeypatch.setattr(
        remote,
        "subprocess",
        SimpleNamespace(Popen=spawn, PIPE=subprocess.PIPE, DEVNULL=subprocess.DEVNULL),
    )
    return spawn, process, job


def test_vision_child_limits_numeric_threads_before_import_without_changing_parent(windows):
    spawn, _, _ = windows
    limits = ("OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS", "OMP_NUM_THREADS")
    remote.os.environ.update(dict.fromkeys(limits, "22"))
    with tempfile.TemporaryFile() as output:
        remote.start_owned_child(["venv.exe", "--cli", "vision-render"], vision_output=output)
    child = spawn.call_args.kwargs["env"]
    assert all(child[name] == "1" for name in limits)
    assert all(remote.os.environ[name] == "22" for name in limits)


@pytest.mark.parametrize("failure", ["spawn", "assign", "write"])
def test_failed_launch_closes_job_without_releasing_unassigned_child(windows, failure):
    spawn, process, job = windows
    step = {"spawn": spawn, "assign": job.assign, "write": process.stdin.write}[failure]
    step.side_effect = OSError(failure)
    with pytest.raises(OSError, match=failure):
        remote.start_owned_child(["venv.exe", "-m", "loci_engine.research_cli", "agent-remote"])
    job.close.assert_called_once_with()
    if failure != "spawn":
        process.kill.assert_called_once_with()
        process.wait.assert_called_once_with()
    if failure != "write":
        process.stdin.write.assert_not_called()


def test_remote_gate_and_lost_parent(windows):
    spawn, process, job = windows
    job.assign.side_effect = lambda child: child.stdin.write.assert_not_called()
    child, handle = remote.start_owned_child(
        ["venv.exe", "-m", "loci_engine.research_cli", "agent-remote"]
    )
    assert handle is job and child is process
    job.assign.assert_called_once_with(process)
    options = spawn.call_args.kwargs
    assert options["creationflags"] & transport.CREATE_NO_WINDOW
    assert options["executable"] == "python.exe"
    assert options["env"]["__PYVENV_LAUNCHER__"] == "venv.exe"
    assert options["stdin"] == subprocess.PIPE and options["close_fds"]
    process.stdin.write.assert_called_once_with(b"1")
    remote.terminate_owned_tree(child, handle)
    job.close.assert_called_once_with()
    remote.os.environ.update(options["env"])
    with pytest.raises(PermissionError, match="supervisor"):
        remote.execute_child(None, "key", "retrieve", "id")
    remote.os.read.assert_called_once_with(0, 1)


def test_monitor_start_failure_reaps_remote_job(windows, tmp_path, monkeypatch):
    from test_agent_remote import KEY, fixture

    _, process, job = windows
    agent, wb, *_ = fixture(tmp_path, monkeypatch)
    thread = Mock()
    thread.return_value.start.side_effect = RuntimeError("cannot start monitor")
    monkeypatch.setattr(remote, "threading", SimpleNamespace(Thread=thread))
    with pytest.raises(RuntimeError, match="cannot start monitor"):
        agent.remote_supervisor.start(wb, {"key": KEY}, "retrieve")
    job.close.assert_called_once_with()
    process.wait.assert_called_once_with()
    assert not agent.remote_supervisor._children
    wb.close()


def test_vision_revocation_closes_job_after_assignment(windows):
    spawn, process, job = windows
    policy = Mock(
        remote_grants={},
        concurrency=1,
        cpu_seconds=30,
        file_identity=(1,),
        project_directory_identity=(2,),
        export_root_identity=None,
    )
    policy.recheck.side_effect = PermissionError("revoked")
    supervisor = JobSupervisor(policy)
    workbench = Mock()
    workbench.project.list_jobs.return_value = []
    job.assign.side_effect = lambda child: child.stdin.write.assert_not_called()
    with pytest.raises(PermissionError, match="revoked"):
        supervisor.vision(workbench, {}, "study_results")
    assert spawn.call_args.kwargs["creationflags"] & transport.CREATE_NO_WINDOW
    job.assign.assert_called_once_with(process)
    process.stdin.write.assert_called_once_with(b"{}")
    job.close.assert_called_once_with()
    process.wait.assert_called_once_with(timeout=5)
    assert supervisor._preview_count == 0


@pytest.mark.skipif(os.name != "nt", reason="Requires Windows Job Objects")
@pytest.mark.parametrize("operation", ["cancel-transfer", "finish-vision"])
def test_native_owned_tree_reaps_descendant(tmp_path, operation):
    import _winapi

    script = """
import os, subprocess, sys, time
from pathlib import Path
from loci_engine.resource_limits import apply_process_limits
transfer = sys.argv[1] == "cancel-transfer"
if transfer:
    assert os.environ.pop("_LOCI_REMOTE_JOB_PIPE") == "1" and os.read(0, 1) == b"1"
else:
    assert sys.stdin.buffer.read() == b"{}"
apply_process_limits(30, 512 << 20)
child = subprocess.Popen([sys._base_executable, "-c", "import time; time.sleep(30)"],
                         creationflags=subprocess.CREATE_NO_WINDOW)
marker = Path(sys.argv[2])
pending = marker.with_suffix(".tmp")
pending.write_text(f"{os.getpid()} {child.pid}")
pending.replace(marker)
if transfer:
    time.sleep(30)
"""
    marker = tmp_path / "ready"
    command = [sys.executable, "-c", script, operation, str(marker)]
    vision = operation == "finish-vision"
    handle = None
    try:
        with tempfile.TemporaryFile() as output:
            process, job = remote.start_owned_child(
                command, vision_output=output if vision else None
            )
            try:
                if vision:
                    with process.stdin:
                        process.stdin.write(b"{}")
                    assert process.wait(timeout=10) == 0
                else:
                    deadline = time.monotonic() + 10
                    while not marker.exists() and time.monotonic() < deadline:
                        assert process.poll() is None
                        time.sleep(0.05)
                pid, descendant = map(int, marker.read_text().split())
                assert pid == process.pid
                handle = _winapi.OpenProcess(_winapi.SYNCHRONIZE, False, descendant)
                assert _winapi.WaitForSingleObject(handle, 0) == _winapi.WAIT_TIMEOUT
            finally:
                remote.terminate_owned_tree(process, job)
                process.wait(timeout=5)
        assert _winapi.WaitForSingleObject(handle, 5000) == 0
    finally:
        if handle is not None:
            _winapi.CloseHandle(handle)
