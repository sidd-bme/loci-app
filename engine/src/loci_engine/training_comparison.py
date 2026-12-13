"""Paired development-set comparison summaries and heuristic correction ranking.

Pure Python/NumPy assessment of per-field segmentation metrics produced by
``loci_engine.training_metrics.field_scores`` on development data (``train`` and
``validation`` splits only; ``test`` records and cross-split acquisition-group
contamination are rejected).

Scientific and reporting invariants:
- Teacher pseudo-labels (``reference='teacher'``) and human-reviewed references
  (``reference='reviewed'``) are summarized separately and never pooled.
- ``train`` and ``validation`` splits are summarized separately and never
  mutated by ranking or comparison routines.
- Fields within an acquisition group are correlated observations, not
  independent biological replicates. Summaries are descriptive only and omit
  ungrounded confidence intervals, significance tests, or clinical claims.
- Undefined denominators (including both-empty negatives) remain ``None`` and
  are counted explicitly rather than coerced to ``0.0`` or ``1.0``.
- Ranking scores are transparent, uncalibrated empirical heuristics paired with
  a seeded uniform random comparator drawn from the exact same eligible pool.
"""

from __future__ import annotations

import math
import re
from collections import defaultdict
from dataclasses import dataclass
from pathlib import PurePosixPath, PureWindowsPath

import numpy as np

SCHEMA = "loci.training-comparison/v1"
RANKING_SCHEMA = "loci.training-priority-ranking/v1"

MAX_FIELDS = 4096
MAX_GROUP_LENGTH = 96
MAX_INSTANCES = 1_000_000
DESCRIPTOR_BINS = 8
DESCRIPTOR_SUM_TOLERANCE = 1e-4
SCORE_CONSISTENCY_TOLERANCE = 1e-9
_NOVELTY_CHUNK_SIZE = 256
_MAX_SEED = 2**64 - 1

_HEX32_RE = re.compile(r"[0-9a-f]{32}")

ROW_KEYS = frozenset(
    {
        "id",
        "group",
        "split",
        "reference",
        "metrics",
        "baseline",
        "minutes",
        "descriptor",
    }
)
SCORE_KEYS = frozenset(
    {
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
)
CONTINUOUS_METRICS = (
    "foreground_iou",
    "f1_50",
    "f1_75",
    "object_jaccard_50",
    "object_jaccard_75",
)
VALID_SPLITS = ("train", "validation")
VALID_REFERENCES = ("reviewed", "teacher")

HEURISTIC_WEIGHTS = {
    "disagreement": 0.50,
    "novelty": 0.25,
    "group_coverage": 0.25,
}

SUMMARY_NOTES = (
    "Descriptive development-set summaries only; not biological or clinical validation.",
    "Teacher pseudo-labels and human-reviewed references are summarized separately and never "
    "pooled.",
    "Train and validation splits remain separate; acquisition groups never cross splits.",
    "Fields within an acquisition group are correlated observations, not independent biological "
    "replicates.",
    "Undefined denominators (including both-empty negatives) are excluded from metric means and "
    "counted explicitly.",
    "No confidence intervals or significance claims are inferred from per-field summaries.",
)

RANKING_NOTES = (
    "Empirical ranking heuristics for prioritizing human review; priority scores are uncalibrated "
    "and not error probabilities.",
    "Only unreviewed (reference='teacher') development fields are eligible; reviewed fields define "
    "the novelty and group-coverage baseline.",
    "Candidate split assignments (train or validation) are preserved unchanged and fields are not "
    "treated as independent replicates.",
    "The seeded random list is drawn uniformly without replacement from the exact same eligible "
    "pool as a comparator.",
)


@dataclass(frozen=True, slots=True)
class _ValidatedRow:
    id: str
    group: str
    split: str
    reference: str
    metrics: dict[str, int | float | None]
    baseline: dict[str, int | float | None] | None
    minutes: float | None
    descriptor: np.ndarray | None


def _clean_float(value: float) -> float:
    out = float(value)
    if not math.isfinite(out):
        raise ValueError("Computed non-finite numeric value")
    return 0.0 if out == 0.0 else out


def _validate_unit_float(value: object, name: str) -> float:
    if type(value) not in (int, float):
        raise ValueError(f"{name} must be a finite number in [0, 1]")
    out = float(value)
    if not math.isfinite(out) or not 0.0 <= out <= 1.0:
        raise ValueError(f"{name} must be a finite number in [0, 1]")
    return 0.0 if out == 0.0 else out


def _validate_int_range(value: object, name: str, low: int, high: int) -> int:
    if type(value) is not int or not low <= value <= high:
        raise ValueError(f"{name} must be an integer between {low} and {high}")
    return value


def _validate_id(value: object) -> str:
    if type(value) is not str or len(value) != 32 or _HEX32_RE.fullmatch(value) is None:
        raise ValueError("Field id must be a 32-character lowercase hexadecimal string")
    return value


def _is_absolute_path_text(value: str) -> bool:
    if "/" not in value and "\\" not in value:
        return False
    return PurePosixPath(value).is_absolute() or PureWindowsPath(value).is_absolute()


def _validate_group(value: object) -> str:
    if type(value) is not str:
        raise ValueError("Field group must be a string")
    if not 1 <= len(value) <= MAX_GROUP_LENGTH:
        raise ValueError(f"Field group must have length between 1 and {MAX_GROUP_LENGTH}")
    if value != value.strip():
        raise ValueError("Field group must not be blank or have leading/trailing whitespace")
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in value):
        raise ValueError("Field group must not contain control characters")
    folded = value.casefold()
    if (
        _is_absolute_path_text(value)
        or folded.startswith("file://")
        or value.startswith("~/")
        or value.startswith("~\\")
        or ".." in value.replace("\\", "/").split("/")
    ):
        raise ValueError("Field group must be an acquisition display string, not a local path")
    return value


