"""Bounded descriptive agreement of two YX label grids, never annotation truth.

Positive values are caller-declared instances, including disconnected pixels of
one ID. Foreground-region mode deliberately discards instance identity. Inputs
are never modified; undefined denominators produce null and a reason.
"""

from __future__ import annotations

import math
from collections import defaultdict, deque

import numpy as np
from scipy.optimize import linear_sum_assignment

from .quantitative import MAX_WORKING_BYTES, integer

SCHEMA = "loci.annotation-agreement-kernel/v1"
TOPOLOGY_SCHEMA = "loci.annotation-overlap-topology/v1"
MAX_INSTANCES = 10_000
MAX_PAIR_CELLS = 4_000_000
MAX_SPARSE_EDGES = 500_000
MAX_COMPONENT_CELLS = 1_000_000
MAX_THRESHOLDS = 8
RULES = {
    "axes": "YX; identical grid, no resampling or registration",
    "background": "zero",
    "instances": "Each unique positive uint32 value is one instance, even if disconnected",
    "region": "All positive values form one foreground region",
    "matching": "Maximum eligible cardinality then maximum summed IoU; threshold inclusive",
    "ties": "Equal optimal assignments are not scientific distinctions; sorted input label IDs",
    "undefined": "Zero denominator is null with an explicit reason, never perfect agreement",
    "coverage": "Complete declared comparison crop; no inference about unannotated outside pixels",
    "interpretation": "Technical annotation agreement, not biological ground truth or validation",
}


class SparseOverlapLimitError(ValueError):
    """A sparse-only graph bound prevents replay under the v1 agreement rules."""


def validate_settings(semantics, iou_thresholds):
    if semantics not in {"instances", "foreground-region"}:
        raise ValueError("Choose explicit instances or foreground-region semantics")
    if not isinstance(iou_thresholds, list):
        raise ValueError("IoU thresholds must be an explicit list")
    if semantics == "foreground-region":
        if iou_thresholds:
            raise ValueError("Foreground-region agreement requires an empty IoU threshold list")
        return
    if (
        not 1 <= len(iou_thresholds) <= MAX_THRESHOLDS
        or any(
            type(v) not in (int, float) or not math.isfinite(v) or not 0 < v <= 1
            for v in iou_thresholds
        )
        or any(a >= b for a, b in zip(iou_thresholds, iou_thresholds[1:], strict=False))
    ):
        raise ValueError("Choose 1-8 finite strictly increasing IoU thresholds in (0,1]")


def estimated_working_bytes(
    pixels, reference_count=0, prediction_count=0, thresholds=0, *, overlap_edges=None
):
    """Conservative simultaneous scan, bounded sparse/dense matching and Python report allowance."""
    integer(pixels, "agreement pixels", 1, 2**31 - 1)
    for count in (reference_count, prediction_count):
        integer(count, "agreement instances", 0, MAX_INSTANCES)
    integer(thresholds, "agreement thresholds", 0, MAX_THRESHOLDS)
    if overlap_edges is not None:
        integer(overlap_edges, "agreement overlap edges", 0, MAX_SPARSE_EDGES)
        pair_bytes = (overlap_edges + 1) * 128 if thresholds else 0
    else:
        cells = (reference_count + 1) * (prediction_count + 1)
        if thresholds and cells > MAX_PAIR_CELLS:
            raise ValueError("Pairwise instance matrix exceeds the bounded agreement allowance")
        pair_bytes = cells * 128 if thresholds else 0
    return (
        pixels * (96 if thresholds else 32)
        + pair_bytes
        + (reference_count + prediction_count) * max(1, thresholds) * 2048
        + 65536
    )


def _labels(value, working_bytes):
    if not isinstance(value, np.ndarray) or value.ndim != 2 or any(n < 1 for n in value.shape):
        raise ValueError("Annotation agreement requires nonempty scalar YX arrays")
    if value.dtype != np.uint32:
        raise ValueError("Annotation agreement requires exact uint32 labels; IDs are unchanged")
    if value.size * 32 + 65536 > working_bytes:
        raise ValueError("Agreement scan exceeds the working-memory budget")
    return value


