"""Canonical 2D polygon geometry helpers (segment orientation and simple-polygon checks)."""

from __future__ import annotations

from collections.abc import Sequence

Point2D = tuple[float, float]


def orientation(first: Point2D, second: Point2D, third: Point2D) -> float:
    """Return signed twice-area orientation of ``(first, second, third)``."""
    return (second[0] - first[0]) * (third[1] - first[1]) - (second[1] - first[1]) * (
        third[0] - first[0]
    )


def on_segment(
    first: Point2D,
    point: Point2D,
    second: Point2D,
    *,
    epsilon: float = 1e-9,
) -> bool:
    """Return whether collinear ``point`` lies within ``first..second`` bounding box."""
    return (
        min(first[0], second[0]) - epsilon <= point[0] <= max(first[0], second[0]) + epsilon
        and min(first[1], second[1]) - epsilon <= point[1] <= max(first[1], second[1]) + epsilon
    )


def segments_intersect(
    first_start: Point2D,
    first_end: Point2D,
    second_start: Point2D,
    second_end: Point2D,
    *,
    epsilon: float = 1e-9,
) -> bool:
    """Return whether two closed 2D segments intersect within ``epsilon`` tolerance."""
    values = (
        orientation(first_start, first_end, second_start),
        orientation(first_start, first_end, second_end),
        orientation(second_start, second_end, first_start),
        orientation(second_start, second_end, first_end),
    )
    if (
        (values[0] > epsilon and values[1] < -epsilon)
        or (values[0] < -epsilon and values[1] > epsilon)
    ) and (
        (values[2] > epsilon and values[3] < -epsilon)
        or (values[2] < -epsilon and values[3] > epsilon)
    ):
        return True
    return any(
        abs(value) <= epsilon and on_segment(start, point, end, epsilon=epsilon)
        for value, start, point, end in (
            (values[0], first_start, second_start, first_end),
            (values[1], first_start, second_end, first_end),
            (values[2], second_start, first_start, second_end),
            (values[3], second_start, first_end, second_end),
        )
    )


def is_simple_polygon(points: Sequence[Point2D], *, epsilon: float = 1e-9) -> bool:
    """Return whether a closed vertex sequence has no non-adjacent edge intersections."""
    count = len(points)
    for first_index in range(count):
        first_end_index = (first_index + 1) % count
        for second_index in range(first_index + 1, count):
            second_end_index = (second_index + 1) % count
            if (
                first_index == second_index
                or first_end_index == second_index
                or second_end_index == first_index
            ):
                continue
            if segments_intersect(
                points[first_index],
                points[first_end_index],
                points[second_index],
                points[second_end_index],
                epsilon=epsilon,
            ):
                return False
    return True
