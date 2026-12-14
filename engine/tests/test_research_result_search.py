import hashlib
import os
import sqlite3
import subprocess
import sys
from contextlib import closing
from unittest.mock import patch

import pytest
from test_research_workspace_records import request as visibility
from test_research_workspace_records import study  # noqa: F401

from loci_engine import research_result_search as search
from loci_engine import research_rpc
from loci_engine.research_project import ResearchProject, canonical_json
from loci_engine.research_workspace_records import update_visibility


def _request(project, **updates):
    return {
        "project_id": project.meta["project_id"],
        "source_id": None,
        "query": "",
        "visibility": "visible",
        "disposition": "all",
        "limit": 50,
        "cursor": None,
        **updates,
    }


def _seed(project, parent, count, *, second=None, first=1):
    rows = []
    with project.connection() as db:
        for i in range(first, count + first):
            record = {**parent, "id": f"{i:032x}", "parent_id": parent["id"]}
            if second and i % 5 == 0:
                record.update(
                    source_id=second["id"], source_sha256=second["sha256"], parent_id=None
                )
            record.pop("revision_hash")
            record["revision_hash"] = hashlib.sha256(canonical_json(record).encode()).hexdigest()
            db.execute("INSERT INTO results VALUES (?,?)", (record["id"], canonical_json(record)))
            rows.append(record)
    return rows


def test_pages_are_newest_first_sparse_and_bound_to_exact_project(study, tmp_path):  # noqa: F811
    project, source, parent, _, path = study
    extra = tmp_path / "Résumé β.tif"
    extra.write_bytes(b"synthetic control")
    second = project.register_source(extra, hashlib.sha256(extra.read_bytes()).hexdigest(), {})
    rows = _seed(project, parent, 253, second=second)
    project.review(rows[-1]["id"], rows[-1]["revision_hash"], "excluded")
    path.unlink()
    extra.unlink()
    terms = _request(project)

    def browse(**params):
        return search.search_page(project, {**terms, **params})

    with (
        patch.object(ResearchProject, "load_array", side_effect=AssertionError),
        patch.object(ResearchProject, "verify_array", side_effect=AssertionError),
    ):
        page = browse()
        assert page["workspace_revision"] == 0
        assert len(page["items"]) == 50 and len(canonical_json(page).encode()) < search.MAX_REPLY
        assert page["items"][0]["disposition"] == "excluded"
        assert page["items"][0]["revision_hash"] == rows[-1]["revision_hash"]
        assert all(
            s not in canonical_json(page)
            for s in ("measurements", "arrays", "source.bin", str(tmp_path))
        )
        found = []
        while True:
            found.extend(i["id"] for i in page["items"])
            if not page["next_cursor"]:
                break
            assert len(page["items"]) == 50
            page = browse(cursor=page["next_cursor"])
        assert found == [r["id"] for r in reversed(rows)] + [parent["id"]]
        expected = [r["id"] for r in reversed(rows) if r["source_id"] == second["id"]]
        assert len(expected) == 50
        for items in (browse(source_id=second["id"]), browse(query="RE\u0301SUME\u0301 Β")):
            assert [r["id"] for r in items["items"]] == expected
            assert items["next_cursor"] is None
        assert browse(query="not in any field")["items"] == []
        assert [r["id"] for r in browse(disposition="reviewed")["items"]] == [parent["id"]]
        assert [r["id"] for r in browse(disposition="excluded")["items"]] == [rows[-1]["id"]]
        assert browse(query=rows[55]["revision_hash"][:16])["items"][0]["id"] == rows[55]["id"]
        assert browse(query=parent["id"])["items"][0]["disposition"] == "reviewed"
    assert browse()["items"] == search.search_page(ResearchProject(project.root), terms)["items"]


def test_review_visibility_and_publication_invalidate_cursors(study):  # noqa: F811
    p, s, r, _, _ = study
    rows = _seed(p, r, 7)

    def page(**kw):
        return search.search_page(p, _request(p, limit=2, **kw))

    original = page()
    cursor = original["next_cursor"]
    for change in (
        dict(query="fish"),
        dict(source_id=s["id"]),
        dict(visibility="hidden"),
        dict(disposition="pending"),
    ):
        with pytest.raises(ValueError, match="different query"):
            page(cursor=cursor, **change)
    for change in (
        dict(before="f" * 32),
        dict(window="0" * 64),
        dict(before="x"),
        dict(unknown=True),
    ):
        with pytest.raises(ValueError):
            page(cursor={**cursor, **change})
    p.review(rows[1]["id"], rows[1]["revision_hash"], "reviewed")
    with pytest.raises(ValueError, match="study changed"):
        page(cursor=cursor)
    cursor = page()["next_cursor"]
    update_visibility(p, visibility(result=rows[0]))
    with pytest.raises(ValueError, match="study changed"):
        page(cursor=cursor)
    hidden = page(visibility="hidden")
    assert hidden["workspace_revision"] == 1 and [item["id"] for item in hidden["items"]] == [
        rows[0]["id"]
    ]
    cursor = page()["next_cursor"]
    _seed(p, r, 1, first=8)
    with pytest.raises(ValueError, match="study changed"):
        page(cursor=cursor)
    update_visibility(p, visibility(source=s, revision=1))
    assert page()["items"] == []
    assert page(visibility="hidden")["items"] == hidden["items"]


