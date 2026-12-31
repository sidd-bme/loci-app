"""Data-free contract tests and an opt-in, offline regression on the exact releases."""

import hashlib
import io
import json
import os
from pathlib import Path
from zipfile import ZipFile

import numpy as np
import pytest

from loci_engine import zoo_histology as he
from loci_engine import zoo_histology_instanseg as inst
from loci_engine import zoo_histology_star as star
from loci_engine.quantitative import Geometry, measure_objects


@pytest.fixture
def rgb():
    return np.arange(160 * 227 * 3, dtype=np.uint8).reshape(160, 227, 3)


def test_fixed_identities_and_reject_bytes_before_open(monkeypatch, rgb):
    assert set(he.MODELS) == {he.STARDIST, he.INSTANSEG}
    assert he.MODELS[he.STARDIST].sha256 == (
        "f1696ef0631bd7e1c0e5c0d3017e2b4c6a95e284c6aab9c22fc2f08317817b28"
    )
    assert he.MODELS[he.INSTANSEG].sha256 == (
        "427aa9cfe961b6d0012e2abf6befc6a9f76398db5d28dc2302ad911327d1c448"
    )
    monkeypatch.setattr(he, "ZipFile", lambda *_: pytest.fail("unverified bytes opened"))
    for model_id, profile in he.MODELS.items():
        assert profile.profile_id == model_id
        assert profile.url.startswith("https://github.com/")
        assert profile.url.endswith(profile.filename)
        assert len(bytes.fromhex(profile.member_sha256)) == 32
        assert profile.terms in ("BSD-3-Clause", "Apache-2.0")
        for value in (b"", bytes(profile.bytes), bytearray(1), "weights.pt"):
            with pytest.raises(ValueError, match="archive"):
                he.predict(model_id, value, rgb, spacing_yx_um=(0.5, 0.5))
    with pytest.raises(ValueError, match="Unknown"):
        he.predict("stardist-2d-versatile-fluo", b"", rgb, spacing_yx_um=(0.5, 0.5))
    for backend in (inst, star):
        with pytest.raises(ValueError, match="numeric payload"):
            backend.build(None, b"not a verified member")
    with pytest.raises(InterruptedError, match="cancelled"):
        he.predict(he.STARDIST, b"", rgb, spacing_yx_um=(0.5, 0.5), cancel_check=lambda: True)


def test_rgb_only_native_bounded(rgb):
    for bad in (
        rgb[..., 0],
        rgb.transpose(2, 0, 1),
        rgb.astype("uint16"),
        rgb.astype("float32"),
        np.ma.array(rgb),
        np.zeros((160, 227, 4), np.uint8),
        rgb[:127],
        np.zeros((1025, 130, 3), np.uint8),
    ):
        with pytest.raises(ValueError, match="uint8 YX RGB"):
            he.predict(he.INSTANSEG, b"", bad, spacing_yx_um=(0.5, 0.5))


@pytest.mark.parametrize(
    "spacing",
    [
        None,
        0.5,
        (0.2,),
        ("0.5", 0.5),
        (True, 0.5),
        (0.4, float("inf")),
        (np.nan, 0.4),
        (0.5, 0.51),
        (0.1, 0.1),
        (0.5, 0.2),
        (0.5, 0.5, 0.5),
        (1 << 2048, 0.25),
    ],
)
def test_refuse_missing_unsafe_or_anisotropic_scale(rgb, spacing):
    with pytest.raises(ValueError, match="spacing"):
        he.predict(he.STARDIST, b"", rgb, spacing_yx_um=spacing)


