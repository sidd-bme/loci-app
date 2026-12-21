import hashlib
import io
import json
import os
import signal
import zipfile
from pathlib import Path
from unittest.mock import MagicMock

import numpy as np
import pytest

from loci_engine import stardist2d_backend as backend
from loci_engine import tapenade_runtime as runtime


def test_unconfigured_model_is_offline_and_path_free(tmp_path, monkeypatch):
    home = tmp_path / "private-user-path"
    monkeypatch.setenv("LOCI_MODEL_HOME", str(home))
    monkeypatch.setattr(
        backend.subprocess, "Popen", lambda *a, **kw: pytest.fail("launched a runtime")
    )
    status = backend.stardist2d_status()
    assert not any(status[n] for n in ("ready", "model_ready", "runtime_ready", "runtime_shared"))
    assert str(tmp_path) not in json.dumps(status) and not home.exists()
    archive = tmp_path / "wrong.zip"
    archive.write_bytes(b"unrecognized")
    with pytest.raises(ValueError, match="size"):
        backend.install_stardist2d_model(archive)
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
        backend.register_stardist2d_runtime(env)
    assert not (tmp_path / "models").exists()


@pytest.mark.parametrize("model", [backend.VERSATILE, backend.DSB2018])
def test_reuses_shared_tapenade_runtime_registration_read_only(tmp_path, monkeypatch, model):
    home = tmp_path / "models"
    monkeypatch.setenv("LOCI_MODEL_HOME", str(home))
    env = tmp_path / "shared-venv"
    executable = env / ("python/python.exe" if os.name == "nt" else "bin/python")
    executable.parent.mkdir(parents=True)
    executable.write_bytes(b"placeholder")
    tapenade_store = home / "tapenade-zenodo-14748083"
    tapenade_store.mkdir(parents=True)
    (tapenade_store / "runtime.json").write_text(
        json.dumps(
            {
                "runtime": runtime.runtime_windows.local_site("stardist", runtime.SITE_SHA256),
                "directory": str(env),
            }
        )
    )
    status = backend.stardist2d_status(model.model_id)
    assert status["runtime_ready"] is True
    assert status["runtime_shared"] is True
    assert status["model_ready"] is False
    assert status["ready"] is False
    assert not (home / model.model_id).exists()


def test_verify_archive_members_rejects_unexpected_files():
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("config.json", b"{}")
        zf.writestr("thresholds.json", b"{}")
        zf.writestr("weights_best.h5", b"data")
        zf.writestr("extra.py", b"bad")
    with pytest.raises(ValueError, match="archive contents"):
        backend._verify_archive_members(buf.getvalue())


@pytest.mark.parametrize(
    "shape,dtype",
    [
        ((31, 64), np.uint8),
        ((64, 31), np.uint16),
        ((4097, 64), np.uint16),
        ((2049, 2049), np.uint8),
        ((16, 64, 64), np.uint16),
        ((64, 64), np.int16),
        ((64, 64), np.float64),
    ],
)
def test_grid_rejects_invalid_axis_budget_and_sample_type(shape, dtype):
    with pytest.raises(ValueError):
        backend.validate_stardist2d_grid(shape, dtype)


@pytest.mark.parametrize(
    "prob,nms",
    [
        (0.0, 0.3),
        (1.0, 0.3),
        (-0.1, 0.3),
        (0.5, 0.0),
        (0.5, 1.0),
        (float("nan"), 0.3),
        (True, 0.3),
        ("0.5", 0.3),
    ],
)
def test_thresholds_reject_invalid_values(prob, nms):
    with pytest.raises(ValueError):
        backend.validate_stardist2d_thresholds(prob, nms)


def test_tiles_computation_is_deterministic():
    assert backend.compute_tiles_yx((512, 640)) == [1, 1]
    assert backend.compute_tiles_yx((1024, 1024)) == [1, 1]
    assert backend.compute_tiles_yx((1025, 1024)) == [2, 1]
    assert backend.compute_tiles_yx((2048, 2048)) == [2, 2]


def test_flat_nonfinite_and_pre_cancelled_do_not_launch(tmp_path, monkeypatch):
    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path))
    plane = np.ones((64, 64), np.float32)
    with pytest.raises(ValueError, match="percentiles"):
        backend.run_stardist2d(plane)
    plane[0, 0] = np.nan
    with pytest.raises(ValueError, match="finite"):
        backend.run_stardist2d(plane)
    with pytest.raises(InterruptedError, match="cancelled"):
        backend.run_stardist2d(plane, cancel_check=lambda: True)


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