def _sparse_overlaps(reference: np.ndarray, prediction: np.ndarray, check=None):
    """Extract sorted unique IDs, pixel areas, and non-zero overlap edges in O(pixels)."""
    ref_fg = reference[reference > 0]
    pred_fg = prediction[prediction > 0]
    ref_ids, ref_areas = (
        np.unique(ref_fg, return_counts=True)
        if ref_fg.size
        else (np.empty(0, dtype=np.uint32), np.empty(0, dtype=np.int64))
    )
    pred_ids, pred_areas = (
        np.unique(pred_fg, return_counts=True)
        if pred_fg.size
        else (np.empty(0, dtype=np.uint32), np.empty(0, dtype=np.int64))
    )
    if check:
        check()
    nr, npred = int(len(ref_ids)), int(len(pred_ids))
    if nr > MAX_INSTANCES or npred > MAX_INSTANCES:
        raise ValueError("Instance count exceeds the bounded 10,000-object agreement allowance")
    both = (reference > 0) & (prediction > 0)
    if not np.any(both):
        empty = np.empty(0, dtype=np.int64)
        return ref_ids, ref_areas, pred_ids, pred_areas, empty, empty, empty, empty, np.empty(0)
    packed = (reference[both].astype(np.uint64) << np.uint64(32)) | prediction[both].astype(
        np.uint64
    )
    uniq_pairs, inter = np.unique(packed, return_counts=True)
    if len(uniq_pairs) > MAX_SPARSE_EDGES:
        raise SparseOverlapLimitError(
            "Pairwise instance overlap graph exceeds the bounded agreement allowance"
        )
    edge_r_labels = (uniq_pairs >> np.uint64(32)).astype(np.uint32)
    edge_p_labels = (uniq_pairs & np.uint64(0xFFFFFFFF)).astype(np.uint32)
    edge_r = np.searchsorted(ref_ids, edge_r_labels)
    edge_p = np.searchsorted(pred_ids, edge_p_labels)
    unions = ref_areas[edge_r] + pred_areas[edge_p] - inter
    ious = inter.astype(np.float64) / unions.astype(np.float64)
    return ref_ids, ref_areas, pred_ids, pred_areas, edge_r, edge_p, inter, unions, ious


def _match_sparse_threshold(
    nr: int,
    npred: int,
    edge_r: np.ndarray,
    edge_p: np.ndarray,
    inter: np.ndarray,
    unions: np.ndarray,
    ious: np.ndarray,
    threshold: float,
    check=None,
) -> list[tuple[int, int, int, int, float]]:
    """Exact max-cardinality then max-summed-IoU bipartite matching via connected components."""
    eligible_idx = np.flatnonzero(ious >= threshold)
    if not len(eligible_idx):
        return []
    r_adj: dict[int, list[int]] = defaultdict(list)
    p_adj: dict[int, list[int]] = defaultdict(list)
    for k in eligible_idx.tolist():
        r_adj[int(edge_r[k])].append(k)
        p_adj[int(edge_p[k])].append(k)

    bonus = float(min(nr, npred) + 1)
    visited_r: set[int] = set()
    visited_p: set[int] = set()
    matched: list[tuple[int, int, int, int, float]] = []

    for start_r in sorted(r_adj):
        if start_r in visited_r:
            continue
        # Fast path for isolated 1:1 edges (overwhelming majority in sparse cell masks).
        r_edges = r_adj[start_r]
        if len(r_edges) == 1:
            k0 = r_edges[0]
            p0 = int(edge_p[k0])
            if len(p_adj[p0]) == 1:
                visited_r.add(start_r)
                visited_p.add(p0)
                matched.append((start_r, p0, int(inter[k0]), int(unions[k0]), float(ious[k0])))
                continue

        if check:
            check()
        comp_r: list[int] = []
        comp_p: list[int] = []
        comp_edges: list[int] = []
        seen_edges: set[int] = set()
        queue: deque[tuple[str, int]] = deque([("r", start_r)])
        visited_r.add(start_r)
        while queue:
            side, node = queue.popleft()
            if side == "r":
                comp_r.append(node)
                for k in r_adj[node]:
                    if k not in seen_edges:
                        seen_edges.add(k)
                        comp_edges.append(k)
                    other = int(edge_p[k])
                    if other not in visited_p:
                        visited_p.add(other)
                        queue.append(("p", other))
            else:
                comp_p.append(node)
                for k in p_adj[node]:
                    if k not in seen_edges:
                        seen_edges.add(k)
                        comp_edges.append(k)
                    other = int(edge_r[k])
                    if other not in visited_r:
                        visited_r.add(other)
                        queue.append(("r", other))

        comp_r.sort()
        comp_p.sort()
        if len(comp_r) * len(comp_p) > MAX_COMPONENT_CELLS:
            raise SparseOverlapLimitError(
                "Pairwise instance overlap component exceeds the bounded agreement allowance"
            )
        r_pos = {node: idx for idx, node in enumerate(comp_r)}
        p_pos = {node: idx for idx, node in enumerate(comp_p)}
        weight = np.zeros((len(comp_r), len(comp_p)), dtype=np.float64)
        edge_lookup: dict[tuple[int, int], int] = {}
        for k in comp_edges:
            ri = r_pos[int(edge_r[k])]
            pi = p_pos[int(edge_p[k])]
            weight[ri, pi] = bonus + float(ious[k])
            edge_lookup[(ri, pi)] = k
        rows, cols = linear_sum_assignment(weight, maximize=True)
        for ri, pi in zip(rows.tolist(), cols.tolist(), strict=True):
            k = edge_lookup.get((ri, pi))
            if k is not None:
                matched.append(
                    (comp_r[ri], comp_p[pi], int(inter[k]), int(unions[k]), float(ious[k]))
                )

    matched.sort(key=lambda item: (item[0], item[1]))
    return matched


