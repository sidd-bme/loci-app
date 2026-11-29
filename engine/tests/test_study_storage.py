"""Exercise the active-study inventory using disposable generated files only."""

import hashlib
import json
import os
import sqlite3
from contextlib import closing

import numpy as np
import pytest

from loci_engine import study_storage
from loci_engine.cli import main
from loci_engine.research_project import ResearchProject
from loci_engine.research_rpc import dispatch_research

pytestmark = pytest.mark.skipif(
    os.scandir not in os.supports_fd, reason="directory-descriptor scan unavailable"
)


def test_native_storage_counts_owned_paths_and_offline_registrations(tmp_path, monkeypatch, capsys):
    project = ResearchProject.create(tmp_path / "inventory.loci-study", "Inventory")
    source_path = tmp_path / "generated-input.tif"
    source_path.write_bytes(b"synth")
    source = project.register_source(
        source_path, hashlib.sha256(b"synth").hexdigest(), {}, name=str(source_path)
    )
    array = np.ones((4, 5), dtype=np.uint16)
    result = project.save_result(
        source_id=source["id"], kind="test", arrays={"first": array, "same": array}, provenance={}
    )
    shared = project.save_result(
        source_id=source["id"],
        kind="test",
        arrays={"same": array},
        provenance={},
        parent_id=result["id"],
    )
    arrays = list(project.arrays.iterdir())
    assert len(arrays) == 1
    artifact_bytes = arrays[0].stat().st_size
    os.link(arrays[0], project.root / "hardlink-copy")
    source_path.unlink()
    (project.arrays / "linked-out").symlink_to(tmp_path, target_is_directory=True)
    (project.root / ".remote-results").mkdir()
    (project.root / ".remote-results" / "opaque-name").write_bytes(bytes(13))
    (project.root / ".array-staging-example").write_bytes(bytes(17))
    (project.root / "models").mkdir()
    (project.root / "models" / "example-package").write_bytes(bytes(19))
    job = project.submit("analyze", {"source_id": source["id"]}, "inventory-job")
    project.update_job(job["id"], expected_state="queued", state="running")
    db_size = project.database.stat().st_size

    def unexpected(*_args, **_kwargs):
        pytest.fail("The inventory opened the native project or loaded an array")

    monkeypatch.setattr(ResearchProject, "__init__", unexpected)
    monkeypatch.setattr(ResearchProject, "load_array", unexpected)
    report = dispatch_research(
        "research_study_storage",
        {"project": str(project.root), "project_id": project.meta["project_id"]},
    )
    assert report["categories"] == {
        "originals": 0,
        "arrays": artifact_bytes,
        "result_indices": 0,
        "database": db_size,
        "models": 19,
        "remote_cache": 13,
        "staging": 17,
        "other": artifact_bytes,
    }
    assert report["study_bytes"] == sum(report["categories"].values())
    assert report["scan_incomplete"] and report["skipped_entries"] == 1
    assert report["job_records"] == 1
    assert project.job(job["id"])["state"] == "running"
    assert report["linked_inputs"] == {
        "registrations": 1,
        "known_bytes": 5,
        "unknown_sizes": 0,
        "largest": [{"id": source["id"], "label": source_path.name, "bytes": 5, "role": None}],
    }
    assert {row["id"] for row in report["largest_results"]} == {result["id"], shared["id"]}
    assert {(row["files"], row["bytes"]) for row in report["largest_results"]} == {
        (1, artifact_bytes)
    }
    assert str(tmp_path) not in json.dumps(report)
    assert "opaque-name" not in json.dumps(report)

    assert main(["storage", "--project", str(project.root), "--json"]) == 0
    assert json.loads(capsys.readouterr().out) == report
    assert main(["storage", "--project", str(project.root), "--plain"]) == 0
    human = capsys.readouterr().out
    assert "logical file bytes" in human
    assert str(tmp_path) not in human


def test_inventory_bounds_and_rejects_linked_database_or_wrong_study(tmp_path, monkeypatch):
    project = ResearchProject.create(tmp_path / "bounded.loci-study", "Bounded")
    for index in range(4):
        (project.arrays / str(index)).write_bytes(b"a")
    monkeypatch.setattr(study_storage, "MAX_METADATA_BYTES", 1)
    with project.connection() as db:
        db.execute("INSERT INTO sources VALUES(?,?)", ("1" * 32, "{}"))
    assert study_storage.inventory(project.root)["metadata_incomplete"]
    monkeypatch.setattr(study_storage, "MAX_ENTRIES", 1)
    assert study_storage.inventory(project.root)["scan_incomplete"]
    with pytest.raises(ValueError, match="identity"):
        study_storage.inventory(project.root, project_id="0" * 32)
    original = project.database.rename(tmp_path / "other.sqlite3")
    project.database.symlink_to(original)
    with pytest.raises(ValueError, match="linked"):
        study_storage.inventory(project.root)


def test_inventory_rejects_database_commit_during_file_walk(tmp_path, monkeypatch):
    project = ResearchProject.create(tmp_path / "live.loci-study", "Live")
    # WAL allows a writer to commit while the inventory keeps its old snapshot.
    with closing(sqlite3.connect(project.database)) as writer:
        assert writer.execute("PRAGMA journal_mode=WAL").fetchone()[0] == "wal"
        writer.execute("UPDATE metadata SET value=value || ' ' WHERE key='project'")
        writer.commit()
        scan = study_storage._scan

        def publish(root_fd, managed):
            writer.execute("UPDATE metadata SET value=value || ' ' WHERE key='project'")
            writer.commit()
            return scan(root_fd, managed)

        monkeypatch.setattr(study_storage, "_scan", publish)
        with pytest.raises(ValueError, match="changed during inspection"):
            study_storage.inventory(project.root)