def test_published_example_with_registered_cpu_runtime(tmp_path, monkeypatch):
    from PIL import Image

    archive = os.environ.get("LOCI_STARDIST2D_ARCHIVE")
    env = os.environ.get("LOCI_STARDIST2D_REFERENCE_VENV")
    if not archive or not env:
        pytest.skip("Set both opt-in StarDist 2D archive and verified runtime paths.")
    example = (
        Path(__file__).resolve().parents[2]
        / "desktop/src/renderer/model-zoo/examples/stardist-2d-versatile-fluo"
    )
    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path / "models"))
    backend.register_stardist2d_runtime(env)
    status = backend.install_stardist2d_model(archive)
    assert status["ready"] is True
    source = np.asarray(Image.open(example / "source.png"))
    truth = np.asarray(Image.open(example / "prediction.png"))
    labels, receipt = backend.run_stardist2d(source)
    assert labels.dtype == np.uint32
    assert labels.shape == source.shape == (512, 640)
    assert np.array_equal(labels, truth)
    assert int(labels.max()) == 48
    assert int(np.count_nonzero(labels)) == 46_727
    assert (
        hashlib.sha256(np.ascontiguousarray(labels, dtype="<u2").tobytes()).hexdigest()
        == "095e57e18165187dacee4bc99fdb26330bbe43309809f6a4a9e56cdfc54c21b9"
    )
    assert receipt["model_id"] == backend.MODEL_ID
    assert receipt["parameters"]["n_tiles"] == [1, 1]
    assert receipt["parameters"]["percentile_window"] == [3.0, 57.0]


def test_model_specific_status_and_shared_registration(tmp_path, monkeypatch):
    from loci_engine.research_rpc import dispatch_research

    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path / "models"))
    legacy = dispatch_research("research_stardist2d_status", {})
    assert legacy == dispatch_research(
        "research_stardist2d_status", {"model_id": "stardist-2d-versatile-fluo"}
    )
    assert legacy["archive_sha256"] == backend.ARCHIVE_SHA256
    selected = {"model_id": "stardist-2d-paper-dsb2018"}
    status = dispatch_research("research_stardist2d_status", selected)
    assert status == {
        **legacy,
        **selected,
        "model_version": "2D_paper_dsb2018 · stardist-models v0.1",
        "archive_name": "python_2D_paper_dsb2018.zip",
        "archive_size_bytes": 5_231_396,
        "archive_sha256": "4c11cf68512341d9e8ce3d1278c64ceb8ac400582739f85fcab079a2e82840d2",
        "default_prob_thresh": 0.4178193636640508,
        "default_nms_thresh": 0.5,
    }
    with pytest.raises(ValueError, match="unknown"):
        dispatch_research("research_stardist2d_register", {**selected, "path": str(tmp_path)})
    for method in ("status", "install"):
        with pytest.raises(ValueError, match="unknown"):
            dispatch_research(
                "research_stardist2d_" + method,
                {
                    **selected,
                    "path": "example.zip",
                    "archive_sha256": "b" * 64,
                },
            )


def test_dsb_publisher_zip_install_and_worker_input(tmp_path, monkeypatch):
    """Exercise verified ZIP and CPU worker handoff without executing a model."""
    from loci_engine.research_rpc import dispatch_research

    archive = os.environ.get("LOCI_STARDIST2D_DSB2018_ARCHIVE")
    if not archive:
        pytest.skip("Set the opt-in StarDist 2D DSB2018 publisher ZIP path.")
    home = tmp_path / "models"
    monkeypatch.setenv("LOCI_MODEL_HOME", str(home))
    with pytest.raises(ValueError, match="size"):
        backend.install_stardist2d_model(archive)
    selected = {"model_id": "stardist-2d-paper-dsb2018"}
    status = dispatch_research("research_stardist2d_install", {**selected, "path": archive})
    assert status["model_ready"] and not backend.stardist2d_status()["model_ready"]
    assert not (home / backend.MODEL_ID).exists()
    installed = home / selected["model_id"] / "python_2D_paper_dsb2018.zip"
    assert installed.read_bytes() == Path(archive).read_bytes()
    with pytest.raises(ValueError, match="archive contents"):
        backend._verify_archive_members(installed.read_bytes(), backend.VERSATILE)

    plane = np.arange(32 * 48, dtype=np.uint16).reshape(32, 48)

    def inspect_worker(python, site, work, check):
        check()
        folder = work / "stardist_2d"
        assert sorted(p.name for p in folder.iterdir()) == [
            "config.json",
            "thresholds.json",
            "weights_last.h5",
        ]
        thresholds = json.loads((folder / "thresholds.json").read_text())
        params = json.loads((work / "input.json").read_text())
        assert params["prob_thresh"] == thresholds["prob"]
        assert params["nms_thresh"] == thresholds["nms"]
        assert (work / "plane.raw").read_bytes() == plane.tobytes()
        np.zeros_like(plane, dtype="<u4").tofile(work / "labels.raw")
        (work / "normalization.json").write_text(
            json.dumps(np.percentile(plane, [1, 99.8]).tolist())
        )

    monkeypatch.setattr(backend, "_registered", lambda: (tmp_path, "stardist2d"))
    monkeypatch.setattr(
        backend,
        "validate_runtime_with_identity",
        lambda *_: (tmp_path, tmp_path, runtime.BASE_SHA256),
    )
    monkeypatch.setattr(backend, "_execute", inspect_worker)
    _, receipt = backend.run_stardist2d(plane, **selected)
    assert receipt["model_id"] == selected["model_id"]
    assert receipt["archive_sha256"] == status["archive_sha256"]
    assert (
        receipt["weights_sha256"]
        == "784816ab04540be9d5069bea3de1183e1843c1a4a91abbec0b373e31f037fd39"
    )
    installed.write_bytes(bytes(status["archive_size_bytes"]))
    assert not backend.stardist2d_status(**selected)["model_ready"]
    with pytest.raises(ValueError, match="exact StarDist"):
        backend.run_stardist2d(plane, **selected)