def _validate_score_dict(value: object, label: str) -> dict[str, int | float | None]:
    if type(value) is not dict or set(value.keys()) != SCORE_KEYS:
        raise ValueError(f"{label} must match the exact field_scores schema")

    ref_count = _validate_int_range(
        value["reference_count"], f"{label}.reference_count", 0, MAX_INSTANCES
    )
    pred_count = _validate_int_range(
        value["prediction_count"], f"{label}.prediction_count", 0, MAX_INSTANCES
    )
    count_delta = _validate_int_range(
        value["count_delta"], f"{label}.count_delta", -MAX_INSTANCES, MAX_INSTANCES
    )
    if count_delta != pred_count - ref_count:
        raise ValueError(f"{label}.count_delta disagrees with prediction_count - reference_count")

    splits = _validate_int_range(value["splits"], f"{label}.splits", 0, ref_count)
    merges = _validate_int_range(value["merges"], f"{label}.merges", 0, pred_count)
    if pred_count < 2 and splits != 0:
        raise ValueError(f"{label}.splits must be 0 when prediction_count < 2")
    if ref_count < 2 and merges != 0:
        raise ValueError(f"{label}.merges must be 0 when reference_count < 2")

    matches50 = _validate_int_range(
        value["matches50"], f"{label}.matches50", 0, min(ref_count, pred_count)
    )
    matches75 = _validate_int_range(value["matches75"], f"{label}.matches75", 0, matches50)

    total_objects = ref_count + pred_count
    if total_objects == 0:
        for key in CONTINUOUS_METRICS:
            if value[key] is not None:
                raise ValueError(f"{label}.{key} must be None when both masks are empty")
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

    fg_iou = _validate_unit_float(value["foreground_iou"], f"{label}.foreground_iou")
    if (ref_count == 0 or pred_count == 0) and fg_iou != 0.0:
        raise ValueError(f"{label}.foreground_iou must be 0.0 when one mask is empty")
    if (matches50 > 0 or splits > 0 or merges > 0) and fg_iou <= 0.0:
        raise ValueError(
            f"{label}.foreground_iou must be positive when matches50, splits, or merges > 0"
        )

    f1_50 = _validate_unit_float(value["f1_50"], f"{label}.f1_50")
    f1_75 = _validate_unit_float(value["f1_75"], f"{label}.f1_75")
    j50 = _validate_unit_float(value["object_jaccard_50"], f"{label}.object_jaccard_50")
    j75 = _validate_unit_float(value["object_jaccard_75"], f"{label}.object_jaccard_75")

    expected = (
        ("f1_50", f1_50, (2 * matches50) / total_objects),
        ("f1_75", f1_75, (2 * matches75) / total_objects),
        ("object_jaccard_50", j50, matches50 / (total_objects - matches50)),
        ("object_jaccard_75", j75, matches75 / (total_objects - matches75)),
    )
    for key, actual, want in expected:
        if abs(actual - want) > SCORE_CONSISTENCY_TOLERANCE:
            raise ValueError(f"{label}.{key} disagrees with integer match counts")

    return {
        "reference_count": ref_count,
        "prediction_count": pred_count,
        "count_delta": count_delta,
        "foreground_iou": fg_iou,
        "splits": splits,
        "merges": merges,
        "matches50": matches50,
        "matches75": matches75,
        "f1_50": f1_50,
        "f1_75": f1_75,
        "object_jaccard_50": j50,
        "object_jaccard_75": j75,
    }


def _validate_minutes(value: object) -> float | None:
    if value is None:
        return None
    if type(value) not in (int, float):
        raise ValueError("Field minutes must be None or a finite nonnegative number")
    out = float(value)
    if not math.isfinite(out) or out < 0.0:
        raise ValueError("Field minutes must be None or a finite nonnegative number")
    return 0.0 if out == 0.0 else out


def _validate_descriptor(value: object) -> np.ndarray | None:
    if value is None:
        return None
    if type(value) is not list or len(value) != DESCRIPTOR_BINS:
        raise ValueError(
            f"Field descriptor must be None or a list of {DESCRIPTOR_BINS} normalized frequencies"
        )
    bins = [_validate_unit_float(item, f"descriptor[{index}]") for index, item in enumerate(value)]
    total = math.fsum(bins)
    if abs(total - 1.0) > DESCRIPTOR_SUM_TOLERANCE:
        raise ValueError("Field descriptor frequencies must sum to 1.0")
    return np.array(bins, dtype=np.float64)


