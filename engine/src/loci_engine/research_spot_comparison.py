"""Review two saved peak lists on one acquisition without changing either result."""

from __future__ import annotations

import csv
import hashlib
import io
import math
from fractions import Fraction

import numpy as np

from . import research_stack_spots as spots
from .models import ENGINE_VERSION
from .quantitative import Geometry, exact_keys, finite_number
from .research_project import SHA_PATTERN, canonical_json
from .research_review import review_sha256

SCHEMA = "loci.stack-spot-comparison/v1"
RULE = (
    "Compare source voxel centers in 3D using the recorded orthogonal spacing. "
    "At the inclusive radius, use the recorded decimal spacing and radius. "
    "Pair only when each peak is the sole candidate of the other within that radius. "
    "Keep every peak with competing candidates separate. Labels are ranks within one detection. "
    "Proximity does not establish identity, accuracy or a change in the specimen."
)
SIDES = ("a", "b")


def _digest(value):
    return hashlib.sha256(canonical_json(value).encode()).hexdigest()


def _pairs(a, b, spacing, radius, check=None):
    """Linear storage even for a dense 4096 by 4096 candidate graph."""

    def indices(points):
        return np.array(
            [
                (p.get("z", p["z_index"]), p.get("y", p["y_px"]), p.get("x", p["x_px"]))
                for p in points
            ],
            dtype=np.float64,
        ).reshape(-1, 3)

    left, right = indices(a), indices(b)
    na = np.zeros(len(a), dtype=int)
    nb = np.zeros(len(b), dtype=int)
    partner = np.zeros(len(a), dtype=int)
    distance = np.zeros(len(a))
    limit = Fraction(str(radius)) ** 2
    weights = [Fraction(str(step)) ** 2 for step in spacing]
    # Fractional source positions can lose significant digits on subtraction,
    # especially if a small measured field is far from the image origin.
    window = 8 * math.ulp(radius)
    if a and b and ("z" in a[0] or "z" in b[0]):
        extent = np.maximum(left.max(axis=0), right.max(axis=0))
        window += 2 * math.hypot(*(np.spacing(extent) * spacing))
    if len(b):
        for start in range(0, len(a), 64):
            if check:
                check()
            block = slice(start, start + 64)
            # Subtract indices before scaling. Stage origins may be much
            # larger than the distance between adjacent native samples.
            delta = (left[block, None, :] - right[None, :, :]) * spacing
            norms = np.hypot(np.hypot(delta[:, :, 0], delta[:, :, 1]), delta[:, :, 2])
            neighbors = norms <= radius
            if radius:
                # Only re-evaluate borderline products in exact decimal units.
                # The floating-point window never enlarges the accepted radius.
                for i, j in np.argwhere(np.abs(norms - radius) <= window):
                    squared = sum(
                        (Fraction(str(x)) - Fraction(str(y))) ** 2 * weight
                        for x, y, weight in zip(left[start + i], right[j], weights, strict=True)
                    )
                    neighbors[i, j] = squared <= limit
                    if squared <= limit:
                        norms[i, j] = radius if squared == limit else math.sqrt(float(squared))
            na[block] = neighbors.sum(axis=1)
            nb += neighbors.sum(axis=0)
            chosen = neighbors.argmax(axis=1)
            partner[block] = chosen
            distance[block] = norms[np.arange(len(chosen)), chosen]

    rows = []
    paired = set()

    def single(side, point, count):
        rows.append(
            {
                "state": "crowded" if count else "only_" + side,
                "a": point if side == "a" else None,
                "b": point if side == "b" else None,
                "distance": None,
                "candidates": int(count),
            }
        )

    for i, n in enumerate(na):
        j = partner[i]
        if n == 1 and nb[j] == 1:
            paired.add(j)
            rows.append(
                dict(
                    state="same" if distance[i] == 0 else "near",
                    a=i + 1,
                    b=int(j) + 1,
                    distance=float(distance[i]),
                    candidates=1,
                )
            )
        else:
            single("a", i + 1, n)
    for j, n in enumerate(nb):
        if j not in paired:
            single("b", j + 1, n)
    return rows


