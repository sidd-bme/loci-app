"""Synthetic arithmetic and historical regression checks for the developer reference."""

import json

import numpy as np
import pytest

from loci_modeling.instance_agreement import score_instances
from loci_modeling.metrics import agreement_metrics


def test_cardinality_first_then_reassign_independently_at_each_inclusive_threshold():
    # Intersections [[7, 1], [1, 0]]. The diagonal maximizes total IoU but
    # loses a valid pair through 1/8. Above 1/8 only the 7/9 edge remains.
    reference = np.array([[1] * 8 + [2]])
    prediction = np.array([[1] * 7 + [2, 1]])
    historical = agreement_metrics(reference, prediction, iou_thresholds=(0.1,))
    assert historical["true_positive_instances_at_iou_0_10"] == 1
    assert historical["instance_ap_at_iou_0_10"] == 1 / 3

    result = score_instances(reference, prediction, iou_thresholds=[0.1, 0.125, 0.126])
    assert result["schema"] == "loci.instance-agreement/v1"
    assert "instance_ap" not in json.dumps(result, allow_nan=False)
    low, exact, above = result["instances"]["scores"]
    assert low["true_positive"] == exact["true_positive"] == 2
    assert exact["matched_iou_sum"] == 0.25
    assert exact["object_jaccard"] == 1
    assert above["true_positive"] == above["false_positive"] == above["false_negative"] == 1
    assert above["object_jaccard"] == 1 / 3
    assert above["f1"] == 0.5
    assert above["matched_iou_sum"] == 7 / 9
    assert above["unmatched_reference"] == above["unmatched_prediction"] == [2]


def test_secondary_objective_prefers_larger_iou_sum_at_equal_cardinality():
    reference = np.array([[1] * 4 + [2] * 4])
    prediction = np.array([[1, 2, 2, 2, 1, 1, 1, 2]])
    score = score_instances(reference, prediction, iou_thresholds=(0.1,))["instances"]["scores"][0]
    # Both diagonals clear 0.1. The off-diagonal pairs each score 3/5 instead of 1/7.
    assert score["true_positive"] == 2
    assert score["matched_iou_sum"] == 6 / 5
    assert [row["prediction_label"] for row in score["matches"]] == [2, 1]


def test_disconnected_sparse_ids_tie_is_stable_across_scan_orders_without_mutation():
    high = 2**32 - 1
    reference = np.array([[high, 7, high, 7]], np.uint64)
    prediction = np.array([[91, 91, 3, 3]], np.int16)
    reference.flags.writeable = prediction.flags.writeable = False
    result = score_instances(reference, prediction, iou_thresholds=(1 / 3,))
    assert result == score_instances(
        reference[:, ::-1], prediction[:, ::-1], iou_thresholds=(1 / 3,)
    )
    instances = result["instances"]
    assert (
        instances["split_reference_any_overlap"] == instances["merge_prediction_any_overlap"] == 2
    )
    matches = instances["scores"][0]["matches"]
    assert [(m["reference_label"], m["prediction_label"]) for m in matches] == [(7, 3), (high, 91)]
    assert all(m["intersection_pixels"] == 1 and m["union_pixels"] == 3 for m in matches)


@pytest.mark.parametrize("reverse", [False, True])
def test_count_sign_and_any_overlap_count_objects_independently_of_threshold(reverse):
    one = np.array([[7, 7, 7, 7]], np.uint16)
    three = np.array([[1, 1, 2, 3]], np.int32)
    result = score_instances(three, one) if reverse else score_instances(one, three)
    assert result["region"]["dice"] == 1
    instances = result["instances"]
    assert instances["count_error_signed"] == (-2 if reverse else 2)
    assert instances["count_error_absolute"] == 2
    assert instances["count_error_relative"] == (2 / 3 if reverse else 2)
    assert instances["split_reference_any_overlap"] == int(not reverse)
    assert instances["merge_prediction_any_overlap"] == int(reverse)
    half, strict = instances["scores"]
    assert half["true_positive"] == 1
    assert half["precision"] == (1 if reverse else 1 / 3)
    assert half["recall"] == (1 / 3 if reverse else 1)
    assert strict["f1"] == strict["object_jaccard"] == 0
    assert strict["mean_matched_iou"] is None
    assert strict["undefined_reasons"] == {"mean_matched_iou": "no-matches"}