def _validate_rows(rows: object, *, final: bool = False) -> list[_ValidatedRow]:
    if type(rows) is not list:
        raise ValueError("rows must be a list of field records")
    if len(rows) > MAX_FIELDS:
        raise ValueError(f"Field count exceeds maximum supported limit ({MAX_FIELDS})")

    seen_ids: set[str] = set()
    group_splits: dict[str, str] = {}
    validated: list[_ValidatedRow] = []

    for index, row in enumerate(rows):
        if type(row) is not dict or set(row.keys()) != ROW_KEYS:
            raise ValueError(f"Row {index} must be a dict with exact required keys")

        field_id = _validate_id(row["id"])
        if field_id in seen_ids:
            raise ValueError(f"Duplicate field id: {field_id}")
        seen_ids.add(field_id)

        group = _validate_group(row["group"])

        split = row["split"]
        if final:
            if (
                split != "test"
                or row["reference"] != "reviewed"
                or row["descriptor"] is not None
                or row["baseline"] is None
            ):
                raise ValueError("Final evaluation requires paired reviewed test fields")
        elif split == "test":
            raise ValueError("Test split records are forbidden in development comparison/ranking")
        elif type(split) is not str or split not in VALID_SPLITS:
            raise ValueError("Field split must be 'train' or 'validation'")

        prior_split = group_splits.setdefault(group, split)
        if prior_split != split:
            raise ValueError(
                f"Acquisition group '{group}' appears in both '{prior_split}' and '{split}' splits"
            )

        reference = row["reference"]
        if type(reference) is not str or reference not in VALID_REFERENCES:
            raise ValueError("Field reference must be 'teacher' or 'reviewed'")

        metrics = _validate_score_dict(row["metrics"], "metrics")
        baseline_raw = row["baseline"]
        if baseline_raw is None:
            baseline = None
        else:
            baseline = _validate_score_dict(baseline_raw, "baseline")
            if baseline["reference_count"] != metrics["reference_count"]:
                raise ValueError("Baseline and model metrics disagree on reference_count")

        minutes = _validate_minutes(row["minutes"])
        descriptor = _validate_descriptor(row["descriptor"])

        validated.append(
            _ValidatedRow(
                id=field_id,
                group=group,
                split=split,
                reference=reference,
                metrics=metrics,
                baseline=baseline,
                minutes=minutes,
                descriptor=descriptor,
            )
        )

    validated.sort(key=lambda item: item.id)
    return validated


def _mean_median(values: list[float]) -> tuple[float | None, float | None]:
    if not values:
        return None, None
    mean = _clean_float(math.fsum(values) / len(values))
    ordered = sorted(values)
    mid = len(ordered) // 2
    if len(ordered) % 2 == 1:
        median = _clean_float(ordered[mid])
    else:
        median = _clean_float(0.5 * (ordered[mid - 1] + ordered[mid]))
    return mean, median


