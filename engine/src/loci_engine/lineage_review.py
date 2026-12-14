"""Append-only manual review of a fingerprinted tracker graph.

The graph is never rewritten. The request pins the exact source, immutable
graph, and previous hash tip. Undo and redo themselves remain in history.
Only the desktop owner may issue the editing and export RPCs.
"""

from __future__ import annotations

import re
import stat
from datetime import UTC, datetime
from pathlib import Path

from . import organoidtracker as tracker
from .json_export import publish_json, validated_json_destination
from .lineage_edits import MAX_EDITS, replay_history
from .research_project import canonical_json, checked_id, parse_json, timestamp

KIND = "lineage_review"
SCHEMA = "loci.lineage-review/v1"
EXPORT = "loci.lineage-audit/v1"
_HASH = re.compile(r"[0-9a-f]{64}")
_REQUEST = re.compile(r"[0-9a-f]{32}")
MAX_REVIEW_MS = 86_400_000


def _keys(value, names):
    if type(value) is not dict or set(value) != set(names):
        raise ValueError("Unexpected lineage review fields")


def _hex(value, pattern=_HASH):
    if type(value) is not str or not pattern.fullmatch(value):
        raise ValueError("Invalid lineage review identity")
    return value


def _root(graph):
    return {
        "schema": SCHEMA,
        "source_id": graph["source_id"],
        "source_sha256": graph["source_sha256"],
        "graph_id": graph["id"],
        "graph_sha256": graph["graph_sha256"],
    }


def _time(value):
    if type(value) is not str or not 25 <= len(value) <= 32:
        raise ValueError("Invalid lineage review timestamp")
    dt = datetime.fromisoformat(value)
    if dt.tzinfo != UTC or dt.isoformat() != value:
        raise ValueError("Expected a UTC lineage review timestamp")


def _effort(value):
    if value is not None and (type(value) is not int or not 0 <= value <= MAX_REVIEW_MS):
        raise ValueError("Review time must be an integer in milliseconds or null")


def _empty(graph):
    binding = _root(graph)
    return {**binding, "events": [], "history_sha256": tracker.digest(binding)}


def _check_event(event):
    _keys(event, {"before", "request_id", "recorded_at", "review_ms", "edit"})
    _hex(event["before"])
    _hex(event["request_id"], _REQUEST)
    _time(event["recorded_at"])
    _effort(event["review_ms"])
    edit = event["edit"]
    if type(edit) is not dict or edit.get("op") not in (
        "accept",
        "break",
        "link",
        "reroute",
        "division",
        "undo",
        "redo",
    ):
        raise ValueError("Unknown lineage review edit")


def validate(record, graph, revision):
    """Recompute the chain, then validate the actual edits and all redo paths."""
    root = _root(graph)
    _keys(record, {*root, "events", "history_sha256"})
    events = record["events"]
    if (
        type(revision) is not int
        or not 0 <= revision <= MAX_EDITS
        or type(events) is not list
        or len(events) != revision
        or any(record[k] != v for k, v in root.items())
    ):
        raise ValueError("Lineage history does not match its revision, graph or acquisition")
    tip = tracker.digest(root)
    seen = set()
    for event in events:
        _check_event(event)
        if event["before"] != tip or event["request_id"] in seen:
            raise ValueError("Lineage history is out of order or repeats a request")
        seen.add(event["request_id"])
        tip = tracker.digest(event)
    if tip != record["history_sha256"]:
        raise ValueError("Lineage history checksum mismatch")
    return replay_history(graph, [e["edit"] for e in events])


def _envelope(document, graph, revision):
    _keys(document, {"id", "kind", "data", "revision", "updated_at"})
    if (
        type(revision) is not int
        or revision < 1
        or document["kind"] != KIND
        or document["id"] != graph["id"]
        or type(document["revision"]) is not int
        or document["revision"] != revision
    ):
        raise ValueError("Invalid lineage review envelope")
    _time(document["updated_at"])
    return validate(document["data"], graph, revision)


def validate_portable(document, documents, sources):
    """An audit trail without its exact immutable input is not portable."""
    matches = [d for d in documents if d["kind"] == tracker.KIND and d["id"] == document["id"]]
    if len(matches) != 1 or matches[0]["revision"] != 1:
        raise ValueError("Missing original graph for lineage review")
    data = matches[0]["data"]
    source = sources.get(data.get("source_id"))
    if source is None:
        raise ValueError("Missing source for lineage review")
    tracker.validate(data, source, document["id"])
    graph = {**data, "id": document["id"], "graph_sha256": tracker.digest(data)}
    _envelope(document, graph, document["revision"])


def _read(db, graph):
    row = db.execute(
        "SELECT revision,record FROM documents WHERE kind=? AND id=?",
        (KIND, graph["id"]),
    ).fetchone()
    if not row:
        data = _empty(graph)
        return data, validate(data, graph, 0)
    envelope = parse_json(row[1])
    view = _envelope(envelope, graph, row[0])
    return envelope["data"], view


