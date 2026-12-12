"""Exact shared voxel faces on one verified ZYX grid, not a smooth surface estimate."""

from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

from .quantitative import Geometry

_MAX_OBJECTS = 4096
_MAX_PAIRS = 8192
_MAX_PLANE_BYTES = 64 * 1024**2
_BLOCK_VOXELS = 65536


@dataclass
class _Contact:
    faces: list[int] = field(default_factory=lambda: [0, 0, 0])
    # Positive endpoint in C order, breaking ties by X, Y, Z. An I/O boundary
    # must never change the contact location returned for the same revision.
    first: tuple[int, int] | None = None
    a_index: int = 0
    b_index: int = 0


def _scales(geometry: Geometry) -> tuple[float, list[float]]:
    if geometry.axes != "ZYX":
        raise ValueError("Contacts require explicit ZYX geometry")
    basis = np.asarray(geometry.affine, dtype=np.float64)[:3, :3]
    x, y, z = basis.T
    with np.errstate(over="ignore", invalid="ignore"):
        normals = (np.cross(y, z), np.cross(z, x), np.cross(x, y))
        # Scalar triple product evaluates |det| directly, preserving exact
        # integer spacing products on axis-aligned grids.
        volume = abs(float(np.dot(x, normals[0])))
        areas = [math.hypot(*normal) for normal in normals]
    if not all(math.isfinite(scale) and scale > 0 for scale in (volume, *areas)):
        raise ValueError("Voxel volume and face areas must be finite and positive")
    return volume, areas


def _remember(history, start, values):
    """Keep only the most recent plane, addressed by flat voxel index modulo plane size."""
    tail = values[-history.size :]
    pos = (start + values.size - tail.size) % history.size
    head = min(history.size - pos, tail.size)
    history[pos : pos + head] = tail[:head]
    history[: tail.size - head] = tail[head:]


