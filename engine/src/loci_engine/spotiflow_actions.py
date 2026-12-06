"""Read a selected count page only after checking both immutable parents."""

from .research_review import review_sha256
from .spotiflow import KIND, _digest, counts, label_grid


def authorized_binding(agent, w, request):
    policy = agent.policy
    if (policy.delegation or {}).get("result_scope") != "granted-sources":
        raise PermissionError("Spot counts require delegated result access")
    source_id = request["source_id"]
    grant = policy.source_grant(w.project, source_id)
    source = w.project.source(source_id)
    meta = source["metadata"]
    dims = meta["dimensions"]
    # CSV rows carry no acquisition metadata or proof of the upstream model's input footprint.
    if (
        source["source_kind"] != "native"
        or grant.sha256 != request["source_sha256"]
        or grant.sha256 != source["sha256"]
        or grant.crop != (0, 0, dims["x"], dims["y"])
        or 0 not in grant.level
        or any(
            tuple(sorted(values)) != tuple(range(dims[k]))
            for k, values in (("c", grant.c), ("t", grant.t), ("z", grant.z))
        )
    ):
        raise PermissionError("Spot counts require the full native source grant")
    table_sha = request["table_sha256"]
    with w.project.connection() as db:
        # Read only the binding and budget before parsing any external point coordinates.
        row = db.execute(
            "SELECT json_extract(record,'$.data.t'),json_extract(record,'$.data.c'),"
            "json_extract(record,'$.data.z'),length(record) FROM documents WHERE kind=? AND id=? "
            "AND revision=1 AND json_extract(record,'$.data.source_id')=? "
            "AND json_extract(record,'$.data.source_sha256')=?",
            (KIND, table_sha[:32], source_id, grant.sha256),
        ).fetchone()
        mask = db.execute(
            "SELECT json_extract(record,'$.provenance.selection.c') FROM results WHERE id=? "
            "AND json_extract(record,'$.source_id')=? AND json_extract(record,'$.source_sha256')=? "
            "AND json_extract(record,'$.revision_hash')=? "
            "AND json_type(record,'$.provenance.selection.c')='integer'",
            (request["result_id"], source_id, grant.sha256, request["revision_hash"]),
        ).fetchone()
    if row is None or row[1] not in grant.measurement_channels:
        raise PermissionError("Spot table is unavailable under this grant")
    if mask is None or mask[0] not in grant.measurement_channels:
        raise PermissionError("The label channel or revision is unavailable under this grant")
    result = agent._authorize_result(w, request["result_id"], verify_scientific_arrays=False)
    if (
        result["source_id"] != source_id
        or result["source_sha256"] != grant.sha256
        or result["revision_hash"] != request["revision_hash"]
        or result["schema"] != "loci.research-result/v1"
    ):
        raise PermissionError("Label revision is unavailable under this grant")
    label_c = (result["provenance"].get("selection") or {}).get("c")
    if type(label_c) is not int or label_c != mask[0]:
        raise PermissionError("The label channel exceeds the grant")
    if row[3] * 12 + dims["x"] * dims["y"] * 96 > policy.memory_bytes:
        raise PermissionError("Spot or label data exceed the delegated memory bound")
    history = w.project._bound_review_history(result["id"], result["revision_hash"])
    if (
        not history
        or history[-1]["disposition"] != "reviewed"
        or review_sha256(history[-1]) != request["review_sha256"]
    ):
        raise PermissionError("The selected label review changed")
    binding = dict(
        source_id=source_id,
        source_sha256=grant.sha256,
        series=meta["selected_series"],
        t=row[0],
        c=row[1],
        z=row[2],
        width=dims["x"],
        height=dims["y"],
    )
    document = w.project.documents(KIND, document_id=table_sha[:32])
    if len(document) != 1 or _digest(document[0]["data"]) != table_sha:
        raise PermissionError("The exact spot table is unavailable under this grant")
    label_grid(w, binding, result, request["revision_hash"])
    return binding


def count_page(agent, w, request):
    binding = authorized_binding(agent, w, request)
    table_sha = request["table_sha256"]
    result = counts(
        w,
        binding,
        table_sha[:32],
        request["result_id"],
        request["revision_hash"],
        request["offset"],
        request["limit"],
        working_bytes=agent.policy.memory_bytes,
        check=agent.policy.recheck,
    )
    if (
        result["table"]["document_sha256"] != table_sha
        or result["review_sha256"] != request["review_sha256"]
    ):
        raise PermissionError("The selected spot table or review is unavailable")
    # Only the aggregate fields are granted by this action. The model declaration is user text.
    return {k: v for k, v in result.items() if k != "table"} | {"table_sha256": table_sha}
