"""Native preview, immutable measured/predicted voxels and original checkpoint install."""

import hashlib
import os
from copy import deepcopy

import numpy as np
import pytest
import tifffile
from local_links import file_link

from loci_engine import embryo_boundary as model
from loci_engine import embryo_workbench as embryo
from loci_engine.pinned_checkpoint import PinnedCheckpoint
from loci_engine.research_jobs import cancel_job, run_job, submit_job
from loci_engine.research_project import ResearchProject
from loci_engine.research_result_extensions import validator
from loci_engine.workbench import Workbench


def test_pinned_installer_read_only_status_identity_and_atomic_cancel(tmp_path, monkeypatch):
    home = tmp_path / "managed"
    monkeypatch.setenv("LOCI_MODEL_HOME", str(home))
    payload = b"verified artifact" * 100
    checkpoint = PinnedCheckpoint(
        "fixture", "weights.bin", len(payload), hashlib.sha256(payload).hexdigest()
    )
    source = tmp_path / "selected.bin"
    source.write_bytes(payload)
    assert not checkpoint.ready() and not home.exists()
    link = tmp_path / "symlink"
    file_link(link, source)
    with pytest.raises(ValueError):
        checkpoint.install(link)
    assert not checkpoint.ready()
    link.unlink()
    cancelled = False

    def progress(count, total):
        nonlocal cancelled
        cancelled = count == total

    with pytest.raises(InterruptedError):
        checkpoint.install(source, progress=progress, cancel_check=lambda: cancelled)
    assert list((home / "fixture").iterdir()) == []
    checkpoint.install(source)
    checkpoint.install(source)
    assert checkpoint.ready() and checkpoint.read() == payload
    managed = home / "fixture" / "weights.bin"
    before = managed.stat()
    managed.write_bytes(payload[:-1] + b"?")
    if os.name == "nt":
        os.utime(managed, ns=(before.st_atime_ns, before.st_mtime_ns))
    assert not checkpoint.ready()
    with pytest.raises(ValueError, match="exact published"):
        checkpoint.read()
    checkpoint.install(source)
    assert checkpoint.ready() and checkpoint.read() == payload
    managed.unlink()
    kind = file_link(managed, source)
    with pytest.raises(ValueError, match="regular file"):
        checkpoint.install(source)
    assert managed.is_symlink() if kind == "symlink" else managed.samefile(source)
    assert source.read_bytes() == payload


@pytest.fixture
def scene(tmp_path):
    series = np.arange(34 * 132 * 134, dtype=np.uint16).reshape((34, 132, 134))
    path = tmp_path / "embryo.ome.tif"
    with tifffile.TiffWriter(path, ome=True) as writer:
        writer.write(
            np.zeros((4, 32, 32), dtype="uint16"),
            metadata={"axes": "ZYX"},
            photometric="minisblack",
        )
        writer.write(
            series,
            metadata={
                "axes": "ZYX",
                "PhysicalSizeX": 0.4,
                "PhysicalSizeXUnit": "µm",
                "PhysicalSizeY": 0.3,
                "PhysicalSizeYUnit": "µm",
                "PhysicalSizeZ": 1.5,
                "PhysicalSizeZUnit": "µm",
            },
            photometric="minisblack",
        )
    w = Workbench(ResearchProject.create(tmp_path / "study", "Embryo"))
    source = w.import_native(str(path), series=1)
    selection = dict(t=0, c=0, z=1, z_stop=33, y=3, x=5, width=128, height=128, level=0)
    request = dict(
        source_id=source["id"],
        source_sha256=source["sha256"],
        series=1,
        selection=selection,
        embryo_membrane_confirmed=True,
    )
    yield w, request, series[1:33, 3:131, 5:133]
    w.close()


def numerical_stub(raw, check):
    check()
    return raw.astype(np.float32) / 65535.0, {
        "versions": dict(model.REQUIRED_RUNTIME_VERSIONS),
        "torch_git_version": model.EXPECTED_TORCH_GIT_VERSION,
        "device": "cpu",
        "intra_op_threads": 1,
        "deterministic_algorithms": True,
        "autocast": False,
        "python_version": "3.12.1",
        "platform": "test",
        "machine": "test",
        "torch_build_configuration_sha256": "a" * 64,
    }


