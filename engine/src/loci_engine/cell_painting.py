"""Exploratory deep profiles of saved nuclear centres in one native Cell Painting field."""

from __future__ import annotations

import hashlib
import math
from collections.abc import Callable, Mapping
from typing import TYPE_CHECKING, Any

import numpy as np

from .mask_field import read_field
from .quantitative import integer
from .research_project import checked_id
from .zoo_painting import CROP_SIZE, MAX_CELLS, MODEL

if TYPE_CHECKING:
    from .workbench import Workbench


def field_roles(source: dict, declarations: dict) -> tuple[str | None, ...]:
    """Accept literal role labels only. Never infer a stain from a display name or colour."""
    known = {role.casefold(): role for role in MODEL.channels}
    names = source["metadata"]["channel_names"]
    if (
        source["id"] != declarations.get("source_id")
        or source["sha256"] != declarations.get("source_sha256")
        or len(names) != 5
        or len(declarations["channels"]) != 5
    ):
        raise ValueError("Check the five channel declarations for this acquisition.")
    resolved = []
    for i, entry in enumerate(declarations["channels"]):
        values = {
            names[i].strip().casefold(),
            entry["name"].strip().casefold(),
            entry["marker"].strip().casefold(),
        }
        roles = [known[v] for v in values if v in known]
        if entry["index"] != i or len(roles) > 1 or any(r in resolved for r in roles):
            raise ValueError("Resolve conflicting Cell Painting channel declarations.")
        resolved.append(roles[0] if roles else None)
    return tuple(resolved)


def channel_order(indices: Any) -> tuple[int, ...]:
    if (
        not isinstance(indices, list)
        or len(indices) != len(MODEL.channels)
        or any(type(i) is not int for i in indices)
        or sorted(indices) != list(range(len(MODEL.channels)))
    ):
        raise ValueError("Map distinct source channels in DNA, RNA, ER, AGP, Mito order.")
    return tuple(indices)


def ranked_neighbors(output: dict, reference: int, limit: int) -> dict:
    """Cosine over raw features, with identical accumulation and tie breaks on desktop."""
    integer(limit, "Row count", 1, 25)
    rows = output["rows"]
    selected = next((row for row in rows if row["label"] == reference), None)
    if selected is None:
        raise ValueError("Choose a reference nucleus from this saved mask.")
    anchor = selected["features"]

    def dot(a, b):
        # Python 3.12+ uses compensated sum(). Match ordinary JS Number addition instead.
        value = 0.0
        for x, y in zip(a, b, strict=True):
            value += x * y
        return value

    def compact(row):
        return {k: row[k] for k in ("label", "center_yx", "padded_pixels")}

    norm = math.sqrt(dot(anchor, anchor))
    ranked = []
    for row in rows:
        if row is selected:
            continue
        vector = row["features"]
        cosine = dot(anchor, vector) / (norm * math.sqrt(dot(vector, vector)))
        # Compare the continuous windows before bilinear sampling. With both centres
        # in the same field, clipping their outer edges cannot change intersection.
        overlap = all(
            abs(a - b) < CROP_SIZE
            for a, b in zip(selected["center_yx"], row["center_yx"], strict=True)
        )
        ranked.append(
            {**compact(row), "cosine": min(1.0, max(-1.0, cosine)), "crop_overlap": overlap}
        )
    ranked.sort(key=lambda row: (-row["cosine"], row["label"]))
    return {
        **{k: v for k, v in output.items() if k not in {"schema", "rows"}},
        "schema": "loci.cell-painting-neighbors/v1",
        "reference": compact(selected),
        "metric": "cosine on raw profiles within this field, including neighbours and edge padding",
        "rows": ranked[:limit],
    }


