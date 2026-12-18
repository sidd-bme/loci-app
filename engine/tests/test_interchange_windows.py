"""Portable studies on local NTFS. All acquisitions here are generated fixtures."""

import hashlib
import os
import shutil
import stat
import zipfile
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
from local_links import directory_link
from test_research_cytassist import inputs as inputs
from test_research_interchange import _workbench
from test_research_large import _fixture, _published

from loci_engine import research_cytassist as spatial
from loci_engine import research_interchange as exchange
from loci_engine.research_project import ResearchProject
from loci_engine.research_tiled_store import object_rows, read_region

windows = pytest.mark.skipif(os.name != "nt", reason="Requires native Windows NTFS")


@windows
@pytest.mark.parametrize("abort", [False, True])
def test_deep_originals_scratch_cleanup(tmp_path, abort):
    from contextlib import nullcontext

    from loci_engine.windows_paths import extended_local_path

    expected = pytest.raises(InterruptedError) if abort else nullcontext()
    with expected, exchange._scratch_directory(tmp_path, ".loci-originals-") as scratch:
        assert scratch.parent == tmp_path
        originals = scratch / "cytassist-originals"
        extended_local_path(originals).mkdir()
        name = ("a" * 64) + ".json"
        while len(str(originals / name)) < 292:
            originals /= "nested-directory"
            extended_local_path(originals).mkdir()
        extended_local_path(originals / name).write_bytes(b"{}")
        if abort:
            raise InterruptedError
    assert not list(tmp_path.iterdir())


def test_mixed_archive_rebuild_reopen_and_rollback(inputs, tmp_path, monkeypatch):
    _, registration = inputs
    wb, acquisition, source, request, labels, _ = _fixture(tmp_path / "indexed")
    transfer = tmp_path / "étude 细胞"
    transfer.mkdir()
    archive = transfer / "mixed study.zip"
    target = transfer / "reopened.loci-study"
    try:
        _, _, result = _published(wb, request)
        saved_metadata = wb.project.source(source["id"], verify=True)["metadata"]
        rows = object_rows(wb.project, result["object_table"])
        image = wb.import_native(str(tmp_path / "hires.png"))
        section = spatial.import_section(wb.project, dict(registration, source_id=image["id"]))[
            "section"
        ]
        receipt = exchange.export_project(
            wb.project, archive, include_cytassist=True, include_indexed=True
        )
    finally:
        wb.close()
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    assert receipt["archive_sha256"] == digest
    Path(registration["matrix_path"]).unlink()
    if os.name == "nt":
        from loci_engine import cytassist_portability, windows_files

        with zipfile.ZipFile(archive) as contents:
            originals = sum(
                entry.file_size
                for entry in contents.infolist()
                if entry.filename.startswith(cytassist_portability.DIRECTORY + "/")
            )
        assert originals > 0
        with monkeypatch.context() as patch:
            # There is space for one copy, but the scratch inputs are still
            # required during the verified hand-off to the pinned stage.
            space = SimpleNamespace(disk_usage=lambda _: SimpleNamespace(free=2 * originals - 1))
            patch.setattr(cytassist_portability, "shutil", space)
            with pytest.raises(ValueError, match="space for staging"):
                exchange.import_project(archive, target, expected_archive_sha256=digest)
        assert list(transfer.iterdir()) == [archive]

        flush = windows_files.flush_tree

        def fail_after_flush(location, fd, **kwargs):
            flush(location, fd, **kwargs)
            index = location / "artifacts" / (result["object_table"]["sha256"] + ".sqlite3")
            assert index.stat().st_file_attributes & stat.FILE_ATTRIBUTE_READONLY
            with pytest.raises(PermissionError):
                archive.write_bytes(b"changed")
            with pytest.raises(PermissionError):
                archive.rename(transfer / "changed.zip")
            raise InterruptedError("after flush")

        with monkeypatch.context() as patch:
            patch.setattr(windows_files, "flush_tree", fail_after_flush)
            with pytest.raises(InterruptedError, match="after flush"):
                exchange.import_project(archive, target, expected_archive_sha256=digest)
        assert list(transfer.iterdir()) == [archive]

    exchange.import_project(archive, target, expected_archive_sha256=digest)
    restored = ResearchProject(target)
    assert restored.result(result["id"]) == result
    assert restored.source(source["id"])["locator_state"] == "relink-required"
    assert restored.source(source["id"])["sha256"] == source["sha256"]
    assert object_rows(restored, result["object_table"]) == rows
    np.testing.assert_array_equal(
        read_region(restored, result["arrays"]["labels"], 0, 0, 530, 530), labels
    )
    lookup = dict(id=section["id"], feature_id="g1", barcode="A")
    assert spatial.query(restored, "lookup", lookup)["umi"] == 9
    assert set(transfer.iterdir()) == {archive, target}
    moved = tmp_path / "relocated 细胞.ome.tif"
    shutil.copyfile(acquisition, moved)
    exchange.relink_interchanged_source(restored, source["id"], moved)
    relinked = ResearchProject(target).source(source["id"], verify=True)
    assert relinked["sha256"] == source["sha256"]
    assert relinked["metadata"] == saved_metadata
    assert relinked["private_path"] == str(moved.resolve())


