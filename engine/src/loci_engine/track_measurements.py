"""Verify and publish measurements on a single original 2D movie track."""

from __future__ import annotations

import hashlib
import math
from contextlib import nullcontext

import numpy as np

from .native_image import NativeSelection
from .producer_capabilities import (
    can_remeasure_scalar_result,
    is_scoped_channel_metadata,
    measurement_channel_metadata,
    validate_scoped_channel_metadata,
)
from .quantitative import DEFAULT_WORKING_BYTES, exact_keys, integer, validate_array
from .research_project import SHA_PATTERN, canonical_json, checked_id
from .research_review import history_document, is_human_reviewed, review_sha256
from .research_vendor import verify_result_derivation

MAX_PIXELS = DEFAULT_WORKING_BYTES // 128
MAX_SERIES_PIXELS = 256 * 1024**2


def digest(value):
    return hashlib.sha256(canonical_json(value).encode()).hexdigest()


def _scope(w, source, session, parent, channel):
    """Resolve the original measured rectangle. Never follow a camera or a transformed result."""
    p = parent["provenance"]
    selection = p["selection"]
    verify_result_derivation(source, p)
    if (
        not can_remeasure_scalar_result(parent)
        or p.get("series", session.metadata.selected_series) != session.metadata.selected_series
        or set(selection) != {"x", "y", "width", "height", "level", "t", "z", "c"}
        or selection.get("level") != 0
        or selection != w.quantitative_selection(source["id"], selection)
    ):
        raise ValueError("Use native level-zero 2D object masks on one movie grid.")
    channel = selection["c"] if channel is None else channel
    declarations = measurement_channel_metadata(p)
    if is_scoped_channel_metadata(declarations) and channel not in validate_scoped_channel_metadata(
        declarations, channel_count=session.metadata.dimensions.c
    ):
        raise ValueError("The signal is outside this mask's declared channel scope.")
    signal = {**selection, "c": channel}
    grid = session.geometry(signal, False)
    if canonical_json(grid.to_dict()) != canonical_json(p["geometry"]):
        raise ValueError("The native channel and mask calibration differ.")
    descriptor = parent["arrays"]["labels"]
    shape = [signal["height"], signal["width"]]
    if descriptor["shape"] != shape or math.prod(shape) > MAX_PIXELS:
        raise ValueError("Choose a smaller 2D tracking grid of at most 4,194,304 pixels.")
    return signal


def _centre(project, parent, label, geometry):
    rows = [r for r in parent["provenance"]["measurements"] if r["label"] == label]
    mask = project.load_array(parent["arrays"]["labels"])
    validate_array(mask, geometry=geometry, labels=True)
    y, x = np.nonzero(mask == label)
    if not len(x) or len(rows) != 1 or rows[0].get("voxel_count") != len(x):
        raise ValueError("The saved object no longer matches its original label pixels.")
    centre = [float(y.mean()), float(x.mean())]
    if rows[0].get("index_axes") != "YX" or rows[0].get("centroid_index") != centre:
        raise ValueError("The saved centre differs from the original mask centroid.")
    touches = bool(
        y.min() == 0 or x.min() == 0 or y.max() == mask.shape[0] - 1 or x.max() == mask.shape[1] - 1
    )
    return centre, touches


