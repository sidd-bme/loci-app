"""Bounded time-series registration and detection tracking.

This module deliberately implements only translation drift correction and
one-to-one detection association.  It keeps raw arrays untouched, makes array
axes and world geometry explicit, and records uncertainty rather than turning
weak image evidence or a branching association into a biological claim.
"""

from __future__ import annotations

import math
from collections.abc import Collection, Sequence
from dataclasses import dataclass, field, replace
from typing import Literal

import numpy as np
from scipy import ndimage as ndi
from scipy.optimize import linear_sum_assignment
from skimage.registration import phase_cross_correlation

from .quantitative import DEFAULT_WORKING_BYTES, Geometry, finite_number, validate_array

_MAX_DETECTIONS = 100_000
_ARRAY_AXES = {2: "YX", 3: "ZYX"}


@dataclass(frozen=True)
class RegistrationResult:
    """A moving-to-reference translation; index shifts follow the array's axes."""

    axes: str
    reference_shape: tuple[int, ...]
    moving_to_reference_shift_index: tuple[float, ...]
    moving_to_reference_shift_world: tuple[float, float, float]
    phase_error: float
    phase_difference: float
    normalized_correlation: float
    overlap_fraction: float
    boundary_mode: Literal["constant"]
    boundary_value: float
    interpolation: Literal["linear", "nearest"]
    confidence: Literal["accepted", "low"]
    reason: str | None = None


@dataclass(frozen=True)
class ResampledImage:
    """A derived image on the reference grid; raw source data is never retained here."""

    values: np.ndarray
    geometry: Geometry
    source_basis: Literal["moving_raw"] = "moving_raw"
    measurement_basis: Literal["registered_derived"] = "registered_derived"


def _validate_registration_inputs(
    reference: np.ndarray, moving: np.ndarray, geometry: Geometry, working_bytes: int
) -> tuple[np.ndarray, np.ndarray]:
    ref = validate_array(
        reference, geometry=geometry, working_bytes=working_bytes, bytes_per_voxel=32
    )
    mov = validate_array(moving, geometry=geometry, working_bytes=working_bytes, bytes_per_voxel=32)
    if ref.shape != mov.shape:
        raise ValueError("Reference and moving arrays must have the same declared grid")
    if _ARRAY_AXES[ref.ndim] != geometry.axes:
        raise ValueError("Registration requires a YX or ZYX geometry matching the array")
    if np.ptp(ref) == 0 or np.ptp(mov) == 0:
        raise ValueError("Constant images cannot support a confident translation registration")
    if ref.size * 128 > working_bytes:
        raise ValueError(
            "Registration exceeds the operation working-memory budget; choose a smaller crop"
        )
    return ref, mov


def _phase_peak_ambiguous(reference: np.ndarray, moving: np.ndarray) -> bool:
    """Detect tied phase-correlation maxima away from the selected peak.

    This is intentionally a conservative guard against periodic/repeated
    structure.  It is not a substitute for domain validation.
    """
    product = np.fft.fftn(reference) * np.conj(np.fft.fftn(moving))
    magnitude = np.abs(product)
    normalized = np.divide(product, magnitude, out=np.zeros_like(product), where=magnitude > 1e-12)
    peaks = np.abs(np.fft.ifftn(normalized))
    best = np.unravel_index(int(np.argmax(peaks)), peaks.shape)
    peak = float(peaks[best])
    if not math.isfinite(peak) or peak <= 0:
        return True
    # Examine only the strongest candidates.  Avoid a Python loop over every
    # voxel, which would defeat the module's bounded-memory intent on volumes.
    flat = peaks.ravel()
    strongest = np.argpartition(flat, -min(128, flat.size))[-min(128, flat.size) :]
    for flat_index in strongest:
        index = np.unravel_index(int(flat_index), peaks.shape)
        local = all(
            min((i - b) % n, (b - i) % n) <= 1
            for i, b, n in zip(index, best, peaks.shape, strict=True)
        )
        if not local and float(peaks[index]) >= 0.995 * peak:
            return True
    return False