def _summarize_bucket(items: list[_ValidatedRow]) -> dict[str, object]:
    field_count = len(items)
    group_count = len({item.group for item in items})

    ref_objects = sum(int(item.metrics["reference_count"]) for item in items)
    pred_objects = sum(int(item.metrics["prediction_count"]) for item in items)
    matches50 = sum(int(item.metrics["matches50"]) for item in items)
    matches75 = sum(int(item.metrics["matches75"]) for item in items)

    metrics_summary: dict[str, dict[str, int | float | None]] = {}
    for key in CONTINUOUS_METRICS:
        defined = [float(item.metrics[key]) for item in items if item.metrics[key] is not None]
        mean, median = _mean_median(defined)
        metrics_summary[key] = {
            "mean": mean,
            "median": median,
            "defined_fields": len(defined),
            "undefined_fields": field_count - len(defined),
        }

    abs_errors = [abs(int(item.metrics["count_delta"])) for item in items]
    signed_errors = [int(item.metrics["count_delta"]) for item in items]
    rel_errors = [
        abs(int(item.metrics["count_delta"])) / int(item.metrics["reference_count"])
        for item in items
        if int(item.metrics["reference_count"]) > 0
    ]
    abs_mean, abs_median = _mean_median([float(v) for v in abs_errors])
    rel_mean, rel_median = _mean_median(rel_errors)
    count_error = {
        "mean_absolute": abs_mean,
        "median_absolute": abs_median,
        "max_absolute": max(abs_errors) if abs_errors else None,
        "total_absolute": sum(abs_errors),
        "mean_signed": (
            _clean_float(math.fsum(signed_errors) / field_count) if field_count else None
        ),
        "mean_relative_absolute": rel_mean,
        "median_relative_absolute": rel_median,
        "relative_defined_fields": len(rel_errors),
        "relative_undefined_fields": field_count - len(rel_errors),
    }

    splits_list = [int(item.metrics["splits"]) for item in items]
    merges_list = [int(item.metrics["merges"]) for item in items]
    total_splits = sum(splits_list)
    total_merges = sum(merges_list)
    splits_merges = {
        "total_splits": total_splits,
        "total_merges": total_merges,
        "mean_splits": _clean_float(total_splits / field_count) if field_count else None,
        "mean_merges": _clean_float(total_merges / field_count) if field_count else None,
        "fields_with_splits": sum(1 for v in splits_list if v > 0),
        "fields_with_merges": sum(1 for v in merges_list if v > 0),
    }

    empty_neg_items = [item for item in items if int(item.metrics["reference_count"]) == 0]
    empty_neg_count = len(empty_neg_items)
    clean_empty = sum(1 for item in empty_neg_items if int(item.metrics["prediction_count"]) == 0)
    fp_empty = empty_neg_count - clean_empty
    fp_empty_objects = sum(int(item.metrics["prediction_count"]) for item in empty_neg_items)
    empty_negatives = {
        "fields": empty_neg_count,
        "clean_fields": clean_empty,
        "false_positive_fields": fp_empty,
        "false_positive_objects": fp_empty_objects,
        "mean_false_positive_objects": (
            _clean_float(fp_empty_objects / empty_neg_count) if empty_neg_count else None
        ),
    }

    observed_minutes = [item.minutes for item in items if item.minutes is not None]
    min_mean, min_median = _mean_median(observed_minutes)
    correction_minutes = {
        "observed_fields": len(observed_minutes),
        "missing_fields": field_count - len(observed_minutes),
        "total": _clean_float(math.fsum(observed_minutes)) if observed_minutes else None,
        "mean": min_mean,
        "median": min_median,
    }

    paired = [item for item in items if item.baseline is not None]
    paired_count = len(paired)
    baseline_metrics: dict[str, dict[str, int | float | None]] = {}
    for key in CONTINUOUS_METRICS:
        deltas: list[float] = []
        improved = 0
        worsened = 0
        tied = 0
        for item in paired:
            cur_val = item.metrics[key]
            base_val = item.baseline[key]  # type: ignore[index]
            if cur_val is None or base_val is None:
                continue
            delta = _clean_float(float(cur_val) - float(base_val))
            deltas.append(delta)
            if delta > 0.0:
                improved += 1
            elif delta < 0.0:
                worsened += 1
            else:
                tied += 1
        d_mean, d_median = _mean_median(deltas)
        baseline_metrics[key] = {
            "mean_delta": d_mean,
            "median_delta": d_median,
            "defined_fields": len(deltas),
            "undefined_fields": paired_count - len(deltas),
            "improved_fields": improved,
            "worsened_fields": worsened,
            "tied_fields": tied,
        }

    abs_err_deltas = [
        abs(int(item.metrics["count_delta"])) - abs(int(item.baseline["count_delta"]))  # type: ignore[index]
        for item in paired
    ]
    abs_d_mean, abs_d_median = _mean_median([float(v) for v in abs_err_deltas])
    abs_err_delta_summary = {
        "mean_delta": abs_d_mean,
        "median_delta": abs_d_median,
        "defined_fields": paired_count,
        "improved_fields": sum(1 for v in abs_err_deltas if v < 0),
        "worsened_fields": sum(1 for v in abs_err_deltas if v > 0),
        "tied_fields": sum(1 for v in abs_err_deltas if v == 0),
    }

    splits_deltas = [
        int(item.metrics["splits"]) - int(item.baseline["splits"])  # type: ignore[index]
        for item in paired
    ]
    merges_deltas = [
        int(item.metrics["merges"]) - int(item.baseline["merges"])  # type: ignore[index]
        for item in paired
    ]
    paired_empty_neg = [item for item in paired if int(item.metrics["reference_count"]) == 0]
    empty_fp_deltas = [
        int(item.metrics["prediction_count"]) - int(item.baseline["prediction_count"])  # type: ignore[index]
        for item in paired_empty_neg
    ]

    baseline_comparison = {
        "paired_fields": paired_count,
        "unpaired_fields": field_count - paired_count,
        "metrics": baseline_metrics,
        "absolute_count_error_delta": abs_err_delta_summary,
        "splits_delta": {
            "total_delta": sum(splits_deltas) if paired_count else None,
            "mean_delta": (
                _clean_float(sum(splits_deltas) / paired_count) if paired_count else None
            ),
            "defined_fields": paired_count,
        },
        "merges_delta": {
            "total_delta": sum(merges_deltas) if paired_count else None,
            "mean_delta": (
                _clean_float(sum(merges_deltas) / paired_count) if paired_count else None
            ),
            "defined_fields": paired_count,
        },
        "empty_negative_false_positive_objects_delta": {
            "defined_fields": len(paired_empty_neg),
            "total_delta": sum(empty_fp_deltas) if paired_empty_neg else None,
            "mean_delta": (
                _clean_float(sum(empty_fp_deltas) / len(paired_empty_neg))
                if paired_empty_neg
                else None
            ),
        },
    }

    return {
        "field_count": field_count,
        "group_count": group_count,
        "reference_objects": ref_objects,
        "prediction_objects": pred_objects,
        "matches50": matches50,
        "matches75": matches75,
        "metrics": metrics_summary,
        "count_error": count_error,
        "splits_merges": splits_merges,
        "empty_negatives": empty_negatives,
        "correction_minutes": correction_minutes,
        "baseline_comparison": baseline_comparison,
    }