def overlap_topology(reference, prediction, *, working_bytes, check=None):
    """Threshold-independent overlap topology decomposition (C-09).

    Only isolated 1:1 overlap pairs with strict IoU > 0.50 are labelled unambiguous
    (Kirillov et al. 2019, arXiv:1801.00868 Theorem 1). Isolated pairs with IoU <= 0.50
    are kept distinct as low-overlap/ambiguous 1:1 pairs.
    """
    integer(working_bytes, "agreement working_bytes", 1024**2, MAX_WORKING_BYTES)
    if check:
        check()
    reference, prediction = _labels(reference, working_bytes), _labels(prediction, working_bytes)
    if reference.shape != prediction.shape:
        raise ValueError("Reference and prediction YX shapes differ")
    ref_ids, ref_areas, pred_ids, pred_areas, edge_r, edge_p, inter, unions, ious = (
        _sparse_overlaps(reference, prediction, check=check)
    )
    nr, npred = int(len(ref_ids)), int(len(pred_ids))
    r_adj: dict[int, list[int]] = defaultdict(list)
    p_adj: dict[int, list[int]] = defaultdict(list)
    for k in range(len(edge_r)):
        r_adj[int(edge_r[k])].append(k)
        p_adj[int(edge_p[k])].append(k)

    visited_r: set[int] = set()
    visited_p: set[int] = set()
    buckets: dict[str, list[dict]] = {
        "unambiguous_one_to_one": [],
        "low_overlap_one_to_one": [],
        "split": [],
        "merge": [],
        "many_to_many": [],
        "only_reference": [],
        "only_prediction": [],
    }

    for r_idx in range(nr):
        if r_idx in visited_r:
            continue
        if r_idx not in r_adj:
            visited_r.add(r_idx)
            buckets["only_reference"].append(
                {
                    "category": "only_reference",
                    "reference_labels": [int(ref_ids[r_idx])],
                    "prediction_labels": [],
                    "reference_pixels": int(ref_areas[r_idx]),
                    "prediction_pixels": 0,
                    "intersection_pixels": 0,
                    "union_pixels": int(ref_areas[r_idx]),
                    "iou": 0.0,
                }
            )
            continue
        comp_r: list[int] = []
        comp_p: list[int] = []
        comp_edges: list[int] = []
        seen_edges: set[int] = set()
        queue: deque[tuple[str, int]] = deque([("r", r_idx)])
        visited_r.add(r_idx)
        while queue:
            side, node = queue.popleft()
            if side == "r":
                comp_r.append(node)
                for k in r_adj[node]:
                    if k not in seen_edges:
                        seen_edges.add(k)
                        comp_edges.append(k)
                    other = int(edge_p[k])
                    if other not in visited_p:
                        visited_p.add(other)
                        queue.append(("p", other))
            else:
                comp_p.append(node)
                for k in p_adj[node]:
                    if k not in seen_edges:
                        seen_edges.add(k)
                        comp_edges.append(k)
                    other = int(edge_r[k])
                    if other not in visited_r:
                        visited_r.add(other)
                        queue.append(("r", other))
        comp_r.sort()
        comp_p.sort()
        r_pix = int(sum(int(ref_areas[i]) for i in comp_r))
        p_pix = int(sum(int(pred_areas[i]) for i in comp_p))
        inter_pix = int(sum(int(inter[k]) for k in comp_edges))
        union_pix = r_pix + p_pix - inter_pix
        comp_iou = float(inter_pix / union_pix) if union_pix > 0 else 0.0
        if len(comp_r) == 1 and len(comp_p) == 1:
            # Kirillov et al. 2019 Theorem 1: strict IoU > 0.5 guarantees unique partner.
            category = "unambiguous_one_to_one" if comp_iou > 0.5 else "low_overlap_one_to_one"
        elif len(comp_r) == 1 and len(comp_p) >= 2:
            category = "split"
        elif len(comp_r) >= 2 and len(comp_p) == 1:
            category = "merge"
        else:
            category = "many_to_many"
        buckets[category].append(
            {
                "category": category,
                "reference_labels": [int(ref_ids[i]) for i in comp_r],
                "prediction_labels": [int(pred_ids[i]) for i in comp_p],
                "reference_pixels": r_pix,
                "prediction_pixels": p_pix,
                "intersection_pixels": inter_pix,
                "union_pixels": union_pix,
                "iou": comp_iou,
            }
        )

    for p_idx in range(npred):
        if p_idx not in visited_p:
            visited_p.add(p_idx)
            buckets["only_prediction"].append(
                {
                    "category": "only_prediction",
                    "reference_labels": [],
                    "prediction_labels": [int(pred_ids[p_idx])],
                    "reference_pixels": 0,
                    "prediction_pixels": int(pred_areas[p_idx]),
                    "intersection_pixels": 0,
                    "union_pixels": int(pred_areas[p_idx]),
                    "iou": 0.0,
                }
            )

    split_any = sum(1 for edges in r_adj.values() if len(edges) > 1)
    merge_any = sum(1 for edges in p_adj.values() if len(edges) > 1)
    return {
        "schema": TOPOLOGY_SCHEMA,
        "reference_count": nr,
        "prediction_count": npred,
        "split_reference_any_overlap": split_any,
        "merge_prediction_any_overlap": merge_any,
        "counts": {name: len(items) for name, items in buckets.items()},
        "components": buckets,
        "interpretation": (
            "Threshold-independent overlap topology on the exact label grids. "
            "Only isolated 1:1 overlaps with strict IoU > 0.50 are labelled unambiguous "
            "(Kirillov et al. 2019 Theorem 1). Does not imply concentration or accuracy."
        ),
    }


