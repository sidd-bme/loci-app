"""Oracle, boundary, numerical-safety, cancellation and synthetic budget checks for volume_brush."""

from __future__ import annotations

import copy
import math
import time
import tracemalloc

import numpy as np
import pytest

from loci_engine.quantitative import Geometry
from loci_engine.volume_brush import MAX_BRUSH_POINTS, Brush, prepare_brush
from loci_engine.volume_regions import sphere_contains, validate_sphere

# Orthogonal X, Y, Z step lengths 2, 3, 5 after rotation, translation and Z reflection.
ROTATED_REFLECTED_GRID = Geometry(
    "ZYX",
    ((1.2, -2.4, 0.0, 11.0), (1.6, 1.8, 0.0, -8.0), (0.0, 0.0, -5.0, 7.0), (0.0, 0.0, 0.0, 1.0)),
    "um",
)


def _rotation_matrix_3d(seed: int) -> np.ndarray:
    rng = np.random.default_rng(seed)
    q, r = np.linalg.qr(rng.standard_normal((3, 3)))
    signs = np.sign(np.diag(r))
    signs[signs == 0] = 1.0
    q = q * signs
    if np.linalg.det(q) < 0:
        q[:, 0] *= -1.0
    return q


def _make_geometry(
    spacing_xyz: tuple[float, float, float],
    *,
    rotation: np.ndarray | None = None,
    origin: tuple[float, float, float] = (0.0, 0.0, 0.0),
    unit: str = "um",
    frame: str = "image",
) -> dict:
    rot = (
        np.eye(3, dtype=np.float64) if rotation is None else np.asarray(rotation, dtype=np.float64)
    )
    basis = rot @ np.diag(np.asarray(spacing_xyz, dtype=np.float64))
    affine = np.eye(4, dtype=np.float64)
    affine[:3, :3] = basis
    affine[:3, 3] = np.asarray(origin, dtype=np.float64)
    return {
        "axes": "ZYX",
        "affine": affine.tolist(),
        "unit": unit,
        "frame": frame,
    }


def _oracle_contains(
    points_source_xyz: list[list[int]],
    radius: float,
    offset_xyz: tuple[int, int, int] | list[int],
    geometry: dict,
    x: np.ndarray,
    y: np.ndarray,
    z: np.ndarray,
) -> np.ndarray:
    """Independent float64 Euclidean segment-union oracle using scale-safe displacements."""
    basis = np.asarray(geometry["affine"], dtype=np.float64)[:3, :3]
    ox, oy, oz = offset_xyz
    pts = [(p[0] - ox, p[1] - oy, p[2] - oz) for p in points_source_xyz]
    vx = x.astype(np.int64)
    vy = y.astype(np.int64)
    vz = z.astype(np.int64)
    hit = np.zeros(vx.shape[0], dtype=bool)

    if len(pts) == 1:
        ax, ay, az = pts[0]
        dv = np.stack((vx - ax, vy - ay, vz - az), axis=1).astype(np.float64)
        w = dv @ basis.T
        dist = np.hypot(np.hypot(w[:, 0], w[:, 1]), w[:, 2])
        return dist <= float(radius)

    for (ax, ay, az), (bx, by, bz) in zip(pts, pts[1:], strict=False):
        if (ax, ay, az) == (bx, by, bz):
            dv = np.stack((vx - ax, vy - ay, vz - az), axis=1).astype(np.float64)
            w = dv @ basis.T
            dist = np.hypot(np.hypot(w[:, 0], w[:, 1]), w[:, 2])
            hit |= dist <= float(radius)
            continue

        d = basis @ np.array([float(bx - ax), float(by - ay), float(bz - az)], dtype=np.float64)
        seg_len = math.hypot(float(d[0]), float(d[1]), float(d[2]))
        d_hat = d / seg_len
        dv_a = np.stack((vx - ax, vy - ay, vz - az), axis=1).astype(np.float64)
        u = dv_a @ basis.T
        proj = u @ d_hat
        t = np.clip(proj / seg_len, 0.0, 1.0)
        # Re-anchor past midpoint to avoid cancellation on long segments near endpoint b.
        dv_b = np.stack((vx - bx, vy - by, vz - bz), axis=1).astype(np.float64)
        w_b = dv_b @ basis.T
        s_b = np.clip(-(w_b @ d_hat), 0.0, seg_len)
        res_a = u - (np.clip(proj, 0.0, seg_len))[:, None] * d_hat[None, :]
        res_b = w_b + s_b[:, None] * d_hat[None, :]
        res = np.where((t > 0.5)[:, None], res_b, res_a)
        dist = np.hypot(np.hypot(res[:, 0], res[:, 1]), res[:, 2])
        hit |= dist <= float(radius)
    return hit


def _world_coordinate_oracle(
    points_source_xyz: list[list[int]],
    radius: float,
    offset_xyz: tuple[int, int, int] | list[int],
    geometry: dict,
    x: np.ndarray,
    y: np.ndarray,
    z: np.ndarray,
) -> np.ndarray:
    """Direct world-coordinate (B @ v + t) oracle for moderate origins."""
    affine = np.asarray(geometry["affine"], dtype=np.float64)
    basis, origin = affine[:3, :3], affine[:3, 3]
    ox, oy, oz = offset_xyz
    v_world = np.stack((x, y, z), axis=1).astype(np.float64) @ basis.T + origin
    p_world = [
        basis @ np.array([p[0] - ox, p[1] - oy, p[2] - oz], dtype=np.float64) + origin
        for p in points_source_xyz
    ]
    hit = np.zeros(len(x), dtype=bool)
    if len(p_world) == 1:
        return np.linalg.norm(v_world - p_world[0], axis=1) <= float(radius)
    for wa, wb in zip(p_world, p_world[1:], strict=False):
        seg = wb - wa
        denom = float(np.dot(seg, seg))
        if denom == 0.0:
            dist = np.linalg.norm(v_world - wa, axis=1)
        else:
            t = np.clip(((v_world - wa) @ seg) / denom, 0.0, 1.0)
            nearest = wa + t[:, None] * seg[None, :]
            dist = np.linalg.norm(v_world - nearest, axis=1)
        hit |= dist <= float(radius)
    return hit


