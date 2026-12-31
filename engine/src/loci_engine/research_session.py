"""Atomic local Save as for linked sources and managed study contents."""

from __future__ import annotations

import errno
import hashlib
import os
import shutil
import sqlite3
import stat
import tempfile
from contextlib import closing
from pathlib import Path

from .export import _fsync_directory, _rename_noreplace
from .file_fingerprint import _sha256_file_stable
from .research_project import (
    MAX_JSON_BYTES,
    ResearchProject,
    _internal_windows_path,
    canonical_json,
    parse_json,
)

CHUNK_BYTES = 1024 * 1024
MAX_FILES = 100_000


def _cleanup_missing_entry(function, path, error_info) -> None:
    # macOS can remove an AppleDouble sidecar when its paired entry is deleted.
    # rmtree may already have listed that sidecar; only its disappearance is safe
    # to ignore. Other cleanup errors must remain visible with the save failure.
    if not isinstance(error_info[1], FileNotFoundError):
        raise error_info[1]


def _plain_entry_identity(value: os.stat_result) -> tuple[int, int, int]:
    if getattr(value, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise ValueError("Study data contains a linked or non-plain entry")
    return value.st_dev, value.st_ino, value.st_mode


def _plain_file_identity(value: os.stat_result) -> tuple[int, int, int, int, int, int]:
    """Return fields stable across an unchanged Windows file handle."""

    return (
        value.st_dev,
        value.st_ino,
        value.st_mode,
        value.st_size,
        value.st_mtime_ns,
        0 if os.name == "nt" else value.st_ctime_ns,
    )


def _plain_directory_snapshot(
    source: Path,
) -> tuple[
    tuple[int, int, int], list[tuple[Path, os.stat_result]], dict[str, tuple[int, int, int]]
]:
    status = source.lstat()
    if not stat.S_ISDIR(status.st_mode):
        raise ValueError("Study data directories must be plain and unlinked")
    entries = []
    with os.scandir(source) as directory:
        for entry in directory:
            if len(entries) >= MAX_FILES:
                raise ValueError("Study entry count exceeds the bounded Save as budget")
            # Windows directory enumeration omits file and volume IDs. Compare
            # a fresh, non-following path stat with the opened file handle.
            item = Path(entry.path)
            entries.append((item, item.lstat()))
    identities = {item.name: _plain_entry_identity(value) for item, value in entries}
    return _plain_entry_identity(status), entries, identities


def _upgrade_database(writer: sqlite3.Connection, project_id: str) -> None:
    """Update only the staged backup, inside the caller's write transaction."""
    writer.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, MAX_JSON_BYTES + 4096)
    if writer.execute("PRAGMA integrity_check(1)").fetchone() != ("ok",):
        raise ValueError("Study database failed SQLite integrity verification")
    if writer.execute(
        "SELECT 1 FROM sqlite_schema WHERE type IN ('trigger','view') LIMIT 1"
    ).fetchone():
        raise ValueError("Unexpected database schema objects in legacy study")
    if writer.execute(
        "SELECT 1 FROM results WHERE json_extract(record,'$.schema') "
        "IS NOT 'loci.research-result/v1' LIMIT 1"
    ).fetchone():
        raise ValueError("Unexpected result schema in legacy study")
    for kind, identity, revision, raw in writer.execute(
        "SELECT kind,id,revision,record FROM documents"
    ):
        document = parse_json(raw)
        if (document.get("kind"), document.get("id"), document.get("revision")) != (
            kind,
            identity,
            revision,
        ):
            raise ValueError("Legacy document revision or identity is inconsistent")
    meta = parse_json(
        writer.execute("SELECT value FROM metadata WHERE key='project'").fetchone()[0]
    )
    if (
        writer.execute("PRAGMA user_version").fetchone() != (1,)
        or meta.get("schema") != "loci.study/v1"
        or meta.get("project_id") != project_id
    ):
        raise ValueError("Legacy study identity changed before upgrade")
    meta["schema"] = "loci.study/v2"
    writer.execute("UPDATE metadata SET value=? WHERE key='project'", (canonical_json(meta),))
    writer.execute("PRAGMA user_version=2")


