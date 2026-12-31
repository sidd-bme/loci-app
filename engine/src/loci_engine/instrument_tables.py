"""Deterministic, pure-stdlib CSV tables for a verified instrument page.

Consumes a full ``Acquisition.page(view)`` without IO, rendering or private
identifiers. Readings are keyed by 1-based ordinal and selection role.
"""

from __future__ import annotations

import csv
import io
import math
import re
from typing import Any

__all__ = ["tables"]

_SHA_RE = re.compile(r"^[0-9a-f]{64}$")
_NEG_NUM_RE = re.compile(r"^-(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$", re.ASCII)
_FORBIDDEN_RE = re.compile(r"[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069\ufffd]")
_CALC_STATES = frozenset({
    "calculated", "absent-wavelength", "missing",
    "zero-denominator", "negative-denominator", "out-of-range",
})  # fmt: skip
_HEADERS = {
    "measurements.csv": [
        "selection", "reading", "member_sha256", "source_line", "source_column",
        "wavelength_nm", "absorbance", "absorbance_basis", "status", "in_view", "at_cursor",
    ],
    "reported.csv": [
        "selection", "reading", "source_role", "member_sha256",
        "source_line", "source_column", "field", "value", "status",
    ],
    "calculated.csv": [
        "selection", "reading", "member_sha256", "ratio", "value", "status", "absorbance_basis",
        "numerator_wavelength_nm", "numerator_line", "numerator_absorbance",
        "denominator_wavelength_nm", "denominator_line", "denominator_absorbance",
    ],
}  # fmt: skip


def _int(value, name, lo=0):
    if type(value) is not int or value < lo:
        raise ValueError(f"Invalid {name}")
    return value


def _num(value, name):
    if type(value) is int or (type(value) is float and math.isfinite(value)):
        return repr(value)
    raise ValueError(f"Invalid {name}")


def _text(value, name):
    if not isinstance(value, str) or not value or _FORBIDDEN_RE.search(value):
        raise ValueError(f"Invalid {name}")
    if _NEG_NUM_RE.fullmatch(value) and math.isfinite(float(value)):
        return value
    return "'" + value if value.startswith("'") or value.lstrip()[:1] in "=+-@" else value


def _sha(value, name):
    if not isinstance(value, str) or not _SHA_RE.fullmatch(value):
        raise ValueError(f"Invalid {name}")
    return value


def _points(record):
    pts, length = record.get("points"), _int(record.get("length"), "point length")
    if not isinstance(pts, list) or len(pts) != length:
        raise ValueError("Incomplete or filtered spectral points")
    parsed, by_line, prev = [], {}, None
    for item in pts:
        if not isinstance(item, (list, tuple)) or len(item) != 3:
            raise ValueError("Invalid spectral point")
        wl, val, line = item
        wl_s, line_no = _num(wl, "wavelength"), _int(line, "source line", 1)
        if wl <= 0 or (prev is not None and wl <= prev) or line_no in by_line:
            raise ValueError("Invalid or non-increasing spectral grid")
        row = (wl, wl_s, val, "" if val is None else _num(val, "absorbance"), line_no)
        parsed.append(row)
        by_line[line_no] = row
        prev = wl
    return parsed, by_line


def _csv_bytes(header, table_rows):
    buf = io.StringIO(newline="")
    writer = csv.writer(buf, lineterminator="\n")
    writer.writerow(header)
    writer.writerows(table_rows)
    return buf.getvalue().encode("utf-8")


