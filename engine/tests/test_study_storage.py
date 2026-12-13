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
from loci_engine.research_project import ResearchProject, canonical_json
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
        "training": 0,
        "remote_cache": 13,
        "staging": 17,
        "other": artifact_bytes,
    }
    assert report["training_breakdown"] == {"weights": 0, "checkpoints": 0, "other": 0}
    assert report["study_bytes"] == sum(report["categories"].values())
    assert report["scan_incomplete"] and report["skipped_entries"] == 1
    assert report["artifact_reconciliation"] == {
        "status": "unavailable",
        "reason": "scan_incomplete",
    }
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
    assert "Saved result file comparison unavailable" in human
    assert "Matching length" not in human
    assert str(tmp_path) not in human


@pytest.fixture
def revisions(tmp_path):
    project = ResearchProject.create(tmp_path / "revisions.loci-study", "Revisions")
    source_path = tmp_path / "synthetic.tif"
    source_path.write_bytes(b"generated")
    source = project.register_source(source_path, hashlib.sha256(b"generated").hexdigest(), {})
    first = np.arange(6, dtype=np.uint8)
    original = project.save_result(
        source_id=source["id"],
        kind="test",
        provenance={},
        arrays={"first": first, "repeated": first, "second": first[:3]},
    )
    revised = project.save_result(
        source_id=source["id"],
        kind="test",
        provenance={},
        parent_id=original["id"],
        arrays={"first": first, "third": first[:4]},
    )
    return project, original, revised


def test_all_saved_results_contribute_beyond_the_display_limit(tmp_path):
    project = ResearchProject.create(tmp_path / "smaller.loci-study", "Older", schema_version=1)
    path = tmp_path / "input.tif"
    path.write_bytes(b"generated")
    source = project.register_source(path, hashlib.sha256(b"generated").hexdigest(), {})
    for n in range(study_storage.TOP + 2):
        project.save_result(
            source_id=source["id"],
            kind="test",
            provenance={},
            arrays={"image": np.arange(n + 1, dtype=np.uint16)},
        )
    report = study_storage.inventory(project.root)
    comparison = report["artifact_reconciliation"]
    assert len(report["largest_results"]) == study_storage.TOP
    assert (
        comparison["declared"]
        == comparison["matched"]
        == {
            "files": study_storage.TOP + 2,
            "bytes": sum(item.stat().st_size for item in project.arrays.iterdir()),
        }
    )
    assert comparison["outside_results"] == {"files": 0, "bytes": 0}


