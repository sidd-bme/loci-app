"""Explicit one-to-one biological replicate contrasts over an immutable Cells table."""

import math
import re

from . import experiment_observations as tables
from .experiment_intensity import _mean
from .research_population import _hash
from .research_project import SHA_PATTERN, canonical_json, checked_id, checked_text

KIND = "observation_contrast"
SCHEMA = "loci.paired-replicate-contrast/v1"
PREFIX = "experiment_observations_contrast_"
BASE = {"table_id", "report_hash"}
MAX_COMPARISONS = 64
MAX_PAIRS = 50


def _digest(value):
    if not isinstance(value, str) or not SHA_PATTERN.fullmatch(value):
        raise ValueError("Expected the full SHA-256 of the selected table or comparison")
    return value


def _design(value):
    from .research_interchange import _reject_absolute_strings

    tables._keyset(
        value,
        {"name", "pairing_basis", "reference_condition", "comparison_condition", "pairs"},
        "pairing design",
    )
    name = checked_text(value["name"], "Comparison name", 128).strip()
    basis = checked_text(value["pairing_basis"], "Pairing rationale", 512).strip()
    if not name.isprintable():
        raise ValueError("Comparison name must be single-line text")
    _reject_absolute_strings([name, basis], "pairing declaration")
    reference = checked_text(value["reference_condition"], "Reference condition")
    comparison = checked_text(value["comparison_condition"], "Comparison condition")
    if reference == comparison:
        raise ValueError("Choose two different conditions")
    pairs = value["pairs"]
    if not isinstance(pairs, list) or not 1 <= len(pairs) <= MAX_PAIRS:
        raise ValueError("Declare between 1 and 50 one-to-one biological replicate pairs")
    left, right = set(), set()
    for pair in pairs:
        tables._keyset(
            pair, {"reference_replicate", "comparison_replicate"}, "biological replicate pair"
        )
        a = checked_text(pair["reference_replicate"], "Reference replicate")
        b = checked_text(pair["comparison_replicate"], "Comparison replicate")
        if a in left or b in right:
            raise ValueError("Each biological replicate can appear only once per condition")
        left.add(a)
        right.add(b)
    return {
        "name": name,
        "pairing_basis": basis,
        "reference_condition": reference,
        "comparison_condition": comparison,
        "pairs": sorted(pairs, key=lambda row: row["reference_replicate"]),
    }


def contrast_sensitivity(report, value):
    """Compare paired biological replicate contrasts under equal-field vs valid-cell-weighted
    replicate summaries without modifying the primary saved equal-field contrast or N."""
    from .experiment_intensity import replicate_sensitivity

    design = _design(value)
    reference, comparison = design["reference_condition"], design["comparison_condition"]
    sens = replicate_sensitivity(report)
    by_key = {(row["condition"], row["biological_replicate"]): row for row in sens["replicates"]}
    pair_rows = []
    eq_diffs, cw_diffs = [], []
    for pair in design["pairs"]:
        a, b = pair["reference_replicate"], pair["comparison_replicate"]
        left, right = by_key.get((reference, a)), by_key.get((comparison, b))
        if left is None or right is None:
            raise ValueError(
                "The declared biological replicate is absent from its selected condition"
            )
        eq_diff = (
            right["equal_field_mean"] - left["equal_field_mean"]
            if left["equal_field_mean"] is not None and right["equal_field_mean"] is not None
            else None
        )
        cw_diff = (
            right["valid_cell_weighted_mean"] - left["valid_cell_weighted_mean"]
            if left["valid_cell_weighted_mean"] is not None
            and right["valid_cell_weighted_mean"] is not None
            else None
        )
        if eq_diff is not None:
            eq_diffs.append(eq_diff)
        if cw_diff is not None:
            cw_diffs.append(cw_diff)
        pair_rows.append(
            {
                **pair,
                "equal_field_difference": eq_diff,
                "valid_cell_weighted_difference": cw_diff,
                "difference_shift": (
                    eq_diff - cw_diff if eq_diff is not None and cw_diff is not None else None
                ),
                "reference_imbalance_ratio": left["field_count_imbalance_ratio"],
                "comparison_imbalance_ratio": right["field_count_imbalance_ratio"],
            }
        )
    return {
        "schema": "loci.paired-replicate-contrast-sensitivity/v1",
        "declared_pairs": len(pair_rows),
        "equal_field_mean_difference": _mean(eq_diffs),
        "valid_cell_weighted_mean_difference": _mean(cw_diffs),
        "pairs": pair_rows,
    }


