"""Immutable source/grid-bound annotation agreement and frozen vector references.

Shared dispatch, job authority, review and export hooks are owned by callers.
Cold validation uses saved source metadata and content-addressed artifacts only;
source decoding occurs only when creating a new reference or comparison.
"""

from __future__ import annotations

import copy
import hashlib
import math
import sys
import warnings
from pathlib import Path

import numpy as np
from skimage.draw import polygon2mask

from .annotation_evaluation import (
    RULES,
    SparseOverlapLimitError,
    compare_labels,
    compare_labels_dense_legacy,
    estimated_working_bytes,
    overlap_topology,
)
from .annotation_evaluation import (
    SCHEMA as KERNEL_SCHEMA,
)
from .annotation_evaluation import (
    validate_settings as validate_kernel_settings,
)
from .producer_capabilities import (
    COMPARE_MASK_PARENT_KINDS,
    channel_entries_by_index,
    is_scoped_channel_metadata,
    measurement_channel_metadata,
    resolve_measured_channel_key,
    validate_scoped_channel_metadata,
)
from .quantitative import MAX_WORKING_BYTES, Geometry, exact_keys, integer
from .research_data_tables import _finite_tree
from .research_project import (
    MAX_ARTIFACT_BYTES,
    SHA_PATTERN,
    canonical_json,
    checked_id,
    checked_text,
    parse_json,
)

KIND = "annotation-agreement"
REFERENCE_KIND = "annotation-reference"
SCHEMA = "loci.annotation-agreement/v1"
REFERENCE_SCHEMA = "loci.annotation-reference/v1"
# The v1 kernel before f82de08d, as checked out with LF or CRLF line endings.
_DENSE_KERNEL_DIGESTS = {
    "ed38e65a9f7eb231f0c560c173ab20c464a593d33e5023715b354bf369cb497d",
    "a373737c6e0954973785882bcb81d00d76935e4552f7ea2fa7f63fd0857e8312",
}
CORRECTION_REFUSAL = (
    "Edit the underlying labels or source annotations and save a new reference or agreement"
)
REQUEST_KEYS = {
    "result_id",
    "revision_hash",
    "reference",
    "semantics",
    "iou_thresholds",
    "reference_declaration",
    "working_bytes",
}
OPTIONAL_REQUEST_KEYS = {"allow_cross_channel"}
CROSS_CHANNEL_ALIGNMENT_NOTE = (
    "Cross-channel comparison uses one shared native acquisition grid; "
    "it does not establish biological co-registration."
)
REFERENCE_REQUEST_KEYS = {
    "result_id",
    "revision_hash",
    "source_annotations_revision",
    "annotation_ids",
    "semantics",
    "coverage_declaration",
    "working_bytes",
}
PARENT_KINDS = set(COMPARE_MASK_PARENT_KINDS)
REFERENCE_RULES = {
    "coordinates": "Saved level0-pixel-edges minus crop origin minus 0.5 yields voxel centers",
    "raster": "Pixel center inside or on the closed polygon boundary",
    "instances": (
        "One positive ID per selected annotation, in sorted annotation-ID order; overlap refused"
    ),
    "region": "Union of selected closed polygons; all foreground has ID 1",
    "scope": (
        "Exact selected level-zero YX crop and Z/T; no clipping, interpolation or inferred coverage"
    ),
    "history": (
        "Selected annotation snapshot and revision are frozen; "
        "later edits do not replace this reference"
    ),
    "interpretation": "User-declared reference, not biological ground truth or human approval",
}
SELECTION_KEYS = {"x", "y", "width", "height", "c", "z", "t", "level"}
MODEL_SELECTION_KEYS = {"x", "y", "width", "height", "z", "t", "level"}
CHANNEL_MAPPING_KEYS = {
    "model_input_index",
    "model_channel",
    "package_source_slot",
    "source_channel",
}


def _same(a, b):
    return canonical_json(a) == canonical_json(b)


def _hash(value):
    return hashlib.sha256(canonical_json(value).encode()).hexdigest()


def _exact(value, keys, name):
    exact_keys(value, keys, name)
    if set(value) != keys:
        raise ValueError(f"{name} requires exactly its declared fields")


def _sha(value):
    if not isinstance(value, str) or not SHA_PATTERN.fullmatch(value):
        raise ValueError("Annotation agreement requires an exact SHA-256 identity")


def _binding(record):
    return {"result_id": record["id"], "revision_hash": record["revision_hash"]}


def _binding_value(binding):
    _exact(binding, {"result_id", "revision_hash"}, "annotation result binding")
    checked_id(binding["result_id"])
    _sha(binding["revision_hash"])


def _geometry(value):
    _exact(value, {"axes", "affine", "unit", "frame"}, "annotation geometry")
    try:
        geometry = Geometry(
            value["axes"], tuple(map(tuple, value["affine"])), value["unit"], value["frame"]
        )
    except (TypeError, OverflowError) as exc:
        raise ValueError("Annotation geometry is invalid") from exc
    if geometry.axes != "YX":
        raise ValueError("Annotation agreement initially requires a single YX plane")
    return geometry


def _descriptor(value, *, labels=False):
    _exact(value, {"sha256", "bytes", "shape", "dtype"}, "annotation array descriptor")
    _sha(value["sha256"])
    shape = value["shape"]
    if not isinstance(shape, list) or len(shape) != 2:
        raise ValueError("Annotation arrays require explicit YX dimensions")
    for length in shape:
        integer(length, "annotation dimension", 1, 2**31 - 1)
    try:
        dtype = np.dtype(value["dtype"])
    except (TypeError, ValueError) as exc:
        raise ValueError("Annotation array dtype is invalid") from exc
    if not isinstance(value["dtype"], str) or dtype.kind not in "buif" or dtype.itemsize > 8:
        raise ValueError("Annotation images must be real finite scalar arrays")
    if labels and dtype != np.uint32:
        raise ValueError("Annotation labels must retain exact uint32 IDs")
    decoded = math.prod(shape) * dtype.itemsize
    integer(value["bytes"], "artifact bytes", 1, MAX_ARTIFACT_BYTES + 4096)
    if decoded > MAX_ARTIFACT_BYTES or not decoded < value["bytes"] <= decoded + 4096:
        raise ValueError("Annotation artifact size disagrees with its scalar grid")


def _model_primary_channel(record):
    """Derive a single source channel ONLY from a verified single-input model mapping."""
    p = record.get("provenance", {})
    mapping = p.get("channel_mapping")
    if not isinstance(mapping, list) or len(mapping) != 1:
        raise ValueError(
            "Annotation agreement requires one explicit single-channel input; "
            "multi-channel or unmapped model selections cannot infer one source channel"
        )
    entry = mapping[0]
    if not isinstance(entry, dict):
        raise ValueError("Model channel mapping entry is invalid")
    _exact(entry, CHANNEL_MAPPING_KEYS, "model channel mapping")
    if (
        type(entry["model_input_index"]) is not int
        or entry["model_input_index"] != 0
        or type(entry["package_source_slot"]) is not int
        or entry["package_source_slot"] != 0
        or not isinstance(entry["model_channel"], str)
        or not entry["model_channel"].strip()
    ):
        raise ValueError("Model channel mapping does not identify one primary scalar input")
    source_channel = integer(entry["source_channel"], "model source channel", 0, 255)
    model = p.get("model")
    if not isinstance(model, dict) or not isinstance(model.get("input"), dict):
        raise ValueError("Model provenance is missing its declared input channel contract")
    model_input = model["input"]
    channels = model_input.get("channels")
    if not isinstance(channels, list) or len(channels) != 1 or not isinstance(channels[0], dict):
        raise ValueError("Model input contract must declare exactly one scalar biological channel")
    declared = channels[0]
    if (
        declared.get("name") != entry["model_channel"]
        or type(declared.get("source_index")) is not int
        or declared.get("source_index") != entry["package_source_slot"]
    ):
        raise ValueError("Model channel mapping disagrees with the certified model input contract")
    input_shape = model_input.get("shape")
    if input_shape is not None and (
        not isinstance(input_shape, list)
        or len(input_shape) != 4
        or type(input_shape[1]) is not int
        or input_shape[1] != 1
    ):
        raise ValueError("Model input tensor shape must declare one scalar channel")
    return source_channel


def _resolved_selection(record, *, derivative=False):
    """Return a canonical 8-key selection without mutating the immutable record."""
    p = record.get("provenance", {})
    selection = p.get("selection")
    if not isinstance(selection, dict):
        raise ValueError("Annotation selection is missing")
    is_derivative = derivative or record.get("kind") in {KIND, REFERENCE_KIND}
    if "c" in selection or is_derivative:
        _exact(selection, SELECTION_KEYS, "annotation selection")
        resolved = dict(selection)
        if not is_derivative and "channel_mapping" in p:
            mapped_channel = _model_primary_channel(record)
            if resolved["c"] != mapped_channel:
                raise ValueError("Selection channel disagrees with the model channel mapping")
    else:
        if record.get("kind") not in {"model-segmentation", "corrected-labels"}:
            _exact(selection, SELECTION_KEYS, "annotation selection")
        _exact(selection, MODEL_SELECTION_KEYS, "annotation selection")
        resolved = {**selection, "c": _model_primary_channel(record)}
    for key, value in resolved.items():
        integer(value, f"selection {key}", 1 if key in {"width", "height"} else 0, 2**31 - 1)
    return resolved


