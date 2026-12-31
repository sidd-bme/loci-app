"""Immutable spot counts. The spatial bookmark may change without replacing a count."""

from .cytassist_portability import managed_inputs, original_size
from .cytassist_region import _evaluate_region_in_tx, _software_identity
from .research_cytassist import bounded_int, digest, verify_inputs
from .research_project import SHA_PATTERN, canonical_json, checked_id, parse_json, timestamp

KIND = "cytassist_count"
SCHEMA = "loci.cytassist-count/v1"
REFERENCE = {"annotation_id", "annotation_revision", "region_sha256", "count_sha256"}


def check_reference(ref):
    if not isinstance(ref, dict) or set(ref) != REFERENCE:
        raise ValueError("Invalid saved region count reference")
    checked_id(ref["annotation_id"])
    bounded_int(ref["annotation_revision"], 1, 2**31 - 1)
    for name in ("count_sha256", "region_sha256"):
        if not isinstance(ref[name], str) or not SHA_PATTERN.fullmatch(ref[name]):
            raise ValueError("Invalid saved region count digest")


def _unpack(row):
    if row is None:
        raise ValueError("The saved region count is missing")
    key, revision, raw = row
    doc = parse_json(raw)
    if not isinstance(doc, dict) or not isinstance(doc.get("data"), dict):
        raise ValueError("Invalid saved count document")
    data = doc["data"]
    payload = data.get("count")
    software = data.get("software")
    if (
        not isinstance(payload, dict)
        or not isinstance(software, dict)
        or set(software) != {"kind", "sha256", "engine_version", "python_version"}
        or not all(isinstance(v, str) and v for v in software.values())
        or not SHA_PATTERN.fullmatch(software["sha256"])
    ):
        raise ValueError("Invalid saved count provenance")
    ref = payload.get("region")
    check_reference(ref)
    if (
        set(doc) != {"id", "kind", "revision", "updated_at", "data"}
        or doc["kind"] != KIND
        or doc["id"] != key
        or key != ref["count_sha256"][:32]
        or type(doc["revision"]) is not int
        or doc["revision"] != revision
        or revision != 1
        or set(data) != {"schema", "count", "software", "record_sha256"}
        or data["schema"] != SCHEMA
        or data["record_sha256"] != digest([SCHEMA, payload, data["software"]])
    ):
        raise ValueError("Saved region count failed verification")
    return data


def bound_count(db, sid, feature_id, ref):
    check_reference(ref)
    data = _unpack(
        db.execute(
            "SELECT id,revision,record FROM documents WHERE kind=? AND id=?",
            (KIND, ref["count_sha256"][:32]),
        ).fetchone()
    )
    payload = data["count"]
    if payload["id"] != sid or payload["feature_id"] != feature_id or payload["region"] != ref:
        raise ValueError("Saved count belongs to another section, feature or boundary")
    return data


def count_choices(db, sid):
    # Only send compact menu entries. Validate the full membership on selection.
    choices = []
    for row in db.execute(
        """SELECT id,revision,record FROM documents WHERE kind=?
        AND json_extract(record,'$.data.count.id')=? ORDER BY rowid DESC""",
        (KIND, sid),
    ):
        item = _unpack(row)["count"]
        choices.append(
            dict(
                item["region"],
                feature_id=item["feature_id"],
                symbol=item["symbol"],
                label=item["label"],
            )
        )
    return choices


def _payload(section, result, boundary):
    if result["state"] != "measured":
        raise ValueError("Only a measured feature can be saved as a region count")
    region = result["region"]
    return {
        "id": section["id"],
        "input_sha256": section["input_sha256"],
        "feature_id": result["feature_id"],
        "symbol": result["symbol"],
        "label": region["label"],
        "region": {
            "annotation_id": region["annotation_id"],
            "annotation_revision": region["annotation_revision"],
            "region_sha256": region["region_sha256"],
            "count_sha256": result["count_sha256"],
        },
        "annotations": boundary,
        "summary": result["summary"],
        # The verified section catalog supplies the coordinates on replay.
        "members": [[r["barcode"], r["umi"], r["on_boundary"]] for r in result["rows"]],
    }


def read_count(project, db, sid, feature_id, req):
    ref = {key: req[key] for key in REFERENCE}
    data = bound_count(db, sid, feature_id, ref)
    payload = data["count"]
    section, paths, result, boundary = _evaluate_region_in_tx(
        project,
        db,
        sid,
        feature_id,
        ref["annotation_id"],
        ref["annotation_revision"],
        ref["region_sha256"],
        snapshot=payload,
    )
    # Compare canonical encodings so false and 0 cannot substitute for one another.
    if canonical_json(_payload(section, result, boundary)) != canonical_json(payload):
        raise ValueError("Saved region count disagrees with the original measurements")
    return (
        section,
        paths,
        result,
        {
            "saved_count_sha256": ref["count_sha256"],
            "saved_count_software": data["software"],
        },
    )


def retain_count(project, db, view):
    """Called with the view's writer reservation, after its revision was checked."""
    sid, feature_id, ref = view["active"]["id"], view["feature_id"], view["region"]
    check_reference(ref)
    key = ref["count_sha256"][:32]
    if db.execute("SELECT 1 FROM documents WHERE kind=? AND id=?", (KIND, key)).fetchone():
        section, paths, _, _ = read_count(project, db, sid, feature_id, ref)
    else:
        section, paths, result, boundary = _evaluate_region_in_tx(
            project,
            db,
            sid,
            feature_id,
            ref["annotation_id"],
            ref["annotation_revision"],
            ref["region_sha256"],
        )
        payload = _payload(section, result, boundary)
        if payload["region"] != ref:
            raise ValueError("The displayed count changed. Reload the region before saving.")
        software = _software_identity()
        data = {
            "schema": SCHEMA,
            "count": payload,
            "software": software,
            "record_sha256": digest([SCHEMA, payload, software]),
        }
        record = canonical_json(
            dict(id=key, kind=KIND, revision=1, updated_at=timestamp(), data=data)
        )
        db.execute("INSERT INTO documents VALUES(?,?,?,?)", (KIND, key, 1, record))
    # Count the actual pages after both writes, while a failed check still rolls them back.
    managed, _ = managed_inputs(project, db)
    originals = sum(original_size(project.root / path, role) for path, role in managed.items())
    pages = db.execute("PRAGMA page_count").fetchone()[0]
    page_size = db.execute("PRAGMA page_size").fetchone()[0]
    if (
        project.artifact_bytes_used() + originals + pages * page_size
        > project.meta["disk_budget_bytes"]
    ):
        raise ValueError("Saved count exceeds the study storage budget")
    verify_inputs(project, section, paths)


def verify_archived_counts(project, documents):
    """Replay every retained count, including those no longer in the current view."""
    with project.connection() as db:
        db.execute("BEGIN")
        for doc in documents:
            if doc["kind"] == KIND:
                count = _unpack((doc["id"], doc["revision"], canonical_json(doc)))["count"]
                read_count(project, db, count["id"], count["feature_id"], count["region"])
