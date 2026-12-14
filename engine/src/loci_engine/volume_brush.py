"""Pure, bounded calibrated freehand brush geometry for native ZYX label volumes.

A brush stroke is an ordered polyline of original source-grid XYZ voxel centres
swept by a physical-unit sphere of radius ``r`` (union of closed Euclidean
capsules with radius-inclusive endpoints). All distances are evaluated from
voxel-centre physical displacements so large affine origins and crop offsets
cancel identically.
"""

from __future__ import annotations

import math
from collections.abc import Callable
from dataclasses import dataclass
from sys import float_info
from typing import Any

import numpy as np

from .quantitative import exact_keys, integer

MAX_BRUSH_POINTS = 2048
_MAX_AXIS_EXTENT = 2**53
_VOXEL_BLOCK = 65536
_BVH_THRESHOLD = 16
_BVH_LEAF_SIZE = 8
_CHECK_STEP_INTERVAL = 16
_CHECK_WORK_INTERVAL = 65536
_BOUND_SAFETY = 1.0 + 1e-9
_EXACT_COLLINEAR_LIMIT = 1 << 30
_STROKE_FIELDS = frozenset({"points_source_xyz", "radius", "unit"})


@dataclass(frozen=True, slots=True)
class _Segments:
    ax: np.ndarray
    ay: np.ndarray
    az: np.ndarray
    bx: np.ndarray
    by: np.ndarray
    bz: np.ndarray
    tx: np.ndarray
    ty: np.ndarray
    tz: np.ndarray
    length: np.ndarray
    x0: np.ndarray
    x1: np.ndarray
    y0: np.ndarray
    y1: np.ndarray
    z0: np.ndarray
    z1: np.ndarray


@dataclass(frozen=True, slots=True)
class _Bvh:
    x0: np.ndarray
    x1: np.ndarray
    y0: np.ndarray
    y1: np.ndarray
    z0: np.ndarray
    z1: np.ndarray
    left: np.ndarray
    right: np.ndarray
    start: np.ndarray
    stop: np.ndarray


def _validate_triple(
    value: Any, name: str, *, low: int, high: int | None = None
) -> tuple[int, int, int]:
    if not isinstance(value, (list, tuple)) or len(value) != 3:
        raise ValueError(f"{name} must contain three XYZ integers")
    out: list[int] = []
    for coord in value:
        if isinstance(coord, bool) or not isinstance(coord, int) or coord < low:
            raise ValueError(f"{name} coordinates must be integers >= {low}")
        if high is not None and coord > high:
            raise ValueError(f"{name} coordinates must be integers <= {high}")
        out.append(coord)
    return out[0], out[1], out[2]


def _validate_raw_geometry(geometry: Any) -> None:
    if not isinstance(geometry, dict) or "affine" not in geometry:
        raise ValueError("A complete explicit geometry is required")
    if (
        not isinstance(geometry.get("axes"), str)
        or not isinstance(geometry.get("unit"), str)
        or ("frame" in geometry and not isinstance(geometry["frame"], str))
    ):
        raise ValueError("A complete explicit geometry is required")
    raw = geometry["affine"]
    if isinstance(raw, np.ndarray):
        if raw.shape != (4, 4) or raw.dtype.kind not in "iuf":
            raise ValueError("Geometry requires a finite 4 x 4 affine")
        return
    if not isinstance(raw, (list, tuple)) or len(raw) != 4:
        raise ValueError("Geometry requires a finite 4 x 4 affine")
    for row in raw:
        if not isinstance(row, (list, tuple)) or len(row) != 4:
            raise ValueError("Geometry requires a finite 4 x 4 affine")
        for entry in row:
            if isinstance(entry, (bool, np.bool_)) or not isinstance(
                entry, (int, float, np.integer, np.floating)
            ):
                raise ValueError("Geometry requires a finite 4 x 4 affine")
            try:
                value = float(entry)
            except OverflowError as exc:
                raise ValueError("Geometry requires a finite 4 x 4 affine") from exc
            if not math.isfinite(value):
                raise ValueError("Geometry requires a finite 4 x 4 affine")