def _base(record, *, hashed=True, derivative=False):
    if not isinstance(record, dict) or record.get("schema") != "loci.research-result/v1":
        raise ValueError("Annotation agreement requires bounded immutable result arrays")
    checked_id(record.get("id"))
    checked_id(record.get("source_id"))
    _sha(record.get("source_sha256"))
    if hashed or "revision_hash" in record:
        _sha(record.get("revision_hash"))
        if record["revision_hash"] != _hash(
            {k: v for k, v in record.items() if k != "revision_hash"}
        ):
            raise ValueError("Annotation result revision failed integrity verification")
    _finite_tree(record)
    p = record.get("provenance")
    if not isinstance(p, dict):
        raise ValueError("Annotation result provenance is missing")
    geometry = _geometry(p.get("geometry"))
    arrays = record.get("arrays")
    required = {"image", "labels", "reference_labels"} if derivative else {"image", "labels"}
    if (
        not isinstance(arrays, dict)
        or not required <= set(arrays)
        or (derivative and set(arrays) != required)
    ):
        raise ValueError("Annotation result is missing its exact retained grids")
    for name in required:
        _descriptor(arrays[name], labels=name != "image")
    shape = arrays["labels"]["shape"]
    if any(arrays[name]["shape"] != shape for name in required):
        raise ValueError("Annotation image and label grids differ")
    selection = _resolved_selection(record, derivative=derivative)
    if selection["level"] != 0 or shape != [selection["height"], selection["width"]]:
        raise ValueError("Annotation agreement requires the exact level-zero single-plane crop")
    return geometry


def _parent(record, semantics):
    geometry = _base(record)
    if record.get("kind") not in PARENT_KINDS or "annotation_evaluation" in record["provenance"]:
        raise ValueError("Choose underlying saved label results, not an agreement derivative")
    p = record["provenance"]
    if semantics == "instances" and "tissue_model" in p:
        raise ValueError("Tissue compartment regions cannot implicitly become object instances")
    if record["kind"] == REFERENCE_KIND:
        validate_record(record)
        if semantics is not None and p["annotation_reference"]["semantics"] != semantics:
            raise ValueError("Frozen annotation-reference semantics differ from this comparison")
    return geometry


def validate_settings(request):
    exact_keys(request, REQUEST_KEYS | OPTIONAL_REQUEST_KEYS, "annotation evaluation request")
    if not set(request) >= REQUEST_KEYS:
        raise ValueError("annotation evaluation request requires all declared fields")
    if "allow_cross_channel" in request and type(request["allow_cross_channel"]) is not bool:
        raise ValueError("allow_cross_channel must be a boolean")
    _binding_value({k: request[k] for k in ("result_id", "revision_hash")})
    _binding_value(request["reference"])
    validate_kernel_settings(request["semantics"], request["iou_thresholds"])
    checked_text(request["reference_declaration"], "Reference declaration", 2048)
    integer(request["working_bytes"], "working_bytes", 1024**2, MAX_WORKING_BYTES)


def _reference_settings(request):
    _exact(request, REFERENCE_REQUEST_KEYS, "annotation reference request")
    _binding_value({k: request[k] for k in ("result_id", "revision_hash")})
    integer(request["source_annotations_revision"], "source annotations revision", 1, 2**31 - 1)
    ids = request["annotation_ids"]
    if not isinstance(ids, list) or not 1 <= len(ids) <= 1000:
        raise ValueError("Choose 1-1000 explicit closed source annotation IDs")
    for identity in ids:
        checked_id(identity)
    if len(ids) != len(set(ids)):
        raise ValueError("Source annotation IDs must be unique")
    validate_kernel_settings(
        request["semantics"], [0.5] if request["semantics"] == "instances" else []
    )
    checked_text(request["coverage_declaration"], "Reference coverage declaration", 2048)
    integer(request["working_bytes"], "working_bytes", 1024**2, MAX_WORKING_BYTES)


def validate_source(result, source):
    """Pure saved-source scope check; no decoder or access to current annotation history."""
    from .research_morphometrics import validate_source as validate_source_scope

    selection = _resolved_selection(result)
    scoped_result = {**result, "provenance": {**result["provenance"], "selection": selection}}
    validate_source_scope(scoped_result, source)
    if source.get("source_kind") == "native":
        from .native_image import (
            NativeDimensions,
            NativeLevel,
            PhysicalCalibration,
            native_geometry,
        )

        saved = source["metadata"]["levels"][0]
        calibration = saved["calibration"]
        level = NativeLevel(
            index=saved["index"],
            dimensions=NativeDimensions(**saved["dimensions"]),
            calibration=PhysicalCalibration(**calibration) if calibration is not None else None,
            origin_xyz=saved.get("origin_xyz"),
        )
        expected = native_geometry((level,), selection, False)
        if not _same(expected.to_dict(), result["provenance"]["geometry"]):
            raise ValueError("Annotation geometry differs from registered native calibration")
        if result.get("kind") == REFERENCE_KIND:
            receipt = result["provenance"]["annotation_reference"]
            planar = native_geometry((level,), {**selection, "x": 0, "y": 0}, False)
            raw = native_geometry(
                (level,), {**selection, "x": 0, "y": 0, "z": 0}, level.dimensions.z > 1
            )
            if not _same(planar.to_dict(), receipt["source_planar_geometry"]) or not _same(
                raw.to_dict(), receipt["source_geometry"]
            ):
                raise ValueError(
                    "Frozen annotation coordinate receipts differ from registered native geometry"
                )
    if result.get("kind") == KIND:
        eval_doc = result["provenance"].get("annotation_evaluation", {})
        if eval_doc.get("cross_channel") is True:
            meta = source.get("metadata", {})
            dims_c = int(meta.get("dimensions", {}).get("c", 1))
            pred_c = eval_doc["inputs"]["prediction"]["channel"]["index"]
            ref_c = eval_doc["inputs"]["reference"]["channel"]["index"]
            if (
                source.get("source_kind") != "native"
                or meta.get("sample_semantics", "none") != "none"
                or not 0 <= pred_c < dims_c
                or not 0 <= ref_c < dims_c
            ):
                raise ValueError(
                    "Cross-channel agreement references invalid or non-native source channels"
                )
    if result.get("kind") == REFERENCE_KIND:
        metadata = source.get("metadata", {})
        if source.get("source_kind") == "medical":
            shape = metadata["shape"]
            dimensions = {
                "x": shape[-1],
                "y": shape[-2],
                "z": shape[0] if len(shape) == 3 else 1,
                "t": 1,
            }
        else:
            dimensions = {k: metadata.get("dimensions", {}).get(k) for k in ("x", "y", "z", "t")}
        if not _same(result["provenance"]["annotation_reference"]["source_dimensions"], dimensions):
            raise ValueError(
                "Frozen source annotation dimensions differ from the registered source"
            )


def _planar_geometry(workbench, source, selection):
    if source.get("source_kind") == "medical":
        from .workbench import geometry_from_dict

        geometry = geometry_from_dict(source["metadata"]["geometry"])
        geometry = geometry.cropped(
            tuple(selection[k] for k in ("z", "y", "x")[-len(geometry.axes) :])
        )
        geometry = Geometry("YX", geometry.affine, geometry.unit, geometry.frame)
    else:
        geometry = workbench._native_geometry(workbench._session(source["id"]), selection, False)
    return geometry


def _source_geometry(workbench, record):
    source = workbench.project.source(record["source_id"], verify=True)
    validate_source(record, source)
    selection = _resolved_selection(record)
    if not _same(workbench.selection(source["id"], selection), selection):
        raise ValueError("Annotation source selection changed during resolution")
    geometry = _planar_geometry(workbench, source, selection)
    if not _same(geometry.to_dict(), record["provenance"]["geometry"]):
        raise ValueError("Annotation affine/calibration differs from the exact source grid")
    return source


def _channel_identity(record, channel_index: int) -> dict:
    meta = record.get("provenance", {}).get("channel_metadata")
    by_index = channel_entries_by_index(meta) if isinstance(meta, dict) else {}
    entry = by_index.get(channel_index)
    name = (
        entry["name"]
        if isinstance(entry, dict) and isinstance(entry.get("name"), str)
        else f"Channel {channel_index + 1}"
    )
    return {"index": channel_index, "name": name}


def _channel_meta_epoch_compatible(left, right, left_c: int, right_c: int) -> bool:
    if left is None or right is None:
        return True
    if _same(left, right):
        return True
    if not isinstance(left, dict) or not isinstance(right, dict):
        return False
    left_scoped = is_scoped_channel_metadata(left)
    right_scoped = is_scoped_channel_metadata(right)
    if left_scoped and right_scoped:
        return (
            left.get("revision") == right.get("revision")
            and left.get("channel_metadata_sha256") == right.get("channel_metadata_sha256")
        )
    full, scoped, scoped_c = (right, left, left_c) if left_scoped else (left, right, right_c)
    if not is_scoped_channel_metadata(scoped) or not isinstance(full.get("channels"), list):
        return False
    try:
        by_index = validate_scoped_channel_metadata(scoped, channel_count=len(full["channels"]))
    except ValueError:
        return False
    if scoped_c not in by_index or scoped["revision"] != full.get("revision"):
        return False
    expected_hash = hashlib.sha256(canonical_json(full).encode()).hexdigest()
    return scoped["channel_metadata_sha256"] == expected_hash and all(
        full["channels"][idx] == entry for idx, entry in by_index.items()
    )


def _aligned(parent, reference, *, allow_cross_channel=False):
    parent_sel = _resolved_selection(parent)
    ref_sel = _resolved_selection(reference)
    parent_p = parent["provenance"]
    ref_p = reference["provenance"]
    if (
        any(parent[k] != reference[k] for k in ("source_id", "source_sha256"))
        or parent_p.get("series", 0) != ref_p.get("series", 0)
        or not _same(parent_p.get("geometry"), ref_p.get("geometry"))
        or parent["arrays"]["labels"]["shape"] != reference["arrays"]["labels"]["shape"]
    ):
        raise ValueError(
            "Annotation inputs must share the exact source, crop, C/Z/T and calibrated grid"
        )
    if _same(parent_sel, ref_sel):
        return False
    if not allow_cross_channel:
        raise ValueError(
            "Annotation inputs must share the exact source, crop, C/Z/T and calibrated grid"
        )
    spatial_keys = SELECTION_KEYS - {"c"}
    if any(parent_sel[k] != ref_sel[k] for k in spatial_keys):
        raise ValueError(
            "Cross-channel mask comparison requires the exact same level-0 crop, Z, T, and grid"
        )
    disallowed = {"transform", "registration", "stain_separation"}
    if (set(parent_p) & disallowed) or (set(ref_p) & disallowed):
        raise ValueError(
            "Cross-channel mask comparison requires unresampled native scalar masks"
        )
    if not _channel_meta_epoch_compatible(
        parent_p.get("channel_metadata"),
        ref_p.get("channel_metadata"),
        parent_sel["c"],
        ref_sel["c"],
    ):
        raise ValueError("Cross-channel mask inputs come from different channel metadata epochs")
    return True