def test_compares_unique_files_across_revisions_and_distinguishes_other_uses(
    revisions, capsys, monkeypatch
):
    project, original, revised = revisions
    first, second, third = (
        project.arrays / (item["sha256"] + ".npy")
        for item in (
            original["arrays"]["first"],
            original["arrays"]["second"],
            revised["arrays"]["third"],
        )
    )
    a, b, c = (item.stat().st_size for item in (first, second, third))
    compared = study_storage.inventory(project.root)["artifact_reconciliation"]
    assert compared == {
        "status": "compared",
        "declared": {"files": 3, "bytes": a + b + c},
        "shared_files": 1,
        "matched": {"files": 3, "bytes": a + b + c},
        "missing": {"files": 0, "bytes": 0},
        "size_mismatch": {"files": 0, "declared_bytes": 0, "observed_bytes": 0},
        "outside_results": {"files": 0, "bytes": 0},
    }

    # Losing a shared file counts once. A present zero-length file is different.
    first.rename(project.root.parent / "unavailable.npy")
    second.write_bytes(b"")
    # A staged array can exist before publication. An index name with the same
    # digest as the missing array cannot satisfy that array's declaration.
    staged = project.store_array(np.ones(7, dtype=np.uint32))
    first.with_suffix(".sqlite3").write_bytes(b"index")
    (project.arrays / "notes.npy").write_bytes(b"unrelated")
    for directory in ("models", ".remote-results", ".array-pending", "artifacts/nested"):
        dest = project.root / directory
        dest.mkdir()
        (dest / first.name).write_bytes(b"different scope")
    before = {p: p.read_bytes() for p in project.root.rglob("*") if p.is_file()}
    monkeypatch.setattr(ResearchProject, "load_array", lambda *_: pytest.fail("Read a payload"))
    report = dispatch_research(
        "research_study_storage",
        {
            "project": str(project.root),
            "project_id": project.meta["project_id"],
        },
    )
    assert report["artifact_reconciliation"] == {
        **compared,
        "matched": {"files": 1, "bytes": c},
        "missing": {"files": 1, "bytes": a},
        "size_mismatch": {"files": 1, "declared_bytes": b, "observed_bytes": 0},
        "outside_results": {"files": 2, "bytes": staged["bytes"] + 5},
    }
    assert report["categories"]["arrays"] == c + staged["bytes"]
    assert report["categories"]["result_indices"] == 5
    assert report["categories"]["other"] == len(b"unrelateddifferent scope")
    assert report["study_bytes"] == sum(map(len, before.values()))
    assert {row["bytes"] for row in report["largest_results"]} == {a + b, a + c}
    assert main(["storage", "--project", str(project.root), "--json"]) == 0
    output = capsys.readouterr().out
    assert json.loads(output) == report
    assert main(["storage", "--project", str(project.root), "--plain"]) == 0
    plain = capsys.readouterr().out
    assert "Matching length" in plain and "Size differs" in plain and "Missing" in plain
    assert "Outside saved results" in plain and "Keep these files in place" in plain
    assert "File contents were not checked" in plain
    for value in (str(project.root), first.stem, staged["sha256"], "notes.npy", "orphan"):
        assert value not in output + plain
    assert before == {p: p.read_bytes() for p in project.root.rglob("*") if p.is_file()}


@pytest.mark.parametrize(
    "limit",
    [
        "MAX_METADATA_BYTES",
        "MAX_METADATA_ROWS",
        "MAX_ARTIFACT_REFERENCES",
        "MAX_ENTRIES",
        "FILE_SCAN_SECONDS",
    ],
)
def test_partial_scans_never_report_files_missing_or_outside_results(revisions, monkeypatch, limit):
    project, *_ = revisions
    monkeypatch.setattr(study_storage, limit, 0 if limit == "FILE_SCAN_SECONDS" else 1)
    report = study_storage.inventory(project.root)
    metadata = limit in {"MAX_METADATA_BYTES", "MAX_METADATA_ROWS", "MAX_ARTIFACT_REFERENCES"}
    assert report["metadata_incomplete"] is metadata
    assert report["scan_incomplete"] is not metadata
    assert report["artifact_reconciliation"] == {
        "status": "unavailable",
        "reason": "metadata_limit" if metadata else "scan_incomplete",
    }


def _replace_result(project, record):
    record.pop("revision_hash")
    record["revision_hash"] = hashlib.sha256(canonical_json(record).encode()).hexdigest()
    with project.connection() as db:
        db.execute("UPDATE results SET record=? WHERE id=?", (canonical_json(record), record["id"]))


@pytest.mark.parametrize("within_result", [True, False])
def test_inconsistent_declarations_are_not_observed_size_mismatches(
    revisions, within_result, capsys
):
    project, original, revised = revisions
    record = original if within_result else revised
    record["arrays"]["first"]["bytes"] += 1
    _replace_result(project, record)
    report = study_storage.inventory(project.root)
    assert report["metadata_incomplete"]
    assert report["artifact_reconciliation"] == {
        "status": "unavailable",
        "reason": "conflicting_sizes",
    }
    assert main(["storage", "--project", str(project.root), "--plain"]) == 0
    plain = capsys.readouterr().out
    assert "Saved results disagree" in plain and "Size differs" not in plain


