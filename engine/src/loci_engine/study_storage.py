"""Bounded metadata-only inventory of one native study."""

from __future__ import annotations

import heapq
import os
import sqlite3
import stat
import time
from contextlib import closing, contextmanager, nullcontext
from pathlib import Path
from types import SimpleNamespace
from typing import NamedTuple

from .cytassist_portability import SUFFIX, filename, role_limit
from .research_project import (
    ARRAY_NAME_PATTERN,
    ID_PATTERN,
    MAX_ARTIFACT_BYTES,
    MAX_JSON_BYTES,
    SHA_PATTERN,
    SUPPORTED_SCHEMAS,
    ResearchProject,
    checked_id,
    parse_json,
)

CATEGORIES = (
    "originals",
    "arrays",
    "result_indices",
    "database",
    "models",
    "training",
    "remote_cache",
    "staging",
    "other",
)
TRAINING_SUBCATEGORIES = ("weights", "checkpoints", "other")
DB_FILES = tuple("study.sqlite3" + suffix for suffix in ("", "-wal", "-shm", "-journal"))
STAGING = (".array-", ".objects-", ".table-staging-", ".large-components-")
MAX_ENTRIES = 250_000
MAX_DEPTH = 32
MAX_METADATA_BYTES = 64 << 20
MAX_METADATA_ROWS = 30_000
MAX_ARTIFACT_REFERENCES = 250_000
TOP = 8
FILE_SCAN_SECONDS = 5
METADATA_SECONDS = 4


class _Signature(NamedTuple):
    device: int
    inode: int
    size: int
    modified_ns: int
    changed_ns: int


def _signature(info):
    return _Signature(info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


@contextmanager
def _directory(name, parent=None):
    descriptor = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
    try:
        yield descriptor
    finally:
        os.close(descriptor)


@contextmanager
def _root_directory(root):
    # Anchor every component of the canonical location. The walk below never
    # constructs a pathname from a directory entry.
    descriptor = os.open(root.anchor, os.O_RDONLY | os.O_DIRECTORY)
    try:
        for name in root.parts[1:]:
            child = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=descriptor)
            os.close(descriptor)
            descriptor = child
        yield descriptor
    finally:
        os.close(descriptor)


class _PosixStorageDirectory:
    def __init__(self, descriptor):
        self.descriptor = descriptor

    def info(self):
        return os.fstat(self.descriptor)

    def entries(self):
        return os.scandir(self.descriptor)

    def entry_info(self, entry):
        return entry.stat(follow_symlinks=False)

    @contextmanager
    def child(self, entry):
        with _directory(entry.name, self.descriptor) as descriptor:
            yield _PosixStorageDirectory(descriptor)

    def database_info(self, name):
        return os.stat(name, dir_fd=self.descriptor, follow_symlinks=False)

    def hold_database(self, _names):
        return nullcontext()


@contextmanager
def _study_directory(requested):
    if not requested.is_absolute():
        raise ValueError("Choose an existing native study directory")
    if os.name == "nt":
        from .study_storage_windows import windows_study_directory

        with windows_study_directory(requested) as directory:
            yield requested, directory
        return
    if (
        not hasattr(os, "O_NOFOLLOW")
        or os.scandir not in os.supports_fd
        or os.stat not in os.supports_dir_fd
    ):
        raise ValueError("This platform does not support the safe study storage scan")
    if not stat.S_ISDIR(requested.lstat().st_mode):
        raise ValueError("Choose an existing native study directory")
    root = requested.resolve(strict=True)
    with _root_directory(root) as descriptor:
        yield root, _PosixStorageDirectory(descriptor)


def _database_files(directory):
    stats = {}
    device = directory.info().st_dev
    for name in DB_FILES:
        try:
            info = directory.database_info(name)
        except FileNotFoundError:
            if name == DB_FILES[0]:
                raise ValueError("Study database is missing") from None
        else:
            if not stat.S_ISREG(info.st_mode) or info.st_dev != device:
                raise ValueError("Study database or journal is linked or unavailable")
            # Reader coordination can change shared memory, but never its identity.
            stats[name] = (
                (info.st_dev, info.st_ino) if name == "study.sqlite3-shm" else _signature(info)
            )
    if ("study.sqlite3-wal" in stats) != ("study.sqlite3-shm" in stats):
        raise ValueError("Study journal changed during inspection. Refresh storage.")
    return stats