def validate_append(db, record, graph_id, expected):
    """Called inside the same immediate transaction that writes the new envelope."""
    row = db.execute(
        "SELECT revision,record FROM documents WHERE kind=? AND id=?",
        (tracker.KIND, graph_id),
    ).fetchone()
    if not row or row[0] != 1:
        raise ValueError("The original lineage graph is missing")
    envelope = parse_json(row[1])
    data = envelope["data"]
    sha = tracker.digest(data)
    if (
        sha[:32] != graph_id
        or envelope["kind"] != tracker.KIND
        or envelope["revision"] != 1
        or envelope["id"] != graph_id
    ):
        raise ValueError("Original lineage graph changed")
    source = db.execute("SELECT record FROM sources WHERE id=?", (data["source_id"],)).fetchone()
    if not source:
        raise ValueError("The original lineage source is missing")
    tracker.validate(data, parse_json(source[0]), graph_id)
    graph = {**data, "id": graph_id, "graph_sha256": sha}
    current, _ = _read(db, graph)
    validate(record, graph, expected + 1)
    if record["events"][-1]["before"] != current["history_sha256"]:
        raise ValueError("Lineage history cannot be replaced")


def _bound(project, binding):
    _keys(binding, {"source_id", "source_sha256", "graph_id", "graph_sha256"})
    graph = tracker.load(
        project,
        {
            "source_id": checked_id(binding["source_id"]),
            "source_sha256": _hex(binding["source_sha256"]),
        },
        checked_id(binding["graph_id"]),
    )
    if graph["graph_sha256"] != _hex(binding["graph_sha256"]):
        raise ValueError("The selected lineage graph changed")
    return graph


def _snapshot(project, graph):
    with project.connection() as db:
        record, view = _read(db, graph)
    return {**record, "revision": len(record["events"]), **view}


def current(project, binding):
    return _snapshot(project, _bound(project, binding))


def _expected(snapshot, expected):
    _keys(expected, {"revision", "history_sha256"})
    revision = expected["revision"]
    if (
        type(revision) is not int
        or revision != snapshot["revision"]
        or _hex(expected["history_sha256"]) != snapshot["history_sha256"]
    ):
        raise ValueError("Lineage review changed. Reload the saved history before continuing.")


def _source_guard(project, binding):
    """Bracket the full native read and SQLite commit with file and locator checks."""
    source_id = checked_id(binding["source_id"])
    source = project.source(source_id)
    if source.get("source_kind") != "native" or not source.get("private_path"):
        raise ValueError("Relink the original OME-TIFF before editing the lineage")
    path = Path(source["private_path"])

    def stamp():
        try:
            s = path.lstat()
        except OSError:
            raise ValueError("The linked image is unavailable") from None
        if not stat.S_ISREG(s.st_mode):
            raise ValueError("Use the original regular file for lineage review")
        return s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns

    before = stamp()
    identity = tracker.digest(source)

    def check():
        if tracker.digest(project.source(source_id)) != identity or stamp() != before:
            raise ValueError("The linked image changed during lineage review")

    return check


def append(project, binding, expected, action):
    _keys(binding, {"source_id", "source_sha256", "graph_id", "graph_sha256"})
    check = _source_guard(project, binding)
    graph = _bound(project, binding)
    check()
    state = _snapshot(project, graph)
    _keys(action, {"request_id", "review_ms", "edit"})
    _keys(expected, {"revision", "history_sha256"})
    events = state["events"]
    event = {**action, "before": expected["history_sha256"], "recorded_at": timestamp()}
    _check_event(event)
    if events and events[-1]["request_id"] == event["request_id"]:
        # Lost acknowledgement of the last successful request. Compare the
        # canonical record including the earlier tip, except for server time.
        event["recorded_at"] = events[-1]["recorded_at"]
        if (
            type(expected["revision"]) is int
            and expected["revision"] == len(events) - 1
            and tracker.digest(event) == state["history_sha256"]
        ):
            return state
        raise ValueError("The last lineage request has different contents")
    _expected(state, expected)
    if len(events) >= MAX_EDITS:
        raise ValueError("Lineage history has reached 10,000 events")
    data = {**_root(graph), "events": [*events, event], "history_sha256": tracker.digest(event)}
    view = validate(data, graph, len(events) + 1)
    project.put_document(
        KIND, graph["id"], data, expected_revision=len(events), publication_guard=check
    )
    return {**data, "revision": len(events) + 1, **view}


def export_audit(project, binding, expected, destination):
    """Export the original graph, replayable history, final links, and an independent time axis."""
    target = validated_json_destination(project, destination)
    graph = _bound(project, binding)
    state = _snapshot(project, graph)
    _expected(state, expected)
    frames = [node[0] - graph["first"] for node in graph["nodes"]]
    times = graph.get("elapsed_s")
    elapsed = [
        times[frame] if times is not None else frame * graph["interval_s"] for frame in frames
    ]
    payload = {
        "schema": EXPORT,
        "graph": graph,
        "review": state,
        "indexing": "zero-based node, edge, event and source-frame indices",
        "node_columns": ["upstream_time", "source_x", "source_y", "source_z"],
        "edge_columns": ["from_node", "to_node", "link_probability", "marginal_probability"],
        "source_frame_by_node": frames,
        "elapsed_s_by_node": elapsed,
        "clock": "Plane DeltaT" if times is not None else "TimeIncrement",
        "duration_s_by_review_edge": [elapsed[b] - elapsed[a] for a, b, *_ in state["edges"]],
        "effort": {
            "recorded_ms": sum(e["review_ms"] or 0 for e in state["events"]),
            "timed_events": sum(e["review_ms"] is not None for e in state["events"]),
            "untimed_events": sum(e["review_ms"] is None for e in state["events"]),
            "basis": "Optional focused interaction timer. Not total labor or evidence of accuracy.",
        },
    }
    encoded = canonical_json(payload).encode("utf-8") + b"\n"

    def check():
        _expected(current(project, binding), expected)

    return {
        "sha256": publish_json(target, encoded, before_publish=check),
        "bytes": len(encoded),
        "history_sha256": state["history_sha256"],
    }
