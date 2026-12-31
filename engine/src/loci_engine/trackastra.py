"""Compare a saved automatic assignment with Trackastra on its exact measured masks."""

from __future__ import annotations

import hashlib
import math
import sys
from collections import Counter
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import TYPE_CHECKING, Any

import numpy as np

from . import trackastra_native
from .models import ENGINE_VERSION
from .producer_capabilities import channel_entries_by_index, validate_producer_recipe
from .quantitative import apply_marker_gates, finite_number, integer, measure_objects
from .research_correction_effect import _correction
from .research_labels_import import ALIGNMENT, PROFILE
from .research_project import MAX_JSON_BYTES, canonical_json, checked_id
from .research_review import review_sha256
from .research_temporal import _CURRENT_METHODS, PAGE_BYTES, _graph_from_record, validate_inputs
from .temporal import TrackEdge, TrackingGraph, validate_track_graph

if TYPE_CHECKING:
    from .workbench import Workbench

MAX_FRAMES = 32
MAX_PER_FRAME = 128
MAX_PIXELS = 8 * 1024**2
MAX_CORRECTIONS = 64
MAX_DEPTH = 32
SOURCE_FIELDS = (
    "format",
    "selected_series",
    "source_axes",
    "timing",
    "plane_positions",
    "plane_times",
    "dimensions",
    "channel_dtypes",
    "sample_semantics",
    "palette",
)


def _digest(value):
    return hashlib.sha256(canonical_json(value).encode()).hexdigest()


def _binding(project, record):
    history = project._bound_review_history(record["id"], record["revision_hash"])
    review = history[-1] if history else None
    if review and review["disposition"] == "excluded":
        raise ValueError("An excluded tracking or measurement revision cannot be compared.")
    return {
        "result_id": record["id"],
        "revision_hash": record["revision_hash"],
        "review": review["disposition"] if review else None,
        "review_actor": review.get("actor") if review else None,
        "review_sha256": review_sha256(review),
    }


def _baseline(record):
    # Bound the task before automatic assignment replay or loading any image.
    if record["kind"] != "temporal-tracking" or record["schema"] != "loci.research-result/v1":
        raise ValueError("Choose the exact saved temporal tracking result ID and revision.")
    p = record["provenance"]
    settings = p["tracking_settings"]
    if (
        "track_correction" in p
        or "trajectory_metrics" not in p
        or settings["method"] not in _CURRENT_METHODS.values()
        or settings["registration"] != {"method": "none"}
        or settings["max_gap_frames"] != 0
    ):
        raise ValueError("Choose automatic v2 tracking without registration or gap closing.")
    bindings = p["temporal_inputs"]
    if not 2 <= len(bindings) <= MAX_FRAMES or any(
        "missing_reason" in b
        or not 1 <= len(b["raw_object_measurements"]) <= MAX_PER_FRAME
        or b["source_id"] != record["source_id"]
        for b in bindings
    ):
        raise ValueError("Select 2–32 frames from one source, each with 1–128 measured objects.")
    references = {
        f"frame_{i}": {"source_id": record["source_id"], "source_sha256": record["source_sha256"]}
        for i in range(1, len(bindings) + 1)
    }
    if p.get("references") != references:
        raise ValueError("Tracking source references do not match this acquisition.")
    return bindings


