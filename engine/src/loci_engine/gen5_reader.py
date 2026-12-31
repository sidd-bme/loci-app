"""Bounded pure-stdlib reader for one BioTek Gen5 3.x 96-well kinetic absorbance tab profile."""

from __future__ import annotations

import math
import re
import sys
from typing import Any

MAX_BYTES = 8 << 20
MAX_WELL_FRAMES = 250_000
MAX_LABEL_LEN = 128
PROFILE_ID = "biotek_gen5_3x_96well_kinetic_absorbance_tab"
ROWS_96 = ("A", "B", "C", "D", "E", "F", "G", "H")
COLS_96 = tuple(str(i) for i in range(1, 13))
WELLS_96 = frozenset(f"{r}{c}" for r in ROWS_96 for c in COLS_96)
OVERFLOW_TOKENS = frozenset({"OVRFLW", "Overflow"})

_HMS_RE = re.compile(r"^([0-9]{1,5}):([0-5][0-9]):([0-5][0-9])$")
_KINETIC_RE = re.compile(
    r"^Runtime[ ]+([0-9]{1,5}:[0-5][0-9]:[0-5][0-9])[ ]+\(HH:MM:SS\),[ ]*"
    r"Interval[ ]+([0-9]{1,5}:[0-5][0-9]:[0-5][0-9]),[ ]*([0-9]{1,7})[ ]+Reads$"
)
_WL_RE = re.compile(r"^Wavelengths:[ ]+([0-9]{1,5})$")
_SPEED_RE = re.compile(r"^Read Speed:[ ]+([A-Za-z][A-Za-z0-9 _-]{0,31})$")
_FLOAT_RE = re.compile(r"^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$")
_CONC_RE = re.compile(r"^(<=|>=|<|>)?([+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?)$")
_PREAMBLE_RE = {
    "Software Version": (re.compile(r"^3\.[0-9]+(?:\.[0-9]+)*$"), "Unsupported Gen5 version."),
    "Date": (
        re.compile(r"^[0-9]{1,4}[/-][0-9]{1,2}[/-][0-9]{1,4}$"),
        "Invalid acquisition date format.",
    ),
    "Time": (
        re.compile(r"^[0-9]{1,2}:[0-5][0-9]:[0-5][0-9](?:[ ]+[AP]M)?$"),
        "Invalid acquisition time.",
    ),
}
_DROP_PREAMBLE = frozenset(
    {
        "Experiment File Path:",
        "Protocol File Path:",
        "Reader Serial Number:",
        "Comment",
        "Comment:",
        "Comments",
        "Comments:",
    }
)
_PREAMBLE_MAP = {
    "software_version": "Software Version",
    "plate_number": "Plate Number",
    "date": "Date",
    "time": "Time",
    "reader_type": "Reader Type:",
    "reading_type": "Reading Type",
}
_KEEP_PREAMBLE = frozenset(_PREAMBLE_MAP.values())


def _check(ok: bool, msg: str) -> None:
    if not ok:
        raise ValueError(msg)


def _check_text(value: str, *, max_len: int = MAX_LABEL_LEN) -> None:
    _check(0 < len(value) <= max_len and bool(value.strip()), "Text field exceeds allowed bounds.")
    _check(
        value.isprintable() and not value.lstrip().startswith("="), "Disallowed characters in text."
    )
    _check("<" not in value and ">" not in value, "Unsupported markup character in text field.")
    _check("\\" not in value and ".." not in value and "://" not in value, "Unsafe path token.")
    _check("/" not in value, "Unsafe path token.")


def _parse_hms(token: str) -> int:
    if (m := _HMS_RE.match(token)) is None:
        raise ValueError("Invalid elapsed time format.")
    return int(m.group(1)) * 3600 + int(m.group(2)) * 60 + int(m.group(3))


def _parse_float(token: str) -> float:
    _check(len(token) <= 64 and _FLOAT_RE.match(token) is not None, "Invalid numeric value.")
    val = float(token)
    _check(math.isfinite(val), "Non-finite numeric value is not permitted.")
    mantissa = token.split("e", 1)[0].split("E", 1)[0]
    if val == 0.0:
        _check(not any(ch in "123456789" for ch in mantissa), "Numeric underflow is not permitted.")
        return 0.0
    _check(abs(val) >= sys.float_info.min, "Subnormal numeric underflow is not permitted.")
    return val


def _parse_concentration(token: str) -> dict[str, Any] | None:
    if token == "":
        return None
    if len(token) > 66 or (m := _CONC_RE.match(token)) is None:
        raise ValueError("Invalid vendor concentration value.")
    return {"raw": token, "qualifier": m.group(1), "value": _parse_float(m.group(2))}