def _validate_cross_channel_source(source, parent, reference, parent_c: int, ref_c: int):
    meta = source.get("metadata", {})
    dims_c = int(meta.get("dimensions", {}).get("c", 1))
    selected_series = meta.get("selected_series", 0)
    if (
        source.get("source_kind") != "native"
        or meta.get("sample_semantics", "none") != "none"
        or not 0 <= parent_c < dims_c
        or not 0 <= ref_c < dims_c
        or parent["provenance"].get("series", selected_series) != selected_series
        or reference["provenance"].get("series", selected_series) != selected_series
    ):
        raise ValueError(
            "Cross-channel mask comparison requires verified scalar channels on one native source"
        )


def _resources(parent, reference, request):
    # Parent contract validation may need method/module/tissue arrays as well as
    # the compared labels. Bound all retained scientific inputs before decoding.
    descriptors = list(parent["arrays"].values())
    if reference is not None:
        descriptors.extend(reference["arrays"].values())
    metadata = len(canonical_json(parent).encode())
    if reference is not None:
        metadata += len(canonical_json(reference).encode())
    overhead = 2 * sum(d["bytes"] for d in descriptors) + metadata * 16
    minimum = estimated_working_bytes(
        math.prod(parent["arrays"]["labels"]["shape"]),
        thresholds=len(request.get("iou_thresholds", [])),
    )
    budget = request["working_bytes"] - overhead
    if budget < max(1024**2, minimum):
        raise ValueError(
            "Annotation operation exceeds aggregate working-memory budget before decode"
        )
    return {"overhead_bytes": overhead, "kernel_budget": budget, "minimum_kernel_bytes": minimum}


def validate_request(workbench, request, *, check=None):
    validate_settings(request)
    if check:
        check()
    parent = workbench.project.result(request["result_id"], verify_scientific_arrays=False)
    reference = workbench.project.result(
        request["reference"]["result_id"], verify_scientific_arrays=False
    )
    if (
        _binding(parent) != {k: request[k] for k in ("result_id", "revision_hash")}
        or _binding(reference) != request["reference"]
    ):
        raise ValueError("Annotation input revision is stale")
    geometry = _parent(parent, request["semantics"])
    _parent(reference, request["semantics"])
    cross_channel = _aligned(
        parent, reference, allow_cross_channel=bool(request.get("allow_cross_channel", False))
    )
    resources = _resources(parent, reference, request)
    sources = {}
    for record in (parent, reference):
        if check:
            check()
        source = _source_geometry(workbench, record)
        sources[source["id"]] = source
    if cross_channel:
        _validate_cross_channel_source(
            sources[parent["source_id"]],
            parent,
            reference,
            _resolved_selection(parent)["c"],
            _resolved_selection(reference)["c"],
        )
    return {
        "parent": parent,
        "reference": reference,
        "geometry": geometry,
        "sources": sources,
        "cross_channel": cross_channel,
        "resource_estimate": resources,
    }


def _selected_annotations(data, request, parent):
    from .research_annotations import _simple_polygon

    selection = parent["provenance"]["selection"]
    by_id = {a["id"]: a for a in data["history"][data["cursor"]]}
    if not set(request["annotation_ids"]) <= set(by_id):
        raise ValueError("A selected source annotation no longer exists")
    selected = [copy.deepcopy(by_id[i]) for i in sorted(request["annotation_ids"])]
    for item in selected:
        if item["kind"] not in {"polygon", "rectangle"}:
            raise ValueError("Only closed source polygons and rectangles can form a reference")
        if item["z"] != selection["z"] or item["t"] != selection["t"]:
            raise ValueError("Source annotations must lie on the exact selected Z/T plane")
        points = tuple((p["x"], p["y"]) for p in item["points"])
        if not _simple_polygon(points):
            raise ValueError("Reference polygon edges must not cross")
        if any(
            not selection[axis] <= p[axis] <= selection[axis] + selection[size]
            for p in item["points"]
            for axis, size in (("x", "width"), ("y", "height"))
        ):
            raise ValueError(
                "Reference polygons must lie entirely within the comparison crop; "
                "clipping is not inferred"
            )
    return selected


def validate_reference_request(workbench, request, *, check=None):
    from .source_annotation_interchange import _current_data

    _reference_settings(request)
    if check:
        check()
    parent = workbench.project.result(request["result_id"], verify_scientific_arrays=False)
    if _binding(parent) != {k: request[k] for k in ("result_id", "revision_hash")}:
        raise ValueError("Annotation reference image/grid revision is stale")
    _parent(parent, None)
    source = _source_geometry(workbench, parent)
    _, data, revision = _current_data(workbench, source["id"], source["sha256"])
    if revision != request["source_annotations_revision"]:
        raise ValueError("Source annotations changed; reload before freezing a reference")
    selected = _selected_annotations(data, request, parent)
    resources = _resources(parent, None, request)
    snapshot_bytes = len(canonical_json(selected).encode()) * 16
    resources["overhead_bytes"] += snapshot_bytes
    resources["kernel_budget"] -= snapshot_bytes
    if resources["kernel_budget"] < max(1024**2, resources["minimum_kernel_bytes"]):
        raise ValueError("Annotation snapshot exceeds aggregate working-memory budget")
    return {
        "parent": parent,
        "source": source,
        "annotations": selected,
        "document": data,
        "source_planar_geometry": _planar_geometry(
            workbench, source, {**_resolved_selection(parent), "x": 0, "y": 0}
        ).to_dict(),
        "resource_estimate": resources,
    }


def reference_candidates(workbench, request, *, check=None):
    """Only supported shape IDs within the already-authorized exact crop/plane."""
    from .source_annotation_interchange import _current_data

    exact_keys(request, {"result_id", "revision_hash", "offset", "limit"}, "annotation candidates")
    _binding_value({k: request.get(k) for k in ("result_id", "revision_hash")})
    if check:
        check()
    parent = workbench.project.result(request["result_id"], verify_scientific_arrays=False)
    if _binding(parent) != {k: request[k] for k in ("result_id", "revision_hash")}:
        raise ValueError("Annotation candidate result revision is stale")
    _parent(parent, None)
    source = _source_geometry(workbench, parent)
    _, data, revision = _current_data(workbench, source["id"], source["sha256"])
    candidates = []
    for item in data["history"][data["cursor"]]:
        if check:
            check()
        try:
            _selected_annotations(data, {"annotation_ids": [item["id"]]}, parent)
        except ValueError:
            continue
        candidates.append(
            {
                "id": item["id"],
                "kind": item["kind"],
                "z": item["z"],
                "t": item["t"],
                "point_count": len(item["points"]),
            }
        )
    candidates.sort(key=lambda value: value["id"])
    offset = integer(request.get("offset", 0), "candidate offset", 0, len(candidates))
    limit = integer(request.get("limit", 100), "candidate limit", 1, 100)
    return {
        **_binding(parent),
        "source_annotations_revision": revision,
        "offset": offset,
        "total": len(candidates),
        "candidates": candidates[offset : offset + limit],
    }


def _rasterize(parent, selected, semantics, *, check=None):
    selection = parent["provenance"]["selection"]
    shape = tuple(parent["arrays"]["labels"]["shape"])
    labels = np.zeros(shape, dtype=np.uint32)
    for index, item in enumerate(selected, 1):
        if check:
            check()
        vertices = np.asarray(
            [
                (p["y"] - selection["y"] - 0.5, p["x"] - selection["x"] - 0.5)
                for p in item["points"]
            ],
            dtype=np.float64,
        )
        mask = polygon2mask(shape, vertices)
        if not mask.any():
            raise ValueError("A reference polygon contains no pixel centers")
        if semantics == "instances" and np.any(mask & (labels != 0)):
            raise ValueError("Instance reference polygons overlap on sampled pixels")
        labels[mask] = index if semantics == "instances" else 1
    return labels


def _software():
    from .models import ENGINE_VERSION
    from .working_result import _sha256_file_stable

    path = Path(sys.executable) if getattr(sys, "frozen", False) else Path(__file__)
    dispatcher = _sha256_file_stable(path, reject_symlink=True)[0]
    kernel = (
        dispatcher
        if getattr(sys, "frozen", False)
        else _sha256_file_stable(path.with_name("annotation_evaluation.py"), reject_symlink=True)[0]
    )
    return {"engine": ENGINE_VERSION, "kernel_sha256": kernel, "dispatcher_sha256": dispatcher}


def _check_job(workbench, request, source_id, job_id, operation, publication_guard):
    if publication_guard:
        publication_guard()
    if job_id is not None:
        job = workbench.project.job(job_id)
        normalized = {"source_id": source_id, "task_request": request}
        if (
            job["state"] != "running"
            or job["cancel_requested"]
            or job["operation"] != operation
            or job["request"] != normalized
            or job["request_hash"] != _hash({"operation": operation, "request": normalized})
        ):
            raise ValueError("Annotation publication requires its exact running native job")


def _provenance(parent, request, runtime):
    p = parent["provenance"]
    provenance = {
        k: copy.deepcopy(p[k]) for k in ("geometry", "channel_metadata") if k in p
    }
    provenance["selection"] = copy.deepcopy(_resolved_selection(parent))
    provenance.update(
        parent_result=_binding(parent),
        accepted_request=copy.deepcopy(request),
        runtime=runtime,
        working_bytes=request["working_bytes"],
        measurement_channels=[],
        measurements=[],
        measurement_basis=(
            "Exact saved label-grid annotation agreement; no intensity or biological interpretation"
        ),
        scientific_validation="unvalidated-technical-annotation-agreement",
    )
    return provenance


