"""Small offline regressions for the paired public-field QA script."""

import hashlib
import io
from pathlib import Path

import numpy as np
import pytest
import tifffile

from loci_engine.quantitative import Geometry


@pytest.fixture
def qa(monkeypatch):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[2] / "scripts/qa"))
    import sectioning_spots

    return sectioning_spots


def test_linear_signed_plane_filter_has_physical_width_and_no_z_leakage(qa):
    image = np.zeros((3, 55, 77), np.uint16)
    image[1, 27, 38] = 1000
    image.flags.writeable = False
    scales = (0.5, 0.8, 1.6)
    result = qa.residual(image, scales)
    assert result.dtype == np.float64 and not result[[0, 2]].any()
    assert result[1, 27, 38] > 0 and result[1, 28, 38] < 0
    # One Gaussian sigma in y and x is 4 and 8 pixels respectively.
    assert result[1, 31, 38] == pytest.approx(result[1, 27, 46])
    assert -result[1, 31, 38] == pytest.approx((1000 - result[1, 27, 38]) * np.exp(-0.5))
    flat = np.broadcast_to(np.array([100, 500, 1000])[:, None, None], image.shape)
    np.testing.assert_allclose(qa.residual(2 * image + flat, scales), 2 * result, atol=1e-11)
    assert image.sum() == 1000


def test_axial_background_can_clear_cutoff_on_first_plane(qa):
    # Synthetic axial drop without spots. The plane medians give the same
    # response as the full volume here because each XY plane is constant.
    trace = np.array([7200, 6200, 6000, 5900, 5800], np.uint16)
    raw = np.broadcast_to(trace[:, None, None], (5, 32, 36))
    spacing = (0.4, 0.1, 0.1)
    scales = (0.5, 2, 2)
    summary = qa.input_summary(raw, [], (0, 0, 0), spacing, scales, 0.2)
    expected = qa.log._response(raw, scales)[:, 14, 15]
    np.testing.assert_allclose(summary["log_of_plane_medians"], expected)
    assert expected[0] > qa.PRIMARY
    np.testing.assert_allclose(qa.residual(raw, scales), 0, atol=1e-11)


def test_native_parity_raw_gate_and_saturation(qa, monkeypatch):
    raw = np.full((9, 40, 48), 1100, np.uint16)
    raw[4, 23, 14] = 65535
    raw[0, 8, 31] = 18000
    original = raw.copy()
    origin = (2, 41, 70)
    spacing = (0.29, 0.085, 0.1)
    geometry = Geometry.diagonal(spacing, "um").cropped(origin)
    monkeypatch.setitem(qa.RAW_SHA256, "mdn1", qa.voxel_hash(raw))
    result = qa.evaluate("mdn1", raw, origin, spacing, {}, manual=[])
    selection, settings = result["selection"], result["settings"]
    for name, signal in (("raw", raw), ("linear", qa.residual(raw, result["sigma_voxels_zyx"]))):
        rows = result["points"][name]
        assert rows[0]["raw"] == 65535 and rows[0]["at_uint16_max"] is True
        assert (rows[0]["z_index"], rows[0]["y_px"], rows[0]["x_px"]) == (6, 64, 84)
        np.testing.assert_allclose(rows[0]["world_xyz"], [8.4, 64 * 0.085, 6 * 0.29])
        assert result["inputs"][name]["primary_by_z"][0] > 0
        bordered = qa.detect(signal, raw, geometry, selection, {**settings, "exclude_border": True})
        assert result["inputs"][name]["primary_exclude_border_count"] == sum(
            row["response"] > qa.PRIMARY for row in bordered
        )
    assert result["inputs"]["raw"]["at_uint16_max"] == 1
    assert result["sensor_saturation_level"] is None
    assert result["comparisons"]["250"]["manual_vs_linear"]["a_count"] == 0
    assert qa.detect(raw.copy(), raw, geometry, selection, settings) == qa.detect(
        raw, raw, geometry, selection, settings
    )
    np.testing.assert_array_equal(raw, original)
    # A negative filtered center can still have a positive LoG response.
    # Neither sign nor its numerical value may replace the raw gate or reading.
    signal = raw.astype(float) - 70000
    measured = np.zeros_like(raw)
    assert qa.detect(signal, measured, geometry, selection, settings) == []
    measured[4, 23, 14] = 1
    (row,) = qa.detect(signal, measured, geometry, selection, settings)
    assert row["raw"] == 1
    with pytest.raises(ValueError, match="raw voxel"):
        qa.check_readings([row], raw, origin)
    with pytest.raises(ValueError, match="identity"):
        qa.evaluate("mdn1", raw[::-1], origin, spacing, {})
    with pytest.raises(ValueError, match="different grid"):
        qa.detect(signal[1:], raw, geometry, selection, settings)
    monkeypatch.setattr(qa.log, "MAX_POINTS", 1)
    for source in (raw, signal):
        with pytest.raises(ValueError, match="cutoffs"):
            qa.detect(source, raw, geometry, selection, settings)


