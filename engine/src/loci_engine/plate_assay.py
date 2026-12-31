"""One explicitly mapped endpoint signal. No inferred layout, units or exclusions."""

from __future__ import annotations

import math
import re
import statistics
from collections import defaultdict
from fractions import Fraction

UNITS = ("layout units", "M", "mM", "µM", "nM", "pM", "mg/mL", "µg/mL", "ng/mL", "pg/mL", "U/mL")
ROLES = ("standard", "control", "blank", "specimen")
NAME = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9 _.()-]{0,27}")
LEVEL = re.compile(r"(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[Ee][+-]?[0-9]{1,2})?")
METHOD = (
    "Endpoint linear calibration v1. User codes and levels are assignments. "
    "Use the printed decimals. Fit signal against level with a free intercept. "
    "Equal weight per kept standard well "
    "or per distinct standard level (fit level means). Blanks are never standards. "
    "Optional subtraction of one arithmetic blank mean shifts the intercept and responses "
    "equally. It cannot change the inverse estimates. Require three increasing levels and "
    "complete retained standards. No extrapolation. The span is not a quantification limit. "
    "Residual = response minus prediction. RMSE describes individual standard wells. "
    "Alternative estimates reverse the weighting choice. Excluded wells retain raw values. "
    "Specimen means require all retained wells. SD uses n-1. Wells need not be independent. "
    "Codes are local to this layout. No image relationships are inferred."
)


def validate_assay(assay, count, signal):
    from .quantitative import integer

    if (
        not isinstance(assay, dict)
        or set(assay) != {"version", "signal", "unit", "background", "weighting", "wells"}
        or type(assay["version"]) is not int
        or assay["version"] != 1
        or integer(assay["signal"], "assay signal", 1, 32) != signal
        or assay["unit"] not in UNITS
        or assay["background"] not in ("none", "mean")
        or assay["weighting"] not in ("well", "level")
        or not isinstance(assay["wells"], list)
        or not 1 <= len(assay["wells"]) <= count
    ):
        raise ValueError("Check the endpoint layout, selected signal and assay settings.")
    previous = -1
    levels = {}
    for item in assay["wells"]:
        if (
            not isinstance(item, dict)
            or set(item) != {"index", "role", "name", "level", "omit"}
            or item["role"] not in ROLES
            or type(item["omit"]) is not bool
            or not isinstance(item["name"], str)
            or not NAME.fullmatch(item["name"])
            or item["name"].endswith(" ")
        ):
            raise ValueError("Assign a role and a short specimen or reagent code to every well.")
        index = integer(item["index"], "assay well", 0, count - 1)
        if index <= previous:
            raise ValueError("Use each well once, in plate order.")
        previous = index
        level = item["level"]
        if item["role"] in ("standard", "control"):
            if (
                not isinstance(level, str)
                or len(level) > 24
                or not LEVEL.fullmatch(level)
                or not 1e-18 <= float(level) <= 1e18
            ):
                raise ValueError("Enter a positive standard or control level from 1e-18 to 1e18.")
            # Preserve printed concentrations across Python, JSON and JS.
            number = float(level)
            if levels.setdefault(number, Fraction(level)) != Fraction(level):
                raise ValueError("Two assigned levels are indistinguishable at display precision.")
        elif level is not None:
            raise ValueError("Only standards and controls have a known level.")


def _number(value):
    if value is None:
        return None
    result = float(value)
    if not math.isfinite(result) or (not result and value):
        raise ValueError("Assay result exceeds numerical precision.")
    return result


def _mean(values):
    return sum(values, Fraction()) / len(values) if values and None not in values else None


def _sd(values):
    return _number(statistics.stdev(values)) if len(values) > 1 and None not in values else None


def _fit(points, weighting):
    # Use exact ratios of the printed readings and decimal standard levels.
    # Centering, range tests and inverse predictions precede binary64 output.
    xy = (
        [(x, _mean(ys)) for x, ys in points.items()]
        if weighting == "level"
        else [(x, y) for x, ys in points.items() for y in ys]
    )
    x0 = _mean([x for x, _ in xy])
    y0 = _mean([y for _, y in xy])
    slope = sum((x - x0) * (y - y0) for x, y in xy) / sum((x - x0) ** 2 for x, _ in xy)
    intercept = y0 - slope * x0
    errors = [y - intercept - slope * x for x, ys in points.items() for y in ys]
    low, high = min(points), max(points)
    result = {
        "slope": _number(slope),
        "intercept": _number(intercept),
        "low": _number(low),
        "high": _number(high),
        "low_response": _number(intercept + slope * low),
        "high_response": _number(intercept + slope * high),
        "rmse": _number(math.sqrt(_number(_mean([e * e for e in errors])))),
    }
    if result["low_response"] >= result["high_response"]:
        raise ValueError("Fitted responses are indistinguishable at display precision.")
    return result, intercept, slope


