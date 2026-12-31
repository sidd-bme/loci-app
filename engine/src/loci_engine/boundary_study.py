"""Study retention of immutable Xenium comparisons and Visium HD regions."""

from .research_cytassist import digest
from .research_project import canonical_json, checked_id

KIND = "boundary_comparison"
REGION = "visium_region"


def validate(doc, identity, revision):
    from .research_interchange import _reject_absolute_strings
    from .xenium_review import replay

    try:
        if (
            type(revision) is not int
            or revision != 1
            or replay(doc)["content_sha256"][:32] != identity
        ):
            raise ValueError
    except Exception:
        raise ValueError("The saved boundary comparison is inconsistent.") from None
    _reject_absolute_strings(doc, "boundary comparison")
    return doc


def validate_field(kind, doc, identity, revision):
    if kind == KIND:
        return validate(doc, identity, revision)
    from .hd_region import replay
    from .research_interchange import _reject_absolute_strings

    if (
        kind != REGION
        or type(revision) is not int
        or revision != 1
        or replay(doc).metadata["content_sha256"][:32] != identity
    ):
        raise ValueError("The saved Visium HD region is inconsistent.")
    _reject_absolute_strings(doc, "Visium HD region")
    return doc


def validate_envelope(record, kind, key):
    from datetime import UTC, datetime

    if (
        set(record) != {"kind", "id", "revision", "updated_at", "data"}
        or record["kind"] != kind
        or record["id"] != key
    ):
        raise ValueError("Invalid saved field envelope")
    if kind == REGION:
        stamp = record["updated_at"]
        if not isinstance(stamp, str) or len(stamp) > 64:
            raise ValueError("Invalid saved region timestamp")
        when = datetime.fromisoformat(stamp)
        if when.tzinfo != UTC or when.isoformat() != stamp:
            raise ValueError("Invalid saved region timestamp")
    return validate_field(kind, record["data"], key, record["revision"])


def load(project, sha, *, kind=KIND):
    from .research_project import SHA_PATTERN

    if not isinstance(sha, str) or not SHA_PATTERN.fullmatch(sha):
        raise ValueError("Choose a saved boundary comparison.")
    key = sha[:32]
    rows = project.documents(kind, document_id=key)
    if len(rows) != 1 or rows[0]["id"] != key or rows[0]["kind"] != kind:
        raise ValueError("This comparison is missing from the current study.")
    doc = validate_envelope(rows[0], kind, key)
    if doc["content_sha256"] != sha:
        raise ValueError("The selected comparison changed.")
    return doc


def retain(project, doc, guard, *, kind=KIND):
    sha = doc["content_sha256"]
    if project.documents(kind, document_id=sha[:32]):
        if canonical_json(load(project, sha, kind=kind)) != canonical_json(doc):
            raise ValueError("This comparison changed.")
        guard()
        return
    project.put_document(kind, sha[:32], doc, expected_revision=0, publication_guard=guard)


def catalog(project):
    # Keep images and detections out of ordinary snapshots and the picker.
    with project.connection() as connection:
        rows = connection.execute(
            """
            SELECT kind, id, json_extract(record,'$.data.content_sha256'),
                    CASE WHEN kind=? THEN json_extract(record,'$.data.feature.label')
                         ELSE json_extract(record,'$.data.edit.target') END,
                    CASE WHEN kind=? THEN json_extract(record,'$.updated_at')
                         ELSE json_extract(record,'$.data.created_at') END
            FROM documents WHERE kind IN (?,?) ORDER BY rowid DESC
            """,
            (REGION, REGION, KIND, REGION),
        )
        entries = []
        for kind, key, sha, target, created in rows:
            if checked_id(key) != sha[:32]:
                raise ValueError("Invalid boundary comparison index.")
            entry = dict(content_sha256=sha, target=target, created_at=created)
            if kind == REGION:
                entry["kind"] = "region"
            entries.append(entry)
    return dict(project_id=project.meta["project_id"], title=project.meta["title"], items=entries)


def read(project, sha):
    doc = load(project, sha)
    return dict(kind="comparison", sha256=digest(doc), document=doc)


def export(project, sha, destination):
    from .json_export import publish_json, validated_json_destination

    path = validated_json_destination(project, destination)
    doc = load(project, sha)
    result = publish_json(
        path, canonical_json(doc).encode(), before_publish=lambda: load(project, sha)
    )
    return dict(sha256=result, content_sha256=sha, created_at=doc["created_at"])


def q20_summary(doc):
    """Disclosure allowlist. Never pass arbitrary fields, IDs, notes or image data."""
    result = doc["result"]
    counted = [m for m in result["changes"] if m["quality"] >= 20]
    return {
        "content_sha256": doc["content_sha256"],
        "minimum_quality": 20,
        "scope": "Saved field including visible parts of edge cells. Original section not checked.",
        **{
            state: {k: result[state][k] for k in ("genes", "other", "assigned", "unassigned")}
            for state in ("before", "after")
        },
        "transferred": sum(m["before"] is not None and m["after"] is not None for m in counted),
        "newly_assigned": sum(m["before"] is None for m in counted),
        "newly_unassigned": sum(m["after"] is None for m in counted),
    }
