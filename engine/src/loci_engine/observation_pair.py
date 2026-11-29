"""Descriptive pairing of two immutable, independently verified raw-mean snapshots."""

from . import experiment_observations as tables
from .experiment_intensity import current_status
from .research_project import checked_id

IDENTITY = ("source_id", "source_sha256", "result_id", "revision_hash")
VALID_DISPLAY = 240
INCOMPLETE_DISPLAY = 20


def _index(report):
    bindings = {binding["result_id"]: binding for binding in report["bindings"]}
    prefixes = {
        result_id: tuple(binding[key] for key in IDENTITY)
        for result_id, binding in bindings.items()
    }
    # load() already rejects duplicate result/label keys within each immutable table.
    rows = {(*prefixes[row["result_id"]], row["label"]): row for row in report["observations"]}
    return bindings, rows


def load_pair(project, request, check=None):
    tables._keyset(request, {"x_table_id", "y_table_id"}, "paired table request")
    ids = [checked_id(request[key]) for key in ("x_table_id", "y_table_id")]
    if ids[0] == ids[1]:
        raise ValueError("Choose two distinct saved feature tables")
    reports = [tables.load(project, identity, check=check) for identity in ids]
    for report in reports:
        if not current_status(project, report, check=check)["current"]:
            raise ValueError("A saved table has stale study inputs")
    return reports


def joined_rows(reports):
    (xb, xr), (yb, yr) = map(_index, reports)
    if xb.keys() != yb.keys() or xr.keys() != yr.keys():
        raise ValueError("The saved tables require identical fields, revisions and object keys")
    for key in xb:
        for attr in (*IDENTITY, "scope", "sample_document"):
            if xb[key][attr] != yb[key][attr]:
                raise ValueError(
                    "The saved tables have incompatible field, grid or sample identity"
                )
    return xr, yr


def pair(project, request, check=None):
    reports = load_pair(project, request, check)
    xr, yr = joined_rows(reports)
    features = [
        [tables.field_feature(report, binding) for binding in report["bindings"]]
        for report in reports
    ]
    counts = {f"{axis}_{kind}": 0 for axis in ("x", "y") for kind in ("missing", "null", "zero")}
    complete, incomplete = [], []
    for key in sorted(xr):
        x, y = xr[key], yr[key]
        for axis, row in (("x", x), ("y", y)):
            if row["status"] != "value":
                counts[f"{axis}_{row['status']}"] += 1
            elif row["value"] == 0:
                counts[f"{axis}_zero"] += 1
        (complete if x["status"] == y["status"] == "value" else incomplete).append(key)
    displayed = []
    for keys, limit in ((complete, VALID_DISPLAY), (incomplete, INCOMPLETE_DISPLAY)):
        for idx in tables._sample_indices(len(keys), limit):
            key = keys[idx]
            displayed.append(
                {
                    "target": dict(zip((*IDENTITY, "label"), key, strict=True)),
                    "x": xr[key]["value"],
                    "x_status": xr[key]["status"],
                    "y": yr[key]["value"],
                    "y_status": yr[key]["status"],
                }
            )

    def domain(rows):
        if complete:
            return [
                min(rows[k]["value"] for k in complete),
                max(rows[k]["value"] for k in complete),
            ]
        return None

    return {
        **request,
        "x_report_hash": reports[0]["report_hash"],
        "y_report_hash": reports[1]["report_hash"],
        "x_domain": domain(xr),
        "y_domain": domain(yr),
        **counts,
        "x_features": features[0],
        "y_features": features[1],
        "total": len(xr),
        "valid": len(complete),
        "rows": displayed,
    }