def estimate_translation(
    reference: np.ndarray,
    moving: np.ndarray,
    geometry: Geometry,
    *,
    upsample_factor: int = 20,
    working_bytes: int = DEFAULT_WORKING_BYTES,
    min_normalized_correlation: float = 0.25,
) -> RegistrationResult:
    """Estimate the array-axis shift that resamples ``moving`` onto ``reference``.

    ``phase_cross_correlation`` returns the shift to apply to moving data.  The
    matching world displacement is derived through the declared affine, so YX
    and ZYX ordering is never confused with XYZ world coordinates.
    """
    if (
        not isinstance(upsample_factor, int)
        or isinstance(upsample_factor, bool)
        or not 1 <= upsample_factor <= 200
    ):
        raise ValueError("upsample_factor must be an integer from 1 to 200")
    threshold = finite_number(min_normalized_correlation, "min_normalized_correlation", -1.0, 1.0)
    ref, mov = _validate_registration_inputs(reference, moving, geometry, working_bytes)
    if _phase_peak_ambiguous(ref, mov):
        raise ValueError(
            "Registration has ambiguous phase-correlation peaks; choose a distinctive ROI"
        )
    shift, phase_error, phase_difference = phase_cross_correlation(
        ref, mov, upsample_factor=upsample_factor
    )
    shift = np.asarray(shift, dtype=np.float64)
    if not np.isfinite(shift).all() or not math.isfinite(float(phase_error)):
        raise ValueError("Registration did not produce a finite transform")
    valid = (
        ndi.shift(np.ones(ref.shape, dtype=np.float32), shift, order=0, mode="constant", cval=0)
        > 0.5
    )
    overlap = float(valid.mean())
    aligned = ndi.shift(
        mov.astype(np.float64, copy=False), shift, order=1, mode="constant", cval=0.0
    )
    if valid.sum() < 4 or np.ptp(ref[valid]) == 0 or np.ptp(aligned[valid]) == 0:
        raise ValueError("Registration overlap has insufficient varying signal")
    correlation = float(np.corrcoef(ref[valid].ravel(), aligned[valid].ravel())[0, 1])
    if not math.isfinite(correlation) or correlation < threshold:
        raise ValueError("Registration is low confidence; select a distinctive, overlapping ROI")
    # Geometry maps XYZ index offsets to world.  Arrays are YX/ZYX.
    index_xyz = shift[::-1]
    world = np.zeros(3, dtype=np.float64)
    world[:] = np.asarray(geometry.affine, dtype=np.float64)[:3, : len(index_xyz)] @ index_xyz
    return RegistrationResult(
        axes=geometry.axes,
        reference_shape=tuple(int(length) for length in ref.shape),
        moving_to_reference_shift_index=tuple(float(value) for value in shift),
        moving_to_reference_shift_world=tuple(float(value) for value in world),
        phase_error=float(phase_error),
        phase_difference=float(phase_difference),
        normalized_correlation=correlation,
        overlap_fraction=overlap,
        boundary_mode="constant",
        boundary_value=0.0,
        interpolation="linear",
        confidence="accepted",
    )


def resample_registered(
    moving: np.ndarray,
    reference_geometry: Geometry,
    registration: RegistrationResult,
    *,
    labels: bool = False,
    working_bytes: int = DEFAULT_WORKING_BYTES,
) -> ResampledImage:
    """Create a derived registered image with declared linear/nearest sampling."""
    if registration.confidence != "accepted":
        raise ValueError("Only an accepted registration can be resampled")
    values = validate_array(
        moving,
        geometry=reference_geometry,
        labels=labels,
        working_bytes=working_bytes,
        bytes_per_voxel=32,
    )
    if registration.axes != reference_geometry.axes or values.shape != registration.reference_shape:
        raise ValueError("Registration axes do not match the requested resampling grid")
    order = 0 if labels else 1
    result = ndi.shift(
        values if labels else values.astype(np.float64, copy=False),
        registration.moving_to_reference_shift_index,
        order=order,
        mode="constant",
        cval=0,
        prefilter=False,
    )
    if labels:
        result = result.astype(values.dtype, copy=False)
        source_ids = np.unique(values)
        if not np.isin(np.unique(result), source_ids).all():
            raise RuntimeError("Nearest-neighbour label resampling generated an unexpected label")
    else:
        result = result.astype(np.float64, copy=False)
    return ResampledImage(result, reference_geometry)


