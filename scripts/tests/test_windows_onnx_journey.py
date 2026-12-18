from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path
from typing import Any

import numpy as np
import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
MODULE_PATH = REPO_ROOT / "desktop" / "tests" / "windows_onnx_journey.py"
PS1_PATH = REPO_ROOT / "desktop" / "tests" / "windows-installed-journey.ps1"
WORKFLOW_PATH = REPO_ROOT / ".github" / "workflows" / "engine-ci.yml"


def _load_journey_module() -> Any:
    spec = importlib.util.spec_from_file_location("windows_onnx_journey", MODULE_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


journey = _load_journey_module()


def test_pinned_fixture_and_oracle_are_deterministic_and_nontrivial(tmp_path: Path) -> None:
    pkg_a = journey.write_onnx_package(tmp_path / "pkg a")
    pkg_b = journey.write_onnx_package(tmp_path / "pkg b")
    assert pkg_a == pkg_b

    channels_a, sha_a = journey.write_synthetic_ome_tiff(tmp_path / "dir a" / "sample.ome.tif")
    channels_b, sha_b = journey.write_synthetic_ome_tiff(tmp_path / "dir b" / "sample.ome.tif")
    assert sha_a == sha_b
    assert np.array_equal(channels_a, channels_b)
    assert channels_a.shape == (2, 28, 36)

    oracle = journey.compute_independent_oracle(channels_a)
    assert len(oracle["rows"]) == 2
    assert [row["voxel_count"] for row in oracle["rows"]] == [33, 50]
    # Single-pixel bright impulse must be suppressed below threshold by the 3x3 Conv.
    assert float(channels_a[0][journey.PROBE_IMPULSE_YX]) == 1.0
    assert oracle["impulse_probability"] == pytest.approx(15.0 / 64.0, abs=0.0)
    assert int(oracle["labels"][journey.PROBE_IMPULSE_YX]) == 0
    # Sub-threshold decoy block stays background.
    assert oracle["decoy_probability"] == pytest.approx(5.0 / 16.0, abs=0.0)
    assert int(oracle["labels"][journey.PROBE_DECOY_YX]) == 0
    # Raw channel 1 sums differ clearly from channel 0 and depend on Y/X coordinates.
    assert oracle["rows"][0]["intensity"]["source_channel_1"]["sum"] == pytest.approx(529.5)
    assert oracle["rows"][1]["intensity"]["source_channel_1"]["sum"] == pytest.approx(1231.5)


def test_isolated_worker_env_strips_python_and_dev_paths_on_windows(tmp_path: Path) -> None:
    qa_root = tmp_path / "qa root with spaces"
    polluted = {
        "SystemRoot": r"C:\Windows",
        "Path": (
            r"C:\Python312;C:\repo\engine\.venv\Scripts;"
            r"C:\Windows\System32;C:\Program Files\nodejs"
        ),
        "PYTHONPATH": r"C:\repo\engine\src",
        "PYTHONHOME": r"C:\Python312",
        "VIRTUAL_ENV": r"C:\repo\engine\.venv",
        "UV_PYTHON": "3.12",
        "AppData": r"C:\Users\dev\AppData\Roaming",
        "LOCALAPPDATA": r"C:\Users\dev\AppData\Local",
        "USERPROFILE": r"C:\Users\dev",
        "HOME": r"C:\Users\dev",
        "UV_PROJECT_ENVIRONMENT": r"C:\repo\engine\.venv",
        "CONDA_PREFIX": r"C:\Miniconda3",
        "TEMP": r"C:\Users\dev\AppData\Local\Temp",
        "LOCI_MODEL_HOME": r"C:\Users\dev\.loci\models",
    }
    frozen_env = journey.build_isolated_worker_env(
        qa_root, is_frozen=True, base_env=polluted, platform_name="nt"
    )
    for forbidden in (
        "PYTHONPATH",
        "PYTHONHOME",
        "VIRTUAL_ENV",
        "UV_PYTHON",
        "UV_PROJECT_ENVIRONMENT",
        "CONDA_PREFIX",
    ):
        assert forbidden not in frozen_env
    assert "Path" not in frozen_env
    assert "AppData" not in frozen_env
    assert frozen_env["USERPROFILE"] == frozen_env["HOME"] == str(qa_root / "home")
    assert frozen_env["APPDATA"] == str(qa_root / "home" / "Roaming")
    assert frozen_env["LOCALAPPDATA"] == str(qa_root / "home" / "Local")
    assert all(Path(frozen_env[name]).is_dir() for name in ("APPDATA", "LOCALAPPDATA"))
    assert frozen_env["PATH"] == r"C:\Windows\System32;C:\Windows;C:\Windows\System32\Wbem"
    assert frozen_env["ORT_DISABLE_TELEMETRY"] == "1"
    assert frozen_env["PYTHONDONTWRITEBYTECODE"] == "1"
    assert frozen_env["TEMP"] == str(qa_root / "temp dir")
    assert frozen_env["TMP"] == str(qa_root / "temp dir")
    assert frozen_env["XDG_CACHE_HOME"] == str(qa_root / "cache dir")
    assert frozen_env["LOCI_MODEL_HOME"] == str(qa_root / "model home")
    assert frozen_env["CELLPOSE_LOCAL_MODELS_PATH"] == str(qa_root / "model home")

    source_env = journey.build_isolated_worker_env(
        qa_root, is_frozen=False, base_env=polluted, platform_name="posix"
    )
    assert source_env["PYTHONPATH"] == polluted["PYTHONPATH"]
    assert "VIRTUAL_ENV" not in source_env
    assert "PYTHONHOME" not in source_env


def test_run_journey_enforces_worker_hash_and_absent_qa_root(tmp_path: Path) -> None:
    installed_dir = tmp_path / "installed"
    installed_dir.mkdir()
    fake_worker = installed_dir / "loci-engine.exe"
    fake_worker.write_bytes(b"not-a-real-worker")
    qa_root = tmp_path / "qa root"
    receipt = tmp_path / "receipt.json"

    with pytest.raises(RuntimeError, match="outside the installed worker directory"):
        journey.run_journey(
            worker_executable=fake_worker,
            source_python=None,
            qa_root=installed_dir / "inside qa",
            receipt_path=receipt,
        )

    with pytest.raises(RuntimeError, match="SHA-256 differs"):
        journey.run_journey(
            worker_executable=fake_worker,
            source_python=None,
            qa_root=qa_root,
            receipt_path=receipt,
            expected_worker_sha256="0" * 64,
        )
    assert not qa_root.exists()

    qa_root.mkdir()
    with pytest.raises(RuntimeError, match="absent directory"):
        journey.run_journey(
            worker_executable=fake_worker,
            source_python=None,
            qa_root=qa_root,
            receipt_path=receipt,
        )


def test_windows_journey_script_and_ci_stanza_wire_installed_onnx_check() -> None:
    ps1 = PS1_PATH.read_text(encoding="utf-8")
    assert "../engine/.venv/Scripts/python.exe" in ps1
    assert "tests/windows_onnx_journey.py" in ps1
    assert "resources\\loci-engine\\loci-engine.exe" in ps1
    assert '--worker", $InstalledWorker' in ps1
    assert '--qa-root", $OnnxRoot' in ps1
    assert '--receipt", $OnnxReceipt' in ps1
    assert '--expected-worker-sha256", $ExpectedWorkerSha' in ps1
    assert 'Join-Path $Root "onnx cpu qa"' in ps1
    assert 'Join-Path $Root "model home"' in ps1
    assert "$env:LOCI_MODEL_HOME = $ModelHome" in ps1
    assert "$Receipt.onnx_passed = $true" in ps1
    assert "[switch]$RunCoreRegressions" in ps1
    assert '"--app=$($Owned.version)"' in ps1
    assert ps1.index("$Receipt.onnx_passed = $true") < ps1.index("run-core-regressions.mjs")
    assert ps1.index("$Receipt.core_passed = $true") < ps1.index(
        "Invoke-Installer $Current.updater_path"
    )

    workflow = WORKFLOW_PATH.read_text(encoding="utf-8")
    assert "${{ runner.temp }}/loci-installed-qa/onnx-journey.json" in workflow


def test_end_to_end_onnx_journey_on_source_engine_with_spaces_and_tamper_detection(
    tmp_path: Path,
) -> None:
    outer = tmp_path / "windows qa with spaces"
    qa_root = outer / "onnx cpu qa"
    receipt_path = outer / "onnx-journey.json"

    receipt = journey.run_journey(
        worker_executable=None,
        source_python=Path(sys.executable),
        qa_root=qa_root,
        receipt_path=receipt_path,
    )
    assert receipt["status"] == "passed"
    assert receipt["stage"] == "complete"
    assert receipt["mode"] == "source-python"
    assert receipt["runtime"]["backend"] == "onnxruntime"
    assert receipt["runtime"]["requested_providers"] == ["CPUExecutionProvider"]
    assert receipt["runtime"]["session_providers"] == ["CPUExecutionProvider"]
    assert receipt["runtime"]["tile_count"] == 20
    assert receipt["export_verification"]["compared_probability_pixels"] == 28 * 36
    assert receipt["export_verification"]["compared_label_pixels"] == 28 * 36
    assert receipt["export_verification"]["csv_rows"] == 2
    assert receipt["cold_readback"]["probes"] == {
        "object_1": 1,
        "object_2": 2,
        "decoy_block": 0,
        "suppressed_impulse": 0,
    }
    assert receipt["offline_readback"]["model_availability_state"] == "reimport-required"
    assert receipt["offline_readback"]["revision_hash"] == receipt["cold_readback"]["revision_hash"]
    assert receipt["offline_readback"]["probes"] == receipt["cold_readback"]["probes"]
    assert receipt["negative_checks"] == {
        "tampered_setup_import": "_Refusal",
        "tampered_cli_import": "ModelPackageError",
        "wrong_expected_package_sha256": "ValueError",
        "scale_mismatch": "ValueError",
        "wrong_preview_sha256": "ValueError",
        "unreviewed_export": "ValueError",
        "weightless_model_preview": "ValueError",
    }
    assert json.loads(receipt_path.read_text(encoding="utf-8")) == receipt

    # Prove the independent export verifier fails closed on a single mutated label pixel.
    export_dir = qa_root / "reviewed export parent" / "reviewed-export"
    labels_path = export_dir / "labels.npy"
    labels = np.load(labels_path, allow_pickle=False)
    mutated = labels.copy()
    mutated[0, 0] = 99
    np.save(labels_path, mutated, allow_pickle=False)
    manifest_path = export_dir / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    for member in manifest["files"]:
        if member["name"] == "labels.npy":
            member["sha256"] = journey.sha256_file(labels_path)
            member["size_bytes"] = labels_path.stat().st_size
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

    channels = journey.build_synthetic_channels()
    oracle = journey.compute_independent_oracle(channels)
    record = json.loads((export_dir / "result.json").read_text(encoding="utf-8"))
    with pytest.raises(RuntimeError, match="labels.npy disagrees"):
        journey.verify_export_bundle(
            export_dir,
            oracle=oracle,
            source_sha256=receipt["source_sha256"],
            package_info=receipt["package"],
            expected_result_id=receipt["cold_readback"]["result_id"],
            expected_revision_hash=receipt["cold_readback"]["revision_hash"],
            expected_preview_sha256=record["result"]["provenance"]["model_preview"]["sha256"],
        )