def _inputs(project, result_id, revision, authorized_revisions, check):
    """Pin every record, including correction ancestors, before any pixel read."""
    records, bindings = {}, {}
    used = 0

    def read(identity, expected):
        nonlocal used
        if check is not None:
            check()
        identity = checked_id(identity)
        if authorized_revisions is not None and (
            identity not in authorized_revisions or authorized_revisions[identity] != expected
        ):
            raise PermissionError("A required tracking or mask revision is outside the grant.")
        if identity in records:
            raise ValueError("Duplicate or cyclic tracking inputs.")
        item = project._result_envelope(identity)
        if item["revision_hash"] != expected:
            raise ValueError("Choose the exact saved tracking and mask revisions.")
        used += len(canonical_json(item).encode())
        if used > MAX_JSON_BYTES:
            raise ValueError("Tracking and mask records exceed the comparison metadata limit.")
        records[identity] = item
        bindings[identity] = _binding(project, item)
        return item

    track = read(result_id, revision)
    inputs = _baseline(track)
    chains = []
    corrections = 0
    for b in inputs:
        item = read(b["result_id"], b["revision_hash"])
        chain = [item]
        while item["kind"] == "corrected-labels":
            corrections += 1
            if len(chain) > MAX_DEPTH or corrections > MAX_CORRECTIONS:
                raise ValueError("Mask correction ancestry exceeds the comparison limit.")
            audit = item["provenance"].get("correction")
            if not isinstance(audit, dict) or audit.get("parent_id") != item["parent_id"]:
                raise ValueError("A mask correction parent binding is missing.")
            item = read(item["parent_id"], audit.get("parent_revision_hash"))
            chain.append(item)
        if item["kind"] not in {"external-labels", "segmentation"} or item["parent_id"] is not None:
            raise ValueError("Require imported labels or native recipe masks and their edits.")
        chains.append(chain[::-1])
    # Registration is excluded. Replay the automatic assignment, raw observations,
    # geometry, uncertainty and metrics against these exact in-memory revisions.
    validate_inputs(track, records)
    return track, chains, bindings


def _source(project, record, check):
    source_id = checked_id(record["source_id"])
    source = project.source(source_id)
    if (
        source["id"] != source_id
        or source["sha256"] != record["source_sha256"]
        or source.get("source_kind") != "native"
        or source.get("derivation")
        or source["metadata"]["format"] != "OME-TIFF"
    ):
        raise ValueError("Choose the original, registered scalar OME-TIFF source.")
    if source != project.source(
        source_id, verify=True, native_metadata_fields=SOURCE_FIELDS, check=check
    ):
        raise ValueError("Source registration changed during verification.")
    meta = source["metadata"]
    dims = meta["dimensions"]
    if (
        meta["source_axes"] != "TYX"
        or meta["sample_semantics"] != "none"
        or meta["palette"]
        or meta["plane_positions"]
        or meta["plane_times"]
        or meta["channel_dtypes"] not in (["uint8"], ["uint16"])
        or meta.get("geometry")
    ):
        raise ValueError("Require uint8/16 TYX, with no palette, plane clocks or stage positions.")
    bindings = record["provenance"]["temporal_inputs"]
    if min(dims["y"], dims["x"]) < 10 or dims["y"] * dims["x"] > min(
        1024**2, MAX_PIXELS // len(bindings)
    ):
        raise ValueError(
            "Need at least 10 px per side, at most 1,048,576 per frame and 8,388,608 total."
        )
    t0 = integer(bindings[0]["selection"]["t"], "first frame", 0, dims["t"] - len(bindings))
    timing = meta["timing"]
    if timing and (timing["source"] != "ome-time-increment" or timing["interval_unit"] != "s"):
        raise ValueError("Unsupported acquisition clock.")
    times = [finite_number(b["time_s"], "seconds", -1e15, 1e15) for b in bindings]
    dt = timing["uniform_interval"] if timing else times[1] - times[0]
    for i, binding in enumerate(bindings):
        expected = {
            "t": t0 + i,
            "c": 0,
            "z": 0,
            "level": 0,
            "x": 0,
            "y": 0,
            "width": dims["x"],
            "height": dims["y"],
        }
        if canonical_json(binding["selection"]) != canonical_json(expected):
            raise ValueError("Require consecutive T indices on the full native level-zero YX grid.")
        if i and not math.isclose(times[i] - times[i - 1], dt, rel_tol=1e-12):
            raise ValueError("Tracking seconds must be uniform and agree with OME TimeIncrement.")
    return source


