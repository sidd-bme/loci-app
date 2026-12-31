"""Bounded pure-stdlib reader for NanoDrop One spectra and dsDNA summary exports."""

from __future__ import annotations

import math
import re
from decimal import Decimal, InvalidOperation
from typing import Any

__all__ = ["parse_nanodrop"]

MAX_BYTES = 8 * 1024 * 1024
MAX_MEASUREMENTS = 2048
MAX_TOTAL_POINTS = 250_000
MAX_POINTS_PER_TRACE = 32_000
MAX_LINE_CHARS = 65_536
MAX_LINES = 350_000
MAX_CALIBRATION_LINES = 64
_METRICS = {"A260", "A280", "A230", "A260/A230", "A260/A280"}

_NUMERIC_RE = re.compile(r"^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$", re.ASCII)
_FORBIDDEN_TEXT_RE = re.compile(
    r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069\ufffd]"
)

_SPECTRA_HEADER = ("Wavelength (nm)", "10mm Absorbance")

_NUCLEIC_ACID_HEADERS = frozenset(
    {
        "Nucleic Acid(ng/uL)",
        "Nucleic Acid(ng/\u00b5L)",
        "Nucleic Acid(ng/\u03bcL)",
    }
)
_CORRECTED_CONC_HEADERS = frozenset(
    {
        "Corrected (ng/uL)",
        "Corrected (ng/\u00b5L)",
        "Corrected (ng/\u03bcL)",
    }
)

_SUMMARY_PREFIX_EXACT: tuple[str | frozenset[str], ...] = (
    "Date",
    "Sample Name",
    _NUCLEIC_ACID_HEADERS,
    "A260/A280",
    "A260/A230",
    "A260",
    "A280",
    "Nucleic Acid Factor",
    "Baseline Correction (nm)",
    "Baseline Absorbance",
)

_SUMMARY_ACCLARO_TAIL_EXACT: tuple[str | frozenset[str], ...] = (
    _CORRECTED_CONC_HEADERS,
    "Corrected %CV",
    "Impurity 1",
    "Impurity 1 A260",
    "Impurity 1 %CV",
    "Impurity 1 mM",
    "Impurity 2",
    "Impurity 2 A260",
    "Impurity 2 %CV",
    "Impurity 2 mM",
    "Impurity 3",
    "Impurity 3 A260",
    "Impurity 3 %CV",
    "Impurity 3 mM",
)

_SUMMARY_TEXT_COLUMNS = frozenset({12, 16, 20})


def _decode_and_split(data: bytes) -> tuple[str, list[str]]:
    if not isinstance(data, bytes):
        raise ValueError("NanoDrop input must be raw bytes.")
    if not data:
        raise ValueError("NanoDrop input is empty.")
    if len(data) > MAX_BYTES:
        raise ValueError("NanoDrop input exceeds maximum allowed byte size.")

    if data.startswith((b"\xff\xfe\x00\x00", b"\x00\x00\xfe\xff")):
        raise ValueError("Unsupported NanoDrop text encoding.")

    try:
        if data.startswith(b"\xef\xbb\xbf"):
            encoding = "utf-8-sig"
            text = data[3:].decode("utf-8")
        elif data.startswith(b"\xff\xfe"):
            encoding = "utf-16-le"
            text = data[2:].decode("utf-16-le")
        elif data.startswith(b"\xfe\xff"):
            encoding = "utf-16-be"
            text = data[2:].decode("utf-16-be")
        else:
            if b"\x00" in data:
                raise ValueError("NanoDrop input contains NUL bytes without a UTF-16 BOM.")
            try:
                encoding = "utf-8"
                text = data.decode("utf-8")
            except UnicodeDecodeError:
                # Some exporters use a single Windows micro sign in the unit.
                # Do not guess the encoding of identifiers after corrupt UTF-8.
                if not data.replace(b"\xb5", b"").isascii():
                    raise ValueError("Export this run as UTF-8 or UTF-16 text.") from None
                encoding = "cp1252"
                text = data.decode("cp1252")
    except UnicodeDecodeError:
        raise ValueError("NanoDrop input could not be decoded as supported text.") from None

    if _FORBIDDEN_TEXT_RE.search(text):
        raise ValueError("NanoDrop input contains unsupported control characters.")

    text = text.replace("\r\n", "\n")
    if "\r" in text:
        raise ValueError("NanoDrop input contains unsupported bare carriage returns.")

    if not text or not text.strip():
        raise ValueError("NanoDrop input is empty.")

    lines = text.split("\n")
    if lines and lines[-1] == "":
        lines.pop()

    if len(lines) > MAX_LINES:
        raise ValueError("NanoDrop input exceeds maximum allowed line count.")

    for line in lines:
        if len(line) > MAX_LINE_CHARS:
            raise ValueError("NanoDrop input contains an overly long line.")

    return encoding, lines