def _draft(parent, kind, provenance, descriptors):
    draft = {
        **parent,
        "id": "0" * 32,
        "kind": kind,
        "parent_id": parent["id"],
        "provenance": provenance,
        "arrays": descriptors,
    }
    draft.pop("revision_hash", None)
    canonical_json(draft)
    return draft


def execute_annotation_evaluation(workbench, request, *, job_id=None, publication_guard=None):
    from .workbench import result_summary, runtime_record

    request = copy.deepcopy(request)
    accepted = validate_request(workbench, request, check=publication_guard)
    parent, reference = accepted["parent"], accepted["reference"]
    software, runtime = _software(), runtime_record()

    def controls():
        _check_job(
            workbench,
            request,
            parent["source_id"],
            job_id,
            "annotation_evaluation_run",
            publication_guard,
        )

    def guard():
        controls()
        if _software() != software or runtime_record() != runtime:
            raise ValueError("Annotation method/runtime changed before publication")
        for record in (parent, reference):
            current = workbench.project.result(record["id"], verify_scientific_arrays=False)
            if not _same(current, record):
                raise ValueError("Annotation input changed before publication")
            workbench.project.validate_result_arrays(
                record, check=controls, working_bytes=request["working_bytes"]
            )
            for name in ("image", "labels"):
                workbench.project.verify_array(record["arrays"][name])
        for source in accepted["sources"].values():
            if not _same(workbench.project.source(source["id"], verify=True), source):
                raise ValueError("Annotation source changed before publication")

    guard()
    arrays = {
        "image": workbench.project.load_array(parent["arrays"]["image"]),
        "labels": workbench.project.load_array(parent["arrays"]["labels"]),
        "reference_labels": workbench.project.load_array(reference["arrays"]["labels"]),
    }
    metrics = compare_labels(
        arrays["reference_labels"],
        arrays["labels"],
        semantics=request["semantics"],
        iou_thresholds=request["iou_thresholds"],
        working_bytes=accepted["resource_estimate"]["kernel_budget"],
        check=controls,
    )
    cross_channel = bool(accepted.get("cross_channel", False))
    inputs_doc = {}
    for role, r in (("prediction", parent), ("reference", reference)):
        entry = {**_binding(r), "labels_sha256": r["arrays"]["labels"]["sha256"]}
        if cross_channel:
            entry["channel"] = _channel_identity(r, _resolved_selection(r)["c"])
        inputs_doc[role] = entry
    record = {
        "schema": SCHEMA,
        "kernel_schema": KERNEL_SCHEMA,
        "rules": RULES,
        "semantics": request["semantics"],
        "reference_declaration": request["reference_declaration"],
        "inputs": inputs_doc,
        "metrics": metrics,
        "resource_estimate": accepted["resource_estimate"],
        "software": software,
    }
    if cross_channel:
        record["cross_channel"] = True
        record["alignment_note"] = CROSS_CHANNEL_ALIGNMENT_NOTE
    provenance = _provenance(parent, request, runtime)
    provenance.update(annotation_evaluation=record, reference_result=_binding(reference))
    if job_id:
        provenance["job_id"] = job_id
    descriptors = {
        "image": parent["arrays"]["image"],
        "labels": parent["arrays"]["labels"],
        "reference_labels": reference["arrays"]["labels"],
    }
    draft = _draft(parent, KIND, provenance, descriptors)
    validate_parents(draft, {r["id"]: r for r in (parent, reference)})
    guard()
    result = workbench.project.save_result(
        source_id=parent["source_id"],
        kind=KIND,
        arrays=arrays,
        provenance=provenance,
        parent_id=parent["id"],
        job_id=job_id,
        publication_guard=guard,
    )
    return {"result": result_summary(result), "annotation_evaluation": _summary(record)}


def execute_annotation_reference(workbench, request, *, job_id=None, publication_guard=None):
    from .source_annotation_interchange import _current_data
    from .workbench import result_summary, runtime_record

    request = copy.deepcopy(request)
    accepted = validate_reference_request(workbench, request, check=publication_guard)
    parent, source = accepted["parent"], accepted["source"]
    software, runtime = _software(), runtime_record()

    def controls():
        _check_job(
            workbench, request, source["id"], job_id, "annotation_reference_run", publication_guard
        )

    def guard():
        controls()
        if _software() != software or runtime_record() != runtime:
            raise ValueError("Annotation-reference method/runtime changed before publication")
        if not _same(
            workbench.project.result(parent["id"], verify_scientific_arrays=False), parent
        ):
            raise ValueError("Annotation-reference parent changed before publication")
        current_source, data, revision = _current_data(workbench, source["id"], source["sha256"])
        if (
            not _same(current_source, source)
            or revision != request["source_annotations_revision"]
            or not _same(data, accepted["document"])
        ):
            raise ValueError("Source annotations changed before reference publication")
        workbench.project.validate_result_arrays(
            parent, check=controls, working_bytes=request["working_bytes"]
        )
        workbench.project.verify_array(parent["arrays"]["image"])

    guard()
    labels = _rasterize(parent, accepted["annotations"], request["semantics"], check=controls)
    image = workbench.project.load_array(parent["arrays"]["image"])
    # Compute the NPY descriptor without staging; save_result owns atomic publication.
    descriptor = _array_descriptor(labels, controls)
    record = {
        "schema": REFERENCE_SCHEMA,
        "rules": REFERENCE_RULES,
        "semantics": request["semantics"],
        "source_annotations_revision": request["source_annotations_revision"],
        "coordinate_space": "level0-pixel-edges",
        "annotation_snapshot": accepted["annotations"],
        "source_geometry": copy.deepcopy(accepted["document"]["geometry"]),
        "source_planar_geometry": copy.deepcopy(accepted["source_planar_geometry"]),
        "source_dimensions": copy.deepcopy(accepted["document"]["dimensions"]),
        "snapshot_sha256": _hash(accepted["annotations"]),
        "coverage_declaration": request["coverage_declaration"],
        "labels_sha256": descriptor["sha256"],
        "software": software,
    }
    provenance = _provenance(parent, request, runtime)
    provenance["annotation_reference"] = record
    if job_id:
        provenance["job_id"] = job_id
    draft = _draft(
        parent,
        REFERENCE_KIND,
        provenance,
        {"image": parent["arrays"]["image"], "labels": descriptor},
    )
    validate_parents(draft, {parent["id"]: parent})
    guard()
    result = workbench.project.save_result(
        source_id=source["id"],
        kind=REFERENCE_KIND,
        arrays={"image": image, "labels": labels},
        provenance=provenance,
        parent_id=parent["id"],
        job_id=job_id,
        publication_guard=guard,
    )
    return {"result": result_summary(result), **public_summary(result)}


def _software_record(value):
    _exact(value, {"engine", "kernel_sha256", "dispatcher_sha256"}, "annotation software")
    checked_text(value["engine"], "Annotation engine identity", 64)
    for key in ("kernel_sha256", "dispatcher_sha256"):
        _sha(value[key])


