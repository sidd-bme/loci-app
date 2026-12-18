"""MindGrab publication and geometry regressions. Core cases do not need a model download."""

import gzip
import hashlib
import json
import os
import struct
import tarfile
import zipfile
from pathlib import Path

import numpy as np
import pytest

from loci_engine import mindgrab
from loci_engine.medical_image import export_medical, read_medical
from loci_engine.quantitative import Geometry
from loci_engine.research_project import ResearchProject
from loci_engine.research_rpc import dispatch_research

pytest.importorskip("SimpleITK")
pytestmark = pytest.mark.skipif(
    os.name != "nt" and not hasattr(mindgrab.os, "O_DIRECTORY"),
    reason="Requires POSIX dir_fd or Windows NTFS publication",
)


@pytest.fixture
def registered(tmp_path, monkeypatch):
    tmp_path = tmp_path.resolve()
    array = np.arange(-48, 48, dtype="int16").reshape((4, 4, 6))
    affine = ((0, -1, 0, 12), (2, 0, 0, 22), (0, 0, 3, -6), (0, 0, 0, 1))
    original = tmp_path / "exam.nii.gz"
    export_medical(original, array, Geometry("ZYX", affine, "mm", "LPS"))
    project = ResearchProject.create(tmp_path / "MRI.loci-study", "Extraction regression")
    source = project.register_medical_source(original)
    params = {
        "project": str(project.root),
        "source_id": source["id"],
        "source_sha256": source["sha256"],
        "runtime_archive": str(tmp_path / "archive"),
        "destination": str(tmp_path / "output"),
    }
    monkeypatch.setattr(mindgrab, "_host", lambda: None)
    return project, original, params


def _simulate(monkeypatch, after_read=lambda: None, alteration=None):
    monkeypatch.setattr(mindgrab, "_runtime", lambda archive, scratch: scratch / "stand-in")

    def predict(_executable, scratch, image):
        volume = read_medical(image)
        mask = (volume.array % 5 == 0).astype("uint8")
        geometry = volume.geometry
        if alteration == "empty":
            mask.fill(0)
        elif alteration == "values":
            mask[0, 0, 0] = 2
        elif alteration == "geometry":
            geometry = geometry.cropped((0, 0, 1))
        elif alteration == "shape":
            mask = mask[:-1]
        path = scratch / "test-mask.nii.gz"
        export_medical(path, mask, geometry, labels=True)
        after_read()
        return path

    monkeypatch.setattr(mindgrab, "_predict", predict)


def test_rpc_native_voxels_geometry_provenance_and_cold_reopen(registered, monkeypatch):
    project, original, params = registered
    _simulate(monkeypatch)
    before = hashlib.sha256(original.read_bytes()).hexdigest()
    result = dispatch_research("research_mindgrab_extract", params)
    folder = Path(params["destination"])
    assert set(p.name for p in folder.iterdir()) == {
        mindgrab.MASK_NAME,
        mindgrab.STRIPPED_NAME,
        "provenance.json",
    }
    original_volume = read_medical(original)
    reopened = ResearchProject(project.root)
    for name, key in [
        (mindgrab.MASK_NAME, "mask_sha256"),
        (mindgrab.STRIPPED_NAME, "stripped_sha256"),
    ]:
        path = folder / name
        assert result[key] == hashlib.sha256(path.read_bytes()).hexdigest()
        src = reopened.register_medical_source(path)
        derived = read_medical(path, expected_identity="sha256:" + src["sha256"])
        assert derived.geometry == original_volume.geometry
        expected_mask = original_volume.array % 5 == 0
        if name == mindgrab.MASK_NAME:
            np.testing.assert_array_equal(derived.array, expected_mask)
            assert derived.array.dtype == np.uint8
        else:
            np.testing.assert_array_equal(
                derived.array, np.where(expected_mask, original_volume.array, 0)
            )
            assert derived.array.dtype == original_volume.array.dtype
    assert result["shape_zyx"] == [4, 4, 6]
    assert result["voxel_count"] == 96 and result["brain_voxels"] == expected_mask.sum()
    assert result["volume_mm3"] == pytest.approx(expected_mask.sum() * 6.0)
    raw_provenance = (folder / "provenance.json").read_text()
    provenance = json.loads(raw_provenance)
    expected_spec = mindgrab.WINDOWS_RUNTIME if os.name == "nt" else mindgrab.MACOS_RUNTIME
    assert provenance["source_sha256"] == params["source_sha256"]
    assert provenance["source_file_sha256"] == before != params["source_sha256"]
    assert provenance["runtime"]["archive_sha256"] == expected_spec.archive_sha256
    assert provenance["runtime"]["executable_sha256"] == expected_spec.binary_sha256
    assert provenance["runtime"]["member"] == expected_spec.binary_member
    assert provenance["runtime"]["platform"] == expected_spec.platform
    assert mindgrab.validate_runtime_identity(provenance["runtime"]) == expected_spec
    assert provenance["files"][mindgrab.MASK_NAME]["sha256"] == result["mask_sha256"]
    assert str(original.parent) not in raw_provenance and original.name not in raw_provenance
    assert hashlib.sha256(original.read_bytes()).hexdigest() == before
    with pytest.raises(ValueError, match="absent"):
        dispatch_research("research_mindgrab_extract", params)


