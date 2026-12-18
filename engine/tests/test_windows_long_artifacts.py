"""Targeted tests for internal Windows extended-length study artifact paths.

All inputs are small synthetic arrays, TIFFs and object rows generated in pytest
temporary directories. Native Windows cases exercise plain study parents under
240 characters whose content-addressed ``<sha256>.npy`` and ``<sha256>.sqlite3``
artifact paths reach and exceed the 260- and 292-character boundaries with
LongPathsEnabled disabled.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import sqlite3
import stat
import zipfile
from pathlib import Path, PureWindowsPath

import numpy as np
import pytest
import tifffile

from loci_engine import indexed_portability
from loci_engine import research_project as rp
from loci_engine import research_tiled_store as tiled
from loci_engine.research_export import export_research_result
from loci_engine.research_interchange import export_project, import_project
from loci_engine.research_project import ResearchProject
from loci_engine.research_session import clone_study
from loci_engine.research_tiled_store import (
    ObjectTableWriter,
    object_rows,
    validate_object_table,
)
from loci_engine.windows_paths import extended_local_path
from loci_engine.workbench import Workbench

windows = pytest.mark.skipif(os.name != "nt", reason="Requires native Windows NTFS")


def _synthetic_row(label: int = 1) -> dict:
    return {
        "label": label,
        "voxel_count": 4,
        "measure": 4.0,
        "measure_kind": "area",
        "measure_unit": "um^2",
        "centroid_index": [1.5, 1.5],
        "index_axes": "YX",
        "centroid_world_xyz": [1.5, 1.5, 0.0],
        "world_frame": "stage",
        "distance_unit": "um",
        "bbox_start": [1, 1],
        "bbox_stop_exclusive": [3, 3],
        "principal_rms_radii": [0.5, 0.5, 0.0],
        "touches_crop_border": False,
        "intensity": {
            "raw": {"mean": 12.0, "sum": 48.0, "min": 10.0, "max": 14.0, "std_population": 1.0}
        },
        "nearest_centroid_distance": None,
    }


def _synthetic_provenance() -> dict:
    return {
        "geometry": {
            "axes": "YX",
            "affine": [
                [1.0, 0.0, 0.0, 0.0],
                [0.0, 1.0, 0.0, 0.0],
                [0.0, 0.0, 1.0, 0.0],
                [0.0, 0.0, 0.0, 1.0],
            ],
            "unit": "pixel",
            "frame": "image",
        },
        "selection": {"channel": 0, "z": 0, "t": 0},
        "recipe": {"method": "synthetic"},
        "runtime": {"engine": "synthetic"},
        "measurements": [_synthetic_row(1)],
        "measurement_basis": "raw-selected-channel-values-on-result-grid",
    }


def _make_long_study_path(base: Path, target_npy_len: int) -> Path:
    """Build a plain study root (<240 chars) whose ``<sha>.npy`` path has exact length."""
    # <study_root> + sep + "artifacts" + sep + 64-hex + ".npy" = len(study_root) + 79
    target_root_len = target_npy_len - 79
    study_name = "study.loci-study"
    target_parent_len = target_root_len - 1 - len(study_name)
    base_len = len(str(base))
    if target_parent_len <= base_len + 2 or target_root_len + 10 >= 240:
        pytest.skip(f"Temporary root length {base_len} cannot place target length {target_npy_len}")

    current = base
    while True:
        remaining = target_parent_len - len(str(current)) - 1
        if remaining <= 0:
            break
        if remaining <= 40:
            segment = "p" * remaining
            current = current / segment
            break
        # Leave at least 2 chars for the final component so segments stay neat.
        step = min(40, remaining - 2)
        current = current / ("d" * step)
    current.mkdir(parents=True, exist_ok=True)
    study_dir = current / study_name
    assert len(str(study_dir.parent)) < 240
    assert len(str(study_dir / "artifacts")) < 240
    assert len(str(study_dir / "artifacts" / ("a" * 64 + ".npy"))) == target_npy_len
    return study_dir


def _cleanup_windows_tree(path: Path) -> None:
    """Remove long or read-only files under ``path`` so pytest teardown stays clean on Windows."""
    if os.name != "nt":
        return
    ext = extended_local_path(path)
    if not ext.exists():
        return

    def _on_error(func, failed_path, _exc_info):
        os.chmod(failed_path, stat.S_IWRITE)
        func(failed_path)

    shutil.rmtree(ext, onerror=_on_error)


def test_internal_windows_path_converts_drive_paths_and_rejects_public_extended_prefix(
    monkeypatch,
):
    plain_posix = Path("/tmp/loci-study/artifacts/" + "a" * 64 + ".npy")
    if os.name != "nt":
        assert rp._internal_windows_path(plain_posix) == plain_posix

    monkeypatch.setattr(rp.os, "name", "nt")
    long_root = PureWindowsPath(r"C:\users\researcher\nested_" + "x" * 169 + r"\study.loci-study")
    long_npy = long_root / "artifacts" / ("a" * 64 + ".npy")
    assert len(str(long_npy)) == 292
    converted = rp._internal_windows_path(long_npy)
    assert str(converted) == "\\\\?\\" + str(long_npy)

    unicode_npy = PureWindowsPath(r"C:\研究 studies\plate α\artifacts") / ("b" * 64 + ".npy")
    assert str(rp._internal_windows_path(unicode_npy)) == "\\\\?\\" + str(unicode_npy)

    unc_path = PureWindowsPath(r"\\server\share\study\artifacts") / ("c" * 64 + ".npy")
    assert rp._internal_windows_path(unc_path) == unc_path

    for unsafe in (
        r"\\?\C:\study.loci-study",
        r"//?/C:/study.loci-study",
        r"\\.\C:\study.loci-study",
        r"//./C:/study.loci-study",
    ):
        with pytest.raises(ValueError, match="canonical drive-letter"):
            rp._reject_extended_windows_input(unsafe)

    for invalid in (
        r"\\?\C:\study\artifacts\a.npy",
        r"C:\study\..\artifacts\a.npy",
        r"C:\study\artifacts\CON.npy",
        r"C:\study\artifacts\bad:stream.npy",
        r"C:\study\artifacts\trailing.",
        r"C:relative\artifacts\a.npy",
    ):
        with pytest.raises(ValueError, match="canonical drive-letter"):
            rp._internal_windows_path(PureWindowsPath(invalid))


def test_windows_sqlite_table_uri_encodes_extended_path_and_handles_vfs_fallback(
    tmp_path, monkeypatch
):
    ext = PureWindowsPath(
        "\\\\?\\C:\\Users\\µm étude\\batch #1 100%\\study\\artifacts\\" + "a" * 64 + ".sqlite3"
    )
    calls: list[tuple[str, bool]] = []

    def fake_connect(target, *, uri=False):
        calls.append((str(target), uri))
        if "vfs=win32-longpath" in str(target):
            raise sqlite3.OperationalError("no such vfs: win32-longpath")
        return "connected-fallback"

    monkeypatch.setattr(tiled.os, "name", "nt")
    monkeypatch.setattr(tiled.sqlite3, "connect", fake_connect)

    result = tiled._sqlite_connect_table(ext, readonly=True)
    assert result == "connected-fallback"
    assert len(calls) == 2
    assert calls[0][1] is True and calls[1][1] is True
    assert calls[0][0].startswith("file:%5C%5C%3F%5CC:")
    assert not calls[0][0].startswith("file://")
    assert calls[0][0].endswith("?mode=ro&immutable=1&vfs=win32-longpath")
    assert calls[1][0].endswith("?mode=ro&immutable=1")

    def fail_other(_target, *, uri=False):
        raise sqlite3.OperationalError("unable to open database file")

    monkeypatch.setattr(tiled.sqlite3, "connect", fail_other)
    with pytest.raises(sqlite3.OperationalError, match="unable to open database file"):
        tiled._sqlite_connect_table(ext, readonly=False)

    # Confirm SQLite's real URI parser decodes our exact file: URI back to the verbatim \\?\ string.
    if os.name != "nt":
        real_connect = sqlite3.connect
        monkeypatch.setattr(tiled.sqlite3, "connect", real_connect)
        short_ext = PureWindowsPath("\\\\?\\C:\\µm #1 100%\\tbl.sqlite3")
        monkeypatch.chdir(tmp_path)
        uri = "file:" + tiled.quote(str(short_ext), safe=":") + "?mode=rwc"
        conn = real_connect(uri, uri=True)
        try:
            conn.execute("CREATE TABLE t(x INT)")
            conn.execute("INSERT INTO t VALUES (7)")
            conn.commit()
        finally:
            conn.close()
        assert os.listdir(tmp_path) == [str(short_ext)]
        ro = real_connect(
            "file:" + tiled.quote(str(short_ext), safe=":") + "?mode=ro&immutable=1", uri=True
        )
        try:
            assert ro.execute("SELECT x FROM t").fetchall() == [(7,)]
        finally:
            ro.close()


def test_cross_platform_artifact_table_export_clone_and_source_boundaries(tmp_path):
    study_dir = tmp_path / "cross-platform.loci-study"
    project = ResearchProject.create(study_dir, "Artifact contract")
    assert not str(project.arrays).startswith("\\\\?\\")

    source_tif = tmp_path / "synthetic.tif"
    image = np.arange(16, dtype=np.uint16).reshape(4, 4)
    labels = np.zeros((4, 4), dtype=np.uint32)
    labels[1:3, 1:3] = 1
    tifffile.imwrite(source_tif, image)

    wb = Workbench(project)
    try:
        source = wb.import_native(str(source_tif))
        # Sources inside the derived study directory must remain rejected.
        inside = project.root / "inside.tif"
        tifffile.imwrite(inside, image)
        inside_sha = hashlib.sha256(inside.read_bytes()).hexdigest()
        with pytest.raises(ValueError, match="outside the derived study"):
            project.register_source(inside, inside_sha, source["metadata"])
        inside.unlink()

        img_desc = project.store_array(image)
        assert project.store_array(image) == img_desc
        lbl_desc = project.store_array(labels)
        assert project.artifact_bytes_used() == img_desc["bytes"] + lbl_desc["bytes"]
        assert all(p.is_file() for p in project._iter_artifact_paths())

        project.verify_array(lbl_desc)
        np.testing.assert_array_equal(project.load_array(lbl_desc), labels)
        np.testing.assert_array_equal(project._load_array_via_open_artifact(lbl_desc), labels)

        saved = project.save_result(
            source_id=source["id"],
            kind="segmentation",
            arrays={"image": image, "labels": labels},
            provenance=_synthetic_provenance(),
        )
        project.review(saved["id"], saved["revision_hash"], "reviewed")

        with ObjectTableWriter(project) as writer:
            writer.append(_synthetic_row(1))
            table = writer.finalize()
        with ObjectTableWriter(project) as duplicate_writer:
            duplicate_writer.append(_synthetic_row(1))
            assert duplicate_writer.finalize() == table
        validate_object_table(project, table)
        assert object_rows(project, table) == [_synthetic_row(1)]
        assert indexed_portability.write_rows(project, table)["path"] == (
            f"indexes/{table['sha256']}.jsonl"
        )

        export_dir = tmp_path / "exported-result"
        receipt = export_research_result(project, saved["id"], saved["revision_hash"], export_dir)
        assert "\\\\?\\" not in json.dumps(receipt)
        assert (export_dir / "labels.npy").is_file()

        archive = tmp_path / "portable.zip"
        interchange_receipt = export_project(project, archive)
        assert "\\\\?\\" not in json.dumps(interchange_receipt)
        with zipfile.ZipFile(archive, "r") as zf:
            assert "\\\\?\\" not in zf.read("manifest.json").decode("utf-8")

        reopened_portable = tmp_path / "portable.loci-study"
        import_project(archive, reopened_portable)
        restored = ResearchProject(reopened_portable)
        np.testing.assert_array_equal(restored.load_array(saved["arrays"]["labels"]), labels)

        cloned = clone_study(project, tmp_path / "cloned.loci-study")
        np.testing.assert_array_equal(cloned.load_array(saved["arrays"]["labels"]), labels)
    finally:
        wb.close()


@windows
@pytest.mark.parametrize("target_npy_len", [260, 292])
def test_windows_long_study_artifacts_end_to_end(tmp_path, target_npy_len):
    study_dir = _make_long_study_path(tmp_path, target_npy_len)
    source_tif = tmp_path / f"source-{target_npy_len}.tif"
    image = np.arange(16, dtype=np.uint16).reshape(4, 4)
    labels = np.zeros((4, 4), dtype=np.uint32)
    labels[1:3, 1:3] = 1
    tifffile.imwrite(source_tif, image)

    try:
        # Public \\?\ inputs must be rejected at public study entry points.
        with pytest.raises(ValueError, match="canonical drive-letter"):
            ResearchProject.create("\\\\?\\" + str(study_dir), "Rejected extended root")

        project = ResearchProject.create(study_dir, f"Long boundary {target_npy_len}")
        assert not str(project.root).startswith("\\\\?\\")
        assert not str(project.arrays).startswith("\\\\?\\")
        assert len(str(project.arrays)) < 240

        with pytest.raises(ValueError, match="canonical drive-letter"):
            ResearchProject("\\\\?\\" + str(study_dir))

        wb = Workbench(project)
        try:
            source = wb.import_native(str(source_tif))
            with pytest.raises(ValueError, match="canonical drive-letter"):
                project.register_source(
                    "\\\\?\\" + str(source_tif), source["sha256"], source["metadata"]
                )

            inside = project.root / "inside.tif"
            tifffile.imwrite(inside, image)
            inside_sha = hashlib.sha256(inside.read_bytes()).hexdigest()
            with pytest.raises(ValueError, match="outside the derived study"):
                project.register_source(inside, inside_sha, source["metadata"])
            inside.unlink()

            # Write & duplicate write at exact plain path length boundary (>=260 / 292).
            image_desc = project.store_array(image)
            labels_desc = project.store_array(labels)
            plain_npy = project.arrays / (labels_desc["sha256"] + ".npy")
            assert len(str(plain_npy)) == target_npy_len
            assert project.store_array(labels) == labels_desc

            # Budget accounting and .is_file iteration must count long artifacts accurately.
            assert project.artifact_bytes_used() == image_desc["bytes"] + labels_desc["bytes"]
            iterated = list(project._iter_artifact_paths())
            assert len(iterated) == 2
            assert all(entry.is_file() for entry in iterated)

            # Direct read, mmap verify, and mmap readback.
            project.verify_array(labels_desc)
            np.testing.assert_array_equal(project.load_array(labels_desc), labels)
            np.testing.assert_array_equal(
                project._load_array_via_open_artifact(labels_desc), labels
            )

            # Save result, review, and cold reopen from plain study root.
            saved = project.save_result(
                source_id=source["id"],
                kind="segmentation",
                arrays={"image": image, "labels": labels},
                provenance=_synthetic_provenance(),
            )
            project.review(saved["id"], saved["revision_hash"], "reviewed")
        finally:
            wb.close()

        reopened = ResearchProject(study_dir)
        assert not str(reopened.arrays).startswith("\\\\?\\")
        assert reopened.result(saved["id"])["id"] == saved["id"]
        np.testing.assert_array_equal(reopened.load_array(saved["arrays"]["labels"]), labels)
        assert reopened.artifact_bytes_used() == image_desc["bytes"] + labels_desc["bytes"]

        # Export result and portable archive; verify no \\?\ prefix leaks.
        export_dir = tmp_path / f"export-{target_npy_len}"
        receipt = export_research_result(reopened, saved["id"], saved["revision_hash"], export_dir)
        assert "\\\\?\\" not in json.dumps(receipt)
        assert (
            hashlib.sha256((export_dir / "labels.npy").read_bytes()).hexdigest()
            == labels_desc["sha256"]
        )

        archive = tmp_path / f"portable-{target_npy_len}.zip"
        interchange_receipt = export_project(reopened, archive)
        assert "\\\\?\\" not in json.dumps(interchange_receipt)
        with zipfile.ZipFile(archive, "r") as zf:
            assert "\\\\?\\" not in zf.read("manifest.json").decode("utf-8")

        portable_target = tmp_path / f"imported-{target_npy_len}.loci-study"
        import_project(archive, portable_target)
        restored = ResearchProject(portable_target)
        np.testing.assert_array_equal(restored.load_array(saved["arrays"]["labels"]), labels)

        cloned_target = tmp_path / f"cloned-{target_npy_len}.loci-study"
        cloned = clone_study(reopened, cloned_target)
        np.testing.assert_array_equal(cloned.load_array(saved["arrays"]["labels"]), labels)

        # SQLite object table write, duplicate, read, portable export, and corruption rejection.
        with ObjectTableWriter(reopened) as writer:
            writer.append(_synthetic_row(1))
            table = writer.finalize()
        plain_table = reopened.arrays / (table["sha256"] + ".sqlite3")
        assert len(str(plain_table)) == target_npy_len + 4
        with ObjectTableWriter(reopened) as duplicate_writer:
            duplicate_writer.append(_synthetic_row(1))
            assert duplicate_writer.finalize() == table
        validate_object_table(reopened, table)
        assert object_rows(reopened, table) == [_synthetic_row(1)]
        assert indexed_portability.write_rows(reopened, table)["path"] == (
            f"indexes/{table['sha256']}.jsonl"
        )

        ext_table = extended_local_path(plain_table)
        os.chmod(ext_table, stat.S_IWRITE)
        raw_table = ext_table.read_bytes()
        ext_table.write_bytes(raw_table[:-1] + bytes([raw_table[-1] ^ 1]))
        with pytest.raises(ValueError, match="hash/size verification failed"):
            validate_object_table(reopened, table)
        with pytest.raises(ValueError, match="hash/size verification failed"):
            object_rows(reopened, table)

        # Array corruption rejection on verify, read, and duplicate write.
        ext_npy = extended_local_path(plain_npy)
        raw_npy = ext_npy.read_bytes()
        ext_npy.write_bytes(raw_npy[:-1] + bytes([raw_npy[-1] ^ 1]))
        with pytest.raises(ValueError, match="hash/size verification failed"):
            reopened.verify_array(labels_desc)
        with pytest.raises(ValueError, match="hash/size verification failed"):
            reopened.load_array(labels_desc)
        with pytest.raises(ValueError, match="integrity verification"):
            reopened.store_array(labels)
    finally:
        _cleanup_windows_tree(study_dir)