def _frames(w, result, source, session, points, grid, pixel_limit, channel, sample):
    p = result["provenance"]
    nodes = {point["frame_id"]: point for point in points}
    incoming = {(e["target_frame_id"], e["target_label"]): e for e in p["tracking"]["edges"]}
    spacing = grid.orthogonal_spacing()
    reference = None
    last_t = -1
    frames = []
    with session.region_reader() if sample else nullcontext() as read:
        for index, binding in enumerate(p["temporal_inputs"], 1):
            identity = binding.get("result_id")
            point = nodes.get(identity)
            if not frames and point is None:
                continue
            row = {
                "frame": index,
                "elapsed_s": binding["time_s"],
                "result_id": identity,
                "revision_hash": binding.get("revision_hash"),
                "t": None,
                "label": None,
                "status": "missing" if identity is None else "unlinked",
            }
            if sample:
                row["rings"] = None
            frames.append(row)
            if identity is None:
                row["missing_reason"] = binding["missing_reason"]
                continue
            parent = w.project.result(identity, verify_scientific_arrays=False)
            if (
                parent["revision_hash"] != binding["revision_hash"]
                or parent["source_id"] != source["id"]
                or parent["source_sha256"] != source["sha256"]
            ):
                raise ValueError("Use the exact original masks from a single movie.")
            signal = _scope(w, source, session, parent, channel)
            region = {key: value for key, value in signal.items() if key != "t"}
            if reference is None:
                reference = region
                if region["width"] * region["height"] * len(points) > pixel_limit:
                    raise ValueError("Choose a shorter track or a smaller saved crop.")
            if region != reference or signal["t"] <= last_t:
                raise ValueError("Use one crop and Z plane in increasing movie time order.")
            last_t = row["t"] = signal["t"]
            if point is None:
                continue
            w.project.validate_result_arrays(parent, working_bytes=DEFAULT_WORKING_BYTES)
            label = int(point["label"])
            centre, touches = _centre(w.project, parent, label, grid)
            edge = incoming.get((identity, point["label"]))
            row.update(
                status="observed",
                label=label,
                mask_touches_edge=touches,
                label_sha256=parent["arrays"]["labels"]["sha256"],
                mask_channel=binding["selection"]["c"],
                centre_yx=centre,
                gap_before=point["gap_before"],
                uncertain_link=edge["identity_uncertain"] if edge else None,
                association=edge["provenance"] if edge else None,
            )
            if sample:
                request = NativeSelection(
                    **signal,
                    series=session.metadata.selected_series,
                    expected_sha256=source["sha256"],
                    budget_bytes=DEFAULT_WORKING_BYTES // 2,
                )
                raw = read(request)
                if (
                    raw.sha256 != source["sha256"]
                    or raw.selection != request
                    or raw.axes != "YX"
                    or raw.pixels.shape != (region["height"], region["width"])
                ):
                    raise ValueError("The native signal does not match the selected mask grid.")
                row["rings"] = sample(raw.pixels, centre, spacing)
                del raw
            if identity == points[-1]["frame_id"]:
                break
    return frames, reference


def measure_track(w, result, settings, *, pixel_limit=MAX_SERIES_PIXELS, sample=None):
    """The temporal caller verifies the graph, correction ancestry and any drift transform."""
    from .research_stack_spots import check_export_notes
    from .research_temporal import validate_record
    from .workbench import geometry_from_dict, runtime_record

    p = result["provenance"]
    source = w.project.source(result["source_id"])
    if (
        source["sha256"] != result["source_sha256"]
        or source.get("source_kind") != "native"
        or source.get("derivation") is not None
    ):
        raise ValueError("Choose an original native movie for track measurements.")
    session = w._session(source["id"])
    meta = session.metadata
    if (
        meta.dimensions.s != 1
        or meta.sample_semantics != "none"
        or meta.palette is not None
        or meta.sha256 != source["sha256"]
        or meta.selected_series != source["metadata"]["selected_series"]
    ):
        raise ValueError("Choose a native scalar channel from the original movie series.")
    first = checked_id(settings.get("start_frame_id"))
    label = integer(settings.get("start_label"), "starting object", 1, 2**32 - 1)
    if p["geometry"]["axes"] != "YX" or settings.get("unit") != p["geometry"]["unit"]:
        raise ValueError("Use the original 2D movie's saved distance unit.")
    tracks = p["tracking"]["trajectories"]
    points = next(
        (t for t in tracks if t and t[0]["frame_id"] == first and t[0]["label"] == str(label)), None
    )
    if points is None or len(points) < 2:
        raise ValueError("Choose the first object of a track with at least two observations.")
    channel = None
    if sample:
        channel = integer(
            settings.get("channel"), "raw signal channel", 0, min(meta.dimensions.c - 1, 255)
        )
    grid = geometry_from_dict(p["geometry"])
    spacing = grid.orthogonal_spacing()
    if not all(math.isfinite(d) and d > 0 for d in spacing):
        raise ValueError("The calibrated pixel spacing is unavailable.")
    if grid.unit == "pixel" and (tuple(spacing) != (1, 1) or meta.physical_calibration is not None):
        raise ValueError("Pixel distances require an original uncalibrated unit grid.")
    # One full fingerprint on either side of the scoped native batch. The reader
    # also checks file identity around every region.
    session.verify_strict()
    frames, region = _frames(w, result, source, session, points, grid, pixel_limit, channel, sample)
    session.verify_strict()
    review = w.project.review_state(result["id"])
    view = {
        "result_id": result["id"],
        "revision_hash": result["revision_hash"],
        "graph_sha256": validate_record(result)["graph_sha256"],
        "review_sha256": review_sha256(review),
        "reviewed": is_human_reviewed(review),
        "source_id": source["id"],
        "source_sha256": source["sha256"],
        "series": meta.selected_series,
        "region": region,
        "spacing_yx": list(spacing),
        "geometry": p["geometry"],
        "settings": settings,
        "time_unit": "s",
        "frames": frames,
        "runtime": runtime_record(),
    }
    if sample:
        view["signal_dtype"] = meta.channel_dtypes[channel]
    check_export_notes(view)
    return view


