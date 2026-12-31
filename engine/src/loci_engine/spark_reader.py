"""Bounded pure-stdlib reader for Tecan SparkControl V2.3 endpoint CSV exports."""

from __future__ import annotations

import csv
import math
import re
import sys
from dataclasses import dataclass

__all__ = ["Sample", "Signal", "parse_spark"]

MAX_BYTES = 2 * 1024 * 1024
MAX_LINES = 8_192
MAX_LINE_CHARS = 4_096
MAX_FIELD_CHARS = 1_024
MAX_BLOCKS = 32
MAX_READING_ABS = 1e9
MAX_TIME_MS = 2_147_483_647

_EXPECTED_FIELDS = 7
_EMPTY_ROW = ("", "", "", "", "", "", "")
_PLATE_AREA = "A1-H12"
_ABSORBANCE = "Absorbance"
_FLUOR_TOP = "Fluorescence Top Reading"
_SUPPORTED_MODES = frozenset({_ABSORBANCE, _FLUOR_TOP})
_OPTICS_KINDS = frozenset({"Monochromator", "Filter"})
_ROW_MAJOR_WELLS = tuple(f"{r}{c}" for r in "ABCDEFGH" for c in range(1, 13))
_WELLS_96 = frozenset(_ROW_MAJOR_WELLS)
_TABLE_HEADER = ("<>", "Value", "Time [ms]", "", "", "", "")
_ACTIONS_HEADER = ("List of actions in this measurement script:", "", "", "", "", "", "")
_PLATE_SCOPE_ROW = ("Plate", "", "", "", "", "", "")
_PLATE_LAYOUT_ROW = ("Plate layout", "", "", "", "", "", "")
_PLATE_AREA_ROW = ("Plate area", "", "", "", _PLATE_AREA, "", "")
_APP_ROW = ("Application: SparkControl", "", "", "", "V2.3", "", "")

_PREAMBLE_REQUIRED = frozenset({"Date:", "Time:", "System", "User", "Plate"})
_PREAMBLE_ALLOWED = _PREAMBLE_REQUIRED | frozenset(
    {"Lid lifter", "Humidity Cassette", "Smooth mode"}
)
_PREAMBLE_NONEMPTY = frozenset({"Date:", "Time:", "Plate"})
_PREAMBLE_DIGIT_KEYS = frozenset({"Date:", "Time:"})

_NUM_RE = re.compile(r"^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$", re.ASCII)
_UINT_RE = re.compile(r"^(?:0|[1-9][0-9]*)$", re.ASCII)
_DIGIT_RE = re.compile(r"[0-9]", re.ASCII)
_FORBIDDEN_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069\ufffd]")
_CSV_RE = re.compile(r'^(?:"(?:[^"]|"")*"|[^",]*)(?:,(?:"(?:[^"]|"")*"|[^",]*))*$')


@dataclass(frozen=True)
class Sample:
    """Single well measurement recorded in a SparkControl endpoint block."""

    line: int
    token: str
    value: float | None
    state: str
    time_ms: int


@dataclass(frozen=True)
class Signal:
    """Single physical 96-well endpoint block in a SparkControl V2.3 export."""

    parameters: tuple[tuple[str, int], ...]
    cells: tuple[Sample, ...]

    @property
    def settings(self):
        values = dict(self.parameters)
        return {**values, "direction": "TOP"} if "gain" in values else values

    @property
    def wavelengths_nm(self):
        values = self.settings
        if "wavelength_nm" in values:
            return (values["wavelength_nm"],)
        return values["excitation_nm"], values["emission_nm"]

    @property
    def gain(self):
        return self.settings.get("gain")


def _req(cond: bool, msg: str) -> None:
    if not cond:
        raise ValueError(msg)


def _decode_rows(data: bytes) -> list[tuple[str, ...]]:
    _req(isinstance(data, bytes), "Spark input must be raw bytes.")
    _req(0 < len(data) <= MAX_BYTES, "Spark input is empty or exceeds maximum allowed size.")
    bad_bom = data.startswith((b"\xff\xfe", b"\xfe\xff", b"\x00\x00\xfe\xff")) or b"\x00" in data
    _req(not bad_bom, "Unsupported Spark text encoding.")
    raw = data.removeprefix(b"\xef\xbb\xbf")
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        raise ValueError("Spark input is not valid UTF-8 text.") from None
    _req("\ufeff" not in text, "Unexpected byte order mark in Spark export.")
    _req(not _FORBIDDEN_RE.search(text), "Spark input contains unsupported control characters.")
    text = text.replace("\r\n", "\n")
    _req("\r" not in text and bool(text.strip()), "Spark input is empty or contains bare CR.")
    text = text.removesuffix("\n")
    _req(text.count("\n") < MAX_LINES, "Spark export exceeds maximum allowed line count.")
    lines = text.split("\n")
    rows: list[tuple[str, ...]] = []
    for line in lines:
        _req(len(line) <= MAX_LINE_CHARS, "Spark export line exceeds maximum allowed length.")
        if '"' not in line:
            fields = line.split(",")
        else:
            _req(bool(_CSV_RE.fullmatch(line)), "Malformed or multiline CSV row in Spark export.")
            fields = next(csv.reader([line], strict=True))
        _req(len(fields) == _EXPECTED_FIELDS, "Spark export row must contain exactly 7 CSV fields.")
        _req(
            all(len(field) <= MAX_FIELD_CHARS for field in fields),
            "Spark export field exceeds maximum allowed length.",
        )
        rows.append(tuple(fields))
    return rows