def _parse_finite_float(token: str) -> float:
    if len(token) > 128 or not _NUMERIC_RE.fullmatch(token):
        raise ValueError("NanoDrop input contains an invalid numeric field.")
    value = float(token)
    if not math.isfinite(value):
        raise ValueError("NanoDrop input contains a non-finite numeric value.")
    if value == 0.0 and re.search("[1-9]", token.lower().split("e", 1)[0]):
        raise ValueError("An instrument reading is too small to store without changing it to zero.")
    return 0.0 if value == 0.0 else value


def exact_wavelength(token: str) -> float:
    """Keep decimal identity when exporting a wavelength through JSON numbers."""
    value = _parse_finite_float(token)
    if value <= 0.0:
        raise ValueError("NanoDrop wavelength must be strictly positive.")
    try:
        if Decimal(token) != Decimal(str(value)):
            raise ValueError("This wavelength needs more precision than Loci can preserve.")
    except InvalidOperation:
        raise ValueError("Invalid wavelength.") from None
    return value


def _split_csv_line(line: str) -> list[str]:
    fields: list[str] = []
    buf: list[str] = []
    i = 0
    n = len(line)
    in_quotes = False
    at_field_start = True

    while i < n:
        ch = line[i]
        if in_quotes:
            if ch == '"':
                if i + 1 < n and line[i + 1] == '"':
                    buf.append('"')
                    i += 2
                    continue
                in_quotes = False
                i += 1
                if i < n and line[i] != ",":
                    raise ValueError("Malformed CSV quoting in NanoDrop summary.")
                continue
            buf.append(ch)
            i += 1
            continue

        if ch == ",":
            fields.append("".join(buf))
            buf.clear()
            at_field_start = True
            i += 1
        elif ch == '"':
            if not at_field_start:
                raise ValueError("Malformed CSV quoting in NanoDrop summary.")
            in_quotes = True
            at_field_start = False
            i += 1
        else:
            buf.append(ch)
            at_field_start = False
            i += 1

    if in_quotes:
        raise ValueError("Unclosed CSV quote in NanoDrop summary.")

    fields.append("".join(buf))
    return fields


def _match_header_spec(cells: list[str], spec: tuple[str | frozenset[str], ...]) -> bool:
    for cell, expected in zip(cells, spec, strict=True):
        if isinstance(expected, frozenset):
            if cell not in expected:
                return False
        elif cell != expected:
            return False
    return True


def _match_summary_header(cells: list[str]) -> list[str] | None:
    trimmed = [cell.strip(" ") for cell in cells]
    if len(trimmed) == len(_SUMMARY_PREFIX_EXACT):
        if _match_header_spec(trimmed, _SUMMARY_PREFIX_EXACT):
            return trimmed
        return None
    full_len = len(_SUMMARY_PREFIX_EXACT) + len(_SUMMARY_ACCLARO_TAIL_EXACT)
    if len(trimmed) == full_len and (
        _match_header_spec(trimmed[:10], _SUMMARY_PREFIX_EXACT)
        and _match_header_spec(trimmed[10:], _SUMMARY_ACCLARO_TAIL_EXACT)
    ):
        return trimmed
    return None


def _is_spectra_header_line(line: str) -> bool:
    parts = line.split("\t")
    if len(parts) != 2:
        return False
    return (parts[0].strip(" "), parts[1].strip(" ")) == _SPECTRA_HEADER