def _frame(workbench, chain, source, bindings, check):
    root = chain[0]
    item = chain[-1]
    p = root["provenance"]
    project = workbench.project
    selection = item["provenance"]["selection"]
    shape = [selection["height"], selection["width"]]
    recipe = root["kind"] == "segmentation"
    dtype = source["metadata"]["channel_dtypes"][0]
    if (
        any(k in p for k in ("correction", "references", "remeasurement"))
        or canonical_json(p["selection"]) != canonical_json(selection)
        or p["measurement_basis"] != "raw-selected-channel-values-on-result-grid"
    ):
        raise ValueError("Require raw recipe segmentations or native YX external-label results.")
    validate_producer_recipe(p)
    if recipe:
        if (
            "external_labels" in p
            or p.get("processing") != []
            or "recipe" not in p
            or p["recipe"].get("steps") != []
        ):
            raise ValueError("Require a raw recipe segmentation without preprocessing.")
        channels = p["recipe"]["measurement_channels"]
    else:
        if "recipe" in p or not isinstance(p.get("external_labels"), dict):
            raise ValueError("Expected the original external-label import receipt.")
        channels = p["measurement_channels"]
    declared = channel_entries_by_index(p["channel_metadata"])
    if canonical_json(channels) not in {"[]", "[0]"} or set(declared) != {0}:
        raise ValueError("Require scalar measurements of the original TYX channel.")
    channel = declared[0]["name"]

    def context(record):
        # Each label edit inherits the original measurement and acquisition context.
        return canonical_json(
            {
                k: v
                for k, v in record["provenance"].items()
                if k not in {"correction", "measurements", "job_id"}
            }
        )

    original = context(root)
    for record in chain:
        arrays = record["arrays"]
        if (
            record["source_id"] != source["id"]
            or record["source_sha256"] != source["sha256"]
            or record["schema"] != "loci.research-result/v1"
            or context(record) != original
            or len(record["provenance"]["measurements"]) > MAX_PER_FRAME
            or set(arrays) != {"image", "labels"}
            or arrays["labels"]["dtype"] != "uint32"
            or arrays["image"]["dtype"] != ("float64" if recipe else dtype)
            or any(
                d["shape"] != shape or d["bytes"] > math.prod(shape) * 8 + 4096
                for d in arrays.values()
            )
        ):
            raise ValueError("Each mask revision must retain the bounded native grid and source.")
    raw, geometry, resolved = workbench.load_scalar(
        source["id"], selection, strict=True, check=check
    )
    if (
        geometry.unit != "um"
        or geometry.axes != "YX"
        or raw.dtype != dtype
        or resolved != selection
        or canonical_json(geometry.to_dict()) != canonical_json(p["geometry"])
    ):
        raise ValueError("Require matching native micrometre YX geometry.")
    if not np.array_equal(raw, project.load_array(root["arrays"]["image"])):
        raise ValueError("The stored frame image differs from its native intensity plane.")
    mask = project.load_array(root["arrays"]["labels"])
    if not recipe:
        imported = p["external_labels"]
        expected = {
            "schema": "loci.external-labels/v1",
            "source_sha256": source["sha256"],
            "source_selection": selection,
            "source_geometry": p["geometry"],
            "measurement_channel": {
                "index": 0,
                "name": f"1: {channel}",
                "basis": "raw-source-channel-values",
            },
            "alignment": ALIGNMENT,
            "profile": PROFILE,
            "canonical_dtype": "uint32",
            "axes": "YX",
            "shape": shape,
            "object_count": len(p["measurements"]),
            "labels_sha256": hashlib.sha256(mask.tobytes()).hexdigest(),
        }
        if any(canonical_json(imported.get(k)) != canonical_json(v) for k, v in expected.items()):
            raise ValueError("Imported mask receipt differs from the exact native measurements.")
    for i, record in enumerate(chain):
        if check is not None:
            check()
        if i:
            child = project.load_array(record["arrays"]["labels"])
            _correction(chain[i - 1], record, mask, child)
            mask = child
        measured = record["provenance"]["measurements"]
        ids = np.unique(mask)
        if ids[ids > 0].tolist() != [r["label"] for r in measured]:
            raise ValueError("Measured labels differ from the exact native mask.")
        rows = measure_objects(mask, geometry, {f"1: {channel}": raw} if channels else {})
        if recipe or i:
            rows = apply_marker_gates(rows, p["recipe"]["gates"] if recipe else [])
        if canonical_json(rows) != canonical_json(measured):
            raise ValueError(
                "Object measurements do not reproduce from the exact native mask and image."
            )
    evidence = {
        **bindings[item["id"]],
        "kind": item["kind"],
        "arrays": item["arrays"],
        "corrections": len(chain) - 1,
        "object_count": len(rows),
        "selection": selection,
        "measurements_sha256": _digest(rows),
        "objects": [
            {
                "label": str(r["label"]),
                "centroid_yx_px": r["centroid_index"],
                "centroid_world_xyz": r["centroid_world_xyz"],
                "area_um2": r["measure"],
            }
            for r in rows
        ],
    }
    return raw, mask, rows, evidence