def validate_record(result):
    """Pure metadata proof, including pre-hash drafts. Array endpoints are checked separately."""
    p = result.get("provenance", {})
    if result.get("kind") not in {KIND, REFERENCE_KIND} and not {
        "annotation_evaluation",
        "annotation_reference",
    } & set(p):
        return
    is_reference = result.get("kind") == REFERENCE_KIND
    _base(result, hashed=False, derivative=not is_reference)
    if is_reference:
        if set(result["arrays"]) != {"image", "labels"}:
            raise ValueError("Frozen annotation reference requires exactly its image and labels")
        _reference_settings(p.get("accepted_request"))
        r = p.get("annotation_reference")
        _exact(
            r,
            {
                "schema",
                "rules",
                "semantics",
                "source_annotations_revision",
                "coordinate_space",
                "annotation_snapshot",
                "snapshot_sha256",
                "source_geometry",
                "source_planar_geometry",
                "source_dimensions",
                "coverage_declaration",
                "labels_sha256",
                "software",
            },
            "frozen annotation reference",
        )
        if (
            "annotation_evaluation" in p
            or r["schema"] != REFERENCE_SCHEMA
            or r["rules"] != REFERENCE_RULES
        ):
            raise ValueError("Frozen annotation-reference method disagrees")
        request = p["accepted_request"]
        if (
            r["semantics"] != request["semantics"]
            or r["source_annotations_revision"] != request["source_annotations_revision"]
            or r["coverage_declaration"] != request["coverage_declaration"]
        ):
            raise ValueError("Frozen annotation-reference request disagrees")
        snapshot = r["annotation_snapshot"]
        if not isinstance(snapshot, list) or len(snapshot) != len(request["annotation_ids"]):
            raise ValueError("Frozen annotation snapshot is missing")
        if (
            r["coordinate_space"] != "level0-pixel-edges"
            or r["snapshot_sha256"] != _hash(snapshot)
            or r["labels_sha256"] != result["arrays"]["labels"]["sha256"]
        ):
            raise ValueError("Frozen annotation-reference identity disagrees")
        # Reuse the raw annotation schema to verify exact geometry and measurements
        # without looking up mutable current history or opening the original image.
        from .source_annotations import SCHEMA as SOURCE_SCHEMA
        from .source_annotations import validate_annotation_data

        data = {
            "schema": SOURCE_SCHEMA,
            "source_id": result["source_id"],
            "source_sha256": result["source_sha256"],
            "coordinate_space": "level0-pixel-edges",
            "geometry": r["source_geometry"],
            "dimensions": r["source_dimensions"],
            "history": [snapshot],
            "cursor": 0,
        }
        validate_annotation_data(
            data, {"id": result["source_id"], "sha256": result["source_sha256"]}
        )
        from .workbench import geometry_from_dict

        # Raw annotation history uses its original source-global 2D/3D frame.
        # A planar source reader can intentionally omit uncalibrated Z translation;
        # preserve that separate exact plane receipt rather than guessing from ZYX.
        source_geometry = geometry_from_dict(r["source_planar_geometry"])
        if source_geometry.axes != "YX":
            raise ValueError("Frozen annotation planar receipt must retain YX axes")
        selection = p["selection"]
        matrix = np.array(source_geometry.affine)
        matrix[:3, 3] += sum(matrix[:3, i] * selection[axis] for i, axis in enumerate(("x", "y")))
        expected_geometry = Geometry(
            "YX", tuple(map(tuple, matrix)), source_geometry.unit, source_geometry.frame
        )
        if not _same(expected_geometry.to_dict(), p["geometry"]):
            raise ValueError("Frozen source annotation geometry differs from the selected grid")
        if [a["id"] for a in snapshot] != sorted(request["annotation_ids"]):
            raise ValueError("Frozen annotation IDs disagree with the accepted selection")
        _selected_annotations(data, request, result)
    else:
        if result.get("kind") != KIND or "annotation_reference" in p:
            raise ValueError("Annotation-agreement kind disagrees with provenance")
        validate_settings(p.get("accepted_request"))
        r = p.get("annotation_evaluation")
        is_cross = isinstance(r, dict) and r.get("cross_channel") is True
        expected_eval_keys = {
            "schema",
            "kernel_schema",
            "rules",
            "semantics",
            "reference_declaration",
            "inputs",
            "metrics",
            "resource_estimate",
            "software",
        }
        if is_cross:
            expected_eval_keys |= {"cross_channel", "alignment_note"}
        _exact(r, expected_eval_keys, "annotation agreement")
        request = p["accepted_request"]
        if is_cross and (
            request.get("allow_cross_channel") is not True
            or r["alignment_note"] != CROSS_CHANNEL_ALIGNMENT_NOTE
        ):
            raise ValueError("Cross-channel annotation agreement requires explicit opt-in")
        if (
            r["schema"] != SCHEMA
            or r["kernel_schema"] != KERNEL_SCHEMA
            or r["rules"] != RULES
            or r["semantics"] != request["semantics"]
            or r["reference_declaration"] != request["reference_declaration"]
        ):
            raise ValueError("Persisted annotation agreement method disagrees")
        _exact(r["inputs"], {"prediction", "reference"}, "annotation inputs")
        input_keys = {"result_id", "revision_hash", "labels_sha256"} | (
            {"channel"} if is_cross else set()
        )
        for role, array in (("prediction", "labels"), ("reference", "reference_labels")):
            value = r["inputs"][role]
            _exact(value, input_keys, "annotation retained input")
            _binding_value({k: value[k] for k in ("result_id", "revision_hash")})
            if is_cross:
                channel = value["channel"]
                _exact(channel, {"index", "name"}, "annotation input channel")
                integer(channel["index"], "annotation channel index", 0, 2**31 - 1)
                checked_text(channel["name"], "annotation channel name", 256)
            binding = (
                request["reference"]
                if role == "reference"
                else {k: request[k] for k in ("result_id", "revision_hash")}
            )
            if (
                any(value[k] != binding[k] for k in binding)
                or value["labels_sha256"] != result["arrays"][array]["sha256"]
            ):
                raise ValueError("Retained annotation arrays differ from the exact input revision")
        if is_cross:
            pred_c = r["inputs"]["prediction"]["channel"]["index"]
            ref_c = r["inputs"]["reference"]["channel"]["index"]
            if pred_c == ref_c or pred_c != _resolved_selection(result)["c"]:
                raise ValueError("Cross-channel annotation agreement channels are inconsistent")
        if p.get("reference_result") != request["reference"]:
            raise ValueError("Annotation reference dependency disagrees")
        metrics = r["metrics"]
        _exact(
            metrics, {"schema", "semantics", "region", "instances"}, "annotation agreement metrics"
        )
        if metrics["schema"] != KERNEL_SCHEMA or metrics["semantics"] != request["semantics"]:
            raise ValueError("Annotation metric semantics disagree")
        if (metrics["instances"] is None) != (request["semantics"] == "foreground-region"):
            raise ValueError("Annotation instance/region interpretation disagrees")
        if (
            metrics["instances"] is not None
            and [s["iou_threshold"] for s in metrics["instances"]["scores"]]
            != request["iou_thresholds"]
        ):
            raise ValueError("Annotation metric thresholds disagree")
        _exact(
            r["resource_estimate"],
            {"overhead_bytes", "kernel_budget", "minimum_kernel_bytes"},
            "annotation resources",
        )
        for key, value in r["resource_estimate"].items():
            integer(value, f"annotation {key}", 1, request["working_bytes"])
        if (
            r["resource_estimate"]["kernel_budget"] + r["resource_estimate"]["overhead_bytes"]
            != request["working_bytes"]
        ):
            raise ValueError("Annotation aggregate memory declaration disagrees")
    _software_record(r["software"])
    if (
        not isinstance(p.get("runtime"), dict)
        or not p["runtime"]
        or p["runtime"].get("engine") != r["software"]["engine"]
    ):
        raise ValueError("Annotation software/runtime identity disagrees")
    binding = {k: p["accepted_request"][k] for k in ("result_id", "revision_hash")}
    if (
        p.get("parent_result") != binding
        or result.get("parent_id") != binding["result_id"]
        or result["id"] == binding["result_id"]
    ):
        raise ValueError("Annotation exact parent binding disagrees")


def validate_parents(result, results):
    validate_record(result)
    p, request = result["provenance"], result["provenance"]["accepted_request"]
    parent = results.get(request["result_id"])
    if parent is None or _binding(parent) != p["parent_result"]:
        raise ValueError("Annotation exact parent is missing or stale")
    _parent(parent, None if result["kind"] == REFERENCE_KIND else request["semantics"])
    if (
        any(result[k] != parent[k] for k in ("source_id", "source_sha256"))
        or not _same(_resolved_selection(result), _resolved_selection(parent))
        or not _same(p["geometry"], parent["provenance"]["geometry"])
        or result["arrays"]["image"] != parent["arrays"]["image"]
    ):
        raise ValueError("Annotation source/image/grid differs from its exact parent")
    if result["kind"] == KIND:
        reference = results.get(request["reference"]["result_id"])
        if reference is None or _binding(reference) != request["reference"]:
            raise ValueError("Annotation exact reference is missing or stale")
        _parent(reference, request["semantics"])
        cross_channel = _aligned(
            parent, reference, allow_cross_channel=bool(request.get("allow_cross_channel", False))
        )
        eval_doc = p["annotation_evaluation"]
        if bool(eval_doc.get("cross_channel", False)) != cross_channel:
            raise ValueError("Annotation cross-channel state disagrees with its parents")
        if cross_channel:
            for role, rec in (("prediction", parent), ("reference", reference)):
                if not _same(
                    eval_doc["inputs"][role]["channel"],
                    _channel_identity(rec, _resolved_selection(rec)["c"]),
                ):
                    raise ValueError("Annotation channel identity disagrees with parent metadata")
        if (
            result["arrays"]["labels"] != parent["arrays"]["labels"]
            or result["arrays"]["reference_labels"] != reference["arrays"]["labels"]
        ):
            raise ValueError("Annotation retained labels differ from their exact input snapshots")
        if not _same(
            _resources(parent, reference, request), p["annotation_evaluation"]["resource_estimate"]
        ):
            raise ValueError("Annotation aggregate resources disagree with input snapshots")


def project_parents(project, result, *, check=None):
    """Direct/hash-checked parent reads prevent recursive forged-derivative cycles."""
    validate_record(result)
    p = result["provenance"]
    bindings = [p["parent_result"]]
    if result["kind"] == KIND:
        bindings.append(p["reference_result"])
    results = {}
    metadata = 0
    for binding in bindings:
        if check:
            check()
        with project.connection() as connection:
            row = connection.execute(
                "SELECT record FROM results WHERE id=?", (binding["result_id"],)
            ).fetchone()
        if row is None:
            raise ValueError("Annotation exact input snapshot is missing")
        metadata += len(row[0].encode()) * 16
        if metadata > p["accepted_request"]["working_bytes"]:
            raise ValueError("Annotation input metadata exceeds its working-memory allowance")
        record = parse_json(row[0])
        _base(record)
        results[record["id"]] = record
    validate_parents(result, results)
    return results


class _ArrayDigest:
    def __init__(self, check=None):
        self.digest, self.size, self.check = hashlib.sha256(), 0, check

    def write(self, data):
        if self.check:
            self.check()
        value = memoryview(data).cast("B")
        self.digest.update(value)
        self.size += value.nbytes
        return value.nbytes

    def tell(self):
        return self.size

    def flush(self):
        pass


def _array_descriptor(array, check=None):
    digest = _ArrayDigest(check)
    np.save(digest, array, allow_pickle=False)
    return {
        "sha256": digest.digest.hexdigest(),
        "bytes": digest.size,
        "dtype": str(array.dtype),
        "shape": list(array.shape),
    }


def _replay_budget(result, working_bytes):
    budget = result["provenance"]["accepted_request"]["working_bytes"]
    if working_bytes is None:
        return budget
    return min(
        budget, integer(working_bytes, "annotation replay budget", 1024**2, MAX_WORKING_BYTES)
    )


def _dense_replay_candidate(result):
    # Only immutable, revision-checked instance results can use the historical solver.
    # Frozen v1 workers recorded the executable for both hashes, so those hashes alone
    # cannot identify the solver. Always require an exact full replay below.
    record = result["provenance"]["annotation_evaluation"]
    if not result.get("revision_hash") or record["semantics"] != "instances":
        return False
    software = record["software"]
    kernel = software["kernel_sha256"]
    return kernel in _DENSE_KERNEL_DIGESTS or (
        kernel == software["dispatcher_sha256"] and kernel != _software()["kernel_sha256"]
    )


