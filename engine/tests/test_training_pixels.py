"""Regression tests for loci_engine.training_pixels."""

from __future__ import annotations

import numpy as np
import pytest
from skimage.segmentation import find_boundaries

from loci_engine import training_config
from loci_engine import training_pixels as tp


def _config(**overrides: object) -> dict[str, object]:
    cfg = dict(training_config.DEFAULTS)
    cfg.update(overrides)
    return training_config.settings(cfg)


def _disk_mask(shape: tuple[int, int], cy: float, cx: float, radius: float) -> np.ndarray:
    yy, xx = np.ogrid[: shape[0], : shape[1]]
    return (yy - cy) ** 2 + (xx - cx) ** 2 <= radius**2


def _oracle_logits_from_labels(
    labels: np.ndarray,
    config: dict[str, object],
    *,
    fg_mag: float = 6.0,
    edge_mag: float = 6.0,
) -> np.ndarray:
    targets, _ = tp._targets(labels, tp.offset_scale(config))
    logits = np.empty_like(targets, dtype=np.float32)
    logits[0] = np.where(targets[0] > 0.5, fg_mag, -fg_mag)
    logits[1] = np.where(targets[1] > 0.5, edge_mag, -edge_mag)
    logits[2] = np.arctanh(np.clip(targets[2], -0.99, 0.99))
    logits[3] = np.arctanh(np.clip(targets[3], -0.99, 0.99))
    return logits


def _apply_d4(array: np.ndarray, op: tuple[int, int, int]) -> np.ndarray:
    transpose, flip_y, flip_x = op
    out = array.T if transpose else array
    if flip_y:
        out = np.flip(out, 0)
    if flip_x:
        out = np.flip(out, 1)
    return np.ascontiguousarray(out)


def test_pixel_hash_canonical_identity_and_change_sensitivity() -> None:
    base = np.arange(12, dtype="<u2").reshape(3, 4)
    big_endian = base.astype(">u2")
    strided = np.zeros((6, 8), dtype="<u2")
    strided[::2, ::2] = base
    non_contiguous = strided[::2, ::2]
    assert not non_contiguous.flags.c_contiguous

    h_base = tp.pixel_hash(base)
    assert len(h_base) == 64
    assert tp.pixel_hash(big_endian) == h_base
    assert tp.pixel_hash(non_contiguous) == h_base

    mutated = base.copy()
    mutated[2, 3] ^= 1
    assert tp.pixel_hash(mutated) != h_base
    assert tp.pixel_hash(base.reshape(2, 6)) != h_base
    assert tp.pixel_hash(base.astype(np.uint32)) != h_base