def _outside_limits(settings, elapsed, distance):
    """Flag violations of the saved v2 physical limits without filtering model links."""
    return (
        ("max_gap_seconds" in settings and elapsed > settings["max_gap_seconds"])
        or (settings["max_distance"] is not None and distance > settings["max_distance"])
        or ("max_speed" in settings and distance > settings["max_speed"] * elapsed)
    )


def _comparison(graph, proposals, evidence, settings):
    """Map verified token positions back to exact frame IDs and original labels."""
    selected, alternatives, seen = {}, {}, set()
    for t, i, j, weight, take in proposals:
        if (
            type(t) is not int
            or not 0 <= t < len(graph.frames) - 1
            or type(take) is not bool
            or type(i) is not int
            or not 0 <= i < len(graph.frames[t].detections)
            or type(j) is not int
            or not 0 <= j < len(graph.frames[t + 1].detections)
            or (t, i, j) in seen
            or type(weight) is not float
            or not trackastra_native.MODEL["threshold"] <= weight <= 1
        ):
            raise ValueError("Invalid or duplicate temporal proposal")
        seen.add((t, i, j))
        a, b = graph.frames[t : t + 2]
        left, right = a.detections[i], b.detections[j]
        delta = np.asarray(left.centroid_world_xyz) - np.asarray(right.centroid_world_xyz)
        distance = float(np.linalg.norm(delta, axis=0))
        edge = TrackEdge(a.frame_id, left.label, b.frame_id, right.label, distance, 0, True)
        if take:
            if (a.frame_id, left.label) in selected:
                raise ValueError("Multiple outgoing model associations")
            selected[a.frame_id, left.label] = edge, weight
        else:
            alternatives.setdefault((a.frame_id, left.label), []).append(
                {
                    "target_label": right.label,
                    "centroid_yx_px": evidence[t + 1]["objects"][j]["centroid_yx_px"],
                    "score": weight,
                    "distance_um": distance,
                    "outside_loci_limits": _outside_limits(settings, b.time_s - a.time_s, distance),
                }
            )
    validate_track_graph(TrackingGraph(graph.frames, tuple(edge for edge, _ in selected.values())))
    baseline = {(e.source_frame_id, e.source_label): e for e in graph.edges}
    rows = []
    for t, a in enumerate(graph.frames[:-1]):
        b = graph.frames[t + 1]
        elapsed = b.time_s - a.time_s
        targets = {o["label"]: o["centroid_yx_px"] for o in evidence[t + 1]["objects"]}
        for point, obj in zip(a.detections, evidence[t]["objects"], strict=True):
            key = (a.frame_id, point.label)
            native = baseline.get(key)
            candidate, score = selected.get(key, (None, None))
            if native and candidate:
                state = (
                    "same_link"
                    if native.target_label == candidate.target_label
                    else "different_link"
                )
            elif native:
                state = "loci_only"
            else:
                state = "model_only" if candidate else "both_unlinked"
            rows.append(
                {
                    "state": state,
                    "source_ordinal": t,
                    "target_ordinal": t + 1,
                    "from_t": evidence[t]["selection"]["t"],
                    "to_t": evidence[t + 1]["selection"]["t"],
                    "source_frame_id": a.frame_id,
                    "source_label": point.label,
                    "target_frame_id": b.frame_id,
                    "centroid_yx_px": obj["centroid_yx_px"],
                    "elapsed_s": elapsed,
                    "loci_target": native.target_label if native else None,
                    "loci_centroid_yx_px": targets[native.target_label] if native else None,
                    "loci_uncertain": native.identity_uncertain if native else None,
                    "loci_distance_um": native.cost if native else None,
                    "model_target": candidate.target_label if candidate else None,
                    "model_centroid_yx_px": targets[candidate.target_label] if candidate else None,
                    "model_score": score,
                    "model_distance_um": candidate.cost if candidate else None,
                    "model_outside_loci_limits": _outside_limits(settings, elapsed, candidate.cost)
                    if candidate
                    else None,
                    "competing_model_links": alternatives.get(key, []),
                }
            )
    counts = Counter(r["state"] for r in rows)
    states = ("same_link", "different_link", "loci_only", "model_only", "both_unlinked")
    return {
        "counts": {k: counts[k] for k in states},
        "rows": rows,
        "unselected_proposals": sum(map(len, alternatives.values())),
    }


