"""Bounded per-image agreement for declared instances on an aligned YX grid.

This developer reference is independent of the shipped engine. Preserve historical
metrics and their callers when comparing results across scoring versions.
"""

from __future__ import annotations

import math

import numpy as np
from scipy.optimize import linear_sum_assignment

SCHEMA = "loci.instance-agreement/v1"
MAX_INSTANCES = 10_000
MAX_PAIR_CELLS = 4_000_000
MAX_THRESHOLDS = 8
MAX_WORKING_BYTES = 8 * 1024**3


def _compact(labels: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Return sorted original object IDs and flat indices, reserving zero for background."""
    ids, inverse = np.unique(labels, return_inverse=True)
    if int(ids[0]) < 0 or int(ids[-1]) > 2**32 - 1:
        raise ValueError("Label IDs must fit the unsigned uint32 range")
    has_background = int(ids[0]) == 0
    ids = ids[int(has_background) :]
    if ids.size > MAX_INSTANCES:
        raise ValueError("Too many instances for bounded agreement")
    return ids, inverse.ravel() if has_background else inverse.ravel() + 1


def _score(
    threshold: float,
    reference_ids: np.ndarray,
    prediction_ids: np.ndarray,
    intersections: np.ndarray,
    unions: np.ndarray,
    iou: np.ndarray,
) -> dict[str, object]:
    nr, npred = iou.shape
    eligible = iou >= threshold
    # Even the largest possible total IoU cannot offset losing one eligible edge.
    # Ineligible edges merely complete the assignment and contribute no weight.
    weights = np.where(eligible, min(nr, npred) + 1 + iou, 0.0)
    rows, cols = linear_sum_assignment(weights, maximize=True)
    accepted = eligible[rows, cols]
    rows, cols = rows[accepted], cols[accepted]
    matches = [
        {
            "reference_label": int(reference_ids[r]),
            "prediction_label": int(prediction_ids[c]),
            "intersection_pixels": int(intersections[r, c]),
            "union_pixels": int(unions[r, c]),
            "iou": float(iou[r, c]),
        }
        for r, c in zip(rows, cols, strict=True)
    ]
    matched_ref = set(rows.tolist())
    matched_pred = set(cols.tolist())
    tp = len(matches)
    fp, fn = npred - tp, nr - tp
    iou_sum = math.fsum(match["iou"] for match in matches)
    undefined = {}
    if not npred:
        undefined["precision"] = "no-predicted-instances"
    if not nr:
        undefined["recall"] = "no-reference-instances"
    if not tp:
        undefined["mean_matched_iou"] = "no-matches"
    if nr + npred == 0:
        undefined["f1"] = undefined["object_jaccard"] = "no-reference-or-predicted-instances"
    return {
        "iou_threshold": threshold,
        "true_positive": tp,
        "false_positive": fp,
        "false_negative": fn,
        "precision": tp / npred if npred else None,
        "recall": tp / nr if nr else None,
        "f1": 2 * tp / (nr + npred) if nr + npred else None,
        "object_jaccard": tp / (tp + fp + fn) if tp + fp + fn else None,
        "matched_iou_sum": iou_sum,
        "mean_matched_iou": iou_sum / tp if tp else None,
        "undefined_reasons": undefined,
        "matches": matches,
        "unmatched_reference": [
            int(label) for i, label in enumerate(reference_ids) if i not in matched_ref
        ],
        "unmatched_prediction": [
            int(label) for i, label in enumerate(prediction_ids) if i not in matched_pred
        ],
    }


def score_instances(
    reference: np.ndarray,
    prediction: np.ndarray,
    *,
    iou_thresholds: tuple[float, ...] | list[float] = (0.50, 0.75),
    working_bytes: int = 1024**3,
) -> dict[str, object]:
    """Score two integer masks with zero background and one instance per positive ID.

    The caller verifies grid identity and coverage. Each inclusive threshold gets
    a separate one-to-one assignment on sorted IDs. Object Jaccard measures a
    fixed set of detections. Computing ranked AP would require confidence scores.
    """
    if (
        type(iou_thresholds) not in (tuple, list)
        or not 1 <= len(iou_thresholds) <= MAX_THRESHOLDS
        or any(type(t) not in (float, int) or not 0 < t <= 1 for t in iou_thresholds)
        or any(a >= b for a, b in zip(iou_thresholds, iou_thresholds[1:], strict=False))
    ):
        raise ValueError("Expected 1-8 finite strictly increasing IoU thresholds in (0, 1]")
    if type(working_bytes) is not int or not 1024**2 <= working_bytes <= MAX_WORKING_BYTES:
        raise ValueError("working_bytes must be an integer between 1 MiB and 8 GiB")
    for labels in (reference, prediction):
        if (
            not isinstance(labels, np.ndarray)
            or np.ma.isMaskedArray(labels)
            or labels.ndim != 2
            or not labels.size
            or labels.dtype.kind not in "iu"
        ):
            raise ValueError("Expected nonempty unmasked integer YX label arrays")
    if reference.shape != prediction.shape:
        raise ValueError("Reference and prediction YX shapes must match")

    # Mirror the engine's conservative allowances for scans, dense solver
    # temporaries and retained Python report rows. Never size a table by max ID.
    scan_bytes = 65536 + 96 * reference.size
    if scan_bytes > working_bytes:
        raise ValueError("Label scan exceeds the working-memory budget")
    ref_ids, ref = _compact(np.asarray(reference))
    pred_ids, pred = _compact(np.asarray(prediction))
    nr, npred = len(ref_ids), len(pred_ids)
    cells = (nr + 1) * (npred + 1)
    if cells > MAX_PAIR_CELLS:
        raise ValueError("Pairwise instance matrix exceeds the cell limit")
    report_bytes = 2048 * (nr + npred) * len(iou_thresholds)
    if scan_bytes + 128 * cells + report_bytes > working_bytes:
        raise ValueError("Instance matching and report exceed the working-memory budget")

    table = np.bincount(ref * (npred + 1) + pred, minlength=cells).reshape(nr + 1, npred + 1)
    intersections = table[1:, 1:]
    ref_areas = table[1:, :].sum(axis=1)
    pred_areas = table[:, 1:].sum(axis=0)
    unions = ref_areas[:, None] + pred_areas[None, :] - intersections
    # Each retained row and column represents a nonempty object.
    iou = intersections / unions
    ref_pixels, pred_pixels = int(ref_areas.sum()), int(pred_areas.sum())
    intersection = int(intersections.sum())
    union = ref_pixels + pred_pixels - intersection
    return {
        "schema": SCHEMA,
        "semantics": "instances",
        "region": {
            "reference_pixels": ref_pixels,
            "prediction_pixels": pred_pixels,
            "intersection_pixels": intersection,
            "union_pixels": union,
            "iou": intersection / union if union else None,
            "dice": 2 * intersection / (ref_pixels + pred_pixels) if union else None,
            "undefined_reasons": {}
            if union
            else {"iou": "empty-foreground-union", "dice": "empty-foreground-union"},
        },
        "instances": {
            "reference_count": nr,
            "prediction_count": npred,
            "count_error_signed": npred - nr,
            "count_error_absolute": abs(npred - nr),
            "count_error_relative": abs(npred - nr) / nr if nr else None,
            "undefined_reasons": {} if nr else {"count_error_relative": "no-reference-instances"},
            "split_reference_any_overlap": int((np.count_nonzero(intersections, axis=1) > 1).sum()),
            "merge_prediction_any_overlap": int(
                (np.count_nonzero(intersections, axis=0) > 1).sum()
            ),
            "scores": [
                _score(float(t), ref_ids, pred_ids, intersections, unions, iou)
                for t in iou_thresholds
            ],
        },
    }
