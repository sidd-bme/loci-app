"""Conditional desktop refresh. A cursor is a hint, never execution or review authority."""

from __future__ import annotations

import hashlib
import sqlite3
import time
import uuid
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from .agent_sessions import reconcile_agent_sessions
from .research_jobs import public_job, reconcile_jobs
from .research_project import SHA_PATTERN, ResearchProject, canonical_json, checked_id, parse_json
from .resource_limits import process_alive

if TYPE_CHECKING:
    from .workbench import Workbench

MAX_ACTIVE_JOBS = 64
MAX_ACTIVE_BYTES = 256 * 1024
RECONCILE_SECONDS = 20.0
PRESENCE_SECONDS = 2.0


@dataclass
class ActivityCursor:
    token: str
    horizon: tuple
    jobs: dict[str, tuple[bytes, float, str]]
    refresh_at: float
    check_presence_at: float | None


def _horizon(project: ResearchProject, connection: sqlite3.Connection) -> tuple:
    # Jobs/results append and agent, review and workbench records use INSERT
    # OR REPLACE. SQLite allocates the rowid in the writer transaction, even
    # for another process or equal timestamps. Probe mutable jobs separately.
    # These indexed tails are invalidation hints, not a durable event log.
    database = project.database.stat()
    return (
        database.st_dev,
        database.st_ino,
        connection.execute(
            "SELECT rowid,substr(key,1,128) FROM metadata ORDER BY rowid DESC LIMIT 1"
        ).fetchone(),
        connection.execute("SELECT max(rowid) FROM jobs").fetchone()[0],
        connection.execute("SELECT max(rowid) FROM results").fetchone()[0],
        connection.execute("SELECT max(rowid) FROM sources").fetchone()[0],
        connection.execute("SELECT max(rowid) FROM documents").fetchone()[0],
    )


def _binding(job: dict) -> tuple[bytes, float, str]:
    fixed = {k: v for k, v in job.items() if k not in {"progress", "updated_at"}}
    return (
        hashlib.sha256(canonical_json(fixed).encode()).digest(),
        job["progress"],
        job["updated_at"],
    )


def _watch(snapshot: dict, horizon: tuple) -> ActivityCursor | None:
    jobs = {}
    remaining = MAX_ACTIVE_BYTES
    for job in snapshot["jobs"]:
        if job["state"] not in {"queued", "running"}:
            continue
        # Leave room for the private PID omitted by public_job.
        remaining -= len(canonical_json(job).encode()) + 32
        if (
            remaining < 0
            or len(jobs) >= MAX_ACTIVE_JOBS
            or not SHA_PATTERN.fullmatch(job["request_hash"])
        ):
            return None  # Use the ordinary snapshot cadence for oversized queues.
        jobs[checked_id(job["id"])] = _binding(job)
    agents = snapshot["agent_sessions"]
    presence = (
        agents["connected_count"]
        or agents["pending_approval_count"]
        or any(not policy["revoked"] for policy in agents["policies"])
    )
    now = time.monotonic()
    return ActivityCursor(
        uuid.uuid4().hex,
        horizon,
        jobs,
        now + RECONCILE_SECONDS,
        now + PRESENCE_SECONDS if presence else None,
    )


def _changes(project: ResearchProject, watch: ActivityCursor) -> list[dict] | None:
    changes = []
    remaining = MAX_ACTIVE_BYTES
    with project.connection() as connection:
        connection.execute("BEGIN")
        if _horizon(project, connection) != watch.horizon:
            return None
        for identity, (binding, progress, updated) in watch.jobs.items():
            row = connection.execute(
                "SELECT record FROM jobs WHERE id=? AND length(CAST(record AS BLOB))<=?",
                (identity, remaining),
            ).fetchone()
            if row is None:
                return None
            remaining -= len(row[0].encode())
            job = parse_json(row[0])
            if job["state"] == "running":
                pid = job.get("pid")
                if not isinstance(pid, int) or pid <= 0 or not process_alive(pid):
                    return None
            current, value, stamp = _binding(public_job(job))
            if current != binding:
                # Includes cancellation, terminal publication, owner or request
                # changes. Read the complete reconciled navigation snapshot.
                return None
            if value != progress or stamp != updated:
                if (
                    job["state"] != "running"
                    or type(value) not in (float, int)
                    or not 0 <= value <= 1
                    or not isinstance(stamp, str)
                    or len(stamp) > 64
                ):
                    return None
                changes.append(
                    {
                        "id": identity,
                        "request_hash": job["request_hash"],
                        "progress": value,
                        "updated_at": stamp,
                    }
                )
    return changes


def activity_update(workbench: Workbench, project_id: str, cursor: str | None) -> dict[str, Any]:
    """Keep one bounded checkpoint per workbench; a lost reply forces reconciliation."""
    project = workbench.project
    if checked_id(project_id) != project.meta["project_id"]:
        raise ValueError("The activity request belongs to another study")
    if cursor is not None:
        checked_id(cursor)
    now = time.monotonic()
    watch = workbench.activity_cursor
    if watch is not None and cursor == watch.token and now < watch.refresh_at:
        if watch.check_presence_at is not None and now >= watch.check_presence_at:
            # Process loss, policy file changes and expiry need no SQLite write.
            reconcile_agent_sessions(project)
            watch.check_presence_at = now + PRESENCE_SECONDS
        changes = _changes(project, watch)
        if changes is not None:
            if not changes:
                return {"project_id": project_id, "kind": "idle", "cursor": cursor}
            for update in changes:
                identity = update["id"]
                watch.jobs[identity] = (
                    watch.jobs[identity][0],
                    update["progress"],
                    update["updated_at"],
                )
            watch.token = uuid.uuid4().hex
            return {
                "project_id": project_id,
                "kind": "progress",
                "cursor": watch.token,
                "changes": changes,
            }

    workbench.activity_cursor = None
    reconcile_jobs(project)
    # Sample BEFORE navigation. A commit during the multi-read snapshot must
    # invalidate the next poll, even if the snapshot missed that publication.
    with project.connection() as connection:
        connection.execute("BEGIN")
        horizon = _horizon(project, connection)
    snapshot = workbench.navigation_snapshot()
    watch = _watch(snapshot, horizon)
    workbench.activity_cursor = watch
    return {
        "project_id": project_id,
        "kind": "snapshot",
        "cursor": watch.token if watch else None,
        "snapshot": snapshot,
    }