def _category(parts, managed):
    first, leaf = parts[0], parts[-1]
    if len(parts) == 1 and first in DB_FILES:
        return "database"
    if parts in managed:
        return "originals"
    if first == "models" and len(parts) > 1:
        return "models"
    if first == "training-v1" and len(parts) > 1:
        return "training"
    if first == ".remote-results" and len(parts) > 1:
        return "remote_cache"
    if first.startswith(STAGING):
        return "staging"
    if first == "artifacts" and len(parts) == 2:
        digest, _, extension = leaf.rpartition(".")
        if extension == "npy" and SHA_PATTERN.fullmatch(digest):
            return "arrays"
        if extension == "sqlite3" and SHA_PATTERN.fullmatch(digest):
            return "result_indices"
    return "other"


def _training_subcategory(parts):
    if (
        len(parts) == 4
        and parts[0] == "training-v1"
        and ID_PATTERN.fullmatch(parts[1])
        and parts[2] == "output"
    ):
        leaf = parts[3]
        if leaf == "weights.safetensors":
            return "weights"
        if (
            leaf.startswith("checkpoint-")
            and leaf.endswith(".safetensors")
            and ID_PATTERN.fullmatch(leaf[len("checkpoint-") : -len(".safetensors")])
        ):
            return "checkpoints"
    return "other"


class _ArtifactScan:
    def __init__(self, deadline):
        self.deadline = deadline
        self.directory = None
        self.files = {}

    def stable(self, root, declared):
        # Directory timestamps alone miss in-place truncation. Recheck the
        # bounded set of observed names relative to the same directory, using
        # the no-follow stat used for SQLite files on both platforms.
        if self.directory is None or time.monotonic() >= self.deadline:
            return False
        try:
            with root.child(SimpleNamespace(name="artifacts")) as directory:
                if _signature(directory.info()) != self.directory:
                    return False
                # Match the immutable object-table reader, even if the index
                # itself is missing. Sidecars still count as other study files.
                for name in declared:
                    if not name.endswith(".sqlite3"):
                        continue
                    for suffix in ("-wal", "-shm", "-journal"):
                        if time.monotonic() >= self.deadline:
                            return False
                        try:
                            directory.database_info(name + suffix)
                        except FileNotFoundError:
                            continue
                        return False
                for name, signature in self.files.items():
                    if time.monotonic() >= self.deadline:
                        return False
                    current = directory.database_info(name)
                    if not stat.S_ISREG(current.st_mode) or _signature(current) != signature:
                        return False
                return _signature(directory.info()) == self.directory
        except (OSError, ValueError):
            return False


def _scan(root, managed):
    totals = dict.fromkeys(CATEGORIES, 0)
    training = dict.fromkeys(TRAINING_SUBCATEGORIES, 0)
    seen_originals = {}
    skipped = 0
    incomplete = False
    entries = 0
    root_device = root.info().st_dev
    deadline = time.monotonic() + FILE_SCAN_SECONDS
    artifacts = _ArtifactScan(deadline)

    def walk(directory, prefix):
        nonlocal entries, skipped, incomplete
        before = _signature(directory.info())
        if prefix == ("artifacts",):
            artifacts.directory = before
        try:
            with directory.entries() as listing:
                for entry in listing:
                    if entries >= MAX_ENTRIES or time.monotonic() >= deadline:
                        incomplete = True
                        break
                    entries += 1
                    parts = (*prefix, entry.name)
                    try:
                        info = directory.entry_info(entry)
                        if info.st_dev != root_device:
                            skipped += 1
                        elif stat.S_ISREG(info.st_mode):
                            category = _category(parts, managed)
                            totals[category] += info.st_size
                            if category == "originals":
                                seen_originals[parts] = info.st_size
                            elif category == "training":
                                training[_training_subcategory(parts)] += info.st_size
                            elif category in ("arrays", "result_indices"):
                                artifacts.files[entry.name] = _signature(info)
                        elif stat.S_ISDIR(info.st_mode) and len(parts) < MAX_DEPTH:
                            with directory.child(entry) as child:
                                if os.path.samestat(info, child.info()):
                                    walk(child, parts)
                                else:
                                    skipped += 1
                        else:
                            skipped += 1
                    except (OSError, ValueError):
                        skipped += 1
        except OSError:
            skipped += 1
        if before != _signature(directory.info()):
            incomplete = True

    walk(root, ())
    return totals, training, seen_originals, skipped, incomplete, artifacts