@pytest.mark.parametrize(
    "problem",
    [
        "zero",
        "boolean",
        "bad_digest",
        "bad_shape",
        "unsupported",
        "stale_hash",
        "corrupt_json",
    ],
)
def test_invalid_result_is_not_silently_omitted(revisions, problem):
    project, _, record = revisions
    item = record["arrays"]["third"]
    if problem in {"stale_hash", "corrupt_json"}:
        record["revision_hash"] = "e" * 64
        raw = canonical_json(record) if problem == "stale_hash" else '{"private":"/private/hidden"'
        with project.connection() as db:
            db.execute("UPDATE results SET record=? WHERE id=?", (raw, record["id"]))
    else:
        if problem == "unsupported":
            record["schema"] = "loci.research-result/v99"
        else:
            item.update(
                {
                    "zero": {"bytes": 0},
                    "boolean": {"bytes": True},
                    "bad_digest": {"sha256": "/private/hidden"},
                    "bad_shape": {"shape": [False]},
                }[problem]
            )
        _replace_result(project, record)
    report = study_storage.inventory(project.root)
    assert report["metadata_incomplete"] and not report["scan_incomplete"]
    assert report["artifact_reconciliation"] == {
        "status": "unavailable",
        "reason": "invalid_metadata",
    }
    assert "/private" not in json.dumps(report)


@pytest.mark.parametrize("change", ["truncate", "swap_directory", "replace_link", "new_file"])
def test_recheck_detects_artifact_changes_after_listing(revisions, monkeypatch, change):
    project, *_ = revisions
    scan = study_storage._scan
    file = next(project.arrays.glob("*.npy"))
    outside = project.root.parent / "outside"
    outside.write_bytes(b"outside")

    def race(root, managed):
        observed = scan(root, managed)
        if change == "truncate":
            file.write_bytes(b"")
        elif change == "swap_directory":
            project.arrays.rename(project.root.parent / "previous")
            project.arrays.mkdir()
        elif change == "replace_link":
            file.rename(project.root.parent / "previous")
            file.symlink_to(outside)
        else:
            (project.arrays / ("e" * 64 + ".npy")).write_bytes(b"x")
        return observed

    monkeypatch.setattr(study_storage, "_scan", race)
    report = study_storage.inventory(project.root)
    assert report["scan_incomplete"]
    assert report["artifact_reconciliation"] == {
        "status": "unavailable",
        "reason": "scan_incomplete",
    }
    assert outside.read_bytes() == b"outside"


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
        assert (
            study_storage.inventory(project.root)["artifact_reconciliation"]["status"] == "compared"
        )
        scan = study_storage._scan

        def publish(root_fd, managed):
            writer.execute("UPDATE metadata SET value=value || ' ' WHERE key='project'")
            writer.commit()
            return scan(root_fd, managed)

        monkeypatch.setattr(study_storage, "_scan", publish)
        with pytest.raises(ValueError, match="changed during inspection"):
            study_storage.inventory(project.root)


def test_idle_wal_study_never_gains_journal_files(tmp_path):
    project = ResearchProject.create(tmp_path / "idle.loci-study", "Idle")
    with closing(sqlite3.connect(project.database)) as writer:
        assert writer.execute("PRAGMA journal_mode=WAL").fetchone()[0] == "wal"
    before = set(project.root.iterdir())
    assert before == {project.arrays, project.database}
    original = project.database.read_bytes()
    # SQLite may deny the private WAL lock on a read-only connection.
    try:
        report = study_storage.inventory(project.root)
    except ValueError as error:
        assert "could not be read safely" in str(error)
    else:
        assert report["artifact_reconciliation"]["declared"]["files"] == 0
    assert set(project.root.iterdir()) == before
    assert project.database.read_bytes() == original