def _provenance(project, view, graph, review):
    from .research_interchange import _reject_absolute_strings
    from .research_stack_spots import check_export_notes

    p = graph["provenance"]
    nodes = {
        row["result_id"]: str(row["label"]) for row in view["frames"] if row["label"] is not None
    }
    producers = {}
    for result_id in nodes:
        mask = project.result(result_id, verify_scientific_arrays=False)
        original = mask["provenance"]
        producers[result_id] = {
            "kind": mask["kind"],
            "parent_id": mask.get("parent_id"),
            "engine_version": mask["engine_version"],
            "runtime": original.get("runtime"),
            "recipe_sha256": original.get("recipe_sha256"),
            "provenance_sha256": digest(original),
            "arrays": {key: item["sha256"] for key, item in mask["arrays"].items()},
        }
    provenance = {
        "mask_producers": producers,
        "tracking_settings": p["tracking_settings"],
        "tracking_runtime": p["runtime"],
        "tracking_correction": p.get("track_correction"),
        "tracking_review": history_document(project, review),
        "association_hypotheses": [
            h
            for h in p["tracking"]["hypotheses"]
            if nodes.get(h["frame_id"]) == h["label"]
            or nodes.get(h["candidate_frame_id"]) in h["candidate_labels"]
        ],
        "frames": [
            {
                key: item[key]
                for key in (
                    "frame_id",
                    "registration",
                    "selection",
                    "result_id",
                    "revision_hash",
                    "time_s",
                    "missing_reason",
                )
                if key in item
            }
            for item in p["temporal_inputs"][
                view["frames"][0]["frame"] - 1 : view["frames"][-1]["frame"]
            ]
        ],
    }
    check_export_notes(provenance)
    _reject_absolute_strings(provenance, "Tracking history")
    _reject_absolute_strings(view, "Track measurements")
    return provenance


def publish_track(w, request, destination, settings_key, digest_key, build_archive):
    """Remeasure the bound view and keep the graph and its review pinned through publication."""
    from .json_export import _validated_destination, publish_bytes

    keys = {"result_id", "revision_hash", settings_key, digest_key}
    exact_keys(request, keys, "track measurement export")
    if set(request) != keys:
        raise ValueError(
            f"Supply the exact {settings_key.replace('_', ' ')} and its measured settings."
        )
    expected = request[digest_key]
    if not isinstance(expected, str) or not SHA_PATTERN.fullmatch(expected):
        raise ValueError("Measure the track before exporting.")
    project = w.project
    target = _validated_destination(project, destination, ".zip")
    view = w.execute("tracking_result", {k: v for k, v in request.items() if k != digest_key})
    if view.get(digest_key) != expected:
        raise ValueError("The measurement or its review changed. Measure it again.")
    with project.connection() as db:
        db.execute("BEGIN IMMEDIATE")
        graph = project.result(view["result_id"])
        review = project.review_state(graph["id"])
        if not is_human_reviewed(review):
            raise ValueError(
                "Review the saved tracking result before exporting these measurements."
            )
        if (
            review_sha256(review) != view["review_sha256"]
            or graph["revision_hash"] != view["revision_hash"]
        ):
            raise ValueError("The saved track or review changed before export.")

        def verify():
            # The transaction pins graph/review records. Artifacts and the movie are external.
            for item in graph["provenance"]["temporal_inputs"]:
                if "result_id" in item:
                    original = project.result(item["result_id"], verify_scientific_arrays=False)
                    if original["revision_hash"] != item["revision_hash"]:
                        raise ValueError("A tracked mask revision changed during export.")
                    for descriptor in original["arrays"].values():
                        project.verify_array(descriptor)
            if project.source(view["source_id"], verify=True)["sha256"] != view["source_sha256"]:
                raise ValueError("The movie changed during export.")

        archive = build_archive(view, _provenance(project, view, graph, review))
        sha = publish_bytes(target, archive, before_publish=verify)
    return view, sha
