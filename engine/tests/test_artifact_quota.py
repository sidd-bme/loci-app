"""Allocation gates for immutable arrays and tiled object indexes."""

import os
from pathlib import Path

import numpy as np
import pytest

from loci_engine.research_project import ResearchProject
from loci_engine.research_tiled_store import ObjectTableWriter


def test_quota_counts_each_regular_name_and_observes_in_place_growth(tmp_path):
    project = ResearchProject.create(tmp_path / "quota.loci-study", "Quota")
    unreferenced = project.arrays / "unreferenced"
    unreferenced.write_bytes(b"abc")
    os.link(unreferenced, project.arrays / "second-name")
    nested = project.arrays / "nested"
    nested.mkdir()
    (nested / "child").write_bytes(b"excluded")
    assert project.artifact_bytes_used() == 6
    unreferenced.write_bytes(b"abcd")
    assert project.artifact_bytes_used() == 8


@pytest.mark.skipif(os.name == "nt", reason="Uses POSIX symlinks and FIFO")
def test_quota_skips_symlink_targets_and_special_files(tmp_path):
    project = ResearchProject.create(tmp_path / "quota.loci-study", "Quota")
    external = tmp_path / "outside"
    external.write_bytes(b"not part of this study")
    (project.arrays / "link").symlink_to(external)
    (project.arrays / "dangling").symlink_to(tmp_path / "missing")
    cyclic = project.arrays / "cycle"
    cyclic.symlink_to(cyclic)
    os.mkfifo(project.arrays / "fifo")
    assert project.artifact_bytes_used() == 0


def test_quota_skips_vanished_entries_and_propagates_metadata_errors(tmp_path, monkeypatch):
    project = ResearchProject.create(tmp_path / "quota.loci-study", "Quota")
    unstable = project.arrays / "unstable"
    unstable.touch()
    (project.arrays / "regular").write_bytes(b"abcd")
    original_lstat = Path.lstat

    def query(path):
        if path == unstable:
            raise error
        return original_lstat(path)

    error = FileNotFoundError()
    monkeypatch.setattr(Path, "lstat", query)
    assert project.artifact_bytes_used() == 4
    error = PermissionError()
    with pytest.raises(PermissionError):
        project.store_array(np.array([7], dtype=np.uint8))


def test_array_admission_recounts_orphans_even_on_duplicate_writes(tmp_path):
    project = ResearchProject.create(tmp_path / "quota.loci-study", "Quota")
    values = np.array([7, 9], dtype=np.uint16)
    stored = project.store_array(values)
    quota = stored["bytes"] + values.nbytes + 4096
    project.meta["disk_budget_bytes"] = quota
    assert project.store_array(values) == stored
    (project.arrays / "orphan").write_bytes(b"x")
    with pytest.raises(ValueError, match="artifact budget reached"):
        project.store_array(values)
    assert project.artifact_bytes_used() == stored["bytes"] + 1


def test_object_index_rechecks_quota_before_publication(tmp_path):
    project = ResearchProject.create(tmp_path / "quota.loci-study", "Quota")
    project.meta["disk_budget_bytes"] = 8192
    with ObjectTableWriter(project, page_size=4096) as writer:
        (project.arrays / "orphan").write_bytes(b"x")
        with pytest.raises(ValueError, match="artifact budget reached"):
            writer.finalize()
    assert sorted(p.name for p in project.arrays.iterdir()) == ["orphan"]
    with pytest.raises(ValueError, match="budget cannot hold an object table"):
        ObjectTableWriter(project, page_size=4096)
