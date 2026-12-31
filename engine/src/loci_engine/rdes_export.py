"""Share only the selected trace, omitting all free text from the source."""

from __future__ import annotations

import csv
import io

from .instrument_rdes import COMPARISON, PAIRING, Run, agreement
from .trace_figure import trace_figure


def rdes_files(run: Run, view):
    trace = view["trace"]
    table = run.tables[trace]
    amp = trace == "amplification"
    rdml = run.document
    ref = run.reference if run.reference and run.reference.role == trace else None
    coordinates = (
        ("react_id", "data_index", "excluded") if rdml else ("source_line", "source_column")
    )
    points, calls = io.StringIO(newline=""), io.StringIO(newline="")
    point_writer = csv.writer(points, lineterminator="\n")
    call_writer = csv.writer(calls, lineterminator="\n")
    point_writer.writerow(
        (
            "reading",
            "well",
            "cycle" if amp else "temperature_c",
            "fluorescence",
            "state",
            *coordinates,
            *(("point_index",) if rdml else ()),
        )
    )
    compare_columns = (
        ("rdes_cq" if amp else "rdes_tm_c", "rdes_state", "rdes_line", "rdes_column", "agreement")
        if ref
        else ()
    )
    call_writer.writerow(
        (
            "reading",
            "well",
            "reported_cq" if amp else "reported_tm_c",
            "state",
            *coordinates,
            *compare_columns,
        )
    )
    series = []
    for index in (view["reading"], view["compare"]):
        if index is None:
            continue
        row = table.rows[index]
        # Identifiers here are validated well addresses, numeric ordinals or fixed states.
        key = index + 1, row.well
        location = (row.react_id, row.data_index, int(row.excluded)) if rdml else (row.row, 7)
        comparison = ()
        if ref:
            other = ref.rows[index]
            comparison = (other.raw_call, other.state, other.row, 7, agreement(row, other))
        call_writer.writerow((*key, row.raw_call, row.state, *location, *comparison))
        start = 1 if rdml else 8
        for column, (axis, token) in enumerate(
            zip(table.raw_axis, row.raw_values, strict=True), start
        ):
            locator = (*location, column) if rdml else (row.row, column)
            point_writer.writerow((*key, axis, token, "measured" if token else "missing", *locator))
        label = f"{index + 1} ({row.well})"
        if rdml and row.excluded:
            label = f"{row.well} #{index + 1} excl."
        series.append(
            (
                label,
                [
                    (x, y, col)
                    for col, (x, y) in enumerate(zip(table.axis, row.values, strict=True), start)
                ],
            )
        )
    lo, hi = view["window"] or (0, len(table.axis) - 1)
    cursor = None if view["cursor"] is None else table.axis[view["cursor"]]
    files, figure = trace_figure(
        series,
        (table.axis[lo], table.axis[hi]),
        cursor,
        x_title="Cycle" if amp else "Temperature (deg C)",
        y_title="Fluorescence (unit unspecified)",
    )
    files["fluorescence.csv"] = points.getvalue().encode()
    files["calls.csv"] = calls.getvalue().encode()
    if rdml:
        return files, dict(
            figure=figure,
            trace=trace,
            xml_sha256=rdml.xml_sha256,
            layout=[rdml.rows, rdml.columns],
            pairing=COMPARISON if ref else None,
            method="Recorded RDML fluorescence and reported calls. Excluded (1, excl.) "
            "is the RDML marker for this reaction and target. Unavailable Cq in RDML "
            "and failed Cq in RDES are distinct. No fitted or inferred calls.",
            scope="Complete selected RDML traces. Zoom applies only to the figure. "
            "Reading order follows numeric react ID then data position. "
            "Data and point indices count from 1 within the parent element on the active trace. "
            "Saved view indices start at 0."
            + (" RDES line and column count from 1." if ref else ""),
            omissions="Other traces, files, paths, labels, notes and exclusion reasons withheld.",
        )
    return files, dict(
        figure=figure,
        trace=trace,
        pairing=PAIRING if len(run.tables) == 2 else None,
        method="As reported in RDES. No baseline correction, curve fitting or derived calls. "
        "Failed Cq and missing calls are separate. Multiple Tm values retain their printed order.",
        scope="Complete selected traces and calls. Zoom applies only to the figure. "
        "Readings follow amplification row order when paired. "
        "Reading, source line and column numbers start at 1. Saved indices start at 0.",
        omissions="Other traces, files, paths, sample names, targets, dyes and types are withheld.",
    )
