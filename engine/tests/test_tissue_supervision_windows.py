"""Offline supervisor and worker protocol checks. No learned model or network."""

import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from loci_engine import remote_compute_windows as transport
from loci_engine import research_process
from loci_engine import research_tissue_integration as integration
from loci_engine.research_jobs import run_job, submit_job
from loci_engine.resource_limits import process_alive

pytest_plugins = ["test_tissue_model_integration"]
windows = pytest.mark.skipif(os.name != "nt", reason="Requires Windows pipes and process handles")


@pytest.mark.parametrize("loss", ["parent", "input", "wait-error"])
def test_windows_lifetime_pins_once_and_unwinds(monkeypatch, loss):
    api = Mock(SYNCHRONIZE=0x100000, WAIT_TIMEOUT=258)
    api.OpenProcess.return_value = 42
    api.WaitForSingleObject.return_value = 258
    monkeypatch.setitem(sys.modules, "_winapi", api)
    monkeypatch.setattr(integration, "os", SimpleNamespace(name="nt", getppid=lambda: 123))
    monkeypatch.setattr(integration, "_windows_input_pipe", lambda: 15)
    previous = signal.getsignal(signal.SIGINT)
    with pytest.raises(SystemExit) as exit_status, integration._native_lifetime() as check:
        check()
        check()
        if loss == "parent":
            api.WaitForSingleObject.return_value = 0
        elif loss == "input":
            api.PeekNamedPipe.side_effect = BrokenPipeError
        else:
            api.WaitForSingleObject.side_effect = OSError
        with pytest.raises(ValueError, match="disconnected"):
            check()
    assert exit_status.value.code == 1
    assert signal.getsignal(signal.SIGINT) == previous
    api.OpenProcess.assert_called_once_with(api.SYNCHRONIZE, False, 123)
    api.WaitForSingleObject.assert_called_with(42, 0)
    api.PeekNamedPipe.assert_called_with(15)
    api.CloseHandle.assert_called_once_with(42)


def test_windows_cli_refuses_publication_when_supervisor_exits(ready, monkeypatch):
    job = submit_job(ready.wb, ready.request, "lost-supervisor", "tissue_model_preview")
    api = Mock(WAIT_TIMEOUT=258)
    api.OpenProcess.return_value = 42
    api.WaitForSingleObject.return_value = 258
    monkeypatch.setitem(sys.modules, "_winapi", api)
    monkeypatch.setattr(integration, "os", SimpleNamespace(name="nt", environ=os.environ))
    ready.wb._tissue_supervisor_pid = 123

    def compute(workbench, request, weights, check):
        check()
        api.WaitForSingleObject.return_value = 0
        check()
        pytest.fail("Publication guard ignored supervisor exit")

    monkeypatch.setattr(integration.tissue, "_compute", compute)
    with pytest.raises(ValueError, match="supervisor exited"):
        run_job(ready.wb, job["id"])
    api.OpenProcess.assert_called_once_with(api.SYNCHRONIZE, False, 123)
    api.CloseHandle.assert_called_once_with(42)
    assert ready.project.job(job["id"])["state"] == "failed"
    assert ready.project.list_results() == []


class Project:
    def __init__(self, root):
        self.root = root
        self.record = {
            "operation": "tissue_model_preview",
            "state": "queued",
            "cancel_requested": False,
            "request": {"task_request": {}},
        }

    def job(self, job_id):
        assert job_id == "fixture"
        return self.record.copy()

    def update_job(self, job_id, *, expected_state, **updates):
        assert self.job(job_id)["state"] == expected_state
        self.record.update(updates)


@pytest.fixture
def project(monkeypatch, tmp_path):
    monkeypatch.setattr(integration, "accepted", lambda *args: {"working_bytes": 2 * 1024**3})
    return Project(tmp_path)


@pytest.mark.parametrize("frozen", [False, True])
def test_windows_worker_command_and_durable_reply(project, monkeypatch, frozen):
    monkeypatch.setattr(sys, "frozen", frozen, raising=False)
    monkeypatch.setattr(sys, "_base_executable", str(project.root / "base.exe"))
    monkeypatch.delenv("__PYVENV_LAUNCHER__", raising=False)
    monkeypatch.setattr(
        integration,
        "os",
        SimpleNamespace(name="nt", getpid=os.getpid, path=os.path, environ=os.environ),
    )

    def run(command, **options):
        if frozen:
            assert command[:3] == [sys.executable, "--cli", "run"]
            assert "__PYVENV_LAUNCHER__" not in options["environ"]
            assert options["cwd"] == Path(sys.executable).parent
        else:
            assert command[:4] == [sys._base_executable, "-m", "loci_engine.research_cli", "run"]
            assert options["environ"]["__PYVENV_LAUNCHER__"] == sys.executable
            assert options["cwd"] == Path(integration.__file__).resolve().parents[1]
        assert options["executable_resolver"](command[0]) == command[0]
        assert command[-2:] == ["--supervisor-pid", str(os.getpid())]
        assert options["timeout_seconds"] == 1200
        assert options["output_limit"] == 9 * 1024**2
        assert options["stderr_limit"] == 8192
        options["transfer_check"]()
        project.record.update(state="succeeded", pid=123)
        reply = project.job("fixture")
        del reply["pid"]
        return 0, json.dumps({"job": reply}).encode(), b""

    monkeypatch.setattr(transport, "run_windows_subprocess", run)
    result = integration._run_disposable(project, "fixture", lambda: None)
    assert result["job"]["state"] == project.record["state"] == "succeeded"
    assert "pid" not in result["job"]