def _build_score(
    threshold: float,
    nr: int,
    npred: int,
    ref_ids: np.ndarray,
    pred_ids: np.ndarray,
    matched: list[tuple[int, int, int, int, float]],
) -> dict:
    tp = len(matched)
    fp, fn = npred - tp, nr - tp
    matches = [
        {
            "reference_label": int(ref_ids[r]),
            "prediction_label": int(pred_ids[c]),
            "intersection_pixels": inter_px,
            "union_pixels": union_px,
            "iou": iou_val,
        }
        for r, c, inter_px, union_px, iou_val in matched
    ]
    matched_r = {r for r, *_ in matched}
    matched_p = {c for _, c, *_ in matched}
    undefined = {}
    if not npred:
        undefined["precision"] = "no-predicted-instances"
    if not nr:
        undefined["recall"] = "no-reference-instances"
    if not nr + npred:
        undefined.update(f1="no-reference-or-predicted-instances", mean_matched_iou="no-matches")
    elif not tp:
        undefined["mean_matched_iou"] = "no-matches"
    iou_sum = math.fsum(row["iou"] for row in matches)
    return {
        "iou_threshold": threshold,
        "true_positive": tp,
        "false_positive": fp,
        "false_negative": fn,
        "precision": tp / npred if npred else None,
        "recall": tp / nr if nr else None,
        "f1": 2 * tp / (nr + npred) if nr + npred else None,
        "matched_iou_sum": iou_sum,
        "mean_matched_iou": iou_sum / tp if tp else None,
        "undefined_reasons": undefined,
        "matches": matches,
        "unmatched_reference": [int(v) for i, v in enumerate(ref_ids) if i not in matched_r],
        "unmatched_prediction": [int(v) for i, v in enumerate(pred_ids) if i not in matched_p],
    }