def _label(value, fallback):
    # Display names can come from imported metadata. Keep only a bounded,
    # printable leaf label and never return a locator or arbitrary record.
    if not isinstance(value, str):
        return fallback
    leaf = value.replace("\\", "/").rsplit("/", 1)[-1]
    return "".join(char for char in leaf[:128] if char.isprintable()).strip() or fallback


def _valid_bytes(value):
    return type(value) is int and 0 <= value < 2**53


def _top(rows, limit=TOP):
    return heapq.nlargest(limit, rows, key=lambda row: row["bytes"])


class _MetadataBudget:
    def __init__(self, deadline):
        self.bytes = MAX_METADATA_BYTES
        self.rows = MAX_METADATA_ROWS
        self.references = MAX_ARTIFACT_REFERENCES
        self.deadline = deadline
        self.problem = None

    def records(self, db, table):
        for identity, encoded_bytes, raw in db.execute(_records(table), (MAX_JSON_BYTES,)):
            self.rows -= 1
            if self.rows < 0 or time.monotonic() >= self.deadline:
                self.problem = "metadata_limit"
                return
            if raw is None:
                self.problem = "metadata_limit"
                continue
            self.bytes -= encoded_bytes
            if self.bytes < 0:
                self.problem = "metadata_limit"
                return
            if not isinstance(identity, str) or not ID_PATTERN.fullmatch(identity):
                self.problem = "invalid_metadata"
                continue
            try:
                # Verify the saved row and its revision without opening the
                # project, reading an array or querying an object index.
                record = (
                    ResearchProject._decode_result(identity, raw)
                    if table == "results"
                    else parse_json(raw)
                )
                if not isinstance(record, dict) or record.get("id") != identity:
                    self.problem = "invalid_metadata"
                    continue
            except (ValueError, TypeError, RecursionError, OverflowError):
                self.problem = "invalid_metadata"
                continue
            yield identity, record


def _records(table):
    if table == "documents":
        table = "documents WHERE kind='instrument_run'"
    return (
        "SELECT CASE WHEN length(CAST(id AS BLOB))=32 THEN id END, "
        "length(CAST(record AS BLOB)), "
        "CASE WHEN length(CAST(record AS BLOB))<=? THEN record END "
        f"FROM {table} ORDER BY id"
    )


