"""Immutable polygon definitions evaluated on complete, exact, ordered table pairs."""

from collections import Counter

from . import experiment_observations as tables
from . import observation_pair as pairs
from .observation_populations import MAX_POPULATIONS_PER_TABLE, _name, _sha
from .research_groups import _hash, _inside_polygon, _polygon
from .research_project import canonical_json, checked_id

KIND = "observation_polygon"
SCHEMA = "loci.paired-cell-polygon/v1"
EXPORT_SCHEMA = "loci.paired-cell-polygon-export/v1"
PREFIX = "experiment_observations_polygon_"
AXES = {"x_table_id", "y_table_id"}
PAIR_KEYS = AXES | {"x_report_hash", "y_report_hash"}


def _evaluate(reports, vertices):
    vertices = _polygon(vertices)
    edges = list(zip(vertices, vertices[1:] + vertices[:1], strict=True))
    xs, ys = zip(*vertices, strict=True)
    left, right, bottom, top = min(xs), max(xs), min(ys), max(ys)
    xr, yr = pairs.joined_rows(reports)
    counts = dict.fromkeys(
        (
            "total",
            "finite",
            "incomplete",
            "members",
            "outside",
            "tied_objects",
            "tied_members",
            "x_missing",
            "y_missing",
            "x_null",
            "y_null",
        ),
        0,
    )
    counts["total"] = len(xr)
    members, positions, member_positions = [], Counter(), Counter()
    for key in sorted(xr):
        x, y = xr[key], yr[key]
        for axis, row in (("x", x), ("y", y)):
            if row["status"] != "value":
                counts[f"{axis}_{row['status']}"] += 1
        if x["value"] is None or y["value"] is None:
            counts["incomplete"] += 1
            continue
        point = x["value"], y["value"]
        positions[point] += 1
        if (
            left <= point[0] <= right
            and bottom <= point[1] <= top
            and _inside_polygon(point, edges)
        ):
            members.append(key)
            member_positions[point] += 1
    counts.update(finite=len(xr) - counts["incomplete"], members=len(members))
    counts["outside"] = counts["finite"] - counts["members"]
    counts["tied_objects"] = sum(n for n in positions.values() if n > 1)
    counts["tied_members"] = sum(n for n in member_positions.values() if n > 1)
    record = {"schema": SCHEMA, "vertices": vertices, "edge_policy": "include", "counts": counts}
    for axis, report in zip("xy", reports, strict=True):
        digest = report["report_hash"]
        record[f"{axis}_table_id"] = digest[:32]
        record[f"{axis}_report_hash"] = digest
        record[f"{axis}_features"] = [tables.field_feature(report, b) for b in report["bindings"]]
    # The full report digests bind every value and its grid. The digest also binds
    # this particular polygon even if another polygon selects exactly the same keys.
    grouped = {}
    for key in members:
        grouped.setdefault(key[2], []).append(key[-1])
    record["membership_sha256"] = _hash([record, grouped])
    return record, members, xr, yr


def validate_document(record, identity, revision):
    required = AXES | {
        "schema",
        "vertices",
        "edge_policy",
        "counts",
        "membership_sha256",
        "name",
        "x_report_hash",
        "y_report_hash",
        "x_features",
        "y_features",
        "population_sha256",
    }
    tables._keyset(record, required, "saved polygon")
    if (
        record["schema"] != SCHEMA
        or record["edge_policy"] != "include"
        or type(revision) is not int
        or revision != 1
        or _name(record["name"]) != record["name"]
        or record["x_table_id"] == record["y_table_id"]
        or any(
            record[f"{a}_table_id"] != _sha(record[f"{a}_report_hash"], "report")[:32] for a in "xy"
        )
        or record["population_sha256"]
        != _hash({k: v for k, v in record.items() if k != "population_sha256"})
        or identity != record["population_sha256"][:32]
    ):
        raise ValueError("Invalid saved polygon identity")
    _polygon(record["vertices"])


def _replay(doc, reports):
    record = doc["data"]
    validate_document(record, doc["id"], doc["revision"])
    preview, members, xr, yr = _evaluate(reports, record["vertices"])
    expected = {**preview, "name": record["name"], "population_sha256": record["population_sha256"]}
    if canonical_json(record) != canonical_json(expected):
        raise ValueError("Saved polygon membership or table bindings disagree")
    return members, xr, yr


def _document(project, identity):
    docs = project.documents(KIND, document_id=checked_id(identity))
    if len(docs) != 1 or docs[0]["id"] != identity or docs[0]["kind"] != KIND:
        raise ValueError("Choose an exact saved polygon")
    return docs[0]


def validate_retained(project, doc):
    reports = [tables.stored_report(project, doc["data"][f"{a}_table_id"]) for a in "xy"]
    _replay(doc, reports)


def validate_native(project):
    with project.connection() as db:
        identities = db.execute("SELECT id FROM documents WHERE kind=?", (KIND,)).fetchall()
    for (identity,) in identities:
        doc = _document(project, identity)
        validate_retained(project, doc)


def validate_portable_references(doc, documents):
    reports = []
    for axis in "xy":
        identity = doc["data"][f"{axis}_table_id"]
        matches = [d for d in documents if d["kind"] == tables.KIND and d["id"] == identity]
        if len(matches) != 1:
            raise ValueError("Saved polygon requires both exact observation tables")
        reports.append(matches[0]["data"]["report"])
    _replay(doc, reports)