def _preview(workbench, result_id, revision, weights, *, authorized_revisions=None, check=None):
    """Full local evidence for the private harness. The SDK only returns bounded pages."""
    project = workbench.project
    track, chains, bindings = _inputs(project, result_id, revision, authorized_revisions, check)
    source = _source(project, track, check)
    p = track["provenance"]
    inputs = p["temporal_inputs"]
    frames = [_frame(workbench, chain, source, bindings, check) for chain in chains]
    images, masks, rows, evidence = zip(*frames, strict=True)
    for ordinal, (frame, b) in enumerate(zip(evidence, inputs, strict=True)):
        frame["ordinal"] = ordinal
        frame["time_s"] = b["time_s"]
    if check is not None:
        check()
    proposals, model = trackastra_native.predict(weights, images, masks, rows, check)
    if check is not None:
        check()
    graph = _graph_from_record(p["tracking"])
    differences = _comparison(graph, proposals, evidence, p["tracking_settings"])
    # The computation can outlive a source relink, review or disk change.
    if _source(project, track, check) != source:
        raise ValueError("The source changed during tracking comparison.")
    access = {
        "source_id": source["id"],
        "source_sha256": source["sha256"],
        "series": source["metadata"]["selected_series"],
        "channels": [0],
        "results": [],
    }
    for earlier in bindings.values():
        if check is not None:
            check()
        actual = project._result_envelope(earlier["result_id"])
        if _binding(project, actual) != earlier:
            raise ValueError(
                "A measurement, tracking revision or review changed during comparison."
            )
        access["results"].append(
            {
                "result_id": actual["id"],
                "revision_hash": actual["revision_hash"],
                "kind": actual["kind"],
                "selection": actual["provenance"]["selection"],
                "review_sha256": earlier["review_sha256"],
            }
        )
        for descriptor in actual["arrays"].values():
            project.verify_array(descriptor)
    settings = dict(p["tracking_settings"])
    settings["time_declaration_sha256"] = _digest(settings.pop("time_declaration"))
    report = {
        "schema": "loci.trackastra-preview/v1",
        "interpretation": (
            "Unreviewed one-to-one candidates. Agreement cannot establish identity, "
            "lineage or accuracy."
        ),
        "engine_version": ENGINE_VERSION,
        "comparison_code_sha256": trackastra_native.code_sha256(__file__),
        "access": access,
        "project_id": project.meta["project_id"],
        "source_id": source["id"],
        "source_sha256": source["sha256"],
        "series": source["metadata"]["selected_series"],
        "geometry": p["geometry"],
        "timing": source["metadata"]["timing"],
        "clock_basis": "OME TimeIncrement and declared seconds"
        if source["metadata"]["timing"]
        else "declared uniform seconds only",
        "units": p["trajectory_units"],
        "frames": evidence,
        "baseline": {
            **bindings[result_id],
            "settings": settings,
            "graph_sha256": p["trajectory_metrics"]["graph_sha256"],
            "hypotheses": p["tracking"]["hypotheses"],
        },
        "model": model,
        **differences,
    }
    return {**report, "preview_sha256": _digest(report)}