def _validate_geometry_basis(
    geometry: Any, shape_xyz: tuple[int, int, int], unit: Any
) -> tuple[np.ndarray, np.ndarray, str]:
    from .viewer_volume import _decompose_geometry
    from .workbench import geometry_from_dict

    _validate_raw_geometry(geometry)
    with np.errstate(over="ignore", invalid="ignore"):
        try:
            grid = geometry_from_dict(geometry)
        except OverflowError as exc:
            raise ValueError("Geometry requires a finite 4 x 4 affine") from exc
        if (
            not isinstance(unit, str)
            or grid.axes != "ZYX"
            or grid.unit == "pixel"
            or unit != grid.unit
        ):
            raise ValueError("A brush requires calibrated XYZ spacing and the source physical unit")
        _decompose_geometry(grid, shape_xyz, shape_xyz)

    basis = np.array(grid.affine, dtype=np.float64)[:3, :3]
    if not np.isfinite(basis).all():
        raise ValueError("Brush geometry basis must be finite")

    col_spacing = np.empty(3, dtype=np.float64)
    for axis in range(3):
        length = math.hypot(float(basis[0, axis]), float(basis[1, axis]), float(basis[2, axis]))
        if not math.isfinite(length) or length <= 0.0:
            raise ValueError("Brush geometry spacing must be finite and positive")
        col_spacing[axis] = length

    with np.errstate(over="ignore", invalid="ignore"):
        det = float(np.linalg.det(basis))
    if not math.isfinite(det) or abs(det) < 1e-15:
        raise ValueError("Brush geometry affine must have a finite nonzero determinant")

    direction = basis / col_spacing
    if not np.isfinite(direction).all():
        raise ValueError("Brush geometry direction must be finite")
    try:
        direction_inv = np.linalg.inv(direction)
    except np.linalg.LinAlgError as exc:
        raise ValueError("Brush geometry affine must be invertible") from exc
    if not np.isfinite(direction_inv).all() or not np.allclose(
        direction_inv @ direction, np.eye(3), atol=1e-6, rtol=0
    ):
        raise ValueError("Brush geometry affine is numerically ill-conditioned")

    with np.errstate(over="ignore", invalid="ignore"):
        basis_inv = direction_inv / col_spacing[:, None]
    if not np.isfinite(basis_inv).all():
        raise ValueError("Brush geometry inverse exceeded finite range")

    max_spans = (max(1, shape_xyz[0] - 1), max(1, shape_xyz[1] - 1), max(1, shape_xyz[2] - 1))
    row_bounds: list[float] = []
    for row in range(3):
        bound = sum(abs(float(basis[row, col])) * float(max_spans[col]) for col in range(3))
        if not math.isfinite(bound):
            raise ValueError("Brush crop physical extent exceeds finite range")
        row_bounds.append(bound)
    if not math.isfinite(sum(row_bounds)) or math.hypot(*row_bounds) > float_info.max / 8.0:
        raise ValueError("Brush crop physical extent exceeds finite range")

    basis.flags.writeable = False
    return basis, basis_inv, grid.unit


def _half_extents(
    basis_inv: np.ndarray, radius: float, shape_xyz: tuple[int, int, int]
) -> tuple[int, int, int]:
    extents: list[int] = []
    for axis in range(3):
        inv_norm = math.hypot(
            float(basis_inv[axis, 0]),
            float(basis_inv[axis, 1]),
            float(basis_inv[axis, 2]),
        )
        bound = inv_norm * radius * _BOUND_SAFETY
        limit = shape_xyz[axis]
        if not math.isfinite(bound) or bound >= limit:
            extents.append(limit)
        else:
            extents.append(min(limit, math.floor(bound) + 1))
    return extents[0], extents[1], extents[2]


def _minmax_validate(arr: np.ndarray, limit: int, axis: str) -> tuple[int, int]:
    hi = int(arr.max())
    if arr.dtype.kind == "i":
        lo = int(arr.min())
        if lo < 0 or hi >= limit:
            raise ValueError(f"Crop-local {axis} coordinate must be between 0 and {limit - 1}")
        return lo, hi
    if hi >= limit:
        raise ValueError(f"Crop-local {axis} coordinate must be between 0 and {limit - 1}")
    return int(arr.min()), hi