def _validate_metrics(result, arrays, kernel_budget, check):
    request = result["provenance"]["accepted_request"]
    record = result["provenance"]["annotation_evaluation"]
    labels = arrays["reference_labels"], arrays["labels"]
    settings = {
        "semantics": request["semantics"],
        "iou_thresholds": request["iou_thresholds"],
        "check": check,
    }
    mismatch = "Annotation agreement endpoints disagree with retained label arrays"
    try:
        measured = compare_labels(*labels, **settings, working_bytes=kernel_budget)
    except SparseOverlapLimitError:
        if not _dense_replay_candidate(result):
            raise
        reason = "the sparse overlap graph exceeded a limit"
    else:
        if _same(measured, record["metrics"]):
            return
        if not _dense_replay_candidate(result):
            raise ValueError(mismatch)
        del measured
        reason = "the sparse assignment differed"

    # Release any sparse exception frames before allocating the historical matrix.
    replay = compare_labels_dense_legacy(
        *labels,
        **settings,
        working_bytes=min(kernel_budget, record["resource_estimate"]["kernel_budget"]),
    )
    if not _same(replay, record["metrics"]):
        raise ValueError(mismatch)
    warnings.warn(
        f"Verified saved agreement by exact legacy dense replay because {reason}. "
        "The saved metrics and revision are unchanged.",
        RuntimeWarning,
        stacklevel=3,
    )


def validate_arrays(result, arrays, parents=None, *, check=None, working_bytes=None):
    """Verify exact NPY identities and recompute endpoints, also before portable restore."""
    validate_record(result)
    if parents is not None:
        validate_parents(result, parents)
    if set(arrays) != set(result["arrays"]):
        raise ValueError("Annotation retained arrays are incomplete")
    request = result["provenance"]["accepted_request"]
    budget = _replay_budget(result, working_bytes)
    overhead = 2 * sum(d["bytes"] for d in result["arrays"].values()) + 16 * len(
        canonical_json(result).encode()
    )
    kernel_budget = budget - overhead
    if kernel_budget < max(
        1024**2,
        estimated_working_bytes(
            math.prod(result["arrays"]["labels"]["shape"]),
            thresholds=len(request.get("iou_thresholds", [])),
        ),
    ):
        raise ValueError("Annotation replay exceeds aggregate working-memory budget before decode")
    for name, descriptor in result["arrays"].items():
        if check:
            check()
        array = arrays[name]
        if (
            not isinstance(array, np.ndarray)
            or not np.isfinite(array).all()
            or not _same(_array_descriptor(array, check), descriptor)
        ):
            raise ValueError("Annotation retained array hash/shape/dtype disagrees")
    if result["kind"] == REFERENCE_KIND:
        record = result["provenance"]["annotation_reference"]
        expected = _rasterize(
            result, record["annotation_snapshot"], request["semantics"], check=check
        )
        if not np.array_equal(expected, arrays["labels"]):
            raise ValueError("Frozen annotation-reference labels disagree with the saved polygons")
    else:
        _validate_metrics(result, arrays, kernel_budget, check)
    if check:
        check()


def _agreement_replay_key(result, budget):
    rev = result.get("revision_hash")
    if not rev:
        return None
    return (
        result["id"],
        rev,
        budget,
        tuple(
            (name, d["sha256"], d["bytes"], tuple(d["shape"]), d["dtype"])
            for name, d in sorted(result["arrays"].items())
        ),
    )


def _validated_project_arrays(
    project, result, *, arrays=None, check=None, working_bytes=None, need_arrays=None
):
    validate_record(result)
    parents = project_parents(project, result, check=check)
    budget = _replay_budget(result, working_bytes)
    # Bound before retained-array decoding, including report/metadata copies.
    if (
        2 * sum(d["bytes"] for d in result["arrays"].values())
        + 16 * len(canonical_json(result).encode())
        + max(
            1024**2,
            estimated_working_bytes(
                math.prod(result["arrays"]["labels"]["shape"]),
                thresholds=len(result["provenance"]["accepted_request"].get("iou_thresholds", [])),
            ),
        )
        > budget
    ):
        raise ValueError("Annotation replay exceeds aggregate working-memory budget before decode")
    proven = getattr(project, "_verified_agreement_replays", None)
    replay_key = _agreement_replay_key(result, budget)
    if (
        arrays is None
        and need_arrays is not None
        and replay_key is not None
        and proven
        and replay_key in proven
    ):
        # Cryptographically verify every disk artifact on every query (catches even a
        # same-mtime-tick 1-byte tamper) while avoiding redundant compare_labels() replays
        # and unused image.npy decoding.
        loaded = {}
        for name, descriptor in result["arrays"].items():
            if check:
                check()
            if name in need_arrays:
                loaded[name] = project.load_array(descriptor)
            else:
                project.verify_array(descriptor)
        return loaded, parents
    if arrays is None:
        arrays = {}
        for name, descriptor in result["arrays"].items():
            if check:
                check()
            arrays[name] = project.load_array(descriptor)
    validate_arrays(result, arrays, check=check, working_bytes=budget)
    if result["kind"] == KIND and replay_key is not None:
        existing = tuple(proven or ())
        if replay_key not in existing:
            project._verified_agreement_replays = (*existing[-31:], replay_key)
    return arrays, parents


def validate_project_arrays(project, result, *, arrays=None, check=None, working_bytes=None):
    _validated_project_arrays(
        project, result, arrays=arrays, check=check, working_bytes=working_bytes
    )


def _locate_label(result, array, role, label):
    ys, xs = np.nonzero(array == np.uint32(label))
    if not len(ys):
        raise ValueError("The selected object label does not belong to this agreement revision")
    centroid_y = float(ys.mean())
    centroid_x = float(xs.mean())
    distances = np.square(ys.astype(np.float64) - centroid_y) + np.square(
        xs.astype(np.float64) - centroid_x
    )
    best = int(np.argmin(distances))
    point_index = [int(ys[best]), int(xs[best])]
    bbox_start = [int(ys.min()), int(xs.min())]
    bbox_stop_exclusive = [int(ys.max()) + 1, int(xs.max()) + 1]
    selection = result["provenance"]["selection"]
    geometry = _geometry(result["provenance"]["geometry"])
    world = geometry.world(np.array([point_index], dtype=np.float64))[0].tolist()
    return {
        **_binding(result),
        "table": "locate",
        "role": role,
        "target": copy.deepcopy(result["provenance"]["annotation_evaluation"]["inputs"][role]),
        "label": label,
        "point_index": point_index,
        "centroid_index": [centroid_y, centroid_x],
        "bbox_start": bbox_start,
        "bbox_stop_exclusive": bbox_stop_exclusive,
        "pixel_count": int(len(ys)),
        "source_point_xy": [selection["x"] + point_index[1], selection["y"] + point_index[0]],
        "source_centroid_xy": [selection["x"] + centroid_x, selection["y"] + centroid_y],
        "world_point_xyz": [float(v) for v in world],
        "distance_unit": geometry.unit,
        "selection": copy.deepcopy(selection),
        "geometry": copy.deepcopy(result["provenance"]["geometry"]),
    }


def _changed_pixels(match):
    # Pairwise symmetric difference. Adjacent pairs can share a reassigned pixel.
    return match["union_pixels"] - match["intersection_pixels"]


def _pair_detail(arrays, scores, request):
    """Native-grid membership for a single saved match. Never sample the source."""
    index = integer(request.get("threshold_index"), "threshold index", 0, len(scores) - 1)
    other = integer(request.get("paired_label"), "paired label", 1, 0xFFFFFFFF)
    role, label = request["role"], request["label"]
    prediction, reference = (label, other) if role == "prediction" else (other, label)
    score = scores[index]
    match = next(
        (
            row
            for row in score["matches"]
            if row["prediction_label"] == prediction and row["reference_label"] == reference
        ),
        None,
    )
    if match is None:
        raise ValueError("Choose a matched pair from this exact agreement and threshold")
    # Bit 0 always denotes prediction, even when viewing the reference overlay.
    membership = (arrays["labels"] == prediction).astype(np.uint8)
    membership[arrays["reference_labels"] == reference] |= 2
    ys = np.flatnonzero(membership.any(axis=1))
    xs = np.flatnonzero(membership.any(axis=0))
    y, x = int(ys[0]), int(xs[0])
    height, width = int(ys[-1]) + 1 - y, int(xs[-1]) + 1 - x
    # Never thin a boundary or clip a disconnected component to fit the preview.
    pixels = None
    if max(height, width) <= 256:
        crop = membership[y : y + height, x : x + width]
        pixels = (crop + ord("0")).tobytes().decode("ascii")
    return {
        **match,
        "iou_threshold": score["iou_threshold"],
        "bbox_start": [y, x],
        "shape": [height, width],
        "membership": pixels,
    }


def _summary(record):
    value = copy.deepcopy(record)
    metrics = value.get("metrics", {})
    if metrics.get("instances") is not None:
        for score in metrics["instances"]["scores"]:
            score["changed_matches_count"] = sum(
                _changed_pixels(row) > 0 for row in score["matches"]
            )
            for name in ("matches", "unmatched_reference", "unmatched_prediction"):
                score[name + "_count"] = len(score.pop(name))
    return value


def public_summary(result):
    """Bounded basic-listing payload: no polygon vertices or full match tables."""
    p = result.get("provenance", {})
    if result.get("kind") == KIND and "annotation_evaluation" in p:
        return {"annotation_evaluation": _summary(p["annotation_evaluation"])}
    if result.get("kind") == REFERENCE_KIND and "annotation_reference" in p:
        value = p["annotation_reference"]
        return {
            "annotation_reference": {
                k: copy.deepcopy(value[k])
                for k in (
                    "schema",
                    "semantics",
                    "source_annotations_revision",
                    "snapshot_sha256",
                    "coverage_declaration",
                    "labels_sha256",
                )
            }
            | {"annotation_count": len(value["annotation_snapshot"])}
        }
    return {}