@dataclass(frozen=True)
class Detection:
    label: str
    centroid_world_xyz: tuple[float, float, float]
    measure: float | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.label, str) or not self.label:
            raise ValueError("Detection label must be a nonempty string")
        if len(self.centroid_world_xyz) != 3 or not all(
            math.isfinite(float(v)) for v in self.centroid_world_xyz
        ):
            raise ValueError(
                "Detection centroid_world_xyz must contain three finite world coordinates"
            )
        if self.measure is not None and not math.isfinite(float(self.measure)):
            raise ValueError("Detection measure must be finite when supplied")


@dataclass(frozen=True)
class TimeFrame:
    frame_id: str
    time_s: float
    detections: tuple[Detection, ...]

    def __post_init__(self) -> None:
        if (
            not isinstance(self.frame_id, str)
            or not self.frame_id
            or not math.isfinite(float(self.time_s))
        ):
            raise ValueError("Frames require a nonempty frame_id and finite time_s")
        if len(self.detections) > _MAX_DETECTIONS or len({d.label for d in self.detections}) != len(
            self.detections
        ):
            raise ValueError(
                "Frame detection labels must be unique and within the configured bound"
            )


@dataclass(frozen=True)
class TrackEdge:
    source_frame_id: str
    source_label: str
    target_frame_id: str
    target_label: str
    cost: float
    gap: int
    identity_uncertain: bool
    provenance: Literal["automatic", "manual"] = "automatic"


@dataclass(frozen=True)
class TrackingHypothesis:
    kind: Literal["ambiguous", "split_or_merge"]
    frame_id: str
    label: str
    candidate_frame_id: str
    candidate_labels: tuple[str, ...]
    reason: str


@dataclass(frozen=True)
class TrackingGraph:
    frames: tuple[TimeFrame, ...]
    edges: tuple[TrackEdge, ...]
    hypotheses: tuple[TrackingHypothesis, ...] = ()


def _checked_frames(frames: Sequence[TimeFrame]) -> tuple[TimeFrame, ...]:
    ordered = tuple(frames)
    if not ordered or len({f.frame_id for f in ordered}) != len(ordered):
        raise ValueError("Tracking requires uniquely identified frames")
    if any(
        later.time_s <= earlier.time_s for earlier, later in zip(ordered, ordered[1:], strict=False)
    ):
        raise ValueError("Frame time_s values must be strictly increasing")
    return ordered


class TrackingPairLimit(ValueError):
    """A particular assignment order exceeded the bounded pair matrix."""


class _Crossings:
    """Track only direct, feasible swaps. Pooling is for unversioned replay only."""

    def __init__(self, *, pooled: bool):
        self._pool: set[int] | None = set() if pooled else None
        self._partners: dict[int, list[int]] = {}

    def add(self, i: int, j: int) -> None:
        if self._pool is not None:
            self._pool.add(i)
            self._pool.add(j)
        else:
            self._partners.setdefault(i, []).append(j)
            self._partners.setdefault(j, []).append(i)

    def partners(self, i: int) -> Collection[int]:
        if self._pool is not None:
            return self._pool if i in self._pool else ()
        return self._partners.get(i, ())


def _gap_hypotheses(
    kind: Literal["ambiguous", "split_or_merge"],
    frame_id: str,
    label: str,
    candidates: list[tuple[str, str]],
    reason: str,
    *,
    pooled_frame: str | None,
    swaps: Sequence[tuple[str, str]] = (),
) -> list[TrackingHypothesis]:
    if pooled_frame is not None:
        # 006f221e encoded other frames inline but appended bare crossing labels.
        labels = [lbl if fid == pooled_frame else f"{fid}:{lbl}" for fid, lbl in candidates]
        if kind == "ambiguous":
            labels.extend(lbl for _, lbl in swaps)
            labels = list(dict.fromkeys(labels))
        return [TrackingHypothesis(kind, frame_id, label, pooled_frame, tuple(labels), reason)]

    # Labels are local to a frame. Keep every candidate resolvable as a graph
    # node, including equally labelled observations in different gap frames.
    by_frame: dict[str, list[str]] = {}
    for fid, lbl in dict.fromkeys([*candidates, *swaps]):
        by_frame.setdefault(fid, []).append(lbl)
    return [
        TrackingHypothesis(kind, frame_id, label, fid, tuple(labels), reason)
        for fid, labels in by_frame.items()
    ]


