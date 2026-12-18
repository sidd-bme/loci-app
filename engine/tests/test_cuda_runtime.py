"""Windows GPU control checks. No model, CUDA driver or network required."""

from __future__ import annotations

import hashlib
import io
import json
import subprocess
import sys
import zipfile
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

from loci_engine import cellpose_backend as backend
from loci_engine import (
    cuda_payload,
    cuda_runtime,
    cuda_worker,
    remote_compute_windows,
    runtime_windows,
)
from loci_engine.models import CellposeSettings
from loci_engine.research_rpc import dispatch_research
from loci_engine.training_files import save_json
from loci_engine.training_tensors import write_tensors


def info():
    return {
        "torch": "2.13.0+cu130",
        "cuda": "13.0",
        "cudnn": 92000,
        "python": "3.12.13",
        "device": "NVIDIA GeForce RTX 4070 Laptop GPU",
        "capability": [8, 9],
        "cuda_tiles": 4,
        "available_bytes": 6 << 30,
        "total_bytes": 8 << 30,
        "peak_allocated_bytes": 2 << 30,
        "peak_reserved_bytes": 3 << 30,
    }


def test_program_is_self_contained_and_rejects_changed_archive(tmp_path):
    data = cuda_payload.sources()
    assert data == cuda_payload.sources()
    with zipfile.ZipFile(io.BytesIO(data)) as payload:
        assert set(payload.namelist()) == {f"loci_engine/{m}.py" for m in cuda_payload.MODULES}
        assert "loci_engine/research_rpc.py" not in payload.namelist()
    build = tmp_path / "frozen"
    subprocess.run([sys.executable, "-I", "-B", cuda_payload.__file__, build], check=True)
    import runpy

    assert runpy.run_path(str(build / "_loci_cuda_payload.py"))["PROGRAM"] == data
    path = tmp_path / "β zipped program.zip"
    path.write_bytes(data)
    site = tmp_path / "verified site"
    site.mkdir()
    (site / "torch.py").write_text(
        '__version__="2.13.0+cu130"\n'
        'class version: cuda="13.0"\n'
        "class cuda:\n"
        "    def is_available(): return True\n"
        "    def get_device_capability(): return (8,9)\n"
    )
    arguments = [
        sys.executable,
        "-I",
        "-B",
        "-S",
        "-X",
        "utf8",
        "-c",
        cuda_runtime._BOOT,
        site,
        path,
        hashlib.sha256(data).hexdigest(),
        "arbitrary",
    ]
    for message in (b"Unsupported GPU operation", b"GPU program changed"):
        run = subprocess.run(arguments, cwd=tmp_path, capture_output=True, timeout=10)
        assert run.returncode and message in run.stderr, run.stderr
        path.write_bytes(data + b"untrusted")


def test_program_can_import_fixed_training_entrypoints(tmp_path):
    site = Path(np.__file__).parents[1]
    archive = tmp_path / "engine.zip"
    archive.write_bytes(cuda_payload.sources())
    command = """import sys
sys.path.extend(sys.argv[1:])
from loci_engine import training_driver, training_fit, training_pixels
import importlib.util
if importlib.util.find_spec("torch"):
    from loci_engine import training_network
from loci_engine import cuda_worker, cellpose_backend, training_cpsam_data
assert all('.zip' in mod.__file__ for mod in [cuda_worker,training_fit,training_driver])
"""
    subprocess.run(
        [sys.executable, "-I", "-B", "-S", "-c", command, archive, site],
        check=True,
        cwd=tmp_path,
        timeout=25,
    )


@pytest.mark.parametrize(
    "key,value",
    [
        ("available_bytes", 1024),
        ("total_bytes", 0),
        ("cuda_tiles", False),
        ("cuda_tiles", 0),
        ("torch", "2.13.0+cpu"),
        ("cuda", "13.1"),
        ("cudnn", None),
        ("capability", [7, 4]),
        ("capability", [True, 5]),
        ("python", "3.12.14"),
        ("peak_allocated_bytes", 4 << 30),
        ("peak_reserved_bytes", 10 << 30),
        ("device", "/private/device"),
        ("path", "extra"),
    ],
)
def test_invalid_execution_receipt_rejected(key, value):
    with pytest.raises(ValueError, match="could not be verified"):
        cuda_runtime._receipt({**info(), key: value}, 3 << 30, 256**2)