def test_non_square_grid_respects_centres_spacing_and_crop(rgb):
    with pytest.raises(ValueError, match="64 working"):
        he.validate_grid(he.INSTANSEG, rgb[:128], spacing_yx_um=(0.2, 0.2))
    native = he.validate_grid(he.STARDIST, rgb[:, ::-1], spacing_yx_um=(0.25, 0.26))
    assert native["working_shape_yx"] == [160, 227] and native["target_um_per_pixel"] is None
    assert native["input_resampling"] == native["label_resampling"] == "none"
    grid = he.validate_grid(he.INSTANSEG, rgb[:, ::-1], spacing_yx_um=(0.25, 0.26))
    assert grid["native_shape_yx"] == [160, 227]
    assert grid["working_shape_yx"] == [80, 118]
    assert grid["reflect_bottom_right_yx"] == [0, 10]
    assert grid["working_spacing_yx_um"] == pytest.approx([0.5, 0.26 * 227 / 118])
    labels = np.zeros((80, 118), dtype=np.uint32)
    labels[13:21, 31:41] = 713
    labels[-1, -1] = 7
    full = he._native_labels(labels, grid)
    yy, xx = np.indices((160, 227))
    independent = labels[
        np.floor((yy + 0.5) * 80 / 160).astype(int), np.floor((xx + 0.5) * 118 / 227).astype(int)
    ]
    np.testing.assert_array_equal(full, independent)
    rows = measure_objects(full, Geometry.diagonal((0.25, 0.26), "um").cropped((21, 13)))
    assert len(rows) == 2
    assert rows[0]["label"] == 7 and rows[0]["touches_crop_border"]
    assert rows[1]["label"] == 713 and not rows[1]["touches_crop_border"]
    y, x = np.where(full == 713)
    assert rows[1]["measure"] == pytest.approx(len(y) * 0.25 * 0.26)
    assert rows[1]["centroid_world_xyz"] == pytest.approx(
        [(x.mean() + 13) * 0.26, (y.mean() + 21) * 0.25, 0.0]
    )
    with pytest.raises(ValueError, match="label grid"):
        he._native_labels(labels.astype(float), grid)


def test_inst_seed_connectivity_holes_and_overlap():
    scores = np.zeros((64, 64), np.float32)
    scores[11:23, 11:23] = 0.9
    scores[16, 16] = 0.2
    scores[30, 30] = 1
    scores[23, 23] = 0.7
    clean = inst._cleanup(scores, (12, 12))
    assert clean[16, 16] == inst.MASK
    assert clean[23, 23] == np.float32(0.7)
    assert not clean[30, 30]

    def row(a, b, score=0.7):
        tile = np.zeros((1, 20), np.float32)
        tile[:, a:b] = score
        return (0, 0, tile)

    # All four merge transitively. The next case keeps exactly 30% overlap separate.
    proposals = [row(0, 10), row(4, 14), row(8, 18), row(15, 20)]
    out = inst._resolve(proposals, (1, 20), lambda: None)
    np.testing.assert_array_equal(out, np.ones((1, 20), np.uint32))
    separate = [row(0, 10), row(7, 17), row(18, 20)]
    out = inst._resolve(separate, (1, 20), lambda: None)
    np.testing.assert_array_equal(out[0], [1] * 10 + [2] * 7 + [0] + [3] * 2)
    assert inst._resolve([row(0, 10), row(7, 17, 0.8)], (1, 20), lambda: None)[0, 7] == 2
    assert not inst._resolve([], (2, 3), lambda: None).any()


def test_star_decodes_stride_and_suppresses_overlaps_across_a_seam():
    dense = np.zeros((33, 80, 160), dtype=np.float32)
    dense[1:] = 7
    dense[0, 1, 10] = 1
    dense[0, 36, 127:129] = [0.9, 0.8]
    dense[0, 56, 145] = 0.86
    dense[0, 70, 147] = 0.95
    labels, settings = star._instances(dense, (138, 305), lambda: None)
    assert settings["proposals"] == 3 and settings["polygons"] == 2
    assert labels[72, 254] == labels[72, 258] == 1
    assert labels[112, 290] == 2 and labels[0, 20] == 0
    assert labels.dtype == np.uint32
    dense[0] = 0
    assert not star._instances(dense, (138, 305), lambda: None)[0].any()


def test_postprocess_budgets_fail_closed(monkeypatch):
    monkeypatch.setattr(inst, "MAX_MASK_PIXELS", 3)
    with pytest.raises(ValueError, match="overlapping"):
        inst._resolve([(0, 0, np.ones((2, 2)))], (2, 2), lambda: None)
    monkeypatch.setattr(star, "MAX_PROPOSALS", 100)
    with pytest.raises(ValueError, match="proposals"):
        star._instances(np.ones((33, 16, 16)), (32, 32), lambda: None)
    monkeypatch.setattr(star, "MAX_BOX_PIXELS", 10)
    with pytest.raises(ValueError, match="polygon budget"):
        star._suppress(np.array([[[0, 1, 10], [5, 0, 10]]]), lambda: None)