def _full_grid_coords(shape_xyz: tuple[int, int, int]) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    nx, ny, nz = shape_xyz
    z, y, x = np.indices((nz, ny, nx), dtype=np.int64)
    return x.ravel(), y.ravel(), z.ravel()


@pytest.mark.parametrize(
    ("geometry", "offset", "shape", "local_center", "radius"),
    [
        (_make_geometry((1.0, 1.0, 1.0)), (0, 0, 0), (11, 12, 9), (5, 6, 4), 2.5),
        (_make_geometry((0.5, 1.5, 2.5)), (12, 8, 3), (14, 11, 8), (6, 5, 3), 2.5),
        (ROTATED_REFLECTED_GRID.to_dict(), (17, 23, 41), (10, 9, 7), (4, 5, 3), 5.0),
        (
            _make_geometry(
                (0.4, 1.2, 2.1), rotation=_rotation_matrix_3d(13), origin=(5.0, -7.0, 3.0)
            ),
            (3, 5, 2),
            (12, 10, 8),
            (5, 4, 4),
            3.1,
        ),
    ],
)
def test_singleton_parity_with_volume_regions_sphere(geometry, offset, shape, local_center, radius):
    center_source = [o + c for o, c in zip(offset, local_center, strict=True)]
    sphere = {
        "name": "Parity",
        "center_source_xyz": center_source,
        "radius": radius,
        "unit": geometry["unit"],
        "rule": "any",
    }
    validate_sphere(sphere, offset, shape, geometry)

    basis = np.asarray(geometry["affine"], dtype=np.float64)[:3, :3]
    x, y, z = _full_grid_coords(shape)
    expected = sphere_contains(
        basis, x - local_center[0], y - local_center[1], z - local_center[2], radius
    )

    for repeat in (1, 3, MAX_BRUSH_POINTS):
        stroke = {
            "points_source_xyz": [list(center_source) for _ in range(repeat)],
            "radius": radius,
            "unit": geometry["unit"],
        }
        brush = prepare_brush(stroke, offset, shape, geometry)
        assert isinstance(brush, Brush)
        z0, z1 = brush.z_bounds
        assert type(z0) is int and type(z1) is int
        assert 0 <= z0 < z1 <= shape[2]
        assert np.all((z[expected] >= z0) & (z[expected] < z1))

        got = brush.contains(x, y, z)
        assert got.dtype == np.bool_ and got.shape == x.shape
        np.testing.assert_array_equal(got, expected)

        # Sparse unordered subset parity.
        rng = np.random.default_rng(100 + repeat)
        pick = rng.choice(x.size, size=min(128, x.size), replace=False)
        np.testing.assert_array_equal(brush.contains(x[pick], y[pick], z[pick]), expected[pick])


@pytest.mark.parametrize(
    ("name", "geometry"),
    [
        ("anisotropic", _make_geometry((0.25, 1.5, 3.5), origin=(10.0, -4.0, 2.5))),
        ("rotated_reflected", ROTATED_REFLECTED_GRID.to_dict()),
        (
            "euler_3d_rotated",
            _make_geometry(
                (0.4, 1.1, 2.7),
                rotation=_rotation_matrix_3d(42),
                origin=(-12.5, 33.0, 8.25),
                unit="mm",
                frame="LPS",
            ),
        ),
        (
            "near_orthogonal_1e-8",
            {
                "axes": "ZYX",
                "unit": "um",
                "frame": "image",
                "affine": [
                    [0.5, 1e-8, 0.0, 1.0],
                    [0.0, 1.2, -1e-8, -2.0],
                    [0.0, 0.0, 2.0, 3.0],
                    [0.0, 0.0, 0.0, 1.0],
                ],
            },
        ),
    ],
)
def test_anisotropic_rotated_and_offset_strokes_match_oracles(name, geometry):
    offset = (17, 23, 41)
    shape = (14, 13, 10)
    x, y, z = _full_grid_coords(shape)
    rng = np.random.default_rng(sum(ord(c) for c in name))

    for num_points, radius in ((2, 2.3), (6, 3.1), (25, 1.9)):
        pts = [
            [
                int(offset[0] + rng.integers(1, shape[0] - 1)),
                int(offset[1] + rng.integers(1, shape[1] - 1)),
                int(offset[2] + rng.integers(1, shape[2] - 1)),
            ]
            for _ in range(num_points)
        ]
        stroke = {"points_source_xyz": pts, "radius": radius, "unit": geometry["unit"]}
        brush = prepare_brush(stroke, offset, shape, geometry)
        got = brush.contains(x, y, z)
        expected = _oracle_contains(pts, radius, offset, geometry, x, y, z)
        world_expected = _world_coordinate_oracle(pts, radius, offset, geometry, x, y, z)
        np.testing.assert_array_equal(got, expected)
        np.testing.assert_array_equal(got, world_expected)

        z0, z1 = brush.z_bounds
        assert 0 <= z0 < z1 <= shape[2]
        assert np.all((z[got] >= z0) & (z[got] < z1))