@pytest.mark.parametrize("suffix", ["", "+cpu"])
def test_calibrated_crop_preview_and_offline_retained_layers(scene, monkeypatch, suffix):
    w, req, expected = scene

    def predict(raw, check):
        image, runtime = numerical_stub(raw, check)
        runtime["versions"].update(torch="2.13.0" + suffix, torchvision="0.28.0" + suffix)
        return image, runtime

    monkeypatch.setattr(model, "predict", predict)
    preview = submit_job(w, req, "preview", embryo.PREVIEW)
    run_job(w, preview["id"])
    assert w.project.job(preview["id"])["result_ids"] == []
    cached = w.execute("task_preview_get", {"job_id": preview["id"]})["preview"]["output"]
    assert cached["image"].startswith("data:image/png;base64,") and cached["raw_image"].startswith(
        "data:image/png;base64,"
    )
    assert cached["adopted"] is False and cached["selection"] == req["selection"]
    saved = submit_job(w, req, "prediction", embryo.PREDICT)
    result = run_job(w, saved["id"])["result"]
    monkeypatch.setattr(embryo.cpu_torch, "local_pair", lambda: pytest.fail("probed local wheels"))
    reopened = ResearchProject(w.project.root)
    record = reopened.result(result["id"])
    assert record["provenance"]["embryo_boundary"]["runtime_torch"] == "2.13.0" + suffix
    bad = deepcopy(record)
    bad["provenance"]["embryo_boundary"]["runtime_torch"] = "2.13.0" if suffix else "2.13.0+cpu"
    with pytest.raises(ValueError, match="runtime identity"):
        embryo.validate_record(bad)
    assert result["geometry"]["unit"] == "um"
    np.testing.assert_allclose(np.array(result["geometry"]["affine"])[:3, 3], [2.0, 0.9, 1.5])
    assert result["embryo_boundary"]["model_spacing_um_zyx"] == [1.0, 0.2, 0.2]
    assert record["provenance"]["embryo_boundary"] == cached["embryo_boundary"]
    assert (
        record["provenance"]["measurements"] == record["provenance"]["measurement_channels"] == []
    )
    arrays = {key: reopened.load_array(descriptor) for key, descriptor in record["arrays"].items()}
    np.testing.assert_array_equal(arrays["raw"], expected)
    np.testing.assert_array_equal(arrays["image"], expected.astype(np.float32) / 65535.0)
    assert arrays["raw"].dtype == np.uint16 and arrays["image"].dtype == np.float32
    for field, measured in (("raw", True), ("image", False)):
        view = w.result_view(
            {
                "result_id": result["id"],
                "revision_hash": result["revision_hash"],
                "field": field,
                "index": 16,
            }
        )
        assert view["index"] == 16 and view["native_z_index"] == 17 and view["measured"] is measured
        assert view["image"] == cached["raw_image" if measured else "image"]
    with pytest.raises(ValueError, match="revision changed"):
        w.result_view({"result_id": result["id"], "revision_hash": "a" * 64, "field": "raw"})
    bad = deepcopy(record)
    bad["provenance"]["intensity_layers"]["image"]["measured"] = True
    with pytest.raises(ValueError):
        embryo.validate_record(bad)
    bad = deepcopy(record)
    bad["provenance"]["embryo_boundary"]["sample"]["source_shape_zyx"][0] += 1
    with pytest.raises(ValueError):
        embryo.validate_source(bad, w.project.source(req["source_id"]))
    with pytest.raises(ValueError):
        embryo.validate_arrays(record, {**arrays, "image": np.zeros(model.SHAPE, dtype=np.float32)})
    bad = deepcopy(record)
    bad["kind"] = "controlled-method"
    with pytest.raises(ValueError, match="incompatible"):
        validator(bad)


def test_native_source_and_cancel_guards(scene, monkeypatch):
    w, req, _ = scene
    for changes in (
        {"source_sha256": "0" * 64},
        {"series": 0},
        {"embryo_membrane_confirmed": False},
        {"selection": {**req["selection"], "z_stop": 32}},
        {"selection": {**req["selection"], "x": 127}},
        {"selection": {**req["selection"], "level": 1}},
    ):
        with pytest.raises(ValueError):
            submit_job(w, {**req, **changes}, "reject", embryo.PREVIEW)
    with pytest.raises(PermissionError):
        submit_job(w, req, "agent", embryo.PREDICT, owner="agent")
    job = submit_job(w, req, "cancel", embryo.PREDICT)

    def interrupted(raw, check):
        cancel_job(w.project, job["id"])
        # The publication guard forces a fresh check even for a very fast stub.
        return numerical_stub(raw, check)

    monkeypatch.setattr(model, "predict", interrupted)
    with pytest.raises(InterruptedError):
        run_job(w, job["id"])
    assert w.project.job(job["id"])["state"] == "cancelled"
    assert w.project.job(job["id"])["result_ids"] == []