@pytest.mark.parametrize("alteration", ["values", "shape", "geometry"])
def test_rejects_malformed_mask_without_publishing(registered, monkeypatch, alteration):
    _, _, params = registered
    _simulate(monkeypatch, alteration=alteration)
    with pytest.raises(ValueError, match="mask"):
        dispatch_research("research_mindgrab_extract", params)
    assert not Path(params["destination"]).exists()


@pytest.mark.parametrize("drift", ["source", "target"])
def test_rechecks_after_inference(registered, monkeypatch, drift):
    _, original, params = registered
    target = Path(params["destination"])

    def change():
        if drift == "source":
            with original.open("ab") as file:
                file.write(b"source changed")
        else:
            target.mkdir()
            (target / "existing").write_text("preserve me")

    _simulate(monkeypatch, change)
    with pytest.raises(ValueError):
        dispatch_research("research_mindgrab_extract", params)
    if drift == "target":
        assert [p.name for p in target.iterdir()] == ["existing"]
    else:
        assert not target.exists()
    assert not list(target.parent.glob(".loci-mindgrab-*"))


def test_wrong_source_unknown_field_and_study_destination(registered):
    project, _, params = registered
    for replacement in (
        {"source_sha256": "0" * 64},
        {"arbitrary": True},
        {"destination": str(project.root / "derived")},
    ):
        with pytest.raises(ValueError):
            dispatch_research("research_mindgrab_extract", {**params, **replacement})
    assert not Path(params["destination"]).exists()


def test_unverified_archive_rejected_before_reading_members(tmp_path, monkeypatch):
    root = tmp_path.resolve()
    spec = mindgrab.WINDOWS_RUNTIME if os.name == "nt" else mindgrab.MACOS_RUNTIME
    archive = root / ("altered.zip" if os.name == "nt" else "altered.tar.gz")
    archive.write_bytes(bytes(spec.archive_size))
    monkeypatch.setattr(tarfile, "open", lambda *a, **k: pytest.fail("parsed unverified archive"))
    monkeypatch.setattr(
        zipfile, "ZipFile", lambda *a, **k: pytest.fail("parsed unverified archive")
    )
    with pytest.raises(ValueError, match="fingerprint"):
        mindgrab._runtime(archive, root)
    link = root / ("linked.zip" if os.name == "nt" else "linked.tar.gz")
    try:
        link.symlink_to(archive)
    except OSError:
        if os.name != "nt":
            raise
    else:
        with pytest.raises(ValueError, match="original local"):
            mindgrab._runtime(link, root)
    assert not (root / spec.binary_name).exists()


def test_empty_foreground_has_zero_volume(registered, monkeypatch):
    _, _, params = registered
    _simulate(monkeypatch, alteration="empty")
    result = dispatch_research("research_mindgrab_extract", params)
    assert result["brain_voxels"] == result["volume_mm3"] == 0
    assert not read_medical(Path(params["destination"]) / mindgrab.STRIPPED_NAME).array.any()


def test_rejects_truncation_of_oblique_field_before_loading_runtime(registered):
    project, original, params = registered
    data = np.zeros((4, 200, 200), dtype=np.uint8)
    c = 0.5**0.5
    geometry = Geometry(
        "ZYX", ((c, -c, 0, 3), (c, c, 0, 9), (0, 0, 1, 6), (0, 0, 0, 1)), "mm", "LPS"
    )
    scan = original.with_name("rotated.nii.gz")
    export_medical(scan, data, geometry)
    src = project.register_medical_source(scan)
    with pytest.raises(ValueError, match="256 mm"):
        dispatch_research(
            "research_mindgrab_extract",
            {**params, "source_id": src["id"], "source_sha256": src["sha256"]},
        )
    assert not Path(params["destination"]).exists()


