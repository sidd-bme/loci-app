"""Immutable cross-field object tables, using the verified raw mean snapshot contract.

A table permits one reviewed grid per registered source and one
explicitly mapped raw mean feature per field. All fields must satisfy the
intensity contract's common study, producer method and acquisition scope.
The observation key is (source_id, result_id, revision_hash, label). Select
1–100 distinct source fingerprints and at most 50,000 observations within the
8 MiB report bound. Pages contain up to 200 objects. A measured zero, an
explicitly undefined value and a missing row field are distinct; a feature
absent from the entire result cannot be selected. Corrected labels require a
separate reviewed result and new snapshot. Their predecessor stays addressable.

Portable and native reopens verify exact retained measurements and review
history. Source pixels are never remeasured in this module. The population
locator verifies the source and owned pixel/voxel at navigation time.
Indexed CPU-component tables use a separate schema bound to the immutable object
index, producing grid and whole-object deletion lineage.
"""

from __future__ import annotations

import hashlib
import json
import math
from bisect import bisect_right
from collections import defaultdict

from . import experiment_intensity as intensity
from .quantitative import exact_keys, integer
from .research_intensity_reports import _native_references
from .research_project import MAX_JSON_BYTES, SHA_PATTERN, canonical_json, checked_id, parse_json

KIND = "observation_table"
SCHEMA = "loci.experiment-observations/v1"
INDEXED_SCHEMA = "loci.experiment-observations/v2"
PLOT_SCHEMA = "loci.experiment-observations-plot/v1"
POLICY = "one-revision-per-source"
PLOT_DEFAULT_MAX_POINTS = 240
PLOT_MAX_POINTS = 500


def _keyset(value, keys, name):
    exact_keys(value, keys, name)
    if set(value) != keys:
        raise ValueError(f"Missing {name} fields")


def _revision(value):
    if not isinstance(value, str) or not SHA_PATTERN.fullmatch(value):
        raise ValueError("Choose an exact result revision hash")
    return value


def validate_document(record, document_id, revision):
    _keyset(record, {"schema", "policy", "report"}, "observation table")
    if (
        record["schema"] not in (SCHEMA, INDEXED_SCHEMA)
        or record["policy"] != POLICY
        or type(revision) is not int
        or revision != 1
    ):
        raise ValueError("Invalid immutable observation table schema, policy or revision")
    indexed = record["schema"] == INDEXED_SCHEMA
    report = intensity.validate_report(record["report"], allow_indexed=indexed)
    if indexed != (report["schema"] == intensity.INDEXED_REPORT_SCHEMA):
        raise ValueError("Observation table and report schemas disagree")
    if document_id != report["report_hash"][:32]:
        raise ValueError("Observation table hash mismatch")
    if any(b["review"]["disposition"] != "reviewed" for b in report["bindings"]):
        raise ValueError("Observation tables require reviewed revisions")
    if len({b["source_sha256"] for b in report["bindings"]}) != len(report["bindings"]):
        raise ValueError("Choose only one grid from each distinct source fingerprint")
    return report


def _stored_document(project, table_id):
    docs = project.documents(KIND, document_id=checked_id(table_id))
    if len(docs) != 1:
        raise ValueError("Choose an exact saved observation table")
    doc = docs[0]
    if doc["kind"] != KIND or doc["id"] != table_id:
        raise ValueError("Observation table identity mismatch")
    return doc


def stored_report(project, table_id):
    doc = _stored_document(project, table_id)
    return validate_document(doc["data"], table_id, doc["revision"])