def track_detections(
    frames: Sequence[TimeFrame],
    *,
    max_distance: float | None = None,
    max_gap_frames: int = 0,
    ambiguity_distance: float = 1e-9,
    distance_mode: Literal["fixed", "time-aware"] = "fixed",
    max_speed: float | None = None,
    max_gap_seconds: float | None = None,
    _replay: Literal["source-order", "pooled-crossings"] | None = None,
) -> TrackingGraph:
    """Associate explicit detection observations with bounded Hungarian assignment.

    Defaults to fixed-distance adjacent matching (``distance_mode="fixed"``,
    ``max_gap_frames=0``). Opt-in ``distance_mode="time-aware"`` scales the
    per-step distance gate by real elapsed seconds (``max_speed * dt``, optionally
    capped by ``max_distance`` and ``max_gap_seconds``). When ``max_gap_frames > 0``,
    adjacent links (``gap == 0``) are resolved first and remaining unmatched
    endpoints compete jointly across reachable gap frames so earlier tracks cannot
    greedily steal better adjacent or shorter-gap matches. Empty frames remain
    explicit observations of absence. No coordinates or measures are interpolated.
    The private replay selector is reserved for validating unversioned records.
    """
    ordered = _checked_frames(frames)
    if _replay not in (None, "source-order", "pooled-crossings"):
        raise ValueError("Unknown historical tracking method")
    source_order = _replay == "source-order"
    pooled = _replay == "pooled-crossings"
    if source_order and (distance_mode != "fixed" or max_gap_seconds is not None):
        raise ValueError("Source-order tracking predates elapsed-time gates")
    if distance_mode not in {"fixed", "time-aware"}:
        raise ValueError("distance_mode must be 'fixed' or 'time-aware'")
    limit: float | None = None
    speed_limit: float | None = None
    if distance_mode == "fixed":
        if max_distance is None:
            raise ValueError("Fixed-distance tracking requires max_distance")
        if max_speed is not None:
            raise ValueError("max_speed is valid only when distance_mode is 'time-aware'")
        limit = finite_number(max_distance, "max_distance", 0.0, 1e12)
    else:
        if max_speed is None:
            raise ValueError("Time-aware tracking requires max_speed in calibrated units/s")
        speed_limit = finite_number(max_speed, "max_speed", 0.0, 1e12)
        if max_distance is not None:
            limit = finite_number(max_distance, "max_distance", 0.0, 1e12)
    gap_seconds_limit: float | None = None
    if max_gap_seconds is not None:
        gap_seconds_limit = finite_number(max_gap_seconds, "max_gap_seconds", 0.0, 1e12)
        if gap_seconds_limit <= 0:
            raise ValueError("max_gap_seconds must be greater than zero")
    ambiguity = finite_number(ambiguity_distance, "ambiguity_distance", 0.0, 1e12)
    if (
        not isinstance(max_gap_frames, int)
        or isinstance(max_gap_frames, bool)
        or not 0 <= max_gap_frames <= 1000
    ):
        raise ValueError("max_gap_frames must be an integer from 0 to 1000")

    def pair_gate(dt: float) -> float | None:
        if dt <= 0:
            return None
        if gap_seconds_limit is not None and dt > gap_seconds_limit:
            return None
        if distance_mode == "fixed":
            return limit
        assert speed_limit is not None
        allowed = speed_limit * dt
        return min(allowed, limit) if limit is not None else allowed

    edges: list[TrackEdge] = []
    hypotheses: list[TrackingHypothesis] = []
    used_sources: set[tuple[str, str]] = set()
    used_targets: set[tuple[str, str]] = set()

    def match_frame_pair(
        source: TimeFrame,
        target: TimeFrame,
        source_available: Sequence[Detection],
        target_available: Sequence[Detection],
        gap: int,
    ) -> None:
        dt = float(target.time_s) - float(source.time_s)
        gate = pair_gate(dt)
        if gate is None:
            return
        if len(source_available) * len(target_available) > 1_000_000:
            raise TrackingPairLimit(
                "Tracking pair matrix exceeds its memory budget; subdivide the declared scope"
            )
        a = np.asarray([d.centroid_world_xyz for d in source_available], dtype=np.float64)
        b = np.asarray([d.centroid_world_xyz for d in target_available], dtype=np.float64)
        distances = np.linalg.norm(a[:, None, :] - b[None, :, :], axis=2)
        cost = np.where(distances <= gate, distances, (min(len(a), len(b)) + 1) * (gate + 1.0))
        rows, columns = linear_sum_assignment(cost)
        matched_pairs: list[tuple[int, int, float]] = []
        for row, column in zip(rows, columns, strict=True):
            distance = float(distances[row, column])
            if distance > gate:
                continue
            matched_pairs.append((row, column, distance))
        # Detect crossing ambiguity among matched pairs in this frame step.
        crossings = _Crossings(pooled=pooled)
        if not source_order:
            for idx_i, (r1, c1, d1) in enumerate(matched_pairs):
                for idx_j in range(idx_i + 1, len(matched_pairs)):
                    r2, c2, d2 = matched_pairs[idx_j]
                    alt1, alt2 = float(distances[r1, c2]), float(distances[r2, c1])
                    if (
                        alt1 <= gate
                        and alt2 <= gate
                        and (alt1 + alt2) <= (d1 + d2) + 2.0 * ambiguity
                    ):
                        crossings.add(idx_i, idx_j)
        for pair_idx, (row, column, distance) in enumerate(matched_pairs):
            src, dst = source_available[row], target_available[column]
            # The source-order writer applied the gate to assignments only.
            radius = distance + ambiguity if source_order else min(gate, distance + ambiguity)
            near_targets = tuple(
                target_available[i].label
                for i, value in enumerate(distances[row])
                if value <= radius
            )
            near_sources = tuple(
                source_available[i].label
                for i, value in enumerate(distances[:, column])
                if value <= radius
            )
            partners = crossings.partners(pair_idx)
            is_crossing = bool(partners)
            uncertain = len(near_targets) > 1 or len(near_sources) > 1 or is_crossing
            if uncertain:
                reason = (
                    "competing crossing candidates"
                    if is_crossing and len(near_targets) <= 1 and len(near_sources) <= 1
                    else "near-tied distance-gated candidates"
                )
                candidates = (
                    tuple(
                        sorted(
                            {
                                *near_targets,
                                *(target_available[matched_pairs[j][1]].label for j in partners),
                            }
                        )
                    )
                    if is_crossing
                    else near_targets
                )
                hypotheses.append(
                    TrackingHypothesis(
                        "ambiguous",
                        source.frame_id,
                        src.label,
                        target.frame_id,
                        candidates,
                        reason,
                    )
                )
            if len(near_targets) > 1:
                hypotheses.append(
                    TrackingHypothesis(
                        "split_or_merge",
                        source.frame_id,
                        src.label,
                        target.frame_id,
                        near_targets,
                        "one source has multiple plausible targets",
                    )
                )
            if len(near_sources) > 1:
                hypotheses.append(
                    TrackingHypothesis(
                        "split_or_merge",
                        target.frame_id,
                        dst.label,
                        source.frame_id,
                        near_sources,
                        "one target has multiple plausible sources",
                    )
                )
            edges.append(
                TrackEdge(
                    source.frame_id,
                    src.label,
                    target.frame_id,
                    dst.label,
                    distance,
                    gap,
                    uncertain,
                )
            )
            used_sources.add((source.frame_id, src.label))
            used_targets.add((target.frame_id, dst.label))

    if source_order:
        # ba169406 exhausted each source frame before advancing and kept
        # insertion order for both edges and hypotheses.
        for i, source in enumerate(ordered[:-1]):
            if not source.detections:
                continue
            for j in range(i + 1, min(len(ordered), i + max_gap_frames + 2)):
                target = ordered[j]
                if not target.detections:
                    continue
                available = [
                    d for d in source.detections if (source.frame_id, d.label) not in used_sources
                ]
                if not available:
                    break
                targets = [
                    d for d in target.detections if (target.frame_id, d.label) not in used_targets
                ]
                if targets:
                    match_frame_pair(source, target, available, targets, j - i - 1)
        return TrackingGraph(ordered, tuple(edges), tuple(hypotheses))

    # Stage 1: reserve all adjacent links before considering gaps.
    for source, target in zip(ordered, ordered[1:], strict=False):
        if source.detections and target.detections:
            match_frame_pair(source, target, source.detections, target.detections, 0)

    # Stage 2: resolve competing multi-frame gap candidates jointly (1 <= gap <= max_gap_frames).
    if max_gap_frames > 0:
        unmatched_sources: list[tuple[int, TimeFrame, Detection]] = [
            (f_idx, frame, det)
            for f_idx, frame in enumerate(ordered[:-1])
            for det in frame.detections
            if (frame.frame_id, det.label) not in used_sources
        ]
        unmatched_targets: list[tuple[int, TimeFrame, Detection]] = [
            (f_idx, frame, det)
            for f_idx, frame in enumerate(ordered[1:], start=1)
            for det in frame.detections
            if (frame.frame_id, det.label) not in used_targets
        ]
        if unmatched_sources and unmatched_targets:
            if len(unmatched_sources) * len(unmatched_targets) > 1_000_000:
                raise ValueError(
                    "Gap-closing pair matrix exceeds its memory budget; subdivide the scope"
                )
            n_src = len(unmatched_sources)
            n_dst = len(unmatched_targets)
            distances = np.full((n_src, n_dst), math.inf, dtype=np.float64)
            metric_costs = np.full((n_src, n_dst), math.inf, dtype=np.float64)
            eligible = np.zeros((n_src, n_dst), dtype=bool)
            dts = np.zeros((n_src, n_dst), dtype=np.float64)
            max_metric = 0.0
            for i, (si, sf, sd) in enumerate(unmatched_sources):
                sp = np.asarray(sd.centroid_world_xyz, dtype=np.float64)
                for j, (ti, tf, td) in enumerate(unmatched_targets):
                    gap = ti - si - 1
                    if not 1 <= gap <= max_gap_frames:
                        continue
                    dt = float(tf.time_s) - float(sf.time_s)
                    gate = pair_gate(dt)
                    if gate is None:
                        continue
                    dist = float(np.linalg.norm(sp - np.asarray(td.centroid_world_xyz)))
                    if dist > gate:
                        continue
                    metric = (dist / dt) if distance_mode == "time-aware" else dist
                    distances[i, j] = dist
                    metric_costs[i, j] = metric
                    dts[i, j] = dt
                    eligible[i, j] = True
                    if metric > max_metric:
                        max_metric = metric

            if eligible.any():
                sentinel = (min(n_src, n_dst) + 1) * (max_metric + 1.0)
                cost_matrix = np.where(eligible, metric_costs, sentinel)
                rows, cols = linear_sum_assignment(cost_matrix)
                matched_gaps: list[tuple[int, int, float, float]] = []
                for r, c in zip(rows, cols, strict=True):
                    if not eligible[r, c]:
                        continue
                    matched_gaps.append((r, c, float(distances[r, c]), float(metric_costs[r, c])))

                # Detect crossing ambiguity among matched gap links.
                gap_crossings = _Crossings(pooled=pooled)
                for idx_i, (r1, c1, _d1, m1) in enumerate(matched_gaps):
                    for idx_j in range(idx_i + 1, len(matched_gaps)):
                        r2, c2, _d2, m2 = matched_gaps[idx_j]
                        if eligible[r1, c2] and eligible[r2, c1]:
                            tol = (
                                ambiguity / max(dts[r1, c1], 1e-12)
                                + ambiguity / max(dts[r2, c2], 1e-12)
                                if distance_mode == "time-aware"
                                else 2.0 * ambiguity
                            )
                            if float(metric_costs[r1, c2] + metric_costs[r2, c1]) <= m1 + m2 + tol:
                                gap_crossings.add(idx_i, idx_j)

                for pair_idx, (r, c, dist, m_cost) in enumerate(matched_gaps):
                    si, sf, sd = unmatched_sources[r]
                    ti, tf, td = unmatched_targets[c]
                    dt = dts[r, c]
                    tol = (ambiguity / dt) if distance_mode == "time-aware" else ambiguity
                    competing_targets = [
                        (unmatched_targets[j][1].frame_id, unmatched_targets[j][2].label)
                        for j in range(n_dst)
                        if eligible[r, j] and metric_costs[r, j] <= m_cost + tol
                    ]
                    competing_sources = [
                        (unmatched_sources[i][1].frame_id, unmatched_sources[i][2].label)
                        for i in range(n_src)
                        if eligible[i, c] and metric_costs[i, c] <= m_cost + tol
                    ]
                    partners = gap_crossings.partners(pair_idx)
                    is_crossing = bool(partners)
                    uncertain = (
                        len(competing_targets) > 1 or len(competing_sources) > 1 or is_crossing
                    )
                    if uncertain:
                        swaps = []
                        for j in partners:
                            _, other_frame, other = unmatched_targets[matched_gaps[j][1]]
                            swaps.append((other_frame.frame_id, other.label))
                        reason = (
                            "competing crossing candidates across missing frames"
                            if is_crossing
                            else "competing gap candidates across missing frames"
                        )
                        hypotheses.extend(
                            _gap_hypotheses(
                                "ambiguous",
                                sf.frame_id,
                                sd.label,
                                competing_targets,
                                reason,
                                pooled_frame=tf.frame_id if pooled else None,
                                swaps=swaps,
                            )
                        )
                    if len(competing_targets) > 1:
                        hypotheses.extend(
                            _gap_hypotheses(
                                "split_or_merge",
                                sf.frame_id,
                                sd.label,
                                competing_targets,
                                "one source has multiple competing gap targets",
                                pooled_frame=tf.frame_id if pooled else None,
                            )
                        )
                    if len(competing_sources) > 1:
                        hypotheses.extend(
                            _gap_hypotheses(
                                "split_or_merge",
                                tf.frame_id,
                                td.label,
                                competing_sources,
                                "one target has multiple competing gap sources",
                                pooled_frame=sf.frame_id if pooled else None,
                            )
                        )
                    edges.append(
                        TrackEdge(
                            sf.frame_id,
                            sd.label,
                            tf.frame_id,
                            td.label,
                            dist,
                            ti - si - 1,
                            uncertain,
                        )
                    )
                    used_sources.add((sf.frame_id, sd.label))
                    used_targets.add((tf.frame_id, td.label))

    # Deterministic edge ordering by (source_frame_idx, target_frame_idx, source, target).
    frame_pos = {frame.frame_id: idx for idx, frame in enumerate(ordered)}
    edges.sort(
        key=lambda e: (
            frame_pos[e.source_frame_id],
            frame_pos[e.target_frame_id],
            e.source_label,
            e.target_label,
        )
    )
    return TrackingGraph(ordered, tuple(edges), tuple(hypotheses))


