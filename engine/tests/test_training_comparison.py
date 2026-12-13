from __future__ import annotations

import copy
import json
import math
import time

import numpy as np
import pytest

from loci_engine.training_comparison import (
    MAX_FIELDS,
    RANKING_SCHEMA,
    SCHEMA,
    rank_fields,
    summarize_fields,
)
from loci_engine.training_metrics import field_scores


def _hex_id(n: int) -> str:
    return f"{n:032x}"


def _make_scores(
    *,
    ref_count: int,
    pred_count: int,
    matches50: int,
    matches75: int,
    fg_iou: float | None,
    splits: int = 0,
    merges: int = 0,
) -> dict[str, int | float | None]:
    total = ref_count + pred_count
    if total == 0:
        return {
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
    return {
        "reference_count": ref_count,
        "prediction_count": pred_count,
        "count_delta": pred_count - ref_count,
        "foreground_iou": fg_iou,
        "splits": splits,
        "merges": merges,
        "matches50": matches50,
        "matches75": matches75,
        "f1_50": (2 * matches50) / total,
        "f1_75": (2 * matches75) / total,
        "object_jaccard_50": matches50 / (total - matches50),
        "object_jaccard_75": matches75 / (total - matches75),
    }


def _make_row(
    idx: int,
    *,
    group: str = "Plate A",
    split: str = "train",
    reference: str = "teacher",
    metrics: dict[str, int | float | None] | None = None,
    baseline: dict[str, int | float | None] | None = None,
    minutes: float | None = None,
    descriptor: list[float] | None = None,
) -> dict[str, object]:
    if metrics is None:
        metrics = _make_scores(ref_count=10, pred_count=10, matches50=8, matches75=6, fg_iou=0.8)
    return {
        "id": _hex_id(idx),
        "group": group,
        "split": split,
        "reference": reference,
        "metrics": metrics,
        "baseline": baseline,
        "minutes": minutes,
        "descriptor": descriptor,
    }


def _assert_json_safe(payload: dict) -> str:
    encoded = json.dumps(payload, allow_nan=False, sort_keys=True)
    assert isinstance(encoded, str)
    return encoded


def test_empty_input_summary_and_ranking() -> None:
    summary = summarize_fields([])
    _assert_json_safe(summary)
    assert summary["schema"] == SCHEMA
    assert summary["scope"] == "development-only"
    assert summary["field_count"] == 0
    assert summary["group_count"] == 0
    for split in ("train", "validation"):
        split_obj = summary["splits"][split]
        assert split_obj["field_count"] == 0
        assert split_obj["group_count"] == 0
        assert split_obj["groups"] == []
        for ref in ("reviewed", "teacher"):
            bucket = split_obj["references"][ref]["summary"]
            assert bucket["field_count"] == 0
            assert bucket["metrics"]["f1_50"] == {
                "mean": None,
                "median": None,
                "defined_fields": 0,
                "undefined_fields": 0,
            }
            assert bucket["count_error"]["mean_absolute"] is None
            assert bucket["empty_negatives"]["fields"] == 0
            assert bucket["correction_minutes"]["total"] is None
            assert bucket["baseline_comparison"]["paired_fields"] == 0
            assert split_obj["references"][ref]["groups"] == {}

    ranked = rank_fields([], seed=42, limit=8)
    _assert_json_safe(ranked)
    assert ranked["schema"] == RANKING_SCHEMA
    assert ranked["eligible_count"] == 0
    assert ranked["reviewed_count"] == 0
    assert ranked["selected_count"] == 0
    assert ranked["suggested"] == []
    assert ranked["random"] == []


def test_real_field_scores_integration_and_strict_cohort_isolation() -> None:
    # Build real YX uint32 masks and score them directly through training_metrics.field_scores.
    empty = np.zeros((4, 4), dtype=np.uint32)
    fp_pred = np.zeros((4, 4), dtype=np.uint32)
    fp_pred[0, 0] = 1
    fp_pred[3, 3] = 2

    ref_split = np.array([[1, 1, 1, 1], [0, 0, 0, 0]], dtype=np.uint32)
    pred_split = np.array([[10, 10, 20, 20], [0, 0, 0, 0]], dtype=np.uint32)
    pred_exact = ref_split.copy()

    rows = [
        _make_row(
            1,
            group="Plate Train A",
            split="train",
            reference="reviewed",
            metrics=field_scores(ref_split, pred_exact),
            baseline=field_scores(ref_split, pred_split),
            minutes=2.5,
            descriptor=[0.5, 0.5, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
        ),
        _make_row(
            2,
            group="Plate Train A",
            split="train",
            reference="teacher",
            metrics=field_scores(ref_split, pred_split),
            baseline=field_scores(ref_split, pred_exact),
            minutes=0.0,
            descriptor=[0.0, 0.0, 0.5, 0.5, 0.0, 0.0, 0.0, 0.0],
        ),
        _make_row(
            3,
            group="Plate Val B",
            split="validation",
            reference="reviewed",
            metrics=field_scores(empty, empty),
            baseline=field_scores(empty, fp_pred),
            minutes=1.0,
            descriptor=[0.125] * 8,
        ),
        _make_row(
            4,
            group="Plate Val B",
            split="validation",
            reference="teacher",
            metrics=field_scores(empty, fp_pred),
            baseline=None,
            minutes=None,
            descriptor=[0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.5, 0.5],
        ),
    ]

    snapshot = copy.deepcopy(rows)
    summary = summarize_fields(rows)
    _assert_json_safe(summary)
    assert rows == snapshot

    # Verify teacher rows NEVER pool into reviewed summaries (even inside the same group).
    train_rev = summary["splits"]["train"]["references"]["reviewed"]["summary"]
    assert train_rev["field_count"] == 1
    assert train_rev["metrics"]["f1_50"]["mean"] == pytest.approx(1.0)
    assert train_rev["splits_merges"]["total_splits"] == 0
    assert train_rev["baseline_comparison"]["metrics"]["f1_50"]["mean_delta"] == pytest.approx(
        1.0 - 2.0 / 3.0
    )
    assert train_rev["baseline_comparison"]["splits_delta"]["total_delta"] == -1
    assert train_rev["correction_minutes"]["total"] == pytest.approx(2.5)

    # Mutate teacher row wildly and confirm reviewed cohort + validation split are byte-identical.
    rows_perturbed = copy.deepcopy(rows)
    rows_perturbed[1]["metrics"] = field_scores(
        ref_split, np.zeros_like(ref_split, dtype=np.uint32)
    )
    rows_perturbed[1]["minutes"] = 99.0
    summary_perturbed = summarize_fields(rows_perturbed)
    assert (
        summary_perturbed["splits"]["train"]["references"]["reviewed"]
        == summary["splits"]["train"]["references"]["reviewed"]
    )
    assert summary_perturbed["splits"]["validation"] == summary["splits"]["validation"]

    # Check validation reviewed empty-negative paired delta (current clean, baseline has 2 FPs).
    val_rev = summary["splits"]["validation"]["references"]["reviewed"]["summary"]
    assert val_rev["empty_negatives"] == {
        "fields": 1,
        "clean_fields": 1,
        "false_positive_fields": 0,
        "false_positive_objects": 0,
        "mean_false_positive_objects": 0.0,
    }
    assert val_rev["metrics"]["f1_50"] == {
        "mean": None,
        "median": None,
        "defined_fields": 0,
        "undefined_fields": 1,
    }
    assert val_rev["count_error"]["mean_absolute"] == 0.0
    assert val_rev["count_error"]["mean_relative_absolute"] is None
    assert val_rev["count_error"]["relative_defined_fields"] == 0
    assert val_rev["count_error"]["relative_undefined_fields"] == 1
    assert val_rev["baseline_comparison"]["metrics"]["f1_50"] == {
        "mean_delta": None,
        "median_delta": None,
        "defined_fields": 0,
        "undefined_fields": 1,
        "improved_fields": 0,
        "worsened_fields": 0,
        "tied_fields": 0,
    }
    assert val_rev["baseline_comparison"]["absolute_count_error_delta"] == {
        "mean_delta": -2.0,
        "median_delta": -2.0,
        "defined_fields": 1,
        "improved_fields": 1,
        "worsened_fields": 0,
        "tied_fields": 0,
    }
    assert val_rev["baseline_comparison"]["empty_negative_false_positive_objects_delta"] == {
        "defined_fields": 1,
        "total_delta": -2,
        "mean_delta": -2.0,
    }


def test_undefined_denominators_group_macro_and_paired_deltas_exact() -> None:
    # Validation reviewed has two imbalanced groups:
    # - Group Big: 3 fields (1 clean empty negative, 1 FP empty negative, 1 positive field)
    # - Group Small: 1 positive field with merges and baseline regression
    rows = [
        # Clean empty negative (all continuous metrics None, abs_err=0)
        _make_row(
            10,
            group="Val Big",
            split="validation",
            reference="reviewed",
            metrics=_make_scores(ref_count=0, pred_count=0, matches50=0, matches75=0, fg_iou=None),
            baseline=_make_scores(ref_count=0, pred_count=0, matches50=0, matches75=0, fg_iou=None),
            minutes=0.5,
        ),
        # FP empty negative (f1_50=0.0, abs_err=3, rel undefined)
        _make_row(
            11,
            group="Val Big",
            split="validation",
            reference="reviewed",
            metrics=_make_scores(ref_count=0, pred_count=3, matches50=0, matches75=0, fg_iou=0.0),
            baseline=_make_scores(ref_count=0, pred_count=1, matches50=0, matches75=0, fg_iou=0.0),
            minutes=1.5,
        ),
        # Positive field (f1_50=0.8, abs_err=0, splits=1, baseline f1_50=0.6, splits=3)
        _make_row(
            12,
            group="Val Big",
            split="validation",
            reference="reviewed",
            metrics=_make_scores(
                ref_count=10,
                pred_count=10,
                matches50=8,
                matches75=6,
                fg_iou=0.75,
                splits=1,
                merges=0,
            ),
            baseline=_make_scores(
                ref_count=10,
                pred_count=10,
                matches50=6,
                matches75=4,
                fg_iou=0.60,
                splits=3,
                merges=1,
            ),
            minutes=4.0,
        ),
        # Small group: 1 positive field (f1_50=1.0, abs_err=0, baseline None)
        _make_row(
            13,
            group="Val Small",
            split="validation",
            reference="reviewed",
            metrics=_make_scores(
                ref_count=4,
                pred_count=4,
                matches50=4,
                matches75=4,
                fg_iou=0.95,
                splits=0,
                merges=0,
            ),
            baseline=None,
            minutes=None,
        ),
    ]

    summary = summarize_fields(rows)
    _assert_json_safe(summary)
    val_rev = summary["splits"]["validation"]["references"]["reviewed"]
    overall = val_rev["summary"]

    # Overall f1_50 defined on 3 of 4 fields: [0.0, 0.8, 1.0] -> mean 0.6, median 0.8.
    assert overall["metrics"]["f1_50"]["defined_fields"] == 3
    assert overall["metrics"]["f1_50"]["undefined_fields"] == 1
    assert overall["metrics"]["f1_50"]["mean"] == pytest.approx(0.6)
    assert overall["metrics"]["f1_50"]["median"] == pytest.approx(0.8)

    # Group macro weights Val Big (mean f1_50 = 0.4) and Val Small (1.0) equally -> 0.7.
    assert val_rev["groups"]["Val Big"]["metrics"]["f1_50"]["mean"] == pytest.approx(0.4)
    assert val_rev["groups"]["Val Small"]["metrics"]["f1_50"]["mean"] == pytest.approx(1.0)
    assert val_rev["group_macro"]["metrics"]["f1_50"] == {
        "mean": pytest.approx(0.7),
        "defined_groups": 2,
        "undefined_groups": 0,
    }

    # Count errors: abs = [0, 3, 0, 0] (mean 0.75, median 0.0, max 3); relative on 2 fields -> 0.0.
    assert overall["count_error"]["mean_absolute"] == pytest.approx(0.75)
    assert overall["count_error"]["median_absolute"] == pytest.approx(0.0)
    assert overall["count_error"]["max_absolute"] == 3
    assert overall["count_error"]["relative_defined_fields"] == 2
    assert overall["count_error"]["relative_undefined_fields"] == 2
    assert overall["count_error"]["mean_relative_absolute"] == pytest.approx(0.0)

    # Paired baseline deltas (3 paired, 1 unpaired):
    # f1_50 deltas defined on row 11 (0.0 - 0.0 = 0.0, tied) and row 12 (+0.2, improved).
    # row 10 is undefined (None vs None).
    bc = overall["baseline_comparison"]
    assert bc["paired_fields"] == 3
    assert bc["unpaired_fields"] == 1
    assert bc["metrics"]["f1_50"]["defined_fields"] == 2
    assert bc["metrics"]["f1_50"]["undefined_fields"] == 1
    assert bc["metrics"]["f1_50"]["improved_fields"] == 1
    assert bc["metrics"]["f1_50"]["worsened_fields"] == 0
    assert bc["metrics"]["f1_50"]["tied_fields"] == 1
    assert bc["metrics"]["f1_50"]["mean_delta"] == pytest.approx(0.1)
    # abs_err_deltas: [0-0=0, 3-1=+2 (worsened), 0-0=0]
    assert bc["absolute_count_error_delta"]["improved_fields"] == 0
    assert bc["absolute_count_error_delta"]["worsened_fields"] == 1
    assert bc["absolute_count_error_delta"]["tied_fields"] == 2
    assert bc["absolute_count_error_delta"]["mean_delta"] == pytest.approx(2.0 / 3.0)
    assert bc["splits_delta"]["total_delta"] == -2
    assert bc["merges_delta"]["total_delta"] == -1
    # Empty negatives paired: row 10 (0-0=0) and row 11 (3-1=+2) -> total +2, mean +1.0
    assert bc["empty_negative_false_positive_objects_delta"] == {
        "defined_fields": 2,
        "total_delta": 2,
        "mean_delta": 1.0,
    }
    assert overall["correction_minutes"] == {
        "observed_fields": 3,
        "missing_fields": 1,
        "total": pytest.approx(6.0),
        "mean": pytest.approx(2.0),
        "median": pytest.approx(1.5),
    }


def test_rank_fields_disagreement_novelty_coverage_and_batch_spread() -> None:
    hist_reviewed = [1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]
    hist_novel = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0]
    hist_mid = [0.25, 0.75, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]  # Hellinger = sqrt(1 - 0.5) = sqrt(0.5)

    rows = [
        # Already reviewed in Group Covered (2 reviewed fields -> coverage = 1/3)
        _make_row(
            1,
            group="Group Covered",
            split="train",
            reference="reviewed",
            descriptor=hist_reviewed,
        ),
        _make_row(
            2,
            group="Group Covered",
            split="train",
            reference="reviewed",
            descriptor=hist_reviewed,
        ),
        # Candidate A (id=10): high disagreement, novel histogram, rare validation group.
        _make_row(
            10,
            group="Group Rare Val",
            split="validation",
            reference="teacher",
            metrics=_make_scores(
                ref_count=10,
                pred_count=10,
                matches50=2,
                matches75=0,
                fg_iou=0.2,
                splits=4,
                merges=2,
            ),
            baseline=_make_scores(
                ref_count=10,
                pred_count=10,
                matches50=9,
                matches75=8,
                fg_iou=0.9,
            ),
            descriptor=hist_novel,
        ),
        # Candidate B (id=11): identical high disagreement & novel histogram in Group Rare Val
        # (after A is picked, Group Rare Val's coverage drops from 1.0 to 0.5!)
        _make_row(
            11,
            group="Group Rare Val",
            split="validation",
            reference="teacher",
            metrics=_make_scores(
                ref_count=10,
                pred_count=10,
                matches50=2,
                matches75=0,
                fg_iou=0.2,
                splits=4,
                merges=2,
            ),
            baseline=_make_scores(
                ref_count=10,
                pred_count=10,
                matches50=9,
                matches75=8,
                fg_iou=0.9,
            ),
            descriptor=hist_novel,
        ),
        # Candidate C (id=12): slightly lower disagreement than B, rare train group (0 reviewed).
        _make_row(
            12,
            group="Group Rare Train",
            split="train",
            reference="teacher",
            metrics=_make_scores(
                ref_count=10,
                pred_count=10,
                matches50=3,
                matches75=1,
                fg_iou=0.3,
                splits=3,
                merges=1,
            ),
            baseline=_make_scores(
                ref_count=10,
                pred_count=10,
                matches50=9,
                matches75=8,
                fg_iou=0.9,
            ),
            descriptor=hist_novel,
        ),
        # Candidate D (id=13): low disagreement, identical histogram to reviewed, covered group.
        _make_row(
            13,
            group="Group Covered",
            split="train",
            reference="teacher",
            metrics=_make_scores(
                ref_count=10, pred_count=10, matches50=10, matches75=10, fg_iou=1.0
            ),
            descriptor=hist_reviewed,
        ),
        # Candidate E (id=14): intermediate novelty, missing baseline
        _make_row(
            14,
            group="Group Covered",
            split="train",
            reference="teacher",
            metrics=_make_scores(ref_count=10, pred_count=10, matches50=5, matches75=3, fg_iou=0.5),
            descriptor=hist_mid,
        ),
        # Candidate F (id=15): missing descriptor must not earn free novelty bonus.
        _make_row(
            15,
            group="Group Covered",
            split="train",
            reference="teacher",
            metrics=_make_scores(ref_count=10, pred_count=10, matches50=5, matches75=3, fg_iou=0.5),
            descriptor=None,
        ),
    ]

    result = rank_fields(rows, seed=2026, limit=6)
    _assert_json_safe(result)

    assert result["eligible_count"] == 6
    assert result["reviewed_count"] == 2
    assert result["selected_count"] == 6
    assert len(result["suggested"]) == 6
    assert len(result["random"]) == 6
    assert result["active_weights"] == {
        "disagreement": 0.5,
        "novelty": 0.25,
        "group_coverage": 0.25,
    }

    suggested_ids = [item["id"] for item in result["suggested"]]
    random_ids = [item["id"] for item in result["random"]]
    eligible_ids = {_hex_id(i) for i in range(10, 16)}
    assert len(set(suggested_ids)) == 6
    assert len(set(random_ids)) == 6
    assert set(suggested_ids) == eligible_ids
    assert set(random_ids) == eligible_ids

    # #1 is Candidate A (id=10, tie with B broken by id ascending), split='validation' preserved!
    assert result["suggested"][0]["id"] == _hex_id(10)
    assert result["suggested"][0]["split"] == "validation"
    assert result["suggested"][0]["components"]["novelty"] == pytest.approx(1.0)
    assert result["suggested"][0]["components"]["group_coverage"] == pytest.approx(1.0)

    # #2 is Candidate C (Group Rare Train) because greedy coverage dropped Group Rare Val to 0.5!
    assert result["suggested"][1]["id"] == _hex_id(12)
    assert result["suggested"][1]["split"] == "train"
    assert result["suggested"][1]["components"]["group_prior_suggested_count"] == 0

    # #3 is Candidate B (Group Rare Val, now group_prior_suggested_count == 1, coverage == 0.5)
    assert result["suggested"][2]["id"] == _hex_id(11)
    assert result["suggested"][2]["components"]["group_prior_suggested_count"] == 1
    assert result["suggested"][2]["components"]["group_coverage"] == pytest.approx(0.5)

    # Candidate E (exact Hellinger sqrt(0.5)) ranks ahead of Candidate F (missing descriptor),
    # and Candidate D (perfect match, novelty=0.0) ranks last.
    by_id = {item["id"]: item for item in result["suggested"]}
    assert by_id[_hex_id(14)]["components"]["novelty"] == pytest.approx(math.sqrt(0.5))
    assert by_id[_hex_id(15)]["components"]["novelty"] is None
    assert by_id[_hex_id(13)]["components"]["novelty"] == 0.0
    assert suggested_ids.index(_hex_id(14)) < suggested_ids.index(_hex_id(15))
    assert suggested_ids[-1] == _hex_id(13)

    # Every suggested and random item has human-readable reasons; notes disclaim calibration.
    for item in result["suggested"]:
        assert item["strategy"] == "heuristic"
        assert isinstance(item["priority"], float)
        assert item["reasons"] and all(isinstance(r, str) and r for r in item["reasons"])
    for item in result["random"]:
        assert item["strategy"] == "random"
        assert item["priority"] is None
        assert item["reasons"] and "seed=2026" in item["reasons"][0]
    assert any("uncalibrated" in note.lower() for note in result["notes"])


def test_rank_fields_round_zero_all_reviewed_limit_and_seed_determinism() -> None:
    # All reviewed -> empty eligible pool
    all_reviewed = [
        _make_row(1, group="G1", split="train", reference="reviewed"),
        _make_row(2, group="G2", split="validation", reference="reviewed"),
    ]
    empty_pool = rank_fields(all_reviewed, seed=7, limit=4)
    assert empty_pool["eligible_count"] == 0
    assert empty_pool["reviewed_count"] == 2
    assert empty_pool["selected_count"] == 0
    assert empty_pool["suggested"] == []
    assert empty_pool["random"] == []

    # Round 0 (0 reviewed fields): novelty is inactive, weights renormalize to (2/3, 0, 1/3).
    round_zero = [
        _make_row(i, group=f"G{i % 3}", split="train", reference="teacher") for i in range(1, 13)
    ]
    r0 = rank_fields(round_zero, seed=123, limit=5)
    assert r0["active_weights"] == {
        "disagreement": pytest.approx(2.0 / 3.0),
        "novelty": 0.0,
        "group_coverage": pytest.approx(1.0 / 3.0),
    }
    assert len(r0["suggested"]) == len(r0["random"]) == 5
    assert all(item["components"]["novelty"] is None for item in r0["suggested"])

    # Limit = 0 returns empty lists cleanly.
    r_zero = rank_fields(round_zero, seed=123, limit=0)
    assert r_zero["selected_count"] == 0
    assert r_zero["suggested"] == []
    assert r_zero["random"] == []

    # Limit > eligible_count clamps cleanly to eligible_count.
    r_clamped = rank_fields(round_zero, seed=123, limit=100)
    assert r_clamped["selected_count"] == 12
    assert len(r_clamped["suggested"]) == len(r_clamped["random"]) == 12

    # Different seed changes random order on 12-item pool while suggested stays identical.
    r_other_seed = rank_fields(round_zero, seed=999, limit=12)
    assert [x["id"] for x in r_other_seed["suggested"]] == [x["id"] for x in r_clamped["suggested"]]
    assert [x["id"] for x in r_other_seed["random"]] != [x["id"] for x in r_clamped["random"]]


def test_ties_and_input_order_invariance() -> None:
    # Identical metrics, descriptors, and groups -> exact ties must break by id ascending.
    base_rows = [
        _make_row(
            i,
            group="Tied Group",
            split="train",
            reference="teacher",
            metrics=_make_scores(ref_count=5, pred_count=5, matches50=3, matches75=2, fg_iou=0.6),
            descriptor=[0.125] * 8,
            minutes=1.0,
        )
        for i in range(1, 9)
    ]
    reversed_rows = list(reversed(base_rows))
    permuted_rows = [base_rows[i] for i in (4, 0, 7, 2, 5, 1, 6, 3)]

    s1 = _assert_json_safe(summarize_fields(base_rows))
    s2 = _assert_json_safe(summarize_fields(reversed_rows))
    s3 = _assert_json_safe(summarize_fields(permuted_rows))
    assert s1 == s2 == s3

    r1 = rank_fields(base_rows, seed=77, limit=5)
    r2 = rank_fields(reversed_rows, seed=77, limit=5)
    r3 = rank_fields(permuted_rows, seed=77, limit=5)
    assert _assert_json_safe(r1) == _assert_json_safe(r2) == _assert_json_safe(r3)
    assert [item["id"] for item in r1["suggested"]] == [_hex_id(i) for i in range(1, 6)]


def test_contamination_and_leakage_rejection() -> None:
    # 1. Test split leakage
    test_row = _make_row(1, group="Plate X", split="test", reference="reviewed")
    with pytest.raises(ValueError, match="Test split"):
        summarize_fields([test_row])
    with pytest.raises(ValueError, match="Test split"):
        rank_fields([test_row], seed=1)

    # 2. Other invalid split values
    for bad_split in ("quarantine", "unassigned", "TRAIN", "", None):
        bad = _make_row(1, split=bad_split)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="split"):
            summarize_fields([bad])

    # 3. Cross-split acquisition group contamination
    contaminated = [
        _make_row(1, group="Shared Plate", split="train", reference="teacher"),
        _make_row(2, group="Shared Plate", split="validation", reference="reviewed"),
    ]
    with pytest.raises(ValueError, match="both 'train' and 'validation'"):
        summarize_fields(contaminated)
    with pytest.raises(ValueError, match="both 'train' and 'validation'"):
        rank_fields(contaminated, seed=1)

    # 4. Duplicate IDs (even across splits/references)
    dup = [
        _make_row(1, group="Plate A", split="train", reference="teacher"),
        _make_row(1, group="Plate B", split="validation", reference="reviewed"),
    ]
    with pytest.raises(ValueError, match="Duplicate field id"):
        summarize_fields(dup)
    with pytest.raises(ValueError, match="Duplicate field id"):
        rank_fields(dup, seed=1)

    # 5. Path-leaking or malformed group strings
    for bad_group in (
        "",
        "   ",
        " Plate A",
        "Plate A ",
        "A" * 97,
        "Plate\nA",
        "Plate\x00A",
        "/Users/alice/plate",
        "C:\\lab\\plate",
        "\\\\server\\share\\plate",
        "file:///tmp/plate",
        "~/lab/plate",
        "../secret",
        "plate/../secret",
        123,
    ):
        with pytest.raises(ValueError, match="group"):
            summarize_fields([_make_row(1, group=bad_group)])  # type: ignore[arg-type]