def load(project, table_id, check=None, *, verify_sources=False, native_page=False):
    if check:
        check()
    checked = checked_id(table_id)
    with project.connection() as connection:
        rows = connection.execute(
            "SELECT record FROM documents WHERE kind=? AND id=? ORDER BY rowid",
            (KIND, checked),
        ).fetchall()
    if len(rows) != 1:
        raise ValueError("Choose an exact saved observation table")
    raw_record = rows[0][0]
    if not isinstance(raw_record, str) or (
        len(raw_record) > MAX_JSON_BYTES // 4 and len(raw_record.encode()) > MAX_JSON_BYTES
    ):
        raise ValueError("Stored record exceeds the permitted size")
    # Bind the SHA-256 digest of the canonical raw document text before parsing.
    # Cache entries are added only once cold validation proves canonical JSON equality.
    raw_digest = hashlib.sha256(raw_record.encode()).digest()
    cache_key = (checked, raw_digest)
    proven = getattr(project, "_verified_indexed_cell_documents", ())
    reuse = native_page and not verify_sources and cache_key in proven
    if reuse:
        doc = json.loads(raw_record)
        if doc["kind"] != KIND or doc["id"] != table_id:
            raise ValueError("Observation table identity mismatch")
        report = doc["data"]["report"]
        indexed = True
    else:
        doc = parse_json(raw_record)
        if doc["kind"] != KIND or doc["id"] != table_id:
            raise ValueError("Observation table identity mismatch")
        indexed = (
            isinstance(doc.get("data"), dict) and doc["data"].get("schema") == INDEXED_SCHEMA
        )
        report = validate_document(doc["data"], table_id, doc["revision"])
    report = _native_references(
        project, report, check=check, verify_sources=verify_sources, reuse_indexed_rows=reuse
    )
    if indexed and not reuse and cache_key not in proven and raw_record == canonical_json(doc):
        project._verified_indexed_cell_documents = (*proven[-15:], cache_key)
    return report


def _create(project, request, check):
    _keyset(request, {"selections", "policy", "compartment", "declaration"}, "table creation")
    if request["policy"] != POLICY:
        raise ValueError("Explicitly choose one result revision per source")
    if not isinstance(request["compartment"], str):
        raise ValueError("Select a raw-channel compartment")
    selections = request["selections"]
    if not isinstance(selections, list) or not 1 <= len(selections) <= intensity.MAX_RESULTS:
        raise ValueError("Select between 1 and 100 result revisions")
    revisions, metrics = {}, {}
    for item in selections:
        _keyset(item, {"result_id", "revision_hash", "metric_id"}, "observation selection")
        identity = checked_id(item["result_id"])
        if identity in revisions:
            raise ValueError("Duplicate observation result selection")
        revisions[identity] = _revision(item["revision_hash"])
        metrics[identity] = item["metric_id"]
    report = intensity.preview(
        project,
        {
            "result_ids": list(revisions),
            "metric_ids": metrics,
            "endpoint": {
                "schema": intensity.ENDPOINT_SCHEMA,
                "kind": "raw-channel-intensity",
                "statistic": "mean",
                "unit": "source-intensity",
                "compartment": request["compartment"],
            },
            "declaration": request["declaration"],
        },
        check=check,
        allow_indexed=True,
    )
    if any(b["revision_hash"] != revisions[b["result_id"]] for b in report["bindings"]):
        raise ValueError("Observation selection requires the exact result revision")
    schema = INDEXED_SCHEMA if report["schema"] == intensity.INDEXED_REPORT_SCHEMA else SCHEMA
    record = {"schema": schema, "policy": POLICY, "report": report}
    table_id = report["report_hash"][:32]

    def guard():
        if check:
            check()
        if not intensity.current_status(project, report, check=check)["current"]:
            raise ValueError("Observation inputs changed before publication")

    project.put_document(KIND, table_id, record, expected_revision=0, publication_guard=guard)
    return {"table_id": table_id}


def _paging(request):
    return (
        integer(request.get("offset", 0), "offset", 0, 2**31 - 1),
        integer(request.get("limit", 50), "limit", 1, 200),
    )


def _listing(project, request):
    exact_keys(request, {"offset", "limit"}, "table listing")
    offset, limit = _paging(request)
    with project.connection() as db:
        db.execute("BEGIN")
        total = db.execute("SELECT count(*) FROM documents WHERE kind=?", (KIND,)).fetchone()[0]
        tables = [
            {"table_id": identity, "report_hash": digest, "created_at": created_at, "total": count}
            for identity, digest, created_at, count in db.execute(
                """SELECT id, json_extract(record,'$.data.report.report_hash'),
                          json_extract(record,'$.data.report.created_at'),
                          json_array_length(record,'$.data.report.observations')
                   FROM documents WHERE kind=? ORDER BY rowid DESC LIMIT ? OFFSET ?""",
                (KIND, limit, offset),
            )
        ]
    return {"tables": tables, "total": total, "offset": offset, "limit": limit}


