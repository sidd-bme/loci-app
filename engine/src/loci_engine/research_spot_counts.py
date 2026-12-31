"""Count saved intensity maxima at their original voxel or over an explicit XY footprint."""

from __future__ import annotations

import csv
import hashlib
import io
import math
from collections import Counter

import numpy as np

from . import research_stack_spots as spots
from .models import ENGINE_VERSION
from .producer_capabilities import (
    SPOT_COUNT_LABEL_KINDS,
    channel_entries_by_index,
    is_scoped_channel_metadata,
    validate_scoped_channel_metadata,
)
from .quantitative import DEFAULT_WORKING_BYTES, MAX_OBJECTS, exact_keys, integer
from .research_annotations import label_array_sha256
from .research_project import SHA_PATTERN, canonical_json, checked_id
from .research_result_context import method_label
from .research_review import history_document, is_human_reviewed, review_sha256
from .volume_labels import MAX_LABEL_BYTES, validate_volume_label_grid

RULES = {
    "volume": "Use the label at each original peak voxel (Z, Y, X).",
    "footprint": "Use the label at (Y, X) on one reference plane for peaks at every selected Z. "
    "Footprint overlap does not establish 3D containment.",
}
CROSS_CHANNEL_NOTE = (
    "Cross-channel assignment uses one shared native acquisition grid; "
    "it does not establish biological co-registration."
)
INPUTS = {"spots", "labels", "mode"}
OPTIONAL_INPUTS = {"allow_cross_channel"}
KINDS = set(SPOT_COUNT_LABEL_KINDS)


def _channel_metadata_compatible(stack_meta, label_meta, label_channel: int) -> bool:
    if canonical_json(label_meta) == canonical_json(stack_meta):
        return True
    if not is_scoped_channel_metadata(label_meta) or not isinstance(stack_meta, dict):
        return False
    try:
        by_index = validate_scoped_channel_metadata(
            label_meta, channel_count=len(stack_meta.get("channels", []))
        )
    except ValueError:
        return False
    if label_channel not in by_index:
        return False
    if label_meta["revision"] != stack_meta.get("revision"):
        return False
    expected_hash = hashlib.sha256(canonical_json(stack_meta).encode()).hexdigest()
    if label_meta["channel_metadata_sha256"] != expected_hash:
        return False
    return all(stack_meta["channels"][idx] == entry for idx, entry in by_index.items())


def _channel_info(meta, index: int) -> dict:
    by_index = channel_entries_by_index(meta)
    entry = by_index.get(index)
    name = (
        entry["name"]
        if isinstance(entry, dict) and isinstance(entry.get("name"), str)
        else f"Channel {index + 1}"
    )
    return {"index": index, "name": name}


def _labels(project, binding):
    exact_keys(binding, {"result_id", "revision_hash"}, "object labels")
    record = project.result(checked_id(binding.get("result_id")), verify_scientific_arrays=False)
    if record["revision_hash"] != binding.get("revision_hash") or record["kind"] not in KINDS:
        raise ValueError("Choose an exact saved object label revision")
    return record


