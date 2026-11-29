"""Named inclusive raw-mean ranges over immutable study observation tables."""

from __future__ import annotations

from . import experiment_observations as observations
from .quantitative import exact_keys
from .research_population import _bound, _hash
from .research_project import SHA_PATTERN, canonical_json, checked_id, checked_text

KIND = "observation_population"
SCHEMA = "loci.observation-population/v1"
EXPORT_SCHEMA = "loci.observation-population-export/v1"
MAX_POPULATIONS_PER_TABLE = 64
TABLE_KEYS = {"table_id", "report_hash"}
RANGE_KEYS = TABLE_KEYS | {"minimum", "maximum"}
GET_KEYS = TABLE_KEYS | {"population_id"}


def _sha(value, name):
    if not isinstance(value, str) or not SHA_PATTERN.fullmatch(value):
        raise ValueError(f"Choose an exact {name} SHA-256")
    return value


def _name(value):
    from .research_interchange import _reject_absolute_strings

    name = checked_text(value, "Population name", 128).strip()
    if not name or not name.isprintable():
        raise ValueError("Population name must be single-line text")
    _reject_absolute_strings(name, "Cell population name")
    return name


def _evaluate(report, minimum, maximum):
    minimum = _bound(minimum, "Range minimum")
    maximum = _bound(maximum, "Range maximum")
    if minimum > maximum:
        raise ValueError("Range minimum exceeds maximum")
    bounds = {"minimum": minimum, "maximum": maximum, "edge_policy": "include"}

    mappings = []
    field_counts = {}
    for binding in report["bindings"]:
        feature = observations.field_feature(report, binding)
        mapping = {
            **{k: binding[k] for k in ("source_id", "source_sha256", "result_id", "revision_hash")},
            "feature": feature,
            "metric_id": binding["descriptor"]["id"],
        }
        mappings.append(mapping)
        field_counts[binding["result_id"]] = dict.fromkeys(
            ("members", "finite", "null", "missing"), 0
        )

    members = []
    for row in report["observations"]:
        counts = field_counts[row["result_id"]]
        status = row["status"]
        if status == "value":
            counts["finite"] += 1
            if minimum <= row["value"] <= maximum:
                counts["members"] += 1
                members.append(row)
        else:
            counts[status] += 1

    fields = [{**m, "counts": field_counts[m["result_id"]]} for m in mappings]
    counts = {
        key: sum(c[key] for c in field_counts.values())
        for key in ("members", "finite", "null", "missing")
    }
    labels_by_result = {m["result_id"]: [] for m in mappings}
    for row in members:
        labels_by_result[row["result_id"]].append(row["label"])
    # In this exact table each result identifies one source and immutable revision.
    # Grouping labels by result makes the compound key compact and reproducible.
    membership_sha256 = _hash(
        {
            "report_hash": report["report_hash"],
            "labels_by_result": labels_by_result,
        }
    )
    return {
        "schema": SCHEMA,
        "table_id": report["report_hash"][:32],
        "report_hash": report["report_hash"],
        "range": bounds,
        "endpoint": report["endpoint"],
        "fields": fields,
        "counts": counts,
        "membership_sha256": membership_sha256,
    }, members


def _unsigned(record):
    return {key: value for key, value in record.items() if key != "population_sha256"}


def validate_document(record, identity, revision):
    observations._keyset(
        record,
        {
            "schema",
            "table_id",
            "report_hash",
            "range",
            "endpoint",
            "fields",
            "counts",
            "membership_sha256",
            "name",
            "population_sha256",
        },
        "saved cell population",
    )
    if (
        record["schema"] != SCHEMA
        or type(revision) is not int
        or revision != 1
        or record["name"] != _name(record["name"])
        or record["table_id"] != _sha(record["report_hash"], "cell table")[:32]
        or record["population_sha256"] != _hash(_unsigned(record))
        or identity != record["population_sha256"][:32]
    ):
        raise ValueError("Saved cell population identity is invalid")
    observations._keyset(
        record["range"], {"minimum", "maximum", "edge_policy"}, "cell population range"
    )


def _replay(document, report):
    record = document["data"]
    validate_document(record, document["id"], document["revision"])
    if report["report_hash"] != record["report_hash"]:
        raise ValueError("Cell population belongs to a different saved table snapshot")
    interval = record["range"]
    expected, members = _evaluate(report, interval["minimum"], interval["maximum"])
    if canonical_json({**expected, "name": record["name"]}) != canonical_json(_unsigned(record)):
        raise ValueError("Saved cell population does not match its exact table membership")
    return members


def validate_portable_references(document, documents):
    record = document["data"]
    table = next(
        (d for d in documents if d["kind"] == observations.KIND and d["id"] == record["table_id"]),
        None,
    )
    if table is None:
        raise ValueError("Cell population is missing its saved observation table")
    report = table["data"]["report"]  # Observation table documents are validated independently.
    _replay(document, report)


def validate_table_populations(project, report):
    rows = _listing(project, report["report_hash"][:32], report["report_hash"])
    for row in rows:
        _replay(_document(project, row["population_id"]), report)


def _check_table_hash(report, expected):
    if report["report_hash"] != expected:
        raise ValueError("Cell population belongs to a different saved table snapshot")


