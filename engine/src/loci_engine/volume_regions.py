"""Append-only named boxes and calibrated spheres for one immutable native dense-label result."""

import hashlib
import math
from pathlib import PurePosixPath, PureWindowsPath
from sys import float_info

import numpy as np

from .quantitative import exact_keys, integer
from .research_annotations import label_array_sha256
from .research_project import MAX_ARTIFACT_BYTES, SHA_PATTERN, canonical_json, checked_id
from .volume_labels import MAX_LABEL_BYTES, _retained_result, validate_volume_label_grid

MAX_REGIONS_PER_SHAPE = 64
_STREAM_BLOCK_VOXELS = 65536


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


def _accumulate_nonzero_counts(values, counts, *, enforce_limit=False):
    if not values.size:
        return
    if values.dtype.kind in "ui":
        max_val = int(values.max())
        if max_val == 0:
            return
        if max_val <= 65536:
            hist = np.bincount(values.ravel())
            nz = np.flatnonzero(hist[1:]) + 1
            for label, size in zip(nz.tolist(), hist[nz].tolist(), strict=True):
                counts[label] = counts.get(label, 0) + size
            if enforce_limit and len(counts) > 4096:
                raise ValueError("Region inspection supports at most 4096 distinct objects")
            return
    ids, sizes = np.unique(values, return_counts=True)
    for label, size in zip(ids.tolist(), sizes.tolist(), strict=True):
        if label:
            counts[label] = counts.get(label, 0) + size
            if enforce_limit and len(counts) > 4096:
                raise ValueError("Region inspection supports at most 4096 distinct objects")


def _sphere_half_extents(basis, radius):
    try:
        basis_inv = np.linalg.inv(basis)
    except np.linalg.LinAlgError:
        return None
    extents = []
    for axis in range(3):
        bound = float(np.linalg.norm(basis_inv[axis])) * radius * (1.0 + 1e-12)
        if not math.isfinite(bound):
            return None
        extents.append(math.ceil(bound) + 2)
    return tuple(extents)