def test_exact_boundary_points_endpoints_interior_and_long_rotated_segment():
    # Exact 3-4-5 rotated grid: X step = 2.0, Y step = 3.0, Z step = 5.0.
    geometry = ROTATED_REFLECTED_GRID.to_dict()
    offset = (5, 7, 9)
    shape = (10020, 20, 10)
    a_local = (5, 10, 4)
    b_local = (10005, 10, 4)  # 10,000-voxel segment along rotated X axis (length 20,000 um)
    stroke = {
        "points_source_xyz": [
            [offset[0] + a_local[0], offset[1] + a_local[1], offset[2] + a_local[2]],
            [offset[0] + b_local[0], offset[1] + b_local[1], offset[2] + b_local[2]],
        ],
        "radius": 3.0,  # Exact Y step = 3.0 um
        "unit": "um",
    }
    brush = prepare_brush(stroke, offset, shape, geometry)

    # Probe exact boundary points around endpoint a, interior midpoint, and endpoint b.
    probes = [
        # Endpoint a cap: distance 0, 2 (in), 3 (boundary in Y), 4 (out in -X), 5 (out in Z).
        (5, 10, 4, True),
        (4, 10, 4, True),  # 2.0 <= 3.0
        (3, 10, 4, False),  # 4.0 > 3.0
        (5, 11, 4, True),  # exact 3.0 <= 3.0
        (5, 9, 4, True),  # exact 3.0 <= 3.0
        (5, 12, 4, False),  # 6.0 > 3.0
        (5, 10, 5, False),  # 5.0 > 3.0
        # Interior midpoint: exact perpendicular distance 3.0 -> True; 6.0 -> False.
        (5005, 10, 4, True),
        (5005, 11, 4, True),
        (5005, 9, 4, True),
        (5005, 12, 4, False),
        # Endpoint b cap (10,000 voxels from a): zero cancellation at exact boundary 3.0!
        (10005, 10, 4, True),
        (10006, 10, 4, True),  # 2.0 <= 3.0
        (10007, 10, 4, False),  # 4.0 > 3.0
        (10005, 11, 4, True),  # exact 3.0 <= 3.0
        (10005, 9, 4, True),  # exact 3.0 <= 3.0
        (10005, 12, 4, False),  # 6.0 > 3.0
        (10005, 10, 3, False),  # 5.0 > 3.0
    ]
    px = np.array([p[0] for p in probes], dtype=np.int64)
    py = np.array([p[1] for p in probes], dtype=np.int64)
    pz = np.array([p[2] for p in probes], dtype=np.int64)
    expected = np.array([p[3] for p in probes], dtype=bool)
    np.testing.assert_array_equal(brush.contains(px, py, pz), expected)

    # Just below exact boundary radius 3.0 -> Y-shifted points become False; segment stays True.
    tight_brush = prepare_brush({**stroke, "radius": 3.0 - 1e-9}, offset, shape, geometry)
    got_tight = tight_brush.contains(px, py, pz)
    assert got_tight[0] and got_tight[1] and got_tight[7] and got_tight[11] and got_tight[12]
    assert not got_tight[3] and not got_tight[4] and not got_tight[8] and not got_tight[14]


def test_tiny_radius_avoids_squared_underflow_false_positives():
    geometry = _make_geometry((0.5, 0.5, 0.5))
    shape = (10, 10, 10)
    stroke = {
        "points_source_xyz": [[2, 5, 5], [8, 5, 5]],
        "radius": 1e-200,
        "unit": "um",
    }
    brush = prepare_brush(stroke, (0, 0, 0), shape, geometry)
    x, y, z = _full_grid_coords(shape)
    got = brush.contains(x, y, z)
    expected = (y == 5) & (z == 5) & (x >= 2) & (x <= 8)
    np.testing.assert_array_equal(got, expected)
    assert int(got.sum()) == 7

    # Also verify exact lattice collinearity under 3D rotation at tiny radius (1e-200).
    rot_geom = _make_geometry((0.4, 1.1, 2.7), rotation=_rotation_matrix_3d(42))
    diag_shape = (10, 12, 14)
    diag_brush = prepare_brush(
        {"points_source_xyz": [[0, 0, 0], [6, 9, 12]], "radius": 1e-200, "unit": "um"},
        (0, 0, 0),
        diag_shape,
        rot_geom,
    )
    dx, dy, dz = _full_grid_coords(diag_shape)
    diag_got = diag_brush.contains(dx, dy, dz)
    on_pts = {(0, 0, 0), (2, 3, 4), (4, 6, 8), (6, 9, 12)}
    diag_expected = np.array(
        [(int(a), int(b), int(c)) in on_pts for a, b, c in zip(dx, dy, dz, strict=True)],
        dtype=bool,
    )
    np.testing.assert_array_equal(diag_got, diag_expected)
    assert int(diag_got.sum()) == 4