def _summarize_group_macro(group_buckets: dict[str, dict[str, object]]) -> dict[str, object]:
    total_groups = len(group_buckets)
    metric_macros: dict[str, dict[str, int | float | None]] = {}
    baseline_metric_macros: dict[str, dict[str, int | float | None]] = {}

    for key in CONTINUOUS_METRICS:
        group_means = [
            float(bucket["metrics"][key]["mean"])  # type: ignore[index]
            for bucket in group_buckets.values()
            if bucket["metrics"][key]["mean"] is not None  # type: ignore[index]
        ]
        metric_macros[key] = {
            "mean": (
                _clean_float(math.fsum(group_means) / len(group_means)) if group_means else None
            ),
            "defined_groups": len(group_means),
            "undefined_groups": total_groups - len(group_means),
        }

        base_means = [
            float(bucket["baseline_comparison"]["metrics"][key]["mean_delta"])  # type: ignore[index]
            for bucket in group_buckets.values()
            if bucket["baseline_comparison"]["metrics"][key]["mean_delta"] is not None  # type: ignore[index]
        ]
        baseline_metric_macros[key] = {
            "mean_delta": (
                _clean_float(math.fsum(base_means) / len(base_means)) if base_means else None
            ),
            "defined_groups": len(base_means),
            "undefined_groups": total_groups - len(base_means),
        }

    abs_means = [
        float(bucket["count_error"]["mean_absolute"])  # type: ignore[index]
        for bucket in group_buckets.values()
        if bucket["count_error"]["mean_absolute"] is not None  # type: ignore[index]
    ]
    split_means = [
        float(bucket["splits_merges"]["mean_splits"])  # type: ignore[index]
        for bucket in group_buckets.values()
        if bucket["splits_merges"]["mean_splits"] is not None  # type: ignore[index]
    ]
    merge_means = [
        float(bucket["splits_merges"]["mean_merges"])  # type: ignore[index]
        for bucket in group_buckets.values()
        if bucket["splits_merges"]["mean_merges"] is not None  # type: ignore[index]
    ]
    base_abs_means = [
        float(bucket["baseline_comparison"]["absolute_count_error_delta"]["mean_delta"])  # type: ignore[index]
        for bucket in group_buckets.values()
        if bucket["baseline_comparison"]["absolute_count_error_delta"]["mean_delta"] is not None  # type: ignore[index]
    ]

    return {
        "group_count": total_groups,
        "metrics": metric_macros,
        "mean_absolute_count_error": (
            _clean_float(math.fsum(abs_means) / len(abs_means)) if abs_means else None
        ),
        "mean_splits": (
            _clean_float(math.fsum(split_means) / len(split_means)) if split_means else None
        ),
        "mean_merges": (
            _clean_float(math.fsum(merge_means) / len(merge_means)) if merge_means else None
        ),
        "baseline_metrics": baseline_metric_macros,
        "baseline_absolute_count_error_delta": {
            "mean_delta": (
                _clean_float(math.fsum(base_abs_means) / len(base_abs_means))
                if base_abs_means
                else None
            ),
            "defined_groups": len(base_abs_means),
            "undefined_groups": total_groups - len(base_abs_means),
        },
    }


def summarize_final(rows: list[dict]) -> dict:
    """A distinct reporting route. Held-out masks never enter development ranking."""
    validated = _validate_rows(rows, final=True)
    if not validated:
        raise ValueError("No reviewed test fields")
    groups: dict[str, list[_ValidatedRow]] = defaultdict(list)
    for row in validated:
        groups[row.group].append(row)
    buckets = {name: _summarize_bucket(groups[name]) for name in sorted(groups)}
    return {
        "scope": "reviewed-test",
        "summary": _summarize_bucket(validated),
        "group_macro": _summarize_group_macro(buckets),
        "groups": buckets,
    }