def _parse_uint(token: str, *, low: int, high: int, msg: str) -> int:
    _req(len(token) <= 16 and bool(_UINT_RE.fullmatch(token)), msg)
    val = int(token)
    _req(low <= val <= high, msg)
    return val


def _parse_float(token: str, *, low: float, high: float, msg: str) -> float:
    _req(len(token) <= 64 and bool(_NUM_RE.fullmatch(token)), msg)
    val = float(token)
    _req(math.isfinite(val), "Non-finite numeric value is not permitted in Spark export.")
    mantissa = token.split("e", 1)[0].split("E", 1)[0]
    if val == 0.0:
        _req(not any(ch in "123456789" for ch in mantissa), "Numeric underflow in Spark export.")
        return 0.0
    _req(abs(val) >= sys.float_info.min, "Subnormal numeric underflow in Spark export.")
    _req(low <= val <= high, msg)
    return val


def _is_kv4(row: tuple[str, ...]) -> bool:
    return row[1:4] == ("", "", "") and row[5:] == ("", "")


def _is_kv45(row: tuple[str, ...]) -> bool:
    return row[1:4] == ("", "", "") and row[6] == ""


def _require_blank_sep(rows: list[tuple[str, ...]], idx: int, msg: str) -> int:
    _req(idx < len(rows) and rows[idx] == _EMPTY_ROW, msg)
    while idx < len(rows) and rows[idx] == _EMPTY_ROW:
        idx += 1
    return idx


def _parse_preamble(rows: list[tuple[str, ...]]) -> tuple[str, int]:
    _req(len(rows) >= 4, "Truncated SparkControl V2.3 header.")
    _req(
        rows[0][0].startswith("Method name:") and rows[0][1:] == ("", "", "", "", "", ""),
        "Missing or malformed Method name header in Spark export.",
    )
    _req(rows[1] == _APP_ROW, "Choose a SparkControl V2.3 endpoint CSV.")
    _req(
        rows[2][0] == "Device: Spark"
        and _is_kv4(rows[2])
        and rows[2][4].startswith("Serial number:"),
        "Unsupported or malformed Spark device header.",
    )
    _req(
        rows[3][0] == "Firmware:" and _is_kv4(rows[3]) and bool(rows[3][4].strip()),
        "Missing or malformed Firmware header in Spark export.",
    )
    idx = _require_blank_sep(rows, 4, "Missing blank separator after Spark device header.")
    seen: set[str] = set()
    plate = ""
    while idx < len(rows) and rows[idx] != _EMPTY_ROW:
        row = rows[idx]
        key, val = row[0], row[4]
        _req(
            _is_kv4(row) and key in _PREAMBLE_ALLOWED and key not in seen,
            "Unsupported, malformed, or duplicate run header field in Spark export.",
        )
        if key in _PREAMBLE_NONEMPTY:
            _req(bool(val.strip()), "Required Spark run header value is empty.")
        if key in _PREAMBLE_DIGIT_KEYS:
            _req(bool(_DIGIT_RE.search(val)), "Malformed date or time header in Spark export.")
        if key == "Plate":
            plate = val
        seen.add(key)
        idx += 1
    _req(_PREAMBLE_REQUIRED.issubset(seen), "Missing required run header fields in Spark export.")
    return plate, _require_blank_sep(rows, idx, "Missing blank separator before Spark action list.")


