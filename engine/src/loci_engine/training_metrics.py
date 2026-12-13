"""Bounded sparse per-field segmentation metrics for full-resolution training.

Computes aggregate instance-matching and foreground agreement metrics on aligned
nonempty YX ``uint32`` label arrays without allocating dense ``N x M`` overlap
matrices or tables sized by maximum label ID.

Semantics match ``loci_engine.annotation_evaluation`` and
``docs/ANNOTATION_EVALUATION.md``:

- Zero is background; every unique positive ``uint32`` value (up to ``2**32 - 1``)
  is one instance, including disconnected pixels sharing that ID.
- Inputs are never mutated.
- Foreground IoU compares ``reference > 0`` against ``prediction > 0``.
- ``splits`` counts reference instances overlapping more than one prediction
  instance (>= 1 shared pixel). ``merges`` counts prediction instances
  overlapping more than one reference instance (>= 1 shared pixel).
- Instance matching maximizes eligible cardinality first at inclusive thresholds
  ``IoU >= 0.50`` and ``IoU >= 0.75`` using exact ``int64`` comparisons
  (``3 * inter >= ref_area + pred_area`` and ``7 * inter >= 3 * (ref_area + pred_area)``).
- When both masks contain no foreground pixels, ``foreground_iou``, ``f1_50``,
  ``f1_75``, ``object_jaccard_50``, and ``object_jaccard_75`` are ``None``.

Memory bounds
-------------
Input grids are bounded to ``MAX_PIXELS = 64 * 1024**2`` pixels and at most
``MAX_INSTANCES = 1_000_000`` unique positive instances per mask. Scanning runs
in chunks of at most ``DEFAULT_CHUNK_PIXELS`` pixels (scaled down if
``working_bytes`` is smaller), reserving ``BYTES_PER_CHUNK_PIXEL`` bytes per
chunk pixel plus ``BASE_OVERHEAD_BYTES``. Sparse object-area and pairwise-overlap
accumulators track their retained and merge-peak bytes against ``working_bytes``
before every merge and post-scan pass, failing closed with ``ValueError`` if the
budget would be exceeded.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator

import numpy as np

from .quantitative import MAX_WORKING_BYTES, integer

MAX_PIXELS = 64 * 1024**2
MAX_INSTANCES = 1_000_000
MIN_WORKING_BYTES = 1024**2
DEFAULT_WORKING_BYTES = 1024**3
DEFAULT_CHUNK_PIXELS = 512 * 1024

BASE_OVERHEAD_BYTES = 65_536
BYTES_PER_CHUNK_PIXEL = 48
INSTANCE_ENTRY_BYTES = 12  # uint32 key (4) + int64 area (8)
PAIR_ENTRY_BYTES = 16  # uint64 packed key (8) + int64 overlap (8)
POST_SCAN_INSTANCE_BYTES = 68  # retained areas + overlap/50/75 degree tables + e50 edges
POST_SCAN_EDGE_BYTES = 48  # per-block unpack, searchsorted indices, area sums, masks

_UINT32_MASK = np.uint64(0xFFFFFFFF)
_SHIFT_32 = np.uint64(32)


def _check_cancel(check: Callable[[], None] | None) -> None:
    if check is not None:
        check()


def _validate_labels(value: object, name: str) -> np.ndarray:
    if (
        not isinstance(value, np.ndarray)
        or np.ma.isMaskedArray(value)
        or value.ndim != 2
        or value.shape[0] < 1
        or value.shape[1] < 1
    ):
        raise ValueError(f"{name} must be a nonempty unmasked 2D YX numpy array")
    if value.dtype != np.uint32:
        raise ValueError(f"{name} must have exact uint32 dtype")
    return value


def _iter_chunks(
    reference: np.ndarray,
    prediction: np.ndarray,
    chunk_pixels: int,
) -> Iterator[tuple[np.ndarray, np.ndarray]]:
    height, width = reference.shape
    if width <= chunk_pixels:
        rows_per_chunk = max(1, chunk_pixels // width)
        for y0 in range(0, height, rows_per_chunk):
            y1 = min(height, y0 + rows_per_chunk)
            yield reference[y0:y1].ravel(), prediction[y0:y1].ravel()
    else:
        for y in range(height):
            for x0 in range(0, width, chunk_pixels):
                x1 = min(width, x0 + chunk_pixels)
                yield reference[y, x0:x1], prediction[y, x0:x1]


def _unique_counts_sorted(values: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Return strictly increasing unique values and int64 counts for a 1D array.

    Takes ownership of ``values`` (may sort in-place if writable).
    """
    n = values.size
    if n == 0:
        return values[:0], np.empty(0, dtype=np.int64)
    if n == 1:
        return values.copy(), np.ones(1, dtype=np.int64)

    diff = np.empty(n, dtype=np.bool_)
    diff[0] = True
    np.not_equal(values[1:], values[:-1], out=diff[1:])
    n_runs = int(np.count_nonzero(diff))
    if n_runs == 1:
        return values[:1].copy(), np.array([n], dtype=np.int64)

    if n_runs * 2 <= n:
        starts = np.flatnonzero(diff)
        run_vals = values[starts]
        run_counts = np.diff(starts, append=n).astype(np.int64, copy=False)
        del diff, starts
        order = np.argsort(run_vals, kind="quicksort")
        run_vals = run_vals[order]
        run_counts = run_counts[order]
        del order
        m = run_vals.size
        u_diff = np.empty(m, dtype=np.bool_)
        u_diff[0] = True
        np.not_equal(run_vals[1:], run_vals[:-1], out=u_diff[1:])
        u_starts = np.flatnonzero(u_diff)
        if u_starts.size == m:
            return run_vals, run_counts
        return run_vals[u_starts], np.add.reduceat(run_counts, u_starts)

    del diff
    if not values.flags.writeable:
        values = values.copy()
    values.sort(kind="quicksort")
    diff = np.empty(n, dtype=np.bool_)
    diff[0] = True
    np.not_equal(values[1:], values[:-1], out=diff[1:])
    starts = np.flatnonzero(diff)
    return values[starts], np.diff(starts, append=n).astype(np.int64, copy=False)