def _build_bvh(
    seg_x0: np.ndarray,
    seg_x1: np.ndarray,
    seg_y0: np.ndarray,
    seg_y1: np.ndarray,
    seg_z0: np.ndarray,
    seg_z1: np.ndarray,
    cent2: tuple[np.ndarray, np.ndarray, np.ndarray],
) -> tuple[np.ndarray, _Bvh]:
    """Build a balanced median-split BVH over segments and return leaf order + node tree."""
    count = seg_x0.shape[0]
    order = np.empty(count, dtype=np.int32)
    cursor = 0

    nx0: list[int] = []
    nx1: list[int] = []
    ny0: list[int] = []
    ny1: list[int] = []
    nz0: list[int] = []
    nz1: list[int] = []
    nleft: list[int] = []
    nright: list[int] = []
    nstart: list[int] = []
    nstop: list[int] = []

    def build(ids: np.ndarray) -> int:
        nonlocal cursor
        node_id = len(nx0)
        nx0.append(int(seg_x0[ids].min()))
        nx1.append(int(seg_x1[ids].max()))
        ny0.append(int(seg_y0[ids].min()))
        ny1.append(int(seg_y1[ids].max()))
        nz0.append(int(seg_z0[ids].min()))
        nz1.append(int(seg_z1[ids].max()))
        nleft.append(-1)
        nright.append(-1)
        nstart.append(0)
        nstop.append(0)

        n = ids.shape[0]
        if n <= _BVH_LEAF_SIZE:
            start = cursor
            stop = start + n
            order[start:stop] = ids
            cursor = stop
            nstart[node_id] = start
            nstop[node_id] = stop
            return node_id

        spans = (
            int(cent2[0][ids].max()) - int(cent2[0][ids].min()),
            int(cent2[1][ids].max()) - int(cent2[1][ids].min()),
            int(cent2[2][ids].max()) - int(cent2[2][ids].min()),
        )
        axis = 0
        if spans[1] > spans[axis]:
            axis = 1
        if spans[2] > spans[axis]:
            axis = 2

        mid = n // 2
        split_ids = ids[np.argpartition(cent2[axis][ids], mid)] if spans[axis] > 0 else ids
        nleft[node_id] = build(split_ids[:mid])
        nright[node_id] = build(split_ids[mid:])
        return node_id

    build(np.arange(count, dtype=np.int32))
    bvh = _Bvh(
        x0=np.array(nx0, dtype=np.int64),
        x1=np.array(nx1, dtype=np.int64),
        y0=np.array(ny0, dtype=np.int64),
        y1=np.array(ny1, dtype=np.int64),
        z0=np.array(nz0, dtype=np.int64),
        z1=np.array(nz1, dtype=np.int64),
        left=np.array(nleft, dtype=np.int32),
        right=np.array(nright, dtype=np.int32),
        start=np.array(nstart, dtype=np.int32),
        stop=np.array(nstop, dtype=np.int32),
    )
    for field_name in bvh.__slots__:
        getattr(bvh, field_name).flags.writeable = False
    return order, bvh