def _parse_actions(rows: list[tuple[str, ...]], idx: int) -> tuple[list[tuple[str, str]], int]:
    _req(idx + 2 < len(rows), "Truncated Spark measurement action list.")
    _req(rows[idx] == _ACTIONS_HEADER, "Missing Spark measurement action list heading.")
    _req(
        rows[idx + 1] == _PLATE_SCOPE_ROW,
        "Choose a single-plate Spark endpoint CSV.",
    )
    idx += 2
    actions: list[tuple[str, str]] = []
    while idx < len(rows) and rows[idx] != _EMPTY_ROW:
        row = rows[idx]
        mode, name = row[1], row[6]
        _req(
            row[0] == ""
            and mode in _SUPPORTED_MODES
            and row[2:6] == ("", "", "", "")
            and bool(name.strip()),
            "Unsupported or malformed measurement action in Spark script list.",
        )
        actions.append((mode, name))
        _req(len(actions) <= MAX_BLOCKS, "Spark export exceeds maximum of 32 measurement blocks.")
        idx += 1
    _req(len(actions) >= 1, "Spark measurement action list must declare at least one block.")
    idx = _require_blank_sep(rows, idx, "Missing blank separator after Spark action list.")
    return actions, idx


def _parse_plate_layout(rows: list[tuple[str, ...]], idx: int, plate: str) -> int:
    _req(idx + 3 < len(rows), "Truncated Spark plate layout section.")
    _req(
        rows[idx][0] == "Name" and _is_kv4(rows[idx]) and bool(rows[idx][4].strip()),
        "Missing or malformed plate Name in Spark layout section.",
    )
    _req(plate.startswith("[" + rows[idx][4] + "]"), "Plate identifier and layout disagree.")
    _req(rows[idx + 1] == _PLATE_LAYOUT_ROW, "Missing Plate layout heading in Spark export.")
    _req(rows[idx + 2] == _PLATE_AREA_ROW, "Choose a full Spark plate from A1 to H12.")
    return _require_blank_sep(rows, idx + 3, "Missing blank separator after Spark plate layout.")


# Source field, unit and accepted integer range. Preserve these settings with
# the original signal so two readings with the same gain remain distinguishable.
_COMMON = {
    "flashes": ("Number of flashes", "", 1, 100_000),
    "settle_ms": ("Settle time", "ms", 0, 10_000_000),
}
_ABS = {**_COMMON, "wavelength_nm": ("Measurement wavelength", "nm", 1, 10_000)}
_FL = {
    **_COMMON,
    "excitation_nm": ("Excitation wavelength", "nm", 1, 10_000),
    "emission_nm": ("Emission wavelength", "nm", 1, 10_000),
    "excitation_bandwidth_nm": ("Excitation bandwidth", "nm", 1, 1000),
    "emission_bandwidth_nm": ("Emission bandwidth", "nm", 1, 1000),
    "gain": ("Gain", "Manual", 0, 255),
    "integration_us": ("Integration time", "µs", 1, 10_000_000),
    "lag_us": ("Lag time", "µs", 0, 10_000_000),
    "z_position_um": ("Z-Position", "µm", 0, 100_000),
}


def validate_signals(signals):
    """Only numeric acquisition parameters and a fixed reading direction may be saved."""
    _req(isinstance(signals, list) and 1 <= len(signals) <= MAX_BLOCKS, "Invalid plate signals.")
    for settings in signals:
        _req(isinstance(settings, dict), "Invalid signal settings.")
        schema = _ABS if "wavelength_nm" in settings else _FL
        keys = set(schema)
        if schema is _FL:
            _req(settings.get("direction") == "TOP", "Invalid fluorescence direction.")
            keys.add("direction")
        _req(set(settings) == keys, "Unexpected signal settings.")
        for field, (label, _, low, high) in schema.items():
            n = settings[field]
            _req(type(n) is int and low <= n <= high, f"Invalid {label} in signal settings.")


def _parse_block_settings(rows, idx, mode):
    settings = {}
    while idx < len(rows) and rows[idx] != _EMPTY_ROW:
        row = rows[idx]
        _req(_is_kv45(row) and row[0] not in settings, "Invalid or duplicate block setting.")
        settings[row[0]] = (row[4], row[5])
        idx += 1
    _req(settings.pop("Part of Plate", None) == (_PLATE_AREA, ""), "Choose an A1-H12 plate.")
    schema = _ABS if mode == _ABSORBANCE else _FL
    values = {}
    for field, (label, unit, low, high) in schema.items():
        raw, printed = settings.pop(label, ("", None))
        _req(printed == unit, f"Check the {label} field and its unit in the Spark export.")
        values[field] = _parse_uint(
            raw, low=low, high=high, msg=f"Invalid {label} in Spark export."
        )
    if mode == _FLUOR_TOP:
        for label in ("Excitation", "Emission"):
            value, unit = settings.pop(label, ("", None))
            _req(not unit and value in _OPTICS_KINDS, "Unsupported fluorescence optics mode.")
        for label in ("Mirror", "Z-Position mode"):
            value, unit = settings.pop(label, ("", None))
            _req(not unit and bool(value.strip()), f"Check {label} in the Spark export.")
    _req(not settings, "Unexpected measurement block settings in Spark export.")
    return tuple(values.items()), idx