def _merge_peak_bytes(size_a: int, size_b: int, entry_bytes: int) -> int:
    small = min(size_a, size_b)
    return (size_a + size_b) * (entry_bytes + 1) + small * 16


def _merge_sorted(
    keys_a: np.ndarray,
    counts_a: np.ndarray,
    keys_b: np.ndarray,
    counts_b: np.ndarray,
) -> tuple[np.ndarray, np.ndarray]:
    if keys_a.size == 0:
        return keys_b, counts_b
    if keys_b.size == 0:
        return keys_a, counts_a
    if keys_a.size < keys_b.size:
        keys_a, counts_a, keys_b, counts_b = keys_b, counts_b, keys_a, counts_a

    pos = np.searchsorted(keys_a, keys_b)
    in_bounds = pos < keys_a.size
    exists = np.zeros(keys_b.size, dtype=np.bool_)
    exists[in_bounds] = keys_a[pos[in_bounds]] == keys_b[in_bounds]
    if np.any(exists):
        counts_a[pos[exists]] += counts_b[exists]
    if np.all(exists):
        return keys_a, counts_a

    missing = ~exists
    new_keys = keys_b[missing]
    new_counts = counts_b[missing]
    insert_pos = pos[missing]
    merged_len = keys_a.size + new_keys.size
    dst = insert_pos + np.arange(new_keys.size, dtype=np.intp)
    is_new = np.zeros(merged_len, dtype=np.bool_)
    is_new[dst] = True
    merged_keys = np.empty(merged_len, dtype=keys_a.dtype)
    merged_counts = np.empty(merged_len, dtype=np.int64)
    merged_keys[is_new] = new_keys
    merged_keys[~is_new] = keys_a
    merged_counts[is_new] = new_counts
    merged_counts[~is_new] = counts_a
    return merged_keys, merged_counts