def _node_times(graph: TrackingGraph) -> dict[tuple[str, str], float]:
    return {
        (frame.frame_id, d.label): float(frame.time_s)
        for frame in graph.frames
        for d in frame.detections
    }


def validate_track_graph(graph: TrackingGraph) -> None:
    """Fail closed on missing nodes, non-forward edges, cycles, or branching links."""
    _checked_frames(graph.frames)
    times = _node_times(graph)
    frame_index = {frame.frame_id: index for index, frame in enumerate(graph.frames)}
    points = {
        (frame.frame_id, detection.label): detection.centroid_world_xyz
        for frame in graph.frames
        for detection in frame.detections
    }
    outgoing: set[tuple[str, str]] = set()
    incoming: set[tuple[str, str]] = set()
    adjacency: dict[tuple[str, str], list[tuple[str, str]]] = {}
    for edge in graph.edges:
        src, dst = (
            (edge.source_frame_id, edge.source_label),
            (edge.target_frame_id, edge.target_label),
        )
        if src not in times or dst not in times or not times[src] < times[dst]:
            raise ValueError("Track edges must connect declared detections in forward time")
        if src in outgoing or dst in incoming:
            raise ValueError("Automatic and manual tracking edges must remain one-to-one")
        if not math.isfinite(edge.cost) or edge.cost < 0 or edge.gap < 0:
            raise ValueError("Track edge cost and gap must be finite non-negative values")
        if type(edge.gap) is not int or edge.gap != frame_index[dst[0]] - frame_index[src[0]] - 1:
            raise ValueError("Track gap differs from the explicit intervening frames")
        distance = float(np.linalg.norm(np.asarray(points[src]) - points[dst]))
        if not math.isclose(edge.cost, distance, rel_tol=1e-12, abs_tol=1e-12):
            raise ValueError("Track cost differs from its observed world-coordinate distance")
        if type(edge.identity_uncertain) is not bool or edge.provenance not in {
            "automatic",
            "manual",
        }:
            raise ValueError("Track identity uncertainty and provenance must be explicit")
        outgoing.add(src)
        incoming.add(dst)
        adjacency.setdefault(src, []).append(dst)
    visiting: set[tuple[str, str]] = set()
    visited: set[tuple[str, str]] = set()

    # The supported frame range must not depend on Python's recursion limit.
    # Exit markers retain the recursive traversal's active-path cycle check.
    for start in adjacency:
        stack = [(start, False)]
        while stack:
            node, exiting = stack.pop()
            if exiting:
                visiting.remove(node)
                visited.add(node)
            elif node in visiting:
                raise ValueError("Track graph must be acyclic")
            elif node not in visited:
                visiting.add(node)
                stack.append((node, True))
                stack.extend((target, False) for target in adjacency.get(node, []))


