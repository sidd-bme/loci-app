from __future__ import annotations

import numpy as np
import pytest

from loci_engine import training_metrics
from loci_engine.annotation_evaluation import compare_labels
from loci_engine.training_metrics import (
    MAX_INSTANCES,
    MAX_PIXELS,
    MAX_WORKING_BYTES,
    MIN_WORKING_BYTES,
    field_scores,
)

EXPECTED_KEYS = {
    "reference_count",
    "prediction_count",
    "count_delta",
    "foreground_iou",
    "splits",
    "merges",
    "matches50",
    "matches75",
    "f1_50",
    "f1_75",
    "object_jaccard_50",
    "object_jaccard_75",
}


def _engine_parity_expected(reference: np.ndarray, prediction: np.ndarray) -> dict[str, object]:
    """Project annotation_evaluation.compare_labels onto field_scores' exact schema."""
    report = compare_labels(
        reference,
        prediction,
        semantics="instances",
        iou_thresholds=[0.5, 0.75],
        working_bytes=64 * 1024**2,
    )
    inst = report["instances"]
    s50, s75 = inst["scores"]
    nr = inst["reference_count"]
    npred = inst["prediction_count"]
    tp50 = s50["true_positive"]
    tp75 = s75["true_positive"]
    total = nr + npred
    return {
        "reference_count": nr,
        "prediction_count": npred,
        "count_delta": inst["count_error_signed"],
        "foreground_iou": report["region"]["iou"],
        "splits": inst["split_reference_any_overlap"],
        "merges": inst["merge_prediction_any_overlap"],
        "matches50": tp50,
        "matches75": tp75,
        "f1_50": s50["f1"],
        "f1_75": s75["f1"],
        "object_jaccard_50": tp50 / (total - tp50) if total else None,
        "object_jaccard_75": tp75 / (total - tp75) if total else None,
    }


def _assert_schema_and_parity(
    got: dict[str, int | float | None],
    expected: dict[str, object],
) -> None:
    assert set(got.keys()) == EXPECTED_KEYS
    for key in (
        "reference_count",
        "prediction_count",
        "count_delta",
        "splits",
        "merges",
        "matches50",
        "matches75",
    ):
        assert type(got[key]) is int
        assert got[key] == expected[key], f"mismatch on {key}: {got[key]} != {expected[key]}"
    for key in (
        "foreground_iou",
        "f1_50",
        "f1_75",
        "object_jaccard_50",
        "object_jaccard_75",
    ):
        if expected[key] is None:
            assert got[key] is None, f"expected None for {key}, got {got[key]!r}"
        else:
            assert type(got[key]) is float
            assert got[key] == pytest.approx(expected[key], rel=0.0, abs=1e-15), (
                f"mismatch on {key}: {got[key]} != {expected[key]}"
            )