def field_feature(report, binding):
    channel = binding["channel"]
    feature = {
        "source_id": binding["source_id"],
        "channel_index": channel["index"],
        "channel_name": channel["metadata"]["name"],
        "compartment": report["endpoint"]["compartment"],
        "statistic": report["endpoint"]["statistic"],
        "unit": report["endpoint"]["unit"],
    }
    feature_id = hashlib.sha256(canonical_json(feature).encode()).hexdigest()
    return {**feature, "id": feature_id}


def _bindings_and_features(report):
    bindings, features = {}, []
    for binding in report["bindings"]:
        identity = binding["result_id"]
        feature = field_feature(report, binding)
        feature_id = feature["id"]
        features.append(feature)
        scope = binding["scope"]
        bindings[identity] = {
            **{
                k: binding[k]
                for k in (
                    "result_id",
                    "revision_hash",
                    "source_id",
                    "source_sha256",
                    "sample_document",
                )
            },
            **{
                k: binding[k]
                for k in ("result_schema", "object_table", "label_sha256")
                if k in binding
            },
            "source_name": binding["source"]["name"],
            "review": {
                "disposition": binding["review"]["disposition"],
                "review_sha256": binding["review_sha256"],
            },
            **{k: scope[k] for k in ("geometry", "selection", "shape")},
            "feature_id": feature_id,
        }
    return bindings, features


def query_page(report, request):
    exact_keys(request, {"table_id", "offset", "limit", "find"}, "observation query")
    offset, limit = _paging(request)
    table_id = checked_id(request.get("table_id"))
    bindings, features = _bindings_and_features(report)
    observations = report["observations"]
    if "find" in request:
        if "offset" in request or "limit" in request:
            raise ValueError("Choose paging or exact object lookup")
        key = request["find"]
        _keyset(key, {"source_id", "result_id", "revision_hash", "label"}, "object key")
        binding = bindings.get(checked_id(key["result_id"]))
        label = integer(key["label"], "object label", 1, 0xFFFFFFFF)
        if (
            binding is None
            or binding["source_id"] != checked_id(key["source_id"])
            or binding["revision_hash"] != _revision(key["revision_hash"])
        ):
            raise ValueError("Object source and revision are absent from this table")
        offset = next(
            (
                i
                for i, row in enumerate(observations)
                if row["result_id"] == key["result_id"] and row["label"] == label
            ),
            None,
        )
        if offset is None:
            raise ValueError("Object label is absent from this table")
        limit = 1
    rows = []
    for row in observations[offset : offset + limit]:
        binding = bindings[row["result_id"]]
        rows.append(
            {**row, **{k: binding[k] for k in ("source_id", "revision_hash", "feature_id")}}
        )
    return {
        "table_id": table_id,
        "created_at": report["created_at"],
        "total": len(observations),
        "offset": offset,
        "limit": limit,
        "bindings": list(bindings.values()),
        "features": features,
        "rows": rows,
    }


def _quantile(sorted_values, p):
    n = len(sorted_values)
    pos = p * (n - 1)
    lo = int(math.floor(pos))
    hi = int(math.ceil(pos))
    if lo == hi:
        return sorted_values[lo]
    frac = pos - lo
    a, b = sorted_values[lo], sorted_values[hi]
    diff = b - a
    value = a + diff * frac if math.isfinite(diff) else a * (1.0 - frac) + b * frac
    if not math.isfinite(value):
        raise ValueError("Observation distribution quantile overflow")
    return value


def _quantiles(sorted_values):
    if not sorted_values:
        return None
    return {
        "method": "linear-interpolation-r7",
        "min": sorted_values[0],
        "q25": _quantile(sorted_values, 0.25),
        "median": _quantile(sorted_values, 0.5),
        "q75": _quantile(sorted_values, 0.75),
        "max": sorted_values[-1],
    }


def _sample_indices(n, max_points, required=()):
    if n == 0:
        return []
    if n <= max_points:
        return list(range(n))
    if max_points == 1:
        return [0]
    chosen = [round(i * (n - 1) / (max_points - 1)) for i in range(max_points)]
    pinned = {0, n - 1}
    for target in sorted({idx for idx in required if 0 <= idx < n}):
        if target in chosen:
            pinned.add(target)
            continue
        candidates = [pos for pos, idx in enumerate(chosen) if idx not in pinned]
        if not candidates:
            break
        replace_pos = min(candidates, key=lambda pos: abs(chosen[pos] - target))
        chosen[replace_pos] = target
        pinned.add(target)
    return sorted(chosen)


