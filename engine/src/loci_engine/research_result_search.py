"""Seek through a local study's saved revisions without loading images or measurement tables.

This projection is for finding records. The existing exact result and review routes remain
authoritative for viewing pixels, quantitative work and changes. Never install search tables in
a study or keep a read transaction open while a person is deciding which result to open.
"""

from __future__ import annotations

import hashlib
import os
import re
import sqlite3
import unicodedata
from contextlib import closing, contextmanager
from datetime import datetime
from pathlib import Path

from .quantitative import integer
from .research_project import (
    SHA_PATTERN,
    SUPPORTED_SCHEMAS,
    canonical_json,
    checked_id,
    checked_text,
    parse_json,
)
from .research_result_context import method_label
from .research_workspace_records import validate_visibility

MAX_PAGE = 50
READ_ROWS = 32
READ_CHARS = 2 * 1024**2
MAX_REPLY = 96 * 1024
_CHANGED = "The study changed. Refresh the result search to continue."


def _fold(value):
    return " ".join(unicodedata.normalize("NFKC", value).casefold().split())


def _digest(value):
    return hashlib.sha256(canonical_json(value).encode()).hexdigest()


def _hex(value):
    if not isinstance(value, str) or not SHA_PATTERN.fullmatch(value):
        raise ValueError("Invalid result search fingerprint")
    return value


@contextmanager
def _reader(project):
    """Use one read-only handle for the identity check, the page and every retry."""
    project._check_layout()
    original = project.database.lstat()

    def same_file():
        project._check_layout()
        if not os.path.samestat(original, project.database.lstat()):
            raise ValueError(_CHANGED)

    with closing(
        sqlite3.connect(project.database.as_uri() + "?mode=ro", uri=True, timeout=0.5)
    ) as db:
        same_file()
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("PRAGMA query_only=ON")
        # A read-only open can still create WAL sidecars. An idle WAL study needs
        # a private index or an explicit refusal. Restore normal locking for a
        # rollback journal so each short read can release writers between batches.
        if not all(
            project.database.with_suffix(".sqlite3-" + ext).exists() for ext in ("wal", "shm")
        ):
            db.execute("PRAGMA locking_mode=EXCLUSIVE")
            if db.execute("PRAGMA journal_mode").fetchone()[0] != "wal":
                db.execute("PRAGMA locking_mode=NORMAL")
        db.execute("BEGIN")
        yield db
        db.rollback()
        same_file()


def _window(project, db):
    # Supported writes append results and replace review/workspace rows. MAX(rowid)
    # of the metadata table also changes for decisions within one clock tick.
    version = db.execute("PRAGMA user_version").fetchone()[0]
    row = db.execute("SELECT value FROM metadata WHERE key='project'").fetchone()
    meta = parse_json(row[0]) if row else {}
    identity = checked_id(meta.get("project_id"))
    if version not in SUPPORTED_SCHEMAS or meta.get("schema") != f"loci.study/v{version}":
        raise ValueError("Unsupported study schema for result search")
    fs = project.database.lstat()
    last = db.execute("SELECT rowid,id FROM results ORDER BY rowid DESC LIMIT 1").fetchone()
    work = db.execute("SELECT id,revision FROM documents WHERE kind='workspace' LIMIT 2").fetchall()
    stamp = _digest(
        [
            identity,
            version,
            fs.st_dev,
            fs.st_ino,
            last,
            work,
            db.execute("SELECT max(rowid) FROM metadata").fetchone(),
            db.execute("SELECT max(rowid) FROM sources").fetchone(),
        ]
    )
    return stamp, work, identity


def _advance(project, db, stamp, check):
    db.rollback()
    check()
    db.execute("BEGIN")
    if _window(project, db)[0] != stamp:
        raise ValueError(_CHANGED)


def _view(project, db, work, check, stamp, project_id):
    sources = {}
    pos = None
    while True:
        count = size = 0
        if pos is None:
            rows = db.execute(
                "SELECT rowid,id,record FROM sources ORDER BY rowid LIMIT ?", (READ_ROWS,)
            )
        else:
            rows = db.execute(
                "SELECT rowid,id,record FROM sources WHERE rowid>? ORDER BY rowid LIMIT ?",
                (pos, READ_ROWS),
            )
        with closing(rows):
            for rowid, identity, raw in rows:
                pos = rowid
                check()
                source = parse_json(raw)
                if source["id"] != checked_id(identity):
                    raise ValueError("Result search source identity changed")
                sources[identity] = {
                    "id": identity,
                    "sha256": _hex(source["sha256"]),
                    "name": _fold(checked_text(source["name"], "source name")),
                }
                count += 1
                size += len(raw)
                if size >= READ_CHARS:
                    break
        if count < READ_ROWS and size < READ_CHARS:
            break
        _advance(project, db, stamp, check)
    if not work:
        return sources, {}, {}, 0
    if len(work) != 1 or work[0][0] != project_id:
        raise ValueError("Inconsistent study workspace")
    row = db.execute("SELECT record FROM documents WHERE kind='workspace'").fetchone()
    doc = parse_json(row[0])
    revision = integer(doc["revision"], "workspace revision", 1, 2**53 - 1)
    if doc["kind"] != "workspace" or (doc["id"], revision) != work[0]:
        raise ValueError("Inconsistent study workspace revision")

    count = size = 0

    def resolve(identity):
        nonlocal count, size
        if count >= READ_ROWS or size >= READ_CHARS:
            _advance(project, db, stamp, check)
            count = size = 0
        check()
        row = db.execute("SELECT record FROM results WHERE id=?", (identity,)).fetchone()
        if not row:
            return None
        count += 1
        size += len(row[0])
        return project._decode_result(identity, row[0])

    data = validate_visibility(doc["data"], sources, resolve)
    return sources, data["sources"], data["results"], revision