def _grid(w, detection, labels, mode, *, allow_cross_channel: bool = False):
    p = detection["provenance"]
    q = labels["provenance"]
    stack = p["selection"]
    region = q.get("selection")
    descriptor = labels["arrays"].get("labels", {})
    if not isinstance(region, dict):
        raise ValueError("Use saved object labels on the same original stack and channels")
    label_c = region.get("c")
    if (
        labels["schema"] != "loci.research-result/v1"
        or labels["source_id"] != detection["source_id"]
        or labels["source_sha256"] != detection["source_sha256"]
        or q.get("series", p["series"]) != p["series"]
        or type(label_c) is not int
        or not _channel_metadata_compatible(
            p["channel_metadata"], q.get("channel_metadata"), label_c
        )
        or q.get("channel_mapping")
        or set(q)
        & {
            "registration",
            "transform",
            "derived_measurement_arrays",
            "stain_separation",
            "tracking",
            "association",
            "spatial",
            "tissue_model",
            "perinuclear",
            "morphometrics",
        }
        or descriptor.get("dtype") != "uint32"
    ):
        raise ValueError("Use saved object labels on the same original stack and channels")
    expected = dict(stack)
    if allow_cross_channel:
        source = w.project.source(labels["source_id"], verify=True)
        meta = source.get("metadata", {})
        dims = meta.get("dimensions", {})
        dims_c = int(dims.get("c", 1))
        selected_series = meta.get("selected_series", 0)
        if (
            source.get("source_kind") != "native"
            or meta.get("sample_semantics", "none") != "none"
            or selected_series != p["series"]
            or q.get("series", selected_series) != p["series"]
            or not 0 <= label_c < dims_c
            or not 0 <= stack["c"] < dims_c
        ):
            raise ValueError(
                "Cross-channel spot counting requires verified scalar channels on one native source"
            )
        expected["c"] = label_c
    shape = [stack["height"], stack["width"]]
    if mode == "footprint":
        expected["z"] = integer(
            region.get("z"), "Reference plane", stack["z"], expected.pop("z_stop") - 1
        )
    else:
        shape.insert(0, stack["z_stop"] - stack["z"])
    if canonical_json(region) != canonical_json(expected) or descriptor.get("shape") != shape:
        raise ValueError("Match the saved field, time, channel and the selected depth rule")
    if math.prod(shape) * 4 > MAX_LABEL_BYTES:
        raise ValueError("Choose a smaller label grid for spot counts")
    if mode == "volume":
        source = w.project.source(labels["source_id"], verify=True)
        validate_volume_label_grid(w, source, labels)
        geometry = p["geometry"]
    else:
        geometry = w._native_geometry(w._session(labels["source_id"]), region, False).to_dict()
    if canonical_json(q.get("geometry")) != canonical_json(geometry):
        raise ValueError("Object labels and peaks must share the native geometry")
    return descriptor


def _imported(record, grid):
    """Check the original import receipt before using a corrected descendant."""
    p = record["provenance"]
    e = p.get("external_labels")
    region = p["selection"]
    index = region["c"]
    axes = "ZYX" if grid.ndim == 3 else "YX"
    name = p["channel_metadata"]["channels"][index]["name"]
    required = {
        "schema": "loci.external-labels/v1",
        "source_sha256": record["source_sha256"],
        "source_geometry": p["geometry"],
        "source_selection": region,
        "measurement_channel": {
            "index": index,
            "name": f"{index + 1}: {name}",
            "basis": "raw-source-channel-values",
        },
        "shape": list(grid.shape),
        "axes": axes,
        "canonical_dtype": "uint32",
        "profile": f"scalar-native-{axes.lower()}/v1",
        "alignment": f"same-native-{axes.lower()}-grid",
        "labels_sha256": hashlib.sha256(grid.tobytes()).hexdigest(),
    }
    if not isinstance(e, dict) or any(
        canonical_json(e.get(k)) != canonical_json(v) for k, v in required.items()
    ):
        raise ValueError("Imported object labels differ from their source grid or pixel receipt")


def _replay_volume(w, child, grid, parent, check):
    from . import volume_contacts

    p = child["provenance"]
    edit = p.get("volume_edit", {})
    variant = volume_contacts._edit_variant(edit)
    if (
        edit.get("operation") != volume_contacts._OPERATIONS[variant]
        or edit.get("schema") != "loci.volume-edit/v1"
    ):
        raise ValueError("Check the saved volume correction method")
    request = {
        **p["parent_result"],
        "t": p["selection"]["t"],
        "label_sha256": edit.get("input_sha256"),
        **{k: edit.get(k) for k in (*volume_contacts._LABELS, *volume_contacts._VARIANTS[variant])},
    }
    replay = volume_contacts.execute(w, "volume_relabel_preview", request, guard=check)
    if (
        child["arrays"]["image"] != parent["arrays"]["image"]
        or edit.get("output_sha256") != label_array_sha256(grid)
        or any(
            edit.get(k) != replay.get(k) for k in ("output_sha256", "changed_voxels", "edit_sha256")
        )
    ):
        raise ValueError("Volume correction cannot reproduce these labels")


