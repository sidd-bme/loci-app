"""Local training supervision, without a CUDA installation or model downloads."""

import os
import stat
import subprocess
import sys
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock

import pytest

from loci_engine import remote_compute_windows as transport
from loci_engine import runtime_windows
from loci_engine import training_driver as driver
from loci_engine.training_files import directory, load_json, save_json

SHA = "a" * 64
TOKEN = "b" * 32
windows = pytest.mark.skipif(os.name != "nt", reason="Requires native Windows process handles")


@pytest.fixture
def root(tmp_path):
    path = tmp_path.resolve() / "local fit µ"
    if os.name == "nt":
        from loci_engine.windows_files import managed_directory

        with managed_directory(path, create=True):
            pass
    else:
        path.mkdir()
    directory(path, "output", create=True)
    return path


def launch(root, device="cpu", *, check=lambda: None, progress=lambda item: None):
    return driver.launch(
        root, SHA, TOKEN, device=device, resume=True, check=check, on_progress=progress
    )


@pytest.fixture
def supervised(monkeypatch):
    # Leave os.name alone in pathlib, the real training file helpers and pytest.
    system = SimpleNamespace(name="nt", getpid=os.getpid, path=os.path, environ=os.environ)
    monkeypatch.setattr(driver, "os", system)
    proc = MagicMock(returncode=0)
    proc.poll.side_effect = lambda: proc.returncode
    job = Mock()
    monkeypatch.setattr(transport, "WindowsProcessJob", Mock(return_value=job))
    cpu = Mock(return_value=proc)
    external = Mock(return_value=proc)
    monkeypatch.setattr(driver, "subprocess", SimpleNamespace(**{**vars(subprocess), "Popen": cpu}))
    monkeypatch.setattr(runtime_windows, "_spawn_external", external)
    monkeypatch.setitem(sys.modules, "loci_engine.cuda_runtime", None)
    return SimpleNamespace(proc=proc, job=job, cpu=cpu, external=external)


def complete(root):
    output = root / "output"
    driver.TrainingProgress(output, SHA)(
        dict(
            stage="finished",
            epoch=1,
            epochs=1,
            examples=1,
            total=1,
            checkpoint_epoch=1,
            best_epoch=None,
            peak_rss_bytes=None,
            peak_cuda_bytes=None,
            loss=None,
            batch_seconds=None,
            elapsed_seconds=1,
            last=None,
        )
    )
    save_json(output / "complete.json", {"result": "fixture"})


@pytest.mark.parametrize("frozen", [False, True])
def test_windows_cpu_owns_direct_child(root, supervised, monkeypatch, frozen):
    base = str(root.parent / "base.exe")
    monkeypatch.setattr(sys, "frozen", frozen, raising=False)
    monkeypatch.setattr(sys, "_base_executable", base)
    monkeypatch.setenv("__PYVENV_LAUNCHER__", "unexpected")
    monkeypatch.setenv("PYTHONPATH", str(root))
    complete(root)
    progress = []
    assert launch(root, progress=progress.append) == {"result": "fixture"}
    assert [item["stage"] for item in progress] == ["finished"]
    supervised.external.assert_not_called()
    (command,), options = supervised.cpu.call_args
    assert command[-5:] == [str(root), SHA, "resume", TOKEN, str(os.getpid())]
    assert options["executable"] == command[0]
    assert options["creationflags"] & transport.CREATE_NO_WINDOW
    assert options["close_fds"] and options["stdin"] == subprocess.PIPE
    assert "PYTHONPATH" not in options["env"]
    if frozen:
        assert command[:-5] == [sys.executable, "--fit-training-v1"]
        assert options["cwd"] == Path(sys.executable).parent
        assert "__PYVENV_LAUNCHER__" not in options["env"]
    else:
        assert command[:-5] == [base, "-B", "-m", "loci_engine.training_driver"]
        assert options["cwd"] == Path(driver.__file__).resolve().parents[1]
        assert options["env"]["__PYVENV_LAUNCHER__"] == sys.executable
    supervised.job.assign.assert_called_once_with(supervised.proc)
    supervised.proc.stdin.write.assert_called_once_with(b"1")
    supervised.job.close.assert_called_once_with()