def _priority(row):
    if row["state"] not in {"same_link", "both_unlinked"}:
        return 0
    if row["competing_model_links"]:
        return 1
    if row["loci_uncertain"] or row["model_outside_loci_limits"]:
        return 2
    return 3


def _page(report, offset, limit):
    # Stable within a group by input frame, then original measurement order.
    rows = [{"ordinal": i, **row} for i, row in enumerate(sorted(report["rows"], key=_priority))]
    frames = report["frames"]
    counts = report["counts"]
    baseline = dict(report["baseline"])
    baseline["hypotheses_sha256"] = _digest(baseline.pop("hypotheses"))
    page = {
        **{
            k: v
            for k, v in report.items()
            if k not in {"counts", "unselected_proposals", "rows", "baseline", "frames"}
        },
        "schema": "loci.trackastra-comparison/v1",
        "result_id": baseline["result_id"],
        "revision_hash": baseline["revision_hash"],
        "baseline": baseline,
        "frames": [
            {
                **{k: v for k, v in f.items() if k not in {"objects", "arrays"}},
                "image_sha256": f["arrays"]["image"]["sha256"],
                "labels_sha256": f["arrays"]["labels"]["sha256"],
            }
            for f in frames
        ],
        "generation": {
            "model_id": trackastra_native.MODEL_ID,
            "code_basis": "frozen-executable" if getattr(sys, "frozen", False) else "python-source",
            "access_sha256": _digest(report["access"]),
            "rows_sha256": _digest(rows),
            "first_t": frames[0]["selection"]["t"],
            "last_t": frames[-1]["selection"]["t"],
        },
        "summary": {
            **counts,
            "frames": len(frames),
            "objects": sum(f["object_count"] for f in frames),
            "corrected_frames": sum(f["corrections"] > 0 for f in frames),
            "disagreements": counts["different_link"] + counts["loci_only"] + counts["model_only"],
            "competing_links": report["unselected_proposals"],
            "outside_loci_limits": sum(r["model_outside_loci_limits"] is True for r in rows),
            "loci_uncertain": sum(r["loci_uncertain"] is True for r in rows),
        },
        "offset": offset,
        "limit": limit,
        "total": len(rows),
        "next_offset": None,
        "rows": [],
    }
    # At most 31 * 128 rows. A next offset takes no more JSON bytes than null.
    remaining = PAGE_BYTES - len(canonical_json(page).encode())
    if remaining < 0:
        raise ValueError("Trackastra evidence exceeds the bounded page size.")
    for row in rows[offset : offset + limit]:
        remaining -= len(canonical_json(row).encode()) + bool(page["rows"])
        if remaining < 0:
            if not page["rows"]:
                raise ValueError("Trackastra row exceeds the bounded page size.")
            break
        page["rows"].append(row)
    end = offset + len(page["rows"])
    page["next_offset"] = end if end < len(rows) else None
    return page


def compare_trackastra(
    workbench: Workbench,
    result_id: str,
    revision_hash: str,
    archive: Path | bytes,
    *,
    offset: int = 0,
    limit: int = 50,
    authorized_revisions: Mapping[str, str] | None = None,
    check: Callable[[], bool | None] | None = None,
) -> dict[str, Any]:
    """Return a read-only comparison. The caller owns the workbench and grant checks.

    For delegated use, supply the authorized result graph's exact ID-to-revision
    mapping and an authority check that raises on revocation or returns True to
    cancel. Each page is freshly verified. Only combine pages with the same digest.
    """
    offset = integer(offset, "Trackastra offset", 0, 2**53 - 1)
    limit = integer(limit, "Trackastra page rows", 1, 100)

    def guard():
        if check is not None and check() is True:
            raise InterruptedError("Trackastra comparison cancelled")

    report = _preview(
        workbench,
        result_id,
        revision_hash,
        archive,
        authorized_revisions=authorized_revisions,
        check=guard,
    )
    page = _page(report, offset, limit)
    guard()
    return page