def _lineage(w, record, grid=None, check=None):
    """Pin corrections to their exact parent, without exposing file names or free text."""
    from .research_export import _verify_references

    project = w.project
    chain = []
    seen = set()
    current = record
    while True:
        if current["id"] in seen or len(chain) >= 64:
            raise ValueError("The object label history is too long or cyclic")
        seen.add(current["id"])
        if check is not None:
            check()
        _verify_references(project, current)
        # Recheck every artifact even when only re-binding at final publication.
        for desc in current["arrays"].values():
            project.verify_array(desc)
        p = current["provenance"]
        if any(current[k] != record[k] for k in ("source_id", "source_sha256")) or any(
            canonical_json(p.get(k)) != canonical_json(record["provenance"].get(k))
            for k in ("selection", "geometry", "channel_metadata")
        ):
            raise ValueError("The label correction has a different source or grid")
        item = {
            "result_id": current["id"],
            "revision_hash": current["revision_hash"],
            "method": method_label(current),
            "artifact_sha256": current["arrays"]["labels"]["sha256"],
        }
        imported = p.get("external_labels")
        if current["kind"] == "external-labels":
            if grid is not None:
                _imported(current, grid)
            item["external_sha256"] = (
                imported.get("file_sha256") if isinstance(imported, dict) else None
            )
        if "recipe_sha256" in p:
            item["recipe_sha256"] = p["recipe_sha256"]
        for key, value in item.items():
            if key.endswith("_sha256") and (
                not isinstance(value, str) or not SHA_PATTERN.fullmatch(value)
            ):
                raise ValueError("Invalid object source fingerprint")
        chain.append(item)
        if current["kind"] == "corrected-labels":
            edit = p.get("correction", {})
            parent = {
                "result_id": edit.get("parent_id"),
                "revision_hash": edit.get("parent_revision_hash"),
            }
        elif current["kind"] == "remeasured-labels":
            rem = p.get("remeasurement", {})
            parent = {
                "result_id": rem.get("parent_id"),
                "revision_hash": rem.get("parent_revision_hash"),
            }
        elif current["kind"] == "volume-correction":
            link = p.get("parent_result", {})
            parent = {k: link.get(k) for k in ("result_id", "revision_hash")}
            if any(link.get(k) != record[k] for k in ("source_id", "source_sha256")):
                raise ValueError("Volume correction source mismatch")
        else:
            if current.get("parent_id"):
                raise ValueError("Choose an original segmentation or its label correction")
            return chain
        if not current["parent_id"] or current["parent_id"] != parent["result_id"]:
            raise ValueError("Label correction parent mismatch")
        previous = _labels(project, parent)
        if grid is not None:
            desc = previous["arrays"].get("labels", {})
            if desc.get("shape") != list(grid.shape) or desc.get("dtype") != "uint32":
                raise ValueError("The label correction changed the source grid")
            left = project.load_array(desc)
            if current["kind"] == "corrected-labels":
                from .research_correction_effect import _correction

                _correction(previous, current, left, grid)
            elif current["kind"] == "remeasured-labels":
                if not np.array_equal(left, grid):
                    raise ValueError("Remeasured labels differ from their exact parent mask")
            else:
                _replay_volume(w, current, grid, previous, check)
            grid = left
        current = previous


