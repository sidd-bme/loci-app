"""Study Cells support for native CPU components and immutable whole-object deletions."""

import hashlib
import math
from contextlib import closing

from . import indexed_portability
from .research_data_tables import _hash_row, _metric_value, _metrics, _raw_rows
from .research_tiled_store import iter_object_rows


def verified_parent(result, source, get_result, check=None):
    """Check each retained revision to the native root without recursion."""
    child = result
    immediate = None
    while True:
        if check:
            check()
        parent_id = child["parent_id"]
        parent = get_result(parent_id) if parent_id is not None else None
        try:
            indexed_portability.validate_metadata(child, source, parent)
        except (KeyError, TypeError, IndexError, AttributeError) as exc:
            raise ValueError("Malformed indexed CPU component or deletion provenance") from exc
        if child is result:
            immediate = parent
        if parent is None:
            return immediate
        # validate_metadata requires strictly increasing counts toward the root.
        child = parent


def _same_json_value(left, right):
    if type(left) is not type(right):
        return False
    if type(left) is float:
        if not (math.isfinite(left) and math.isfinite(right)):
            raise ValueError("Non-finite JSON values are invalid")
        return left == right and math.copysign(1.0, left) == math.copysign(1.0, right)
    if isinstance(left, dict):
        return len(left) == len(right) and all(
            key in right and _same_json_value(value, right[key]) for key, value in left.items()
        )
    if isinstance(left, list):
        return len(left) == len(right) and all(
            _same_json_value(a, b) for a, b in zip(left, right, strict=True)
        )
    return left == right


def _same_json_ignoring(left, right, *, ignore_key="nearest_centroid_distance"):
    if type(left) is not type(right):
        return False
    if not isinstance(left, dict):
        return _same_json_value(left, right)
    if len(left) - (ignore_key in left) != len(right) - (ignore_key in right):
        return False
    return all(
        key in right and _same_json_value(value, right[key])
        for key, value in left.items()
        if key != ignore_key
    )


def _retained_rows(project, result, parent, check):
    with closing(_raw_rows(project, {"result": result}, check)) as rows:
        if parent is None:
            yield from rows
            return
        removed = result["provenance"]["correction"]["operations"][0]["label"]
        found = False
        with closing(iter_object_rows(project, parent["object_table"], check=check)) as originals:
            for original in originals:
                if original["label"] == removed:
                    found = True
                    continue
                row = next(rows, None)
                # Only the distance to a nearest neighbour can change after deletion.
                if row is None or not _same_json_ignoring(
                    original, row, ignore_key="nearest_centroid_distance"
                ):
                    raise ValueError("Indexed deletion changed a surviving label or measurement")
                yield row
        if not found or next(rows, None) is not None:
            raise ValueError("Indexed deletion disagrees with retained parent labels")


def inspect_rows(project, result, parent, check=None):
    """Hash stored rows and project literal means in one ordered scan per index."""
    if project is None:
        raise ValueError("Indexed observations require their retained object index")
    channel = result["provenance"]["measurement_channel_name"]
    digest = hashlib.sha256()
    descriptor = None
    observations = []
    for row in _retained_rows(project, result, parent, check):
        _hash_row(digest, result, row)
        if set(row["intensity"]) - {channel}:
            raise ValueError("Indexed measurements disagree with the producing channel")
        if descriptor is None and channel in row["intensity"]:
            descriptor = next(
                d
                for d in _metrics(row)
                if d.get("channel") == channel and d.get("statistic") == "mean"
            )
        value, status = _metric_value(row, descriptor) if descriptor else (None, "missing")
        observations.append(
            {"result_id": result["id"], "label": row["label"], "value": value, "status": status}
        )
    return {
        "descriptors": [descriptor] if descriptor else [],
        "total_count": len(observations),
        "row_sha256": digest.hexdigest(),
    }, observations
