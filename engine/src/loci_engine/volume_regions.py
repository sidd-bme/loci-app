"""Append-only named boxes and calibrated spheres for one immutable native dense-label result."""

import hashlib
import math
from pathlib import PurePosixPath, PureWindowsPath
from sys import float_info

import numpy as np

from .quantitative import exact_keys, integer
from .research_annotations import label_array_sha256
from .research_project import canonical_json, checked_id
from .volume_labels import MAX_LABEL_BYTES, _retained_result, validate_volume_label_grid

MAX_REGIONS_PER_SHAPE = 64


def validate_box(box, offset, shape):
    fields = {"name", "start_xyz", "stop_xyz", "rule"}
    exact_keys(box, fields, "source-grid box")
    if set(box) != fields or box["rule"] not in ("any", "full"):
        raise ValueError("Choose any overlap or fully enclosed")
    _validate_name(box["name"])
    for key in ("start_xyz", "stop_xyz"):
        if not isinstance(box[key], list) or len(box[key]) != 3:
            raise ValueError("Enter three source-grid coordinates")
    for axis, low in enumerate(offset):
        high = low + shape[axis]
        start = integer(box["start_xyz"][axis], "box start", low, high - 1)
        integer(box["stop_xyz"][axis], "exclusive box stop", start + 1, high)


def _validate_name(name):
    if (
        not isinstance(name, str)
        or not 1 <= len(name) <= 80
        or name != name.strip()
        or not name.isprintable()
        or PurePosixPath(name).is_absolute()
        or PureWindowsPath(name).is_absolute()
    ):
        raise ValueError("Enter a printable region name of 1 to 80 characters")


def validate_sphere(sphere, offset, shape, geometry):
    from .viewer_volume import _decompose_geometry
    from .workbench import geometry_from_dict

    fields = {"name", "center_source_xyz", "radius", "unit", "rule"}
    exact_keys(sphere, fields, "physical sphere")
    if set(sphere) != fields or sphere["rule"] not in ("any", "full"):
        raise ValueError("Choose any overlap or fully enclosed")
    _validate_name(sphere["name"])
    grid = geometry_from_dict(geometry)
    if grid.axes != "ZYX" or grid.unit == "pixel" or sphere["unit"] != grid.unit:
        raise ValueError("A sphere requires calibrated XYZ spacing and the source physical unit")
    _decompose_geometry(grid, shape, shape)
    center = sphere["center_source_xyz"]
    if not isinstance(center, list) or len(center) != 3:
        raise ValueError("Select a source XYZ voxel centre")
    for value, low, size in zip(center, offset, shape, strict=True):
        integer(value, "sphere centre", low, low + size - 1)
    radius = sphere["radius"]
    if type(radius) not in (int, float) or not 0 < radius <= float_info.max:
        raise ValueError("Sphere radius must be a finite positive physical length")