def count(w, request, check=None):
    exact_keys(request, INPUTS | OPTIONAL_INPUTS, "spot counts")
    if not set(request) >= INPUTS:
        raise ValueError("Choose spots, labels, and depth mode for spot counts")
    allow_cross_channel = request.get("allow_cross_channel", False)
    if not isinstance(allow_cross_channel, bool):
        raise ValueError("allow_cross_channel must be a boolean")
    mode = request.get("mode")
    if not isinstance(mode, str) or mode not in RULES:
        raise ValueError("Choose volume or footprint for object counts")
    project = w.project
    detection = spots.bound_detection(project, request.get("spots"))
    labels = _labels(project, request.get("labels"))
    descriptor = _grid(w, detection, labels, mode, allow_cross_channel=allow_cross_channel)
    spots.verify_saved_stack(w, (detection,), check)
    project.validate_result_arrays(labels, check=check, working_bytes=DEFAULT_WORKING_BYTES)
    grid = project.load_array(descriptor)
    if grid.dtype != np.uint32 or list(grid.shape) != descriptor["shape"]:
        raise ValueError("Retained object labels disagree with the saved grid")
    lineage = _lineage(w, labels, grid, check)
    ids = np.unique(grid)
    ids = ids[ids != 0]
    if ids.size > MAX_OBJECTS:
        raise ValueError("Too many objects for a single spot count")
    p = detection["provenance"]
    q = labels["provenance"]
    region = q["selection"]
    keys = (("z_index", "z"), ("y_px", "y"), ("x_px", "x"))[-grid.ndim :]
    assignments = []
    for point in p["measurements"]:
        index = tuple(
            integer(point[k] - region[axis], axis, 0, n - 1)
            for (k, axis), n in zip(keys, grid.shape, strict=True)
        )
        assignments.append(int(grid[index]))
    counts = Counter(assignments)
    review = project.review_state(labels["id"])
    cross_channel = region["c"] != p["selection"]["c"]
    rule = RULES[mode]
    if "spotiflow_detections" in p:
        rule = (
            "Use the label at the nearest native voxel (Z, Y, X) to each fractional center."
            if mode == "volume"
            else "Use the nearest Y, X indices on the reference plane for all Z positions. "
            "Footprint overlap does not establish 3D containment."
        )
    rule += " Count each retained peak once. Label zero is outside."
    if cross_channel:
        rule = rule + " " + CROSS_CHANNEL_NOTE
    view = {
        "schema": "loci.stack-spot-counts/v1",
        "engine_version": ENGINE_VERSION,
        "mode": mode,
        "rule": rule,
        "source_id": detection["source_id"],
        "source_sha256": detection["source_sha256"],
        "image_sha256": detection["arrays"]["image"]["sha256"],
        "selection": p["selection"],
        "geometry": p["geometry"],
        "series": p["series"],
        "spots": spots.detection_view(project, detection),
        "labels": {
            **lineage[0],
            "selection": region,
            "geometry": q["geometry"],
            "label_sha256": label_array_sha256(grid),
            "parents": lineage[1:],
            "review": review["disposition"] if review else "pending",
            "review_sha256": review_sha256(review),
        },
        "objects": [{"label": int(i), "count": counts[int(i)]} for i in ids],
        "outside": counts[0],
        "assignments": assignments,
    }
    if cross_channel:
        view["cross_channel"] = True
        view["spots_channel"] = _channel_info(p["channel_metadata"], p["selection"]["c"])
        view["labels_channel"] = _channel_info(q["channel_metadata"], region["c"])
    if check is not None:
        check()
    return {**view, "counts_sha256": hashlib.sha256(canonical_json(view).encode()).hexdigest()}


def _outline_edges(mask, x, y):
    """Trace coalesced native pixel edges, with no simplification or interpolation."""
    segments = []
    for vertical, plane in enumerate((mask, mask.T)):
        # Each pair of transitions bounds one contiguous exposed edge.
        exposed = np.diff(plane, axis=0, prepend=False, append=False)
        changes = np.diff(exposed, axis=1, prepend=False, append=False)
        if np.count_nonzero(changes) > 2 * (32768 - len(segments)):
            raise ValueError("This outline is too complex to display. Inspect the label result.")
        fixed, ends = np.nonzero(changes)
        for row, start, stop in zip(
            fixed[::2].tolist(), ends[::2].tolist(), ends[1::2].tolist(), strict=True
        ):
            segments.append(
                [x + row, y + start, x + row, y + stop]
                if vertical
                else [x + start, y + row, x + stop, y + row]
            )
    return segments