def evaluate(report, value):
    design = _design(value)
    reference, comparison = design["reference_condition"], design["comparison_condition"]
    reps = {(row["condition"], row["biological_replicate"]): row for row in report["replicates"]}
    examples = {}
    for row in report["observations"]:
        if row["status"] == "value":
            examples.setdefault(row["result_id"], row["label"])
    fields = {}
    for row in report["images"]:
        fields[row["result_id"]] = {
            key: row[key] for key in ("source_id", "result_id", "revision_hash")
        } | {
            "field_mean": row["mean"],
            "finite_objects": row["valid_object_count"],
            "total_objects": row["object_count"],
            "null_objects": row["null_object_count"],
            "missing_objects": row["missing_object_count"],
            "example_label": examples.get(row["result_id"]),
        }
    pairs = []
    differences = []
    matched = {reference: set(), comparison: set()}
    for pair in design["pairs"]:
        a, b = pair["reference_replicate"], pair["comparison_replicate"]
        if (reference, a) not in reps or (comparison, b) not in reps:
            raise ValueError(
                "The declared biological replicate is absent from its selected condition"
            )
        left, right = reps[(reference, a)], reps[(comparison, b)]
        difference = None
        if left["mean"] is not None and right["mean"] is not None:
            difference = right["mean"] - left["mean"]
            if not math.isfinite(difference):
                raise ValueError("The signed difference exceeds the finite measurement range")
            differences.append(difference)
        pairs.append(
            {
                **pair,
                "reference_mean": left["mean"],
                "comparison_mean": right["mean"],
                "difference": difference,
                "reference_fields": [fields[k] for k in left["result_ids"]],
                "comparison_fields": [fields[k] for k in right["result_ids"]],
            }
        )
        matched[reference].add(a)
        matched[comparison].add(b)
    summary = {
        "declared_pairs": len(pairs),
        "complete_pairs": len(differences),
        "mean_difference": _mean(differences),
    }
    for side, condition in (("reference", reference), ("comparison", comparison)):
        summary["unpaired_" + side] = sorted(
            r for c, r in reps if c == condition and r not in matched[condition]
        )
        summary["unassigned_" + side + "_fields"] = sum(
            row["condition"] == condition and row["biological_replicate"] is None
            for row in report["images"]
        )
    record = {
        "schema": SCHEMA,
        "table_id": report["report_hash"][:32],
        "report_hash": report["report_hash"],
        "unit": report["endpoint"]["unit"],
        "design": design,
        "pairs": pairs,
        "summary": summary,
    }
    return {**record, "comparison_sha256": _hash(record)}


def validate_document(record, identity, revision):
    tables._keyset(
        record,
        BASE | {"schema", "comparison_sha256", "unit", "design", "pairs", "summary"},
        "paired comparison",
    )
    digest = _digest(record["comparison_sha256"])
    if (
        type(revision) is not int
        or revision != 1
        or record["schema"] != SCHEMA
        or identity != digest[:32]
        or checked_id(record["table_id"]) != _digest(record["report_hash"])[:32]
        or digest != _hash({k: v for k, v in record.items() if k != "comparison_sha256"})
        or record["design"] != _design(record["design"])
    ):
        raise ValueError("Invalid paired comparison identity or design")


def replay(document, report):
    record = document["data"]
    validate_document(record, document["id"], document["revision"])
    if record["report_hash"] != report["report_hash"] or canonical_json(record) != canonical_json(
        evaluate(report, record["design"])
    ):
        raise ValueError(
            "Paired comparison differs from its saved table or declared replicate values"
        )
    return record


def validate_portable_references(document, documents):
    parents = [
        d for d in documents if d["kind"] == tables.KIND and d["id"] == document["data"]["table_id"]
    ]
    if len(parents) != 1:
        raise ValueError("Paired comparison requires its original observation table")
    replay(document, parents[0]["data"]["report"])