@dataclass(frozen=True)
class CorrectionRecord:
    action: Literal["add", "remove"]
    edge: TrackEdge


@dataclass
class TrackingEditor:
    """Small in-memory correction ledger with functional undo/redo semantics."""

    graph: TrackingGraph
    corrections: list[CorrectionRecord] = field(default_factory=list)
    _redo: list[CorrectionRecord] = field(default_factory=list, repr=False)

    def _replace_edges(self, edges: Sequence[TrackEdge]) -> None:
        candidate = replace(self.graph, edges=tuple(edges))
        validate_track_graph(candidate)
        self.graph = candidate

    def add_edge(self, edge: TrackEdge) -> None:
        manual = replace(edge, provenance="manual")
        self._replace_edges((*self.graph.edges, manual))
        self.corrections.append(CorrectionRecord("add", manual))
        self._redo.clear()

    def remove_edge(
        self, source_frame_id: str, source_label: str, target_frame_id: str, target_label: str
    ) -> None:
        found = next(
            (
                e
                for e in self.graph.edges
                if (e.source_frame_id, e.source_label, e.target_frame_id, e.target_label)
                == (source_frame_id, source_label, target_frame_id, target_label)
            ),
            None,
        )
        if found is None:
            raise ValueError("Requested edge does not exist")
        self._replace_edges([edge for edge in self.graph.edges if edge != found])
        self.corrections.append(CorrectionRecord("remove", found))
        self._redo.clear()

    def undo(self) -> None:
        if not self.corrections:
            raise ValueError("There is no tracking correction to undo")
        record = self.corrections.pop()
        if record.action == "add":
            self._replace_edges([edge for edge in self.graph.edges if edge != record.edge])
        else:
            self._replace_edges((*self.graph.edges, record.edge))
        self._redo.append(record)

    def redo(self) -> None:
        if not self._redo:
            raise ValueError("There is no tracking correction to redo")
        record = self._redo.pop()
        if record.action == "add":
            self._replace_edges((*self.graph.edges, record.edge))
        else:
            self._replace_edges([edge for edge in self.graph.edges if edge != record.edge])
        self.corrections.append(record)