def _sphere_counts(labels, sphere, offset, geometry):
    # Evaluate the affine displacement from the anchor. Translation cancels,
    # so large physical origins cannot erase small voxel-to-voxel distances.
    basis = np.asarray(geometry["affine"], dtype=np.float64)[:3, :3]
    center = np.subtract(sphere["center_source_xyz"], offset)
    flat = labels.reshape(-1)
    _, ny, nx = labels.shape
    counts = {}
    for start in range(0, flat.size, 65536):
        stop = min(start + 65536, flat.size)
        indices = np.arange(start, stop)
        x = indices % nx - center[0]
        y = (indices // nx) % ny - center[1]
        z = indices // (nx * ny) - center[2]
        dx, dy, dz = (row[0] * x + row[1] * y + row[2] * z for row in basis)
        mask = np.hypot(np.hypot(dx, dy), dz) <= sphere["radius"]
        ids, sizes = np.unique(flat[start:stop][mask], return_counts=True)
        for label, size in zip(ids.tolist(), sizes.tolist(), strict=True):
            if label:
                counts[label] = counts.get(label, 0) + size
    return counts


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


def measure(labels, box, offset, geometry=None):
    total = _counts(labels)
    if "center_source_xyz" in box:
        inside = _sphere_counts(labels, box, offset, geometry)
    else:
        slices = tuple(
            slice(a - o, b - o)
            for a, b, o in reversed(
                list(zip(box["start_xyz"], box["stop_xyz"], offset, strict=True))
            )
        )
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
    sphere = operation.startswith("volume_sphere_")
    item, items = ("sphere", "spheres") if sphere else ("box", "boxes")
    kind = "volume_spheres" if sphere else "volume_regions"
    writing = operation.endswith("_save")
    fields = {"source_id", "source_sha256", "result_id", "revision_hash", "label_sha256", "t"}
    inspecting = operation.endswith("_inspect")
    if inspecting:
        fields |= {item}
    if writing:
        fields |= {"expected_revision", item}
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
    binding = _binding(result, digest, sphere)
    documents = wb.project.documents(kind, document_id=result["id"])
    revision, regions, counts = 0, [], []
    if documents:
        document = documents[0]
        validate_document(document, binding)
        revision = document["revision"]
        regions = document["data"][items]
        counts = document["data"]["counts"]
    rows = None
    if writing or inspecting:
        if sphere:
            validate_sphere(request[item], offset, shape, binding["geometry"])
        else:
            validate_box(request[item], offset, shape)
        rows = measure(labels, request[item], offset, binding["geometry"])
        compact = [[r["label"], r["inside"], r["total"]] for r in rows]
        if request[item] in regions and canonical_json(
            counts[regions.index(request[item])]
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
        expected = integer(
            request["expected_revision"], "region revision", 0, MAX_REGIONS_PER_SHAPE
        )
        if revision != expected:
            raise ValueError("Regions changed. Reopen the region panel before saving")
        region = request[item]
        if len(regions) == MAX_REGIONS_PER_SHAPE or any(
            b["name"] == region["name"] for b in regions
        ):
            raise ValueError("Use a unique name within the 64 regions per result")
        if sum(map(len, counts)) + len(rows) > 16384:
            raise ValueError("Saved regions exceed 16384 object rows for this result")
        counts = [*counts, compact]
        regions = [*regions, region]
        wb.project.put_document(
            kind,
            result["id"],
            {
                "binding": binding,
                items: regions,
                "counts": counts,
                "checksum": _checksum(binding, regions, counts),
            },
            expected_revision=expected,
            publication_guard=guard,
        )
        revision += 1
    saved_sha256 = None
    if rows is not None and request[item] in regions:
        index = regions.index(request[item])
        saved_sha256 = _checksum(binding, [regions[index]], [counts[index]])
    return {
        "rows": rows,
        "revision": revision,
        items: regions,
        "binding": binding,
        "saved_region_sha256": saved_sha256,
    }


def _checksum(binding, regions, counts):
    return hashlib.sha256(canonical_json([binding, regions, counts]).encode()).hexdigest()


def _binding(result, digest, sphere):
    from .workbench import geometry_from_dict

    selection = result["provenance"]["selection"]
    descriptor = result["arrays"]["labels"]
    return {
        "schema": "loci.physical-spheres/v1" if sphere else "loci.source-grid-boxes/v1",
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
    sphere = document["kind"] == "volume_spheres"
    items = "spheres" if sphere else "boxes"
    regions, counts = data.get(items), data.get("counts")
    revision = document["revision"]
    if (
        document["id"] != binding["result_id"]
        or set(data) != {"binding", items, "counts", "checksum"}
        or canonical_json(data.get("binding")) != canonical_json(binding)
        or not isinstance(regions, list)
        or not 1 <= len(regions) <= MAX_REGIONS_PER_SHAPE
        or type(revision) is not int
        or revision != len(regions)
        or not isinstance(counts, list)
        or len(counts) != len(regions)
        or any(not isinstance(rows, list) or len(rows) > 4096 for rows in counts)
        or sum(map(len, counts)) > 16384
        or data.get("checksum") != _checksum(binding, regions, counts)
    ):
        raise ValueError("Stored volume regions no longer match their result")
    offset = [binding["selection"][k] for k in "xyz"]
    for region in regions:
        if sphere:
            validate_sphere(region, offset, binding["dimensions_xyz"], binding["geometry"])
        else:
            validate_box(region, offset, binding["dimensions_xyz"])
    if len({b["name"] for b in regions}) != revision:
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
    sphere = document["kind"] == "volume_spheres"
    items = "spheres" if sphere else "boxes"
    binding = _binding(result, label_array_sha256(labels), sphere)
    validate_document(document, binding)
    offsets = [binding["selection"][k] for k in "xyz"]
    for region, counts in zip(document["data"][items], document["data"]["counts"], strict=True):
        rows = measure(labels, region, offsets, binding["geometry"])
        if canonical_json(counts) != canonical_json(
            [[r["label"], r["inside"], r["total"]] for r in rows]
        ):
            raise ValueError("Portable region membership disagrees with its retained labels")