RANK_MODES = {"differing_pixels", "abs_mean_delta", "abs_sum_delta", "abs_area_delta"}


def _raw_measured_channel_map(record: dict) -> dict[int, dict]:
    """Return verified raw scalar measurement channels indexed by exact source channel index."""
    p = record.get("provenance", {})
    basis = p.get("measurement_basis")
    if (
        not isinstance(basis, str)
        or not basis.startswith("raw")
        or set(p) & {"derived_measurement_arrays", "stain_separation", "input_transform"}
    ):
        return {}
    meta = measurement_channel_metadata(p)
    if not isinstance(meta, dict):
        return {}
    rows = p.get("measurements")
    if not isinstance(rows, list):
        return {}
    keys_seen: set[str] = set()
    for row in rows:
        if isinstance(row, dict) and isinstance(row.get("intensity"), dict):
            keys_seen.update(k for k in row["intensity"] if isinstance(k, str))
    resolved: dict[int, dict] = {}
    for key in sorted(keys_seen):
        try:
            info = resolve_measured_channel_key(p, key, meta)
        except ValueError:
            continue
        idx = info["index"]
        if idx not in resolved:
            resolved[idx] = {"index": idx, "name": info["name"], "key": key}
    return resolved


def _shared_raw_channels(reference: dict, prediction: dict) -> tuple[list[dict], str | None]:
    """Find verified shared raw scalar measurement channels across exact parent revisions."""
    ref_p, pred_p = reference["provenance"], prediction["provenance"]
    ref_map = _raw_measured_channel_map(reference)
    pred_map = _raw_measured_channel_map(prediction)
    if not ref_map or not pred_map:
        return [], "missing-raw-measurements"
    ref_meta, pred_meta = measurement_channel_metadata(ref_p), measurement_channel_metadata(pred_p)
    shared = []
    for idx in sorted(set(ref_map) & set(pred_map)):
        if not _channel_meta_epoch_compatible(ref_meta, pred_meta, idx, idx):
            continue
        shared.append(
            {
                "index": idx,
                "name": ref_map[idx]["name"],
                "reference_key": ref_map[idx]["key"],
                "prediction_key": pred_map[idx]["key"],
                "intensity_unit": "source-intensity",
            }
        )
    if not shared:
        return [], "no-compatible-shared-raw-channel"
    return shared, None


def _index_verified_rows(record: dict) -> dict[int, dict]:
    """Index full verified parent measurement rows by exact uint32 label ID (never row position)."""
    rows = record.get("provenance", {}).get("measurements")
    if not isinstance(rows, list):
        return {}
    by_label: dict[int, dict] = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        label = row.get("label")
        if type(label) is not int or not 1 <= label <= 0xFFFFFFFF:
            raise ValueError("Parent measurement row contains an invalid object label")
        if label in by_label:
            raise ValueError("Parent measurements contain duplicate object label IDs")
        by_label[label] = row
    return by_label


def _extract_intensity_metric(
    row: dict | None, channel_key: str | None, stat: str
) -> tuple[float | None, str]:
    """Distinguish finite 0.0 ('value') vs explicit None ('null') vs absent ('missing')."""
    if row is None or channel_key is None:
        return None, "missing"
    intensity = row.get("intensity")
    if not isinstance(intensity, dict) or channel_key not in intensity:
        return None, "missing"
    ch = intensity[channel_key]
    if ch is None:
        return None, "null"
    if not isinstance(ch, dict) or stat not in ch:
        return None, "missing"
    val = ch[stat]
    if val is None:
        return None, "null"
    if type(val) in (int, float) and math.isfinite(val):
        return float(val), "value"
    raise ValueError(f"Non-finite parent measurement value for {stat}")


def _extract_area_metric(row: dict | None) -> tuple[float | None, str | None, str]:
    if row is None or "measure" not in row:
        return None, None, "missing"
    val = row["measure"]
    unit = row.get("measure_unit")
    if val is None:
        return None, unit if isinstance(unit, str) else None, "null"
    if type(val) in (int, float) and math.isfinite(val) and isinstance(unit, str) and unit:
        return float(val), unit, "value"
    return None, None, "missing"


def _resolve_channel_choice(shared: list[dict], requested_index, unavailable_reason: str | None):
    if requested_index is not None:
        idx = integer(requested_index, "channel_index", 0, 255)
        match = next((c for c in shared if c["index"] == idx), None)
        if match is None:
            raise ValueError("Requested channel_index is not a compatible shared raw channel")
        return match, None
    if len(shared) == 1:
        return shared[0], None
    if len(shared) > 1:
        return None, "select-shared-channel"
    return None, unavailable_reason or "no-compatible-shared-raw-channel"


def _paired_measurement_fields(
    ref_row: dict | None,
    pred_row: dict | None,
    channel: dict | None,
    unavailable_reason: str | None,
) -> dict:
    ref_key = channel["reference_key"] if channel else None
    pred_key = channel["prediction_key"] if channel else None
    r_mean, r_mean_st = _extract_intensity_metric(ref_row, ref_key, "mean")
    p_mean, p_mean_st = _extract_intensity_metric(pred_row, pred_key, "mean")
    r_sum, r_sum_st = _extract_intensity_metric(ref_row, ref_key, "sum")
    p_sum, p_sum_st = _extract_intensity_metric(pred_row, pred_key, "sum")
    r_area, r_unit, r_area_st = _extract_area_metric(ref_row)
    p_area, p_unit, p_area_st = _extract_area_metric(pred_row)
    undefined: dict[str, str] = {}
    if channel is None:
        reason = unavailable_reason or "no-compatible-shared-raw-channel"
        undefined["mean"] = reason
        undefined["sum"] = reason
        d_mean = None
        d_sum = None
    else:
        if r_mean_st == "value" and p_mean_st == "value":
            d_mean = p_mean - r_mean
        else:
            d_mean = None
            undefined["mean"] = f"reference:{r_mean_st},prediction:{p_mean_st}"
        if r_sum_st == "value" and p_sum_st == "value":
            d_sum = p_sum - r_sum
        else:
            d_sum = None
            undefined["sum"] = f"reference:{r_sum_st},prediction:{p_sum_st}"
    area_unit = None
    if r_area_st == "value" and p_area_st == "value":
        if r_unit == p_unit:
            d_area = p_area - r_area
            area_unit = r_unit
        else:
            d_area = None
            undefined["area"] = "incompatible-area-unit"
    else:
        d_area = None
        area_unit = r_unit if r_unit == p_unit else (r_unit or p_unit)
        undefined["area"] = f"reference:{r_area_st},prediction:{p_area_st}"
    return {
        "reference_mean": r_mean,
        "prediction_mean": p_mean,
        "delta_mean": d_mean,
        "reference_sum": r_sum,
        "prediction_sum": p_sum,
        "delta_sum": d_sum,
        "reference_area": r_area,
        "prediction_area": p_area,
        "delta_area": d_area,
        "intensity_unit": "source-intensity" if channel else None,
        "area_unit": area_unit,
        "reference_area_unit": r_unit,
        "prediction_area_unit": p_unit,
        "statuses": {
            "reference_mean": r_mean_st,
            "prediction_mean": p_mean_st,
            "reference_sum": r_sum_st,
            "prediction_sum": p_sum_st,
            "reference_area": r_area_st,
            "prediction_area": p_area_st,
        },
        "undefined_reasons": undefined,
    }


def _enrich_topology_with_signal(
    topology: dict,
    ref_rows: dict[int, dict],
    pred_rows: dict[int, dict],
    channel: dict | None,
    unavailable_reason: str | None,
) -> dict:
    """Attach signal and area impact to every threshold-independent topology category."""
    ref_key = channel["reference_key"] if channel else None
    pred_key = channel["prediction_key"] if channel else None

    def _side_totals(labels: list[int], rows_map: dict[int, dict], key: str | None):
        if not labels:
            return 0.0, True, 0.0, None, True
        sums: list[float] = []
        areas: list[float] = []
        unit: str | None = None
        sum_ok = key is not None
        area_ok = True
        for lbl in labels:
            row = rows_map.get(lbl)
            sv, sst = _extract_intensity_metric(row, key, "sum")
            if sst == "value" and sv is not None:
                sums.append(sv)
            else:
                sum_ok = False
            av, au, ast = _extract_area_metric(row)
            if ast == "value" and av is not None:
                if unit is None:
                    unit = au
                elif unit != au:
                    area_ok = False
                areas.append(av)
            else:
                area_ok = False
        return (
            math.fsum(sums) if sum_ok else None,
            sum_ok,
            math.fsum(areas) if area_ok else None,
            unit if area_ok else None,
            area_ok,
        )

    cat_summary: dict[str, dict] = {}
    enriched_components: dict[str, list[dict]] = {}
    total_ref_sum_parts: list[float] = []
    total_pred_sum_parts: list[float] = []
    all_ref_sum_defined = channel is not None
    all_pred_sum_defined = channel is not None

    for category, comps in topology["components"].items():
        cat_ref_sums: list[float] = []
        cat_pred_sums: list[float] = []
        cat_ref_ok = channel is not None
        cat_pred_ok = channel is not None
        out_comps = []
        for comp in comps:
            rs, r_ok, ra, ru, ra_ok = _side_totals(comp["reference_labels"], ref_rows, ref_key)
            ps, p_ok, pa, pu, pa_ok = _side_totals(comp["prediction_labels"], pred_rows, pred_key)
            if r_ok and rs is not None:
                cat_ref_sums.append(rs)
            else:
                cat_ref_ok = False
                all_ref_sum_defined = False
            if p_ok and ps is not None:
                cat_pred_sums.append(ps)
            else:
                cat_pred_ok = False
                all_pred_sum_defined = False
            sig_delta = (ps - rs) if (r_ok and p_ok and rs is not None and ps is not None) else None
            area_unit = ru or pu
            same_area_unit = ru is None or pu is None or ru == pu
            area_delta = (
                (pa - ra)
                if (ra_ok and pa_ok and ra is not None and pa is not None and same_area_unit)
                else None
            )
            out_comps.append(
                {
                    **comp,
                    "reference_sum": rs,
                    "prediction_sum": ps,
                    "delta_sum": sig_delta,
                    "reference_area": ra,
                    "prediction_area": pa,
                    "delta_area": area_delta,
                    "area_unit": area_unit,
                }
            )
        enriched_components[category] = out_comps
        cat_ref_total = math.fsum(cat_ref_sums) if cat_ref_ok else None
        cat_pred_total = math.fsum(cat_pred_sums) if cat_pred_ok else None
        if cat_ref_total is not None:
            total_ref_sum_parts.append(cat_ref_total)
        if cat_pred_total is not None:
            total_pred_sum_parts.append(cat_pred_total)
        cat_summary[category] = {
            "component_count": len(comps),
            "reference_objects": sum(len(c["reference_labels"]) for c in comps),
            "prediction_objects": sum(len(c["prediction_labels"]) for c in comps),
            "reference_sum": cat_ref_total,
            "prediction_sum": cat_pred_total,
            "delta_sum": (
                cat_pred_total - cat_ref_total
                if cat_ref_total is not None and cat_pred_total is not None
                else None
            ),
        }

    total_ref_sum = math.fsum(total_ref_sum_parts) if all_ref_sum_defined else None
    total_pred_sum = math.fsum(total_pred_sum_parts) if all_pred_sum_defined else None
    return {
        **topology,
        "channel": channel,
        "signal_unavailable_reason": None if channel else unavailable_reason,
        "category_summary": cat_summary,
        "components": enriched_components,
        "totals": {
            "reference_sum": total_ref_sum,
            "prediction_sum": total_pred_sum,
            "delta_sum": (
                total_pred_sum - total_ref_sum
                if total_ref_sum is not None and total_pred_sum is not None
                else None
            ),
            "intensity_unit": "source-intensity" if channel else None,
        },
    }