def _rows(keys, xr, yr):
    return [
        {
            "target": dict(zip((*pairs.IDENTITY, "label"), k, strict=True)),
            "x": xr[k]["value"],
            "y": yr[k]["value"],
        }
        for k in keys
    ]


def _listing(project, axes):
    with project.connection() as db:
        rows = db.execute(
            """SELECT id,json_extract(record,'$.data.name') FROM documents
            WHERE kind=? AND json_extract(record,'$.data.x_table_id')=?
            AND json_extract(record,'$.data.y_table_id')=? ORDER BY rowid DESC LIMIT ?""",
            (KIND, axes["x_table_id"], axes["y_table_id"], MAX_POPULATIONS_PER_TABLE + 1),
        ).fetchall()
    if len(rows) > MAX_POPULATIONS_PER_TABLE:
        raise ValueError("Too many saved polygons on this pair")
    return [{"population_id": checked_id(i), "name": _name(n)} for i, n in rows]


def execute(project, operation, request, check=None):
    action = operation.removeprefix(PREFIX)
    extra = {
        "preview": {"vertices"},
        "save": {"vertices", "name", "membership_sha256"},
        "get": {"population_id", "offset"},
        "list": set(),
    }
    if action not in extra:
        raise ValueError("Unknown polygon operation")
    if action == "preview" and "offset" in request:
        extra[action].add("offset")
    tables._keyset(request, PAIR_KEYS | extra[action], "paired polygon request")
    axes = {k: checked_id(request[k]) for k in AXES}
    digests = [_sha(request[f"{a}_report_hash"], "axis table") for a in "xy"]
    if any(axes[f"{a}_table_id"] != digest[:32] for a, digest in zip("xy", digests, strict=True)):
        raise ValueError("Polygon axis requires its exact saved table digest")
    if action == "list":
        for axis, digest in zip("xy", digests, strict=True):
            if tables.stored_report(project, axes[f"{axis}_table_id"])["report_hash"] != digest:
                raise ValueError("Saved polygon table digest changed")
        return {**axes, "groups": _listing(project, axes)}
    reports = pairs.load_pair(project, axes, check)
    if [r["report_hash"] for r in reports] != digests:
        raise ValueError("Saved polygon table digest changed")
    offset, _ = tables._paging(request)
    if action == "get":
        doc = _document(project, request["population_id"])
        members, xr, yr = _replay(doc, reports)
        record = doc["data"]
    else:
        record, members, xr, yr = _evaluate(reports, request["vertices"])
        if action == "save":
            if request["membership_sha256"] != record["membership_sha256"]:
                raise ValueError("Polygon preview changed; preview the vertices again")
            record["name"] = _name(request["name"])
            record["population_sha256"] = _hash(record)
            identity = record["population_sha256"][:32]

            def guard():
                if check:
                    check()
                if len(_listing(project, axes)) >= MAX_POPULATIONS_PER_TABLE:
                    raise ValueError("The pair already has 64 saved polygons")
                if any(
                    not pairs.current_status(project, r, check=check)["current"] for r in reports
                ):
                    raise ValueError("Polygon table inputs became stale")

            existing = project.documents(KIND, document_id=identity)
            if existing:
                _replay(existing[0], reports)
                if existing[0]["data"] != record:
                    raise ValueError("Saved polygon identity collision")
            else:
                project.put_document(
                    KIND, identity, record, expected_revision=0, publication_guard=guard
                )
    return {
        "record": record,
        "offset": offset,
        "rows": _rows(members[offset : offset + 25], xr, yr),
    }


def export_membership(project, request, destination):
    from .research_interchange import _atomic_write, _reject_absolute_strings

    tables._keyset(
        request,
        {"table_id", "report_hash", "y_table_id", "population_id", "population_sha256"},
        "polygon export",
    )
    doc = _document(project, request["population_id"])
    record = doc["data"]
    if (
        request["population_sha256"] != record["population_sha256"]
        or request["report_hash"] != record["x_report_hash"]
    ):
        raise ValueError("Polygon export requires the exact saved membership")
    reports = pairs.load_pair(
        project, {"x_table_id": request["table_id"], "y_table_id": request["y_table_id"]}
    )
    keys, xr, yr = _replay(doc, reports)
    if not isinstance(destination, str) or not destination.lower().endswith(".json"):
        raise ValueError("Choose a JSON destination for polygon membership")
    fields = {}
    for report_field in reports[0]["bindings"]:
        fields[report_field["result_id"]] = {
            **{k: report_field[k] for k in pairs.IDENTITY},
            "members": [],
        }
    for key in keys:
        fields[key[2]]["members"].append(
            {"label": key[-1], "x": xr[key]["value"], "y": yr[key]["value"]}
        )
    package = {"schema": EXPORT_SCHEMA, "population": record, "fields": list(fields.values())}
    _reject_absolute_strings(package, "polygon membership export")
    target, digest = _atomic_write(destination, (canonical_json(package) + "\n").encode())
    return {
        "schema": EXPORT_SCHEMA,
        "population_sha256": record["population_sha256"],
        "sha256": digest,
        "basename": target.name,
    }