class _SparseCounter:
    """Logarithmic merge-stack of sorted ``(keys, counts)`` arrays with budget checks."""

    def __init__(
        self,
        key_dtype: np.dtype,
        entry_bytes: int,
        *,
        max_unique: int | None = None,
    ) -> None:
        self._key_dtype = key_dtype
        self._entry_bytes = entry_bytes
        self._max_unique = max_unique
        self._runs: list[tuple[np.ndarray, np.ndarray]] = []
        self.live_bytes = 0

    def _check_max_unique(self, count: int) -> None:
        if self._max_unique is not None and count > self._max_unique:
            raise ValueError(f"Instance count exceeds maximum supported limit ({self._max_unique})")

    def add(
        self,
        keys: np.ndarray,
        counts: np.ndarray,
        budget_check: Callable[[int], None],
    ) -> None:
        size = int(keys.size)
        if size == 0:
            return
        self._check_max_unique(size)
        added_bytes = size * self._entry_bytes
        budget_check(added_bytes)
        self._runs.append((keys, counts))
        self.live_bytes += added_bytes

        while len(self._runs) >= 2 and self._runs[-2][0].size <= 2 * self._runs[-1][0].size:
            k2, c2 = self._runs[-1]
            k1, c1 = self._runs[-2]
            peak = _merge_peak_bytes(int(k1.size), int(k2.size), self._entry_bytes)
            budget_check(peak)
            self._runs.pop()
            self._runs.pop()
            old_bytes = (int(k1.size) + int(k2.size)) * self._entry_bytes
            mk, mc = _merge_sorted(k1, c1, k2, c2)
            self._check_max_unique(int(mk.size))
            self._runs.append((mk, mc))
            self.live_bytes += int(mk.size) * self._entry_bytes - old_bytes

    def finish(
        self,
        budget_check: Callable[[int], None],
        check: Callable[[], None] | None,
    ) -> tuple[np.ndarray, np.ndarray]:
        if not self._runs:
            return np.empty(0, dtype=self._key_dtype), np.empty(0, dtype=np.int64)
        while len(self._runs) > 1:
            _check_cancel(check)
            k2, c2 = self._runs[-1]
            k1, c1 = self._runs[-2]
            peak = _merge_peak_bytes(int(k1.size), int(k2.size), self._entry_bytes)
            budget_check(peak)
            self._runs.pop()
            self._runs.pop()
            old_bytes = (int(k1.size) + int(k2.size)) * self._entry_bytes
            mk, mc = _merge_sorted(k1, c1, k2, c2)
            self._check_max_unique(int(mk.size))
            self._runs.append((mk, mc))
            self.live_bytes += int(mk.size) * self._entry_bytes - old_bytes
        keys, counts = self._runs[0]
        self._check_max_unique(int(keys.size))
        return keys, counts


def _count_matches_50(
    e50_r: np.ndarray,
    e50_p: np.ndarray,
    nr: int,
    npred: int,
) -> int:
    edge_count = int(e50_r.size)
    if edge_count == 0:
        return 0
    deg_r = np.bincount(e50_r, minlength=nr)
    deg_p = np.bincount(e50_p, minlength=npred)
    # For disjoint pixel partitions at inclusive IoU >= 0.50, every connected
    # component is K_{1,1}, K_{1,2} (exact 50/50 split), or K_{2,1} (exact 50/50
    # merge), each contributing exactly 1 to the maximum matching cardinality.
    if (
        int(deg_r.max()) <= 2
        and int(deg_p.max()) <= 2
        and not bool(np.any((deg_r[e50_r] > 1) & (deg_p[e50_p] > 1)))
    ):
        return int(np.count_nonzero(deg_r)) + int(np.count_nonzero(deg_p)) - edge_count

    # Defensive exact fallback (mathematically unreachable for disjoint label grids).
    from scipy.sparse import csr_array
    from scipy.sparse.csgraph import maximum_bipartite_matching

    graph = csr_array(
        (np.ones(edge_count, dtype=np.int8), (e50_r, e50_p)),
        shape=(nr, npred),
    )
    matching = maximum_bipartite_matching(graph, perm_type="column")
    return int(np.count_nonzero(matching >= 0))