def test_setup_status_and_plan_are_local_no_torch_or_install(monkeypatch, tmp_path):
    monkeypatch.setattr(runtime_windows, "supported", lambda: True)
    monkeypatch.setattr(cuda_runtime, "_driver", lambda: True)
    monkeypatch.setattr(cuda_runtime, "_default_model_home", lambda: tmp_path)
    monkeypatch.setattr(runtime_windows, "store", lambda p, create: p)
    monkeypatch.setattr(backend, "_import_runtime", lambda: pytest.fail("No Torch probe"))
    monkeypatch.setattr(cuda_runtime, "validate_runtime", lambda *a: pytest.fail("No install"))
    status = dispatch_research("research_cuda_status", {})
    assert status == {
        "model_id": "windows-cuda-13",
        "platform_supported": True,
        "runtime_ready": False,
        "driver_supported": True,
        "site_sha256": cuda_runtime.SITE_SHA256,
    }
    plan = dispatch_research("research_cuda_provision_plan", {})
    assert plan["download_bytes"] == 2_281_907_144
    assert plan["required_free_bytes"] == 12 * 1024**3
    assert plan["platform_supported"] and plan["model_id"] == status["model_id"]
    for method in (
        "status",
        "provision",
        "provision_plan",
        "provision_cancel",
        "provision_progress",
    ):
        with pytest.raises(ValueError):
            dispatch_research("research_cuda_" + method, {"directory": "arbitrary"})
    assert not list(tmp_path.iterdir())


def test_only_managed_exact_environment_is_advertised(monkeypatch, tmp_path):
    monkeypatch.setattr(runtime_windows, "supported", lambda: True)
    monkeypatch.setattr(cuda_runtime, "_store", lambda: tmp_path)
    monkeypatch.setattr(cuda_runtime, "_driver", lambda: True)
    expected = tmp_path / "build-abcdef01" / "env"
    monkeypatch.setattr(runtime_windows, "present", lambda path: path == expected)
    path = tmp_path / "runtime.json"
    for folder in (tmp_path / "env", "build-abcdef01/env", tmp_path / "other" / "env", expected):
        path.write_text(json.dumps({"directory": str(folder), "runtime": cuda_runtime.SITE_SHA256}))
        assert cuda_runtime.available() is (folder == expected)
    path.write_text(json.dumps({"directory": str(expected), "runtime": "f" * 64}))
    assert not cuda_runtime.available()
    path.write_text(" " * 8193)
    assert not cuda_runtime.available()


def test_unregistered_worker_never_executes_or_accepts_external_script(monkeypatch):
    monkeypatch.setattr(cuda_runtime, "supported", lambda: True)
    monkeypatch.setattr(cuda_runtime, "_registered", lambda: Path("registered"))
    monkeypatch.setattr(cuda_runtime, "sources", lambda: pytest.fail("must verify before staging"))

    def reject(*args):
        raise ValueError("wrong digest")

    monkeypatch.setattr(cuda_runtime, "validate_runtime", reject)
    for mode in ("training", "cellpose", "arbitrary"):
        with pytest.raises(ValueError), cuda_runtime.worker(mode):
            pytest.fail("program launched")


def test_approval_and_cancellation_are_checked_before_launch(monkeypatch):
    monkeypatch.setattr(cuda_runtime, "supported", lambda: True)
    monkeypatch.setattr(cuda_runtime, "_registered", lambda: Path("registered"))

    def cancel():
        raise InterruptedError("stop")

    with pytest.raises(InterruptedError, match="stop"), cuda_runtime.worker("training", cancel):
        pytest.fail("cancelled worker launched")


