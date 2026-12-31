"""Compare two archived traces on the selected reading's recorded coordinates."""

from __future__ import annotations

import csv
import io
from decimal import Context, Decimal, Inexact, localcontext

from .instrument_rdes import READER as RDES
from .instrument_spectra import BASIS
from .instrument_spectra import READER as SPECTRA

FILENAME = "trace_difference.csv"


def _number(token):
    # The readers validated a finite number. Zero may carry an arbitrarily
    # long exponent in a spectrum. Do not expand it or use it as a scale.
    return Decimal(token) if float(token) else Decimal(0)


def _difference(a, b):
    value = _number(a) - _number(b)
    if not value:
        return "0"
    text = format(value, "f")
    return text.rstrip("0").rstrip(".") if "." in text else text


def recorded_page(data, page):
    """Enrich desktop reads and exports only. A focused CLI read stays focused."""
    view = page["view"]
    left, right = page["current"], page["comparison"]
    if page["reader"] == SPECTRA and left["points"]:
        for item, index in ((left, view["reading"]), (right, view["compare"])):
            if item is not None:
                if item["basis"] != BASIS:
                    raise ValueError("Unknown absorbance basis.")
                item["raw_values"] = data.readings[index].spectrum["raw_values"]
    elif page["reader"] == RDES:
        if right and any(
            left["reaction"][key] != right["reaction"][key] for key in ("target", "dye")
        ):
            return page
    else:
        return page
    if right is None:
        return page

    # RDES uses one header. The spectrum reader requires lossless decimal
    # wavelength round trips, so equality of projected coordinates is exact.
    indices = {p[0]: i for i, p in enumerate(right["points"])}
    pairs = []
    # A NanoDrop token has at most 128 characters and a nonzero binary64
    # projection (decimal orders -324..308). Allow all digits plus carry.
    with localcontext(Context(prec=800)) as context:
        context.traps[Inexact] = True
        for i, (x, _, _) in enumerate(left["points"]):
            j = indices.get(x)
            a = left["raw_values"][i]
            b = right["raw_values"][j] if j is not None else ""
            pairs.append([j, _difference(a, b) if a and b else None])
    page["trace_difference"] = pairs
    return page


def difference_table(page):
    """Full primary grid, including gaps. Only ordinals and numeric source fields."""
    view = page["view"]
    left, right = page["current"], page["comparison"]
    trace = view.get("trace")
    axis = {"amplification": "cycle", "melting": "temperature_c", None: "wavelength_nm"}[trace]
    lo, hi = view["window"] or (0, len(left["points"]) - 1)
    stream = io.StringIO(newline="")
    writer = csv.writer(stream, lineterminator="\n")
    writer.writerow(
        (
            "reading",
            "comparison",
            axis,
            "selected_value",
            "comparison_value",
            "selected_minus_comparison",
            "selected_state",
            "comparison_state",
            "selected_line",
            "comparison_line",
            "source_column",
            "in_view",
            "at_cursor",
        )
    )
    counts = dict(paired=0, missing=0, absent=0)
    minimum = maximum = None
    for i, (j, delta) in enumerate(page["trace_difference"]):
        x, _, loc = left["points"][i]
        a = left["raw_values"][i]
        b = "" if j is None else right["raw_values"][j]
        visible = lo <= i <= hi
        if visible:
            if delta is None:
                counts["absent" if j is None else "missing"] += 1
            else:
                counts["paired"] += 1
                value = Decimal(delta)
                if minimum is None or value < minimum:
                    minimum = value
                if maximum is None or value > maximum:
                    maximum = value
        writer.writerow(
            (
                view["reading"] + 1,
                view["compare"] + 1,
                page["rdes"]["raw_axis"][i] if trace else x,
                a,
                b,
                delta,
                "measured" if a else "missing",
                "absent" if j is None else "measured" if b else "missing",
                left["reaction"]["row"] if trace else loc,
                right["reaction"]["row"] if trace else None if j is None else right["points"][j][2],
                loc if trace else 2,
                int(visible),
                int(view["cursor"] == i),
            )
        )
    return stream.getvalue().encode(), {
        "method": "Selected minus comparison at exact recorded coordinates of the selected "
        "reading. No interpolation or correction. Empty differences are gaps. "
        "Counts and signed extrema include both ends of the saved window. "
        "An absent comparison coordinate takes precedence over a missing value.",
        "signal": "Fluorescence (unit unspecified)" if trace else BASIS,
        "in_view": {
            **counts,
            "minimum": format(minimum, "f") if minimum is not None else None,
            "maximum": format(maximum, "f") if maximum is not None else None,
        },
    }