class Brush:
    """Immutable compiled physical freehand brush over one bounded crop-local ZYX grid."""

    __slots__ = (
        "_shape_xyz",
        "_radius",
        "_unit",
        "_b00",
        "_b01",
        "_b02",
        "_b10",
        "_b11",
        "_b12",
        "_b20",
        "_b21",
        "_b22",
        "_is_diagonal",
        "_bbox_xyz",
        "_z_bounds",
        "_singleton",
        "_segments",
        "_bvh",
    )

    def __init__(
        self,
        *,
        shape_xyz: tuple[int, int, int],
        basis: np.ndarray,
        radius: float,
        unit: str,
        bbox_xyz: tuple[int, int, int, int, int, int],
        singleton: tuple[int, int, int] | None,
        segments: _Segments | None,
        bvh: _Bvh | None,
    ) -> None:
        self._shape_xyz = shape_xyz
        self._radius = radius
        self._unit = unit
        self._b00 = float(basis[0, 0])
        self._b01 = float(basis[0, 1])
        self._b02 = float(basis[0, 2])
        self._b10 = float(basis[1, 0])
        self._b11 = float(basis[1, 1])
        self._b12 = float(basis[1, 2])
        self._b20 = float(basis[2, 0])
        self._b21 = float(basis[2, 1])
        self._b22 = float(basis[2, 2])
        self._is_diagonal = (
            self._b01 == 0.0
            and self._b02 == 0.0
            and self._b10 == 0.0
            and self._b12 == 0.0
            and self._b20 == 0.0
            and self._b21 == 0.0
        )
        self._bbox_xyz = bbox_xyz
        self._z_bounds = (bbox_xyz[4], bbox_xyz[5] + 1)
        self._singleton = singleton
        self._segments = segments
        self._bvh = bvh

    @property
    def z_bounds(self) -> tuple[int, int]:
        """Inclusive start and exclusive stop in crop-local Z coordinates."""
        return self._z_bounds

    def _world_displacement(
        self, dx: np.ndarray, dy: np.ndarray, dz: np.ndarray
    ) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        fx = dx.astype(np.float64)
        fy = dy.astype(np.float64)
        fz = dz.astype(np.float64)
        if self._is_diagonal:
            return self._b00 * fx, self._b11 * fy, self._b22 * fz
        return (
            self._b00 * fx + self._b01 * fy + self._b02 * fz,
            self._b10 * fx + self._b11 * fy + self._b12 * fz,
            self._b20 * fx + self._b21 * fy + self._b22 * fz,
        )

    def _eval_singleton(self, vx: np.ndarray, vy: np.ndarray, vz: np.ndarray) -> np.ndarray:
        assert self._singleton is not None
        px, py, pz = self._singleton
        with np.errstate(over="ignore", invalid="ignore"):
            wx, wy, wz = self._world_displacement(vx - px, vy - py, vz - pz)
            dist = np.hypot(np.hypot(wx, wy), wz)
        if not np.isfinite(dist).all():
            raise ValueError("Brush distance exceeded finite range")
        return dist <= self._radius

    def _eval_segment(
        self, vx: np.ndarray, vy: np.ndarray, vz: np.ndarray, seg_idx: int
    ) -> np.ndarray:
        segs = self._segments
        assert segs is not None

        ax, ay, az = int(segs.ax[seg_idx]), int(segs.ay[seg_idx]), int(segs.az[seg_idx])
        bx, by, bz = int(segs.bx[seg_idx]), int(segs.by[seg_idx]), int(segs.bz[seg_idx])
        tx, ty, tz = float(segs.tx[seg_idx]), float(segs.ty[seg_idx]), float(segs.tz[seg_idx])
        seg_len = float(segs.length[seg_idx])
        half_len = 0.5 * seg_len

        with np.errstate(over="ignore", invalid="ignore"):
            ux, uy, uz = self._world_displacement(vx - ax, vy - ay, vz - az)
            s = ux * tx + uy * ty + uz * tz
            if not np.isfinite(s).all():
                raise ValueError("Brush displacement exceeded finite range")

            near_b = s > half_len
            if near_b.any():
                if near_b.all():
                    wx, wy, wz = self._world_displacement(vx - bx, vy - by, vz - bz)
                    sb = -(wx * tx + wy * ty + wz * tz)
                    if not np.isfinite(sb).all():
                        raise ValueError("Brush displacement exceeded finite range")
                    np.clip(sb, 0.0, seg_len, out=sb)
                    ux = wx + sb * tx
                    uy = wy + sb * ty
                    uz = wz + sb * tz
                else:
                    wx, wy, wz = self._world_displacement(
                        vx[near_b] - bx, vy[near_b] - by, vz[near_b] - bz
                    )
                    sb = -(wx * tx + wy * ty + wz * tz)
                    if not np.isfinite(sb).all():
                        raise ValueError("Brush displacement exceeded finite range")
                    np.clip(sb, 0.0, seg_len, out=sb)
                    ux[near_b] = wx + sb * tx
                    uy[near_b] = wy + sb * ty
                    uz[near_b] = wz + sb * tz

                    near_a_interior = (~near_b) & (s > 0.0)
                    if near_a_interior.any():
                        sa = s[near_a_interior]
                        ux[near_a_interior] -= sa * tx
                        uy[near_a_interior] -= sa * ty
                        uz[near_a_interior] -= sa * tz
            else:
                near_a_interior = s > 0.0
                if near_a_interior.any():
                    sa = s[near_a_interior]
                    ux[near_a_interior] -= sa * tx
                    uy[near_a_interior] -= sa * ty
                    uz[near_a_interior] -= sa * tz

            dist = np.hypot(np.hypot(ux, uy), uz)
        if not np.isfinite(dist).all():
            raise ValueError("Brush distance exceeded finite range")
        hit = dist <= self._radius

        # Guard extreme tiny radii on rotated grids so exact integer lattice points
        # lying on the closed segment [a, b] are never missed due to float64 rounding.
        if self._radius < 1e-12 * seg_len and not hit.all():
            sdx, sdy, sdz = bx - ax, by - ay, bz - az
            if max(abs(sdx), abs(sdy), abs(sdz)) < _EXACT_COLLINEAR_LIMIT:
                on_box = (
                    (~hit)
                    & (vx >= min(ax, bx))
                    & (vx <= max(ax, bx))
                    & (vy >= min(ay, by))
                    & (vy <= max(ay, by))
                    & (vz >= min(az, bz))
                    & (vz <= max(az, bz))
                )
                if on_box.any():
                    pos = np.flatnonzero(on_box)
                    ox = vx[pos] - ax
                    oy = vy[pos] - ay
                    oz = vz[pos] - az
                    collinear = (
                        (oy * sdz == oz * sdy) & (oz * sdx == ox * sdz) & (ox * sdy == oy * sdx)
                    )
                    if collinear.any():
                        hit[pos[collinear]] = True
        return hit

    def _eval_segment_list(
        self,
        rx: np.ndarray,
        ry: np.ndarray,
        rz: np.ndarray,
        rem: np.ndarray,
        block_hit: np.ndarray,
        seg_indices: Any,
        *,
        check: Callable[[], Any] | None,
        budget: list[int],
    ) -> int:
        segs = self._segments
        assert segs is not None
        sx0, sx1 = segs.x0, segs.x1
        sy0, sy1 = segs.y0, segs.y1
        sz0, sz1 = segs.z0, segs.z1

        new_hits = 0
        for raw_idx in seg_indices:
            if not rem.size:
                break
            if check is not None:
                budget[0] += 1
                budget[1] += rem.size
                if budget[0] >= _CHECK_STEP_INTERVAL or budget[1] >= _CHECK_WORK_INTERVAL:
                    budget[0] = 0
                    budget[1] = 0
                    check()

            seg_idx = int(raw_idx)
            in_seg = (rx >= sx0[seg_idx]) & (rx <= sx1[seg_idx])
            if not in_seg.any():
                continue
            in_seg &= (ry >= sy0[seg_idx]) & (ry <= sy1[seg_idx])
            if not in_seg.any():
                continue
            in_seg &= (rz >= sz0[seg_idx]) & (rz <= sz1[seg_idx])
            if not in_seg.any():
                continue

            if in_seg.all():
                hit = self._eval_segment(rx, ry, rz, seg_idx)
                if hit.any():
                    block_hit[rem[hit]] = True
                    new_hits += int(hit.sum())
                    keep = ~hit
                    rem = rem[keep]
                    rx = rx[keep]
                    ry = ry[keep]
                    rz = rz[keep]
            else:
                sub_pos = np.flatnonzero(in_seg)
                hit = self._eval_segment(rx[sub_pos], ry[sub_pos], rz[sub_pos], seg_idx)
                if hit.any():
                    matched_pos = sub_pos[hit]
                    block_hit[rem[matched_pos]] = True
                    new_hits += int(matched_pos.size)
                    keep = np.ones(rem.shape[0], dtype=bool)
                    keep[matched_pos] = False
                    rem = rem[keep]
                    rx = rx[keep]
                    ry = ry[keep]
                    rz = rz[keep]
        return new_hits

    def _eval_block_segments(
        self,
        cx: np.ndarray,
        cy: np.ndarray,
        cz: np.ndarray,
        q_x0: int,
        q_x1: int,
        q_y0: int,
        q_y1: int,
        q_z0: int,
        q_z1: int,
        *,
        check: Callable[[], Any] | None,
    ) -> np.ndarray:
        segs = self._segments
        assert segs is not None

        k_count = cx.shape[0]
        block_hit = np.zeros(k_count, dtype=bool)
        overlapping = np.flatnonzero(
            (segs.x0 <= q_x1)
            & (segs.x1 >= q_x0)
            & (segs.y0 <= q_y1)
            & (segs.y1 >= q_y0)
            & (segs.z0 <= q_z1)
            & (segs.z1 >= q_z0)
        )
        if not overlapping.size:
            return block_hit

        budget = [0, 0]
        bvh = self._bvh
        if bvh is None or overlapping.size <= _BVH_THRESHOLD:
            rem = np.arange(k_count, dtype=np.int32)
            self._eval_segment_list(
                cx, cy, cz, rem, block_hit, overlapping, check=check, budget=budget
            )
            return block_hit

        hits_found = 0
        stack: list[tuple[int, np.ndarray]] = [(0, np.arange(k_count, dtype=np.int32))]
        while stack:
            node_id, cand = stack.pop()
            if hits_found:
                cand = cand[~block_hit[cand]]
                if not cand.size:
                    continue
            if check is not None:
                budget[0] += 1
                budget[1] += cand.size
                if budget[0] >= _CHECK_STEP_INTERVAL or budget[1] >= _CHECK_WORK_INTERVAL:
                    budget[0] = 0
                    budget[1] = 0
                    check()

            lx = cx[cand]
            ly = cy[cand]
            lz = cz[cand]

            left = int(bvh.left[node_id])
            if left < 0:
                start = int(bvh.start[node_id])
                stop = int(bvh.stop[node_id])
                hits_found += self._eval_segment_list(
                    lx, ly, lz, cand, block_hit, range(start, stop), check=check, budget=budget
                )
                if hits_found == k_count:
                    break
                continue

            right = int(bvh.right[node_id])
            left_mask = (
                (lx >= bvh.x0[left])
                & (lx <= bvh.x1[left])
                & (ly >= bvh.y0[left])
                & (ly <= bvh.y1[left])
                & (lz >= bvh.z0[left])
                & (lz <= bvh.z1[left])
            )
            right_mask = (
                (lx >= bvh.x0[right])
                & (lx <= bvh.x1[right])
                & (ly >= bvh.y0[right])
                & (ly <= bvh.y1[right])
                & (lz >= bvh.z0[right])
                & (lz <= bvh.z1[right])
            )
            left_cand = cand if left_mask.all() else (cand[left_mask] if left_mask.any() else None)
            right_cand = (
                cand if right_mask.all() else (cand[right_mask] if right_mask.any() else None)
            )
            if left_cand is not None and right_cand is not None:
                if left_cand.size <= right_cand.size:
                    stack.append((right, right_cand))
                    stack.append((left, left_cand))
                else:
                    stack.append((left, left_cand))
                    stack.append((right, right_cand))
            elif left_cand is not None:
                stack.append((left, left_cand))
            elif right_cand is not None:
                stack.append((right, right_cand))

        return block_hit

    def contains(
        self,
        x: np.ndarray,
        y: np.ndarray,
        z: np.ndarray,
        *,
        check: Callable[[], Any] | None = None,
    ) -> np.ndarray:
        """Test 1D integer arrays of crop-local XYZ voxel centres against this brush."""
        if check is not None and not callable(check):
            raise ValueError("Cancellation check must be callable")
        if check is not None:
            check()

        for axis, arr in (("x", x), ("y", y), ("z", z)):
            if not isinstance(arr, np.ndarray) or arr.ndim != 1 or arr.dtype.kind not in "iu":
                raise ValueError(f"Crop-local {axis} coordinates must be a 1D NumPy integer vector")
        if x.shape != y.shape or x.shape != z.shape:
            raise ValueError("Crop-local x, y and z coordinate vectors must share one shape")

        total = x.shape[0]
        if total == 0:
            return np.empty(0, dtype=bool)

        out = np.zeros(total, dtype=bool)
        nx, ny, nz = self._shape_xyz
        bx_lo, bx_hi, by_lo, by_hi, bz_lo, bz_hi = self._bbox_xyz

        for start in range(0, total, _VOXEL_BLOCK):
            if start and check is not None:
                check()
            stop = min(start + _VOXEL_BLOCK, total)
            bx = x[start:stop]
            by = y[start:stop]
            bz = z[start:stop]

            x_lo, x_hi = _minmax_validate(bx, nx, "x")
            y_lo, y_hi = _minmax_validate(by, ny, "y")
            z_lo, z_hi = _minmax_validate(bz, nz, "z")

            if (
                x_hi < bx_lo
                or x_lo > bx_hi
                or y_hi < by_lo
                or y_lo > by_hi
                or z_hi < bz_lo
                or z_lo > bz_hi
            ):
                continue

            all_in_box = (
                x_lo >= bx_lo
                and x_hi <= bx_hi
                and y_lo >= by_lo
                and y_hi <= by_hi
                and z_lo >= bz_lo
                and z_hi <= bz_hi
            )
            if all_in_box:
                cx = bx.astype(np.int64, copy=False)
                cy = by.astype(np.int64, copy=False)
                cz = bz.astype(np.int64, copy=False)
                if self._singleton is not None:
                    out[start:stop] = self._eval_singleton(cx, cy, cz)
                else:
                    out[start:stop] = self._eval_block_segments(
                        cx, cy, cz, x_lo, x_hi, y_lo, y_hi, z_lo, z_hi, check=check
                    )
                continue

            in_box = (
                (bx >= bx_lo)
                & (bx <= bx_hi)
                & (by >= by_lo)
                & (by <= by_hi)
                & (bz >= bz_lo)
                & (bz <= bz_hi)
            )
            active = np.flatnonzero(in_box)
            if not active.size:
                continue
            cx = bx[active].astype(np.int64, copy=False)
            cy = by[active].astype(np.int64, copy=False)
            cz = bz[active].astype(np.int64, copy=False)
            if self._singleton is not None:
                hits = self._eval_singleton(cx, cy, cz)
            else:
                hits = self._eval_block_segments(
                    cx,
                    cy,
                    cz,
                    int(cx.min()),
                    int(cx.max()),
                    int(cy.min()),
                    int(cy.max()),
                    int(cz.min()),
                    int(cz.max()),
                    check=check,
                )
            if hits.any():
                out[start + active[hits]] = True

        return out