def test_bounded_gpu_request_end_to_end_and_rejection(monkeypatch, tmp_path):
    spec = backend.resolve_cellpose_model_spec("cellpose-sam-v2")

    @contextmanager
    def pretend(mode, check):
        assert mode == "cellpose"
        yield ["verified.exe"], {}, tmp_path

    monkeypatch.setattr(cuda_runtime, "worker", pretend)
    monkeypatch.setattr(backend, "_installed_cellpose_version", lambda: "4.2.1.1")
    monkeypatch.setattr(backend, "_import_runtime", lambda: ("model", None))
    y, x = np.mgrid[:56, :34]
    pixels = np.repeat((x + y).astype(np.float32)[..., None], 3, axis=2)
    labels = (x > 5).astype(np.int32)
    settings = CellposeSettings(device="cuda")

    def predict(_torch, models, profile, request, prepared, scale):
        assert profile == spec and models == "model"
        assert settings == request and scale == 1
        np.testing.assert_array_equal(pixels, prepared)
        return labels, info()

    monkeypatch.setattr(cuda_worker, "_predict", predict)

    def execute(cmd, **kwargs):
        assert cmd[0] == "verified.exe" and kwargs["cwd"] == tmp_path
        cuda_worker._cellpose(None, tmp_path, cmd[1])
        return 0, b"", b""

    monkeypatch.setattr(remote_compute_windows, "run_windows_subprocess", execute)
    actual, budget, receipt = cuda_runtime.cellpose(pixels, settings, spec, 1.0, 3 << 30)
    np.testing.assert_array_equal(labels, actual)
    assert budget["observations"][0]["available_bytes"] == 6 << 30
    assert receipt["runtime_files_sha256"] == cuda_runtime.SITE_SHA256
    assert receipt["cuda_tiles"] == 4
    with pytest.raises(ValueError, match="do not match"):
        cuda_runtime._result(tmp_path, "0" * 64, spec.sha256, labels.shape, 3 << 30)
    with (tmp_path / "labels.safetensors").open("ab") as stream:
        stream.write(b"bad")
    with pytest.raises(ValueError):
        cuda_runtime._result(tmp_path, "0" * 64, spec.sha256, labels.shape, 3 << 30)


@pytest.mark.parametrize(
    "failure", ["wrong dtype", "wrong dimensions", "negative", "wrong weights"]
)
def test_output_grid_bound_to_request(tmp_path, failure):
    labels = np.ones((12, 12), np.int32)
    if failure == "wrong dtype":
        labels = labels.astype("float32")
    elif failure == "wrong dimensions":
        labels = labels[1:]
    elif failure == "negative":
        labels[0, 0] = -1
    output = write_tensors(
        tmp_path / "labels.safetensors",
        {"labels": labels},
        metadata={"request": "a" * 64, "weights": "b" * 64},
    )
    save_json(tmp_path / "result.json", {"runtime": info(), "labels": output})
    with pytest.raises(ValueError, match="do not match"):
        cuda_runtime._result(
            tmp_path, "a" * 64, ("c" if failure == "wrong weights" else "b") * 64, (12, 12), 3 << 30
        )


def test_windows_cuda_selected_always_requires_attested_gpu(monkeypatch):
    monkeypatch.setattr(backend, "sys", SimpleNamespace(platform="win32"))
    monkeypatch.setattr(backend, "get_cellpose_status", lambda *_: SimpleNamespace(ready=True))
    monkeypatch.setattr(
        backend, "_import_runtime", lambda: pytest.fail("CPU fallback not requested")
    )
    monkeypatch.setattr("loci_engine.compute_resources.available_host_memory", lambda: 16 << 30)

    def gpu(pixels, settings, spec, scale, required, check):
        assert settings.device == "cuda" and spec.artifact_id == "cpsam_v2"
        assert pixels.shape == (64, 80, 3)
        labels = np.zeros(pixels.shape[:2], dtype=np.int32)
        labels[10:14, 12:20] = 1
        return labels, *cuda_runtime._receipt(info(), required, labels.size)

    monkeypatch.setattr(cuda_runtime, "cellpose", gpu)
    image = np.arange(64 * 80, dtype=np.uint16).reshape(64, 80)
    result = backend.segment_cellpose(image, CellposeSettings(device="cuda"), "cellpose-sam-v2")
    assert result.runtime["use_bfloat16"] is False
    assert result.runtime["windows_cuda"]["torch"] == cuda_worker.TORCH_VERSION
    assert result.runtime["resolved_device"] == "cuda" and result.runtime["fallback_reason"] is None
    assert result.output.count == 1

    def fail(*args):
        raise MemoryError("VRAM")

    monkeypatch.setattr(cuda_runtime, "cellpose", fail)
    with pytest.raises(MemoryError, match="VRAM"):
        backend.segment_cellpose(image, CellposeSettings(device="cuda"))