def test_explicit_normalization_and_tiled_paths():
    torch = pytest.importorskip("torch")
    rgb = np.random.default_rng(24).integers(0, 50, (291, 421, 3), dtype=np.uint8)
    rgb[..., 1] += 50
    rgb[..., 2] += 150
    before = rgb.copy()
    for profile in he.MODELS:
        grid = he.validate_grid(profile, rgb, spacing_yx_um=(0.5, 0.5))
        x, params = he._prepare(torch, rgb, grid, profile)
        if profile == he.INSTANSEG:
            assert params["low"] == [0, 50, 150]
            assert params["high"] == [49, 99, 199]
        else:
            assert params["low"] == [1] and params["high"] == [199]
        assert x.shape == (1, 3, 304, 432)
        for stride, n in [(1, 5), (2, 33)]:

            def fixture(tile, n=n, stride=stride):
                return tile[:, 0:1, ::stride, ::stride].expand(1, n, -1, -1)

            full = he._dense(torch, x, fixture, stride, lambda: None)
            torch.testing.assert_close(full, fixture(x)[0], rtol=0, atol=0)
        with pytest.raises(ValueError, match="lacks contrast"):
            he._prepare(torch, np.zeros_like(rgb), grid, profile)
        with pytest.raises(ValueError, match="lacks contrast"):
            he._prepare(torch, np.full_like(rgb, [13, 25, 72]), grid, profile)
    np.testing.assert_array_equal(rgb, before)


@pytest.mark.skipif(
    not os.environ.get("LOCI_HISTOLOGY_QA"), reason="Opt-in local publisher archives"
)
def test_exact_archives_and_native_predictions(monkeypatch):
    """No downloads. Only the explicitly selected publisher artifacts enter this test."""
    import tifffile
    import torch

    assets = Path(os.environ["LOCI_HISTOLOGY_QA"])

    def forbidden(*args, **kwargs):
        pytest.fail("Executable checkpoint loader called")

    monkeypatch.setattr(torch, "load", forbidden)
    monkeypatch.setattr(torch.jit, "load", forbidden)
    tif = (assets / "training_set_primary_roi_042.tif").read_bytes()
    assert hashlib.sha256(tif).hexdigest() == (
        "fd279f2d6a307f5553edb70e17f3dde1192eab3e764742c5b62e43ac495cc029"
    )
    rgb = tifffile.imread(io.BytesIO(tif))[..., :3]
    before = rgb.copy()
    rgb.flags.writeable = False
    for key, profile in he.MODELS.items():
        checkpoint = (assets / profile.filename).read_bytes()
        calls = 0

        def cancel():
            nonlocal calls
            calls += 1
            return calls == 5

        spacing = (10000 / 44185,) * 2
        with pytest.raises(InterruptedError):
            he.predict(key, checkpoint, rgb, spacing_yx_um=spacing, cancel_check=cancel)
        result = he.predict(key, checkpoint, rgb, spacing_yx_um=spacing)
        np.testing.assert_array_equal(rgb, before)
        labels = result["labels"]
        assert labels.dtype == np.uint32 and labels.shape == rgb.shape[:2]
        assert not labels.flags.writeable and labels.flags.c_contiguous
        assert result["count"] == np.count_nonzero(np.unique(labels)) > 0
        # Separate publisher runs on this exact 1024-square field. A small count/area
        # allowance covers CPU differences. The QA harness compares actual instances.
        expected_count, expected_pixels = (377, 231256) if key == he.STARDIST else (405, 340862)
        assert result["count"] == pytest.approx(expected_count, rel=0.01)
        assert np.count_nonzero(labels) == pytest.approx(expected_pixels, rel=0.01)
        receipt = result["receipt"]
        assert str(assets) not in json.dumps(receipt, allow_nan=False)
        assert receipt["grid"]["tile_count_yx"] == ([2, 2] if key == he.INSTANSEG else [4, 4])
        assert receipt["labels_sha256"] == hashlib.sha256(labels).hexdigest()
        assert receipt["foreground_area_um2"] == pytest.approx(
            np.count_nonzero(labels) * spacing[0] ** 2
        )
        assert receipt["input_sha256"] == hashlib.sha256(before).hexdigest()
        if key == he.INSTANSEG:
            with ZipFile(io.BytesIO(checkpoint)) as z:
                x, y = [
                    np.load(io.BytesIO(z.read(name)), allow_pickle=False)[0]
                    for name in ("test-input.npy", "test-output_instance_segmentation.npy")
                ]
            publisher = he.predict(
                key, checkpoint, x.transpose(1, 2, 0).astype("u1"), spacing_yx_um=(0.5, 0.5)
            )
            assert publisher["count"] == 336 and publisher["labels"].max() == 338
            np.testing.assert_array_equal(publisher["labels"], y[0])