def summarize_fields(rows: list[dict]) -> dict:
    """Return deterministic, JSON-safe development summaries by split, reference and group.

    Teacher and reviewed cohorts are strictly isolated and never pooled.
    """
    validated = _validate_rows(rows)
    by_split: dict[str, list[_ValidatedRow]] = {split: [] for split in VALID_SPLITS}
    for item in validated:
        by_split[item.split].append(item)

    splits_out: dict[str, object] = {}
    for split in VALID_SPLITS:
        split_items = by_split[split]
        split_groups = sorted({item.group for item in split_items})
        refs_out: dict[str, object] = {}
        for ref in VALID_REFERENCES:
            ref_items = [item for item in split_items if item.reference == ref]
            grouped: dict[str, list[_ValidatedRow]] = defaultdict(list)
            for item in ref_items:
                grouped[item.group].append(item)
            group_buckets = {
                group_name: _summarize_bucket(grouped[group_name]) for group_name in sorted(grouped)
            }
            refs_out[ref] = {
                "summary": _summarize_bucket(ref_items),
                "group_macro": _summarize_group_macro(group_buckets),
                "groups": group_buckets,
            }
        splits_out[split] = {
            "field_count": len(split_items),
            "group_count": len(split_groups),
            "groups": split_groups,
            "references": refs_out,
        }

    return {
        "schema": SCHEMA,
        "scope": "development-only",
        "notes": list(SUMMARY_NOTES),
        "field_count": len(validated),
        "group_count": len({item.group for item in validated}),
        "splits": splits_out,
    }


def _disagreement_components(item: _ValidatedRow) -> tuple[float, float, float | None]:
    """Compute bounded [0, 1] segmentation disagreement heuristic components."""
    m = item.metrics
    ref_count = int(m["reference_count"])
    pred_count = int(m["prediction_count"])
    total_objects = ref_count + pred_count

    if total_objects == 0:
        model_ref = 0.0
    else:
        d_f1_50 = 1.0 - float(m["f1_50"])  # type: ignore[arg-type]
        d_f1_75 = 1.0 - float(m["f1_75"])  # type: ignore[arg-type]
        d_fg = 1.0 - float(m["foreground_iou"])  # type: ignore[arg-type]
        topo = (int(m["splits"]) + int(m["merges"])) / total_objects
        model_ref = _clean_float(
            min(1.0, max(0.0, 0.45 * d_f1_50 + 0.25 * d_f1_75 + 0.15 * d_fg + 0.15 * topo))
        )

    if item.baseline is None:
        return model_ref, model_ref, None

    b = item.baseline
    cur_f1 = m["f1_50"]
    base_f1 = b["f1_50"]
    if cur_f1 is None and base_f1 is None:
        f1_gap = 0.0
    elif cur_f1 is None or base_f1 is None:
        f1_gap = 1.0
    else:
        f1_gap = abs(float(cur_f1) - float(base_f1))

    pred_sum = pred_count + int(b["prediction_count"])
    count_gap = abs(pred_count - int(b["prediction_count"])) / pred_sum if pred_sum > 0 else 0.0
    base_div = _clean_float(min(1.0, max(0.0, 0.70 * f1_gap + 0.30 * count_gap)))
    combined = _clean_float(min(1.0, max(0.0, 0.80 * model_ref + 0.20 * base_div)))
    return combined, model_ref, base_div


def _unit_sqrt_rows(arrays: list[np.ndarray]) -> np.ndarray:
    mat = np.vstack(arrays).astype(np.float64, copy=False)
    row_sums = mat.sum(axis=1, keepdims=True)
    return np.sqrt(mat / row_sums)


def _compute_novelty_vs_reviewed(
    eligible: list[_ValidatedRow],
    reviewed: list[_ValidatedRow],
) -> tuple[list[float | None], bool]:
    """Compute bounded [0, 1] minimum Hellinger distance to reviewed histograms."""
    rev_arrays = [item.descriptor for item in reviewed if item.descriptor is not None]
    cand_indices = [idx for idx, item in enumerate(eligible) if item.descriptor is not None]
    novelty: list[float | None] = [None] * len(eligible)
    if not rev_arrays or not cand_indices:
        return novelty, False

    rev_sqrt = _unit_sqrt_rows(rev_arrays)
    cand_sqrt = _unit_sqrt_rows([eligible[idx].descriptor for idx in cand_indices])  # type: ignore[misc]

    n_cand = cand_sqrt.shape[0]
    for start in range(0, n_cand, _NOVELTY_CHUNK_SIZE):
        end = min(n_cand, start + _NOVELTY_CHUNK_SIZE)
        # Hellinger distance H(p, q) = sqrt(1 - sum_b sqrt(p_b * q_b)) in [0, 1].
        dots = cand_sqrt[start:end] @ rev_sqrt.T
        max_sim = np.clip(dots.max(axis=1), 0.0, 1.0)
        dist = np.where(max_sim >= 1.0 - 1e-15, 0.0, np.sqrt(np.maximum(0.0, 1.0 - max_sim)))
        for offset, val in enumerate(dist.tolist()):
            novelty[cand_indices[start + offset]] = _clean_float(val)

    return novelty, True