def _row(project, db, name, record, disposition, tokens):
    created = checked_text(record["created_at"], "result date", 64)
    if (
        not re.fullmatch(r"[0-9TtZz .:+-]+", created)
        or datetime.fromisoformat(created).tzinfo is None
    ):
        raise ValueError("Invalid result search date")
    kind = checked_text(record["kind"], "result kind", 64)
    if not re.fullmatch(r"[A-Za-z0-9._-]+", kind):
        raise ValueError("Invalid result search kind")
    label = method_label(record)
    if tokens:
        terms = " ".join(
            (
                name,
                _fold(label),
                kind.lower(),
                record["id"],
                record["revision_hash"],
                record["source_id"],
                created.lower(),
            )
        )
        if not all(token in terms for token in tokens):
            return None
    history = project._read_bound_review_history(db, record["id"], record["revision_hash"])
    state = history[-1]["disposition"] if history else "pending"
    if disposition != "all" and state != disposition:
        return None
    return {
        "id": record["id"],
        "revision_hash": record["revision_hash"],
        "source_id": record["source_id"],
        "source_sha256": record["source_sha256"],
        "parent_id": None if record["parent_id"] is None else checked_id(record["parent_id"]),
        "created_at": created,
        "kind": kind,
        "method_label": label,
        "disposition": state,
    }


def search_page(project, request, *, check=None):
    """Return the newest matching records first, with a seek cursor bound to the query."""
    if not isinstance(request, dict) or set(request) != {
        "project_id",
        "source_id",
        "visibility",
        "disposition",
        "query",
        "limit",
        "cursor",
    }:
        raise ValueError("Result search requires an exact request")
    requested_id = checked_id(request["project_id"])
    if hasattr(project, "meta") and requested_id != project.meta["project_id"]:
        raise ValueError("Result search belongs to another study")
    source = request["source_id"]
    if source is not None:
        checked_id(source)
    limit = integer(request["limit"], "result search page size", 1, MAX_PAGE)
    visibility = request["visibility"]
    disposition = request["disposition"]
    if visibility not in ("visible", "hidden") or disposition not in (
        "all",
        "pending",
        "excluded",
        "reviewed",
    ):
        raise ValueError("Choose a result visibility and review state")
    query = _fold(checked_text(request["query"], "result search", 120, empty=True))
    tokens = query.split()
    if len(tokens) > 20:
        raise ValueError("Search using up to 20 words")
    scope = _digest([request["project_id"], source, visibility, disposition, query, limit])
    cursor = request["cursor"]
    if cursor is not None and (
        not isinstance(cursor, dict)
        or set(cursor) != {"before", "window", "scope"}
        or cursor["scope"] != scope
    ):
        raise ValueError("Result search cursor belongs to a different query")
    check = check or (lambda: None)
    check()
    rows = []
    with _reader(project) as db:
        stamp, work, identity = _window(project, db)
        if identity != requested_id:
            raise ValueError("Result search belongs to another study")
        if cursor is not None and cursor["window"] != stamp:
            raise ValueError(_CHANGED)
        sources, closed, hidden, revision = _view(project, db, work, check, stamp, requested_id)
        if source is not None and source not in sources:
            raise ValueError("Choose a source registered in this study")
        position = None
        if cursor is not None:
            anchor = db.execute(
                "SELECT rowid FROM results WHERE id=?", (checked_id(cursor["before"]),)
            ).fetchone()
            if anchor is None:
                raise ValueError(_CHANGED)
            position = anchor[0]
        # Release SQLite's read lock between batches even for a sparse query. A
        # concurrent edit invalidates the whole partial page, never just one row.
        while len(rows) <= limit:
            check()
            if position is None:
                sql = "SELECT rowid,id,record FROM results ORDER BY rowid DESC LIMIT ?"
                args = (READ_ROWS,)
            else:
                sql = (
                    "SELECT rowid,id,record FROM results WHERE rowid<? ORDER BY rowid DESC LIMIT ?"
                )
                args = (position, READ_ROWS)
            seen = 0
            chars = 0
            records = db.execute(sql, args)
            try:
                for rowid, identity, raw in records:
                    check()
                    seen += 1
                    chars += len(raw)
                    position = rowid
                    if visibility == "hidden" or identity not in hidden:
                        record = project._decode_result(identity, raw)
                        sid = checked_id(record["source_id"])
                        if sid not in sources or sources[sid]["sha256"] != record["source_sha256"]:
                            raise ValueError("Result no longer matches its source")
                        eligible = (
                            identity in hidden if visibility == "hidden" else sid not in closed
                        )
                        if eligible and (source is None or sid == source):
                            item = _row(
                                project, db, sources[sid]["name"], record, disposition, tokens
                            )
                            if item is not None:
                                rows.append(item)
                    if len(rows) > limit or chars >= READ_CHARS:
                        break
            finally:
                records.close()
            if len(rows) > limit or (seen < READ_ROWS and chars < READ_CHARS):
                break
            _advance(project, db, stamp, check)
    check()
    more = len(rows) > limit
    response = {
        "project_id": request["project_id"],
        "workspace_revision": revision,
        "window": stamp,
        "items": rows[:limit],
        "next_cursor": (
            {"scope": scope, "window": stamp, "before": rows[limit - 1]["id"]} if more else None
        ),
    }
    if len(canonical_json(response).encode()) > MAX_REPLY:
        raise ValueError("The result search page is too large")
    return response


def cancellation_check(marker):
    if not isinstance(marker, str) or not Path(marker).is_absolute():
        raise ValueError("Invalid result search cancellation marker")
    path = Path(marker)

    def check():
        if not path.is_dir():
            raise InterruptedError("Result search canceled")

    return check
