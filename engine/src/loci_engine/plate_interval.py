"""Per-well summaries over explicitly chosen, inclusive Gen5 measurement rounds."""

from __future__ import annotations

import csv
import io
import math
from decimal import Decimal, Inexact, localcontext
from fractions import Fraction
from functools import lru_cache

METHOD = (
    " interval.csv covers each well independently, regardless of group omissions or zoom. "
    "Start and end are recorded elapsed seconds, inclusive. Change is last minus first "
    "when both endpoints are numeric. Area uses straight lines between adjacent recorded "
    "readings (trapezoids, signal × seconds). Time mean is area divided by elapsed seconds. "
    "Any missing or overflow reading withholds area and time mean. No planned rounds are "
    "added. Results use the original decimal readings, rounded once to binary64."
)


def _rounded(exact):
    try:
        value = float(exact)
    except OverflowError:
        raise ValueError("A plate interval result exceeds the numeric range.") from None
    if not math.isfinite(value):
        raise ValueError("A plate interval result exceeds the numeric range.")
    if exact and not value:
        raise ValueError("A plate interval result is too small to represent.")
    return value


def _numeric(cell):
    # Validated Gen5 decimals. A printed zero may have an arbitrary exponent.
    return Decimal(cell.token) if cell.value else Decimal(0)


def _well(well, lo, hi):
    cells = well.cells[lo : hi + 1]
    times = well.times[lo : hi + 1]
    first, last = cells[0], cells[-1]
    missing = sum(c.state == "missing" for c in cells)
    overflow = sum(c.state == "overflow" for c in cells)
    change = area = mean = None
    if first.state == last.state == "value":
        change = _rounded(_numeric(last) - _numeric(first))
    if not (missing or overflow):
        previous = _numeric(first)
        twice = Decimal(0)
        for i, cell in enumerate(cells[1:], 1):
            current = _numeric(cell)
            twice += (times[i] - times[i - 1]) * (previous + current)
            previous = current
        exact = Fraction(twice) / 2
        area = _rounded(exact)
        mean = _rounded(exact / (times[-1] - times[0]))
    return {
        "well": well.name,
        "start_s": times[0],
        "end_s": times[-1],
        "rounds": len(cells),
        "missing": missing,
        "overflow": overflow,
        "start_reading": first.token,
        "end_reading": last.token,
        "change": change,
        "area_signal_s": area,
        "time_mean": mean,
        "start_line": first.line,
        "end_line": last.line,
        "source_column": first.column,
    }


def interval_reader(wells):
    # Reuse one table when inspecting different wells, zooms and cursors.
    @lru_cache(maxsize=1)
    def read(lo, hi):
        with localcontext() as ctx:
            # 64-character tokens, normal binary64 exponent span and < 10^9 s.
            # Trap any loss of decimal precision before the final conversions.
            ctx.prec = 800
            ctx.traps[Inexact] = True
            return [_well(w, lo, hi) for w in wells]

    return read


def interval_csv(rows):
    out = io.StringIO(newline="")
    writer = csv.DictWriter(out, fieldnames=list(rows[0]), lineterminator="\n")
    writer.writeheader()
    writer.writerows(rows)
    return out.getvalue().encode()


COMPLETE_INTERVAL_CAVEAT = (
    "Truncates later rounds where any selected well overflows or is missing. "
    "Raw points and the original time window stay unchanged; truncation does not "
    "imply unbiased recovery or invent a ceiling."
)