@dataclass(frozen=True)
class TrajectoryObservation:
    frame_id: str
    label: str
    time_s: float
    centroid_world_xyz: tuple[float, float, float]
    measure: float | None
    displacement: float
    path_length: float
    speed: float | None
    gap_before: int | None


def trajectories(graph: TrackingGraph) -> tuple[tuple[TrajectoryObservation, ...], ...]:
    """Return observed-node trajectories; absent observations are never synthesized."""
    validate_track_graph(graph)
    detections = {(f.frame_id, d.label): (f, d) for f in graph.frames for d in f.detections}
    predecessor = {(e.target_frame_id, e.target_label): e for e in graph.edges}
    successor = {(e.source_frame_id, e.source_label): e for e in graph.edges}
    starts = sorted(node for node in detections if node not in predecessor)
    result: list[tuple[TrajectoryObservation, ...]] = []
    for start in starts:
        current = start
        first_point = np.asarray(detections[current][1].centroid_world_xyz, dtype=np.float64)
        previous_point: np.ndarray | None = None
        previous_time: float | None = None
        path = 0.0
        observations: list[TrajectoryObservation] = []
        while True:
            frame, detection = detections[current]
            point = np.asarray(detection.centroid_world_xyz, dtype=np.float64)
            edge = predecessor.get(current)
            speed: float | None = None
            if previous_point is not None and previous_time is not None:
                step = float(np.linalg.norm(point - previous_point))
                path += step
                speed = step / (float(frame.time_s) - previous_time)
            observations.append(
                TrajectoryObservation(
                    frame.frame_id,
                    detection.label,
                    float(frame.time_s),
                    detection.centroid_world_xyz,
                    detection.measure,
                    float(np.linalg.norm(point - first_point)),
                    path,
                    speed,
                    edge.gap if edge else None,
                )
            )
            edge = successor.get(current)
            if edge is None:
                break
            previous_point, previous_time = point, float(frame.time_s)
            current = (edge.target_frame_id, edge.target_label)
        result.append(tuple(observations))
    return tuple(result)