def test_duplicates_reversals_and_starburst_bvh():
    geometry = _make_geometry((0.75, 1.25, 2.0), rotation=_rotation_matrix_3d(7))
    offset = (4, 6, 8)
    shape = (16, 15, 12)
    x, y, z = _full_grid_coords(shape)

    base_pts = [[6, 8, 10], [10, 9, 10], [12, 13, 12], [14, 14, 15], [16, 11, 14]]
    with_dups = [
        base_pts[0],
        base_pts[0],
        base_pts[1],
        base_pts[1],
        base_pts[2],
        base_pts[1],
        base_pts[2],
        base_pts[3],
        base_pts[4],
        base_pts[3],
        base_pts[2],
    ]
    reversed_pts = list(reversed(base_pts))

    b_base = prepare_brush(
        {"points_source_xyz": base_pts, "radius": 2.2, "unit": "um"}, offset, shape, geometry
    )
    b_dups = prepare_brush(
        {"points_source_xyz": with_dups, "radius": 2.2, "unit": "um"}, offset, shape, geometry
    )
    b_rev = prepare_brush(
        {"points_source_xyz": reversed_pts, "radius": 2.2, "unit": "um"}, offset, shape, geometry
    )

    m_base = b_base.contains(x, y, z)
    np.testing.assert_array_equal(b_dups.contains(x, y, z), m_base)
    np.testing.assert_array_equal(b_rev.contains(x, y, z), m_base)
    np.testing.assert_array_equal(
        m_base, _oracle_contains(base_pts, 2.2, offset, geometry, x, y, z)
    )

    # Long BVH stroke (> 16 unique segments) reversal invariance + oracle parity.
    rng = np.random.default_rng(77)
    long_pts = [
        [
            int(offset[0] + rng.integers(0, shape[0])),
            int(offset[1] + rng.integers(0, shape[1])),
            int(offset[2] + rng.integers(0, shape[2])),
        ]
        for _ in range(48)
    ]
    b_fwd = prepare_brush(
        {"points_source_xyz": long_pts, "radius": 1.8, "unit": "um"}, offset, shape, geometry
    )
    b_bwd = prepare_brush(
        {"points_source_xyz": list(reversed(long_pts)), "radius": 1.8, "unit": "um"},
        offset,
        shape,
        geometry,
    )
    m_fwd = b_fwd.contains(x, y, z)
    np.testing.assert_array_equal(b_bwd.contains(x, y, z), m_fwd)
    np.testing.assert_array_equal(m_fwd, _oracle_contains(long_pts, 1.8, offset, geometry, x, y, z))

    # Starburst: > 16 segments all sharing the exact same midpoint (exercises zero-span BVH split).
    cx, cy, cz = offset[0] + 8, offset[1] + 7, offset[2] + 6
    star_pts = [[cx, cy, cz]]
    for dx in (-3, -1, 1, 3):
        for dy in (-3, -1, 1, 3):
            for dz in (-2, 2):
                star_pts.extend([[cx + dx, cy + dy, cz + dz], [cx - dx, cy - dy, cz - dz]])
    star_pts = star_pts[:60]
    b_star = prepare_brush(
        {"points_source_xyz": star_pts, "radius": 1.3, "unit": "um"}, offset, shape, geometry
    )
    np.testing.assert_array_equal(
        b_star.contains(x, y, z), _oracle_contains(star_pts, 1.3, offset, geometry, x, y, z)
    )


def test_large_origins_large_offsets_and_extreme_scales():
    rot = _rotation_matrix_3d(99)
    shape = (12, 11, 9)
    x, y, z = _full_grid_coords(shape)
    local_pts = [[2, 3, 2], [5, 7, 4], [9, 6, 7]]

    # 1. Huge physical origins cancel identically.
    g_zero = _make_geometry((0.5, 1.25, 2.5), rotation=rot, origin=(0.0, 0.0, 0.0))
    g_huge_origin = _make_geometry((0.5, 1.25, 2.5), rotation=rot, origin=(1e15, -2e15, 3e15))
    g_extreme_origin = _make_geometry((0.5, 1.25, 2.5), rotation=rot, origin=(1e300, -1e300, 1e300))
    ref = prepare_brush(
        {"points_source_xyz": local_pts, "radius": 2.4, "unit": "um"}, (0, 0, 0), shape, g_zero
    ).contains(x, y, z)
    for geom in (g_huge_origin, g_extreme_origin):
        got = prepare_brush(
            {"points_source_xyz": local_pts, "radius": 2.4, "unit": "um"}, (0, 0, 0), shape, geom
        ).contains(x, y, z)
        np.testing.assert_array_equal(got, ref)

    # 2. Huge source offsets cancel identically in integer subtraction.
    huge_offset = (10**15, 10**14, 10**16)
    shifted_pts = [
        [p[0] + huge_offset[0], p[1] + huge_offset[1], p[2] + huge_offset[2]] for p in local_pts
    ]
    got_offset = prepare_brush(
        {"points_source_xyz": shifted_pts, "radius": 2.4, "unit": "um"},
        huge_offset,
        shape,
        g_huge_origin,
    ).contains(x, y, z)
    np.testing.assert_array_equal(got_offset, ref)

    # 3. Very large crop shape with sparse probes near the stroke and far corners.
    big_shape = (10**9, 10**9, 10**9)
    anchor = 5 * 10**8
    big_pts = [[anchor, anchor, anchor], [anchor + 4, anchor + 2, anchor + 1]]
    big_brush = prepare_brush(
        {"points_source_xyz": big_pts, "radius": 2.4, "unit": "um"}, (0, 0, 0), big_shape, g_zero
    )
    assert big_brush.z_bounds[0] >= anchor - 5 and big_brush.z_bounds[1] <= anchor + 6
    px = np.array(
        [0, anchor, anchor + 2, anchor + 4, anchor + 20, big_shape[0] - 1], dtype=np.int64
    )
    py = np.array(
        [0, anchor, anchor + 1, anchor + 2, anchor + 20, big_shape[1] - 1], dtype=np.int64
    )
    pz = np.array(
        [0, anchor, anchor + 1, anchor + 1, anchor + 20, big_shape[2] - 1], dtype=np.int64
    )
    np.testing.assert_array_equal(
        big_brush.contains(px, py, pz),
        _oracle_contains(big_pts, 2.4, (0, 0, 0), g_zero, px, py, pz),
    )

    # 4. Very small spacing (det == 1e-15) and large spacing (1e50) with proportional radii.
    for scale in (1e-5, 1e9, 1e50):
        g_scaled = _make_geometry((scale, 2.0 * scale, 3.0 * scale), rotation=rot)
        r_scaled = 2.5 * scale
        got_scaled = prepare_brush(
            {"points_source_xyz": local_pts, "radius": r_scaled, "unit": "um"},
            (0, 0, 0),
            shape,
            g_scaled,
        ).contains(x, y, z)
        exp_scaled = _oracle_contains(local_pts, r_scaled, (0, 0, 0), g_scaled, x, y, z)
        np.testing.assert_array_equal(got_scaled, exp_scaled)

    # 5. Huge radius (1e200 and 1e308) covers entire crop without overflow.
    for huge_r in (1e200, 1e308):
        b_huge = prepare_brush(
            {"points_source_xyz": local_pts, "radius": huge_r, "unit": "um"},
            (0, 0, 0),
            shape,
            g_zero,
        )
        assert b_huge.z_bounds == (0, shape[2])
        assert b_huge.contains(x, y, z).all()

    # 6. High anisotropy (1e-4 vs 1e4, condition number 1e8) with rotation.
    g_aniso = _make_geometry((1e-4, 1.0, 1e4), rotation=rot)
    b_aniso = prepare_brush(
        {"points_source_xyz": [[2, 5, 4], [8, 5, 4]], "radius": 1.5, "unit": "um"},
        (0, 0, 0),
        shape,
        g_aniso,
    )
    np.testing.assert_array_equal(
        b_aniso.contains(x, y, z),
        _oracle_contains([[2, 5, 4], [8, 5, 4]], 1.5, (0, 0, 0), g_aniso, x, y, z),
    )