def profile_cells(
    workbench: Workbench,
    request: dict[str, Any],
    *,
    authorized_revisions: Mapping[str, str] | None = None,
    check: Callable[[], bool | None] | None = None,
) -> dict[str, Any]:
    def guard():
        if check is not None and check():
            raise InterruptedError("Cell Painting cancelled.")

    guard()
    if not isinstance(request, dict) or set(request) != {
        "result_id",
        "revision_hash",
        "channel_indices",
    }:
        raise ValueError("Choose a saved nuclear mask revision and five Cell Painting channels.")
    identity = checked_id(request["result_id"])
    revision = request["revision_hash"]
    order = channel_order(request["channel_indices"])

    def validate(meta, selection, count):
        if not 2 <= count <= MAX_CELLS:
            raise ValueError("Choose a field containing 2–256 saved nuclei.")
        if (
            meta["dimensions"]["c"] != len(order)
            or any(not CROP_SIZE <= selection[k] <= 2048 for k in ("height", "width"))
            or len(set(meta["channel_dtypes"])) != 1
            or np.dtype(meta["channel_dtypes"][0]).name not in MODEL.dtypes
        ):
            raise ValueError(
                "Choose one five-channel uint8 or uint16 field, 128–2048 pixels on each side."
            )
        if selection["c"] != order[0]:
            raise ValueError("The saved mask must be on the declared DNA channel.")

    field = read_field(
        workbench,
        identity,
        revision,
        order,
        nuclei=True,
        validate=validate,
        grants=authorized_revisions,
        check=guard,
    )
    declarations = workbench.channel_metadata(field.source["id"])
    roles = field_roles(field.source, declarations)
    for index, role in zip(order, MODEL.channels, strict=True):
        if roles[index] not in {None, role}:
            raise ValueError("The channel order conflicts with the source channel names.")
    mask = field.records[identity]
    # read_field has independently reproduced every row from the labels and native planes.
    rows = sorted(mask["provenance"]["measurements"], key=lambda row: row["label"])
    ids = [integer(row["label"], "Nucleus label", 1, 2**31 - 1) for row in rows]
    if len(set(ids)) != len(ids) or any(row["index_axes"] != "YX" for row in rows):
        raise ValueError("Expected distinct saved nuclei with native YX centroids.")
    centers = np.array([row["centroid_index"] for row in rows], dtype=np.float64)
    raw = np.stack(field.planes)
    guard()
    from . import zoo_painting, zoo_specialists

    checkpoint = zoo_specialists.profile(MODEL.profile_id).checkpoint
    result = zoo_painting.predict(
        checkpoint.read(cancel_check=guard),
        raw,
        centers,
        channels=MODEL.channels,
        cancel_check=guard,
    )
    guard()
    meta, features = result.metadata, result.features
    padding = meta.get("padded_pixels")
    if (
        meta.get("model") != MODEL.profile_id
        or meta.get("model_sha256") != checkpoint.sha256
        or meta.get("channels") != list(MODEL.channels)
        or meta.get("source_sha256") != hashlib.sha256(raw).hexdigest()
        or meta.get("centers_yx_float64_sha256") != hashlib.sha256(centers).hexdigest()
        or meta.get("cell_count") != len(ids)
        or meta.get("layer") != MODEL.layer
        or meta.get("feature_count") != MODEL.feature_count
        or features.shape != (len(ids), MODEL.feature_count)
        or features.dtype != np.float32
        or not features.flags.c_contiguous
        or not np.isfinite(features).all()
        or not features.any(axis=1).all()
        or meta.get("features_sha256") != hashlib.sha256(features).hexdigest()
        or not isinstance(padding, list)
        or len(padding) != len(ids)
        or any(type(p) is not int or not 0 <= p < CROP_SIZE**2 for p in padding)
    ):
        raise ValueError("Invalid Cell Painting features, channels, centres or model identity.")

    field.recheck(workbench, mask, authorized_revisions, guard)
    if workbench.channel_metadata(field.source["id"]) != declarations:
        raise ValueError("Channel declarations changed during Cell Painting. Check the mapping.")
    return {
        "schema": "loci.cell-painting/v1",
        "result_id": identity,
        "revision_hash": revision,
        "source_id": field.source["id"],
        "source_sha256": field.source["sha256"],
        "model_id": MODEL.profile_id,
        "model_sha256": checkpoint.sha256,
        "channel_indices": list(order),
        "channels": list(MODEL.channels),
        "layer": MODEL.layer,
        "feature_count": MODEL.feature_count,
        "features_sha256": meta["features_sha256"],
        "total": len(ids),
        "rows": [
            {
                "label": label,
                "center_yx": center.tolist(),
                "padded_pixels": padded,
                "features": vector.tolist(),
            }
            for label, center, padded, vector in zip(ids, centers, padding, features, strict=True)
        ],
    }