@windows
@pytest.mark.parametrize("operation", ["recipe", "export", "import"])
def test_no_replace_on_case_collision_at_rename(tmp_path, monkeypatch, operation):
    from loci_engine import windows_files

    wb, _, _ = _workbench(tmp_path)
    archive = tmp_path / "original.zip"
    exchange.export_project(wb.project, archive)
    folder = tmp_path / "destination"
    folder.mkdir()
    target = folder / "Study"
    competing = folder / "STUDY"
    rename = windows_files.rename

    def race(fd, name, *, replace=False):
        assert name == target.name and not replace
        with pytest.raises(PermissionError):
            folder.rename(tmp_path / "swapped")
        if operation == "import":
            competing.mkdir()
            (competing / "keep").write_bytes(b"prior")
        else:
            competing.write_bytes(b"prior")
        rename(fd, name, replace=replace)

    monkeypatch.setattr(windows_files, "rename", race)
    try:
        with pytest.raises(FileExistsError):
            if operation == "recipe":
                exchange._atomic_write(target, b"{}")
            elif operation == "export":
                exchange.export_project(wb.project, target)
            else:
                exchange.import_project(archive, target)
        assert list(folder.iterdir()) == [competing]
        sentinel = competing / "keep" if operation == "import" else competing
        assert sentinel.read_bytes() == b"prior"
    finally:
        wb.close()


@windows
def test_reject_linked_inputs_and_junction_ancestors(tmp_path):
    wb, _, _ = _workbench(tmp_path)
    folder = tmp_path / "originals"
    folder.mkdir()
    archive = folder / "study.zip"
    package = folder / "recipe.json"
    exchange.export_project(wb.project, archive)
    exchange._atomic_write(package, b"{}")
    before = {path.name: path.read_bytes() for path in folder.iterdir()}
    link = tmp_path / "redirect"
    if directory_link(link, folder) == "symlink":
        # Developer Mode permits symlinks. Exercise a real junction there too.
        import _winapi

        link.unlink()
        _winapi.CreateJunction(str(folder), str(link))
    assert link.is_junction()
    try:
        with pytest.raises((ValueError, OSError)):
            exchange._atomic_write(link / "new.json", b"{}")
        with pytest.raises((ValueError, OSError)):
            exchange._read_json_file(link / package.name, 1024, None)
        with pytest.raises((ValueError, OSError)):
            exchange.export_project(wb.project, link / "other.zip")
        with pytest.raises((ValueError, OSError)):
            exchange.import_project(link / archive.name, tmp_path / "restored")
        with pytest.raises((ValueError, OSError)):
            exchange.import_project(archive, link / "restored")
        assert not (tmp_path / "restored").exists()
        assert {path.name: path.read_bytes() for path in folder.iterdir()} == before
        (tmp_path / "alias.zip").hardlink_to(archive)
        (tmp_path / "alias.json").hardlink_to(package)
        with pytest.raises(ValueError, match="links"):
            exchange.import_project(archive, tmp_path / "restored")
        with pytest.raises(ValueError, match="links"):
            exchange._read_json_file(package, 1024, None)
        assert not (tmp_path / "restored").exists()
    finally:
        link.rmdir()
        wb.close()
