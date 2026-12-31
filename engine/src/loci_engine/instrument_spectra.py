"""Join an instrument's exported records without guessing dates, blanks or corrections."""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from decimal import Decimal
from typing import Any

READER = "nanodrop-one/1"
BASIS = "10 mm absorbance as exported"
NOMINAL = (230, 260, 280)
Record = dict[str, Any]


def _key(item):
    return item["sample"], item["timestamp"]


# Compare the original strings. A date prefix is opaque (month/day order
# depends on locale). A minute-only export cannot disambiguate repeat reads.
_SECOND_RESOLUTION = re.compile(
    r"(?:(?:[0-9]{1,4}[./-]){2}[0-9]{1,4}[ T])?"
    r"(?:(?:[01]?[0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](?:[.][0-9]+)?"
    r"|(?:0?[1-9]|1[0-2]):[0-5][0-9]:[0-5][0-9](?:[.][0-9]+)? [AP]M)"
)


def _unique(rows):
    if not all(_SECOND_RESOLUTION.fullmatch(r["timestamp"]) for r in rows):
        raise ValueError("Pair exports with times including seconds or open each file separately.")
    by_key = {_key(r): r for r in rows}
    if len(by_key) != len(rows):
        raise ValueError(
            "More than one reading has the same name and time. Open each file separately."
        )
    return by_key


def assemble(parts):
    """Use trace order. A repeated name at another time is a distinct reading."""
    spectra = parts.get("spectra", {}).get("measurements")
    summaries = parts.get("summary", {}).get("measurements")
    if not spectra:
        return [Reading(None, r) for r in summaries]
    if not summaries:
        return [Reading(r, None) for r in spectra]

    index = _unique(summaries)
    if index.keys() != _unique(spectra).keys():
        raise ValueError(
            "Names and times must match exactly. Select exports from the same run, "
            "including seconds, or open them separately."
        )
    pairs = []
    for trace in spectra:
        summary = index[_key(trace)]
        for key, value in trace["metrics"].items():
            other = summary["metrics"].get(key)
            if value is not None and other is not None and Decimal(value) != Decimal(other):
                raise ValueError("Reported values disagree. Open the two exports separately.")
        pairs.append(Reading(trace, summary))
    return pairs


def _ratio(readings, denominator):
    """Use exact exported wavelengths. Never apply the reported baseline a second time."""
    indices = [readings.get(w) for w in (260, denominator)]
    value = None
    if None in indices:
        state = "absent-wavelength"
    else:
        top, bottom = (point[1] for point in indices)
        if top is None or bottom is None:
            state = "missing"
        elif bottom == 0:
            state = "zero-denominator"
        elif bottom < 0:
            state = "negative-denominator"
        else:
            candidate = top / bottom
            if math.isfinite(candidate) and (candidate or top == 0):
                state = "calculated"
                value = candidate
            else:
                state = "out-of-range"
    return {
        "label": f"A260/A{denominator}",
        "value": value,
        "state": state,
        "rows": [p[2] if p is not None else None for p in indices],
    }


@dataclass(frozen=True)
class Reading:
    spectrum: Record | None
    summary: Record | None

    @property
    def points(self):
        return self.spectrum["points"] if self.spectrum else []

    def label(self):
        item = self.spectrum or self.summary
        return {
            "sample": item["sample"],
            "timestamp": item["timestamp"],
            "summary_row": self.summary["row"] if self.summary else None,
            "spectrum_row": self.spectrum["row"] if self.spectrum else None,
            "length": len(self.points),
            "reported_overview": {
                key: value
                for key, value in item["metrics"].items()
                if key in ("A260/A280", "A260/A230") or key.startswith("Nucleic Acid(")
            }
            if not self.spectrum
            else None,
        }

    def detail(self):
        # Column 1 and 2 hold the date and name in the report. Spectrum
        # metrics have one physical row each, with the value in column 2.
        reported = []
        if self.summary:
            for col, (name, value) in enumerate(self.summary["metrics"].items(), start=3):
                reported.append(
                    {
                        "role": "summary",
                        "row": self.summary["row"],
                        "column": col if col <= self.summary["columns"] else None,
                        "name": name,
                        "value": value,
                    }
                )
        calculated = []
        if self.spectrum:
            for name, value in self.spectrum["metrics"].items():
                reported.append(
                    {
                        "role": "spectra",
                        "row": self.spectrum["metric_rows"][name],
                        "column": 2,
                        "name": name,
                        "value": value,
                    }
                )
            readings = {p[0]: p for p in self.points if p[0] in NOMINAL}
            calculated = [_ratio(readings, w) for w in (280, 230)]
        return {
            **self.label(),
            "basis": BASIS if self.points else None,
            "calibration": self.spectrum["calibration"] if self.spectrum else [],
            "points": self.points,
            "reported": reported,
            "calculated": calculated,
        }