@pytest.mark.parametrize(
    ("case", "message"),
    [
        ("timeout", "wall deadline"),
        ("overflow", "bounded response size"),
        ("cancel", "cancelled"),
        ("mismatch", "does not match"),
    ],
)
def test_windows_failed_child_finalizes_job(project, monkeypatch, case, message):
    monkeypatch.setattr(
        integration,
        "os",
        SimpleNamespace(name="nt", getpid=os.getpid, path=os.path, environ=os.environ),
    )

    def run(command, *, transfer_check, **options):
        project.record.update(state="running")
        if case == "timeout":
            raise subprocess.TimeoutExpired(command, 1200)
        if case == "overflow":
            raise transport.OutputLimitExceededError
        if case == "cancel":
            project.record.update(cancel_requested=True)
            transfer_check()
            pytest.fail("Cancellation ignored")
        return 0, b'{"job":{"state":"succeeded"}}', b""

    monkeypatch.setattr(transport, "run_windows_subprocess", run)
    with pytest.raises(ValueError, match=message):
        integration._run_disposable(project, "fixture", lambda: None)
    assert project.record["state"] == ("cancelled" if case == "cancel" else "failed")
    assert project.record["finished_at"]


@windows
def test_windows_native_parent_exit_is_observed_with_pinned_handle():
    with subprocess.Popen([sys.executable, "-c", "input()"], stdin=subprocess.PIPE) as child:
        try:
            with integration._windows_parent_alive(child.pid) as alive:
                assert alive()
                child.communicate(b"done\n", timeout=5)
                assert child.returncode == 0 and not alive()
        finally:
            if child.poll() is None:
                child.kill()


@windows
def test_windows_native_pipe_disconnect_leaves_binary_protocol_intact(tmp_path):
    marker = tmp_path / "echoed"
    script = """
import sys, time
from pathlib import Path
from loci_engine.research_tissue_integration import _native_lifetime
with _native_lifetime() as check:
    check()
    sys.stdout.buffer.write(sys.stdin.buffer.read(4))
    sys.stdout.buffer.flush()
    Path(sys.argv[1]).touch()
    while True:
        check()
        time.sleep(.02)
"""
    payload = b"\x00\r\n\xff"
    with subprocess.Popen(
        [sys.executable, "-c", script, str(marker)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    ) as child:
        try:
            child.stdin.write(payload)
            child.stdin.flush()
            deadline = time.monotonic() + 10
            while not marker.exists() and child.poll() is None and time.monotonic() < deadline:
                time.sleep(0.02)
            assert marker.exists()
            output, errors = child.communicate(timeout=5)
            assert output == payload and not errors
            assert child.returncode == 1
        finally:
            if child.poll() is None:
                child.kill()


@windows
def test_windows_native_cancel_reaps_worker_tree(project, monkeypatch):
    marker = project.root / "started"
    script = """
import os, subprocess, sys, time
from pathlib import Path
child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
Path(sys.argv[1]).write_text(f"{os.getpid()} {child.pid}")
time.sleep(30)
"""
    monkeypatch.setattr(
        research_process,
        "research_command",
        lambda args: [sys.executable, "-c", script, str(marker)],
    )
    deadline = time.monotonic() + 10
    pids = []

    def check():
        assert time.monotonic() < deadline, "Fixture did not reach cancellable state"
        if marker.exists() and marker.stat().st_size:
            pids.extend(map(int, marker.read_text().split()))
            assert len(pids) == 2 and all(map(process_alive, pids))
            project.record.update(state="running", cancel_requested=True)

    with pytest.raises(ValueError, match="cancelled"):
        integration._run_disposable(project, "fixture", check)
    assert project.record["state"] == "cancelled"
    deadline = time.monotonic() + 3
    while any(map(process_alive, pids)) and time.monotonic() < deadline:
        time.sleep(0.02)
    assert not any(map(process_alive, pids))