def suggest_complete_interval(
    wells,
    well_indices,
    *,
    start_frame: int = 0,
    end_frame: int | None = None,
) -> dict:
    """Suggest the common contiguous complete kinetic prefix for all selected wells.

    Keeps every selected well without dropping or imputing any reading. Uses
    actual recorded elapsed times (including irregular intervals). Returns
    ``status="already-complete"``, ``"suggested"``, or ``"no-valid-interval"``.
    """
    if not well_indices:
        raise ValueError("Choose at least one well to inspect for complete kinetic intervals")
    unique_indices = list(dict.fromkeys(well_indices))
    times = wells[unique_indices[0]].times
    n_frames = len(times)
    if n_frames < 2:
        raise ValueError("Kinetic interval suggestion requires at least two recorded rounds")
    hi = n_frames - 1 if end_frame is None else end_frame
    if not (0 <= start_frame < hi < n_frames):
        raise ValueError("Invalid kinetic frame bounds for complete interval suggestion")

    first_incomplete_frame: int | None = None
    trigger_wells: list[dict] = []
    for frame in range(start_frame, hi + 1):
        bad = [
            {
                "well": wells[idx].name,
                "index": idx,
                "state": wells[idx].cells[frame].state,
            }
            for idx in unique_indices
            if wells[idx].cells[frame].state != "value"
        ]
        if bad:
            first_incomplete_frame = frame
            trigger_wells = bad
            break

    original_rounds = hi - start_frame + 1
    well_names = [wells[idx].name for idx in unique_indices]

    if first_incomplete_frame is None:
        return {
            "status": "already-complete",
            "well_indices": unique_indices,
            "wells": well_names,
            "well_count": len(unique_indices),
            "original_bounds": [start_frame, hi],
            "original_start_s": times[start_frame],
            "original_end_s": times[hi],
            "original_rounds": original_rounds,
            "suggested_interval": [start_frame, hi],
            "suggested_start_s": times[start_frame],
            "suggested_end_s": times[hi],
            "retained_rounds": original_rounds,
            "retained_duration_s": times[hi] - times[start_frame],
            "truncated_rounds": 0,
            "first_incomplete_frame": None,
            "first_incomplete_s": None,
            "trigger_wells": [],
            "excluded_incomplete_wells": [],
            "caveat": COMPLETE_INTERVAL_CAVEAT,
        }

    # Catalog every selected well that has missing or overflow readings from the
    # truncation boundary through the end of the original window.
    excluded_incomplete: list[dict] = []
    for idx in unique_indices:
        well = wells[idx]
        tail_frames = range(first_incomplete_frame, hi + 1)
        overflow = sum(well.cells[f].state == "overflow" for f in tail_frames)
        missing = sum(well.cells[f].state == "missing" for f in tail_frames)
        if overflow or missing:
            first_bad = next(f for f in tail_frames if well.cells[f].state != "value")
            excluded_incomplete.append(
                {
                    "well": well.name,
                    "index": idx,
                    "overflow": overflow,
                    "missing": missing,
                    "first_frame": first_bad,
                    "first_s": times[first_bad],
                    "first_state": well.cells[first_bad].state,
                }
            )

    last_complete = first_incomplete_frame - 1
    if last_complete <= start_frame:
        return {
            "status": "no-valid-interval",
            "well_indices": unique_indices,
            "wells": well_names,
            "well_count": len(unique_indices),
            "original_bounds": [start_frame, hi],
            "original_start_s": times[start_frame],
            "original_end_s": times[hi],
            "original_rounds": original_rounds,
            "suggested_interval": None,
            "suggested_start_s": None,
            "suggested_end_s": None,
            "retained_rounds": max(0, last_complete - start_frame + 1),
            "retained_duration_s": None,
            "truncated_rounds": hi - first_incomplete_frame + 1,
            "first_incomplete_frame": first_incomplete_frame,
            "first_incomplete_s": times[first_incomplete_frame],
            "trigger_wells": trigger_wells,
            "excluded_incomplete_wells": excluded_incomplete,
            "caveat": COMPLETE_INTERVAL_CAVEAT,
        }

    retained_rounds = last_complete - start_frame + 1
    return {
        "status": "suggested",
        "well_indices": unique_indices,
        "wells": well_names,
        "well_count": len(unique_indices),
        "original_bounds": [start_frame, hi],
        "original_start_s": times[start_frame],
        "original_end_s": times[hi],
        "original_rounds": original_rounds,
        "suggested_interval": [start_frame, last_complete],
        "suggested_start_s": times[start_frame],
        "suggested_end_s": times[last_complete],
        "retained_rounds": retained_rounds,
        "retained_duration_s": times[last_complete] - times[start_frame],
        "truncated_rounds": hi - last_complete,
        "first_incomplete_frame": first_incomplete_frame,
        "first_incomplete_s": times[first_incomplete_frame],
        "trigger_wells": trigger_wells,
        "excluded_incomplete_wells": excluded_incomplete,
        "caveat": COMPLETE_INTERVAL_CAVEAT,
    }