def _skip_blanks(lines: list[str], idx: int) -> int:
    while idx < len(lines) and lines[idx] == "":
        idx += 1
    return idx


def _parse_preamble(lines: list[str]) -> tuple[dict[str, Any], int]:
    seen, kept, idx = set(), {}, 0
    while idx < len(lines) and lines[idx] != "Procedure Details":
        if lines[idx] != "":
            cells = lines[idx].split("\t")
            _check(len(cells) == 2, "Malformed header metadata row.")
            key, val = cells
            _check(key not in seen, "Duplicate header metadata field.")
            seen.add(key)
            if key not in _DROP_PREAMBLE:
                _check(key in _KEEP_PREAMBLE, "Unsupported header metadata field.")
                if key in _PREAMBLE_RE:
                    _check(len(val) <= 64, "Metadata token exceeds supported length.")
                    _check(_PREAMBLE_RE[key][0].match(val) is not None, _PREAMBLE_RE[key][1])
                elif key != "Reader Type:" or val != "n/a":
                    _check_text(val, max_len=64)
                kept[key] = val
        idx += 1
    _check("Software Version" in kept and "Plate Number" in kept, "Missing required plate header.")
    _check(idx < len(lines) and lines[idx] == "Procedure Details", "Missing Procedure Details.")
    return {out: kept.get(src) for out, src in _PREAMBLE_MAP.items()}, idx + 1


def _parse_procedure(lines: list[str], idx: int) -> tuple[dict[str, Any], int]:
    idx = _skip_blanks(lines, idx)
    _check(idx + 2 < len(lines), "Truncated Procedure Details section.")
    _check(lines[idx].split("\t") == ["Plate Type", "96 WELL PLATE"], "Unsupported plate type.")
    kin, read = lines[idx + 1].split("\t"), lines[idx + 2].split("\t")
    _check(len(kin) == 2 and kin[0] == "Start Kinetic", "Missing Start Kinetic step.")
    if (km := _KINETIC_RE.match(kin[1])) is None:
        raise ValueError("Unsupported Start Kinetic parameters.")
    runtime_s, interval_s = _parse_hms(km.group(1)), _parse_hms(km.group(2))
    reads = int(km.group(3))
    _check(reads >= 1, "Declared kinetic read count must be positive.")
    _check(
        len(read) == 2 and read[0].strip() == "Read" and read[1] == "Absorbance Endpoint",
        "Unsupported read mode; only single kinetic Absorbance Endpoint is supported.",
    )
    idx, read_area, read_speed, wl = idx + 3, None, None, None
    while idx < len(lines) and lines[idx] != "End Kinetic":
        cells = lines[idx].split("\t")
        _check(len(cells) == 2 and cells[0] == "", "Unsupported procedure step in kinetic block.")
        if cells[1] == "Full Plate":
            _check(read_area is None, "Duplicate read area in Procedure Details.")
            read_area = cells[1]
        elif (wm := _WL_RE.match(cells[1])) is not None:
            _check(wl is None, "Multiple wavelengths are not supported.")
            wl = int(wm.group(1))
            _check(wl > 0, "Wavelength must be positive.")
        elif (sm := _SPEED_RE.match(cells[1])) is not None:
            _check(read_speed is None, "Duplicate read speed in Procedure Details.")
            read_speed = sm.group(1)
        else:
            raise ValueError("Unsupported kinetic read parameter in Procedure Details.")
        idx += 1
    _check(idx < len(lines) and lines[idx] == "End Kinetic", "Missing End Kinetic marker.")
    _check(read_area == "Full Plate" and wl is not None, "Incomplete kinetic procedure.")
    return {
        "plate_type": "96 WELL PLATE",
        "read_mode": "Absorbance Endpoint",
        "read_area": read_area,
        "wavelength_nm": wl,
        "read_speed": read_speed,
        "declared_runtime_seconds": runtime_s,
        "declared_interval_seconds": interval_s,
        "declared_reads": reads,
    }, idx + 1