def _random_patchy_mask(
    rng: np.random.Generator,
    shape: tuple[int, int],
    num_objects: int,
    *,
    high_ids: bool = False,
) -> np.ndarray:
    h, w = shape
    mask = np.zeros((h, w), dtype=np.uint32)
    if num_objects == 0:
        return mask
    if high_ids:
        pool = rng.integers(1, 2**32, size=num_objects * 2, dtype=np.uint64)
        ids = np.unique(pool).astype(np.uint32)[:num_objects]
    else:
        ids = np.arange(1, num_objects + 1, dtype=np.uint32)
    for obj_id in ids:
        rh = int(rng.integers(1, max(2, h // 2 + 1)))
        rw = int(rng.integers(1, max(2, w // 2 + 1)))
        y0 = int(rng.integers(0, h - rh + 1))
        x0 = int(rng.integers(0, w - rw + 1))
        mask[y0 : y0 + rh, x0 : x0 + rw] = obj_id
    return mask


def test_randomized_small_engine_parity_patchy_and_noisy(monkeypatch: pytest.MonkeyPatch) -> None:
    rng = np.random.default_rng(20261214)
    shapes = [(1, 1), (1, 17), (17, 1), (6, 9), (15, 21), (24, 32)]
    for trial in range(80):
        shape = shapes[trial % len(shapes)]
        if trial % 3 == 0:
            # High-entropy pixel-wise random labels (exercises non-RLE sort path).
            max_id = int(rng.integers(1, 14))
            ref = rng.integers(0, max_id + 1, size=shape, dtype=np.uint32)
            pred = rng.integers(0, max_id + 1, size=shape, dtype=np.uint32)
        else:
            # Patchy blob masks (exercises RLE compression path), half with high uint32 IDs.
            high_ids = trial % 2 == 1
            nr = int(rng.integers(0, 20))
            npred = int(rng.integers(0, 20))
            ref = _random_patchy_mask(rng, shape, nr, high_ids=high_ids)
            pred = _random_patchy_mask(rng, shape, npred, high_ids=high_ids)

        expected = _engine_parity_expected(ref, pred)
        got_single = field_scores(ref, pred)
        _assert_schema_and_parity(got_single, expected)

        # Force multi-chunk scanning and multi-block edge processing on the same inputs.
        monkeypatch.setattr(training_metrics, "DEFAULT_CHUNK_PIXELS", 19)
        got_chunked = field_scores(ref, pred)
        monkeypatch.undo()
        assert got_chunked == got_single


def test_explicit_ambiguous_ties_and_exact_thresholds() -> None:
    # 1. Exact 50/50 split (K_{1,2}): ref 1 (area 4) split into pred 10 (2) and pred 20 (2).
    ref_split = np.array([[1, 1, 1, 1]], dtype=np.uint32)
    pred_split = np.array([[10, 10, 20, 20]], dtype=np.uint32)
    got_split = field_scores(ref_split, pred_split)
    _assert_schema_and_parity(got_split, _engine_parity_expected(ref_split, pred_split))
    assert got_split == {
        "reference_count": 1,
        "prediction_count": 2,
        "count_delta": 1,
        "foreground_iou": 1.0,
        "splits": 1,
        "merges": 0,
        "matches50": 1,
        "matches75": 0,
        "f1_50": 2 / 3,
        "f1_75": 0.0,
        "object_jaccard_50": 0.5,
        "object_jaccard_75": 0.0,
    }

    # 2. Exact 50/50 merge (K_{2,1}): ref 1 (2) and ref 2 (2) merged into pred 10 (4).
    got_merge = field_scores(pred_split, ref_split)
    _assert_schema_and_parity(got_merge, _engine_parity_expected(pred_split, ref_split))
    assert got_merge == {
        "reference_count": 2,
        "prediction_count": 1,
        "count_delta": -1,
        "foreground_iou": 1.0,
        "splits": 0,
        "merges": 1,
        "matches50": 1,
        "matches75": 0,
        "f1_50": 2 / 3,
        "f1_75": 0.0,
        "object_jaccard_50": 0.5,
        "object_jaccard_75": 0.0,
    }

    # 3. Combined scene: 2 K_{1,2} ties, 2 K_{2,1} ties, 1 uneven 3:1 split (IoU=0.75),
    # 1 symmetric 4-way crossing (all IoU=1/3), 1 three-way split (all IoU=1/3).
    ref = np.zeros((7, 6), dtype=np.uint32)
    pred = np.zeros((7, 6), dtype=np.uint32)
    # Row 0: K_{1,2} split #1
    ref[0, :4] = 1
    pred[0, :2], pred[0, 2:4] = 101, 102
    # Row 1: K_{1,2} split #2
    ref[1, :4] = 2
    pred[1, :2], pred[1, 2:4] = 103, 104
    # Row 2: K_{2,1} merge #1
    ref[2, :2], ref[2, 2:4] = 3, 4
    pred[2, :4] = 105
    # Row 3: K_{2,1} merge #2
    ref[3, :2], ref[3, 2:4] = 5, 6
    pred[3, :4] = 106
    # Row 4: 3:1 split -> IoU(7, 107) = 3/4 = 0.75, IoU(7, 108) = 1/4
    ref[4, :4] = 7
    pred[4, :3], pred[4, 3:4] = 107, 108
    # Row 5: 3-way even split -> all IoU = 2/6 = 1/3 < 0.50
    ref[5, :6] = 8
    pred[5, 0:2], pred[5, 2:4], pred[5, 4:6] = 109, 110, 111
    # Row 6 + cols 4..5 of rows 0..1: 2x2 crossing -> all IoU = 1/3 < 0.50
    ref[0, 4:6], ref[1, 4:6] = 9, 10
    pred[0:2, 4], pred[0:2, 5] = 112, 113

    got_mix = field_scores(ref, pred)
    _assert_schema_and_parity(got_mix, _engine_parity_expected(ref, pred))
    assert got_mix["reference_count"] == 10
    assert got_mix["prediction_count"] == 13
    assert got_mix["matches50"] == 5
    assert got_mix["matches75"] == 1
    assert got_mix["splits"] == 6  # refs 1, 2, 7, 8, 9, 10
    assert got_mix["merges"] == 4  # preds 105, 106, 112, 113


@pytest.mark.parametrize(
    ("inter", "ref_only", "pred_only", "want50", "want75"),
    [
        (1, 0, 1, 1, 0),  # IoU = 1/2 = 0.50 exact
        (100, 0, 101, 0, 0),  # IoU = 100/201 < 0.50
        (100, 101, 0, 0, 0),  # IoU = 100/201 < 0.50 (symmetric)
        (100, 50, 50, 1, 0),  # IoU = 100/200 = 0.50 exact
        (100, 50, 51, 0, 0),  # IoU = 100/201 < 0.50
        (3, 0, 1, 1, 1),  # IoU = 3/4 = 0.75 exact
        (3, 1, 0, 1, 1),  # IoU = 3/4 = 0.75 exact (symmetric)
        (300, 0, 101, 1, 0),  # IoU = 300/401 < 0.75
        (6, 1, 1, 1, 1),  # IoU = 6/8 = 0.75 exact
        (5, 1, 1, 1, 0),  # IoU = 5/7 < 0.75
        (3000, 500, 500, 1, 1),  # IoU = 3000/4000 = 0.75 exact
        (3000, 500, 501, 1, 0),  # IoU = 3000/4001 < 0.75
    ],
)
def test_exact_integer_threshold_boundaries(
    inter: int,
    ref_only: int,
    pred_only: int,
    want50: int,
    want75: int,
) -> None:
    total = inter + ref_only + pred_only
    ref = np.zeros((1, total), dtype=np.uint32)
    pred = np.zeros((1, total), dtype=np.uint32)
    ref[0, : inter + ref_only] = 7
    pred[0, :inter] = 9
    pred[0, inter + ref_only :] = 9
    got = field_scores(ref, pred)
    _assert_schema_and_parity(got, _engine_parity_expected(ref, pred))
    assert got["matches50"] == want50
    assert got["matches75"] == want75


def test_empty_and_disjoint_masks() -> None:
    zeros = np.zeros((4, 5), dtype=np.uint32)
    both_empty = field_scores(zeros, zeros)
    _assert_schema_and_parity(both_empty, _engine_parity_expected(zeros, zeros))
    assert both_empty == {
        "reference_count": 0,
        "prediction_count": 0,
        "count_delta": 0,
        "foreground_iou": None,
        "splits": 0,
        "merges": 0,
        "matches50": 0,
        "matches75": 0,
        "f1_50": None,
        "f1_75": None,
        "object_jaccard_50": None,
        "object_jaccard_75": None,
    }

    nonempty = np.zeros((4, 5), dtype=np.uint32)
    nonempty[0, 0] = 1
    nonempty[3, 4] = 2

    ref_empty = field_scores(zeros, nonempty)
    _assert_schema_and_parity(ref_empty, _engine_parity_expected(zeros, nonempty))
    assert ref_empty["count_delta"] == 2
    assert ref_empty["foreground_iou"] == 0.0
    assert ref_empty["f1_50"] == 0.0
    assert ref_empty["f1_75"] == 0.0
    assert ref_empty["object_jaccard_50"] == 0.0
    assert ref_empty["object_jaccard_75"] == 0.0

    pred_empty = field_scores(nonempty, zeros)
    _assert_schema_and_parity(pred_empty, _engine_parity_expected(nonempty, zeros))
    assert pred_empty["count_delta"] == -2
    assert pred_empty["foreground_iou"] == 0.0
    assert pred_empty["f1_50"] == 0.0
    assert pred_empty["object_jaccard_50"] == 0.0

    disjoint = np.zeros((4, 5), dtype=np.uint32)
    disjoint[1, 2] = 99
    got_disjoint = field_scores(nonempty, disjoint)
    _assert_schema_and_parity(got_disjoint, _engine_parity_expected(nonempty, disjoint))
    assert got_disjoint["reference_count"] == 2
    assert got_disjoint["prediction_count"] == 1
    assert got_disjoint["foreground_iou"] == 0.0
    assert got_disjoint["matches50"] == 0
    assert got_disjoint["f1_50"] == 0.0
    assert got_disjoint["object_jaccard_50"] == 0.0


def test_borders_corners_extreme_shapes_and_readonly_strided_views(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 1x1 grids
    one = np.array([[5]], dtype=np.uint32)
    zero = np.array([[0]], dtype=np.uint32)
    _assert_schema_and_parity(field_scores(one, one), _engine_parity_expected(one, one))
    _assert_schema_and_parity(field_scores(zero, zero), _engine_parity_expected(zero, zero))
    _assert_schema_and_parity(field_scores(one, zero), _engine_parity_expected(one, zero))

    # Border and corner touching objects
    ref = np.zeros((5, 6), dtype=np.uint32)
    pred = np.zeros((5, 6), dtype=np.uint32)
    # 4 single-pixel corners
    ref[0, 0], ref[0, 5], ref[4, 0], ref[4, 5] = 1, 2, 3, 4
    pred[0, 0], pred[0, 5], pred[4, 0], pred[4, 5] = 11, 12, 13, 14
    # Full top/bottom border segments (excluding corners)
    ref[0, 1:5] = 5
    pred[0, 1:4] = 15  # IoU = 3/4 = 0.75
    ref[4, 1:5] = 6
    pred[4, 1:3] = 16  # IoU = 2/4 = 0.50
    # Left/right border segments
    ref[1:4, 0] = 7
    pred[1:4, 0] = 17  # IoU = 1.0
    ref[1:4, 5] = 8
    pred[1:2, 5] = 18  # IoU = 1/3 < 0.50

    ref_copy, pred_copy = ref.copy(), pred.copy()
    ref.flags.writeable = False
    pred.flags.writeable = False
    got = field_scores(ref, pred)
    _assert_schema_and_parity(got, _engine_parity_expected(ref, pred))
    assert got["matches50"] == 7
    assert got["matches75"] == 6
    assert np.array_equal(ref, ref_copy)
    assert np.array_equal(pred, pred_copy)

    # Transposed (Fortran-contiguous) and negatively-strided non-contiguous views
    got_t = field_scores(ref.T, pred.T)
    assert got_t == got
    got_rev = field_scores(ref[::-1, ::-1], pred[::-1, ::-1])
    assert got_rev == got

    # Wide 1 x W grid with width > DEFAULT_CHUNK_PIXELS (exercises horizontal chunking)
    monkeypatch.setattr(training_metrics, "DEFAULT_CHUNK_PIXELS", 32)
    wide_ref = np.zeros((1, 200), dtype=np.uint32)
    wide_pred = np.zeros((1, 200), dtype=np.uint32)
    wide_ref[0, 10:90] = 42  # crosses multiple 32-pixel chunks
    wide_pred[0, 20:90] = 99  # IoU = 70/80 = 0.875
    wide_ref[0, 110:150] = 43
    wide_pred[0, 110:130] = 100
    wide_pred[0, 130:150] = 101  # exact 50/50 split across chunks
    got_wide = field_scores(wide_ref, wide_pred)
    _assert_schema_and_parity(got_wide, _engine_parity_expected(wide_ref, wide_pred))
    assert got_wide["matches50"] == 2
    assert got_wide["matches75"] == 1
    assert got_wide["splits"] == 1


def test_disconnected_labels_and_uint32_max(monkeypatch: pytest.MonkeyPatch) -> None:
    u32_max = np.uint32(2**32 - 1)  # 4_294_967_295
    u32_max_m1 = np.uint32(2**32 - 2)
    u32_high = np.uint32(2**31)
    u32_mid = np.uint32(2**31 - 1)

    ref = np.zeros((6, 6), dtype=np.uint32)
    pred = np.zeros((6, 6), dtype=np.uint32)

    # Disconnected u32_max spanning opposite corners (4 pixels total), split 50/50 in pred
    ref[0, 0] = u32_max
    ref[0, 5] = u32_max
    ref[5, 0] = u32_max
    ref[5, 5] = u32_max
    pred[0, 0] = u32_max
    pred[5, 5] = u32_max
    pred[0, 5] = u32_max_m1
    pred[5, 0] = u32_max_m1

    # Disconnected u32_high matching u32_mid with IoU = 3/4 = 0.75
    ref[1, 1] = u32_high
    ref[3, 4] = u32_high
    ref[4, 2] = u32_high
    ref[2, 5] = u32_high
    pred[1, 1] = u32_mid
    pred[3, 4] = u32_mid
    pred[4, 2] = u32_mid

    # Single-pixel ID 1 matching u32_max-2? No, use distinct ID 1 -> 1
    ref[2, 2] = 1
    pred[2, 2] = 1

    monkeypatch.setattr(training_metrics, "DEFAULT_CHUNK_PIXELS", 7)
    got = field_scores(ref, pred)
    _assert_schema_and_parity(got, _engine_parity_expected(ref, pred))
    assert got["reference_count"] == 3
    assert got["prediction_count"] == 4
    assert got["splits"] == 1
    assert got["merges"] == 0
    assert got["matches50"] == 3
    assert got["matches75"] == 2


def test_input_validation_limits_memory_budget_and_cancellation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    valid = np.zeros((4, 4), dtype=np.uint32)

    # Non-ndarray and masked arrays
    with pytest.raises(ValueError, match="2D YX"):
        field_scores([[1, 0], [0, 1]], valid[:2, :2])  # type: ignore[arg-type]
    masked = np.ma.masked_array(valid, mask=np.zeros_like(valid, dtype=bool))
    with pytest.raises(ValueError, match="2D YX"):
        field_scores(masked, valid)

    # Wrong dimensionality or empty shapes
    with pytest.raises(ValueError, match="2D YX"):
        field_scores(np.zeros((4,), dtype=np.uint32), valid)
    with pytest.raises(ValueError, match="2D YX"):
        field_scores(np.zeros((1, 4, 4), dtype=np.uint32), np.zeros((1, 4, 4), dtype=np.uint32))
    with pytest.raises(ValueError, match="2D YX"):
        field_scores(np.zeros((0, 4), dtype=np.uint32), np.zeros((0, 4), dtype=np.uint32))

    # Wrong dtypes (including non-native byte order)
    for bad_dtype in (np.int32, np.uint16, np.uint64, np.int64, np.float32, np.bool_, ">u4"):
        if np.dtype(bad_dtype) == np.dtype(np.uint32):
            continue
        with pytest.raises(ValueError, match="uint32"):
            field_scores(np.zeros((2, 2), dtype=bad_dtype), np.zeros((2, 2), dtype=np.uint32))

    # Shape mismatch
    with pytest.raises(ValueError, match="shapes"):
        field_scores(np.zeros((2, 3), dtype=np.uint32), np.zeros((3, 2), dtype=np.uint32))

    # Invalid working_bytes & check
    for bad_wb in (True, False, 1.5, MIN_WORKING_BYTES - 1, MAX_WORKING_BYTES + 1):
        with pytest.raises(ValueError, match="working_bytes"):
            field_scores(valid, valid, working_bytes=bad_wb)  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="callable"):
        field_scores(valid, valid, check=123)  # type: ignore[arg-type]

    # Exact MAX_PIXELS accepted (zero-copy broadcast view of constant ID) and MAX_PIXELS+1 refused
    exact_max = np.broadcast_to(np.array([[7]], dtype=np.uint32), (8192, 8192))
    assert exact_max.size == MAX_PIXELS
    got_max = field_scores(exact_max, exact_max)
    assert got_max["reference_count"] == 1
    assert got_max["prediction_count"] == 1
    assert got_max["matches75"] == 1
    assert got_max["foreground_iou"] == 1.0

    too_large = np.broadcast_to(np.zeros((1, 1), dtype=np.uint32), (8192, 8193))
    assert too_large.size > MAX_PIXELS
    with pytest.raises(ValueError, match="pixels"):
        field_scores(too_large, too_large)

    # Exceed MAX_INSTANCES (1,000,001 unique IDs in a compact 1001x1001 array)
    too_many = np.arange(1, 1001 * 1001 + 1, dtype=np.uint32).reshape(1001, 1001)
    assert too_many.size > MAX_INSTANCES
    zeros_1001 = np.zeros_like(too_many)
    with pytest.raises(ValueError, match="Instance count"):
        field_scores(too_many, zeros_1001)
    with pytest.raises(ValueError, match="Instance count"):
        field_scores(zeros_1001, too_many)

    # Tight working_bytes exceeded by retained instance/pair state
    dense_ids = np.arange(1, 40_001, dtype=np.uint32).reshape(200, 200)
    with pytest.raises(ValueError, match="working-memory budget"):
        field_scores(dense_ids, dense_ids, working_bytes=MIN_WORKING_BYTES)

    # Cancellation: immediate, mid-scan, and post-scan edge processing
    class CancelledError(RuntimeError):
        pass

    def cancel_now() -> None:
        raise CancelledError("stopped immediately")

    with pytest.raises(CancelledError, match="stopped immediately"):
        field_scores(valid, valid, check=cancel_now)

    monkeypatch.setattr(training_metrics, "DEFAULT_CHUNK_PIXELS", 16)
    medium = np.arange(1, 257, dtype=np.uint32).reshape(16, 16)
    medium_before = medium.copy()

    # Count total check calls for a complete run so we can cancel both mid-scan and post-scan.
    total_calls = 0

    def count_calls() -> None:
        nonlocal total_calls
        total_calls += 1

    assert field_scores(medium, medium, check=count_calls)["matches75"] == 256
    assert total_calls > 20  # 16 scan chunks + finish + 16 edge blocks + boundary checks

    for stop_at in (4, total_calls - 2, total_calls):
        calls = 0

        def cancel_at(limit: int = stop_at) -> None:
            nonlocal calls
            calls += 1
            if calls >= limit:
                raise CancelledError(f"stopped at {limit}")

        with pytest.raises(CancelledError, match=f"stopped at {stop_at}"):
            field_scores(medium, medium, check=cancel_at)
        assert calls == stop_at
        assert np.array_equal(medium, medium_before)


def test_stress_3088x2076_over_10000_objects_exact_ground_truth() -> None:
    """Full-resolution 3088x2076 field with >10,000 objects and exact analytical scores."""
    height, width = 3088, 2076
    gy_count, gx_count = 125, 96  # 12,000 grid cells (each ~24 x 21 px)
    ref = np.zeros((height, width), dtype=np.uint32)
    pred = np.zeros((height, width), dtype=np.uint32)

    # Partition 12,000 cells into 6 deterministic archetypes (2,000 cells each):
    # 0: Exact match (IoU = 1.0) -> +1 ref, +1 pred, +1 m50, +1 m75
    # 1: 75% match (3/4 columns overlap -> IoU = 0.75) -> +1 ref, +1 pred, +1 m50, +1 m75
    # 2: 50% match (1/2 columns overlap -> IoU = 0.50) -> +1 ref, +1 pred, +1 m50, +0 m75
    # 3: Exact 50/50 split (K_{1,2} tie) -> +1 ref, +2 pred, +1 split, +1 m50, +0 m75
    # 4: Exact 50/50 merge (K_{2,1} tie) -> +2 ref, +1 pred, +1 merge, +1 m50, +0 m75
    # 5: Unmatched pair (disjoint halves inside cell) -> +1 ref, +1 pred, +0 m50, +0 m75
    # Use high uint32 offset so IDs exercise the upper uint32 range without dense ID indexing.
    base_ref_id = np.uint32(4_000_000_000)
    base_pred_id = np.uint32(3_000_000_000)

    # Build a vectorized cell layout (every cell gets an exact 16x16 active box inside its tile).
    cell_h = height // gy_count  # 24
    cell_w = width // gx_count  # 21
    next_ref = int(base_ref_id)
    next_pred = int(base_pred_id)

    ref_pixels = 0
    pred_pixels = 0
    inter_pixels = 0

    for gy in range(gy_count):
        y0 = gy * cell_h + 2
        y1 = y0 + 16
        for gx in range(gx_count):
            x0 = gx * cell_w + 2
            x1 = x0 + 16
            kind = (gy * gx_count + gx) % 6
            if kind == 0:
                ref[y0:y1, x0:x1] = next_ref
                pred[y0:y1, x0:x1] = next_pred
                next_ref += 1
                next_pred += 1
                ref_pixels += 256
                pred_pixels += 256
                inter_pixels += 256
            elif kind == 1:
                ref[y0:y1, x0:x1] = next_ref
                pred[y0:y1, x0 : x0 + 12] = next_pred
                next_ref += 1
                next_pred += 1
                ref_pixels += 256
                pred_pixels += 192
                inter_pixels += 192
            elif kind == 2:
                ref[y0:y1, x0:x1] = next_ref
                pred[y0:y1, x0 : x0 + 8] = next_pred
                next_ref += 1
                next_pred += 1
                ref_pixels += 256
                pred_pixels += 128
                inter_pixels += 128
            elif kind == 3:
                ref[y0:y1, x0:x1] = next_ref
                pred[y0:y1, x0 : x0 + 8] = next_pred
                pred[y0:y1, x0 + 8 : x1] = next_pred + 1
                next_ref += 1
                next_pred += 2
                ref_pixels += 256
                pred_pixels += 256
                inter_pixels += 256
            elif kind == 4:
                ref[y0:y1, x0 : x0 + 8] = next_ref
                ref[y0:y1, x0 + 8 : x1] = next_ref + 1
                pred[y0:y1, x0:x1] = next_pred
                next_ref += 2
                next_pred += 1
                ref_pixels += 256
                pred_pixels += 256
                inter_pixels += 256
            else:
                ref[y0:y1, x0 : x0 + 8] = next_ref
                pred[y0:y1, x0 + 8 : x1] = next_pred
                next_ref += 1
                next_pred += 1
                ref_pixels += 128
                pred_pixels += 128

    got = field_scores(ref, pred)

    n_each = (gy_count * gx_count) // 6  # 2,000
    want_ref = n_each * (1 + 1 + 1 + 1 + 2 + 1)  # 14,000
    want_pred = n_each * (1 + 1 + 1 + 2 + 1 + 1)  # 14,000
    want_m50 = n_each * 5  # 10,000
    want_m75 = n_each * 2  # 4,000
    want_splits = n_each  # 2,000
    want_merges = n_each  # 2,000
    fg_union = ref_pixels + pred_pixels - inter_pixels

    assert got["reference_count"] == want_ref == 14_000
    assert got["prediction_count"] == want_pred == 14_000
    assert got["count_delta"] == 0
    assert got["foreground_iou"] == pytest.approx(inter_pixels / fg_union, rel=0.0, abs=1e-15)
    assert got["splits"] == want_splits
    assert got["merges"] == want_merges
    assert got["matches50"] == want_m50
    assert got["matches75"] == want_m75
    assert got["f1_50"] == pytest.approx(2 * want_m50 / (want_ref + want_pred), rel=0.0, abs=1e-15)
    assert got["f1_75"] == pytest.approx(2 * want_m75 / (want_ref + want_pred), rel=0.0, abs=1e-15)
    assert got["object_jaccard_50"] == pytest.approx(
        want_m50 / (want_ref + want_pred - want_m50), rel=0.0, abs=1e-15
    )
    assert got["object_jaccard_75"] == pytest.approx(
        want_m75 / (want_ref + want_pred - want_m75), rel=0.0, abs=1e-15
    )


def test_stress_3088x2076_shifted_dense_overlaps() -> None:
    """3088x2076 shifted grid with 12,000 objects and ~47,500 multi-way overlaps."""
    height, width = 3088, 2076
    ny, nx = 120, 100
    yy, xx = np.ogrid[:height, :width]
    cy = (yy * ny) // height
    cx = (xx * nx) // width
    in_y = ((yy * ny) % height) < (height - ny)
    in_x = ((xx * nx) % width) < (width - nx)
    ref = np.where(in_y & in_x, cy * nx + cx + 1, 0).astype(np.uint32)
    pred = np.zeros_like(ref)
    # Shift by (2, 2) across the 1px tile gap so every interior cell overlaps 4 neighbors.
    pred[2:, 2:] = ref[:-2, :-2]

    got = field_scores(ref, pred)
    expected_fg_iou = int(np.count_nonzero((ref > 0) & (pred > 0))) / int(
        np.count_nonzero((ref > 0) | (pred > 0))
    )
    assert got["reference_count"] == 12_000
    assert got["prediction_count"] == 12_000
    assert got["count_delta"] == 0
    assert got["foreground_iou"] == pytest.approx(expected_fg_iou, rel=0.0, abs=1e-15)
    assert got["matches50"] == 12_000
    # Only the bottom-right corner cell (clipped on both edges) reaches IoU >= 0.75 (374/496).
    assert got["matches75"] == 1
    assert got["splits"] == 11_999  # all except top-left cell overlap >= 2 shifted neighbors
    assert got["merges"] == 11_999  # all except bottom-right cell overlap >= 2 ref neighbors
    assert got["f1_50"] == 1.0
    assert got["f1_75"] == pytest.approx(2 / 24_000, rel=0.0, abs=1e-15)
    assert got["object_jaccard_50"] == 1.0
    assert got["object_jaccard_75"] == pytest.approx(1 / 23_999, rel=0.0, abs=1e-15)