@pytest.mark.parametrize("factor", [1, 2, 4])
def test_normalize_odd_dimensions_alignment_and_edge_padding(factor: int) -> None:
    h, w = 13, 17
    raw = np.arange(h * w, dtype=np.float32).reshape(h, w)
    # Keep values strictly inside [lo, hi] so exact linear scaling can be verified.
    raw[0, 0] = -1000.0
    raw[-1, -1] = 2000.0

    out = tp.normalize(raw, factor)
    expected_shape = ((h + factor - 1) // factor, (w + factor - 1) // factor)
    assert out.shape == expected_shape
    assert out.dtype == np.float32
    assert out.flags.c_contiguous
    assert np.isfinite(out).all()
    assert out.min() >= 0.0
    assert out.max() <= 1.0

    # Independent reference with explicit top-left alignment and edge padding.
    raw64 = raw.astype(np.float64)
    lo, hi = np.percentile(raw64, (1, 99))
    plane = np.clip((raw64 - lo) / (hi - lo), 0.0, 1.0).astype(np.float32)
    if factor > 1:
        padded = np.pad(plane, ((0, -h % factor), (0, -w % factor)), mode="edge")
        expected = padded.reshape(expected_shape[0], factor, expected_shape[1], factor).mean((1, 3))
    else:
        expected = plane
    np.testing.assert_allclose(out, expected, rtol=1e-6, atol=1e-6)

    # Specifically confirm top-left pixel aligns with native [0:factor, 0:factor].
    np.testing.assert_allclose(out[0, 0], plane[:factor, :factor].mean(), rtol=1e-6, atol=1e-6)


def test_normalize_sparse_outlier_fallback_and_rejects_invalid_inputs() -> None:
    # >99% zeros means p1 == p99 == 0; normalize must fall back to min/max cleanly.
    sparse = np.zeros((20, 20), dtype=np.uint16)
    sparse[7, 11] = 500
    norm = tp.normalize(sparse, 1)
    assert norm.dtype == np.float32
    assert norm[7, 11] == pytest.approx(1.0)
    assert norm[0, 0] == pytest.approx(0.0)

    good = np.arange(16, dtype=np.float32).reshape(4, 4)
    for bad_img in (
        np.full((8, 8), 5.0, dtype=np.float32),
        np.array([[0.0, np.nan], [1.0, 2.0]], dtype=np.float32),
        np.array([[0.0, np.inf], [1.0, 2.0]], dtype=np.float32),
        np.zeros((0, 4), dtype=np.float32),
        np.zeros((4, 4, 3), dtype=np.uint8),
        np.array([[True, False], [False, True]], dtype=bool),
        [[0.0, 1.0], [2.0, 3.0]],
    ):
        with pytest.raises(ValueError):
            tp.normalize(bad_img, 1)  # type: ignore[arg-type]

    with np.errstate(over="ignore"), pytest.raises(ValueError):
        tp.normalize(np.array([[-1e308, 1e308], [0.0, 1.0]], dtype=np.float64), 1)

    for bad_factor in (True, 0, 3, 8, 1.0):
        with pytest.raises(ValueError):
            tp.normalize(good, bad_factor)  # type: ignore[arg-type]


def test_resample_labels_high_ids_empty_negatives_odd_edges_and_lost_label_refusal() -> None:
    high_a = np.uint32(2**31)
    high_b = np.uint32(2**31 + 17)
    high_c = np.uint32(2**32 - 1)

    labels = np.zeros((13, 17), dtype=np.uint32)
    labels[0:4, 0:4] = high_a
    labels[4:8, 8:12] = high_b
    labels[9:13, 13:17] = high_c

    for factor in (1, 2, 4):
        out = tp.resample_labels(labels, factor)
        assert out.dtype == np.uint32
        assert out.shape == ((13 + factor - 1) // factor, (17 + factor - 1) // factor)
        assert set(np.unique(out).tolist()) == {0, int(high_a), int(high_b), int(high_c)}

    # int64 with valid uint32 values including high bit is accepted and converted to uint32.
    labels_i64 = labels.astype(np.int64)
    assert np.array_equal(tp.resample_labels(labels_i64, 1), labels)

    # Empty negative succeeds across all supported factors.
    empty = np.zeros((13, 17), dtype=np.uint32)
    for factor in (1, 2, 4):
        out = tp.resample_labels(empty, factor)
        assert out.dtype == np.uint32
        assert out.shape == ((13 + factor - 1) // factor, (17 + factor - 1) // factor)
        assert not out.any()

    # A 1px cell off the sampling lattice must be refused rather than silently dropped.
    lost = labels.copy()
    lost[0, 5] = np.uint32(42)  # factor=2 samples rows 1,3,... so row 0 is missed
    with pytest.raises(ValueError, match="loses labels"):
        tp.resample_labels(lost, 2)
    with pytest.raises(ValueError, match="loses labels"):
        tp.resample_labels(lost, 4)

    # Invalid dtypes / ranges / shapes refused.
    with pytest.raises(ValueError):
        tp.resample_labels(np.array([[-1, 0], [0, 1]], dtype=np.int32), 1)
    with pytest.raises(ValueError):
        tp.resample_labels(np.array([[0, 2**32]], dtype=np.uint64), 1)
    with pytest.raises(ValueError):
        tp.resample_labels(np.zeros((4, 4), dtype=np.float32), 1)
    with pytest.raises(ValueError):
        tp.prepare_pair(
            np.arange(16, dtype=np.float32).reshape(4, 4),
            np.zeros((4, 5), dtype=np.uint32),
            _config(downsample=1),
        )


def test_targets_xy_offset_axes_signs_clipping_high_ids_and_empty_negative() -> None:
    high_id = np.uint32(2**31 + 12345)
    labels = np.zeros((24, 30), dtype=np.uint32)
    # Asymmetric rectangle: rows 4..10 (centroid y=7.0), cols 6..20 (centroid x=13.0).
    labels[4:11, 6:21] = high_id

    scale = 10.0
    targets, centers = tp._targets(labels, scale)
    assert targets.shape == (4, 24, 30)
    assert targets.dtype == np.float32
    assert np.array_equal(targets[0], (labels > 0).astype(np.float32))
    assert np.array_equal(
        targets[1],
        find_boundaries(labels, connectivity=2, mode="thick").astype(np.float32),
    )
    np.testing.assert_array_equal(centers, np.array([[7, 13]], dtype=np.int32))

    # Channel 2 is offset_x = (cx - x) / scale; channel 3 is offset_y = (cy - y) / scale.
    assert targets[2, 7, 6] == pytest.approx((13.0 - 6.0) / scale)
    assert targets[2, 7, 20] == pytest.approx((13.0 - 20.0) / scale)
    assert targets[2, 7, 13] == pytest.approx(0.0)
    assert targets[3, 4, 13] == pytest.approx((7.0 - 4.0) / scale)
    assert targets[3, 10, 13] == pytest.approx((7.0 - 10.0) / scale)
    assert targets[3, 7, 13] == pytest.approx(0.0)

    # Background pixels have zero offsets.
    assert np.all(targets[2:, labels == 0] == 0.0)

    # Offsets clip to [-1, 1] when cell span exceeds scale.
    clipped, _ = tp._targets(labels, scale=2.0)
    assert clipped[2, 7, 6] == pytest.approx(1.0)
    assert clipped[2, 7, 20] == pytest.approx(-1.0)
    assert clipped[3, 4, 13] == pytest.approx(1.0)
    assert clipped[3, 10, 13] == pytest.approx(-1.0)

    # Empty negative yields zero targets and empty centers.
    empty_t, empty_c = tp._targets(np.zeros((16, 18), dtype=np.uint32), scale=8.0)
    assert empty_t.shape == (4, 16, 18)
    assert not empty_t.any()
    assert empty_c.shape == (0, 2)

    assert tp.offset_scale(_config(diameter_px=12, downsample=2)) == 8.0
    assert tp.offset_scale(_config(diameter_px=40, downsample=2)) == 20.0


def test_sample_patches_deterministic_d4_image_vector_correspondence() -> None:
    size = 64
    yy, xx = np.mgrid[:size, :size].astype(np.float32)
    # Asymmetric image strictly inside [0.2, 0.8] so affine jitter never clips.
    image = (
        0.25 + 0.30 * (yy / (size - 1)) + 0.20 * (xx / (size - 1)) + 0.05 * ((yy < 15) & (xx < 10))
    ).astype(np.float32)

    # Asymmetric L-shaped cell with distinct X and Y centroids and high-bit ID.
    labels = np.zeros((size, size), dtype=np.uint32)
    labels[10:34, 14:22] = np.uint32(2**31 + 7)
    labels[26:34, 14:44] = np.uint32(2**31 + 7)

    cfg = _config(patch_size=size, patches_per_field=64, augment=True, diameter_px=32, downsample=1)
    scale = tp.offset_scale(cfg)

    all_ops = [(t, fy, fx) for t in (0, 1) for fy in (0, 1) for fx in (0, 1)]
    ref_images = {op: _apply_d4(image, op) for op in all_ops}
    ref_targets = {op: tp._targets(_apply_d4(labels, op), scale)[0] for op in all_ops}

    patches_a = list(tp.sample_patches(image, labels, cfg, np.random.default_rng(12345)))
    patches_b = list(tp.sample_patches(image, labels, cfg, np.random.default_rng(12345)))
    patches_c = list(tp.sample_patches(image, labels, cfg, np.random.default_rng(54321)))
    assert len(patches_a) == 64

    # Seeded determinism and seed sensitivity.
    for (xa, ta, va), (xb, tb, vb) in zip(patches_a, patches_b, strict=True):
        assert np.array_equal(xa, xb)
        assert np.array_equal(ta, tb)
        assert np.array_equal(va, vb)
    assert any(not np.array_equal(a[0], c[0]) for a, c in zip(patches_a, patches_c, strict=True))

    seen_ops: set[tuple[int, int, int]] = set()
    for x, t, valid in patches_a:
        assert x.shape == (1, size, size) and x.dtype == np.float32
        assert t.shape == (4, size, size) and t.dtype == np.float32
        assert valid.shape == (size, size) and valid.dtype == bool and valid.all()
        assert np.isfinite(x).all() and x.min() >= 0.0 and x.max() <= 1.0

        matches = [op for op, rt in ref_targets.items() if np.array_equal(t[0], rt[0])]
        assert len(matches) == 1
        op = matches[0]
        seen_ops.add(op)

        # Verify boundary and both X/Y vector channels match recomputing targets on g(labels).
        np.testing.assert_allclose(t, ref_targets[op], rtol=1e-6, atol=1e-6)

        # Verify the image underwent the exact same D4 element modulo positive-slope affine jitter.
        ref_x = ref_images[op].ravel()
        got_x = x[0].ravel()
        slope, intercept = np.polyfit(ref_x, got_x, 1)
        assert 0.79 <= slope <= 1.21
        np.testing.assert_allclose(got_x, slope * ref_x + intercept, rtol=1e-5, atol=1e-5)

    assert seen_ops == set(all_ops)


def test_sample_patches_padded_small_field_empty_negative_and_full_field_centroid() -> None:
    # 1) Non-square field smaller than patch_size: valid tracks D4; padding has zero target.
    h, w, size = 27, 41, 64
    image = np.linspace(0.1, 0.9, h * w, dtype=np.float32).reshape(h, w)
    labels = np.zeros((h, w), dtype=np.uint32)
    labels[6:18, 10:28] = np.uint32(9)
    cfg = _config(patch_size=size, patches_per_field=12, augment=True, diameter_px=24, downsample=1)

    base_valid = np.zeros((size, size), dtype=bool)
    base_valid[:h, :w] = True
    all_ops = [(t, fy, fx) for t in (0, 1) for fy in (0, 1) for fx in (0, 1)]
    valid_variants = {_apply_d4(base_valid, op).tobytes() for op in all_ops}

    for x, t, valid in tp.sample_patches(image, labels, cfg, np.random.default_rng(7)):
        assert x.shape == (1, size, size) and np.isfinite(x).all()
        assert x.min() >= 0.0 and x.max() <= 1.0
        assert int(valid.sum()) == h * w
        assert valid.tobytes() in valid_variants
        assert np.all(t[:, ~valid] == 0.0)

    # 2) Empty negative smaller than patch_size yields finite images and zero targets.
    empty_labels = np.zeros((h, w), dtype=np.uint32)
    for x, t, valid in tp.sample_patches(image, empty_labels, cfg, np.random.default_rng(9)):
        assert np.isfinite(x).all()
        assert not t.any()
        assert int(valid.sum()) == h * w

    # 3) Whole-field centroid is computed before cropping: a cell spanning a crop edge still points
    #    toward its true full-field center when training=False (no D4/jitter).
    big_h, big_w = 96, 96
    big_img = np.linspace(0.0, 1.0, big_h * big_w, dtype=np.float32).reshape(big_h, big_w)
    big_labels = np.zeros((big_h, big_w), dtype=np.uint32)
    # Place a single cell spanning rows 50..74 (centroid y=62, x=48).
    big_labels[50:75, 38:59] = np.uint32(3)
    full_targets, _ = tp._targets(big_labels, tp.offset_scale(cfg))
    cfg_no_aug = _config(
        patch_size=64, patches_per_field=4, augment=False, diameter_px=24, downsample=1
    )
    for x, t, valid in tp.sample_patches(
        big_img, big_labels, cfg_no_aug, np.random.default_rng(3), training=False
    ):
        assert valid.all()
        # Recover exact crop offset from the unique monotonic intensity ramp.
        top_left_val = float(x[0, 0, 0])
        idx = int(round(top_left_val * (big_h * big_w - 1)))
        top, left = divmod(idx, big_w)
        np.testing.assert_allclose(x[0], big_img[top : top + 64, left : left + 64], atol=1e-6)
        np.testing.assert_allclose(t, full_targets[:, top : top + 64, left : left + 64], atol=1e-6)


@pytest.mark.parametrize("shape", [(137, 149), (37, 145), (145, 37), (31, 43)])
def test_tiled_logits_overlap_continuity_with_analytic_predictor(
    shape: tuple[int, int],
) -> None:
    h, w = shape
    size = 64
    yy, xx = np.mgrid[:h, :w].astype(np.float32)
    image = np.clip(
        0.5 + 0.35 * np.sin(yy / 11.0) * np.cos(xx / 13.0) + 0.1 * (xx / max(w - 1, 1)),
        0.0,
        1.0,
    ).astype(np.float32)

    def analytic_forward(batch: np.ndarray) -> np.ndarray:
        p = batch[0, 0]
        return np.stack(
            [
                2.5 * p - 1.0,
                -1.5 * p + 0.75,
                np.sin(2.0 * p),
                p * p - 0.25,
            ],
            axis=0,
        )[None].astype(np.float32)

    expected = analytic_forward(image[None, None])[0]
    actual = tp.tiled_logits(image, size, analytic_forward)
    assert actual.shape == (4, h, w)
    assert actual.dtype == np.float32
    assert np.isfinite(actual).all()
    np.testing.assert_allclose(actual, expected, rtol=1e-5, atol=1e-5)


def test_tiled_logits_tapered_window_suppresses_border_artifact_and_checks_errors() -> None:
    size = 64
    h, w = 137, 141
    image = np.linspace(0.0, 1.0, h * w, dtype=np.float32).reshape(h, w)

    # Predictor returns exact 2.0 everywhere except a +4.0 spike on the 1px outer tile rim.
    def border_artifact_forward(batch: np.ndarray) -> np.ndarray:
        out = np.full((1, 4, size, size), 2.0, dtype=np.float32)
        out[:, :, 0, :] += 4.0
        out[:, :, -1, :] += 4.0
        out[:, :, :, 0] += 4.0
        out[:, :, :, -1] += 4.0
        return out

    calls = 0

    def count_check() -> None:
        nonlocal calls
        calls += 1

    blended = tp.tiled_logits(image, size, border_artifact_forward, check=count_check)
    assert calls == 9  # 3x3 tiles for 137x141 with size=64, stride=48
    # At interior tile seam y=63 (bottom rim of tile 0, interior of tile 1),
    # tile 0 has tapered weight 1/(2*pad) = 1/16 while tile 1 has full weight 1.0.
    seam_error = float(np.abs(blended[0, 63, 70] - 2.0))
    assert seam_error == pytest.approx(4.0 / 17.0, rel=1e-5, abs=1e-5)

    # Callback cancellation aborts immediately.
    def cancel() -> None:
        raise RuntimeError("cancelled")

    with pytest.raises(RuntimeError, match="cancelled"):
        tp.tiled_logits(image, size, border_artifact_forward, check=cancel)

    # Invalid inputs and non-finite/malformed predictor outputs are rejected.
    with pytest.raises(ValueError):
        tp.tiled_logits(image.astype(np.float64), size, border_artifact_forward)
    bad_img = image.copy()
    bad_img[0, 0] = np.nan
    with pytest.raises(ValueError):
        tp.tiled_logits(bad_img, size, border_artifact_forward)
    with pytest.raises(ValueError):
        tp.tiled_logits(image, 96, border_artifact_forward)
    with pytest.raises(ValueError):
        tp.tiled_logits(
            image[:64, :64],
            size,
            lambda b: np.full((1, 4, size, size), np.nan, dtype=np.float32),
        )
    with pytest.raises(ValueError):
        tp.tiled_logits(
            image[:64, :64],
            size,
            lambda b: np.zeros((1, 3, size, size), dtype=np.float32),
        )


def test_decode_touching_instances_fallback_island_min_area_and_empty_negative() -> None:
    shape = (80, 96)
    cfg = _config(diameter_px=24, downsample=1, min_area_px=30)

    # Two touching disks (radius 10, centers 20px apart -> touching single foreground component).
    gt = np.zeros(shape, dtype=np.uint32)
    left_disk = _disk_mask(shape, 40, 26, 10)
    right_disk = _disk_mask(shape, 40, 46, 10)
    gt[left_disk] = 1
    gt[right_disk & ~left_disk] = 2

    # Tiny noise fragment (< min_area_px=30) to verify area filtering and sequential relabeling.
    gt[5:8, 5:8] = 3

    logits = _oracle_logits_from_labels(gt, cfg)
    decoded = tp.decode(logits, cfg, shape)
    assert decoded.shape == shape
    assert decoded.dtype == np.uint32
    assert set(np.unique(decoded).tolist()) == {0, 1, 2}

    # Each recovered instance corresponds cleanly to one of the two touching disks.
    overlaps = []
    for pred_id in (1, 2):
        pred_mask = decoded == pred_id
        iou_l = (pred_mask & left_disk).sum() / (pred_mask | left_disk).sum()
        iou_r = (pred_mask & right_disk).sum() / (pred_mask | right_disk).sum()
        overlaps.append((float(iou_l), float(iou_r)))
    assert max(a for a, _ in overlaps) > 0.85
    assert max(b for _, b in overlaps) > 0.85
    assert (overlaps[0][0] > overlaps[0][1]) != (overlaps[1][0] > overlaps[1][1])

    # Touching cells separated by <= reach (with oversized diameter_px) merge into one instance.
    cfg_oversized = _config(diameter_px=120, downsample=1, min_area_px=30)
    merged = tp.decode(_oracle_logits_from_labels(gt, cfg_oversized), cfg_oversized, shape)
    assert set(np.unique(merged).tolist()) == {0, 1}

    # Disconnected smaller cell within `reach` of a larger cell survives via fallback marker.
    cfg_large_reach = _config(diameter_px=64, downsample=1, min_area_px=12)
    islands = np.zeros(shape, dtype=np.uint32)
    islands[_disk_mask(shape, 40, 30, 16)] = 1
    # Place disconnected small disk (radius 3 -> area ~29) just 4px away (well inside reach=17).
    islands[_disk_mask(shape, 40, 52, 3)] = 2
    island_logits = _oracle_logits_from_labels(islands, cfg_large_reach)
    recovered = tp.decode(island_logits, cfg_large_reach, shape)
    assert set(np.unique(recovered).tolist()) == {0, 1, 2}

    # Border-touching cell whose offset vectors vote off-grid is handled cleanly without error.
    border_logits = np.full((4, *shape), -6.0, dtype=np.float32)
    border_logits[0, :12, :12] = 6.0
    border_logits[2, :12, :12] = -3.0  # votes negative x (off-grid)
    border_logits[3, :12, :12] = -3.0  # votes negative y (off-grid)
    border_out = tp.decode(border_logits, cfg, shape)
    assert set(np.unique(border_out).tolist()) == {0, 1}

    # Empty negative (all fg_logit < 0) returns all-zero uint32 of exact shape.
    empty_logits = np.full((4, *shape), -4.0, dtype=np.float32)
    empty_out = tp.decode(empty_logits, cfg, shape)
    assert empty_out.shape == shape and empty_out.dtype == np.uint32 and not empty_out.any()

    # Extreme finite logits remain finite; non-finite or wrong-shape logits are refused.
    extreme = np.where(logits >= 0, 500.0, -500.0).astype(np.float32)
    extreme_out = tp.decode(extreme, cfg, shape)
    assert extreme_out.shape == shape and extreme_out.dtype == np.uint32

    bad_logits = logits.copy()
    bad_logits[0, 0, 0] = np.inf
    with pytest.raises(ValueError, match="Head dimensions"):
        tp.decode(bad_logits, cfg, shape)
    with pytest.raises(ValueError, match="Head dimensions"):
        tp.decode(logits[:, :-1, :], cfg, shape)


@pytest.mark.parametrize("factor,shape", [(2, (53, 61)), (4, (55, 67))])
def test_decode_and_infer_preserve_odd_native_dimensions_and_native_min_area(
    factor: int,
    shape: tuple[int, int],
) -> None:
    cfg = _config(patch_size=64, downsample=factor, diameter_px=6 * factor, min_area_px=32)
    grid_shape = tuple((n + factor - 1) // factor for n in shape)

    # Native image with one large bright disk (>= 32 native px) and one tiny dot (< 32 native px).
    image = np.zeros(shape, dtype=np.float32)
    image[_disk_mask(shape, shape[0] // 2, shape[1] // 2, 10)] = 1.0
    image[2 : 2 + factor, 2 : 2 + factor] = 0.8  # area = factor^2 <= 16 < min_area_px=32

    def threshold_predictor(batch: np.ndarray) -> np.ndarray:
        fg = np.where(batch[0, 0] > 0.5, 6.0, -6.0).astype(np.float32)
        out = np.zeros((1, 4, 64, 64), dtype=np.float32)
        out[0, 0] = fg
        out[0, 1] = -6.0
        return out

    checks = 0

    def on_check() -> None:
        nonlocal checks
        checks += 1

    result = tp.infer(image, cfg, threshold_predictor, check=on_check)
    assert result.shape == shape
    assert result.dtype == np.uint32
    assert set(np.unique(result).tolist()) == {0, 1}
    assert checks >= 2  # at least one tile check + one post-tiling check

    # Verify decode directly rejects native-grid logits when downsample > 1.
    wrong_logits = np.zeros((4, *shape), dtype=np.float32)
    with pytest.raises(ValueError, match="Head dimensions"):
        tp.decode(wrong_logits, cfg, shape)

    # Empty downsampled logits still decode to exact odd native shape.
    empty_down = np.full((4, *grid_shape), -5.0, dtype=np.float32)
    empty_native = tp.decode(empty_down, cfg, shape)
    assert empty_native.shape == shape and not empty_native.any()