def _parse_grid(lines: list[str], idx: int, *, wl: int | None) -> tuple[dict[str, Any], int]:
    is_layout = wl is None
    section = "Layout" if is_layout else "Results"
    l1_name, l2_name = (
        ("Well ID", "Conc/Dil") if is_layout else (f"Mean V [{wl}]", "[Concentration]")
    )
    idx = _skip_blanks(lines, idx)
    _check(idx + 1 < len(lines) and lines[idx] == section, f"Missing {section} section.")
    hdr = lines[idx + 1].split("\t")
    _check(len(hdr) == 13 and hdr[0] == "", f"Malformed {section} column header.")
    cols = hdr[1:]
    _check(len(set(cols)) == 12 and set(cols) == set(COLS_96), f"Invalid {section} columns.")
    idx, rows, seen, wells = idx + 2, [], set(), {}
    for _ in range(8):
        _check(idx + 1 < len(lines), f"Truncated {section} plate rows.")
        c1, c2 = lines[idx].split("\t"), lines[idx + 1].split("\t")
        _check(len(c1) == 14 and len(c2) == 14, f"Malformed {section} row width.")
        row_id = c1[0]
        _check(row_id in ROWS_96 and row_id not in seen, f"Invalid {section} row ID.")
        _check(c2[0] == "" and c1[13] == l1_name and c2[13] == l2_name, f"Unsupported {section}.")
        seen.add(row_id)
        rows.append(row_id)
        for j, col_id in enumerate(cols):
            v1, v2 = c1[j + 1], c2[j + 1]
            if is_layout:
                if v1 != "":
                    _check_text(v1)
                conc = None if v2 == "" else _parse_float(v2)
                _check(conc is None or conc >= 0.0, "Layout Conc/Dil cannot be negative.")
                wells[f"{row_id}{col_id}"] = {
                    "row": row_id,
                    "column_id": col_id,
                    "column": j + 2,
                    "well_id": v1 or None,
                    "conc_dil": conc,
                    "conc_dil_raw": v2 or None,
                    "well_id_line": idx + 1,
                    "conc_dil_line": idx + 2,
                }
            else:
                wells[f"{row_id}{col_id}"] = {
                    "row": row_id,
                    "column_id": col_id,
                    "column": j + 2,
                    "mean_v": None if v1 == "" else _parse_float(v1),
                    "mean_v_raw": v1 or None,
                    "mean_v_line": idx + 1,
                    "concentration": _parse_concentration(v2),
                    "concentration_line": idx + 2,
                }
        idx += 2
    _check(idx == len(lines) or lines[idx] == "", f"Unexpected extra rows in {section}.")
    out: dict[str, Any] = {"rows": rows, "columns": cols, "concentration_unit": None}
    if not is_layout:
        out.update(mean_v_label=l1_name, concentration_label=l2_name)
    out["wells"] = wells
    return out, idx


def _parse_kinetic(
    lines: list[str], idx: int, protocol: dict[str, Any], warnings: list[str]
) -> tuple[dict[str, Any], int]:
    wl = protocol["wavelength_nm"]
    idx = _skip_blanks(lines, idx)
    _check(idx < len(lines) and lines[idx] == str(wl), "Missing wavelength section.")
    idx = _skip_blanks(lines, idx + 1)
    _check(idx < len(lines), "Missing kinetic Time table header.")
    hdr_line, hdr = idx + 1, lines[idx].split("\t")
    _check(len(hdr) == 98 and hdr[0] == "Time", "Malformed kinetic Time header.")
    temp_damaged = hdr[1] == f"T\ufffd {wl}"
    _check(hdr[1] == f"T\u00b0 {wl}" or temp_damaged, "Unsupported kinetic temperature header.")
    well_names = hdr[2:]
    _check(len(set(well_names)) == 96 and set(well_names) == WELLS_96, "Invalid well header.")
    well_columns = [{"well": w, "column": c} for c, w in enumerate(well_names, 3)]
    idx, frames, prev_s = idx + 1, [], None
    while idx < len(lines) and lines[idx] != "":
        cells = lines[idx].split("\t")
        _check(len(cells) == 98, "Truncated or trailing columns in kinetic data row.")
        _check((len(frames) + 1) * 96 <= MAX_WELL_FRAMES, "Kinetic reading count exceeds limit.")
        elapsed = _parse_hms(cells[0])
        _check(prev_s is None or elapsed > prev_s, "Kinetic timestamps must strictly increase.")
        prev_s = elapsed
        _check(not temp_damaged or cells[1] == "", "Damaged temperature header needs blank temps.")
        temperature = None if cells[1] == "" else _parse_float(cells[1])
        pairs = [
            (None, "missing")
            if v == ""
            else (None, "overflow")
            if v in OVERFLOW_TOKENS
            else (_parse_float(v), "value")
            for v in cells[2:]
        ]
        frames.append(
            {
                "line": idx + 1,
                "time": cells[0],
                "tokens": cells[2:],
                "elapsed_seconds": elapsed,
                "temperature": temperature,
                "values": [v for v, _ in pairs],
                "states": [s for _, s in pairs],
            }
        )
        idx += 1
    _check(len(frames) >= 1, "Kinetic section contains no measurement rows.")
    if temp_damaged:
        warnings.append("damaged_temperature_header_replacement_char")
    deltas = [
        frames[i]["elapsed_seconds"] - frames[i - 1]["elapsed_seconds"]
        for i in range(1, len(frames))
    ]
    unique_deltas = sorted(set(deltas))
    uniform_s = unique_deltas[0] if len(unique_deltas) == 1 else None
    matches_reads = len(frames) == protocol["declared_reads"]
    matches_interval: bool | None = (
        None if len(frames) < 2 else uniform_s == protocol["declared_interval_seconds"]
    )
    if not matches_reads:
        warnings.append("declared_and_observed_read_count_differ")
    if matches_interval is False:
        warnings.append("declared_and_observed_interval_differ")
    if frames[-1]["elapsed_seconds"] > protocol["declared_runtime_seconds"]:
        warnings.append("recorded_after_declared_runtime")
    return {
        "wavelength_nm": wl,
        "signal_kind": "absorbance",
        "header_line": hdr_line,
        "time_column": 1,
        "temperature_column": 2,
        "temperature_header_damaged": temp_damaged,
        "well_columns": well_columns,
        "timing": {
            "actual_frame_count": len(frames),
            "actual_first_seconds": frames[0]["elapsed_seconds"],
            "actual_last_seconds": frames[-1]["elapsed_seconds"],
            "actual_interval_seconds": uniform_s,
            "actual_unique_intervals_seconds": unique_deltas,
            "matches_declared_reads": matches_reads,
            "matches_declared_interval": matches_interval,
        },
        "frames": frames,
    }, idx