def _check_names(sample, timestamp):
    if any(not field.strip() or len(field) > 256 or "\t" in field for field in (sample, timestamp)):
        raise ValueError("Check the sample name and measurement time in this run.")


def _parse_summary(
    lines: list[str],
    headers: list[str],
    delimiter: str,
    encoding: str,
) -> dict[str, Any]:
    end = len(lines)
    while end > 1 and not lines[end - 1].strip(" "):
        end -= 1

    if end <= 1:
        raise ValueError("NanoDrop summary contains no measurement rows.")

    header_len = len(headers)
    prefix_len = len(_SUMMARY_PREFIX_EXACT)
    measurements: list[dict[str, Any]] = []

    for row_num in range(2, end + 1):
        if len(measurements) >= MAX_MEASUREMENTS:
            raise ValueError("NanoDrop input exceeds maximum measurement count.")

        raw_line = lines[row_num - 1]
        if not raw_line.strip(" "):
            raise ValueError("NanoDrop summary contains an unexpected blank row.")

        cells = raw_line.split("\t") if delimiter == "\t" else _split_csv_line(raw_line)
        cell_count = len(cells)
        if cell_count != header_len and not (header_len == 24 and cell_count == prefix_len):
            raise ValueError("NanoDrop summary row has an unexpected column count.")

        timestamp = cells[0]
        sample = cells[1]
        _check_names(sample, timestamp)

        metrics: dict[str, str | None] = {}
        for col_idx in range(2, header_len):
            key = headers[col_idx]
            if col_idx >= cell_count:
                metrics[key] = None
                continue
            value_text = cells[col_idx].strip(" ")
            if value_text == "":
                metrics[key] = None
                continue
            if len(value_text) > 256 or "\t" in value_text:
                raise ValueError("Unexpected text in a reported result.")
            if col_idx not in _SUMMARY_TEXT_COLUMNS:
                _parse_finite_float(value_text)
            metrics[key] = value_text

        measurements.append(
            {
                "sample": sample,
                "timestamp": timestamp,
                "row": row_num,
                "columns": cell_count,
                "metrics": metrics,
                "points": [],
            }
        )

    return {
        "role": "summary",
        "encoding": encoding,
        "measurements": measurements,
    }


def _validate_calibration_line(line: str) -> bool:
    """Validate one calibration preamble line. Return True if it closes the preamble."""
    parts = line.split("\t")
    head = parts[0].strip(" ")
    if head == "//QSpecEnd:":
        if len(parts) > 2 or (len(parts) == 2 and parts[1].strip(" ") != ""):
            raise ValueError("Malformed NanoDrop calibration preamble line.")
        return True
    if head.startswith("//WLCalib:"):
        if len(parts) == 2 or (len(parts) == 3 and parts[2].strip(" ") == ""):
            value_text = parts[1].strip(" ")
        else:
            raise ValueError("Malformed NanoDrop calibration preamble line.")
        if not value_text:
            raise ValueError("Malformed NanoDrop calibration preamble line.")
        _parse_finite_float(value_text)
        return False
    raise ValueError("Unsupported calibration preamble directive in NanoDrop spectrum.")


