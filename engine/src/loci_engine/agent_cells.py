"""Project a single human-selected immutable Cells table onto its granted columns."""

from .agent_study import authorize_result, verify_table_parent
from .experiment_observations import query_page, stored_report
from .research_intensity_reports import references


def authorized_report(policy, workbench):
    """Authorize every parent before opening retained arrays for this snapshot."""
    digest = policy.saved_table_sha256
    scope = "saved-table" if policy.table_only else "granted-sources"
    if not digest or (policy.delegation or {}).get("result_scope") != scope:
        raise PermissionError("Choose an exact saved Cells table in the workbench")
    policy.require_disclosure("measurements")
    policy.recheck()
    try:
        report = stored_report(workbench.project, digest[:32])
        if report["report_hash"] != digest:
            raise ValueError
        for binding in report["bindings"]:
            policy.recheck()
            if policy.table_only:
                verify_table_parent(policy, workbench, binding)
                continue
            parent = authorize_result(
                policy, workbench, binding["result_id"], verify_scientific_arrays=False
            )
            if any(
                parent[key] != binding[key]
                for key in ("source_id", "source_sha256", "revision_hash")
            ):
                raise ValueError
            measured = policy.sources[binding["source_id"]].measurement_channels
            if "cellpose_preview" in parent["provenance"]:
                # authorize_result checked this model grant against the exact inference plane.
                measured = policy.cellpose_scope["measurement_channels"]
            if binding["channel"]["index"] not in measured:
                raise PermissionError
        return references(workbench.project, report, allow_indexed=True, check=policy.recheck)
    except (OSError, ValueError, KeyError, TypeError):
        raise PermissionError("Saved Cells table or its inputs exceed the current grant") from None


def read_page(policy, workbench, request):
    if not policy.saved_table_sha256 or request.get("table_id") != policy.saved_table_sha256[:32]:
        raise PermissionError("Cells table is outside the grant")
    report = authorized_report(policy, workbench)
    page = query_page(report, request)
    policy.recheck()
    return {
        **{k: page[k] for k in ("table_id", "total", "offset", "limit")},
        "report_hash": report["report_hash"],
        "features": [
            {
                k: feature[k]
                for k in ("id", "source_id", "channel_index", "compartment", "statistic", "unit")
            }
            for feature in page["features"]
        ],
        "rows": [
            {
                k: row[k]
                for k in (
                    "source_id",
                    "result_id",
                    "revision_hash",
                    "label",
                    "feature_id",
                    "status",
                    "value",
                )
            }
            for row in page["rows"]
        ],
    }