def test_both_empty_retains_zero_counts_but_no_perfect_scores():
    empty = np.zeros((2, 3), dtype=np.uint32)
    historical = agreement_metrics(empty, empty)
    assert historical["pixel_iou"] == historical["instance_f1_at_iou_0_50"] == 1
    assert historical["instance_ap_at_iou_0_50"] == 1
    result = score_instances(empty, empty)
    json.dumps(result, allow_nan=False)
    region = result["region"]
    assert region["iou"] is region["dice"] is None
    assert region["undefined_reasons"] == dict.fromkeys(("iou", "dice"), "empty-foreground-union")
    instances = result["instances"]
    assert instances["count_error_signed"] == instances["count_error_absolute"] == 0
    assert instances["count_error_relative"] is None
    assert instances["undefined_reasons"] == {"count_error_relative": "no-reference-instances"}
    for score in instances["scores"]:
        assert score["true_positive"] == score["false_positive"] == score["false_negative"] == 0
        assert score["matched_iou_sum"] == 0
        assert score["undefined_reasons"] == {
            "precision": "no-predicted-instances",
            "recall": "no-reference-instances",
            "f1": "no-reference-or-predicted-instances",
            "object_jaccard": "no-reference-or-predicted-instances",
            "mean_matched_iou": "no-matches",
        }
        assert all(score[key] is None for key in score["undefined_reasons"])


@pytest.mark.parametrize("missing_reference", [False, True])
def test_one_empty_preserves_defined_zero_scores(missing_reference):
    empty = np.zeros((1, 2), dtype=np.uint32)
    objects = np.array([[42, 5]])
    result = (
        score_instances(empty, objects) if missing_reference else score_instances(objects, empty)
    )
    assert result["region"]["iou"] == result["region"]["dice"] == 0
    score = result["instances"]["scores"][0]
    assert score["precision"] == (0 if missing_reference else None)
    assert score["recall"] == (None if missing_reference else 0)
    assert score["f1"] == score["object_jaccard"] == 0
    assert score["unmatched_prediction" if missing_reference else "unmatched_reference"] == [5, 42]


@pytest.mark.parametrize(
    "labels",
    [
        [[1]],
        np.zeros(1),
        np.zeros((0, 2), int),
        np.zeros((1, 1, 1), int),
        np.zeros((1, 1), bool),
        np.ones((1, 1), float),
        np.array([[-1]]),
        np.array([[2**32]], np.uint64),
        np.ma.array([[1]], mask=True),
    ],
)
def test_reject_invalid_labels(labels):
    with pytest.raises(ValueError, match="YX|uint32"):
        score_instances(np.zeros((1, 1), int), labels)


@pytest.mark.parametrize(
    "thresholds",
    [
        None,
        [],
        [0],
        [1.1],
        [True],
        ["1"],
        [float("nan")],
        [float("inf")],
        [1, 1],
        [1, 0.5],
        [i / 10 for i in range(1, 10)],
    ],
)
def test_reject_invalid_thresholds(thresholds):
    labels = np.ones((1, 1), int)
    with pytest.raises(ValueError, match="thresholds"):
        score_instances(labels, labels, iou_thresholds=thresholds)


@pytest.mark.parametrize("budget", [True, 1024**2 * 1.0, 1024**2 - 1, 8 * 1024**3 + 1])
def test_reject_invalid_budget(budget):
    labels = np.ones((1, 1), int)
    with pytest.raises(ValueError, match="working_bytes"):
        score_instances(labels, labels, working_bytes=budget)


def test_refuse_wrong_shape_and_bound_scan_instances_matrix_and_report_before_allocation(
    monkeypatch,
):
    labels = np.arange(2001).reshape(1, -1)
    with pytest.raises(ValueError, match="shapes"):
        score_instances(labels, labels.T)
    with pytest.raises(ValueError, match="Too many instances"):
        score_instances(np.arange(10002)[None, :], np.zeros((1, 10002), int))
    monkeypatch.setattr(np, "bincount", lambda *a, **kw: pytest.fail("allocated pair table"))
    with pytest.raises(ValueError, match="Pairwise"):
        score_instances(labels, labels)
    with pytest.raises(ValueError, match="report"):
        score_instances(labels, np.zeros_like(labels), working_bytes=1024**2)
    monkeypatch.setattr(np, "unique", lambda *a, **kw: pytest.fail("scanned labels"))
    big = np.broadcast_to(1, (100000, 100000))
    with pytest.raises(ValueError, match="scan"):
        score_instances(big, big)