def _parse_spectra(lines: list[str], encoding: str) -> dict[str, Any]:
    total_lines = len(lines)
    if not lines[0].strip(" "):
        raise ValueError("NanoDrop spectrum input has an unexpected leading blank line.")

    measurements: list[dict[str, Any]] = []
    total_points = 0
    idx = 0

    while idx < total_lines:
        if not lines[idx].strip(" "):
            idx += 1
            continue

        if len(measurements) >= MAX_MEASUREMENTS:
            raise ValueError("NanoDrop input exceeds maximum measurement count.")

        block_row = idx + 1
        if idx + 2 >= total_lines:
            raise ValueError("Truncated NanoDrop spectrum block header.")

        sample = lines[idx]
        timestamp = lines[idx + 1]
        header_line = lines[idx + 2]

        _check_names(sample, timestamp)
        if not _is_spectra_header_line(header_line):
            raise ValueError("Missing or invalid NanoDrop 10mm Absorbance header.")

        idx += 3

        calibration = []
        metric_rows = {}
        calib_closed = False
        while idx < total_lines and lines[idx].startswith("//"):
            if calib_closed:
                raise ValueError("Unexpected calibration line after NanoDrop preamble end.")
            if len(calibration) >= MAX_CALIBRATION_LINES:
                raise ValueError("NanoDrop calibration preamble exceeds maximum length.")
            calib_closed = _validate_calibration_line(lines[idx])
            if not calib_closed:
                name, value, *_ = lines[idx].split("\t")
                key = name.removeprefix("//WLCalib:").strip()
                if not key or len(key) > 64:
                    raise ValueError("Invalid wavelength calibration heading.")
                calibration.append([key, value.strip(), idx + 1])
            idx += 1

        metrics: dict[str, str | None] = {}
        points: list[list[float | int | None]] = []
        raw_values: list[str] = []
        prev_wavelength: float | None = None

        while idx < total_lines and lines[idx].strip(" "):
            row_num = idx + 1
            raw_line = lines[idx]
            if raw_line.startswith("//"):
                raise ValueError("Unexpected calibration line inside NanoDrop spectrum body.")

            parts = raw_line.split("\t")
            if len(parts) != 2:
                raise ValueError("Malformed NanoDrop spectrum data row.")

            left = parts[0].strip(" ")
            right = parts[1].strip(" ")

            if points or left not in _METRICS:
                wavelength = exact_wavelength(left)
                if prev_wavelength is not None and wavelength <= prev_wavelength:
                    raise ValueError("NanoDrop wavelength grid must be strictly increasing.")

                absorbance = None if right == "" else _parse_finite_float(right)

                if len(points) >= MAX_POINTS_PER_TRACE:
                    raise ValueError("NanoDrop spectrum exceeds maximum points per trace.")
                total_points += 1
                if total_points > MAX_TOTAL_POINTS:
                    raise ValueError("NanoDrop input exceeds maximum total spectral points.")

                points.append([wavelength, absorbance, row_num])
                raw_values.append(right)
                prev_wavelength = wavelength
            else:
                if left in metrics:
                    raise ValueError("Duplicate embedded metric label in NanoDrop spectrum.")
                metric_rows[left] = row_num
                if right == "":
                    metrics[left] = None
                else:
                    _parse_finite_float(right)
                    metrics[left] = right

            idx += 1

        if not points:
            raise ValueError("NanoDrop spectrum block contains no wavelength points.")

        measurements.append(
            {
                "sample": sample,
                "timestamp": timestamp,
                "row": block_row,
                "metric_rows": metric_rows,
                "calibration": calibration,
                "metrics": metrics,
                "points": points,
                "raw_values": raw_values,
            }
        )

    if not measurements:
        raise ValueError("NanoDrop spectrum input contains no measurements.")

    return {
        "role": "spectra",
        "encoding": encoding,
        "measurements": measurements,
    }


def parse_nanodrop(data: bytes) -> dict[str, Any]:
    """Parse a NanoDrop One 10mm Absorbance TSV or dsDNA summary CSV/TSV export."""
    encoding, lines = _decode_and_split(data)

    first_line = lines[0]
    tsv_summary = _match_summary_header(first_line.split("\t")) if "\t" in first_line else None
    csv_summary: list[str] | None = None
    if "," in first_line:
        try:
            csv_cells = _split_csv_line(first_line)
        except ValueError:
            csv_cells = None
        if csv_cells is not None:
            csv_summary = _match_summary_header(csv_cells)

    if tsv_summary is not None and csv_summary is not None:
        raise ValueError("NanoDrop input format is ambiguous.")
    if tsv_summary is not None:
        return _parse_summary(lines, tsv_summary, "\t", encoding)
    if csv_summary is not None:
        return _parse_summary(lines, csv_summary, ",", encoding)

    if (
        len(lines) >= 3
        and "\t" not in first_line
        and first_line.strip(" ")
        and "\t" not in lines[1]
        and lines[1].strip(" ")
        and _is_spectra_header_line(lines[2])
    ):
        return _parse_spectra(lines, encoding)

    raise ValueError(
        "Choose the NanoDrop One summary or 10 mm spectrum export. Wide tables are unsupported."
    )