def test_concurrent_append_between_bounded_reads_rejects_partial_page(study, monkeypatch):  # noqa: F811
    p, _, r, _, _ = study
    _seed(p, r, 7)
    old = search._window
    calls = []

    def window(project, db):
        if calls:
            _seed(project, r, 1, first=10)
        calls.append(1)
        return old(project, db)

    monkeypatch.setattr(search, "READ_ROWS", 2)
    monkeypatch.setattr(search, "_window", window)
    with pytest.raises(ValueError, match="study changed"):
        search.search_page(p, _request(p, query="no matches"))
    assert len(calls) == 2


def test_search_cancels_and_never_discloses_paths(study, tmp_path):  # noqa: F811
    p, _, r, _, _ = study
    _seed(p, r, 70)
    count = 0

    def check():
        nonlocal count
        count += 1
        if count == 9:
            raise InterruptedError("stop")

    with pytest.raises(InterruptedError):
        search.search_page(p, _request(p, query="missing"), check=check)
    assert count == 9
    params = dict(project=str(p.root), request=_request(p, limit=1))
    path = tmp_path / "lease"
    path.mkdir()
    previous = research_rpc._ACTIVE
    try:
        page = research_rpc.dispatch_research(
            "research_result_search", {**params, "_cancel_marker": str(path)}
        )
        assert len(page["items"]) == 1 and str(tmp_path) not in canonical_json(page)
        path.rmdir()
        with pytest.raises(InterruptedError):
            research_rpc.dispatch_research(
                "research_result_search", {**params, "_cancel_marker": str(path)}
            )
        with pytest.raises(ValueError):
            research_rpc.dispatch_research(
                "research_result_search", {**params, "_cancel_marker": "bad"}
            )
    finally:
        assert research_rpc._ACTIVE is previous


@pytest.mark.parametrize(
    "params",
    [
        {"query": "a" * 121},
        {"query": ["a"]},
        {"query": "\x00"},
        {"query": "word " * 21},
        {"limit": 51},
        {"limit": True},
        {"limit": 0},
        {"project_id": "f" * 32},
        {"source_id": "e" * 32},
        {"visibility": "all"},
        {"cursor": {}},
        {"disposition": "accepted"},
        {"target": "x"},
    ],
)
def test_unknown_or_unbounded_request(study, params):  # noqa: F811
    p, *_ = study
    with pytest.raises(ValueError):
        search.search_page(p, _request(p, **params))


def test_reject_changed_result_even_if_search_would_not_match_it(study):  # noqa: F811
    p, s, r, _, _ = study
    with p.connection() as db:
        db.execute("UPDATE results SET record=json_set(record,'$.source_sha256',?)", ("0" * 64,))
    with pytest.raises(ValueError, match="integrity"):
        search.search_page(p, _request(p, query="absent"))


def test_isolated_search_does_not_reopen_every_report_or_retain_a_project(study):  # noqa: F811
    p, _, _, _, _ = study
    previous = research_rpc._ACTIVE
    with (
        patch.object(type(p), "__init__", side_effect=AssertionError("native open")),
        patch.object(type(p), "documents", side_effect=AssertionError("unrelated reports")),
        patch.object(type(p), "load_array", side_effect=AssertionError("scientific read")),
    ):
        result = research_rpc.dispatch_research(
            "research_result_search", {"project": str(p.root), "request": _request(p)}
        )
        assert result["items"]
        assert research_rpc._ACTIVE is previous
        with pytest.raises(ValueError, match="another study"):
            research_rpc.dispatch_research(
                "research_result_search",
                {"project": str(p.root), "request": _request(p, project_id="f" * 32)},
            )


def _study_files(p):
    return {f.name: f.read_bytes() for f in p.root.iterdir() if f.is_file()}