def _format_suggested_reasons(
    item: _ValidatedRow,
    *,
    model_ref_disagreement: float,
    baseline_divergence: float | None,
    novelty: float | None,
    has_reviewed_descriptors: bool,
    group_reviewed_count: int,
    group_prior_suggested: int,
) -> list[str]:
    reasons: list[str] = []
    m = item.metrics
    ref_count = int(m["reference_count"])
    pred_count = int(m["prediction_count"])

    if ref_count == 0 and pred_count == 0:
        reasons.append("Both reference and current model are empty (0 objects)")
    elif ref_count == 0 and pred_count > 0:
        reasons.append(
            f"False-positive predictions on empty reference ({pred_count} predicted objects)"
        )
    else:
        f1_50 = float(m["f1_50"])  # type: ignore[arg-type]
        f1_75 = float(m["f1_75"])  # type: ignore[arg-type]
        level = (
            "High"
            if model_ref_disagreement >= 0.45
            else ("Moderate" if model_ref_disagreement >= 0.20 else "Low")
        )
        reasons.append(
            f"{level} model-reference disagreement "
            f"(F1@0.50={f1_50:.3f}, F1@0.75={f1_75:.3f}, "
            f"splits={m['splits']}, merges={m['merges']}, count_delta={m['count_delta']:+d})"
        )

    if baseline_divergence is not None and baseline_divergence >= 0.15:
        reasons.append(
            f"Current model diverges from baseline (divergence={baseline_divergence:.3f})"
        )

    if novelty is not None:
        if novelty >= 0.35:
            reasons.append(
                f"Novel intensity histogram relative to reviewed set (Hellinger={novelty:.3f})"
            )
        elif novelty >= 0.15:
            reasons.append(
                f"Moderately distinct intensity histogram relative to reviewed set "
                f"(Hellinger={novelty:.3f})"
            )
        else:
            reasons.append(f"Intensity histogram close to reviewed set (Hellinger={novelty:.3f})")
    elif item.descriptor is None:
        reasons.append("Intensity novelty unavailable (no field histogram descriptor)")
    elif not has_reviewed_descriptors:
        reasons.append("Intensity novelty unavailable (no reviewed histogram descriptors yet)")

    if group_reviewed_count == 0 and group_prior_suggested == 0:
        reasons.append(f"Underrepresented group '{item.group}' (0 reviewed fields)")
    elif group_reviewed_count == 0:
        reasons.append(
            f"Group '{item.group}' has 0 reviewed fields "
            f"({group_prior_suggested} earlier suggestion(s) in this batch)"
        )
    else:
        reasons.append(
            f"Group '{item.group}' has {group_reviewed_count} reviewed field(s) "
            f"and {group_prior_suggested} earlier suggestion(s) in this batch"
        )

    return reasons