def compare_labels(reference, prediction, *, semantics, iou_thresholds, working_bytes, check=None):
    """Return canonical finite descriptive metrics and original-ID match tables."""
    validate_settings(semantics, iou_thresholds)
    integer(working_bytes, "agreement working_bytes", 1024**2, MAX_WORKING_BYTES)
    if check:
        check()
    reference, prediction = _labels(reference, working_bytes), _labels(prediction, working_bytes)
    if reference.shape != prediction.shape:
        raise ValueError("Reference and prediction YX shapes differ")
    if estimated_working_bytes(reference.size, thresholds=len(iou_thresholds)) > working_bytes:
        raise ValueError("Agreement scan exceeds the working-memory budget")
    ref_foreground, pred_foreground = reference > 0, prediction > 0
    intersection = int(np.count_nonzero(ref_foreground & pred_foreground))
    ref_pixels, pred_pixels = int(ref_foreground.sum()), int(pred_foreground.sum())
    union = ref_pixels + pred_pixels - intersection
    reasons = {}
    if not union:
        reasons.update(iou="empty-foreground-union", dice="empty-foreground-union")
    region = {
        "reference_pixels": ref_pixels,
        "prediction_pixels": pred_pixels,
        "intersection_pixels": intersection,
        "union_pixels": union,
        "iou": intersection / union if union else None,
        "dice": 2 * intersection / (ref_pixels + pred_pixels) if union else None,
        "undefined_reasons": reasons,
    }
    output = {"schema": SCHEMA, "semantics": semantics, "region": region, "instances": None}
    if semantics == "foreground-region":
        if check:
            check()
        return output
    del ref_foreground, pred_foreground
    if check:
        check()
    ref_ids, _, pred_ids, _, edge_r, edge_p, inter, unions, ious = _sparse_overlaps(
        reference, prediction, check=check
    )
    nr, npred = int(len(ref_ids)), int(len(pred_ids))
    required = estimated_working_bytes(
        reference.size, nr, npred, len(iou_thresholds), overlap_edges=int(len(edge_r))
    )
    if required > working_bytes:
        raise ValueError("Instance matching exceeds aggregate working-memory budget")
    scores = []
    for threshold in iou_thresholds:
        if check:
            check()
        matched = _match_sparse_threshold(
            nr, npred, edge_r, edge_p, inter, unions, ious, threshold, check=check
        )
        scores.append(_build_score(threshold, nr, npred, ref_ids, pred_ids, matched))
    split_any = int(np.count_nonzero(np.bincount(edge_r, minlength=nr) > 1)) if nr else 0
    merge_any = int(np.count_nonzero(np.bincount(edge_p, minlength=npred) > 1)) if npred else 0
    output["instances"] = {
        "reference_count": nr,
        "prediction_count": npred,
        "count_error_signed": npred - nr,
        "count_error_absolute": abs(npred - nr),
        "count_error_relative": abs(npred - nr) / nr if nr else None,
        "undefined_reasons": {} if nr else {"count_error_relative": "no-reference-instances"},
        "split_reference_any_overlap": split_any,
        "merge_prediction_any_overlap": merge_any,
        "scores": scores,
    }
    if check:
        check()
    return output