def test_malformed_nonfinite_and_inconsistent_records_rejected() -> None:
    # Non-list input & non-dict row
    with pytest.raises(ValueError, match="list"):
        summarize_fields(())  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="exact required keys"):
        summarize_fields(["not-a-dict"])  # type: ignore[list-item]

    # Missing or extra row keys
    missing_key = _make_row(1)
    del missing_key["minutes"]
    with pytest.raises(ValueError, match="exact required keys"):
        summarize_fields([missing_key])

    extra_key = _make_row(1)
    extra_key["extra"] = 1
    with pytest.raises(ValueError, match="exact required keys"):
        summarize_fields([extra_key])

    # Invalid IDs
    for bad_id in ("abc", "A" * 32, "g" * 32, "0" * 31, "0" * 33, 123):
        row = _make_row(1)
        row["id"] = bad_id
        with pytest.raises(ValueError, match="id"):
            summarize_fields([row])

    # Invalid reference
    for bad_ref in ("gold", "human", None, 1):
        row = _make_row(1, reference=bad_ref)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="reference"):
            summarize_fields([row])

    # Malformed metrics / baseline
    bad_metrics_cases = [
        None,
        {},
        {**_make_row(1)["metrics"], "extra": 0},  # type: ignore[dict-item]
        {**_make_row(1)["metrics"], "reference_count": True},  # type: ignore[dict-item]
        {**_make_row(1)["metrics"], "count_delta": 99},  # type: ignore[dict-item]
        {**_make_row(1)["metrics"], "matches75": 9},  # > matches50=8  # type: ignore[dict-item]
        {**_make_row(1)["metrics"], "matches50": 11},  # > min(10, 10)  # type: ignore[dict-item]
        {**_make_row(1)["metrics"], "splits": 11},  # > ref_count  # type: ignore[dict-item]
        {**_make_row(1)["metrics"], "merges": 11},  # > pred_count  # type: ignore[dict-item]
        {**_make_row(1)["metrics"], "foreground_iou": float("nan")},  # type: ignore[dict-item]
        {**_make_row(1)["metrics"], "foreground_iou": float("inf")},  # type: ignore[dict-item]
        {**_make_row(1)["metrics"], "foreground_iou": 1.01},  # type: ignore[dict-item]
        # matches50=8 requires fg_iou > 0
        {**_make_row(1)["metrics"], "foreground_iou": 0.0},  # type: ignore[dict-item]
        # inconsistent with matches50=8/10
        {**_make_row(1)["metrics"], "f1_50": 0.5},  # type: ignore[dict-item]
        # splits > 0 requires fg_iou > 0
        {
            **_make_scores(ref_count=2, pred_count=2, matches50=0, matches75=0, fg_iou=0.0),
            "splits": 1,
        },
        {
            **_make_scores(ref_count=0, pred_count=0, matches50=0, matches75=0, fg_iou=None),
            "f1_50": 0.0,
        },
        {
            **_make_scores(ref_count=0, pred_count=2, matches50=0, matches75=0, fg_iou=0.0),
            "foreground_iou": 0.1,
        },
        {
            **_make_scores(ref_count=2, pred_count=1, matches50=1, matches75=0, fg_iou=0.5),
            "splits": 1,  # impossible with pred_count < 2
        },
        {
            **_make_scores(ref_count=1, pred_count=2, matches50=1, matches75=0, fg_iou=0.5),
            "merges": 1,  # impossible with ref_count < 2
        },
    ]
    for bad_metrics in bad_metrics_cases:
        row = _make_row(1)
        row["metrics"] = bad_metrics
        with pytest.raises(ValueError):
            summarize_fields([row])

    # Baseline reference_count mismatch with metrics
    row_ref_mismatch = _make_row(
        1,
        metrics=_make_scores(ref_count=5, pred_count=5, matches50=4, matches75=3, fg_iou=0.7),
        baseline=_make_scores(ref_count=6, pred_count=5, matches50=4, matches75=3, fg_iou=0.7),
    )
    with pytest.raises(ValueError, match="reference_count"):
        summarize_fields([row_ref_mismatch])

    # Invalid minutes
    for bad_min in (-0.1, float("nan"), float("inf"), float("-inf"), True, "1.0"):
        row = _make_row(1, minutes=bad_min)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="minutes"):
            summarize_fields([row])

    # Invalid descriptors
    for bad_desc in (
        tuple([0.125] * 8),
        np.full(8, 0.125),
        [0.125] * 7,
        [0.125] * 9,
        [0.0] * 8,
        [0.5, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
        [0.5, 0.5, 0.5, 0.0, 0.0, 0.0, 0.0, 0.0],
        [-0.1, 1.1, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
        [float("nan"), 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
        [True, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
    ):
        row = _make_row(1, descriptor=bad_desc)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="descriptor"):
            summarize_fields([row])

    # Invalid seed / limit on rank_fields
    valid = [_make_row(1)]
    for bad_seed in (-1, True, 1.5, "1", None, 2**64):
        with pytest.raises(ValueError, match="seed"):
            rank_fields(valid, seed=bad_seed)  # type: ignore[arg-type]
    for bad_limit in (-1, True, 1.5, "8", None, MAX_FIELDS + 1):
        with pytest.raises(ValueError, match="limit"):
            rank_fields(valid, seed=1, limit=bad_limit)  # type: ignore[arg-type]


def test_field_cap_4096_accepted_fast_and_4097_rejected() -> None:
    rng = np.random.default_rng(20261214)
    histograms = rng.dirichlet(np.ones(8), size=MAX_FIELDS)
    rows: list[dict[str, object]] = []
    for i in range(MAX_FIELDS):
        is_val = i % 4 == 0
        split = "validation" if is_val else "train"
        group = f"{'Val' if is_val else 'Train'}-{i % 16:02d}"
        reference = "reviewed" if i % 5 == 0 else "teacher"
        m50 = (i * 3) % 11
        m75 = m50 // 2
        rows.append(
            _make_row(
                i + 1,
                group=group,
                split=split,
                reference=reference,
                metrics=_make_scores(
                    ref_count=10,
                    pred_count=10,
                    matches50=m50,
                    matches75=m75,
                    fg_iou=m50 / 10.0 if m50 else 0.05,
                    splits=i % 3,
                    merges=i % 2,
                ),
                baseline=_make_scores(
                    ref_count=10,
                    pred_count=10,
                    matches50=5,
                    matches75=2,
                    fg_iou=0.5,
                ),
                minutes=float(i % 7) * 0.5,
                descriptor=[float(v) for v in histograms[i]],
            )
        )

    t0 = time.monotonic()
    summary = summarize_fields(rows)
    ranked = rank_fields(rows, seed=2026, limit=32)
    elapsed = time.monotonic() - t0

    assert elapsed < 5.0
    _assert_json_safe(summary)
    _assert_json_safe(ranked)
    assert summary["field_count"] == MAX_FIELDS
    assert ranked["selected_count"] == 32
    assert len(ranked["suggested"]) == 32
    assert len(ranked["random"]) == 32
    assert len({x["id"] for x in ranked["suggested"]}) == 32
    assert len({x["id"] for x in ranked["random"]}) == 32

    too_many = [*rows, _make_row(MAX_FIELDS + 1, group="Train-00", split="train")]
    with pytest.raises(ValueError, match=str(MAX_FIELDS)):
        summarize_fields(too_many)
    with pytest.raises(ValueError, match=str(MAX_FIELDS)):
        rank_fields(too_many, seed=2026)


def test_rank_empty_negative_fp_vs_clean_and_rounded_descriptor() -> None:
    rounded_hist = [0.33333, 0.33333, 0.33333, 0.0, 0.0, 0.0, 0.0, 0.0]
    rows = [
        _make_row(
            1,
            group="Neg Group",
            split="train",
            reference="reviewed",
            descriptor=rounded_hist,
        ),
        _make_row(
            2,
            group="Neg Group",
            split="train",
            reference="teacher",
            metrics=_make_scores(ref_count=0, pred_count=0, matches50=0, matches75=0, fg_iou=None),
            descriptor=rounded_hist,
        ),
        _make_row(
            3,
            group="Neg Group",
            split="train",
            reference="teacher",
            metrics=_make_scores(ref_count=0, pred_count=4, matches50=0, matches75=0, fg_iou=0.0),
            descriptor=rounded_hist,
        ),
    ]
    ranked = rank_fields(rows, seed=5, limit=2)
    _assert_json_safe(ranked)
    assert [item["id"] for item in ranked["suggested"]] == [_hex_id(3), _hex_id(2)]
    assert ranked["suggested"][0]["components"]["novelty"] == 0.0
    assert ranked["suggested"][1]["components"]["disagreement"] == 0.0
    assert "False-positive" in ranked["suggested"][0]["reasons"][0]
    assert "empty" in ranked["suggested"][1]["reasons"][0]
