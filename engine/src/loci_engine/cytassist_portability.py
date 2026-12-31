"""Stream explicitly included CytAssist originals and reconstruct their checked sparse indexes."""

import hashlib
import os
import shutil
from contextlib import ExitStack
from pathlib import Path

from .export import _fsync_directory
from .research_project import SHA_PATTERN, canonical_json, parse_json
from .windows_paths import local_io_path

SCHEMA = "loci.study-interchange/v3"
DIRECTORY = "cytassist-originals"
SUFFIX = {"histology": "png", "matrix": "h5", "positions": "csv", "scalefactors": "json"}
MEDIA = "application/octet-stream"


def role_limit(role):
    from .research_cytassist import ROLE_LIMITS

    return (64 << 20) if role == "histology" else ROLE_LIMITS[role]


def original_size(path, role):
    from .research_cytassist import signature

    return signature(path, role_limit(role))[2]


def filename(section, role):
    hashes = section["input_sha256"]
    if (
        not isinstance(hashes, dict)
        or set(hashes) != set(SUFFIX)
        or not isinstance(hashes[role], str)
        or not SHA_PATTERN.fullmatch(hashes[role])
    ):
        raise ValueError("Invalid spatial input fingerprint")
    return f"{DIRECTORY}/{hashes[role]}.{SUFFIX[role]}"


def originals(project, documents):
    from . import research_cytassist as spatial

    paths = {}
    with project.connection() as db:
        for doc in documents:
            if doc["kind"] != spatial.KIND:
                continue
            section, _ = spatial.section_metadata(project, db, doc["id"])
            linked = spatial.verified_input_paths(project, db, section)
            image = project.source(section["source_id"])["private_path"]
            for role, path in dict(linked, histology=image).items():
                paths[filename(section, role)] = (Path(path), role)
    return paths


def stream_checked(incoming, outgoing, size, digest):
    remaining = size
    actual = hashlib.sha256()
    while remaining:
        block = incoming.read(min(1 << 20, remaining))
        if not block:
            raise ValueError("Truncated portable member")
        actual.update(block)
        outgoing.write(block)
        remaining -= len(block)
    if incoming.read(1) or actual.hexdigest() != digest:
        raise ValueError("Portable member differs from its registered fingerprint")


def archive_original(path, role, member, outgoing):
    from . import research_cytassist as spatial

    with ExitStack() as stack:
        stream, before = spatial.open_input(stack, path, role_limit(role))
        stream_checked(stream, outgoing, member["size_bytes"], member["sha256"])
        if before != spatial.signature(path, role_limit(role)):
            raise ValueError("CytAssist original changed during export")


