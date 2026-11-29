"""Local study navigation. Pages contain identities, never scientific summaries."""

from .quantitative import integer
from .research_project import SHA_PATTERN, checked_id, checked_text


def metadata_page(project, *, limit, source_id, cursor):
    """Inspect up to limit records; a sparse source can produce empty intermediate pages."""
    limit = integer(limit, "result metadata page size", 1, 100)
    if source_id is not None:
        project.source(checked_id(source_id))
    scope = {"project_id": project.meta["project_id"], "source_id": source_id}
    items = []
    with project.connection() as connection:
        connection.execute("BEGIN")
        if cursor is None:
            end = connection.execute(
                "SELECT rowid,id FROM results ORDER BY rowid DESC LIMIT 1"
            ).fetchone()
            after = 0
        else:
            if (
                not isinstance(cursor, dict)
                or set(cursor) != {*scope, "after", "end"}
                or any(cursor[key] != value for key, value in scope.items())
            ):
                raise ValueError("Result metadata cursor belongs to a different query")
            anchor = connection.execute(
                "SELECT rowid FROM results WHERE id=?", (checked_id(cursor["after"]),)
            ).fetchone()
            end = connection.execute(
                "SELECT rowid,id FROM results WHERE id=?", (checked_id(cursor["end"]),)
            ).fetchone()
            if anchor is None or end is None or anchor[0] > end[0]:
                raise ValueError("Result metadata cursor references an invalid history window")
            after = anchor[0]
        next_cursor = None
        if end:
            rows = connection.execute(
                "SELECT rowid,id,record FROM results WHERE rowid>? AND rowid<=? "
                "ORDER BY rowid LIMIT ?",
                (after, end[0], limit),
            )
            for position, identity, encoded in rows:
                record = project._decode_result(identity, encoded)
                source = checked_id(record["source_id"])
                if source_id is None or source == source_id:
                    parent = record["parent_id"]
                    fingerprint = record["source_sha256"]
                    if not isinstance(fingerprint, str) or not SHA_PATTERN.fullmatch(fingerprint):
                        raise ValueError("Result metadata has an invalid source fingerprint")
                    items.append(
                        {
                            "id": identity,
                            "source_id": source,
                            "source_sha256": fingerprint,
                            "parent_id": None if parent is None else checked_id(parent),
                            "revision_hash": record["revision_hash"],
                            "kind": checked_text(record["kind"], "result kind", 64),
                            "created_at": checked_text(record["created_at"], "creation time", 64),
                        }
                    )
                next_cursor = (
                    None if position == end[0] else {**scope, "after": identity, "end": end[1]}
                )
    return {"items": items, "next_cursor": next_cursor}