def report_get(workbench, request, *, check=None, working_bytes=None):
    """Bounded report paging, signal-change ranking, topology ledger, and exact object location."""
    exact_keys(
        request,
        {
            "result_id",
            "revision_hash",
            "table",
            "threshold_index",
            "offset",
            "limit",
            "role",
            "label",
            "paired_label",
            "rank_by",
            "channel_index",
        },
        "annotation report query",
    )
    _binding_value({k: request.get(k) for k in ("result_id", "revision_hash")})
    result = workbench.project.result(
        request["result_id"], check=check, verify_scientific_arrays=False
    )
    if result["kind"] != KIND or result["revision_hash"] != request["revision_hash"]:
        raise ValueError("Select the exact saved annotation-agreement revision")
    table = request.get("table", "summary")
    need_arrays = {"labels", "reference_labels"} if table in {"locate", "topology"} else set()
    arrays, parents = _validated_project_arrays(
        workbench.project,
        result,
        check=check,
        working_bytes=working_bytes,
        need_arrays=need_arrays,
    )
    record = result["provenance"]["annotation_evaluation"]
    if table == "summary":
        if set(request) - {"result_id", "revision_hash", "table"}:
            raise ValueError("Summary queries do not accept table pagination")
        return {**_binding(result), "annotation_evaluation": _summary(record)}
    if table == "signal_channels":
        if set(request) - {"result_id", "revision_hash", "table"}:
            raise ValueError("Signal channel queries do not accept pagination")
        pred_rec = parents[record["inputs"]["prediction"]["result_id"]]
        ref_rec = parents[record["inputs"]["reference"]["result_id"]]
        shared, unavailable = _shared_raw_channels(ref_rec, pred_rec)
        return {
            **_binding(result),
            "table": "signal_channels",
            "channels": shared,
            "unavailable_reason": unavailable,
        }
    if table == "topology":
        if set(request) - {"result_id", "revision_hash", "table", "channel_index"}:
            raise ValueError("Topology queries accept only optional channel_index")
        if record["metrics"]["instances"] is None:
            raise ValueError("Overlap topology requires an instance annotation agreement")
        pred_rec = parents[record["inputs"]["prediction"]["result_id"]]
        ref_rec = parents[record["inputs"]["reference"]["result_id"]]
        shared, unavailable = _shared_raw_channels(ref_rec, pred_rec)
        channel, reason = _resolve_channel_choice(shared, request.get("channel_index"), unavailable)
        budget = _replay_budget(result, working_bytes)
        topo = overlap_topology(
            arrays["reference_labels"],
            arrays["labels"],
            working_bytes=budget,
            check=check,
        )
        ref_rows = _index_verified_rows(ref_rec)
        pred_rows = _index_verified_rows(pred_rec)
        return {
            **_binding(result),
            "table": "topology",
            "channels": shared,
            "topology": _enrich_topology_with_signal(topo, ref_rows, pred_rows, channel, reason),
        }
    if table == "locate":
        allowed = {"result_id", "revision_hash", "table", "role", "label"}
        if "paired_label" in request:
            allowed.update({"paired_label", "threshold_index"})
        if set(request) - allowed:
            raise ValueError("Object location queries accept only role and label")
        if record["metrics"]["instances"] is None:
            raise ValueError("Object location requires an instance annotation agreement")
        role = request.get("role")
        if role not in {"prediction", "reference"}:
            raise ValueError("Choose prediction or reference role to locate an object")
        label = integer(request.get("label"), "object label", 1, 0xFFFFFFFF)
        array = arrays["labels"] if role == "prediction" else arrays["reference_labels"]
        located = _locate_label(result, array, role, label)
        if "paired_label" in request:
            located["pair"] = _pair_detail(
                arrays, record["metrics"]["instances"]["scores"], request
            )
        return located
    if set(request) & {"role", "label", "paired_label"}:
        raise ValueError("Table queries do not accept object location parameters")
    if (
        table not in {"matches", "changed_matches", "unmatched_reference", "unmatched_prediction"}
        or record["metrics"]["instances"] is None
    ):
        raise ValueError("Choose an instance agreement match/unmatched table")
    rank_by = request.get("rank_by", "differing_pixels")
    if not isinstance(rank_by, str) or rank_by not in RANK_MODES:
        raise ValueError("Choose a supported ranking metric")
    if rank_by != "differing_pixels" and table not in {"matches", "changed_matches"}:
        raise ValueError("Measurement ranking applies to matched or changed pair tables only")
    if "channel_index" in request and table not in {"matches", "changed_matches"}:
        raise ValueError("channel_index applies to matched or changed pair tables only")
    scores = record["metrics"]["instances"]["scores"]
    threshold = integer(request.get("threshold_index", 0), "threshold index", 0, len(scores) - 1)
    include_signal = rank_by != "differing_pixels" or "channel_index" in request
    if include_signal:
        pred_rec = parents[record["inputs"]["prediction"]["result_id"]]
        ref_rec = parents[record["inputs"]["reference"]["result_id"]]
        shared, unavailable = _shared_raw_channels(ref_rec, pred_rec)
        channel, reason = _resolve_channel_choice(shared, request.get("channel_index"), unavailable)
        ref_rows = _index_verified_rows(ref_rec)
        pred_rows = _index_verified_rows(pred_rec)
        base_rows = (
            [r for r in scores[threshold]["matches"] if _changed_pixels(r)]
            if table == "changed_matches"
            else list(scores[threshold][table])
        )
        enriched = [
            {
                **r,
                "measurements": _paired_measurement_fields(
                    ref_rows.get(r["reference_label"]),
                    pred_rows.get(r["prediction_label"]),
                    channel,
                    reason,
                ),
            }
            for r in base_rows
        ]
        delta_field = {
            "abs_mean_delta": "delta_mean",
            "abs_sum_delta": "delta_sum",
            "abs_area_delta": "delta_area",
        }.get(rank_by)
        if delta_field is not None:
            rows = sorted(
                enriched,
                key=lambda r: (
                    0 if r["measurements"][delta_field] is not None else 1,
                    -(
                        abs(r["measurements"][delta_field])
                        if r["measurements"][delta_field] is not None
                        else 0.0
                    ),
                    -_changed_pixels(r),
                    r["reference_label"],
                    r["prediction_label"],
                ),
            )
        else:
            rows = sorted(
                enriched,
                key=lambda r: (-_changed_pixels(r), r["reference_label"], r["prediction_label"]),
            )
        offset = integer(request.get("offset", 0), "agreement row offset", 0, len(rows))
        limit = integer(request.get("limit", 100), "agreement row limit", 1, 100)
        return {
            **_binding(result),
            "table": table,
            "iou_threshold": scores[threshold]["iou_threshold"],
            "rank_by": rank_by,
            "channels": shared,
            "channel": channel,
            "signal_unavailable_reason": None if channel else reason,
            "offset": offset,
            "total": len(rows),
            "rows": copy.deepcopy(rows[offset : offset + limit]),
        }
    if table == "changed_matches" or (table == "matches" and "rank_by" in request):
        # Preserve stored order for a plain matches request. An explicit pixel
        # ranking orders *all* pairs, including identical masks at the end.
        rows = sorted(
            (r for r in scores[threshold]["matches"] if table == "matches" or _changed_pixels(r)),
            key=lambda r: (-_changed_pixels(r), r["reference_label"], r["prediction_label"]),
        )
    else:
        rows = scores[threshold][table]
    offset = integer(request.get("offset", 0), "agreement row offset", 0, len(rows))
    limit = integer(request.get("limit", 100), "agreement row limit", 1, 100)
    return {
        **_binding(result),
        "table": table,
        "iou_threshold": scores[threshold]["iou_threshold"],
        **({"rank_by": rank_by} if "rank_by" in request else {}),
        "offset": offset,
        "total": len(rows),
        "rows": copy.deepcopy(rows[offset : offset + limit]),
    }
