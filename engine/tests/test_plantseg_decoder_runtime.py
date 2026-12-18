import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

from loci_engine import plantseg_decoder_runtime as runtime
from loci_engine import plantseg_provision as setup
from loci_engine import runtime_provision_assets as assets


def test_published_wheels_worker_and_total_cost():
    raw, release = setup.installer.manifest()
    if os.name == "nt":
        assert (raw, release) == runtime.runtime_windows.manifest("plantseg")
        assert len(release[2:]) == 48
        assert sum(item.size for item in release) == setup.plan()["download_bytes"] == 203843515
    else:
        assert hashlib.sha256(raw).hexdigest() == runtime.LOCK_SHA256
        assert release[:2] == [assets.UV, assets.PYTHON]
        assert len(release[2:]) == 47
        assert sum(item.size for item in release) == setup.plan()["download_bytes"] == 171476687
    assert all(item.url.startswith("https://files.pythonhosted.org/") for item in release[2:])
    names = [item.name for item in release[2:]]
    platform = "win_amd64" if os.name == "nt" else "macosx_11_0_arm64"
    assert f"bioimage_cpp-0.10.0-cp312-cp312-{platform}.whl" in names
    assert "python_elf-0.9.3-py3-none-any.whl" in names
    assert not any(name.startswith(("torch-", "tensorflow-", "nifty-", "vigra-")) for name in names)
    assert hashlib.sha256(runtime._worker_source().encode()).hexdigest() == runtime.WORKER_SHA256


def test_unsupported_platform_and_early_cancel(tmp_path, monkeypatch):
    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path))
    monkeypatch.setattr(assets, "_open", lambda _: pytest.fail("unexpected network"))
    monkeypatch.setattr(runtime, "supported", lambda: False)
    assert not runtime.status()["ready"] and not setup.plan()["platform_supported"]
    with pytest.raises(ValueError, match="Apple silicon"):
        setup.provision("a" * 32)
    monkeypatch.setattr(runtime, "supported", lambda: True)
    assert setup.cancel("a" * 32)["cancel_requested"]
    with pytest.raises(InterruptedError):
        setup.provision("a" * 32)
    assert setup.progress("a" * 32)["state"] == "cancelled"
    assert not runtime.status()["ready"]


@pytest.mark.skipif(os.name != "posix", reason="worker runtime uses nofollow and POSIX signals")
def test_offline_register_validates_before_publish_and_detects_drift(tmp_path, monkeypatch):
    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path / "models"))
    monkeypatch.setattr(runtime, "supported", lambda: True)
    fake = tmp_path / "env"
    (fake / "bin").mkdir(parents=True)
    (fake / "bin/python").write_text("this interpreter must never be executed")
    with pytest.raises(ValueError, match="environment"):
        runtime.register_runtime(fake)
    assert not runtime._store().exists()
    with pytest.raises(ValueError, match="absolute"):
        runtime.register_runtime("relative")
    with monkeypatch.context() as mock:
        mock.setattr(runtime, "validate_runtime", lambda path, check=None: None)
        assert runtime.register_runtime(fake)["ready"]
        assert runtime._registered() == fake
    assert not runtime.status()["ready"]
    record = runtime._store() / "runtime.json"
    record.write_text(json.dumps({"runtime": runtime.SITE_SHA256, "directory": "../env"}))
    with pytest.raises(ValueError, match="registration"):
        runtime._registered()
    record.unlink()
    record.symlink_to(tmp_path / "absent")
    assert not runtime.status()["ready"]


def test_live_cancellation_stops_only_the_owned_decoder(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime, "_worker_source", lambda: "import time; time.sleep(30)")
    children = []
    popen = subprocess.Popen

    def start(*args, **kwargs):
        p = popen(*args, **kwargs)
        children.append(p)
        return p

    def cancel_after_spawn():
        if children:
            raise InterruptedError("cancelled while partitioning")

    monkeypatch.setattr(runtime.subprocess, "Popen", start)
    with pytest.raises(InterruptedError):
        runtime._execute(
            Path(sys.executable), tmp_path, tmp_path, np.zeros((2, 3, 4), "<f4"), cancel_after_spawn
        )
    assert len(children) == 1 and children[0].poll() is not None
    assert not (tmp_path / "partition.u32").exists()


def test_refuses_truncated_or_missing_isolated_partition(tmp_path, monkeypatch):
    monkeypatch.setattr(
        runtime, "_worker_source", lambda: "open('partition.u32', 'xb').write(b'x')"
    )
    with pytest.raises(ValueError):
        runtime._execute(
            Path(sys.executable), tmp_path, tmp_path, np.zeros((2, 3, 4), "<f4"), lambda: None
        )


def test_worker_source_drift_fails_before_start(tmp_path, monkeypatch):
    (tmp_path / "plantseg_decoder_worker.py").write_text("raise RuntimeError('unexpected')")
    monkeypatch.setattr(runtime, "files", lambda _: tmp_path)
    with pytest.raises(ValueError, match="reviewed identity"):
        runtime._worker_source()


def test_portable_decoder_identity_requires_exact_reviewed_hashes(monkeypatch):
    monkeypatch.setattr(
        runtime, "_registered", lambda: pytest.fail("must not inspect this machine")
    )
    for base in runtime.trusted.APPROVED_BASES:
        record = runtime._distribution_identity(base)
        runtime.validate_runtime_distribution(record)
        for key in record:
            with pytest.raises(ValueError, match="identity"):
                runtime.validate_runtime_distribution({**record, key: "unverified"})
        with pytest.raises(ValueError, match="identity"):
            runtime.validate_runtime_distribution({**record, "path": "/tmp"})