def test_manual_ids_fractional_distances_and_crowding(qa):
    table = b"frame_i,Cell_ID,z,y,x,id\n0,9,2,43.5,72,18\n0,7,1,7,4,2\n"
    mask = np.zeros((60, 90), np.uint16)
    mask[44, 72] = 9
    raw = np.zeros((4, 10, 10), np.uint16)
    raw[2, 3, 2] = 890
    manual = qa.manual_rows(table, mask, raw, (0, 41, 70))
    assert len(manual) == 1 and manual[0]["label"] == 18 and manual[0]["raw"] == 890
    assert manual[0]["y"] == 43.5 and manual[0]["y_px"] == 44
    spacing = (0.29, 0.1, 0.1)
    point = dict(label=6, z_index=2, y_px=46, x_px=72)
    other_z = {**point, "label": 7, "z_index": 3, "y_px": 44}
    pairs = qa.compare(manual, [point, other_z], spacing, details=True)
    assert pairs["near"] == pairs["only_b"] == 1
    assert pairs["rows"][0] == dict(state="near", a=18, b=6, distance=0.25, candidates=1)
    crowded = qa.compare(manual, [point, {**point, "label": 8, "y_px": 43}], spacing)
    assert (crowded["crowded_a"], crowded["crowded_b"], crowded["near"]) == (1, 2, 0)
    with pytest.raises(ValueError, match="footprint"):
        qa.manual_rows(table, mask * 0, raw, (0, 41, 70))
    with pytest.raises(ValueError, match="coordinate"):
        qa.manual_rows(table.replace(b"43.5", b"nan"), mask, raw, (0, 41, 70))


def test_pinned_native_tiff_axes_bounds_and_calibration(qa, tmp_path, monkeypatch):
    raw = np.arange(3 * 12 * 15, dtype=np.uint16).reshape(3, 12, 15)
    spacing = (0.3, 0.075, 0.1)
    metadata = {"axes": "ZYX"}
    for axis, step in zip("ZYX", spacing, strict=True):
        metadata[f"PhysicalSize{axis}"] = step
        metadata[f"PhysicalSize{axis}Unit"] = "µm"
    buf = io.BytesIO()
    tifffile.imwrite(buf, raw, ome=True, photometric="minisblack", metadata=metadata)
    data = buf.getvalue()
    path = tmp_path / "public.tif"
    path.write_bytes(data)
    digest = hashlib.sha256(data).hexdigest()
    slices = (slice(None), slice(2, 10), slice(4, 13))
    image = qa.crop(qa.verified(path, digest), slices, raw.shape, spacing)
    assert not image.flags.writeable
    np.testing.assert_array_equal(image, raw[slices])
    with pytest.raises(ValueError, match="spacing"):
        qa.crop(data, slices, raw.shape, spacing[::-1])
    with pytest.raises(ValueError, match="ZYX"):
        qa.crop(data, slices, raw.shape[::-1])
    with pytest.raises(ValueError, match="ZYX"):
        qa.crop(data, (*slices[:2], slice(None, None, 2)), raw.shape)
    path.write_bytes(data + b"x")
    with pytest.raises(ValueError, match="identity"):
        qa.verified(path, digest)
    monkeypatch.setattr(qa, "MAX_VOXELS", image.size - 1)
    with pytest.raises(ValueError, match="budget"):
        qa.crop(b"rejected before decode", slices, raw.shape, spacing)