def clone_study(
    project: ResearchProject, destination: str | Path, *, upgrade_v1: bool = False
) -> ResearchProject:
    requested = Path(destination).expanduser()
    if not requested.is_absolute() or not requested.name.lower().endswith(".loci-study"):
        raise ValueError("Choose an absolute .loci-study destination")
    parent = requested.parent.resolve(strict=True)
    if upgrade_v1:
        if project.schema_version != 1:
            raise ValueError("Upgrade requires a schema 1 study")
        if parent != requested.parent or any(
            p.name.lower().endswith((".loci-study", ".zarr")) for p in (parent, *parent.parents)
        ):
            raise ValueError("Choose a plain destination folder outside study and image stores")
    target = parent / requested.name
    if target.exists() or target.is_symlink() or target.is_relative_to(project.root):
        raise ValueError("Choose an absent destination outside the current study")
    project._check_layout()
    budget = project.meta["disk_budget_bytes"]
    if upgrade_v1:
        from .research_interchange import MAX_ARCHIVE_BYTES

        if type(budget) is not int or not 0 < budget <= MAX_ARCHIVE_BYTES:
            raise ValueError("Invalid legacy study copy budget")
    files = 0
    copied = 0
    staging = None
    staging_identity = None
    model_packages: list[tuple[Path, dict]] = []

    def copy_tree(source: Path, output: Path, *, training=False, artifacts=False) -> None:
        nonlocal files, copied
        source_fs = _internal_windows_path(source) if artifacts else source
        output_fs = _internal_windows_path(output) if artifacts else output
        before, entries, before_entries = _plain_directory_snapshot(source_fs)
        output_fs.mkdir(mode=0o700)
        for item, status in entries:
            files += 1
            if files > MAX_FILES:
                raise ValueError("Study entry count exceeds the bounded Save as budget")
            if stat.S_ISDIR(status.st_mode):
                if _plain_entry_identity(item.lstat()) != _plain_entry_identity(status):
                    raise ValueError("Study data changed during Save as")
                copy_tree(source / item.name, output / item.name, training=training)
                continue
            if not stat.S_ISREG(status.st_mode) or (training and status.st_nlink != 1):
                raise ValueError("Study data contains a linked or non-plain entry")
            copied += status.st_size
            if files > MAX_FILES or copied > budget:
                raise ValueError("Study exceeds the bounded Save as budget")
            descriptor = os.open(item, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
            digest = hashlib.sha256()
            destination_item = output_fs / item.name
            with (
                os.fdopen(descriptor, "rb") as incoming,
                destination_item.open("xb") as outgoing,
            ):
                actual = os.fstat(incoming.fileno())
                if (actual.st_dev, actual.st_ino) != (status.st_dev, status.st_ino):
                    raise ValueError("Study data changed during Save as")
                while block := incoming.read(CHUNK_BYTES):
                    digest.update(block)
                    outgoing.write(block)
                    if incoming.tell() > status.st_size:
                        raise ValueError("Study data grew during Save as")
                outgoing.flush()
                os.fsync(outgoing.fileno())
                after = os.fstat(incoming.fileno())
            os.chmod(destination_item, 0o600)
            if _plain_file_identity(after) != _plain_file_identity(status) or _plain_file_identity(
                item.lstat()
            ) != _plain_file_identity(status):
                raise ValueError("Study data changed during Save as")
            if (upgrade_v1 or training) and _sha256_file_stable(
                destination_item, reject_symlink=True
            ) != (
                digest.hexdigest(),
                status.st_size,
            ):
                raise ValueError("Staged file differs from the original")
            if artifacts and digest.hexdigest() != item.stem:
                raise ValueError("Study artifact failed its content identity")
        _fsync_directory(output)
        after, _, after_entries = _plain_directory_snapshot(source_fs)
        if after != before or after_entries != before_entries:
            raise ValueError("Study data directory changed during Save as")

    try:
        # Hold the writer reservation through publication. SQLite backup uses a
        # separate read connection; it snapshots a database with no active writer.
        with project.connection() as guard:
            guard.execute("BEGIN IMMEDIATE")
            if upgrade_v1:
                guard.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, MAX_JSON_BYTES + 4096)
                database_identity = _plain_entry_identity(project.database.lstat())
                for source_id, record in guard.execute("SELECT id, record FROM sources"):
                    source = parse_json(record)
                    if source.get("id") != source_id:
                        raise ValueError("Legacy source identity is inconsistent")
                    medical = source.get("private_medical_selection")
                    zarr = source.get("private_zarr_selection", {}).get("path")
                    for location in (medical, zarr):
                        if isinstance(location, str) and parent.is_relative_to(Path(location)):
                            raise ValueError("Choose a destination outside registered image stores")
            jobs = (parse_json(row[0]) for row in guard.execute("SELECT record FROM jobs"))
            if any(job.get("state") in {"queued", "running", "cancelling"} for job in jobs):
                raise ValueError("Wait for or cancel active jobs before Save as")
            staging = Path(tempfile.mkdtemp(prefix=".loci-save-", dir=parent))
            staging_identity = ResearchProject._directory_identity(staging)
            with (
                closing(sqlite3.connect(project.database)) as reader,
                closing(sqlite3.connect(staging / "study.sqlite3")) as writer,
            ):
                if upgrade_v1:
                    pages = guard.execute("PRAGMA page_count").fetchone()[0]
                    copied = pages * guard.execute("PRAGMA page_size").fetchone()[0]
                    if copied > budget:
                        raise ValueError("Study database exceeds the copy budget")
                reader.backup(writer, pages=256)
                writer.execute("PRAGMA trusted_schema=OFF")
                writer.execute("BEGIN IMMEDIATE")
                if upgrade_v1:
                    _upgrade_database(writer, project.meta["project_id"])
                # An invitation belongs to the original study session, even though
                # Save as retains the scientific project ID and historical records.
                writer.execute("DELETE FROM documents WHERE kind='training_offer'")
                from .agent_sessions import detach_copied_access

                detach_copied_access(writer)
                # Only managed model package roots relocate. External source
                # locators, provenance, identities and revisions stay exact.
                for row in writer.execute(
                    "SELECT id,record FROM documents WHERE kind='model' ORDER BY rowid"
                ):
                    document = parse_json(row[1])
                    path = document["data"].get("private_path")
                    if path is None:
                        continue
                    original = Path(path)
                    if (
                        not original.is_absolute()
                        or ".." in original.parts
                        or original.is_symlink()
                        or not original.is_dir()
                        or original.resolve(strict=True) != original
                        or original.parent != project.root / "models"
                    ):
                        raise ValueError("Managed model locator escaped its study")
                    from .research_models import _managed_package
                    from .workbench import Workbench

                    _, package = _managed_package(Workbench(project), row[0])
                    model_packages.append(
                        (original.relative_to(project.root), package.public_record())
                    )
                    document["data"]["private_path"] = str(
                        target / original.relative_to(project.root)
                    )
                    writer.execute(
                        "UPDATE documents SET record=? WHERE kind='model' AND id=?",
                        (canonical_json(document), row[0]),
                    )
                writer.commit()
            copy_tree(project.arrays, staging / "artifacts", artifacts=True)
            if (project.root / "models").exists() or (project.root / "models").is_symlink():
                copy_tree(project.root / "models", staging / "models")
            training = project.root / "training-v1"
            if training.exists() or training.is_symlink():
                copy_tree(training, staging / "training-v1", training=True)
            if model_packages:
                from .research_models import inspect_model_package

                for relative, expected in model_packages:
                    if inspect_model_package(staging / relative).public_record() != expected:
                        raise ValueError("Saved model package identity changed")
            clone = ResearchProject(staging)
            from .cytassist_portability import copy_managed

            with clone.connection() as verification:
                if verification.execute(
                    "SELECT 1 FROM documents WHERE kind GLOB 'training_*' LIMIT 1"
                ).fetchone():
                    from .training_runs import verify_saved_copy

                    verify_saved_copy(clone)
                copy_managed(
                    project,
                    staging,
                    target,
                    verification,
                    budget - copied - (0 if upgrade_v1 else clone.database.stat().st_size),
                )
                for (result_id,) in verification.execute("SELECT id FROM results"):
                    result = clone.result(result_id)
                    if upgrade_v1:
                        if (
                            result["id"] != result_id
                            or clone.source(result["source_id"])["sha256"]
                            != result["source_sha256"]
                        ):
                            raise ValueError("Legacy result identity or source binding is invalid")
                        clone.review_history(result_id)
                    if result.get("schema") == "loci.research-result/v2":
                        from .research_tiled_store import validate_grid

                        for grid in result["arrays"].values():
                            validate_grid(clone, grid, verify=True)
                    else:
                        for artifact in result["arrays"].values():
                            clone.verify_array(artifact)
            project._check_layout()
            if upgrade_v1 and _plain_entry_identity(project.database.lstat()) != database_identity:
                raise ValueError("Source study database changed during upgrade")
            os.chmod(clone.database, 0o600)
            # Windows rejects fsync on a read-only CRT descriptor.
            with clone.database.open("rb+") as stream:
                os.fsync(stream.fileno())
            _fsync_directory(staging)
            if ResearchProject._directory_identity(staging) != staging_identity:
                raise ValueError("Save as staging directory identity changed")
            try:
                _rename_noreplace(staging, target)
            except OSError as error:
                if error.errno in {errno.ENOTSUP, errno.EOPNOTSUPP}:
                    raise ValueError(
                        "This destination drive does not support atomic study saving. "
                        "Choose a folder on an APFS drive or another filesystem that "
                        "supports atomic no-replace renaming."
                    ) from error
                raise
            _fsync_directory(parent)
        return ResearchProject(target)
    except BaseException as error:
        # Exclusively created staging tree; never target or original sources.
        try:
            if (
                staging is not None
                and staging.exists()
                and ResearchProject._directory_identity(staging) == staging_identity
            ):
                shutil.rmtree(_internal_windows_path(staging), onerror=_cleanup_missing_entry)
        except (OSError, ValueError) as cleanup_error:
            error.add_note(f"Save as staging cleanup failed: {cleanup_error}")
        raise