def test_training_v1_breakdown_separates_weights_checkpoints_and_working_without_double_count(
    tmp_path, monkeypatch, capsys
):
    project = ResearchProject.create(tmp_path / "training.loci-study", "Training")
    source_path = tmp_path / "generated.tif"
    source_path.write_bytes(b"synth")
    source = project.register_source(
        source_path, hashlib.sha256(b"synth").hexdigest(), {}, name=str(source_path)
    )
    array = np.ones((3, 3), dtype=np.uint16)
    project.save_result(source_id=source["id"], kind="test", arrays={"image": array}, provenance={})
    artifact_bytes = next(project.arrays.iterdir()).stat().st_size

    run_a = "a" * 32
    run_b = "b" * 32
    ckpt_key = "c" * 32
    field_key = "d" * 32
    train_root = project.root / "training-v1"
    files = {
        # Retained model weights across two runs/imports.
        train_root / run_a / "output" / "weights.safetensors": bytes(101),
        train_root / run_b / "output" / "weights.safetensors": bytes(103),
        # Checkpoints inside output/.
        train_root / run_a / "output" / f"checkpoint-{ckpt_key}.safetensors": bytes(211),
        # Working, receipts, staged inputs, locks, remote return staging, and non-matching paths.
        train_root / run_a / "output" / "last.json": bytes(11),
        train_root / run_a / "output" / "worker.json": bytes(13),
        train_root / run_a / "output" / "progress.json": bytes(17),
        train_root / run_a / "output" / "complete.json": bytes(19),
        train_root / run_a / "output" / "training.lock": bytes(0),
        train_root / run_a / "output" / ("e" * 64 + ".npy"): bytes(23),
        train_root / run_a / "worker-plan.json": bytes(29),
        train_root / run_a / "remote.json": bytes(31),
        train_root / run_a / "fields.bin": bytes(37),
        train_root / run_a / f"error-{field_key}.json": bytes(41),
        train_root / run_a / "inputs" / "plan.json": bytes(43),
        train_root / run_a / "inputs" / "base.safetensors": bytes(47),
        train_root / run_a / "inputs" / f"{field_key}.safetensors": bytes(53),
        train_root / run_a / ".return-temp" / "return" / "weights.safetensors": bytes(59),
        train_root / run_b / "output" / "checkpoint-not-hex.safetensors": bytes(61),
        train_root / "not-a-run" / "output" / "weights.safetensors": bytes(67),
        train_root / "private-training-note.txt": bytes(71),
    }
    for path, content in files.items():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)

    expected_weights = 101 + 103
    expected_checkpoints = 211
    expected_other = sum(
        (11, 13, 17, 19, 0, 23, 29, 31, 37, 41, 43, 47, 53, 59, 61, 67, 71)
    )
    expected_training = expected_weights + expected_checkpoints + expected_other
    before = {p: p.read_bytes() for p in project.root.rglob("*") if p.is_file()}
    db_size = project.database.stat().st_size

    def unexpected(*_args, **_kwargs):
        pytest.fail("The inventory opened the native project or loaded an array")

    monkeypatch.setattr(ResearchProject, "__init__", unexpected)
    monkeypatch.setattr(ResearchProject, "load_array", unexpected)

    report = dispatch_research(
        "research_study_storage",
        {"project": str(project.root), "project_id": project.meta["project_id"]},
    )
    assert not report["scan_incomplete"] and report["skipped_entries"] == 0
    assert report["categories"] == {
        "originals": 0,
        "arrays": artifact_bytes,
        "result_indices": 0,
        "database": db_size,
        "models": 0,
        "training": expected_training,
        "remote_cache": 0,
        "staging": 0,
        "other": 0,
    }
    assert report["training_breakdown"] == {
        "weights": expected_weights,
        "checkpoints": expected_checkpoints,
        "other": expected_other,
    }
    assert sum(report["training_breakdown"].values()) == report["categories"]["training"]
    assert report["study_bytes"] == sum(report["categories"].values())
    assert report["study_bytes"] == sum(map(len, before.values()))
    assert report["artifact_reconciliation"]["status"] == "compared"
    assert report["artifact_reconciliation"]["outside_results"] == {"files": 0, "bytes": 0}

    assert main(["storage", "--project", str(project.root), "--json"]) == 0
    raw_json = capsys.readouterr().out
    assert json.loads(raw_json) == report
    assert main(["storage", "--project", str(project.root), "--plain"]) == 0
    plain = capsys.readouterr().out
    assert "training" in plain and str(expected_training) in plain
    for secret in (
        str(tmp_path),
        run_a,
        run_b,
        ckpt_key,
        field_key,
        "weights.safetensors",
        "private-training-note",
        "not-a-run",
    ):
        assert secret not in raw_json + plain
    assert before == {p: p.read_bytes() for p in project.root.rglob("*") if p.is_file()}