@pytest.mark.parametrize("case", ["success", "unavailable", "cancel", "device-error"])
def test_cuda_uses_only_verified_worker_for_whole_attempt(root, supervised, monkeypatch, case):
    prefix = [str(root.parent / "verified.exe"), "-I", "fixed-program", "training"]
    env = {"CUBLAS_WORKSPACE_CONFIG": ":4096:8"}
    cwd = root.parent
    check = Mock()
    monkeypatch.setattr(sys, "frozen", True, raising=False)

    @contextmanager
    def worker(program, guard):
        assert program == "training" and guard is check
        if case == "unavailable":
            raise ValueError("CUDA unavailable")
        if case == "cancel":
            check.side_effect = InterruptedError()
        try:
            yield prefix, env, cwd
        finally:
            if case != "cancel":
                supervised.job.close.assert_called_once_with()

    monkeypatch.setitem(sys.modules, "loci_engine.cuda_runtime", SimpleNamespace(worker=worker))
    if case == "success":
        complete(root)
        assert launch(root, "cuda", check=check) == {"result": "fixture"}
    elif case == "device-error":

        def fail(*args, **kwargs):
            save_json(root / f"error-{TOKEN}.json", {"code": "device"})
            supervised.proc.returncode = 1
            return supervised.proc

        supervised.external.side_effect = fail
        with pytest.raises(ValueError, match="CUDA is unavailable"):
            launch(root, "cuda", check=check)
    else:
        with pytest.raises(InterruptedError if case == "cancel" else ValueError):
            launch(root, "cuda", check=check)
        supervised.external.assert_not_called()
    supervised.cpu.assert_not_called()
    if case in {"success", "device-error"}:
        (command,), options = supervised.external.call_args
        assert command == [*prefix, str(root), SHA, "resume", TOKEN, str(os.getpid())]
        assert options["env"] == env and options["cwd"] == cwd
        assert options["creationflags"] & transport.CREATE_NO_WINDOW
        supervised.job.assign.assert_called_once_with(supervised.proc)


def test_unknown_device_never_launches(root, supervised):
    with pytest.raises(ValueError, match="device"):
        launch(root, "auto")
    supervised.cpu.assert_not_called()
    supervised.external.assert_not_called()


@pytest.mark.parametrize("case", ["assign", "cancel", "cooperative"])
def test_failed_assignment_or_cancel_reaps_tree(root, supervised, case):
    job, proc = supervised.job, supervised.proc
    proc.returncode = None
    stop = root / f"stop-{TOKEN}"

    def check():
        if job.assign.called:
            raise InterruptedError("cancelled")

    def wait(timeout=None):
        if timeout is not None:
            assert timeout == 5 and load_json(stop) == {"cancel": True}
            if case != "cooperative":
                raise subprocess.TimeoutExpired("fixture", timeout)
        proc.returncode = 1
        return 1

    proc.wait.side_effect = wait
    if case == "assign":
        job.assign.side_effect = OSError("assignment failed")
    with pytest.raises(OSError, match="assignment failed" if case == "assign" else "cancelled"):
        launch(root, check=check)
    if case == "assign":
        proc.stdin.write.assert_not_called()
        proc.wait.assert_called_once_with()
    if case == "cooperative":
        job.terminate.assert_not_called()
        proc.kill.assert_not_called()
    else:
        job.terminate.assert_called_once_with()
        proc.kill.assert_called_once_with()
    job.close.assert_called_once_with()
    assert not stop.exists()