@pytest.mark.parametrize(
    "byte_order, qcode, scode", [("<", 4, 4), (">", 1, 4), ("<", 0, 4), (">", 2, 0)]
)
def test_preserves_nifti_reference_spaces_without_copying_identifying_header(
    registered, monkeypatch, byte_order, qcode, scode
):
    project, original, params = registered
    header = bytearray(352)

    def put(offset, fmt, *values):
        struct.pack_into(byte_order + fmt, header, offset, *values)

    put(0, "i", 348)
    put(40, "8h", 3, 6, 4, 4, 1, 1, 1, 1)
    put(70, "2h", 4, 16)
    put(76, "8f", -1, 1, 2, 3, 1, 1, 1, 1)
    put(108, "f", 352)
    scaled = (byte_order, qcode, scode) == (">", 1, 4)
    if scaled:
        put(112, "2f", 0.5, -7.0)
    header[123] = 2
    header[148:168] = b"Private subject name"
    put(252, "2h", qcode, scode)
    put(256, "6f", 0, 0, 0, 8, 5, 9)
    put(280, "12f", 1, 0, 0, 15, 0, 2, 0, 5, 0, 0, -3, 9)
    header[344:348] = b"n+1\0"
    scan = original.with_name("space.nii")
    scan.write_bytes(header + np.arange(96, dtype=byte_order + "i2").tobytes())
    src = project.register_medical_source(scan)
    _simulate(monkeypatch)
    dispatch_research(
        "research_mindgrab_extract",
        {**params, "source_id": src["id"], "source_sha256": src["sha256"]},
    )
    for name in [mindgrab.MASK_NAME, mindgrab.STRIPPED_NAME]:
        path = Path(params["destination"]) / name
        with gzip.open(path, "rb") as f:
            h = f.read(352)
        end = "<" if struct.unpack_from("<i", h)[0] == 348 else ">"
        assert struct.unpack_from(end + "2h", h, 252) == (qcode, scode)
        assert struct.unpack_from(end + "4f", h, 76) == (-1, 1, 2, 3)
        if qcode:
            assert struct.unpack_from(end + "6f", h, 256) == (0, 0, 0, 8, 5, 9)
        if scode:
            assert struct.unpack_from(end + "12f", h, 280) == (1, 0, 0, 15, 0, 2, 0, 5, 0, 0, -3, 9)
        assert h[123] & 7 == 2
        assert b"Private subject name" not in h
        base = read_medical(scan)
        decoded = read_medical(path)
        assert decoded.geometry == base.geometry
        if scaled:
            np.testing.assert_array_equal(base.array.ravel(), np.arange(96) * 0.5 - 7.0)
            if name == mindgrab.STRIPPED_NAME:
                assert decoded.array.dtype == base.array.dtype
                np.testing.assert_array_equal(
                    decoded.array, np.where(base.array % 5 == 0, base.array, 0)
                )


def test_manual_preview_releases_scratch_and_leaves_study_unchanged(registered, monkeypatch):
    from loci_engine.research_jobs import submit_job
    from loci_engine.workbench import Workbench

    project, _, p = registered
    _simulate(monkeypatch)
    original_predict = mindgrab._predict

    def preview_predict(executable, scratch, image, *, check):
        check()
        return original_predict(executable, scratch, image)

    monkeypatch.setattr(mindgrab, "_predict", preview_predict)
    w = Workbench(project)
    r = {
        "project_id": project.meta["project_id"],
        "source_id": p["source_id"],
        "source_sha256": p["source_sha256"],
        "confirmed_structural_head_mri": True,
    }
    with pytest.raises(PermissionError):
        submit_job(w, r, "agent", "mindgrab_preview", owner={"policy_sha256": "a" * 64})
    j = submit_job(w, r, "preview", "mindgrab_preview")
    out = dispatch_research(
        "research_volume_model_preview",
        {"project": str(project.root), "job_id": j["id"], "asset": p["runtime_archive"]},
    )
    expected_spec = mindgrab.WINDOWS_RUNTIME if os.name == "nt" else mindgrab.MACOS_RUNTIME
    assert out["job"]["state"] == "succeeded" and out["job"]["result_ids"] == []
    assert out["request"] == r and out["receipt"]["shape_zyx"] == [4, 4, 6] and out["source_z"] == 2
    assert out["receipt"]["platform"] == expected_spec.platform
    assert out["receipt"]["archive_sha256"] == expected_spec.archive_sha256
    assert out["receipt"]["executable_sha256"] == expected_spec.binary_sha256
    assert out["raw"] != out["predicted"] and out["predicted"].startswith("data:image/png;base64,")
    assert p["runtime_archive"] not in str(out["job"]) and not Path(p["destination"]).exists()
    assert len(project.list_sources()) == 1 and not project.list_results()
