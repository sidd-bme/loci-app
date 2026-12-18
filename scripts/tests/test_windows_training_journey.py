"""Boundary checks for the opt-in frozen study journey. No ML runtime is started."""

import json
import sys
from pathlib import Path

import pytest


@pytest.fixture
def journey(monkeypatch):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[2] / "desktop" / "tests"))
    import windows_training_journey

    return windows_training_journey


def test_windows_device_pins_and_no_fallback(journey):
    def check(request, runtime, peak):
        journey.verify_device(request, runtime, peak, platform="win32")

    base = dict(platform="win32", machine="AMD64", deterministic=True, threads=1, python="3.12.13")
    cpu = dict(
        **base,
        device="cpu",
        torch="2.13.0+cpu",
        cuda=None,
        accelerator=None,
        cudnn=None,
        cuda_work_space=None,
    )
    gpu = dict(
        **base,
        device="cuda",
        torch="2.13.0+cu130",
        cuda="13.0",
        accelerator="NVIDIA QA",
        cudnn=91000,
        cuda_work_space=":4096:8",
    )
    check("cpu", cpu, None)
    check("cuda", gpu, 4096)
    for request, runtime, peak in [
        ("cuda", cpu, None),
        ("cpu", gpu, 4096),
        ("cpu", cpu, 4096),
        ("cuda", gpu, None),
        ("cuda", gpu, 0),
        ("cuda", dict(gpu, torch="2.13.0+cpu"), 4096),
        ("cuda", dict(gpu, machine="ARM64"), 4096),
    ]:
        with pytest.raises(RuntimeError):
            check(request, runtime, peak)


def test_refuses_implicit_runtime_and_wrong_binary_before_writing(journey, tmp_path):
    root = tmp_path / "cold"
    args = ["--qa-root", str(root), "--source-python", sys.executable]
    with pytest.raises(RuntimeError, match="cuda-model-home"):
        journey.main([*args, "--device", "cuda"])
    with pytest.raises(RuntimeError, match="cuda-model-home"):
        journey.main([*args, "--device", "cpu", "--cuda-model-home", str(tmp_path)])
    with pytest.raises(RuntimeError, match="provisioned"):
        journey.main([*args, "--device", "cuda", "--cuda-model-home", str(tmp_path / "absent")])
    binary = tmp_path / "installed" / "loci-engine.exe"
    binary.parent.mkdir()
    binary.write_bytes(b"wrong executable")
    with pytest.raises(RuntimeError, match="SHA-256"):
        journey.main(
            [
                "--qa-root",
                str(root),
                "--worker",
                str(binary),
                "--device",
                "cpu",
                "--expected-worker-sha256",
                "0" * 64,
            ]
        )
    assert not root.exists()


def test_unavailable_cuda_fails_offline_without_profile_or_study_writes(
    journey, tmp_path, monkeypatch
):
    root = tmp_path.resolve() / "cold study"
    home = tmp_path.resolve() / "QA" / "user-data" / "models"
    marker = home / "cuda-provision-v1" / "runtime.json"
    marker.parent.mkdir(parents=True)
    marker.write_bytes(b"{}")
    monkeypatch.setenv("LOCI_MODEL_HOME", "unrelated")
    monkeypatch.setenv("LOCI_SETUP_MODEL_CHILD", "1")
    methods = []

    def rpc(self, method, params):
        methods.append(method)
        assert "LOCI_SETUP_MODEL_CHILD" not in self.env
        assert Path(self.env["USERPROFILE"]).is_relative_to(root)
        if method == "health":
            assert Path(self.env["LOCI_MODEL_HOME"]) == root / "model home"
            return {"status": "ready", "engine_version": "fixture"}
        assert method == "research_cuda_status"
        assert Path(self.env["LOCI_MODEL_HOME"]) == home
        return dict(
            model_id="windows-cuda-13",
            platform_supported=True,
            driver_supported=True,
            runtime_ready=False,
        )

    monkeypatch.setattr(journey.WorkerRunner, "rpc", rpc)
    with pytest.raises(RuntimeError, match="Preinstall"):
        journey.main(
            [
                "--source-python",
                sys.executable,
                "--device",
                "cuda",
                "--cuda-model-home",
                str(home),
                "--qa-root",
                str(root),
            ]
        )
    evidence = json.loads((root / "receipt.json").read_bytes())
    assert evidence["status"] == "failed" and evidence["stage"] == "CUDA preflight"
    assert methods == ["health", "research_cuda_status"]
    assert marker.read_bytes() == b"{}"
    assert not (root / "fit.loci-study").exists()
