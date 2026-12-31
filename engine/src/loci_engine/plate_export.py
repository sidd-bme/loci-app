"""A complete numeric plate with the saved map and optional well histories."""

from __future__ import annotations

import csv
import io

from .instrument_plate import SPARK, SPARK_SOFTWARE, Plate, saved_frame


def _measurements(plate: Plate, signal_number=None):
    # All tokens here passed a strict numeric grammar, a known overflow
    # token or the empty string. Never copy labels or arbitrary result text.
    out = io.StringIO(newline="")
    writer = csv.writer(out, lineterminator="\n")
    header = ("well", "elapsed_s", "reading", "status", "source_line", "source_column")
    multi = plate.reader == SPARK
    optics = ("wavelength_nm", "excitation_nm", "emission_nm", "gain")
    extra = (signal_number, *(plate.settings.get(k) for k in optics)) if multi else ()
    writer.writerow(
        header + (("signal", *optics, "time_ms", "time_source_column") if multi else ())
    )
    for well in plate.wells:
        for t, c in zip(plate.times or (None,), well.cells, strict=True):
            row = (well.name, t, c.token, c.state, c.line, c.column)
            writer.writerow(row + (extra + (c.time_ms, 3) if multi else ()))
    return out.getvalue().encode()


def plate_files(plate: Plate, view, groups=None, difference=None, assay=None):
    from .plate_figure import plate_svg, signal_title

    nm = tuple(
        plate.settings[k]
        for k in ("wavelength_nm", "excitation_nm", "emission_nm")
        if plate.settings.get(k) is not None
    )

    selected, compare = view["reading"], view["compare"]
    times = plate.times
    frame = saved_frame(view)
    elapsed = times[frame] if times else None
    cells = [w.cells[frame] for w in plate.wells]
    low_high = tuple(plate.limits) if plate.limits is not None else None
    files = {
        "measurements.csv": _measurements(plate, view.get("signal")),
        "plate.svg": plate_svg(
            rows=plate.rows,
            columns=plate.columns,
            cells=[{"value": c.value, "state": c.state} for c in cells],
            limits=low_high,
            selected=selected,
            compare=compare,
            signal=plate.signal,
            wavelengths=nm,
            signal_number=view.get("signal"),
            gain=plate.settings.get("gain"),
            elapsed_seconds=elapsed,
            orientation_warning=plate.orientation_warning,
        ),
    }
    chosen = [plate.wells[i] for i in (selected, compare) if i is not None]
    figure = {"map": "plate.svg", "elapsed_s": elapsed, "scale": low_high}
    if difference:
        from .plate_difference import difference_csv, direction

        group, reference = direction(view["reference_group"])
        files["difference.csv"] = difference_csv(times, reference, difference)
    if times:
        from .trace_figure import trace_figure

        lo, hi = view["window"] or (0, len(times) - 1)
        images, trace = trace_figure(
            [(w.name, w.points) for w in chosen],
            (times[lo], times[hi]),
            elapsed,
            x_title="Elapsed time (s)",
            y_title=signal_title(plate.signal, nm),
        )
        files.update(images)
        figure["trace"] = trace
        if groups:
            series = []
            for key in sorted(groups):
                stats = groups[key].get("kept", groups[key]["all"])
                values = [(t, row["mean"], None) for t, row in zip(times, stats, strict=True)]
                series.append((f"Group {key}", values))
            drawings, group_trace = trace_figure(
                series,
                (times[lo], times[hi]),
                elapsed,
                x_title="Elapsed time (s)",
                y_title="Mean " + signal_title(plate.signal, nm).lower(),
            )
            files.update(
                {name.replace("figure.", "groups."): raw for name, raw in drawings.items()}
            )
            figure["group_means"] = group_trace
        if difference:
            series = [
                (scope.title(), [(t, value, None) for t, value in zip(times, values, strict=True)])
                for scope, values in difference.items()
            ]
            drawings, description = trace_figure(
                series,
                (times[lo], times[hi]),
                elapsed,
                x_title="Elapsed time (s)",
                y_title=f"Group {group} mean - Group {reference} mean",
            )
            files.update(
                {name.replace("figure.", "difference."): raw for name, raw in drawings.items()}
            )
            figure["difference"] = description
    # Only export managed, typed acquisition parameters. In particular,
    # a well ID is a free-text label, separate from the physical address.
    settings = {
        key: plate.settings[key]
        for key in (
            "software",
            "wavelength_nm",
            "excitation_nm",
            "direction",
            "gain",
            "emission_nm",
            "declared_reads",
            "declared_interval_seconds",
            "declared_runtime_seconds",
            "actual_interval_seconds",
            "temperature_header_damaged",
            "declared_rows",
            "declared_columns",
        )
        if key in plate.settings
    }
    if plate.reader == SPARK:
        from .spark_reader import validate_signals

        validate_signals([plate.settings])
        settings = {"software": SPARK_SOFTWARE, **plate.settings}
    map_scope = "selected signal" if plate.reader == SPARK else "run"
    method = (
        "Instrument values as printed. Processing and signal units unspecified. "
        f"No blank correction, curve fitting or pooling. Map limits span the {map_scope}."
    )
    if "groups" in view:
        from .plate_groups import METHOD, group_csv

        files["groups.csv"] = group_csv(plate, view["groups"], groups)
        method = METHOD.format(map_scope=map_scope)
    if "interval" in view:
        from .plate_interval import METHOD as INTERVAL_METHOD
        from .plate_interval import interval_csv

        files["interval.csv"] = interval_csv(plate.interval_summaries(*view["interval"]))
        method += INTERVAL_METHOD
    if difference:
        from .plate_difference import METHOD as DIFFERENCE_METHOD

        method += DIFFERENCE_METHOD
    if assay:
        from .plate_assay import METHOD as ASSAY_METHOD
        from .plate_assay_export import assay_files

        files.update(assay_files(plate, view["assay"], assay))
        figure["calibration"] = (
            {"svg": "calibration.svg"} if assay["fit"] else {"omitted": assay["problem"]}
        )
        method = "Original map and raw tables. " + method + " Separate assay files. " + ASSAY_METHOD
    return files, {
        "figure": figure,
        "wells": [w.name for w in chosen],
        "plate": {
            "rows": plate.rows,
            "columns": plate.columns,
            "signal": plate.signal,
            "unit": None,
            "settings": settings,
            "rounds": len(times) or 1,
            "orientation_warning": plate.orientation_warning,
            "warnings": plate.warnings,
        },
        "method": method,
        "scope": (
            "All wells for this signal only. Signal number, line and column start at 1. "
            "Time in ms is the recorded offset per well within the selected block. "
            "Well indices start at 0."
            if plate.reader == SPARK
            else "All wells in row order, all recorded rounds. Line and column numbers start at 1. "
            "Saved view indices start at 0. An endpoint has no elapsed time. "
            + (
                "Zoom limits only the trace. "
                if "interval" in view
                else "A time range limits only the trace. "
            )
            + "An unset cursor shows the first visible frame."
        ),
        "omissions": "Source files, paths, labels, acquisition dates, temperatures, "
        "vendor summaries and free text."
        + (" User-assigned assay codes are included." if assay else ""),
    }