def summaries(project, table_id):
    with project.connection() as db:
        return db.execute(
            """SELECT id, json_extract(record,'$.data.design.name'),
                      json_extract(record,'$.data.comparison_sha256')
            FROM documents WHERE kind=? AND json_extract(record,'$.data.table_id')=?
                  ORDER BY rowid DESC LIMIT ?""",
            (KIND, table_id, MAX_COMPARISONS + 1),
        ).fetchall()


def validate_table(project, report):
    rows = summaries(project, report["report_hash"][:32])
    if len(rows) > MAX_COMPARISONS:
        raise ValueError("Too many saved comparisons for one table")
    for identity, _, _ in rows:
        replay(project.documents(KIND, document_id=identity)[0], report)


def execute(project, operation, request, check=None, *, verify_sources=False):
    action = operation.removeprefix(PREFIX)
    extra = {
        "list": set(),
        "get": {"comparison_sha256"},
        "preview": {"design"},
        "save": {"design", "comparison_sha256"},
    }
    if action not in extra:
        raise ValueError("Unknown paired comparison operation")
    tables._keyset(request, BASE | extra[action], "paired comparison request")
    table_id = checked_id(request["table_id"])
    report = tables.load(project, table_id, check=check, verify_sources=verify_sources)
    if _digest(request["report_hash"]) != report["report_hash"]:
        raise ValueError("The paired comparison requires the exact saved table fingerprint")
    if action == "list":
        return {
            "table_id": table_id,
            "report_hash": report["report_hash"],
            "comparisons": [
                {"name": name, "comparison_sha256": digest}
                for _, name, digest in summaries(project, table_id)
            ],
        }
    if action == "get":
        binding = _digest(request["comparison_sha256"])
        docs = project.documents(KIND, document_id=binding[:32])
        if len(docs) != 1 or docs[0]["data"]["comparison_sha256"] != binding:
            raise ValueError("Select an existing paired comparison from this table")
        return replay(docs[0], report)
    record = evaluate(report, request["design"])
    if action == "preview":
        return record
    if _digest(request["comparison_sha256"]) != record["comparison_sha256"]:
        raise ValueError("The design or the values changed. Preview the comparison again.")
    identity = record["comparison_sha256"][:32]
    existing = project.documents(KIND, document_id=identity)
    if existing:
        if canonical_json(replay(existing[0], report)) != canonical_json(record):
            raise ValueError("Saved comparison identifier collision")
        return record

    def guard():
        if check:
            check()
        items = summaries(project, table_id)
        if len(items) >= MAX_COMPARISONS:
            raise ValueError("This table already contains 64 saved comparisons")
        if any(name == record["design"]["name"] for _, name, _ in items):
            raise ValueError("Choose a different comparison name within this table")

    project.put_document(KIND, identity, record, expected_revision=0, publication_guard=guard)
    return record


def export_comparison(project, request, destination):
    from .json_export import _validated_destination, publish_bytes
    from .research_interchange import _reject_absolute_strings

    figure = isinstance(request, dict) and "format" in request
    if figure and request["format"] != "svg":
        raise ValueError("Unsupported paired figure format")
    target = _validated_destination(project, destination, ".svg" if figure else ".json")
    binding = {k: v for k, v in request.items() if k != "format"} if figure else request
    record = execute(project, PREFIX + "get", binding, verify_sources=figure)
    _reject_absolute_strings(record, "paired comparison")
    # These are the only user-authored strings. Reject embedded absolute paths
    # as well as standalone paths before publishing the declaration unchanged.
    for value in (
        record["design"]["name"],
        record["design"]["pairing_basis"],
        record["design"]["reference_condition"],
        record["design"]["comparison_condition"],
        *record["summary"]["unpaired_reference"],
        *record["summary"]["unpaired_comparison"],
        *(rep for pair in record["design"]["pairs"] for rep in pair.values()),
    ):
        if re.search(r"""(?:^|[\s=:(\["'])(?:/[^\s]|[A-Za-z]:[\\/]|\\\\|~/)|file://""", value):
            raise ValueError("Paired comparison text contains a local path")
    if figure:
        from .observation_contrast_figure import render_svg

        content = render_svg(record)
    else:
        content = (canonical_json(record) + "\n").encode()
    digest = publish_bytes(target, content)
    return {**request, "basename": target.name, "sha256": digest}