def field_scores(
    reference: np.ndarray,
    prediction: np.ndarray,
    *,
    working_bytes: int = DEFAULT_WORKING_BYTES,
    check: Callable[[], None] | None = None,
) -> dict[str, int | float | None]:
    """Compute bounded per-field instance and foreground scores on aligned YX uint32 grids."""
    integer(working_bytes, "training_metrics working_bytes", MIN_WORKING_BYTES, MAX_WORKING_BYTES)
    if check is not None and not callable(check):
        raise ValueError("check must be callable or None")
    _check_cancel(check)

    ref_arr = _validate_labels(reference, "reference")
    pred_arr = _validate_labels(prediction, "prediction")
    if ref_arr.shape != pred_arr.shape:
        raise ValueError("Reference and prediction YX shapes differ")

    total_pixels = int(ref_arr.size)
    if total_pixels > MAX_PIXELS:
        raise ValueError(f"Input label grid exceeds maximum supported limit ({MAX_PIXELS} pixels)")

    max_chunk_by_budget = (working_bytes - BASE_OVERHEAD_BYTES) // (2 * BYTES_PER_CHUNK_PIXEL)
    if max_chunk_by_budget < 1:
        raise ValueError("Training metrics scan exceeds the working-memory budget")
    chunk_pixels = min(total_pixels, DEFAULT_CHUNK_PIXELS, max_chunk_by_budget)
    chunk_budget_bytes = chunk_pixels * BYTES_PER_CHUNK_PIXEL

    ref_counter = _SparseCounter(
        np.dtype(np.uint32), INSTANCE_ENTRY_BYTES, max_unique=MAX_INSTANCES
    )
    pred_counter = _SparseCounter(
        np.dtype(np.uint32), INSTANCE_ENTRY_BYTES, max_unique=MAX_INSTANCES
    )
    pair_counter = _SparseCounter(np.dtype(np.uint64), PAIR_ENTRY_BYTES)

    def check_scan_budget(extra_bytes: int) -> None:
        used = (
            BASE_OVERHEAD_BYTES
            + chunk_budget_bytes
            + ref_counter.live_bytes
            + pred_counter.live_bytes
            + pair_counter.live_bytes
            + extra_bytes
        )
        if used > working_bytes:
            raise ValueError("Training metrics exceed the working-memory budget")

    ref_pixels = 0
    pred_pixels = 0
    fg_intersection = 0

    for ref_chunk, pred_chunk in _iter_chunks(ref_arr, pred_arr, chunk_pixels):
        _check_cancel(check)
        r_nz = ref_chunk != 0
        p_nz = pred_chunk != 0
        r_count = int(np.count_nonzero(r_nz))
        p_count = int(np.count_nonzero(p_nz))
        ref_pixels += r_count
        pred_pixels += p_count

        if r_count:
            rk, rcnt = _unique_counts_sorted(ref_chunk[r_nz])
            ref_counter.add(rk, rcnt, check_scan_budget)
            del rk, rcnt
        if p_count:
            pk, pcnt = _unique_counts_sorted(pred_chunk[p_nz])
            pred_counter.add(pk, pcnt, check_scan_budget)
            del pk, pcnt

        if r_count and p_count:
            both = r_nz & p_nz
            both_count = int(np.count_nonzero(both))
            if both_count:
                fg_intersection += both_count
                keys = ref_chunk[both].astype(np.uint64)
                keys <<= _SHIFT_32
                keys |= pred_chunk[both]
                pair_k, pair_c = _unique_counts_sorted(keys)
                del keys
                pair_counter.add(pair_k, pair_c, check_scan_budget)
                del pair_k, pair_c
            del both
        del r_nz, p_nz

    _check_cancel(check)

    def check_finish_budget(extra_bytes: int) -> None:
        used = (
            BASE_OVERHEAD_BYTES
            + ref_counter.live_bytes
            + pred_counter.live_bytes
            + pair_counter.live_bytes
            + extra_bytes
        )
        if used > working_bytes:
            raise ValueError("Training metrics exceed the working-memory budget")

    ref_ids, ref_areas = ref_counter.finish(check_finish_budget, check)
    pred_ids, pred_areas = pred_counter.finish(check_finish_budget, check)
    pair_keys, pair_counts = pair_counter.finish(check_finish_budget, check)

    reference_count = int(ref_ids.size)
    prediction_count = int(pred_ids.size)
    count_delta = prediction_count - reference_count
    fg_union = ref_pixels + pred_pixels - fg_intersection
    foreground_iou: float | None = fg_intersection / fg_union if fg_union else None

    total_objects = reference_count + prediction_count
    num_pairs = int(pair_keys.size)
    if num_pairs == 0:
        _check_cancel(check)
        empty_score = 0.0 if total_objects else None
        return {
            "reference_count": reference_count,
            "prediction_count": prediction_count,
            "count_delta": count_delta,
            "foreground_iou": foreground_iou,
            "splits": 0,
            "merges": 0,
            "matches50": 0,
            "matches75": 0,
            "f1_50": empty_score,
            "f1_75": empty_score,
            "object_jaccard_50": empty_score,
            "object_jaccard_75": empty_score,
        }

    retained_post_bytes = (
        BASE_OVERHEAD_BYTES
        + num_pairs * PAIR_ENTRY_BYTES
        + total_objects * POST_SCAN_INSTANCE_BYTES
    )
    if retained_post_bytes >= working_bytes:
        raise ValueError("Training metrics exceed the working-memory budget")
    max_edge_block = (working_bytes - retained_post_bytes) // POST_SCAN_EDGE_BYTES
    if max_edge_block < 1:
        raise ValueError("Training metrics exceed the working-memory budget")
    edge_block = min(num_pairs, DEFAULT_CHUNK_PIXELS, max_edge_block)

    ref_overlap_deg = np.zeros(reference_count, dtype=np.int64)
    pred_overlap_deg = np.zeros(prediction_count, dtype=np.int64)
    deg75_r = np.zeros(reference_count, dtype=np.int64)
    deg75_p = np.zeros(prediction_count, dtype=np.int64)
    e50_r_parts: list[np.ndarray] = []
    e50_p_parts: list[np.ndarray] = []
    matches75 = 0

    for start in range(0, num_pairs, edge_block):
        _check_cancel(check)
        end = min(num_pairs, start + edge_block)
        block_keys = pair_keys[start:end]
        block_inter = pair_counts[start:end]

        block_ref_ids = (block_keys >> _SHIFT_32).astype(np.uint32)
        block_pred_ids = (block_keys & _UINT32_MASK).astype(np.uint32)
        ri = np.searchsorted(ref_ids, block_ref_ids)
        pi = np.searchsorted(pred_ids, block_pred_ids)

        ref_overlap_deg += np.bincount(ri, minlength=reference_count)
        pred_overlap_deg += np.bincount(pi, minlength=prediction_count)

        area_sum = ref_areas[ri] + pred_areas[pi]
        # Exact integer inequalities (no floating-point division or rounding):
        #   inter / (area_sum - inter) >= 1/2  <=>  3 * inter >= area_sum
        #   inter / (area_sum - inter) >= 3/4  <=>  7 * inter >= 3 * area_sum
        eligible50 = (3 * block_inter) >= area_sum
        if np.any(eligible50):
            r50_block = ri[eligible50].astype(np.int32, copy=False)
            p50_block = pi[eligible50].astype(np.int32, copy=False)
            e50_r_parts.append(r50_block)
            e50_p_parts.append(p50_block)

            eligible75 = (7 * block_inter[eligible50]) >= (3 * area_sum[eligible50])
            count75 = int(np.count_nonzero(eligible75))
            if count75:
                matches75 += count75
                deg75_r += np.bincount(r50_block[eligible75], minlength=reference_count)
                deg75_p += np.bincount(p50_block[eligible75], minlength=prediction_count)

    _check_cancel(check)
    splits = int(np.count_nonzero(ref_overlap_deg > 1))
    merges = int(np.count_nonzero(pred_overlap_deg > 1))

    if int(deg75_r.max(initial=0)) > 1 or int(deg75_p.max(initial=0)) > 1:
        raise RuntimeError("Invariant violation: IoU >= 0.75 edge degree exceeded 1")

    if e50_r_parts:
        e50_r = e50_r_parts[0] if len(e50_r_parts) == 1 else np.concatenate(e50_r_parts)
        e50_p = e50_p_parts[0] if len(e50_p_parts) == 1 else np.concatenate(e50_p_parts)
        matches50 = _count_matches_50(e50_r, e50_p, reference_count, prediction_count)
    else:
        matches50 = 0

    _check_cancel(check)
    return {
        "reference_count": reference_count,
        "prediction_count": prediction_count,
        "count_delta": count_delta,
        "foreground_iou": foreground_iou,
        "splits": splits,
        "merges": merges,
        "matches50": matches50,
        "matches75": matches75,
        "f1_50": (2 * matches50) / total_objects,
        "f1_75": (2 * matches75) / total_objects,
        "object_jaccard_50": matches50 / (total_objects - matches50),
        "object_jaccard_75": matches75 / (total_objects - matches75),
    }
