import hashlib
import itertools
import json
import os
import signal
import subprocess
import sys
import time
from contextlib import suppress
from pathlib import Path
from unittest.mock import MagicMock

import numpy as np
import pytest

from loci_engine import tapenade_backend as backend
from loci_engine import tapenade_runtime as runtime


def test_unconfigured_model_is_offline_and_path_free(tmp_path, monkeypatch):
    home = tmp_path / "private-user-path"
    monkeypatch.setenv("LOCI_MODEL_HOME", str(home))
    monkeypatch.setattr(
        backend.subprocess, "Popen", lambda *a, **kw: pytest.fail("launched a runtime")
    )
    status = backend.tapenade_status()
    assert not any(status[n] for n in ("ready", "model_ready", "runtime_ready"))
    assert str(tmp_path) not in json.dumps(status) and not home.exists()
    archive = tmp_path / "wrong.zip"
    archive.write_bytes(b"unrecognized")
    with pytest.raises(ValueError, match="size"):
        backend.install_tapenade_model(archive)
    assert not home.exists()


def test_registration_rejects_unverified_interpreter_without_executing_it(tmp_path, monkeypatch):
    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path / "models"))
    env = tmp_path / "venv"
    if os.name == "nt":
        (env / "python").mkdir(parents=True)
        (env / "site").mkdir()
        (env / "python/python.exe").write_text("not an interpreter")
    else:
        (env / "bin").mkdir(parents=True)
        python = env / "bin/python3.12"
        python.write_text("not an interpreter")
        (env / "bin/python").symlink_to(python)
    monkeypatch.setattr(
        backend.subprocess, "Popen", lambda *a, **kw: pytest.fail("launched a runtime")
    )
    with pytest.raises(
        ValueError, match="reviewed CPython" if os.name == "nt" else "supported|qualified"
    ):
        backend.register_tapenade_runtime(env)
    assert not (tmp_path / "models").exists()


def test_runtime_integrity_includes_changed_code_and_extra_files(tmp_path):
    package = tmp_path / "trusted"
    package.mkdir()
    module = package / "model.py"
    module.write_bytes(b"one")
    original = runtime.tree_digest(tmp_path)
    module.write_bytes(b"two")
    assert runtime.tree_digest(tmp_path) != original
    module.write_bytes(b"one")
    rogue = package / "extra.py"
    rogue.write_bytes(b"x")
    assert runtime.tree_digest(tmp_path) != original
    rogue.unlink()
    from local_links import file_link

    file_link(rogue, module)
    with pytest.raises(ValueError, match="storage"):
        runtime.tree_digest(tmp_path)


@pytest.mark.parametrize("file_sizes", [(24,) * 16, (4 * 1024**2,)])
def test_runtime_hash_is_cancellable_inside_directories_and_large_files(
    tmp_path, monkeypatch, file_sizes
):
    for index, size in enumerate(file_sizes):
        (tmp_path / f"file-{index}").write_bytes(b"x" * size)
    expected = runtime.tree_digest(tmp_path)
    assert runtime.tree_digest(tmp_path, cancel_check=lambda: False) == expected
    ticks = itertools.count()
    monkeypatch.setattr(runtime, "monotonic", lambda: next(ticks))
    checks = itertools.count()
    with pytest.raises(InterruptedError, match="cancelled"):
        runtime.tree_digest(tmp_path, cancel_check=lambda: next(checks) == 3)


@pytest.mark.parametrize(
    "shape,spacing,dtype",
    [
        ((15, 32, 32), (0.7,) * 3, np.uint16),
        ((64, 512, 512), (0.7,) * 3, np.uint16),
        ((20, 40, 40), (0.7, 0.7, 1.0), np.uint16),
        ((20, 40, 40), (0.7,) * 3, np.float64),
    ],
)
def test_grid_rejects_invalid_axis_budget_calibration_and_sample_type(shape, spacing, dtype):
    with pytest.raises(ValueError):
        backend.validate_tapenade_grid(shape, spacing, dtype)


def test_flat_nonfinite_and_pre_cancelled_do_not_launch(tmp_path, monkeypatch):
    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path))
    volume = np.ones((16, 32, 32), np.float32)
    with pytest.raises(ValueError, match="percentiles"):
        backend.run_tapenade(volume, (0.7,) * 3)
    volume[0, 0, 0] = np.nan
    with pytest.raises(ValueError, match="finite"):
        backend.run_tapenade(volume, (0.7,) * 3)
    with pytest.raises(InterruptedError, match="cancelled"):
        backend.run_tapenade(volume, (0.7,) * 3, cancel_check=lambda: True)