def tables(page: dict[str, Any], *, withhold_text: bool = False) -> dict[str, bytes]:
    """Return 1–3 deterministic UTF-8 CSV tables for a verified full ``Acquisition.page``."""
    if not isinstance(page, dict) or "at_nm" in page:
        raise ValueError("Expected a complete verified instrument page")
    _sha(page.get("sha256"), "run SHA-256")
    _sha(page.get("view_sha256"), "view SHA-256")
    members, view = page.get("members"), page.get("view")
    current, comparison, readings = (
        page.get("current"),
        page.get("comparison"),
        page.get("readings"),
    )
    if (
        not isinstance(members, dict) or not members or set(members) - {"summary", "spectra"}
        or not isinstance(current, dict) or not isinstance(view, dict)
        or set(view) != {"reading", "compare", "cursor", "window"}
    ):  # fmt: skip
        raise ValueError("Incomplete or invalid instrument page")
    reading = _int(view["reading"], "reading")
    compare = None if view["compare"] is None else _int(view["compare"], "comparison reading")
    if compare == reading or (compare is None) != (comparison is None):
        raise ValueError("Inconsistent reading comparison")
    if comparison is not None and not isinstance(comparison, dict):
        raise ValueError("Invalid comparison record")
    if readings is not None and (
        not isinstance(readings, list) or max(reading, compare or 0) >= len(readings)
    ):
        raise ValueError("Reading index exceeds available readings")

    entries = [("selected", reading + 1, current)]
    if comparison is not None:
        entries.append(("comparison", compare + 1, comparison))
    parsed = [_points(record) for _, _, record in entries]
    primary, cursor, window = parsed[0][0], view["cursor"], view["window"]
    cursor_nm = None
    if cursor is not None:
        idx = _int(cursor, "cursor")
        if idx >= len(primary):
            raise ValueError("Cursor is outside the selected reading")
        cursor_nm = primary[idx][0]
    if window is not None:
        if not isinstance(window, (list, tuple)) or len(window) != 2:
            raise ValueError("Invalid wavelength window")
        lo, hi = _int(window[0], "window start"), _int(window[1], "window end")
        if not lo < hi < len(primary):
            raise ValueError("Wavelength window is outside the selected reading")
        domain = (primary[lo][0], primary[hi][0])
    else:
        domain = (primary[0][0], primary[-1][0]) if primary else None

    msha = {
        r: _sha(m.get("sha256") if isinstance(m, dict) else None, f"{r} SHA-256")
        for r, m in members.items()
        if r in ("summary", "spectra")
    }
    rows: dict[str, list[tuple[Any, ...]]] = {name: [] for name in _HEADERS}
    for (sel, num, rec), (pts, by_line) in zip(entries, parsed, strict=True):
        if pts:
            if domain is None or "spectra" not in msha:
                raise ValueError("Spectral points require a primary domain and spectra member")
            sha, basis = msha["spectra"], _text(rec.get("basis"), "basis")
            rows["measurements.csv"].extend(
                (
                    sel, num, sha, line_no, 2, wl_s, val_s, basis,
                    "missing" if val is None else "measured",
                    "true" if domain[0] <= wl <= domain[1] else "false",
                    "true" if cursor_nm is not None and wl == cursor_nm else "false",
                )
                for wl, wl_s, val, val_s, line_no in pts
            )  # fmt: skip
        if not isinstance(rec.get("reported"), list) or not isinstance(rec.get("calculated"), list):
            raise ValueError("Invalid reported or calculated records")
        for item in rec["reported"]:
            if not isinstance(item, dict) or item.get("role") not in msha:
                raise ValueError("Invalid reported field entry")
            role, col, raw = item["role"], item.get("column"), item.get("value")
            col_c = "" if col is None else _int(col, "reported column", 1)
            if raw is None:
                val_c, st = "", "omitted" if col is None else "missing"
            elif col is None:
                raise ValueError("Reported value requires a source column")
            elif withhold_text and item.get("name") in {"Impurity 1", "Impurity 2", "Impurity 3"}:
                val_c, st = "", "text-withheld"
            else:
                val_c, st = _text(raw, "reported value"), "reported"
            line_no, field = (
                _int(item.get("row"), "reported line", 1),
                _text(item.get("name"), "field"),
            )
            rows["reported.csv"].append(
                (sel, num, role, msha[role], line_no, col_c, field, val_c, st)
            )
        for item in rec["calculated"]:
            if not isinstance(item, dict) or "spectra" not in msha:
                raise ValueError("Invalid calculated ratio entry")
            st, raw, refs = item.get("state"), item.get("value"), item.get("rows")
            if (
                st not in _CALC_STATES or (st == "calculated") != (raw is not None)
                or not isinstance(refs, (list, tuple)) or len(refs) != 2
                or (None in refs) != (st == "absent-wavelength")
            ):  # fmt: skip
                raise ValueError("Inconsistent calculated ratio entry")
            ins: list[Any] = []
            for ref in refs:
                if ref is None:
                    ins.extend(("", "", ""))
                else:
                    pt = by_line.get(_int(ref, "ratio input line", 1))
                    if pt is None or (st == "calculated" and pt[2] is None):
                        raise ValueError("Calculated ratio references an invalid spectral line")
                    ins.extend((pt[1], pt[4], pt[3]))
            basis, lbl = _text(rec.get("basis"), "basis"), _text(item.get("label"), "ratio")
            val_c = "" if raw is None else _num(raw, "ratio")
            rows["calculated.csv"].append((sel, num, msha["spectra"], lbl, val_c, st, basis, *ins))

    output = {name: _csv_bytes(_HEADERS[name], r) for name, r in rows.items() if r}
    if not output:
        raise ValueError("Instrument page contains no exportable tables")
    return output