def _document(project, identity):
    docs = project.documents(KIND, document_id=checked_id(identity))
    if len(docs) != 1 or docs[0]["kind"] != KIND or docs[0]["id"] != identity:
        raise ValueError("Choose an exact saved cell population")
    return docs[0]


def _listing(project, table_id, report_hash):
    with project.connection() as db:
        rows = db.execute(
            """SELECT id, json_extract(record,'$.data.name'),
                      json_extract(record,'$.data.report_hash')
               FROM documents WHERE kind=? AND json_extract(record,'$.data.table_id')=?
               ORDER BY rowid DESC LIMIT ?""",
            (KIND, table_id, MAX_POPULATIONS_PER_TABLE + 1),
        ).fetchall()
    if len(rows) > MAX_POPULATIONS_PER_TABLE or any(digest != report_hash for _, _, digest in rows):
        raise ValueError("Saved cell population listing contradicts the table snapshot")
    return [{"population_id": identity, "name": _name(name)} for identity, name, _ in rows]


def _page(document, members, offset, limit):
    record = document["data"]
    mapped = {row["result_id"]: row for row in record["fields"]}
    rows = []
    for row in members[offset : offset + limit]:
        field = mapped[row["result_id"]]
        rows.append(
            {
                **row,
                "source_id": field["source_id"],
                "revision_hash": field["revision_hash"],
                "feature_id": field["feature"]["id"],
            }
        )
    return {
        "population_id": document["id"],
        "record": record,
        "offset": offset,
        "limit": limit,
        "rows": rows,
    }


def execute(project, operation, request, check=None):
    operation = operation.removeprefix("experiment_observations_population_")
    keys = {
        "list": TABLE_KEYS,
        "get": GET_KEYS | {"offset", "limit"},
        "preview": RANGE_KEYS,
        "save": RANGE_KEYS | {"name", "membership_sha256"},
    }
    if operation not in keys:
        raise ValueError("Unknown study cell population operation")
    exact_keys(request, keys[operation], "cell population request")
    table_id = checked_id(request.get("table_id"))
    report_hash = _sha(request.get("report_hash"), "cell table")
    if operation == "list":
        report = observations.stored_report(project, table_id)
        _check_table_hash(report, report_hash)
        return {
            "table_id": table_id,
            "report_hash": report_hash,
            "populations": _listing(project, table_id, report_hash),
        }

    if operation == "get":
        offset, limit = observations._paging(request)
        document = _document(project, request.get("population_id"))
        report = observations.load(project, table_id, check=check)
        _check_table_hash(report, report_hash)
        return _page(document, _replay(document, report), offset, limit)

    report = observations.load(project, table_id, check=check)
    _check_table_hash(report, report_hash)
    preview, members = _evaluate(report, request.get("minimum"), request.get("maximum"))
    if operation == "preview":
        return preview
    if preview["membership_sha256"] != _sha(request.get("membership_sha256"), "preview membership"):
        raise ValueError("Cell population membership changed; preview the range again")
    record = {**preview, "name": _name(request.get("name"))}
    record["population_sha256"] = _hash(record)
    identity = record["population_sha256"][:32]

    def guard():
        if check:
            check()
        _check_table_hash(observations.stored_report(project, table_id), report_hash)
        if len(_listing(project, table_id, report_hash)) >= MAX_POPULATIONS_PER_TABLE:
            raise ValueError("This cell table already contains 64 saved populations")

    existing = project.documents(KIND, document_id=identity)
    if existing:
        _replay(existing[0], report)
        if existing[0]["data"] != record:
            raise ValueError("Saved cell population identity already exists")
        document = existing[0]
    else:
        document = project.put_document(
            KIND, identity, record, expected_revision=0, publication_guard=guard
        )
    return _page(document, members, 0, 25)


def export_membership(project, request, destination):
    from .research_interchange import _atomic_write, _reject_absolute_strings

    observations._keyset(request, GET_KEYS | {"population_sha256"}, "cell population export")
    table_id = checked_id(request["table_id"])
    document = _document(project, request["population_id"])
    report = observations.load(project, table_id)
    _check_table_hash(report, _sha(request["report_hash"], "cell table"))
    members = _replay(document, report)
    record = document["data"]
    if record["population_sha256"] != _sha(request["population_sha256"], "population"):
        raise ValueError("Saved cell population changed before export")
    if not isinstance(destination, str) or not destination.lower().endswith(".json"):
        raise ValueError("Choose an absolute .json destination for cell population membership")
    grouped = {field["result_id"]: [] for field in record["fields"]}
    for row in members:
        grouped[row["result_id"]].append({"label": row["label"], "value": row["value"]})
    package = {
        "schema": EXPORT_SCHEMA,
        "population_id": document["id"],
        "population": record,
        "members_by_result": grouped,
    }
    _reject_absolute_strings(package, "cell population export")
    data = (canonical_json(package) + "\n").encode()
    target, digest = _atomic_write(destination, data)
    return {
        "schema": EXPORT_SCHEMA,
        "population_sha256": record["population_sha256"],
        "sha256": digest,
        "basename": target.name,
    }