def _ecdf_steps(sorted_values):
    """Exact right-continuous ECDF steps (u, count(values <= u) / N) at distinct values."""
    n = len(sorted_values)
    if n == 0:
        return []
    steps = []
    idx = 0
    while idx < n:
        val = sorted_values[idx]
        right = bisect_right(sorted_values, val, idx)
        steps.append([val, right / n])
        idx = right
    return steps


def _plot_point(entry, sorted_pos, total_valid, upper_count, cond_pos, cond_valid, cond_upper):
    return {
        "source_id": entry["source_id"],
        "result_id": entry["result_id"],
        "revision_hash": entry["revision_hash"],
        "label": entry["label"],
        "feature_id": entry["feature_id"],
        "value": entry["value"],
        "row_index": entry["row_index"],
        "rank": sorted_pos + 1,
        "ecdf_fraction": upper_count / total_valid,
        "condition": entry["condition"],
        "condition_rank": cond_pos + 1,
        "condition_ecdf_fraction": cond_upper / cond_valid,
        "biological_replicate": entry["biological_replicate"],
    }


def _plot(project, request, check):
    exact_keys(request, {"table_id", "max_points"}, "observation plot query")
    table_id = checked_id(request.get("table_id"))
    max_points = integer(
        request.get("max_points", PLOT_DEFAULT_MAX_POINTS),
        "max_points",
        1,
        PLOT_MAX_POINTS,
    )
    report = load(project, table_id, check=check)
    bindings, features = _bindings_and_features(report)
    observations = report["observations"]

    valid_entries = []
    null_objects = 0
    missing_objects = 0
    condition_counts = defaultdict(lambda: {"total": 0, "valid": 0, "null": 0, "missing": 0})
    condition_valid = defaultdict(list)

    for row_index, row in enumerate(observations):
        binding = bindings[row["result_id"]]
        sample_data = binding["sample_document"]["data"]
        condition = sample_data["condition"]
        counts = condition_counts[condition]
        counts["total"] += 1
        status = row["status"]
        if status == "value":
            counts["valid"] += 1
            entry = {
                "source_id": binding["source_id"],
                "result_id": row["result_id"],
                "revision_hash": binding["revision_hash"],
                "label": row["label"],
                "feature_id": binding["feature_id"],
                "value": row["value"],
                "row_index": row_index,
                "condition": condition,
                "biological_replicate": sample_data["biological_replicate"],
            }
            valid_entries.append(entry)
            condition_valid[condition].append(entry)
        elif status == "null":
            null_objects += 1
            counts["null"] += 1
        else:
            missing_objects += 1
            counts["missing"] += 1

    sorted_valid = sorted(valid_entries, key=lambda item: (item["value"], item["row_index"]))
    total_valid = len(sorted_valid)
    sorted_values = [item["value"] for item in sorted_valid]

    # Compute exact upper cumulative counts F(x) = count(values <= x) / N over full population.
    global_pos_by_row = {item["row_index"]: pos for pos, item in enumerate(sorted_valid)}
    endpoint_conditions = (
        {sorted_valid[0]["condition"], sorted_valid[-1]["condition"]} if total_valid > 0 else set()
    )
    cond_pos_by_row = {}
    required_indices = []
    condition_curves = []
    for cond in report["conditions"]:
        name = cond["condition"]
        counts = condition_counts[name]
        c_sorted = sorted(
            condition_valid[name], key=lambda item: (item["value"], item["row_index"])
        )
        c_n = len(c_sorted)
        c_vals = [item["value"] for item in c_sorted]
        for c_pos, item in enumerate(c_sorted):
            cond_pos_by_row[item["row_index"]] = (
                c_pos,
                c_n,
                bisect_right(c_vals, item["value"]),
            )
        if c_n > 0 and name not in endpoint_conditions:
            required_indices.append(global_pos_by_row[c_sorted[(c_n - 1) // 2]["row_index"]])
        unique_steps = _ecdf_steps(c_vals)
        step_indices = _sample_indices(len(unique_steps), max_points)
        condition_curves.append(
            {
                "condition": name,
                "total_objects": counts["total"],
                "valid_objects": counts["valid"],
                "null_objects": counts["null"],
                "missing_objects": counts["missing"],
                "unique_value_count": len(unique_steps),
                "quantiles": _quantiles(c_vals),
                "sampled": len(unique_steps) > len(step_indices),
                "displayed_count": len(step_indices),
                "steps": [unique_steps[idx] for idx in step_indices],
            }
        )

    point_indices = _sample_indices(total_valid, max_points, required=required_indices)
    points = [
        _plot_point(
            sorted_valid[idx],
            idx,
            total_valid,
            bisect_right(sorted_values, sorted_valid[idx]["value"]),
            *cond_pos_by_row[sorted_valid[idx]["row_index"]],
        )
        for idx in point_indices
    ]

    representatives = []
    if total_valid > 0:
        grouped_roles = defaultdict(list)
        for role, idx in (
            ("min", 0),
            ("q25", (total_valid - 1) // 4),
            ("median", (total_valid - 1) // 2),
            ("q75", (3 * (total_valid - 1)) // 4),
            ("max", total_valid - 1),
        ):
            grouped_roles[idx].append(role)
        for idx, roles in grouped_roles.items():
            representatives.append(
                {
                    "roles": roles,
                    **_plot_point(
                        sorted_valid[idx],
                        idx,
                        total_valid,
                        bisect_right(sorted_values, sorted_valid[idx]["value"]),
                        *cond_pos_by_row[sorted_valid[idx]["row_index"]],
                    ),
                }
            )

    sampled = total_valid > len(points)
    return {
        "schema": PLOT_SCHEMA,
        "table_id": table_id,
        "report_hash": report["report_hash"],
        "created_at": report["created_at"],
        "endpoint": report["endpoint"],
        "declaration": report["declaration"],
        "aggregation": report["aggregation"],
        "bindings": list(bindings.values()),
        "features": features,
        "denominators": {
            "total_objects": len(observations),
            "valid_objects": total_valid,
            "null_objects": null_objects,
            "missing_objects": missing_objects,
            "field_count": len(report["bindings"]),
            "valid_field_count": sum(1 for img in report["images"] if img["mean"] is not None),
            "unassigned_field_count": sum(
                1
                for img in report["images"]
                if img["included"] and img["biological_replicate"] is None
            ),
            "condition_count": len(report["conditions"]),
            "declared_replicate_count": len(report["replicates"]),
            "valid_replicate_count": sum(
                1 for rep in report["replicates"] if rep["mean"] is not None
            ),
        },
        "distribution": {
            "kind": "ecdf",
            "quantiles": _quantiles(sorted_values),
            "sampled": sampled,
            "sampling_policy": (
                "evenly-spaced-order-statistics" if sampled else "all-valid-observations"
            ),
            "displayed_count": len(points),
            "total_valid_count": total_valid,
            "max_points": max_points,
            "points": points,
            "representatives": representatives,
            "condition_curves": condition_curves,
        },
        "conditions": report["conditions"],
        "replicates": report["replicates"],
        "images": report["images"],
    }


def execute(project, operation, request, check=None):
    if operation.startswith("experiment_observations_pca_"):
        from .observation_pca import execute as execute_pca

        return execute_pca(project, operation, request, check)
    if operation.startswith("experiment_observations_polygon_"):
        from .observation_polygon import execute as execute_polygon

        return execute_polygon(project, operation, request, check)
    if operation.startswith("experiment_observations_contrast_"):
        from .observation_contrast import execute as execute_contrast

        return execute_contrast(project, operation, request, check)
    if operation == "experiment_observations_pair":
        from .observation_pair import pair

        return pair(project, request, check)
    if operation.startswith("experiment_observations_population_"):
        from .observation_populations import execute as execute_population

        return execute_population(project, operation, request, check)
    if operation == "experiment_observations_catalog":
        _keyset(request, {"result_ids"}, operation)
        return intensity.catalog(project, request["result_ids"], check=check, allow_indexed=True)
    if operation == "experiment_observations_create":
        return _create(project, request, check)
    if operation == "experiment_observations_get":
        return query_page(
            load(project, request.get("table_id"), check=check, native_page=True), request
        )
    if operation == "experiment_observations_list":
        return _listing(project, request)
    if operation == "experiment_observations_plot":
        return _plot(project, request, check)
    raise ValueError("Unknown study observation operation")