def _linked_and_managed(db, root, project_id, budget):
    from .research_cytassist import section_metadata

    # A histogram of registered sizes is independent of filesystem availability.
    # A source without a local locator (portable interchange) remains external.
    sources = {}
    linked_count = 0
    linked_bytes = 0
    unknown_sizes = 0
    largest = []
    managed = {}

    def linked(identity, label, size, role=None):
        nonlocal linked_count, linked_bytes, unknown_sizes, largest
        linked_count += 1
        if not _valid_bytes(size):
            unknown_sizes += 1
            return
        linked_bytes = _safe_total((linked_bytes, size))
        row = {"id": identity, "label": label, "bytes": size, "role": role}
        largest = _top([*largest, row])

    table_names = {
        name
        for (name,) in db.execute(
            """SELECT name FROM sqlite_schema WHERE type='table'
               AND name IN ('cytassist_private','cytassist_input_sizes')"""
        )
    }
    if "cytassist_private" in table_names:
        # At most 64 sections are admitted by the importer. Histology is
        # represented by the registered source ID rather than repeated per section.
        project = SimpleNamespace(meta={"project_id": project_id})
        size_query = (
            "(SELECT sizes FROM cytassist_input_sizes WHERE section=p.section)"
            if "cytassist_input_sizes" in table_names
            else "NULL"
        )
        for index, (identity, paths, sizes) in enumerate(
            db.execute(f"""
            SELECT p.section, CASE WHEN length(p.paths)<=65536 THEN p.paths END,
                   CASE WHEN length({size_query})<=4096 THEN {size_query} END
            FROM cytassist_private p LIMIT 65
        """)
        ):
            if index == 64:
                budget.problem = "metadata_limit"
                break
            section, _ = section_metadata(project, db, identity)
            source_id = checked_id(section["source_id"])
            locators = parse_json(paths) if paths is not None else {}
            sizes = parse_json(sizes) if sizes is not None else {}
            caption = _label(section.get("section_id"), "CytAssist section")
            for role in SUFFIX:
                relative = Path(filename(section, role))
                if role == "histology":
                    sources.setdefault(source_id, []).append((relative, identity, caption))
                elif _matches_path(locators.get(role), root / relative):
                    managed.setdefault(relative.parts, []).append((identity, caption, role))
                elif not _inside(root, locators.get(role)):
                    size = sizes.get(role)
                    known = size if _valid_bytes(size) and size <= role_limit(role) else None
                    linked(identity, caption, known, role)

    for identity, doc in budget.records(db, "documents"):
        from .instrument_runs import validate_record

        data = doc.get("data")
        try:
            validate_record(data, identity)
        except (ValueError, TypeError, OverflowError):
            budget.problem = "invalid_metadata"
            continue
        for role, member in data["identity"]["members"].items():
            linked(identity, "Instrument export", member["bytes"], role)

    labels = {}
    for identity, source in budget.records(db, "sources"):
        digest = source.get("sha256")
        if not isinstance(digest, str) or not SHA_PATTERN.fullmatch(digest):
            budget.problem = "invalid_metadata"
            continue
        label = _label(source.get("name"), "Registered image")
        labels[identity] = (label, digest)
        path = source.get("private_path")
        histology = sources.get(identity, ())
        for relative, section_id, caption in histology:
            if _matches_path(path, root / relative):
                managed.setdefault(relative.parts, []).append((section_id, caption, "histology"))
        locators = [path, (source.get("private_zarr_selection") or {}).get("path")]
        medical = source.get("private_medical_selection")
        locators.extend(medical if isinstance(medical, list) else [medical])
        containment = {_inside(root, value) for value in locators if isinstance(value, str)}
        if True not in containment:
            linked(identity, label, source.get("size_bytes"))
        elif False in containment:
            linked(identity, label, None)
    return (
        labels,
        managed,
        {
            "registrations": linked_count,
            "known_bytes": linked_bytes,
            "unknown_sizes": unknown_sizes,
            "largest": largest,
        },
    )


def _matches_path(value, path):
    return isinstance(value, str) and Path(value) == path


def _inside(root, value):
    # Lexical containment only. Availability and identity of linked sources
    # must not depend on a mount, network share, or permissions on the source.
    return isinstance(value, str) and Path(value).is_relative_to(root)