def test_training_v1_rejects_symlinks_detects_races_and_keeps_root_file_as_other(
    tmp_path, monkeypatch
):
    outside = tmp_path / "outside"
    outside.mkdir()
    secret_file = outside / "secret-weights.safetensors"
    secret_file.write_bytes(b"x" * 500)

    # A root-level regular file named training-v1 is not a training directory.
    plain_study = ResearchProject.create(tmp_path / "plain.loci-study", "Plain")
    (plain_study.root / "training-v1").write_bytes(b"stray")
    plain_report = study_storage.inventory(plain_study.root)
    assert plain_report["categories"]["training"] == 0
    assert plain_report["training_breakdown"] == {"weights": 0, "checkpoints": 0, "other": 0}
    assert plain_report["categories"]["other"] == 5

    # A symlinked training-v1 directory is skipped and never followed.
    linked_root = ResearchProject.create(tmp_path / "linked-root.loci-study", "LinkedRoot")
    (linked_root.root / "training-v1").symlink_to(outside, target_is_directory=True)
    linked_report = study_storage.inventory(linked_root.root)
    assert linked_report["scan_incomplete"] and linked_report["skipped_entries"] == 1
    assert linked_report["categories"]["training"] == 0
    assert linked_report["training_breakdown"] == {"weights": 0, "checkpoints": 0, "other": 0}
    assert "secret-weights" not in json.dumps(linked_report)

    # A symlinked weights file inside training-v1/<run>/output is skipped.
    linked_file = ResearchProject.create(tmp_path / "linked-file.loci-study", "LinkedFile")
    out_dir = linked_file.root / "training-v1" / ("1" * 32) / "output"
    out_dir.mkdir(parents=True)
    (out_dir / "weights.safetensors").symlink_to(secret_file)
    (out_dir / "complete.json").write_bytes(b"{}")
    file_report = study_storage.inventory(linked_file.root)
    assert file_report["scan_incomplete"] and file_report["skipped_entries"] == 1
    assert file_report["categories"]["training"] == 2
    assert file_report["training_breakdown"] == {"weights": 0, "checkpoints": 0, "other": 2}
    assert file_report["artifact_reconciliation"] == {
        "status": "unavailable",
        "reason": "scan_incomplete",
    }

    # Entry limits keep the partial training breakdown consistent with totals.
    monkeypatch.setattr(study_storage, "MAX_ENTRIES", 4)
    bounded = study_storage.inventory(linked_file.root)
    assert bounded["scan_incomplete"]
    assert sum(bounded["training_breakdown"].values()) == bounded["categories"]["training"]
    assert bounded["study_bytes"] == sum(bounded["categories"].values())
    assert secret_file.read_bytes() == b"x" * 500


def test_training_v1_detects_concurrent_directory_change_during_walk(tmp_path, monkeypatch):
    project = ResearchProject.create(tmp_path / "race.loci-study", "Race")
    out_dir = project.root / "training-v1" / ("2" * 32) / "output"
    out_dir.mkdir(parents=True)
    (out_dir / "weights.safetensors").write_bytes(b"abcd")

    original_entries = study_storage._PosixStorageDirectory.entries
    mutated = False

    def racing_entries(self):
        nonlocal mutated
        if not mutated and os.path.samestat(self.info(), out_dir.lstat()):
            mutated = True
            (out_dir / f"checkpoint-{'3' * 32}.safetensors").write_bytes(b"efghij")
        return original_entries(self)

    monkeypatch.setattr(study_storage._PosixStorageDirectory, "entries", racing_entries)
    report = study_storage.inventory(project.root)
    assert mutated
    assert report["scan_incomplete"]
    assert report["artifact_reconciliation"] == {
        "status": "unavailable",
        "reason": "scan_incomplete",
    }
    assert sum(report["training_breakdown"].values()) == report["categories"]["training"]
    assert report["study_bytes"] == sum(report["categories"].values())