@pytest.mark.parametrize("loss", ["parent", "wait-error", "no-job", "wrong-pid"])
def test_child_requires_its_live_supervisor(root, monkeypatch, loss):
    directory(root, "inputs", create=True)
    api = Mock(SYNCHRONIZE=0x100000, WAIT_TIMEOUT=258)
    api.OpenProcess.return_value = 42
    api.WaitForSingleObject.return_value = api.WAIT_TIMEOUT
    monkeypatch.setitem(sys.modules, "_winapi", api)
    system = SimpleNamespace(
        name="nt",
        getppid=lambda: 456 if loss == "wrong-pid" else 123,
        fstat=lambda fd: SimpleNamespace(st_mode=stat.S_IFIFO),
        read=lambda fd, count: b"" if loss == "no-job" else b"1",
    )
    monkeypatch.setattr(driver, "os", system)

    def fit(*args, check, **kwargs):
        check()
        if loss == "wait-error":
            api.WaitForSingleObject.side_effect = OSError
        else:
            api.WaitForSingleObject.return_value = 0
        check()
        pytest.fail("continued after losing the parent")

    monkeypatch.setitem(sys.modules, "loci_engine.training_fit", SimpleNamespace(fit=fit))
    args = [str(root), SHA, "start", TOKEN, "123"]
    if loss in {"wrong-pid", "no-job"}:
        with pytest.raises(ValueError, match="supervisor"):
            driver.child(args)
        if loss == "wrong-pid":
            api.OpenProcess.assert_not_called()
            return
    else:
        assert driver.child(args) == 1
        assert load_json(root / f"error-{TOKEN}.json") == {"code": "cancelled"}
        api.WaitForSingleObject.assert_called_with(42, 0)
    api.OpenProcess.assert_called_once_with(api.SYNCHRONIZE, False, 123)
    api.CloseHandle.assert_called_once_with(42)


def test_source_cpu_child_commits_one_epoch(root):
    from test_training_fit import tiny_plan

    from loci_engine.training_config import digest

    plan = tiny_plan(root / "inputs", epochs=1, validation=False, patches_per_field=1)
    progress = []
    result = driver.launch(
        root,
        digest(plan),
        TOKEN,
        device="cpu",
        resume=False,
        check=lambda: None,
        on_progress=progress.append,
    )
    assert result["runtime"]["device"] == "cpu"
    assert result["plan_sha256"] == digest(plan)
    assert result["steps"] == 1
    assert progress[-1]["stage"] == "finished"
    assert progress[-1]["checkpoint_epoch"] == 1


@windows
def test_native_cpu_source_reaches_plan_validation(root):
    # A redirected PID fails before the child can write this typed failure.
    save_json(directory(root, "inputs", create=True) / "plan.json", {"invalid": True})
    with pytest.raises(ValueError, match="Training failed"):
        launch(root)
    assert load_json(root / f"error-{TOKEN}.json") == {"code": "failed"}
    assert (root / "output" / "training.lock").exists()
    assert not (root / "output" / "complete.json").exists()


@windows
def test_native_job_reaps_descendant_after_direct_child_exits(root):
    import _winapi

    prefix, env, cwd = driver._local_command()
    script = """
import os, subprocess, sys
from pathlib import Path
assert os.read(0, 1) == b"1"
child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
Path(sys.argv[1]).write_text(str(child.pid))
"""
    marker = root / "descendant"
    handle = None
    try:
        with driver._process(
            [prefix[0], "-c", script], [str(marker)], env, cwd, subprocess.Popen, root / "stop"
        ) as proc:
            assert proc.wait(timeout=10) == 0
            handle = _winapi.OpenProcess(_winapi.SYNCHRONIZE, False, int(marker.read_text()))
            assert _winapi.WaitForSingleObject(handle, 0) == _winapi.WAIT_TIMEOUT
        assert _winapi.WaitForSingleObject(handle, 5000) == 0
    finally:
        if handle is not None:
            _winapi.CloseHandle(handle)