def _parse_sample_row(row: tuple[str, ...], line_no: int) -> tuple[str, Sample]:
    well, token, time_tok = row[0], row[1], row[2]
    _req(
        well in _WELLS_96 and row[3:] == ("", "", "", ""),
        "Invalid well address or unexpected extra columns in Spark measurement row.",
    )
    time_ms = _parse_uint(
        time_tok, low=0, high=MAX_TIME_MS, msg="Invalid well Time [ms] value in Spark export."
    )
    if token == "":
        return well, Sample(line=line_no, token="", value=None, state="missing", time_ms=time_ms)
    if token == "OVER":
        return well, Sample(
            line=line_no, token="OVER", value=None, state="overflow", time_ms=time_ms
        )
    val = _parse_float(
        token,
        low=-MAX_READING_ABS,
        high=MAX_READING_ABS,
        msg="Invalid or out-of-range well measurement value in Spark export.",
    )
    return well, Sample(line=line_no, token=token, value=val, state="value", time_ms=time_ms)


def _parse_block(
    rows: list[tuple[str, ...]], idx: int, expected_mode: str, expected_name: str
) -> tuple[Signal, int]:
    _req(idx + 2 < len(rows), "Truncated measurement block in Spark export.")
    mode_row, name_row = rows[idx], rows[idx + 1]
    _req(
        mode_row[0] == "Mode" and mode_row[2:] == ("", "", "", "", ""),
        "Missing or malformed Mode row in Spark measurement block.",
    )
    _req(
        name_row[0] == "Name" and name_row[2:] == ("", "", "", "", ""),
        "Missing or malformed Name row in Spark measurement block.",
    )
    _req(
        mode_row[1] == expected_mode and name_row[1] == expected_name,
        "Spark measurement block Mode or Name does not match script action order.",
    )
    parameters, idx = _parse_block_settings(rows, idx + 2, expected_mode)
    idx = _require_blank_sep(rows, idx, "Missing blank separator before Spark block Start Time.")

    _req(idx + 2 < len(rows), "Truncated Start Time or Temperature header in Spark block.")
    start_row, temp_row = rows[idx], rows[idx + 1]
    _req(
        start_row[0] == "Start Time"
        and _is_kv4(start_row)
        and bool(_DIGIT_RE.search(start_row[4])),
        "Missing or malformed Start Time row in Spark measurement block.",
    )
    _req(
        temp_row[0] == "Temperature" and _is_kv45(temp_row) and temp_row[5] == "\u00b0C",
        "Missing or malformed Temperature header or unit in Spark measurement block.",
    )
    _parse_float(
        temp_row[4],
        low=-50.0,
        high=150.0,
        msg="Invalid or out-of-range Temperature value in Spark measurement block.",
    )
    idx = _require_blank_sep(rows, idx + 2, "Missing blank separator before Spark data table.")

    _req(idx < len(rows) and rows[idx] == _TABLE_HEADER, "Missing or malformed Spark table header.")
    idx += 1

    by_well: dict[str, Sample] = {}
    while idx < len(rows) and rows[idx] != _EMPTY_ROW:
        well, sample = _parse_sample_row(rows[idx], idx + 1)
        _req(well not in by_well, "Duplicate well address in Spark measurement block.")
        by_well[well] = sample
        idx += 1
    _req(len(by_well) == 96, "Spark measurement block must contain all 96 wells A1-H12.")

    idx = _require_blank_sep(rows, idx, "Missing blank separator before Spark block End Time.")
    _req(idx < len(rows), "Missing End Time row in Spark measurement block.")
    end_row = rows[idx]
    _req(
        end_row[0] == "End Time" and _is_kv4(end_row) and bool(_DIGIT_RE.search(end_row[4])),
        "Missing or malformed End Time row in Spark measurement block.",
    )
    cells = tuple(by_well[well] for well in _ROW_MAJOR_WELLS)
    return Signal(parameters, cells), idx + 1


def parse_spark(data: bytes) -> tuple[Signal, ...]:
    """Parse a SparkControl V2.3 full-plate endpoint CSV export into ordered Signal blocks."""
    rows = _decode_rows(data)
    plate, idx = _parse_preamble(rows)
    actions, idx = _parse_actions(rows, idx)
    idx = _parse_plate_layout(rows, idx, plate)

    signals: list[Signal] = []
    for block_i, (mode, name) in enumerate(actions):
        if block_i > 0:
            idx = _require_blank_sep(rows, idx, "Missing blank separator between Spark blocks.")
        signal, idx = _parse_block(rows, idx, mode, name)
        signals.append(signal)

    _req(idx == len(rows), "Unexpected trailing data after final Spark measurement block.")
    return tuple(signals)