def test_random_chunks_sparse_unordered_dtypes_and_streaming_parity():
    geometry = _make_geometry((0.5, 1.25, 2.25), rotation=_rotation_matrix_3d(2026))
    offset = (10, 20, 30)
    shape = (20, 18, 12)  # XYZ -> ZYX = (12, 18, 20)
    nx, ny, nz = shape
    rng = np.random.default_rng(31415)

    # Stroke of 36 points exercises BVH; also test a short 5-point stroke.
    for n_pts in (5, 36):
        pts = [
            [
                int(offset[0] + rng.integers(1, nx - 1)),
                int(offset[1] + rng.integers(1, ny - 1)),
                int(offset[2] + rng.integers(1, nz - 1)),
            ]
            for _ in range(n_pts)
        ]
        stroke = {"points_source_xyz": pts, "radius": 2.3, "unit": "um"}
        stroke_copy = copy.deepcopy(stroke)
        brush = prepare_brush(stroke, offset, shape, geometry)
        # Mutate caller's input after prepare_brush to verify immutability.
        stroke["points_source_xyz"][0][0] = 0
        stroke["radius"] = 999.0

        gx, gy, gz = _full_grid_coords(shape)
        expected_flat = _oracle_contains(
            stroke_copy["points_source_xyz"], 2.3, offset, geometry, gx, gy, gz
        )

        # Simulate volume_contacts._rewrite C-order streaming with arbitrary chunk seams.
        labels = rng.choice(np.array([0, 7, 19], dtype=np.uint32), size=(nz, ny, nx))
        flat_labels = labels.ravel()
        expected_rewrite = flat_labels.copy()
        expected_rewrite[(flat_labels == 7) & expected_flat] = 19

        z0, z1 = brush.z_bounds
        plane = nx * ny
        for chunk_size in (1, 7, 19, 113, 1024, 4096):
            rewritten = flat_labels.copy()
            for start in range(0, flat_labels.size, chunk_size):
                stop = min(start + chunk_size, flat_labels.size)
                if start < z1 * plane and stop > z0 * plane:
                    values = rewritten[start:stop]
                    indices = np.flatnonzero(values == 7)
                    if indices.size:
                        absolute = indices + start
                        row, cx = np.divmod(absolute, nx)
                        cz, cy = np.divmod(row, ny)
                        mask = brush.contains(cx, cy, cz)
                        values[indices[mask]] = 19
            np.testing.assert_array_equal(rewritten, expected_rewrite)

        # Sparse unordered with repeats across > _VOXEL_BLOCK (150,000 candidates).
        n_sparse = 150_000
        pick = rng.integers(0, gx.size, size=n_sparse)
        sx, sy, sz = gx[pick], gy[pick], gz[pick]
        got_sparse = brush.contains(sx, sy, sz)
        np.testing.assert_array_equal(got_sparse, expected_flat[pick])
        # Mutating returned mask does not corrupt brush.
        got_sparse[:] = False
        np.testing.assert_array_equal(
            brush.contains(sx[:64], sy[:64], sz[:64]), expected_flat[pick[:64]]
        )

    # All NumPy integer dtypes, big-endian, strided, read-only, and empty vectors.
    small_brush = prepare_brush(
        {"points_source_xyz": [[12, 22, 32], [16, 25, 34]], "radius": 2.0, "unit": "um"},
        offset,
        shape,
        geometry,
    )
    sample_x = np.array([2, 6, 0, 19, 4, 3], dtype=np.int64)
    sample_y = np.array([2, 5, 0, 17, 4, 3], dtype=np.int64)
    sample_z = np.array([2, 4, 0, 11, 3, 2], dtype=np.int64)
    ref_small = small_brush.contains(sample_x, sample_y, sample_z)

    for dtype in (
        np.int8,
        np.int16,
        np.int32,
        np.int64,
        np.uint8,
        np.uint16,
        np.uint32,
        np.uint64,
        ">i4",
    ):
        ax = np.asarray(sample_x, dtype=dtype)
        ay = np.asarray(sample_y, dtype=dtype)
        az = np.asarray(sample_z, dtype=dtype)
        ax.flags.writeable = False
        ay.flags.writeable = False
        az.flags.writeable = False
        np.testing.assert_array_equal(small_brush.contains(ax, ay, az), ref_small)

    # Strided non-contiguous views.
    np.testing.assert_array_equal(
        small_brush.contains(sample_x[::-2], sample_y[::-2], sample_z[::-2]), ref_small[::-2]
    )
    # Empty 1D integer vectors.
    empty = np.array([], dtype=np.int32)
    res_empty = small_brush.contains(empty, empty, empty)
    assert res_empty.dtype == np.bool_ and res_empty.shape == (0,)