def restore(project, target, wrapper, documents, members, archive):
    from . import research_cytassist as spatial
    from .cytassist_view import check_selection, get_view
    from .research_interchange import relink_interchanged_source

    sections = [d for d in documents if d["kind"] == spatial.KIND]
    expected = {filename(d["data"]["section"], role): role for d in sections for role in SUFFIX}
    if not 1 <= len(sections) <= 64 or set(members) != set(expected):
        raise ValueError("CytAssist archive requires exactly the registered section originals")
    for doc in documents:
        if doc["kind"] in (spatial.KIND, "cytassist_view") and set(doc) != {
            "kind",
            "id",
            "revision",
            "updated_at",
            "data",
        }:
            raise ValueError("Unsupported CytAssist envelope")
        if doc["kind"] == "cytassist_view" and doc["id"] != project.meta["project_id"]:
            raise ValueError("Saved CytAssist view belongs to another study")
    original_bytes = sum(m["size_bytes"] for m in members.values())
    if original_bytes + project.database.stat().st_size > project.meta["disk_budget_bytes"]:
        raise ValueError("CytAssist originals exceed the study storage budget")
    # Relinking requires inputs outside the study. On Windows the final study
    # stage is locked against directory moves, so allow for two verified copies.
    if os.name == "nt" and shutil.disk_usage(project.root).free < 2 * original_bytes:
        raise ValueError("Insufficient space for staging and verifying CytAssist originals")

    def write_originals(root):
        local_io_path(root / DIRECTORY).mkdir(mode=0o700)
        for name, role in expected.items():
            member = members[name]
            if member["sha256"] != Path(name).stem or member["size_bytes"] > role_limit(role):
                raise ValueError("CytAssist original violates its fingerprint or size bound")
            with archive.open(name) as src, local_io_path(root / name).open("xb") as dest:
                stream_checked(src, dest, member["size_bytes"], member["sha256"])
                dest.flush()
                os.fsync(dest.fileno())
        _fsync_directory(root / DIRECTORY)

    write_originals(wrapper)
    linked = set()
    for doc in sections:
        section = doc["data"]["section"]
        sid = section["source_id"]
        if sid not in linked:
            relink_interchanged_source(project, sid, wrapper / filename(section, "histology"))
            linked.add(sid)
        req = {
            key: section[key]
            for key in (
                "source_id",
                "section_id",
                "sample_id",
                "library_id",
                "space_ranger_version",
            )
        }
        for role in spatial.ROLE_LIMITS:
            req[role + "_path"] = str(wrapper / filename(section, role))
        rebuilt = spatial.import_section(project, req, reserved_original_bytes=original_bytes)[
            "section"
        ]
        with project.connection() as db:
            _, catalog_hash = spatial.section_metadata(project, db, rebuilt["id"])
        data = {
            "schema": "loci.cytassist-section/v1",
            "section": rebuilt,
            "catalog_sha256": catalog_hash,
        }
        if (
            doc["revision"] != 1
            or doc["id"] != rebuilt["id"]
            or doc["data"] != dict(data, record_sha256=spatial.digest(data))
        ):
            raise ValueError("Rebuilt CytAssist index disagrees with archived section")
        with project.connection() as db:
            db.execute(
                "UPDATE documents SET record=? WHERE kind=? AND id=?",
                (canonical_json(doc), spatial.KIND, doc["id"]),
            )
    from .cytassist_counts import verify_archived_counts

    verify_archived_counts(project, documents)
    saved = get_view(project)["view"]
    if saved is not None:
        check_selection(project, saved)
    if (
        original_bytes
        + project.database.stat().st_size
        + sum(p.stat().st_size for p in project._iter_artifact_paths())
        > project.meta["disk_budget_bytes"]
    ):
        raise ValueError("Restored CytAssist study exceeds disk budget")
    if os.name == "nt":
        # Re-read from the same pinned archive, never from unchecked scratch.
        write_originals(project.root)
    else:
        (wrapper / DIRECTORY).rename(project.root / DIRECTORY)
    with project.connection() as db:
        relocate(db, wrapper, target, linked)


def relocate(db, previous, target, source_ids):
    """Rebase only the private locators for managed content under the old root."""
    for sid in source_ids:
        row = db.execute("SELECT record FROM sources WHERE id=?", (sid,)).fetchone()
        record = parse_json(row[0])
        path = Path(record.get("private_path", ""))
        if path.parent == previous / DIRECTORY:
            record["private_path"] = str(target / DIRECTORY / path.name)
            db.execute("UPDATE sources SET record=? WHERE id=?", (canonical_json(record), sid))
    for sid, raw in db.execute("SELECT section,paths FROM cytassist_private").fetchall():
        paths = parse_json(raw)
        for role, value in paths.items():
            path = Path(value)
            if path.parent == previous / DIRECTORY:
                paths[role] = str(target / DIRECTORY / path.name)
        db.execute(
            "UPDATE cytassist_private SET paths=? WHERE section=?", (canonical_json(paths), sid)
        )


def managed_inputs(project, writer):
    """Resolve each study-owned original once, including shared histology."""
    if not writer.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='cytassist_private'"
    ).fetchone():
        return {}, set()
    from . import research_cytassist as spatial

    expected = {}
    source_ids = set()
    for sid, raw in writer.execute("SELECT section,paths FROM cytassist_private"):
        section, _ = spatial.section_metadata(project, writer, sid)
        source_ids.add(section["source_id"])
        paths = dict(
            parse_json(raw), histology=project.source(section["source_id"])["private_path"]
        )
        for role, value in paths.items():
            path = Path(value)
            if path.is_relative_to(project.root):
                name = filename(section, role)
                if path != project.root / name:
                    raise ValueError("Invalid managed CytAssist locator")
                expected[name] = role
    return expected, source_ids


def copy_managed(project, staging, target, writer, budget):
    """Copy referenced managed bytes only. Linked section inputs remain external."""
    expected, source_ids = managed_inputs(project, writer)
    if not expected:
        return
    local_io_path(staging / DIRECTORY).mkdir(mode=0o700)
    for name, role in expected.items():
        path = project.root / name
        size = original_size(path, role)
        budget -= size
        if budget < 0:
            raise ValueError("Managed CytAssist originals exceed Save as budget")
        with local_io_path(staging / name).open("xb") as dest:
            archive_original(path, role, {"size_bytes": size, "sha256": path.stem}, dest)
            dest.flush()
            os.fsync(dest.fileno())
    _fsync_directory(staging / DIRECTORY)
    relocate(writer, project.root, target, source_ids)