def _sphere_counts(labels, sphere, offset, geometry):
    # Evaluate the affine displacement from the anchor. Translation cancels,
    # so large physical origins cannot erase small voxel-to-voxel distances.
    basis = np.asarray(geometry["affine"], dtype=np.float64)[:3, :3]
    center = np.subtract(sphere["center_source_xyz"], offset)
    radius = float(sphere["radius"])
    nz_dim, ny, nx = labels.shape
    counts = {}
    extents = _sphere_half_extents(basis, radius)
    if extents is not None:
        hx, hy, hz = extents
        cx, cy, cz = int(center[0]), int(center[1]), int(center[2])
        x0, x1 = max(0, cx - hx), min(nx, cx + hx + 1)
        y0, y1 = max(0, cy - hy), min(ny, cy + hy + 1)
        z0, z1 = max(0, cz - hz), min(nz_dim, cz + hz + 1)
        if x0 >= x1 or y0 >= y1 or z0 >= z1:
            return counts
        sub = labels[z0:z1, y0:y1, x0:x1]
        sub_flat = sub.reshape(-1)
        nz_pos = np.flatnonzero(sub_flat)
        if not nz_pos.size:
            return counts
        sub_y = y1 - y0
        sub_x = x1 - x0
        dx_off = x0 - center[0]
        dy_off = y0 - center[1]
        dz_off = z0 - center[2]
        b00, b01, b02 = basis[0, 0], basis[0, 1], basis[0, 2]
        b10, b11, b12 = basis[1, 0], basis[1, 1], basis[1, 2]
        b20, b21, b22 = basis[2, 0], basis[2, 1], basis[2, 2]
        for start in range(0, nz_pos.size, _STREAM_BLOCK_VOXELS):
            stop = min(start + _STREAM_BLOCK_VOXELS, nz_pos.size)
            idx = nz_pos[start:stop]
            x = idx % sub_x + dx_off
            rem = idx // sub_x
            y = rem % sub_y + dy_off
            z = rem // sub_y + dz_off
            dx = b00 * x + b01 * y + b02 * z
            dy = b10 * x + b11 * y + b12 * z
            dz = b20 * x + b21 * y + b22 * z
            mask = np.hypot(np.hypot(dx, dy), dz) <= radius
            _accumulate_nonzero_counts(sub_flat[idx[mask]], counts)
        return counts
    flat = labels.reshape(-1)
    for start in range(0, flat.size, 65536):
        stop = min(start + 65536, flat.size)
        indices = np.arange(start, stop)
        x = indices % nx - center[0]
        y = (indices // nx) % ny - center[1]
        z = indices // (nx * ny) - center[2]
        dx, dy, dz = (row[0] * x + row[1] * y + row[2] * z for row in basis)
        mask = np.hypot(np.hypot(dx, dy), dz) <= radius
        _accumulate_nonzero_counts(flat[start:stop][mask], counts)
    return counts


def _counts(values):
    """Cap each sort and histogram independently of the largest raw label ID."""
    counts = {}
    for block in np.nditer(
        values, flags=["external_loop", "buffered"], buffersize=65536, order="C"
    ):
        _accumulate_nonzero_counts(block, counts, enforce_limit=True)
    return counts


def _rows_from_counts(total, inside, rule):
    rows = []
    for label, denominator in sorted(total.items()):
        numerator = inside.get(label, 0)
        full = numerator == denominator
        rows.append(
            {
                "label": label,
                "inside": numerator,
                "total": denominator,
                "included": full if rule == "full" else numerator > 0,
            }
        )
    return rows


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
    return _rows_from_counts(total, inside, box["rule"])


def _stream_measure(project, descriptor, regions, offset, geometry=None, guard=None):
    """Stream whole-result and per-region voxel counts without full-grid allocation."""
    nz_dim, ny, nx = descriptor["shape"]
    plane_size = nx * ny
    total: dict[int, int] = {}
    insides: list[dict[int, int]] = [{} for _ in regions]
    specs = []
    basis = (
        np.asarray(geometry["affine"], dtype=np.float64)[:3, :3]
        if geometry is not None and any("center_source_xyz" in region for region in regions)
        else None
    )
    for region in regions:
        if "center_source_xyz" in region:
            center = np.subtract(region["center_source_xyz"], offset)
            radius = float(region["radius"])
            extents = _sphere_half_extents(basis, radius) if basis is not None else None
            if extents is not None:
                z_lo = max(0, int(center[2]) - extents[2])
                z_hi = min(nz_dim, int(center[2]) + extents[2] + 1)
            else:
                z_lo, z_hi = 0, nz_dim
            specs.append(("sphere", basis, center, radius, z_lo, z_hi))
        else:
            x0, y0, z0 = (a - o for a, o in zip(region["start_xyz"], offset, strict=True))
            x1, y1, z1 = (b - o for b, o in zip(region["stop_xyz"], offset, strict=True))
            specs.append(("box", x0, x1, y0, y1, z0, z1))

    def visit(voxel_start, values):
        nz_pos = np.flatnonzero(values)
        if not nz_pos.size:
            return
        nz_vals = values[nz_pos]
        _accumulate_nonzero_counts(nz_vals, total, enforce_limit=True)
        chunk_z0 = int((voxel_start + int(nz_pos[0])) // plane_size)
        chunk_z1 = int((voxel_start + int(nz_pos[-1])) // plane_size) + 1
        active = [
            (spec, inside)
            for spec, inside in zip(specs, insides, strict=True)
            if spec[-1] > chunk_z0 and spec[-2] < chunk_z1
        ]
        if not active:
            return
        for start in range(0, nz_pos.size, _STREAM_BLOCK_VOXELS):
            stop = min(start + _STREAM_BLOCK_VOXELS, nz_pos.size)
            flat_idx = nz_pos[start:stop] + voxel_start
            x = flat_idx % nx
            rem = flat_idx // nx
            y = rem % ny
            z = rem // ny
            block_vals = nz_vals[start:stop]
            for spec, inside in active:
                if spec[0] == "box":
                    _, x0, x1, y0, y1, z0, z1 = spec
                    mask = (x >= x0) & (x < x1) & (y >= y0) & (y < y1) & (z >= z0) & (z < z1)
                else:
                    _, mat, center, radius, _, _ = spec
                    rx = x - center[0]
                    ry = y - center[1]
                    rz = z - center[2]
                    dx = mat[0, 0] * rx + mat[0, 1] * ry + mat[0, 2] * rz
                    dy = mat[1, 0] * rx + mat[1, 1] * ry + mat[1, 2] * rz
                    dz = mat[2, 0] * rx + mat[2, 1] * ry + mat[2, 2] * rz
                    mask = np.hypot(np.hypot(dx, dy), dz) <= radius
                _accumulate_nonzero_counts(block_vals[mask], inside)

    digest = project.scan_label_volume(descriptor, visit if regions else None, guard=guard)
    return digest, [
        _rows_from_counts(total, inside, region["rule"])
        for region, inside in zip(regions, insides, strict=True)
    ]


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
    selection, grid_geometry = validate_volume_label_grid(wb, source, result, allow_streamed=True)
    t = integer(request["t"], "volume region time", 0, 2**31 - 1)
    if (
        result["revision_hash"] != request["revision_hash"]
        or source["sha256"] != request["source_sha256"]
        or selection["t"] != t
    ):
        raise ValueError("Volume region source, time or revision changed")
    if not isinstance(request["label_sha256"], str) or not SHA_PATTERN.fullmatch(
        request["label_sha256"]
    ):
        raise ValueError("Volume region numerical label identity changed")
    offset = [selection[k] for k in "xyz"]
    descriptor = result["arrays"]["labels"]
    shape = descriptor["shape"][::-1]
    geometry_dict = grid_geometry.to_dict()
    if writing or inspecting:
        if sphere:
            validate_sphere(request[item], offset, shape, geometry_dict)
        else:
            validate_box(request[item], offset, shape)
    expected = (
        integer(request["expected_revision"], "region revision", 0, MAX_REGIONS_PER_SHAPE)
        if writing
        else None
    )
    if math.prod(descriptor["shape"]) * 4 > MAX_LABEL_BYTES:
        digest, measured = _stream_measure(
            wb.project,
            descriptor,
            [request[item]] if (writing or inspecting) else [],
            offset,
            geometry_dict,
            guard=guard,
        )
        rows = measured[0] if (writing or inspecting) else None
    else:
        labels = wb.project.load_array(descriptor)
        digest = label_array_sha256(labels)
        rows = (
            measure(labels, request[item], offset, geometry_dict)
            if (writing or inspecting)
            else None
        )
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
    if writing or inspecting:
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
        or any(type(length) is not int or length < 1 for length in descriptor["shape"])
        or descriptor["shape"][0] < 2
        or math.prod(descriptor["shape"]) * 4 > MAX_ARTIFACT_BYTES
    ):
        raise ValueError("Portable region requires bounded dense ZYX labels")
    sphere = document["kind"] == "volume_spheres"
    items = "spheres" if sphere else "boxes"
    if math.prod(descriptor["shape"]) * 4 > MAX_LABEL_BYTES:
        data = document.get("data")
        claimed = (
            data.get("binding", {}).get("label_sha256")
            if isinstance(data, dict) and isinstance(data.get("binding"), dict)
            else None
        )
        if not isinstance(claimed, str) or not SHA_PATTERN.fullmatch(claimed):
            raise ValueError("Stored volume regions no longer match their result")
        binding = _binding(result, claimed, sphere)
        validate_document(document, binding)
        offsets = [binding["selection"][k] for k in "xyz"]
        digest, all_rows = _stream_measure(
            project, descriptor, document["data"][items], offsets, binding["geometry"]
        )
        if digest != claimed:
            raise ValueError("Stored volume regions no longer match their result")
        for rows, counts in zip(all_rows, document["data"]["counts"], strict=True):
            if canonical_json(counts) != canonical_json(
                [[r["label"], r["inside"], r["total"]] for r in rows]
            ):
                raise ValueError("Portable region membership disagrees with its retained labels")
        return
    labels = project.load_array(descriptor)
    binding = _binding(result, label_array_sha256(labels), sphere)
    validate_document(document, binding)
    offsets = [binding["selection"][k] for k in "xyz"]
    for region, counts in zip(document["data"][items], document["data"]["counts"], strict=True):
        rows = measure(labels, region, offsets, binding["geometry"])
        if canonical_json(counts) != canonical_json(
            [[r["label"], r["inside"], r["total"]] for r in rows]
        ):
            raise ValueError("Portable region membership disagrees with its retained labels")