def test_rejects_malformed_out_of_bounds_uncalibrated_and_unsafe_inputs():
    geometry = _make_geometry((0.5, 1.0, 2.0))
    offset = [2, 3, 4]
    shape = [6, 7, 8]
    valid_stroke = {
        "points_source_xyz": [[3, 4, 5], [5, 6, 7]],
        "radius": 1.5,
        "unit": "um",
    }
    brush = prepare_brush(valid_stroke, offset, shape, geometry)

    # Stroke container / key errors.
    for bad_stroke in (
        None,
        [],
        {"points_source_xyz": [[3, 4, 5]], "radius": 1.5},
        {**valid_stroke, "extra": 1},
        {**valid_stroke, "name": "nope"},
        {**valid_stroke, "rule": "any"},
    ):
        with pytest.raises(ValueError):
            prepare_brush(bad_stroke, offset, shape, geometry)  # type: ignore[arg-type]

    # Invalid points_source_xyz.
    for bad_pts in (
        [],
        [[3, 4, 5]] * (MAX_BRUSH_POINTS + 1),
        ((3, 4, 5),),
        np.array([[3, 4, 5]]),
        [(3, 4, 5)],
        [[3, 4]],
        [[3, 4, 5, 6]],
        [[3.0, 4, 5]],
        [[True, 4, 5]],
        [[3, "4", 5]],
        [[1, 4, 5]],  # below offset x
        [[8, 4, 5]],  # == offset x + shape x (out of bounds)
        [[3, 2, 5]],  # below offset y
        [[3, 10, 5]],  # == offset y + shape y
        [[3, 4, 3]],  # below offset z
        [[3, 4, 12]],  # == offset z + shape z
    ):
        with pytest.raises(ValueError):
            prepare_brush({**valid_stroke, "points_source_xyz": bad_pts}, offset, shape, geometry)

    # Invalid radius & unit.
    for bad_radius in (
        0,
        0.0,
        -0.0,
        -1.0,
        float("nan"),
        float("inf"),
        float("-inf"),
        True,
        False,
        "1.5",
        None,
        10**400,
        np.float64(1.0),
    ):
        with pytest.raises(ValueError):
            prepare_brush({**valid_stroke, "radius": bad_radius}, offset, shape, geometry)
    for bad_unit in ("pixel", "mm", "cm", "", None, ["um"]):
        with pytest.raises(ValueError):
            prepare_brush({**valid_stroke, "unit": bad_unit}, offset, shape, geometry)

    # Invalid offset & shape.
    for bad_offset in (
        [0, 0],
        [0, 0, 0, 0],
        [-1, 0, 0],
        [0, True, 0],
        [0, 1.0, 0],
        np.array([0, 0, 0]),
    ):
        with pytest.raises(ValueError):
            prepare_brush(valid_stroke, bad_offset, shape, geometry)  # type: ignore[arg-type]
    for bad_shape in ([1, 1], [0, 5, 5], [-1, 5, 5], [5, False, 5], [5.0, 5, 5], [2**53 + 1, 5, 5]):
        with pytest.raises(ValueError):
            prepare_brush(valid_stroke, offset, bad_shape, geometry)  # type: ignore[arg-type]

    # Invalid / uncalibrated / sheared / numerically unsafe geometry.
    sheared = copy.deepcopy(geometry)
    sheared["affine"][0][1] = 0.25
    singular = copy.deepcopy(geometry)
    singular["affine"][2][2] = 0.0
    nonfinite = copy.deepcopy(geometry)
    nonfinite["affine"][0][0] = float("nan")
    bad_last_row = copy.deepcopy(geometry)
    bad_last_row["affine"][3][0] = 1.0
    bool_affine = copy.deepcopy(geometry)
    bool_affine["affine"][0][0] = True
    str_affine = copy.deepcopy(geometry)
    str_affine["affine"][0][0] = "1.0"
    huge_int_affine = copy.deepcopy(geometry)
    huge_int_affine["affine"][0][0] = 10**400
    overflow_det = _make_geometry((1e150, 1e150, 1e150))
    overflow_norm = _make_geometry((1e200, 1e-100, 1e-100))
    unhashable_axes = {**geometry, "axes": ["ZYX"]}

    for bad_geom in (
        None,
        Geometry.diagonal((1.0, 1.0, 1.0), "um"),  # must be dict
        {**geometry, "unit": "pixel"},
        {**geometry, "axes": "YX"},
        {**geometry, "frame": "MNI"},
        {**geometry, "extra": True},
        {k: v for k, v in geometry.items() if k != "affine"},
        sheared,
        singular,
        nonfinite,
        bad_last_row,
        bool_affine,
        str_affine,
        huge_int_affine,
        overflow_det,
        overflow_norm,
        unhashable_axes,
    ):
        with pytest.raises(ValueError):
            prepare_brush(valid_stroke, offset, shape, bad_geom)  # type: ignore[arg-type]

    # Invalid brush.contains arguments.
    ok = np.array([0, 1], dtype=np.int64)
    for args in (
        ([0, 1], ok, ok),  # Python list
        (
            np.array(0, dtype=np.int64),
            np.array(0, dtype=np.int64),
            np.array(0, dtype=np.int64),
        ),  # 0D
        (
            np.zeros((2, 1), dtype=np.int64),
            np.zeros((2, 1), dtype=np.int64),
            np.zeros((2, 1), dtype=np.int64),
        ),  # 2D
        (np.array([0], dtype=np.int64), ok, ok),  # mismatched shape
        (np.array([0.0, 1.0]), ok, ok),  # float
        (np.array([False, True]), ok, ok),  # bool
        (np.array(["0", "1"]), ok, ok),  # str
        (np.array([-1, 0], dtype=np.int64), ok, ok),  # out-of-bounds negative
        (np.array([6, 0], dtype=np.int64), ok, ok),  # out-of-bounds >= shape[0]
        (ok, np.array([0, 7], dtype=np.int64), ok),  # out-of-bounds >= shape[1]
        (ok, ok, np.array([0, 8], dtype=np.int64)),  # out-of-bounds >= shape[2]
        (np.array([0, 2**64 - 1], dtype=np.uint64), ok, ok),  # uint64 out-of-bounds
    ):
        with pytest.raises(ValueError):
            brush.contains(*args)  # type: ignore[arg-type]

    with pytest.raises(ValueError, match="callable"):
        brush.contains(ok, ok, ok, check="not-callable")  # type: ignore[arg-type]


def test_edge_shapes_units_geometry_variants_and_bvh_threshold_parity():
    # 1x1x1 and 12x1x1 thin crops, int radius, all calibrated units, omitted frame, ndarray affine.
    for unit in ("nm", "um", "mm", "m"):
        geom_no_frame = {
            "axes": "ZYX",
            "affine": np.diag([1.0, 2.0, 3.0, 1.0]),
            "unit": unit,
        }
        b1 = prepare_brush(
            {"points_source_xyz": [[4, 5, 6]], "radius": 2, "unit": unit},
            (4, 5, 6),
            (1, 1, 1),
            geom_no_frame,
        )
        assert b1.z_bounds == (0, 1)
        zero = np.array([0], dtype=np.int64)
        np.testing.assert_array_equal(b1.contains(zero, zero, zero), np.array([True]))

    geom = _make_geometry((0.5, 1.0, 1.5), rotation=_rotation_matrix_3d(303))
    thin_shape = (12, 1, 1)
    thin_brush = prepare_brush(
        {"points_source_xyz": [[2, 0, 0], [9, 0, 0]], "radius": 1, "unit": "um"},
        (0, 0, 0),
        thin_shape,
        geom,
    )
    assert thin_brush.z_bounds == (0, 1)
    tx, ty, tz = _full_grid_coords(thin_shape)
    np.testing.assert_array_equal(
        thin_brush.contains(tx, ty, tz),
        _oracle_contains([[2, 0, 0], [9, 0, 0]], 1.0, (0, 0, 0), geom, tx, ty, tz),
    )

    # Straddle the brush AABB with corners (min/max overlap AABB, active.size == 0)
    # and query candidates outside z_bounds (still valid crop-local coordinates).
    box_shape = (30, 30, 30)
    mid_brush = prepare_brush(
        {"points_source_xyz": [[15, 15, 15], [16, 15, 15]], "radius": 1.0, "unit": "um"},
        (0, 0, 0),
        box_shape,
        _make_geometry((1.0, 1.0, 1.0)),
    )
    assert mid_brush.z_bounds == (13, 18)
    cx = np.array([0, 29], dtype=np.int64)
    cy = np.array([0, 29], dtype=np.int64)
    cz = np.array([0, 29], dtype=np.int64)
    np.testing.assert_array_equal(mid_brush.contains(cx, cy, cz), np.array([False, False]))
    z_out = np.array([0, 1, 28, 29], dtype=np.int64)
    xy_mid = np.array([15, 15, 15, 15], dtype=np.int64)
    np.testing.assert_array_equal(
        mid_brush.contains(xy_mid, xy_mid, z_out), np.zeros(4, dtype=bool)
    )

    # Keyword-only check enforcement.
    with pytest.raises(TypeError):
        mid_brush.contains(cx, cy, cz, lambda: None)  # type: ignore[misc]

    # Exact parity across the BVH threshold (16..19 unique segments).
    shape = (18, 16, 12)
    gx, gy, gz = _full_grid_coords(shape)
    rng = np.random.default_rng(808)
    pts = [
        [
            int(rng.integers(0, shape[0])),
            int(rng.integers(0, shape[1])),
            int(rng.integers(0, shape[2])),
        ]
        for _ in range(25)
    ]
    for count in (16, 17, 18, 19, 20):
        sub_pts = pts[:count]
        b = prepare_brush(
            {"points_source_xyz": sub_pts, "radius": 1.7, "unit": "um"}, (0, 0, 0), shape, geom
        )
        np.testing.assert_array_equal(
            b.contains(gx, gy, gz), _oracle_contains(sub_pts, 1.7, (0, 0, 0), geom, gx, gy, gz)
        )


def test_cancellation_check_propagates_at_entry_across_blocks_and_in_bvh(monkeypatch):
    geometry = _make_geometry((0.5, 0.5, 1.0))
    shape = (64, 64, 32)
    # 1. Immediate cancellation at entry (including empty vectors).
    singleton = prepare_brush(
        {"points_source_xyz": [[10, 10, 10]], "radius": 2.0, "unit": "um"},
        (0, 0, 0),
        shape,
        geometry,
    )
    empty = np.array([], dtype=np.int64)
    with pytest.raises(InterruptedError, match="stop-immediately"):
        singleton.contains(
            empty,
            empty,
            empty,
            check=lambda: (_ for _ in ()).throw(InterruptedError("stop-immediately")),
        )

    # 2. Mid-flight cancellation across multiple voxel blocks.
    calls = 0

    def cancel_block():
        nonlocal calls
        calls += 1
        if calls >= 3:
            raise InterruptedError("cancelled-block")

    n = 150_000
    x = np.zeros(n, dtype=np.int32)
    y = np.zeros(n, dtype=np.int32)
    z = np.zeros(n, dtype=np.int32)
    with pytest.raises(InterruptedError, match="cancelled-block"):
        singleton.contains(x, y, z, check=cancel_block)
    assert calls == 3

    # 3. Mid-flight cancellation during max-length BVH stroke evaluation.
    rng = np.random.default_rng(55)
    pts = [
        [
            int(rng.integers(0, shape[0])),
            int(rng.integers(0, shape[1])),
            int(rng.integers(0, shape[2])),
        ]
        for _ in range(MAX_BRUSH_POINTS)
    ]
    long_brush = prepare_brush(
        {"points_source_xyz": pts, "radius": 0.4, "unit": "um"}, (0, 0, 0), shape, geometry
    )
    qx = rng.integers(0, shape[0], size=20_000, dtype=np.int32)
    qy = rng.integers(0, shape[1], size=20_000, dtype=np.int32)
    qz = rng.integers(0, shape[2], size=20_000, dtype=np.int32)

    bvh_calls = 0

    def cancel_bvh():
        nonlocal bvh_calls
        bvh_calls += 1
        if bvh_calls >= 4:
            raise ValueError("cancelled-bvh")

    with pytest.raises(ValueError, match="cancelled-bvh"):
        long_brush.contains(qx, qy, qz, check=cancel_bvh)
    assert bvh_calls == 4

    # 4. Non-finite intermediate displacements/distances must fail closed.
    seg_brush = prepare_brush(
        {"points_source_xyz": [[10, 10, 10], [14, 10, 10]], "radius": 2.0, "unit": "um"},
        (0, 0, 0),
        shape,
        geometry,
    )
    probe = np.array([10], dtype=np.int64)
    for target_brush in (singleton, seg_brush):
        with monkeypatch.context() as patch:
            patch.setattr(
                Brush,
                "_world_displacement",
                lambda self, dx, dy, dz: (
                    np.full(dx.shape, np.inf, dtype=np.float64),
                    np.zeros(dy.shape, dtype=np.float64),
                    np.zeros(dz.shape, dtype=np.float64),
                ),
            )
            with pytest.raises(ValueError, match="finite"):
                target_brush.contains(probe, probe, probe)


