"""Read-only Nimbus scores for one native field and one exact saved instance mask."""

from __future__ import annotations

import hashlib
import math
from collections.abc import Callable, Mapping
from typing import TYPE_CHECKING, Any

import numpy as np

from .mask_field import read_field
from .quantitative import integer
from .research_project import checked_id

if TYPE_CHECKING:
    from .workbench import Workbench

_REQUEST = {"result_id", "revision_hash", "channel", "single_field_dataset"}
_MODEL = "nimbus-v1"
_MAX_ROWS = 1024


def score_marker(
    workbench: Workbench,
    request: dict[str, Any],
    *,
    authorized_revisions: Mapping[str, str] | None = None,
    check: Callable[[], bool | None] | None = None,
) -> dict[str, Any]:
    """Score a complete field. Delegated callers grant the source channels and exact revisions."""

    def guard():
        if check is not None and check():
            raise InterruptedError("Nimbus scoring cancelled.")

    guard()
    if (
        not isinstance(request, dict)
        or set(request) != _REQUEST
        or request["single_field_dataset"] is not True
    ):
        raise ValueError(
            "Declare one complete field as the Nimbus dataset and select a saved mask and channel."
        )
    identity = checked_id(request["result_id"])
    revision = request["revision_hash"]
    channel = integer(request["channel"], "Nimbus channel", 0, 255)

    def validate(meta, selection, count):
        if not 1 <= count <= _MAX_ROWS:
            raise ValueError("Nimbus requires 1–1024 saved objects in the complete field.")
        if any(
            side < 64 or side > 1024 or side % 32
            for side in (selection["width"], selection["height"])
        ):
            raise ValueError(
                "Choose one original scalar field, 64–1024 pixels on each side, divisible by 32."
            )
        integer(channel, "Nimbus channel", 0, meta["dimensions"]["c"] - 1)

    field = read_field(
        workbench,
        identity,
        revision,
        (channel,),
        nuclei=False,
        validate=validate,
        grants=authorized_revisions,
        check=guard,
    )
    source, raw, labels = field.source, field.planes[0], field.labels
    marker = source["metadata"]["channel_names"][channel]
    if (
        not 1 <= len(marker) <= 96
        or marker != marker.strip()
        or not any(c.isalnum() for c in marker)
        or not all(c.isalnum() or c in " _+-.()[]" for c in marker)
    ):
        marker = f"Channel {channel + 1}"
    ids, inverse, counts = np.unique(labels.ravel(), return_inverse=True, return_counts=True)
    start = int(ids[0] == 0)
    means = np.bincount(inverse, weights=raw.ravel())[start:] / counts[start:]
    ids, counts = ids[start:], counts[start:]
    if not 1 <= len(ids) <= _MAX_ROWS:
        raise ValueError("Nimbus requires 1–1024 saved objects in the complete field.")

    guard()
    from . import zoo_nimbus, zoo_specialists

    checkpoint = zoo_specialists.profile(_MODEL).checkpoint
    prediction = zoo_nimbus.predict(
        checkpoint.read(cancel_check=guard),
        raw,
        labels,
        marker=marker,
        single_field_dataset=True,
        cancel_check=guard,
    )
    guard()
    meta = prediction.metadata
    scores = prediction.scores
    normalization = meta.get("normalization_value")
    if (
        meta.get("model") != _MODEL
        or meta.get("model_sha256") != checkpoint.sha256
        or meta.get("marker") != marker
        or meta.get("source_sha256") != hashlib.sha256(raw.tobytes()).hexdigest()
        or meta.get("labels_uint32_sha256") != hashlib.sha256(labels.tobytes()).hexdigest()
        or meta.get("quantile") != 0.999
        or type(normalization) not in {int, float}
        or not 0 < normalization < math.inf
        or prediction.object_ids.dtype.kind not in "iu"
        or not np.array_equal(ids, prediction.object_ids)
        or scores.shape != ids.shape
        or scores.dtype.kind != "f"
        or not 0 <= scores.min() <= scores.max() <= 1
    ):
        raise ValueError("Nimbus returned invalid scores or a different field, mask or model.")

    field.recheck(workbench, field.records[identity], authorized_revisions, guard)
    return {
        "schema": "loci.nimbus-scores/v1",
        "result_id": identity,
        "revision_hash": revision,
        "source_id": source["id"],
        "source_sha256": source["sha256"],
        "channel": channel,
        "marker": marker,
        "single_field_dataset": True,
        "model_id": _MODEL,
        "model_sha256": checkpoint.sha256,
        "normalization_value": float(normalization),
        "quantile": 0.999,
        "total": len(ids),
        "rows": [
            {"label": int(i), "score": float(s), "mean_intensity": float(v), "area_px": int(n)}
            for i, s, v, n in zip(ids, scores, means, counts, strict=True)
        ],
    }