def test_cancellation_terminates_child_and_uses_isolated_interpreter(tmp_path, monkeypatch):
    if os.name == "nt":
        import sys

        children = []
        original = backend.subprocess.Popen

        def launch(*args, **kwargs):
            child = original(*args, **kwargs)
            children.append((child, args[0], kwargs))
            return child

        monkeypatch.setattr(backend, "CPU_PROGRAM", "import time; time.sleep(30)")
        monkeypatch.setattr(backend.subprocess, "Popen", launch)
        monkeypatch.setenv("PYTHONPATH", "untrusted-location")
        with pytest.raises(InterruptedError):
            backend._execute(Path(sys.executable), tmp_path, tmp_path, lambda: bool(children))
        [(child, argv, kwargs)] = children
        assert child.poll() is not None
        assert argv[1:6] == ["-X", "utf8", "-I", "-B", "-S"]
        assert "PYTHONPATH" not in kwargs["env"]
        assert not kwargs["shell"] and kwargs["creationflags"] & 0x08000000
        return
    process = MagicMock()
    process.__enter__.return_value = process
    process.poll.return_value = None
    killpg = MagicMock()
    monkeypatch.setattr(os, "killpg", killpg)
    factory = MagicMock(return_value=process)
    monkeypatch.setattr(backend.subprocess, "Popen", factory)
    monkeypatch.setenv("PYTHONPATH", "untrusted-location")
    monkeypatch.setenv("DYLD_INSERT_LIBRARIES", "untrusted-library")
    with pytest.raises(InterruptedError):
        backend._execute(Path("/verified/python"), Path("/verified/site"), tmp_path, lambda: True)
    killpg.assert_called_once_with(process.pid, signal.SIGKILL)
    process.wait.assert_called_once_with(timeout=2)
    args, kwargs = factory.call_args
    assert args[0][:4] == ["/verified/python", "-I", "-B", "-S"]
    assert "PYTHONPATH" not in kwargs["env"] and "DYLD_INSERT_LIBRARIES" not in kwargs["env"]
    assert kwargs["start_new_session"] is True and "shell" not in kwargs


def test_published_volume_with_registered_cpu_runtime(tmp_path, monkeypatch):
    import tifffile

    fixture = os.environ.get("LOCI_TAPENADE_PUBLIC_FIXTURE")
    env = os.environ.get("LOCI_TAPENADE_REFERENCE_VENV")
    if not fixture or not env:
        pytest.skip("Set both opt-in public fixture and verified runtime paths.")
    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path / "models"))
    path = Path(fixture)
    backend.register_tapenade_runtime(env)
    status = backend.install_tapenade_model(path / "stardist_tapenade_model.zip")
    assert status["ready"]
    source = tifffile.imread(path / "fixtures/tapenade-source.ome.tif")
    truth = tifffile.imread(path / "fixtures/tapenade-labels.ome.tif")
    assert (
        hashlib.sha256(truth.astype("<u2").tobytes()).hexdigest()
        == "a2223b516d41b91cd8854f55621f08b971f0bd3ab5996aa8f771f515ef8d14ad"
    )
    labels, meta = backend.run_tapenade(source, (0.7,) * 3)
    assert labels.dtype == np.uint32 and np.array_equal(labels, truth)
    assert len(np.unique(labels[labels > 0])) == 951 and np.count_nonzero(labels) == 1389478
    assert meta["parameters"]["percentile_window"] == [0.0, 713.0]
    assert meta["parameters"]["n_tiles"] == [1, 4, 4]
    assert meta["output_sha256"] == hashlib.sha256(labels.tobytes()).hexdigest()


@pytest.mark.skipif(os.name != "posix", reason="POSIX supervisor signals and pipe closure")
@pytest.mark.parametrize("stop", ["sigterm", "pipe-eof", "before-launch"])
def test_real_native_shutdown_reaps_child_and_removes_signal(tmp_path, stop):
    """Exercise the native supervisor and scratch scopes with a real, lightweight child."""
    scratch = tmp_path / "scratch"
    scratch.mkdir()
    marker = tmp_path / "started"
    script = r"""
import os, sys, time, tempfile
from pathlib import Path
import numpy as np
from loci_engine import tapenade_backend as b
root=Path(sys.argv[1])
tempfile.tempdir=str(root/"scratch")
b._registered=lambda: root
b.validate_runtime_with_identity=lambda *args: (Path(sys.executable),root,b.BASE_SHA256)
b._model_bytes=lambda *args: b"public-fixture"
def put_model(archive, work):
    (work/"test-model").write_bytes(archive)
    if sys.argv[2]=="before-launch":
        (root/"started").write_text("0")
        time.sleep(0.5)
b._materialize_model=put_model
b.CPU_PROGRAM = ("import os,sys,time;from pathlib import Path;"
                 "assert Path('volume.raw').is_file();"
                 "Path(sys.argv[1],'started.tmp').write_text(str(os.getpid()));"
                 "Path(sys.argv[1],'started.tmp').replace(Path(sys.argv[1],'started'));"
                 "time.sleep(120)")
b.run_tapenade(np.arange(16*32*32,dtype=np.uint16).reshape(16,32,32), (0.7,)*3)
"""
    env = dict(os.environ, PYTHONPATH=str(Path(__file__).resolve().parents[1] / "src"))
    child_pid = 0
    with subprocess.Popen(
        [sys.executable, "-c", script, str(tmp_path), stop],
        env=env,
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
    ) as native:
        try:
            deadline = time.monotonic() + 20
            while not marker.exists() and native.poll() is None and time.monotonic() < deadline:
                time.sleep(0.03)
            assert marker.exists(), (
                native.stderr.read() if native.poll() is not None else "Worker did not start"
            )
            child_pid = int(marker.read_text())
            assert any(scratch.glob("loci-tapenade-*/test-model"))
            if stop == "pipe-eof":
                native.stdin.close()
            else:
                native.send_signal(signal.SIGTERM)
            assert native.wait(timeout=10) == (1 if stop == "pipe-eof" else 128 + signal.SIGTERM)
            assert not list(scratch.iterdir())
            if child_pid:
                with pytest.raises(ProcessLookupError):
                    os.kill(child_pid, 0)
                child_pid = 0
        finally:
            if native.poll() is None:
                native.kill()
            if child_pid:
                with suppress(ProcessLookupError):
                    os.killpg(child_pid, signal.SIGKILL)