def prepare_brush(
    stroke: dict[str, Any],
    offset: list[int] | tuple[int, int, int],
    shape: list[int] | tuple[int, int, int],
    geometry: dict[str, Any],
) -> Brush:
    """Validate and compile one calibrated physical freehand stroke for a crop grid.

    ``offset`` and ``shape`` are positional XYZ source offset and crop dimensions
    (matching :func:`loci_engine.volume_regions.validate_sphere`). ``stroke`` must
    contain exact keys ``points_source_xyz``, ``radius`` and ``unit``.
    """
    exact_keys(stroke, set(_STROKE_FIELDS), "physical brush")
    if set(stroke) != _STROKE_FIELDS:
        raise ValueError("A brush stroke requires points_source_xyz, radius and unit")

    offset_xyz = _validate_triple(offset, "source offset", low=0)
    shape_xyz = _validate_triple(shape, "crop shape", low=1, high=_MAX_AXIS_EXTENT)
    basis, basis_inv, unit = _validate_geometry_basis(geometry, shape_xyz, stroke["unit"])

    radius_raw = stroke["radius"]
    if type(radius_raw) not in (int, float):
        raise ValueError("Brush radius must be a finite positive physical length")
    try:
        radius = float(radius_raw)
    except OverflowError as exc:
        raise ValueError("Brush radius must be a finite positive physical length") from exc
    if not math.isfinite(radius) or radius <= 0.0:
        raise ValueError("Brush radius must be a finite positive physical length")

    points = stroke["points_source_xyz"]
    if not isinstance(points, list) or not 1 <= len(points) <= MAX_BRUSH_POINTS:
        raise ValueError(
            f"Brush stroke requires between 1 and {MAX_BRUSH_POINTS} source XYZ points"
        )

    ox, oy, oz = offset_xyz
    nx, ny, nz = shape_xyz
    hi_x, hi_y, hi_z = ox + nx - 1, oy + ny - 1, oz + nz - 1

    deduped: list[tuple[int, int, int]] = []
    for pt in points:
        if not isinstance(pt, list) or len(pt) != 3:
            raise ValueError("Each brush point must be a source XYZ voxel centre")
        px = integer(pt[0], "brush point x", ox, hi_x) - ox
        py = integer(pt[1], "brush point y", oy, hi_y) - oy
        pz = integer(pt[2], "brush point z", oz, hi_z) - oz
        local = (px, py, pz)
        if not deduped or local != deduped[-1]:
            deduped.append(local)

    hx, hy, hz = _half_extents(basis_inv, radius, shape_xyz)

    if len(deduped) == 1:
        px, py, pz = deduped[0]
        bbox = (
            max(0, px - hx),
            min(nx - 1, px + hx),
            max(0, py - hy),
            min(ny - 1, py + hy),
            max(0, pz - hz),
            min(nz - 1, pz + hz),
        )
        return Brush(
            shape_xyz=shape_xyz,
            basis=basis,
            radius=radius,
            unit=unit,
            bbox_xyz=bbox,
            singleton=(px, py, pz),
            segments=None,
            bvh=None,
        )

    # Canonicalize undirected segments so duplicates and reversals collapse exactly.
    seen: set[tuple[tuple[int, int, int], tuple[int, int, int]]] = set()
    canon_a: list[tuple[int, int, int]] = []
    canon_b: list[tuple[int, int, int]] = []
    for start_pt, end_pt in zip(deduped, deduped[1:], strict=False):
        pair = (start_pt, end_pt) if start_pt < end_pt else (end_pt, start_pt)
        if pair not in seen:
            seen.add(pair)
            canon_a.append(pair[0])
            canon_b.append(pair[1])

    pts_a = np.asarray(canon_a, dtype=np.int64)
    pts_b = np.asarray(canon_b, dtype=np.int64)
    seg_ax, seg_ay, seg_az = pts_a[:, 0].copy(), pts_a[:, 1].copy(), pts_a[:, 2].copy()
    seg_bx, seg_by, seg_bz = pts_b[:, 0].copy(), pts_b[:, 1].copy(), pts_b[:, 2].copy()

    dvx = (seg_bx - seg_ax).astype(np.float64)
    dvy = (seg_by - seg_ay).astype(np.float64)
    dvz = (seg_bz - seg_az).astype(np.float64)
    with np.errstate(over="ignore", invalid="ignore"):
        dx = float(basis[0, 0]) * dvx + float(basis[0, 1]) * dvy + float(basis[0, 2]) * dvz
        dy = float(basis[1, 0]) * dvx + float(basis[1, 1]) * dvy + float(basis[1, 2]) * dvz
        dz = float(basis[2, 0]) * dvx + float(basis[2, 1]) * dvy + float(basis[2, 2]) * dvz
        seg_len = np.hypot(np.hypot(dx, dy), dz)
        if not (
            np.isfinite(dx).all()
            and np.isfinite(dy).all()
            and np.isfinite(dz).all()
            and np.isfinite(seg_len).all()
            and np.all(seg_len > 0.0)
            and np.all(0.5 * seg_len > 0.0)
        ):
            raise ValueError("Brush segment length must be finite and positive")
        seg_tx = dx / seg_len
        seg_ty = dy / seg_len
        seg_tz = dz / seg_len
        if not (
            np.isfinite(seg_tx).all() and np.isfinite(seg_ty).all() and np.isfinite(seg_tz).all()
        ):
            raise ValueError("Brush segment tangent exceeded finite range")

    seg_x0 = np.maximum(0, np.minimum(seg_ax, seg_bx) - hx)
    seg_x1 = np.minimum(nx - 1, np.maximum(seg_ax, seg_bx) + hx)
    seg_y0 = np.maximum(0, np.minimum(seg_ay, seg_by) - hy)
    seg_y1 = np.minimum(ny - 1, np.maximum(seg_ay, seg_by) + hy)
    seg_z0 = np.maximum(0, np.minimum(seg_az, seg_bz) - hz)
    seg_z1 = np.minimum(nz - 1, np.maximum(seg_az, seg_bz) + hz)

    bvh: _Bvh | None = None
    if seg_ax.shape[0] > _BVH_THRESHOLD:
        cent2 = (seg_ax + seg_bx, seg_ay + seg_by, seg_az + seg_bz)
        order, bvh = _build_bvh(seg_x0, seg_x1, seg_y0, seg_y1, seg_z0, seg_z1, cent2)
        seg_ax, seg_ay, seg_az = seg_ax[order], seg_ay[order], seg_az[order]
        seg_bx, seg_by, seg_bz = seg_bx[order], seg_by[order], seg_bz[order]
        seg_tx, seg_ty, seg_tz = seg_tx[order], seg_ty[order], seg_tz[order]
        seg_len = seg_len[order]
        seg_x0, seg_x1 = seg_x0[order], seg_x1[order]
        seg_y0, seg_y1 = seg_y0[order], seg_y1[order]
        seg_z0, seg_z1 = seg_z0[order], seg_z1[order]

    segments = _Segments(
        ax=seg_ax,
        ay=seg_ay,
        az=seg_az,
        bx=seg_bx,
        by=seg_by,
        bz=seg_bz,
        tx=seg_tx,
        ty=seg_ty,
        tz=seg_tz,
        length=seg_len,
        x0=seg_x0,
        x1=seg_x1,
        y0=seg_y0,
        y1=seg_y1,
        z0=seg_z0,
        z1=seg_z1,
    )
    for field_name in segments.__slots__:
        getattr(segments, field_name).flags.writeable = False

    bbox = (
        int(seg_x0.min()),
        int(seg_x1.max()),
        int(seg_y0.min()),
        int(seg_y1.max()),
        int(seg_z0.min()),
        int(seg_z1.max()),
    )
    return Brush(
        shape_xyz=shape_xyz,
        basis=basis,
        radius=radius,
        unit=unit,
        bbox_xyz=bbox,
        singleton=None,
        segments=segments,
        bvh=bvh,
    )