def rank_fields(rows: list[dict], *, seed: int, limit: int = 8) -> dict:
    """Rank eligible unreviewed development fields with a seeded random comparator.

    Eligible candidates are unreviewed (``reference == 'teacher'``) development
    fields (``train`` or ``validation``). Existing reviewed fields
    (``reference == 'reviewed'``) define the histogram-novelty and group-coverage
    baseline. Candidate splits are never altered.
    """
    if type(seed) is not int or not 0 <= seed <= _MAX_SEED:
        raise ValueError(f"seed must be an integer between 0 and {_MAX_SEED}")
    if type(limit) is not int or not 0 <= limit <= MAX_FIELDS:
        raise ValueError(f"limit must be an integer between 0 and {MAX_FIELDS}")

    validated = _validate_rows(rows)
    reviewed = [item for item in validated if item.reference == "reviewed"]
    eligible = [item for item in validated if item.reference == "teacher"]

    reviewed_by_group: dict[str, int] = defaultdict(int)
    for item in reviewed:
        reviewed_by_group[item.group] += 1

    has_reviewed_descriptors = any(item.descriptor is not None for item in reviewed)
    novelty_vals, novelty_active = _compute_novelty_vs_reviewed(eligible, reviewed)

    if novelty_active:
        w_dis = HEURISTIC_WEIGHTS["disagreement"]
        w_nov = HEURISTIC_WEIGHTS["novelty"]
        w_cov = HEURISTIC_WEIGHTS["group_coverage"]
    else:
        active_total = HEURISTIC_WEIGHTS["disagreement"] + HEURISTIC_WEIGHTS["group_coverage"]
        w_dis = HEURISTIC_WEIGHTS["disagreement"] / active_total
        w_nov = 0.0
        w_cov = HEURISTIC_WEIGHTS["group_coverage"] / active_total

    active_weights = {
        "disagreement": _clean_float(w_dis),
        "novelty": _clean_float(w_nov),
        "group_coverage": _clean_float(w_cov),
    }

    n_elig = len(eligible)
    selected_count = min(limit, n_elig)

    if selected_count == 0:
        return {
            "schema": RANKING_SCHEMA,
            "scope": "development-only",
            "seed": seed,
            "limit": limit,
            "eligible_count": n_elig,
            "reviewed_count": len(reviewed),
            "selected_count": 0,
            "active_weights": active_weights,
            "notes": list(RANKING_NOTES),
            "suggested": [],
            "random": [],
        }

    dis_combined = np.empty(n_elig, dtype=np.float64)
    dis_model_ref = np.empty(n_elig, dtype=np.float64)
    dis_baseline: list[float | None] = [None] * n_elig
    for idx, item in enumerate(eligible):
        comb, mref, bdiv = _disagreement_components(item)
        dis_combined[idx] = comb
        dis_model_ref[idx] = mref
        dis_baseline[idx] = bdiv

    nov_num = np.array(
        [0.0 if val is None else val for val in novelty_vals],
        dtype=np.float64,
    )
    nov_tie = np.array(
        [-1.0 if val is None else val for val in novelty_vals],
        dtype=np.float64,
    )

    unique_groups = sorted({item.group for item in eligible})
    group_to_idx = {name: g_i for g_i, name in enumerate(unique_groups)}
    group_members_lists: list[list[int]] = [[] for _ in unique_groups]
    cand_group_idx = np.empty(n_elig, dtype=np.int64)
    for idx, item in enumerate(eligible):
        g_i = group_to_idx[item.group]
        cand_group_idx[idx] = g_i
        group_members_lists[g_i].append(idx)
    group_members = [np.array(indices, dtype=np.int64) for indices in group_members_lists]

    initial_cov = np.array(
        [1.0 / (1.0 + reviewed_by_group.get(item.group, 0)) for item in eligible],
        dtype=np.float64,
    )
    cov_arr = initial_cov.copy()
    base_score = w_dis * dis_combined + w_nov * nov_num
    priority_arr = base_score + w_cov * cov_arr
    available = np.ones(n_elig, dtype=np.bool_)
    selected_in_group = np.zeros(len(unique_groups), dtype=np.int64)

    suggested: list[dict[str, object]] = []
    for rank in range(1, selected_count + 1):
        best_score = float(priority_arr.max())
        tied = np.flatnonzero(priority_arr == best_score)
        if tied.size == 1:
            best_i = int(tied[0])
        else:
            # eligible is sorted by id ascending, so idx ascending breaks ties deterministically.
            best_i = int(
                min(
                    tied.tolist(),
                    key=lambda idx: (
                        -float(dis_combined[idx]),
                        -float(nov_tie[idx]),
                        -float(cov_arr[idx]),
                        idx,
                    ),
                )
            )

        item = eligible[best_i]
        g_i = int(cand_group_idx[best_i])
        g_rev = reviewed_by_group.get(item.group, 0)
        g_prior = int(selected_in_group[g_i])
        reasons = _format_suggested_reasons(
            item,
            model_ref_disagreement=float(dis_model_ref[best_i]),
            baseline_divergence=dis_baseline[best_i],
            novelty=novelty_vals[best_i],
            has_reviewed_descriptors=has_reviewed_descriptors,
            group_reviewed_count=g_rev,
            group_prior_suggested=g_prior,
        )
        suggested.append(
            {
                "rank": rank,
                "id": item.id,
                "group": item.group,
                "split": item.split,
                "reference": item.reference,
                "strategy": "heuristic",
                "priority": _clean_float(best_score),
                "components": {
                    "disagreement": _clean_float(float(dis_combined[best_i])),
                    "model_reference_disagreement": _clean_float(float(dis_model_ref[best_i])),
                    "baseline_divergence": dis_baseline[best_i],
                    "novelty": novelty_vals[best_i],
                    "group_coverage": _clean_float(float(cov_arr[best_i])),
                    "group_reviewed_count": g_rev,
                    "group_prior_suggested_count": g_prior,
                },
                "reasons": reasons,
            }
        )

        available[best_i] = False
        priority_arr[best_i] = -np.inf
        selected_in_group[g_i] += 1
        new_cov = 1.0 / (1.0 + g_rev + int(selected_in_group[g_i]))
        members = group_members[g_i]
        cov_arr[members] = new_cov
        active_members = members[available[members]]
        if active_members.size:
            priority_arr[active_members] = base_score[active_members] + w_cov * new_cov

    rng = np.random.default_rng(seed)
    random_indices = rng.choice(n_elig, size=selected_count, replace=False).tolist()
    random_items: list[dict[str, object]] = []
    for rank, idx in enumerate(random_indices, start=1):
        item = eligible[idx]
        g_rev = reviewed_by_group.get(item.group, 0)
        random_items.append(
            {
                "rank": rank,
                "id": item.id,
                "group": item.group,
                "split": item.split,
                "reference": item.reference,
                "strategy": "random",
                "priority": None,
                "components": {
                    "disagreement": _clean_float(float(dis_combined[idx])),
                    "model_reference_disagreement": _clean_float(float(dis_model_ref[idx])),
                    "baseline_divergence": dis_baseline[idx],
                    "novelty": novelty_vals[idx],
                    "group_coverage": _clean_float(float(initial_cov[idx])),
                    "group_reviewed_count": g_rev,
                },
                "reasons": [
                    "Uniform seeded random comparator draw from eligible unreviewed development "
                    f"pool (seed={seed})",
                ],
            }
        )

    return {
        "schema": RANKING_SCHEMA,
        "scope": "development-only",
        "seed": seed,
        "limit": limit,
        "eligible_count": n_elig,
        "reviewed_count": len(reviewed),
        "selected_count": selected_count,
        "active_weights": active_weights,
        "notes": list(RANKING_NOTES),
        "suggested": suggested,
        "random": random_items,
    }