def compare(w, request, check=None):
    exact_keys(request, {"a", "b", "radius", "unit"}, "3D spot comparison")
    radius = finite_number(request.get("radius"), "Comparison radius", 0, 1e9) or 0.0
    project = w.project
    a, b = (spots.bound_detection(project, request.get(k)) for k in SIDES)
    if a["id"] == b["id"]:
        raise ValueError("Choose two different saved detections")
    pa, pb = a["provenance"], b["provenance"]
    if (
        a["source_id"] != b["source_id"]
        or a["source_sha256"] != b["source_sha256"]
        or any(
            canonical_json(pa[k]) != canonical_json(pb[k])
            for k in ("selection", "series", "geometry", "channel_metadata")
        )
        or a["arrays"]["image"] != b["arrays"]["image"]
    ):
        raise ValueError("Choose the same original stack, channel, time, XY region and Z range")
    geometry = Geometry(**pa["geometry"])
    if request.get("unit") != geometry.unit:
        raise ValueError("The comparison radius unit must match the saved grid")
    spacing = geometry.orthogonal_spacing()
    maximum = spots.verify_saved_stack(w, (a, b), check)
    rows = _pairs(pa["measurements"], pb["measurements"], spacing, radius, check)
    result = {
        "schema": SCHEMA,
        "engine_version": ENGINE_VERSION,
        "rule": (
            RULE.replace("source voxel centers", "fractional source centers")
            if any("spotiflow_detections" in p for p in (pa, pb))
            else RULE
        ),
        "source_id": a["source_id"],
        "source_sha256": a["source_sha256"],
        "image_sha256": a["arrays"]["image"]["sha256"],
        "series": pa["series"],
        "selection": pa["selection"],
        "geometry": pa["geometry"],
        "spacing_zyx": spacing,
        "unit": geometry.unit,
        "radius": radius,
        "integer_max": maximum,
        "a": spots.detection_view(project, a),
        "b": spots.detection_view(project, b),
        "rows": rows,
    }
    return {**result, "comparison_sha256": _digest(result)}


def _table(view):
    stream = io.StringIO(newline="")
    writer = csv.writer(stream, lineterminator="\n")
    columns = ("label", "x_px", "y_px", "z_index", "raw", "response")
    if any("model_id" in view[side]["settings"] for side in SIDES):
        columns += ("z", "y", "x", "probability")
    writer.writerow(
        ["state", "distance", "unit", "candidates"]
        + [side + "_" + key for side in SIDES for key in columns]
    )
    for row in view["rows"]:
        values = [row["state"], row["distance"], view["unit"], row["candidates"]]
        for side in SIDES:
            number = row[side]
            point = view[side]["points"][number - 1] if number is not None else {}
            values.extend(point.get(key) for key in columns)
        writer.writerow(values)
    return stream.getvalue().encode()


def export_comparison(w, request, destination):
    """Recompute the reviewed comparison before atomic, no-replace export."""
    from .json_export import _validated_destination, comparison_zip, publish_bytes
    from .research_interchange import _reject_absolute_strings
    from .research_review import history_document, is_human_reviewed

    project = w.project
    exact_keys(request, {"a", "b", "unit", "radius", "comparison_sha256"}, "spot export")
    digest = request.get("comparison_sha256")
    if not isinstance(digest, str) or not SHA_PATTERN.fullmatch(digest):
        raise ValueError("Compare the saved detections before exporting")
    target = _validated_destination(project, destination, ".zip")
    inputs = {k: v for k, v in request.items() if k != "comparison_sha256"}
    view = compare(w, inputs)
    if view["comparison_sha256"] != digest:
        raise ValueError("The spot comparison or a review changed. Compare again.")
    if any(view[k]["review"] != "reviewed" for k in SIDES):
        raise ValueError("Review both saved detections before exporting")
    for side in SIDES:
        record = spots.bound_detection(project, inputs[side])
        if not is_human_reviewed(project.review_state(record["id"])):
            raise ValueError(
                "Human researcher signoff is required on both detections before exporting"
            )
    with project.connection() as db:
        db.execute("BEGIN IMMEDIATE")
        provenance = {}
        for side in SIDES:
            record = spots.bound_detection(project, inputs[side])
            review = project.review_state(record["id"])
            if review_sha256(review) != view[side]["review_sha256"]:
                raise ValueError("A spot review changed. Compare again.")
            original = record["provenance"]
            provenance[side] = {
                "control": original["puncta"]["control"],
                "runtime": original["runtime"],
                "history": history_document(project, review),
            }
        spots.check_export_notes(provenance)
        _reject_absolute_strings(provenance, "Spot comparison")
        files = {
            "comparison.json": (canonical_json(view) + "\n").encode(),
            "spots.csv": _table(view),
            "provenance.json": (canonical_json(provenance) + "\n").encode(),
        }
        manifest = {
            "schema": "loci.stack-spot-archive/v1",
            "request": {**request, "radius": view["radius"]},
            "sha256": {name: hashlib.sha256(raw).hexdigest() for name, raw in files.items()},
            "coordinates": "Zero-based source centers. Raw uses z_index, y_px and x_px. "
            "Model z, y and x are fractional.",
            "rows": (
                "Each peak appears once. Crowded rows are individual peaks, never pairs. "
                "Blank fields have no assigned counterpart."
            ),
        }
        archive = comparison_zip(
            {"manifest.json": (canonical_json(manifest) + "\n").encode(), **files}
        )

        def recheck():
            project.source(view["source_id"], verify=True)
            for side in SIDES:
                record = spots.bound_detection(project, inputs[side])
                project.verify_array(record["arrays"]["image"])
                if review_sha256(project.review_state(record["id"])) != view[side]["review_sha256"]:
                    raise ValueError("A spot review changed during export")

        actual = publish_bytes(target, archive, before_publish=recheck)
    return {"comparison_sha256": digest, "sha256": actual, "rows": len(view["rows"])}