def _artifact_references(result, version):
    arrays = result.get("arrays")
    if not isinstance(arrays, dict) or not 1 <= len(arrays) <= 16:
        raise ValueError("Invalid result arrays")
    if result.get("schema") == "loci.research-result/v1" and "object_table" not in result:
        for name, item in arrays.items():
            if (
                not ARRAY_NAME_PATTERN.fullmatch(name)
                or not isinstance(item, dict)
                or set(item) != {"sha256", "bytes", "shape", "dtype"}
                or not isinstance(item["sha256"], str)
                or not SHA_PATTERN.fullmatch(item["sha256"])
                or type(item["bytes"]) is not int
                or not 1 <= item["bytes"] <= MAX_ARTIFACT_BYTES + 4096
                or not isinstance(item["shape"], list)
                or not 1 <= len(item["shape"]) <= 5
                or any(type(n) is not int or n < 0 for n in item["shape"])
                or not isinstance(item["dtype"], str)
                or not 1 <= len(item["dtype"]) <= 128
            ):
                raise ValueError("Invalid array declaration")
            yield item["sha256"] + ".npy", item["bytes"]
        return
    if version != 2 or result.get("schema") != "loci.research-result/v2":
        raise ValueError("Unsupported result declaration")
    from .research_tiled_store import validate_grid, validate_object_table_descriptor

    if set(arrays) != {"image", "labels"}:
        raise ValueError("Invalid tiled result arrays")
    for grid in arrays.values():
        validate_grid(None, grid, verify=False)
        for tile in grid["tiles"]:
            item = tile["artifact"]
            yield item["sha256"] + ".npy", item["bytes"]
    table = result["object_table"]
    validate_object_table_descriptor(table)
    if (
        type(result["object_count"]) is not int
        or result["object_count"] != table["count"]
        or not isinstance(result.get("label_sha256"), str)
        or not SHA_PATTERN.fullmatch(result["label_sha256"])
        or arrays["image"]["shape"] != arrays["labels"]["shape"]
        or arrays["image"]["dtype"] not in {"uint8", "uint16"}
        or arrays["labels"]["dtype"] != "uint32"
    ):
        raise ValueError("Invalid tiled result declaration")
    yield table["sha256"] + ".sqlite3", table["bytes"]


def _result_declarations(db, labels, budget, version):
    # A filename belongs to at most one size, including across saved revisions.
    # Count sharing between results separately from repeated tiles within one.
    declared = {}
    shared = set()

    def rows():
        for identity, record in budget.records(db, "results"):
            files = {}
            try:
                source_id = checked_id(record.get("source_id"))
                label, digest = labels[source_id]
                if record.get("source_sha256") != digest:
                    raise ValueError("Result source changed")
                for name, size in _artifact_references(record, version):
                    budget.references -= 1
                    if budget.references < 0 or time.monotonic() >= budget.deadline:
                        budget.problem = "metadata_limit"
                        return
                    if files.setdefault(name, size) != size or declared.get(name, size) != size:
                        budget.problem = "conflicting_sizes"
                        return
            except (KeyError, TypeError, ValueError):
                budget.problem = "invalid_metadata"
                continue
            shared.update(files.keys() & declared.keys())
            declared.update(files)
            yield {
                "id": identity,
                "source_id": source_id,
                "source_label": label,
                "bytes": _safe_total(files.values()),
                "files": len(files),
            }

    largest = _top(rows())
    return largest, declared, len(shared)


def _reconcile(declared, shared_files, observed):
    # Only direct, content-addressed array and index names enter this comparison.
    # Other records and active jobs may use files outside these declarations.
    matched = {"files": 0, "bytes": 0}
    missing = {"files": 0, "bytes": 0}
    different = {"files": 0, "declared_bytes": 0, "observed_bytes": 0}
    outside = {"files": 0, "bytes": 0}
    for name, size in declared.items():
        found = observed.get(name)
        if found is not None and found.size != size:
            different["files"] += 1
            different["declared_bytes"] += size
            different["observed_bytes"] += found.size
        else:
            group = missing if found is None else matched
            group["files"] += 1
            group["bytes"] += size
    for name, found in observed.items():
        if name not in declared:
            outside["files"] += 1
            outside["bytes"] += found.size
    return {
        "status": "compared",
        "declared": {"files": len(declared), "bytes": _safe_total(declared.values())},
        "shared_files": shared_files,
        "matched": matched,
        "missing": missing,
        "size_mismatch": different,
        "outside_results": outside,
    }


def _original_rows(sizes, managed):
    return _top(
        {
            "bytes": size,
            "sections": [
                {"id": identity, "label": label, "role": role}
                for identity, label, role in managed[parts][:TOP]
            ],
            "references": len(managed[parts]),
        }
        for parts, size in sizes.items()
    )