def compare_labels_dense_legacy(
    reference, prediction, *, semantics, iou_thresholds, working_bytes, check=None
):
    """Reproduce the historical v1 solver within its original scan, pair and report limits."""
    if semantics == "foreground-region":
        return compare_labels(
            reference,
            prediction,
            semantics=semantics,
            iou_thresholds=iou_thresholds,
            working_bytes=working_bytes,
            check=check,
        )
    validate_settings(semantics, iou_thresholds)
    integer(working_bytes, "agreement working_bytes", 1024**2, MAX_WORKING_BYTES)
    if check:
        check()
    reference, prediction = _labels(reference, working_bytes), _labels(prediction, working_bytes)
    if reference.shape != prediction.shape:
        raise ValueError("Reference and prediction YX shapes differ")
    if estimated_working_bytes(reference.size, thresholds=len(iou_thresholds)) > working_bytes:
        raise ValueError("Agreement scan exceeds the working-memory budget")
    reference_ids, ref = np.unique(reference, return_inverse=True)
    if check:
        check()
    prediction_ids, pred = np.unique(prediction, return_inverse=True)
    nr, npred = int(np.count_nonzero(reference_ids)), int(np.count_nonzero(prediction_ids))
    # Derive both dimensions from verified pixels, never from a saved report's counts.
    if estimated_working_bytes(reference.size, nr, npred, len(iou_thresholds)) > working_bytes:
        raise ValueError("Legacy dense replay exceeds aggregate working-memory budget")
    if check:
        check()
    intersections = np.bincount(
        ref.ravel() * len(prediction_ids) + pred.ravel(),
        minlength=len(reference_ids) * len(prediction_ids),
    ).reshape(len(reference_ids), len(prediction_ids))
    ref_areas, pred_areas = intersections.sum(axis=1), intersections.sum(axis=0)
    keep_r, keep_p = reference_ids != 0, prediction_ids != 0
    overlaps = intersections[np.ix_(keep_r, keep_p)]
    ref_ids, pred_ids = reference_ids[keep_r], prediction_ids[keep_p]
    unions = ref_areas[keep_r, None] + pred_areas[None, keep_p] - overlaps
    iou = np.divide(
        overlaps, unions, out=np.zeros_like(overlaps, dtype=np.float64), where=unions > 0
    )
    ref_fg, pred_fg = reference > 0, prediction > 0
    inter_fg = int(np.count_nonzero(ref_fg & pred_fg))
    ref_px, pred_px = int(ref_fg.sum()), int(pred_fg.sum())
    union_px = ref_px + pred_px - inter_fg
    reasons = (
        {}
        if union_px
        else {"iou": "empty-foreground-union", "dice": "empty-foreground-union"}
    )
    scores = []
    for threshold in iou_thresholds:
        if check:
            check()
        eligible = iou >= threshold
        weight = eligible * (min(nr, npred) + 1 + iou)
        rows, cols = linear_sum_assignment(weight, maximize=True)
        acc = eligible[rows, cols]
        matched = [
            (int(r), int(c), int(overlaps[r, c]), int(unions[r, c]), float(iou[r, c]))
            for r, c in zip(rows[acc], cols[acc], strict=True)
        ]
        scores.append(_build_score(threshold, nr, npred, ref_ids, pred_ids, matched))
    if check:
        check()
    return {
        "schema": SCHEMA,
        "semantics": semantics,
        "region": {
            "reference_pixels": ref_px,
            "prediction_pixels": pred_px,
            "intersection_pixels": inter_fg,
            "union_pixels": union_px,
            "iou": inter_fg / union_px if union_px else None,
            "dice": 2 * inter_fg / (ref_px + pred_px) if union_px else None,
            "undefined_reasons": reasons,
        },
        "instances": {
            "reference_count": nr,
            "prediction_count": npred,
            "count_error_signed": npred - nr,
            "count_error_absolute": abs(npred - nr),
            "count_error_relative": abs(npred - nr) / nr if nr else None,
            "undefined_reasons": {} if nr else {"count_error_relative": "no-reference-instances"},
            "split_reference_any_overlap": int(((overlaps > 0).sum(axis=1) > 1).sum()),
            "merge_prediction_any_overlap": int(((overlaps > 0).sum(axis=0) > 1).sum()),
            "scores": scores,
        },
    }