def _calibrate(inputs, assay, *, include_all=False):
    kept = [entry for entry in inputs if include_all or not entry[0]["omit"]]
    blanks = [y for w, y in kept if w["role"] == "blank"]
    blank_mean = _mean(blanks)
    offset = blank_mean if assay["background"] == "mean" else Fraction()
    standards = [(Fraction(w["level"]), y) for w, y in kept if w["role"] == "standard"]
    levels = sorted({x for x, _ in standards})
    problem = None
    fit = alternate = None
    if offset is None:
        problem = "Select numeric blanks or turn off subtraction."
    elif any(y is None for _, y in standards):
        problem = "Check missing or overflow standards. Exclude wells explicitly to refit."
    elif len(levels) < 3:
        problem = "Assign at least three different standard levels."
    else:
        points = defaultdict(list)
        for x, y in standards:
            points[x].append(y - offset)
        means = [_mean(points[x]) for x in levels]
        if any(a >= b for a, b in zip(means, means[1:], strict=False)):
            problem = "Standard means must increase with level. Check the layout and signal."
        else:
            fit, intercept, slope = _fit(points, assay["weighting"])
            alt = "well" if assay["weighting"] == "level" else "level"
            alternate, alt_intercept, alt_slope = _fit(points, alt)
    summary = {
        "problem": problem,
        "fit": fit,
        "alternate": alternate,
        "standards": len(standards),
        "levels": len(levels),
        "blanks": len(blanks),
        "blank_mean": _number(blank_mean),
        "blank_sd": _sd(blanks),
    }
    if include_all:
        return summary
    rows = []
    specimens = defaultdict(list)
    for item, value in inputs:
        response = value - offset if value is not None and offset is not None else None
        predicted = residual = estimate = other = None
        if item["omit"]:
            status = "excluded"
        elif value is None:
            status = item["state"]
        elif item["role"] == "blank":
            status = "blank"
        elif not fit:
            status = "no fit"
        else:
            if item["level"] is not None:
                known = Fraction(item["level"])
                if levels[0] <= known <= levels[-1]:
                    predicted = intercept + slope * known
                    residual = response - predicted
            x = (response - intercept) / slope
            if x < levels[0]:
                status = "below range"
            elif x > levels[-1]:
                status = "above range"
            else:
                status = "in range"
                estimate = x
            alternative = (response - alt_intercept) / alt_slope
            if levels[0] <= alternative <= levels[-1]:
                other = alternative
        rows.append(
            {
                **item,
                "response": _number(response),
                "status": status,
                "predicted": _number(predicted),
                "residual": _number(residual),
                "estimate": _number(estimate),
                "alternative": _number(other),
            }
        )
        if item["role"] == "specimen":
            specimens[item["name"]].append((item, response, estimate))
    summaries = []
    for name, entries in specimens.items():
        kept = [entry for entry in entries if not entry[0]["omit"]]
        signals = [y for _, y, _ in kept]
        estimates = [x for _, _, x in kept]
        summaries.append(
            {
                "name": name,
                "wells": [w["well"] for w, _, _ in entries],
                "kept": len(kept),
                "in_range": len(estimates) - estimates.count(None),
                "mean_response": _number(_mean(signals)),
                "sd_response": _sd(signals),
                "mean": _number(_mean(estimates)),
                "sample_sd": _sd(estimates),
            }
        )
    return {**summary, "rows": rows, "specimens": summaries}


def analyze(plate, assay):
    inputs = []
    for assignment in assay["wells"]:
        well = plate.wells[assignment["index"]]
        cell = well.cells[0]
        inputs.append(
            (
                {
                    **assignment,
                    "well": well.name,
                    "state": cell.state,
                    "raw": cell.token,
                    "source_line": cell.line,
                    "source_column": cell.column,
                    "time_ms": cell.time_ms,
                },
                # Nonzero tokens already passed the reader's finite range checks.
                # Avoid expanding an arbitrarily large exponent on a printed zero.
                None if cell.value is None else Fraction(cell.token) if cell.value else Fraction(),
            )
        )
    try:
        result = _calibrate(inputs, assay)
        if any(item["omit"] for item, _ in inputs):
            result["all"] = _calibrate(inputs, assay, include_all=True)
        settings = {k: assay[k] for k in ("signal", "unit", "background", "weighting")}
        return {**settings, **result}
    except ArithmeticError as exc:
        raise ValueError("Assay result exceeds numerical precision.") from exc