def _count_faces(pairs, history, start, values, foreground, axis, stride, length):
    # Compare each positive endpoint to its negative neighbour. Exclude row
    # and plane wraps before lookup so even a one-voxel scan chunk is valid.
    positions = foreground[((start + foreground) // stride) % length != 0]
    if not positions.size:
        return
    previous = positions - stride
    split = int(np.searchsorted(previous, 0))
    left = np.empty_like(positions, dtype=np.uint32)
    left[:split] = history[(start + previous[:split]) % history.size]
    left[split:] = values[previous[split:]]
    right = values[positions]
    contact = (left != 0) & (left != right)
    if not contact.any():
        return
    left, right, positions = left[contact], right[contact], positions[contact]
    # Pack the two uint32 IDs losslessly, with no table indexed by max(label).
    keys = (np.minimum(left, right).astype(np.uint64) << 32) | np.maximum(left, right)
    ids, first, counts = np.unique(keys, return_index=True, return_counts=True)
    for key, i, count in zip(ids.tolist(), first.tolist(), counts.tolist(), strict=True):
        pair = (key >> 32, key & 0xFFFFFFFF)
        entry = pairs.get(pair)
        if entry is None:
            if len(pairs) >= _MAX_PAIRS:
                raise ValueError("Contact measurement supports at most 8192 distinct label pairs")
            entry = pairs[pair] = _Contact()
        entry.faces[axis] += count
        end = start + int(positions[i])
        if entry.first is None or (end, axis) < entry.first:
            entry.first = (end, axis)
            if left[i] < right[i]:
                entry.a_index, entry.b_index = end - stride, end
            else:
                entry.a_index, entry.b_index = end, end - stride


def _accumulate_coordinates(accumulator, values, foreground, start, ids, counts, shape):
    # At most one scan block. Sparse uint32 IDs must not determine scratch size.
    order = np.argsort(values[foreground], kind="stable")
    coords = np.stack(np.unravel_index(start + foreground[order], shape), axis=1)
    starts = np.cumsum(counts) - counts
    sums = np.add.reduceat(coords, starts, dtype=np.int64, axis=0)
    low = np.minimum.reduceat(coords, starts, axis=0)
    high = np.maximum.reduceat(coords, starts, axis=0)
    for i, label in enumerate(ids.tolist()):
        if label in accumulator:
            total, lo, hi = accumulator[label]
            total += sums[i]
            np.minimum(lo, low[i], out=lo)
            np.maximum(hi, high[i], out=hi)
        else:
            accumulator[label] = sums[i].copy(), low[i].copy(), high[i].copy()


def _measurement(obj, stats, geometry, shape):
    total, low, high = stats
    center = total / obj["voxels"]
    world = geometry.world(center[None])[0]
    if not np.isfinite(world).all():
        raise ValueError("Object centroid exceeds the finite range")
    return {
        "label": obj["label"],
        "voxel_count": obj["voxels"],
        "measure": obj["volume"],
        "measure_kind": "volume",
        "measure_unit": f"{geometry.unit}^3",
        "centroid_index": center.tolist(),
        "centroid_world_xyz": world.tolist(),
        "index_axes": "ZYX",
        "world_frame": geometry.frame,
        "distance_unit": geometry.unit,
        "bbox_start": low.tolist(),
        "bbox_stop_exclusive": (high + 1).tolist(),
        "touches_crop_border": bool(np.any(low == 0) or np.any(high + 1 == shape)),
        "intensity": {},
    }


def scan_contacts(
    project,
    descriptor,
    offset_xyz,
    geometry,
    *,
    guard=None,
    chunk_bytes=1024**2,
):
    """Count every nonzero ID and each distinct-ID face once, including scan seams.

    The caller verifies native source, revision and grid. Volumes and areas use
    the declared affine in unit³ and unit². A pixel unit is uncalibrated.
    """

    def read(visit):
        return project.scan_label_volume(descriptor, visit, guard=guard, chunk_bytes=chunk_bytes)

    return measure_blocks(read, descriptor["shape"], offset_xyz, geometry, guard=guard)


def measure_blocks(read, shape, offset_xyz, geometry, *, guard=None, include_measurements=False):
    """Consume all blocks synchronously, including a still-staged label transformation."""
    nz, ny, nx = shape
    if any(type(n) is not int or n < 1 for n in (nz, ny, nx)):
        raise ValueError("Contacts require a positive ZYX shape")
    if len(offset_xyz) != 3 or any(type(v) is not int or v < 0 for v in offset_xyz):
        raise ValueError("Contacts require a non-negative source XYZ offset")
    plane = nx * ny
    if plane * 4 > _MAX_PLANE_BYTES:
        raise ValueError("Contact measurement requires an XY label plane of at most 64 MiB")
    voxel_volume, face_areas = _scales(geometry)
    history = np.empty(plane, dtype=np.uint32)
    objects: dict[int, tuple[int, int]] = {}
    coordinates = {}
    pairs: dict[tuple[int, int], _Contact] = {}

    def visit(offset, chunk):
        for i in range(0, chunk.size, _BLOCK_VOXELS):
            if i and guard is not None:
                guard()
            start = offset + i
            values = chunk[i : i + _BLOCK_VOXELS]
            foreground = np.flatnonzero(values)
            if foreground.size:
                ids, first, counts = np.unique(
                    values[foreground], return_index=True, return_counts=True
                )
                for label, j, count in zip(
                    ids.tolist(), first.tolist(), counts.tolist(), strict=True
                ):
                    total, anchor = objects.get(label, (0, start + int(foreground[j])))
                    objects[label] = total + count, anchor
                    if len(objects) > _MAX_OBJECTS:
                        raise ValueError("Contact measurement supports at most 4096 distinct IDs")
                if include_measurements:
                    _accumulate_coordinates(
                        coordinates, values, foreground, start, ids, counts, shape
                    )
                for axis, (stride, length) in enumerate(((1, nx), (nx, ny), (plane, nz))):
                    if length > 1:
                        _count_faces(
                            pairs, history, start, values, foreground, axis, stride, length
                        )
            _remember(history, start, values)

    digest = read(visit)

    def xyz(index):
        z, remainder = divmod(index, plane)
        y, x = divmod(remainder, nx)
        return [x + offset_xyz[0], y + offset_xyz[1], z + offset_xyz[2]]

    object_rows = []
    for label, (count, anchor) in sorted(objects.items()):
        volume = count * voxel_volume
        if not math.isfinite(volume):
            raise ValueError("Measured label volume exceeds the finite range")
        object_rows.append(
            {"label": label, "voxels": count, "volume": volume, "anchor_xyz": xyz(anchor)}
        )
    contacts = []
    for (a, b), entry in sorted(pairs.items()):
        area = sum(n * scale for n, scale in zip(entry.faces, face_areas, strict=True))
        if not math.isfinite(area):
            raise ValueError("Measured contact area exceeds the finite range")
        contacts.append(
            {
                "a": a,
                "b": b,
                "faces_xyz": entry.faces,
                "area": area,
                "anchor_a_xyz": xyz(entry.a_index),
                "anchor_b_xyz": xyz(entry.b_index),
            }
        )
    if guard is not None:
        guard()
    report = {
        "label_sha256": digest,
        "unit": geometry.unit,
        "objects": object_rows,
        "contacts": contacts,
    }

    if include_measurements:
        report["measurements"] = [
            _measurement(obj, coordinates[obj["label"]], geometry, shape) for obj in object_rows
        ]
    return report
