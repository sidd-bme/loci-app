"""Native Windows inventory checks over disposable fixtures on local NTFS."""

import hashlib
import json
import os
import stat

import pytest

from loci_engine import study_storage
from loci_engine.research_project import ResearchProject
from loci_engine.research_rpc import dispatch_research

pytestmark = pytest.mark.skipif(os.name != "nt", reason="Windows NTFS native handles")


def test_windows_inventory_counts_plain_entries_and_skips_junction(tmp_path, monkeypatch):
    import _winapi

    project = ResearchProject.create(tmp_path / "example.loci-study", "Example")
    external = tmp_path / "outside"
    external.mkdir()
    source = external / "source.tif"
    source.write_bytes(b"generated")
    project.register_source(source, hashlib.sha256(b"generated").hexdigest(), {})
    source.unlink()
    (external / "never-counted").write_bytes(b"x" * 5000)
    name = "1" * 64 + ".npy"
    (project.arrays / name).write_bytes(b"x" * 23)
    os.link(project.arrays / name, project.root / "another-link")
    db_bytes = project.database.stat().st_size
    comparison = study_storage.inventory(project.root)["artifact_reconciliation"]
    assert comparison["status"] == "compared"
    assert comparison["declared"] == {"files": 0, "bytes": 0}
    assert comparison["outside_results"] == {"files": 1, "bytes": 23}
    junction = project.arrays / "junction"
    _winapi.CreateJunction(str(external), str(junction))
    scan = study_storage._scan

    def check_pins(directory, managed):
        # The study name cannot be swapped while path-based name listing runs.
        with pytest.raises(PermissionError):
            project.root.rename(project.root.with_name("elsewhere.loci-study"))
        with pytest.raises(PermissionError):
            project.database.open("r+b").close()
        return scan(directory, managed)

    monkeypatch.setattr(study_storage, "_scan", check_pins)
    result = dispatch_research(
        "research_study_storage",
        {"project": str(project.root), "project_id": project.meta["project_id"]},
    )
    assert result["categories"]["arrays"] == 23
    assert result["categories"]["other"] == 23
    assert result["categories"]["database"] == db_bytes
    assert result["study_bytes"] == db_bytes + 46
    assert result["scan_incomplete"] and result["skipped_entries"] == 1
    assert result["artifact_reconciliation"] == {
        "status": "unavailable",
        "reason": "scan_incomplete",
    }
    assert result["linked_inputs"]["known_bytes"] == len(b"generated")
    assert str(tmp_path) not in json.dumps(result)
    assert junction.lstat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT
    assert (external / "never-counted").stat().st_size == 5000

    monkeypatch.setattr(study_storage, "MAX_ENTRIES", 1)
    assert study_storage.inventory(project.root)["scan_incomplete"]
    assert study_storage.inventory(project.root)["study_bytes"] < db_bytes + 46


def test_windows_inventory_rejects_junction_root_ancestor_and_database_sidecar(tmp_path):
    import _winapi

    parent = tmp_path / "plain"
    parent.mkdir()
    project = ResearchProject.create(parent / "example.loci-study", "Example")
    link = tmp_path / "ancestor-junction"
    _winapi.CreateJunction(str(parent), str(link))
    root_link = tmp_path / "study-junction"
    _winapi.CreateJunction(str(project.root), str(root_link))
    for rebuilt in (link / project.root.name, root_link):
        with pytest.raises(ValueError):
            study_storage.inventory(rebuilt)

    sidecar = project.root / "study.sqlite3-journal"
    _winapi.CreateJunction(str(parent), str(sidecar))
    with pytest.raises(ValueError):
        study_storage.inventory(project.root)
    assert sidecar.lstat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT
