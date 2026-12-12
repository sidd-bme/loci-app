import base64
import hashlib
import weakref
from dataclasses import dataclass, replace

import numpy as np
import pytest

from loci_engine.native_image import (
    NativeCapabilities,
    NativeDimensions,
    NativeImageMetadata,
    NativeLevel,
    NativeRegion,
    NativeSelection,
    PhysicalCalibration,
)
from loci_engine.quantitative import Geometry
from loci_engine.viewer_volume import ViewerVolumeError, build_volume_payload


@dataclass
class _FakeSession:
    metadata: NativeImageMetadata

    def __post_init__(self):
        self.reads = []

    def read_region(self, selection: NativeSelection) -> NativeRegion:
        self.reads.append(selection)
        yy, xx = np.mgrid[
            selection.y : selection.y + selection.height,
            selection.x : selection.x + selection.width,
        ]
        pixels = (selection.c * 10_000 + selection.t * 1_000 + selection.z * 100 + yy + xx)
        dtype = self.metadata.channel_dtypes[selection.c]
        pixels = pixels.astype(dtype)
        pixels.flags.writeable = False
        return NativeRegion(
            pixels=pixels,
            axes="YX",
            selection=selection,
            sha256=self.metadata.sha256,
            format="fake",
            native_dtype=dtype,
            read_mode="fake-bounded-plane",
            estimated_peak_bytes=pixels.nbytes,
            integrity_mode="stat-verified-session",
        )

    def geometry(self, selection, volume):
        assert volume is True
        matrix = np.diag([0.4, 0.8, 2.5, 1.0])
        matrix[:3, 3] = [
            10 + selection["x"] * 0.4,
            20 + selection["y"] * 0.8,
            30 + selection["z"] * 2.5,
        ]
        return Geometry("ZYX", tuple(map(tuple, matrix)), "um")


def _metadata(*, shape=(40, 30, 20), channels=2, times=3):
    x, y, z = shape
    dimensions = NativeDimensions(times, channels, z, y, x)
    return NativeImageMetadata(
        format="fake",
        axes="TCZYX",
        shape=(times, channels, z, y, x),
        source_axes="TCZYX",
        source_shape=(times, channels, z, y, x),
        dimensions=dimensions,
        levels=(
            NativeLevel(0, dimensions, PhysicalCalibration("ZYX", (2.5, 0.8, 0.4), "um")),
        ),
        channel_names=tuple(f"C{channel}" for channel in range(channels)),
        channel_dtypes=("uint16",) * channels,
        sample_semantics="none",
        physical_calibration=PhysicalCalibration("ZYX", (2.5, 0.8, 0.4), "um"),
        sha256="a" * 64,
        selected_series=0,
        series_count=1,
        capabilities=NativeCapabilities(True, True, True, True, False, True, ("fake",)),
    )


def test_volume_releases_the_previous_plane_before_decoding_the_next():
    session = _FakeSession(_metadata())
    read_region = session.read_region
    previous = None

    def read(selection):
        nonlocal previous
        assert previous is None or previous() is None
        region = read_region(selection)
        previous = weakref.ref(region.pixels)
        return region

    session.read_region = read
    build_volume_payload(
        session,
        source_id="source-1",
        channel_indices=[1, 0],
        target_long_axis=16,
        focus_region_xyzxyz=[1, 14, 2, 12, 3, 8],
    )
    assert len(session.reads) > 2
    assert previous() is None


def test_whole_extent_context_is_bounded_and_preserves_geometry():
    session = _FakeSession(_metadata())
    result = build_volume_payload(
        session,
        source_id="source-1",
        t=2,
        channel_indices=[1, 0],
        target_long_axis=16,
    )
    context = result["context"]
    assert result["focus"] is None
    assert context["role"] == "whole-volume-context"
    assert context["source_extent_xyzxyz"] == [0, 39, 0, 29, 0, 19]
    assert context["dimensions_xyz"] == [16, 12, 8]
    for indices, last in zip(
        context["sampling"]["source_indices_xyz"], (39, 29, 19), strict=True
    ):
        assert indices[0] == 0
        assert indices[-1] == last
        assert all(right > left for left, right in zip(indices, indices[1:], strict=False))
    assert context["origin_xyz"] == [10.0, 20.0, 30.0]
    assert context["spacing_xyz"] == pytest.approx([1.04, 29 * 0.8 / 11, 19 * 2.5 / 7])
    assert context["direction_3x3"] == pytest.approx([1, 0, 0, 0, 1, 0, 0, 0, 1])
    assert context["scalar_type"] == "uint16"
    assert [component["channel_index"] for component in context["components"]] == [1, 0]
    assert all(component["visible"] is True for component in context["components"])
    assert all(
        component["provenance"]["visibility"]
        == "explicit-volume-channel-selection"
        for component in context["components"]
    )
    assert all(
        component["provenance"]["range"]
        == "bounded-context-histogram-p1-p99-2048bins"
        for component in context["components"]
    )
    assert all(
        component["window"]["high"] < 65_535 for component in context["components"]
    )
    decoded = np.frombuffer(base64.b64decode(context["data_base64"]), dtype="<u2")
    assert decoded.size == 16 * 12 * 8 * 2
    first_voxel = decoded.reshape(8, 12, 16, 2)[0, 0, 0]
    assert first_voxel.tolist() == [12_000, 2_000]
    assert len(session.reads) == 16
    assert all(read.width == 40 and read.height == 30 for read in session.reads)
    assert all(read.t == 2 for read in session.reads)


@pytest.mark.parametrize(
    ("channels", "target", "edge", "available", "digest"),
    [
        (1, 128, 128, True, "6c031790f4a2388a11e73bbbdb96cdf75cd35cc81186d3a5978c588e353801ac"),
        (1, 256, 144, False, "0b413d30c94c3136eb359dbd6a8d0010e1229e0bf6d3eb4732de6c5a2a28e153"),
        (2, 128, 112, False, "c22412bf355a49e5d8ff9381beae807f3a714dec9a4df6617d37acd43e167762"),
        (2, 256, 112, False, "c22412bf355a49e5d8ff9381beae807f3a714dec9a4df6617d37acd43e167762"),
    ],
)
def test_detached_refinement_uses_reachable_grid_and_keeps_sample_bytes(
    channels, target, edge, available, digest
):
    session = _FakeSession(_metadata(shape=(160, 160, 160)))
    context = build_volume_payload(
        session,
        source_id="detached",
        channel_indices=list(range(channels)),
        target_long_axis=target,
        max_decoded_bytes=32 * 1024**2,
    )["context"]
    assert context["refinement"] == {
        "available": available,
        "maximum_target_long_axis": 256,
        "focus_supported": True,
    }
    assert context["dimensions_xyz"] == [edge] * 3
    assert context["byte_length"] == edge**3 * channels * 2
    indices = np.rint(np.linspace(0, 159, edge)).astype(int).tolist()
    assert context["sampling"]["source_indices_xyz"] == [indices] * 3
    assert context["sampling"]["level_zero_indices_xyz"] == [indices] * 3
    # Frozen from the pre-fix synthetic voxel-major uint16 payloads.
    assert hashlib.sha256(base64.b64decode(context["data_base64"])).hexdigest() == digest
    assert context["data_sha256"] == digest
    assert len(session.reads) == edge * channels
    assert all(read.budget_bytes == 4 * 1024**2 for read in session.reads)


def test_z_dominant_xy_pyramid_stops_at_the_fitted_level_zero_grid():
    full = _metadata(shape=(104, 112, 320), channels=1)
    levels = tuple(
        NativeLevel(i, replace(full.dimensions, x=x, y=y), None)
        for i, (x, y) in enumerate(((104, 112), (52, 56), (26, 28)))
    )
    session = _FakeSession(replace(full, levels=levels))
    for target, level, grid, available in (
        (64, 2, [21, 22, 64], True),
        (128, 1, [31, 34, 96], False),
        (256, 1, [31, 34, 96], False),
    ):
        session.reads.clear()
        context = build_volume_payload(
            session, source_id="pyramid", target_long_axis=target, max_decoded_bytes=1024**2
        )["context"]
        assert context["level"] == level
        assert context["dimensions_xyz"] == grid
        assert context["refinement"]["available"] is available
        assert len(session.reads) == grid[2]
        assert all(read.level == level for read in session.reads)
        assert [axis[-1] for axis in context["sampling"]["level_zero_indices_xyz"]] == [
            103, 111, 319
        ]


@pytest.mark.parametrize(
    ("span", "target", "edge", "available"),
    [(32, 96, 96, True), (32, 128, 112, False), (160, 96, 96, False), (160, 256, 88, False)],
)
def test_refinement_accounts_for_the_focus_reservation_at_the_maximum_target(
    span, target, edge, available
):
    # The larger focus grows from half to three quarters of the total budget.
    # Requesting 256 in that case gives a smaller whole context than requesting 96.
    result = build_volume_payload(
        _FakeSession(_metadata(shape=(160, 160, 160), channels=1)),
        source_id="focus",
        target_long_axis=target,
        max_decoded_bytes=32 * 1024**2,
        focus_region_xyzxyz=[0, span - 1] * 3,
    )
    assert result["context"]["dimensions_xyz"] == [edge] * 3
    assert result["context"]["refinement"]["available"] is available
    assert sum(result[k]["sampling"]["aggregate_budget_bytes"] for k in ("context", "focus")) == (
        32 * 1024**2
    )


def test_unfittable_maximum_focus_does_not_prevent_a_valid_coarse_context():
    metadata = replace(
        _metadata(shape=(32, 32, 32), channels=4), channel_dtypes=("float32",) * 4
    )
    result = build_volume_payload(
        _FakeSession(metadata),
        source_id="small",
        target_long_axis=16,
        max_decoded_bytes=1024**2,
        focus_region_xyzxyz=[0, 31] * 3,
    )
    assert result["context"]["refinement"]["available"] is False


def test_focus_brick_is_level_zero_and_context_remains_present():
    session = _FakeSession(_metadata())
    result = build_volume_payload(
        session,
        source_id="source-1",
        channel_indices=[0],
        target_long_axis=16,
        focus_region_xyzxyz=[5, 14, 6, 13, 3, 8],
    )
    assert result["context"]["role"] == "whole-volume-context"
    assert result["focus"]["role"] == "level-zero-focus"
    assert result["focus"]["source_extent_xyzxyz"] == [5, 14, 6, 13, 3, 8]
    assert result["focus"]["dimensions_xyz"] == [10, 8, 6]
    assert result["focus"]["origin_xyz"] == [12.0, 24.8, 37.5]


def test_wide_two_channel_focus_keeps_native_voxels_inside_total_budget():
    session = _FakeSession(_metadata(shape=(289, 285, 86)))
    extent = [12, 267, 8, 263, 9, 72]
    reply = build_volume_payload(
        session, source_id="wide", focus_region_xyzxyz=extent, target_long_axis=256
    )
    focus = reply["focus"]
    assert focus["dimensions_xyz"] == [256, 256, 64]
    for axis, lo, hi in zip(
        focus["sampling"]["source_indices_xyz"], extent[::2], extent[1::2], strict=True
    ):
        assert axis == list(range(lo, hi + 1))
    assert reply["context"]["source_extent_xyzxyz"] == [0, 288, 0, 284, 0, 85]
    budgets = [reply[key]["sampling"] for key in ("context", "focus")]
    assert sum(s["aggregate_budget_bytes"] for s in budgets) == 128 * 1024**2
    assert all(s["estimated_aggregate_bytes"] <= s["aggregate_budget_bytes"] for s in budgets)


def test_refuses_non_volume_rgb_and_sheared_geometry():
    metadata = _metadata(shape=(10, 10, 1))
    with pytest.raises(ViewerVolumeError, match="two source Z"):
        build_volume_payload(_FakeSession(metadata), source_id="x")

    rgb = _metadata()
    object.__setattr__(rgb, "sample_semantics", "RGB")
    with pytest.raises(ViewerVolumeError, match="RGB"):
        build_volume_payload(_FakeSession(rgb), source_id="x")

    class _Sheared(_FakeSession):
        def geometry(self, selection, volume):
            return Geometry(
                "ZYX",
                ((1.0, 0.2, 0.0, 0.0), (0.0, 1.0, 0.0, 0.0), (0.0, 0.0, 1.0, 0.0), (0, 0, 0, 1)),
            )

    with pytest.raises(ViewerVolumeError, match="sheared"):
        build_volume_payload(_Sheared(_metadata()), source_id="x", target_long_axis=16)


def test_request_bounds_and_focus_extent_are_strict():
    session = _FakeSession(_metadata())
    with pytest.raises(ViewerVolumeError, match="one to four"):
        build_volume_payload(session, source_id="x", channel_indices=[])
    with pytest.raises(ViewerVolumeError, match="unique"):
        build_volume_payload(session, source_id="x", channel_indices=[0, 0])
    with pytest.raises(ViewerVolumeError, match="focus region"):
        build_volume_payload(session, source_id="x", focus_region_xyzxyz=[0, 9, 0, 9, 2, 2])


def test_oblique_reflected_direction_is_vtk_column_major_and_matches_affine():
    class _Oblique(_FakeSession):
        def geometry(self, selection, volume):
            return Geometry(
                "ZYX",
                (
                    (0.0, -0.8, 0.0, 10.0),
                    (0.4, 0.0, 0.0, 20.0),
                    (0.0, 0.0, -2.5, 30.0),
                    (0.0, 0.0, 0.0, 1.0),
                ),
                "mm",
                "LPS",
            )

    result = build_volume_payload(
        _Oblique(_metadata(shape=(10, 8, 6), channels=1, times=1)),
        source_id="x",
        target_long_axis=16,
    )["context"]
    assert result["direction_3x3"] == pytest.approx([0, 1, 0, -1, 0, 0, 0, 0, -1])
    affine = np.asarray(result["affine_4x4"])
    index = np.array([3.0, 2.0, 1.0, 1.0])
    assert affine @ index == pytest.approx([8.4, 21.2, 27.5, 1.0])


def test_large_unpyramided_source_reads_bounded_tiles_and_keeps_a_3d_context():
    session = _FakeSession(_metadata(shape=(100_000_000, 8, 4), channels=1, times=1))
    context = build_volume_payload(
        session,
        source_id="large",
        target_long_axis=16,
        max_decoded_bytes=1024 * 1024,
    )["context"]
    assert context["dimensions_xyz"] == [16, 2, 2]
    assert context["source_extent_xyzxyz"] == [0, 99_999_999, 0, 7, 0, 3]
    assert context["sampling"]["source_indices_xyz"][0][0] == 0
    assert context["sampling"]["source_indices_xyz"][0][-1] == 99_999_999
    assert max(read.width * read.height * 2 for read in session.reads) <= 128 * 1024
    assert all(read.height == 8 for read in session.reads)


def test_focus_uses_its_whole_context_transfer_defaults():
    session = _FakeSession(_metadata())
    coarse = build_volume_payload(
        session, source_id="stable", channel_indices=[1], target_long_axis=16
    )
    finer = build_volume_payload(
        session,
        source_id="stable",
        channel_indices=[1],
        target_long_axis=32,
        focus_region_xyzxyz=[2, 9, 3, 10, 1, 5],
    )
    assert coarse["context"]["components"][0]["provenance"]["range"].startswith(
        "bounded-context-"
    )
    assert finer["focus"]["components"] == finer["context"]["components"]


def test_xy_pyramid_preserves_requested_detail_when_z_is_unchanged():
    # Published IDR 6001240 pyramid sizes in XYZ. All three levels retain the 236 Z planes.
    full = _metadata(shape=(271, 275, 236), channels=1, times=1)
    levels = tuple(
        NativeLevel(i, replace(full.dimensions, x=x, y=y), None)
        for i, (x, y) in enumerate(((271, 275), (135, 137), (67, 68)))
    )
    session = _FakeSession(replace(full, levels=levels))
    volume = build_volume_payload(session, source_id="anisotropic", target_long_axis=128)
    context = volume["context"]
    assert context["level"] == 1
    assert context["dimensions_xyz"] == [126, 128, 110]
    assert context["source_extent_xyzxyz"] == [0, 134, 0, 136, 0, 235]
    assert all(read.level == 1 for read in session.reads)


def test_axis_read_plan_preserves_duplicate_samples_and_bounds_each_source_read():
    from loci_engine.viewer_volume import _axis_reads

    indices = np.array([3, 3, 4, 11, 12, 13, 22], dtype=np.int64)
    actual = np.empty_like(indices)
    for output, origin, length, offsets in _axis_reads(indices, 3):
        assert 0 < length <= 3
        assert offsets.min() == 0 and offsets.max() == length - 1
        actual[output] = origin + offsets
    np.testing.assert_array_equal(actual, indices)
