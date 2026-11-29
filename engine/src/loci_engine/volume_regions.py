"""Append-only named boxes for one immutable native dense-label result."""

import hashlib
import math
from pathlib import PurePosixPath, PureWindowsPath

import numpy as np

from .quantitative import exact_keys, integer
from .research_annotations import label_array_sha256
from .research_project import canonical_json, checked_id
from .volume_labels import MAX_LABEL_BYTES, _retained_result, validate_volume_label_grid

MAX_BOXES = 64


def validate_box(box, offset, shape):
    fields = {"name", "start_xyz", "stop_xyz", "rule"}
    exact_keys(box, fields, "source-grid box")
    if set(box) != fields or box["rule"] not in ("any", "full"):
        raise ValueError("Choose any overlap or fully enclosed")
    name = box["name"]
    if (
        not isinstance(name, str)
        or not 1 <= len(name) <= 80
        or name != name.strip()
        or not name.isprintable()
        or PurePosixPath(name).is_absolute()
        or PureWindowsPath(name).is_absolute()
    ):
        raise ValueError("Enter a printable region name of 1 to 80 characters")
    for key in ("start_xyz", "stop_xyz"):
        if not isinstance(box[key], list) or len(box[key]) != 3:
            raise ValueError("Enter three source-grid coordinates")
    for axis, low in enumerate(offset):
        high = low + shape[axis]
        start = integer(box["start_xyz"][axis], "box start", low, high - 1)
        integer(box["stop_xyz"][axis], "exclusive box stop", start + 1, high)


def _counts(values):
    """Cap each sort and histogram independently of the largest raw label ID."""
    counts = {}
    for block in np.nditer(
        values, flags=["external_loop", "buffered"], buffersize=65536, order="C"
    ):
        ids, sizes = np.unique(block, return_counts=True)
        for label, size in zip(ids.tolist(), sizes.tolist(), strict=True):
            if label:
                counts[label] = counts.get(label, 0) + size
                if len(counts) > 4096:
                    raise ValueError("Region inspection supports at most 4096 distinct objects")
    return counts


def measure(labels, box, offset):
    slices = tuple(
        slice(a - o, b - o)
        for a, b, o in reversed(list(zip(box["start_xyz"], box["stop_xyz"], offset, strict=True)))
    )
    total = _counts(labels)
    inside = _counts(labels[slices])
    rows = []
    for label, denominator in sorted(total.items()):
        numerator = inside.get(label, 0)
        full = numerator == denominator
        rows.append(
            {
                "label": label,
                "inside": numerator,
                "total": denominator,
                "included": full if box["rule"] == "full" else numerator > 0,
            }
        )
    return rows


def execute(wb, operation, request, guard=None):
    try:
        return _execute(wb, operation, request, guard)
    except OSError as exc:
        raise ValueError(
            "The linked source or label artifact is unavailable for region verification"
        ) from exc