def inventory(directory, *, project_id=None):
    """Measure file lengths, using a separate read snapshot for declarations."""
    try:
        requested = Path(directory).expanduser()
        with _study_directory(requested) as (root, opened), opened.hold_database(DB_FILES):
            if not os.path.samestat(requested.lstat(), opened.info()):
                raise ValueError("Study directory changed before inspection")
            before = _database_files(opened)
            uri = (root / DB_FILES[0]).as_uri() + "?mode=ro"
            with closing(sqlite3.connect(uri, uri=True, timeout=0.2)) as db:
                if not os.path.samestat(
                    requested.lstat(), opened.info()
                ) or before != _database_files(opened):
                    raise ValueError("Study changed during inspection. Refresh storage.")
                # Read the database directly. Opening a Workbench would verify
                # unrelated saved reports and may read scientific artifacts.
                db.execute("PRAGMA trusted_schema=OFF")
                db.execute("PRAGMA query_only=ON")
                if "study.sqlite3-wal" not in before:
                    # Even mode=ro can create WAL and shared-memory files in an
                    # idle WAL study. Request a private WAL index before the
                    # first read; fail closed if SQLite cannot take that lock.
                    db.execute("PRAGMA locking_mode=EXCLUSIVE")
                db.execute("BEGIN")
                deadline = time.monotonic() + METADATA_SECONDS
                db.set_progress_handler(lambda: int(time.monotonic() >= deadline), 1000)
                version = db.execute("PRAGMA user_version").fetchone()[0]
                meta = db.execute(
                    "SELECT value FROM metadata WHERE key='project' AND length(value)<=65536"
                ).fetchone()
                metadata = parse_json(meta[0]) if meta else {}
                identity = checked_id(metadata.get("project_id"))
                if (
                    version not in SUPPORTED_SCHEMAS
                    or metadata.get("schema") != f"loci.study/v{version}"
                    or (project_id is not None and identity != project_id)
                ):
                    raise ValueError("Study identity changed or its schema is unsupported")
                budget = _MetadataBudget(deadline)
                labels, managed, linked = _linked_and_managed(db, root, identity, budget)
                largest_results, declared, shared = _result_declarations(
                    db, labels, budget, version
                )
                jobs = db.execute("SELECT count(*) FROM jobs").fetchone()[0]
                if time.monotonic() >= deadline:
                    budget.problem = "metadata_limit"
                db.set_progress_handler(None, 0)
                totals, training, originals, skipped, incomplete, artifacts = _scan(opened, managed)
                incomplete = incomplete or skipped > 0 or not artifacts.stable(opened, declared)
                problem = budget.problem or ("scan_incomplete" if incomplete else None)
                reconciliation = (
                    {"status": "unavailable", "reason": problem}
                    if problem
                    else _reconcile(declared, shared, artifacts.files)
                )
                if not os.path.samestat(
                    requested.lstat(), opened.info()
                ) or before != _database_files(opened):
                    raise ValueError("Study changed during inspection. Refresh storage.")
    except (OSError, sqlite3.Error, KeyError, TypeError, AttributeError, RecursionError):
        raise ValueError(
            "Study storage could not be read safely. Refresh storage and try again."
        ) from None

    study_bytes = _safe_total(totals.values())
    if _safe_total(training.values()) != totals["training"]:
        raise ValueError("Training storage breakdown does not match training total")

    return {
        "schema": "loci.study-storage/v1",
        "project_id": identity,
        "study_bytes": study_bytes,
        "categories": totals,
        "training_breakdown": training,
        "scan_incomplete": incomplete,
        "skipped_entries": skipped,
        "metadata_incomplete": budget.problem is not None,
        "artifact_reconciliation": reconciliation,
        "linked_inputs": linked,
        "largest_results": largest_results,
        "largest_managed_originals": _original_rows(originals, managed),
        "job_records": jobs,
    }


def _safe_total(values):
    total = sum(values)
    if not _valid_bytes(total):
        raise ValueError("Storage size exceeds the exact byte range for this inventory")
    return total