def test_bounded_synthetic_time_and_memory_report():
    """Verify bounded scratch memory and wall time for short-sparse and max-segment strokes."""
    geometry = _make_geometry((0.5, 0.5, 1.5), rotation=_rotation_matrix_3d(707))

    # Scenario 1: Ordinary 24-point freehand stroke streamed over a 32x256x256 sparse volume.
    shape_sparse = (256, 256, 32)  # XYZ
    nx, ny, nz = shape_sparse
    short_pts = [[40 + 4 * i, 50 + 3 * i, 10 + (i // 4)] for i in range(24)]
    short_stroke = {"points_source_xyz": short_pts, "radius": 4.0, "unit": "um"}
    rng = np.random.default_rng(1234)
    # Pre-generate sparse chunk indices (~4% foreground density per 65,536-voxel chunk).
    plane = nx * ny
    total_voxels = nx * ny * nz
    chunk_size = 65_536
    sparse_chunks: list[tuple[int, int, np.ndarray, np.ndarray, np.ndarray]] = []
    for start in range(0, total_voxels, chunk_size):
        stop = min(start + chunk_size, total_voxels)
        local_idx = rng.choice(stop - start, size=2500, replace=False)
        local_idx.sort()
        absolute = local_idx + start
        row, cx = np.divmod(absolute, nx)
        cz, cy = np.divmod(row, ny)
        sparse_chunks.append(
            (start, stop, cx.astype(np.int32), cy.astype(np.int32), cz.astype(np.int32))
        )

    tracemalloc.start()
    try:
        t0 = time.perf_counter()
        short_brush = prepare_brush(short_stroke, (0, 0, 0), shape_sparse, geometry)
        z0, z1 = short_brush.z_bounds
        short_hits = 0
        chunks_visited = 0
        for start, stop, cx, cy, cz in sparse_chunks:
            if start < z1 * plane and stop > z0 * plane:
                chunks_visited += 1
                short_hits += int(short_brush.contains(cx, cy, cz).sum())
        short_elapsed = time.perf_counter() - t0
        _, short_peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()

    assert chunks_visited < len(sparse_chunks)  # z_bounds skipped irrelevant Z chunks
    assert short_hits > 0
    assert short_peak < 16 * 1024**2, f"Short sparse scratch exceeded 16 MiB: {short_peak}"
    assert short_elapsed < 5.0, f"Short sparse stream too slow: {short_elapsed:.3f}s"

    # Scenario 2: Max-length 2,048-point (2,047-segment) 3D helical stroke against 100,000
    # sparse unordered candidates (a voxel-by-segment float64 matrix would need ~1.64 GB).
    shape_dense = (256, 256, 64)
    helix_pts = [
        [
            int(128 + 90 * math.cos(0.05 * i)),
            int(128 + 90 * math.sin(0.05 * i)),
            int((i * 63) // (MAX_BRUSH_POINTS - 1)),
        ]
        for i in range(MAX_BRUSH_POINTS)
    ]
    helix_stroke = {"points_source_xyz": helix_pts, "radius": 3.5, "unit": "um"}
    qx = rng.integers(0, shape_dense[0], size=100_000, dtype=np.int32)
    qy = rng.integers(0, shape_dense[1], size=100_000, dtype=np.int32)
    qz = rng.integers(0, shape_dense[2], size=100_000, dtype=np.int32)

    tracemalloc.start()
    try:
        t0 = time.perf_counter()
        helix_brush = prepare_brush(helix_stroke, (0, 0, 0), shape_dense, geometry)
        helix_mask = helix_brush.contains(qx, qy, qz)
        helix_elapsed = time.perf_counter() - t0
        _, helix_peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()

    assert helix_mask.shape == (100_000,) and helix_mask.dtype == np.bool_
    assert 0 < int(helix_mask.sum()) < 100_000
    assert helix_peak < 16 * 1024**2, f"2048-point BVH scratch exceeded 16 MiB: {helix_peak}"
    assert helix_elapsed < 10.0, f"2048-point BVH evaluation too slow: {helix_elapsed:.3f}s"

    # Cross-check a deterministic 500-point sample of the 2,048-point helix against the oracle.
    sample = np.linspace(0, 99_999, 500, dtype=np.int64)
    np.testing.assert_array_equal(
        helix_mask[sample],
        _oracle_contains(helix_pts, 3.5, (0, 0, 0), geometry, qx[sample], qy[sample], qz[sample]),
    )