def _execute(wb, operation, request, guard):
    writing = operation == "volume_region_save"
    fields = {"source_id", "source_sha256", "result_id", "revision_hash", "label_sha256", "t"}
    inspecting = operation == "volume_region_inspect"
    if inspecting:
        fields |= {"box"}
    if writing:
        fields |= {"expected_revision", "box"}
    exact_keys(request, fields, operation)
    if set(request) != fields:
        raise ValueError("Volume regions require a complete native label binding")
    result = _retained_result(wb, checked_id(request["result_id"]))
    source = wb.project.source(checked_id(request["source_id"]))
    selection, _ = validate_volume_label_grid(wb, source, result)
    t = integer(request["t"], "volume region time", 0, 2**31 - 1)
    if (
        result["revision_hash"] != request["revision_hash"]
        or source["sha256"] != request["source_sha256"]
        or selection["t"] != t
    ):
        raise ValueError("Volume region source, time or revision changed")
    offset = [selection[k] for k in "xyz"]
    descriptor = result["arrays"]["labels"]
    shape = descriptor["shape"][::-1]
    labels = wb.project.load_array(descriptor)
    digest = label_array_sha256(labels)
    if digest != request["label_sha256"]:
        raise ValueError("Volume region numerical label identity changed")
    binding = _binding(result, digest)
    documents = wb.project.documents("volume_regions", document_id=result["id"])
    revision, boxes, counts = 0, [], []
    if documents:
        document = documents[0]
        validate_document(document, binding)
        revision = document["revision"]
        boxes = document["data"]["boxes"]
        counts = document["data"]["counts"]
    rows = None
    if writing or inspecting:
        validate_box(request["box"], offset, shape)
        rows = measure(labels, request["box"], offset)
        compact = [[r["label"], r["inside"], r["total"]] for r in rows]
        if request["box"] in boxes and canonical_json(
            counts[boxes.index(request["box"])]
        ) != canonical_json(compact):
            raise ValueError("Saved membership differs from the retained label array")
    current_source = wb.project.source(source["id"], verify=True)
    if (
        any(
            canonical_json(current_source.get(k)) != canonical_json(source.get(k))
            for k in ("sha256", "source_kind", "metadata")
        )
        or wb.project.result_binding(result["id"])["revision_hash"] != result["revision_hash"]
    ):
        raise ValueError("The source or result changed while checking region membership")
    if writing:
        expected = integer(request["expected_revision"], "region revision", 0, MAX_BOXES)
        if revision != expected:
            raise ValueError("Regions changed. Reopen the region panel before saving")
        box = request["box"]
        if len(boxes) == MAX_BOXES or any(b["name"] == box["name"] for b in boxes):
            raise ValueError("Use a unique name within the 64 regions per result")
        if sum(map(len, counts)) + len(rows) > 16384:
            raise ValueError("Saved regions exceed 16384 object rows for this result")
        counts = [*counts, compact]
        boxes = [*boxes, box]
        wb.project.put_document(
            "volume_regions",
            result["id"],
            {
                "binding": binding,
                "boxes": boxes,
                "counts": counts,
                "checksum": _checksum(binding, boxes, counts),
            },
            expected_revision=expected,
            publication_guard=guard,
        )
        revision += 1
    return {"rows": rows, "revision": revision, "boxes": boxes, "binding": binding}


def _checksum(binding, boxes, counts):
    return hashlib.sha256(canonical_json([binding, boxes, counts]).encode()).hexdigest()


def _binding(result, digest):
    from .workbench import geometry_from_dict

    selection = result["provenance"]["selection"]
    descriptor = result["arrays"]["labels"]
    return {
        "schema": "loci.source-grid-boxes/v1",
        "source_id": result["source_id"],
        "source_sha256": result["source_sha256"],
        "result_id": result["id"],
        "revision_hash": result["revision_hash"],
        "label_sha256": digest,
        "labels_artifact_sha256": descriptor["sha256"],
        "selection": selection,
        "geometry": geometry_from_dict(result["provenance"]["geometry"]).to_dict(),
        "dimensions_xyz": descriptor["shape"][::-1],
    }


def validate_document(document, binding):
    data = document["data"]
    boxes, counts = data.get("boxes"), data.get("counts")
    revision = document["revision"]
    if (
        document["id"] != binding["result_id"]
        or set(data) != {"binding", "boxes", "counts", "checksum"}
        or canonical_json(data.get("binding")) != canonical_json(binding)
        or not isinstance(boxes, list)
        or not 1 <= len(boxes) <= MAX_BOXES
        or type(revision) is not int
        or revision != len(boxes)
        or not isinstance(counts, list)
        or len(counts) != len(boxes)
        or any(not isinstance(rows, list) or len(rows) > 4096 for rows in counts)
        or sum(map(len, counts)) > 16384
        or data.get("checksum") != _checksum(binding, boxes, counts)
    ):
        raise ValueError("Stored volume regions no longer match their result")
    for box in boxes:
        validate_box(box, [binding["selection"][k] for k in "xyz"], binding["dimensions_xyz"])
    if len({b["name"] for b in boxes}) != revision:
        raise ValueError("Stored volume region names must be unique")


def validate_portable(document, result, project):
    descriptor = result.get("arrays", {}).get("labels") if result else None
    if (
        not descriptor
        or descriptor.get("dtype") != "uint32"
        or len(descriptor["shape"]) != 3
        or descriptor["shape"][0] < 2
        or math.prod(descriptor["shape"]) * 4 > MAX_LABEL_BYTES
    ):
        raise ValueError("Portable region requires bounded dense ZYX labels")
    labels = project.load_array(descriptor)
    binding = _binding(result, label_array_sha256(labels))
    validate_document(document, binding)
    offsets = [binding["selection"][k] for k in "xyz"]
    for box, counts in zip(document["data"]["boxes"], document["data"]["counts"], strict=True):
        rows = measure(labels, box, offsets)
        if canonical_json(counts) != canonical_json(
            [[r["label"], r["inside"], r["total"]] for r in rows]
        ):
            raise ValueError("Portable box membership disagrees with its retained labels")