def _parse_curve_footnote(lines: list[str], idx: int) -> dict[str, Any]:
    idx = _skip_blanks(lines, idx)
    if idx == len(lines):
        return {"present": False, "row_count": 0}
    _check(lines[idx] == "Curve Fitting Results", "Unexpected trailing content after Results.")
    idx = _skip_blanks(lines, idx + 1)
    _check(idx < len(lines), "Truncated Curve Fitting Results footnote.")
    hdr_line, hdr = idx + 1, lines[idx].split("\t")
    _check(
        len(hdr) >= 2 and hdr[0] == "Curve Name" and hdr[1] == "Curve Formula",
        "Malformed Curve Fitting Results header.",
    )
    idx, row_count = idx + 1, 0
    while idx < len(lines) and lines[idx] != "":
        _check(len(lines[idx].split("\t")) == len(hdr), "Malformed Curve Fitting Results row.")
        row_count += 1
        idx += 1
    _check(row_count >= 1, "Empty Curve Fitting Results footnote.")
    _check(_skip_blanks(lines, idx) == len(lines), "Unexpected trailing content after footnote.")
    return {"present": True, "header_line": hdr_line, "row_count": row_count}


def parse_gen5(data: bytes) -> dict[str, Any]:
    """Parse one Gen5 3.x 96-well full-plate kinetic absorbance tab-delimited export."""
    _check(isinstance(data, bytes), "Input must be bytes.")
    _check(0 < len(data) <= MAX_BYTES, "Input size is empty or exceeds 8 MiB limit.")
    _check(b"\x00" not in data, "Binary NUL bytes are not permitted.")
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        raise ValueError("Input must be valid UTF-8 text.") from None
    text = text.removeprefix("\ufeff").replace("\r\n", "\n")
    _check("\r" not in text, "Bare carriage return line endings are not permitted.")
    _check(
        not any((ord(ch) < 32 and ch not in "\t\n") or ord(ch) == 127 for ch in text),
        "Control characters are not permitted.",
    )
    _check(text.count("\n") <= 8192, "Too many lines in plate export.")
    lines, warnings = text.split("\n"), []
    _check(all(len(line) <= 16_384 for line in lines), "Plate export line is too long.")
    metadata, idx = _parse_preamble(lines)
    protocol, idx = _parse_procedure(lines, idx)
    layout, idx = _parse_grid(lines, idx, wl=None)
    kinetic, idx = _parse_kinetic(lines, idx, protocol, warnings)
    vendor_results, idx = _parse_grid(lines, idx, wl=protocol["wavelength_nm"])
    curve_footnote = _parse_curve_footnote(lines, idx)
    _check(
        text.count("\ufffd") == int(kinetic["temperature_header_damaged"]),
        "Unexpected replacement character in input.",
    )
    return {
        "profile": PROFILE_ID,
        "metadata": metadata,
        "protocol": protocol,
        "layout": layout,
        "kinetic": kinetic,
        "vendor_results": vendor_results,
        "curve_footnote": curve_footnote,
        "warnings": warnings,
    }