def test_search_uses_one_read_only_identity_snapshot(study, monkeypatch):  # noqa: F811
    p, _, r, *_ = study
    calls = []
    old = search._window

    def read_window(project, db):
        assert db.in_transaction
        assert db.execute("PRAGMA query_only").fetchone() == (1,)
        assert db.execute("PRAGMA trusted_schema").fetchone() == (0,)
        # Even turning off query_only cannot escalate a mode=ro handle.
        db.execute("PRAGMA query_only=OFF")
        with pytest.raises(sqlite3.OperationalError, match="readonly"):
            db.execute("UPDATE metadata SET value=value WHERE key='project'")
        db.execute("PRAGMA query_only=ON")
        return old(project, db)

    connect = sqlite3.connect

    def spy(database, *args, **kwargs):
        calls.append((database, kwargs.get("uri")))
        return connect(database, *args, **kwargs)

    before = _study_files(p)
    monkeypatch.setattr(sqlite3, "connect", spy)
    monkeypatch.setattr(search, "_window", read_window)
    page = ResearchProject.search_saved_results(p.root, _request(p))
    assert page["items"][0]["id"] == r["id"]
    assert calls == [(p.database.as_uri() + "?mode=ro", True)]
    assert before == _study_files(p)


def test_search_idle_wal_does_not_create_a_journal(study):  # noqa: F811
    p, _, r, *_ = study
    with closing(sqlite3.connect(p.database)) as db:
        assert db.execute("PRAGMA journal_mode=WAL").fetchone()[0] == "wal"
    before = _study_files(p)
    assert not any(name.endswith(("-wal", "-shm")) for name in before)
    try:
        page = ResearchProject.search_saved_results(p.root, _request(p))
    except sqlite3.OperationalError as error:
        # A private local index may be unavailable on a read-only connection.
        assert error.sqlite_errorname in {
            "SQLITE_IOERR_LOCK",
            "SQLITE_BUSY",
            "SQLITE_LOCKED",
        } or error.sqlite_errorname.startswith("SQLITE_READONLY")
    else:
        assert page["items"][0]["id"] == r["id"]
    assert _study_files(p) == before


def test_search_never_recovers_a_hot_rollback_journal(study):  # noqa: F811
    p, *_ = study
    # Force dirty pages out of a small cache then exit before commit.
    subprocess.run(
        [
            sys.executable,
            "-I",
            "-B",
            "-c",
            """
import os, sqlite3, sys
db = sqlite3.connect(sys.argv[1])
db.execute("PRAGMA journal_mode=DELETE")
db.execute("PRAGMA cache_size=4")
db.execute("BEGIN IMMEDIATE")
db.execute("UPDATE metadata SET value='pending' WHERE key='project'")
db.executemany("INSERT INTO metadata VALUES(?,zeroblob(4096))", [(str(i),) for i in range(100)])
os._exit(0)
""",
            str(p.database),
        ],
        check=True,
        timeout=20,
    )
    before = _study_files(p)
    assert before["study.sqlite3-journal"][:8] != bytes(8)
    with pytest.raises(sqlite3.OperationalError):
        ResearchProject.search_saved_results(p.root, _request(p))
    assert _study_files(p) == before
    # A normal writable open still recovers the authorized study.
    assert ResearchProject(p.root).meta == p.meta


def test_search_refuses_another_database_at_same_location(study, tmp_path, monkeypatch):  # noqa: F811
    p, *_ = study
    other = ResearchProject.create(tmp_path / "other.loci-study", "Other")
    original = ResearchProject._locate_study

    def swap(self, directory):
        original(self, directory)
        os.replace(other.database, p.database)

    monkeypatch.setattr(ResearchProject, "_locate_study", swap)
    with pytest.raises(ValueError, match="another study"):
        ResearchProject.search_saved_results(p.root, _request(p))


def test_hidden_verification_yields_to_writers_and_discards_page_on_change(study, monkeypatch):  # noqa: F811
    p, _, r, *_ = study
    extra = _seed(p, r, 8)
    change = visibility()
    change["results"] = [visibility(result=item)["results"][0] for item in extra]
    update_visibility(p, change)
    prior = search._window
    reads = []

    def window(project, db):
        if reads:
            with p.connection(timeout=0) as writer:
                writer.execute("INSERT INTO metadata VALUES('other', '{}')")
        reads.append(1)
        return prior(project, db)

    monkeypatch.setattr(search, "READ_ROWS", 3)
    monkeypatch.setattr(search, "_window", window)
    # A one-row visible page would otherwise finish before a second batch.
    with pytest.raises(ValueError, match="study changed"):
        ResearchProject.search_saved_results(p.root, _request(p, limit=1))
    assert len(reads) == 2