def outline(w, request):
    """Inspect one plane of the label array with the exact identity from a count."""
    exact_keys(request, {"labels", "label_sha256", "object_id", "z_index"}, "spot object outline")
    record = _labels(w.project, request.get("labels"))
    p = record["provenance"]
    descriptor = record["arrays"].get("labels", {})
    region = p.get("selection")
    shape = descriptor.get("shape", [])
    if (
        record["schema"] != "loci.research-result/v1"
        or descriptor.get("dtype") != "uint32"
        or not isinstance(region, dict)
        or len(shape) not in (2, 3)
        or math.prod(shape) * 4 > MAX_LABEL_BYTES
    ):
        raise ValueError("Choose bounded native object labels")
    source = w.project.source(record["source_id"], verify=True)
    if source["sha256"] != record["source_sha256"] or source.get("source_kind") != "native":
        raise ValueError("The source changed. Count spots again.")
    if len(shape) == 3:
        validate_volume_label_grid(w, source, record)
    elif (
        region.get("level") != 0
        or "z_stop" in region
        or shape != [region.get("height"), region.get("width")]
        or canonical_json(p["geometry"])
        != canonical_json(w._native_geometry(w._session(source["id"]), region, False).to_dict())
    ):
        raise ValueError("An XY outline requires one native plane")
    value = integer(request.get("object_id"), "object ID", 1, 2**32 - 1)
    grid = w.project.load_array(descriptor)
    if label_array_sha256(grid) != request.get("label_sha256"):
        raise ValueError("The counted labels changed. Count spots again.")
    mask = grid == value
    first = region["z"]
    z = request.get("z_index")
    if z is None:
        # An object without peaks opens on its largest section, ties to the first Z.
        z = first + (int(np.argmax(np.count_nonzero(mask, axis=(1, 2)))) if mask.ndim == 3 else 0)
    z = integer(z, "Object plane", first, region.get("z_stop", first + 1) - 1)
    plane = mask if mask.ndim == 2 else mask[z - first]
    pixels = int(np.count_nonzero(plane))
    anchor = None
    if pixels:
        # Use an actual interior pixel. A centroid may fall in a hole or between pieces.
        y = int(np.searchsorted(np.cumsum(np.count_nonzero(plane, axis=1)), (pixels + 1) // 2))
        xs = np.flatnonzero(plane[y])
        anchor = [region["x"] + int(xs[len(xs) // 2]), region["y"] + y]
    elif not np.any(mask):
        raise ValueError("Choose an object present in the counted labels")
    return {
        **request,
        "z_index": z,
        "source_id": record["source_id"],
        "source_sha256": record["source_sha256"],
        "pixels": pixels,
        "anchor_xy": anchor,
        "edges": _outline_edges(plane, region["x"], region["y"]),
    }


def _csv(columns, rows):
    stream = io.StringIO(newline="")
    writer = csv.writer(stream, lineterminator="\n")
    writer.writerow(columns)
    writer.writerows(rows)
    return stream.getvalue().encode()


def _archive(view, request, provenance):
    from .json_export import comparison_zip
    from .research_interchange import _reject_absolute_strings

    spots.check_export_notes(provenance)
    _reject_absolute_strings(provenance, "Peak counts")
    _reject_absolute_strings(view, "Peak counts")
    keys = ("label", "x_px", "y_px", "z_index", "raw", "response")
    if "model_id" in view["spots"]["settings"]:
        keys += ("z", "y", "x", "probability")
    mode = view["mode"]
    points = zip(view["spots"]["points"], view["assignments"], strict=True)
    files = {
        "counts.json": (canonical_json(view) + "\n").encode(),
        "objects.csv": _csv(
            ["mode", "object_id", "peak_count"],
            ((mode, row["label"], row["count"]) for row in view["objects"]),
        ),
        "peaks.csv": _csv(
            ["mode", "object_id", "peak_id", *keys[1:]],
            ((mode, label, *(p[k] for k in keys)) for p, label in points),
        ),
        "provenance.json": (canonical_json(provenance) + "\n").encode(),
    }
    manifest = {
        "schema": "loci.stack-spot-counts-archive/v1",
        "request": request,
        "sha256": {name: hashlib.sha256(body).hexdigest() for name, body in files.items()},
        "coordinates": "Zero-based source X, Y, Z. Peak IDs are ranks within one detection.",
        "rule": view["rule"],
        "count_basis": {
            "mode": mode,
            "total_objects": len(view["objects"]),
            "objects_with_peaks": sum(1 for row in view["objects"] if row["count"] > 0),
            "empty_objects": sum(1 for row in view["objects"] if row["count"] == 0),
            "assigned_peaks": len(view["assignments"]) - view["outside"],
            "outside_peaks": view["outside"],
        },
        "interpretation": "Counts describe retained spot candidates per saved label. "
        "No inference of molecular identity or cell type.",
    }
    return comparison_zip({"manifest.json": (canonical_json(manifest) + "\n").encode(), **files})


def export_counts(w, request, destination):
    """Rebuild in the original grid. Bind both reviews and verify again at publication."""
    from .json_export import _validated_destination, publish_bytes

    exact_keys(request, INPUTS | OPTIONAL_INPUTS | {"counts_sha256"}, "spot count export")
    digest = request.get("counts_sha256")
    if not isinstance(digest, str) or not SHA_PATTERN.fullmatch(digest):
        raise ValueError("Count peaks before exporting")
    project = w.project
    target = _validated_destination(project, destination, ".zip")
    view = count(w, {k: v for k, v in request.items() if k != "counts_sha256"})
    if view["counts_sha256"] != digest:
        raise ValueError("An input or review changed. Count peaks again.")
    if any(view[k]["review"] != "reviewed" for k in ("spots", "labels")):
        raise ValueError("Review both the detection and the labels before exporting")
    for key, lookup in (("spots", spots.bound_detection), ("labels", _labels)):
        record = lookup(project, request[key])
        if not is_human_reviewed(project.review_state(record["id"])):
            raise ValueError(
                "Human researcher signoff is required on both spots and labels before exporting"
            )
    with project.connection() as db:
        db.execute("BEGIN IMMEDIATE")

        def verified():
            project.source(view["source_id"], verify=True)
            data = {}
            for key, lookup in (("spots", spots.bound_detection), ("labels", _labels)):
                record = lookup(project, request[key])
                review = project.review_state(record["id"])
                if review_sha256(review) != view[key]["review_sha256"]:
                    raise ValueError("A review changed during export")
                if key == "spots":
                    project.verify_array(record["arrays"]["image"])
                elif _lineage(w, record)[1:] != view[key]["parents"]:
                    raise ValueError("The label correction history changed")
                data[key] = (record["provenance"], review)
            return data

        provenance = {}
        for key, (p, review) in verified().items():
            provenance[key] = {
                "history": history_document(project, review),
                "runtime": p.get("runtime"),
            }
            if key == "spots":
                provenance[key]["control"] = p["puncta"]["control"]
            else:
                for item in ("correction", "volume_edit", "segmentation", "recipe_sha256"):
                    if item in p:
                        provenance[key][item] = p[item]
        archive = _archive(view, request, provenance)
        actual = publish_bytes(target, archive, before_publish=verified)
    return {
        "counts_sha256": digest,
        "sha256": actual,
        "objects": len(view["objects"]),
        "peaks": len(view["assignments"]),
    }
