"""Bounded pure-stdlib reader for Revvity Kaleido single-endpoint CSV_PLATE exports."""

from __future__ import annotations

import csv
import math
import re
import sys
from typing import Any

__all__ = ["parse_kaleido"]

MAX_BYTES, MAX_LINES, MAX_LINE_CHARS = 2 * 1024 * 1024, 10_000, 16_384
_NUM_RE = re.compile(r"^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$", re.ASCII)
_INT_RE = re.compile(r"^[1-9][0-9]*$", re.ASCII)
_FORBIDDEN_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069\ufffd]")
_CSV_RE = re.compile(r'^(?:"(?:[^"]|"")*"|[^",]*)(?:,(?:"(?:[^"]|"")*"|[^",]*))*$')
_V2_VER_RE = re.compile(r"^Kaleido 2\.0(?:\.[0-9]+)*$", re.ASCII)
_V3_VER_RE = re.compile(r"^Kaleido 3\.0(?:\.[0-9]+)*$", re.ASCII)
_V2_XSLT_RE = re.compile(r"^ and xslt version [0-9]+(?:\.[0-9]+)*$", re.ASCII)
_V2_OP_RE = re.compile(r"^ABS mono(?: [1-9][0-9]*)?$", re.ASCII)
_V3_OP_RE = re.compile(r"^Fluorescence intensity(?: [1-9][0-9]*)?$", re.ASCII)
_SHAPES = {12: (tuple("ABCDEFGH"), tuple(map(str, range(1, 13)))),
           24: (tuple("ABCDEFGHIJKLMNOP"), tuple(map(str, range(1, 25))))}  # fmt: skip
_V3_HDR = (
    "Barcode", "Repeat", "Loop no", "Well scan x", "Well scan y",
    "Exc wl / filter", "Ems wl", "TRF Window", "Analysis Parameter", "Label-free Parameter",
)  # fmt: skip
_FREE_META = frozenset({
    "Instrument Serial Number", "Measurement Finished", "Measurement Signature",
    "Measurement Started", "Plate Type Date", "Plate Type Name", "Plate Type Owner",
    "Plate Type Signature", "Protocol Name", "Protocol Owner", "Protocol Signature",
    "Sequence Executed By", "Export Path", "File Name",
})  # fmt: skip
_V2_MEAS = frozenset({
    "Meas", "Tech", "Exc. filter [nm]", "Excitation wavelength [nm]", "Measurement mode",
    "Measurement height [mm]", "Number of flashes", "Number of flashes integrated", "Flash power",
})  # fmt: skip
_V3_MEAS = frozenset({
    "Operation", "Measurement Mode", "Excitation / Emission", "Excitation Wavelength [nm]",
    "Emission Wavelength [nm]", "Measurement Height [mm]", "Number of Flashes",
    "Number of Flashes integrated", "Flash Power",
})  # fmt: skip
_V3_PP = frozenset({"Export Format", "Format Options", "Export Path", "File Name"})
_BLOCKED = ("Exported with ", "EnSight Results from", "Results for ", "Result for ")


def _req(cond: bool, msg: str) -> None:
    if not cond:
        raise ValueError(msg)


def _decode_lines(data: bytes) -> list[str]:
    _req(isinstance(data, bytes), "Kaleido input must be raw bytes.")
    _req(0 < len(data) <= MAX_BYTES, "Kaleido input is empty or exceeds size limit.")
    bad = data.startswith((b"\xff\xfe", b"\xfe\xff", b"\x00\x00\xfe\xff")) or b"\x00" in data
    _req(not bad, "Unsupported Kaleido text encoding.")
    try:
        text = (data[3:] if data.startswith(b"\xef\xbb\xbf") else data).decode("utf-8")
    except UnicodeDecodeError:
        raise ValueError("Kaleido input is not valid UTF-8 text.") from None
    _req(not _FORBIDDEN_RE.search(text), "Kaleido input contains unsupported control characters.")
    text = text.replace("\r\n", "\n")
    _req("\r" not in text and bool(text.strip()), "Kaleido input is empty or has bare CR.")
    _req(text.count("\n") <= MAX_LINES, "Too many lines in Kaleido export.")
    lines = text.split("\n")
    lines = lines[:-1] if lines and lines[-1] == "" else lines
    ok_lim = len(lines) <= MAX_LINES and all(len(line) <= MAX_LINE_CHARS for line in lines)
    _req(ok_lim, "Kaleido input exceeds line or line-length limits.")
    return lines


def _csv_fields(line: str) -> list[str]:
    if '"' not in line:
        return line.split(",")
    _req(bool(_CSV_RE.fullmatch(line)), "Malformed CSV quoting in Kaleido export.")
    return next(csv.reader([line], strict=True))


def _parse_float(token: str, *, positive: bool = False) -> float:
    _req(len(token) <= 128 and bool(_NUM_RE.fullmatch(token)), "Invalid numeric value in Kaleido.")
    val = float(token)
    _req(math.isfinite(val), "Non-finite numeric value in Kaleido export.")
    _req(val != 0.0 or not re.search("[1-9]", token.lower().split("e", 1)[0]), "Numeric underflow.")
    val = 0.0 if val == 0.0 else val
    _req(val == 0 or abs(val) >= sys.float_info.min, "Subnormal reading in Kaleido export.")
    _req(not positive or (0 < val <= 99_999 and len(str(val)) <= 12), "Invalid Kaleido wavelength.")
    return val


def _dims(plate: dict[str, str], nrows: int, ncols: int, *, v3: bool) -> tuple[int, int, bool]:
    rt = plate.get("Number of Rows" if v3 else "Number of rows:", "")
    ct = plate.get("Number of Columns" if v3 else "Number of columns:", "")
    ok = len(rt) <= 16 and len(ct) <= 16 and _INT_RE.fullmatch(rt) and _INT_RE.fullmatch(ct)
    _req(bool(ok), "Invalid plate dimension metadata in Kaleido export.")
    d_rows, d_cols = int(rt), int(ct)
    rev = v3 and (nrows, ncols) == (16, 24) and (d_rows, d_cols) == (24, 16)
    _req((d_rows, d_cols) == (nrows, ncols) or rev, "Declared plate dimensions do not match grid.")
    return d_rows, d_cols, rev


def _skip(lines: list[str], idx: int) -> int:
    return next((i for i in range(idx, len(lines)) if lines[i] != ""), len(lines))


def _expect(lines: list[str], idx: int, expected: str, *, norm: bool = False) -> int:
    _req(idx < len(lines), "Truncated Kaleido export.")
    got = lines[idx].replace("\xa0", " ").strip() if norm else lines[idx]
    _req(got == expected, "Unexpected or missing section in Kaleido export.")
    return idx + 1


def _parse_grid(
    lines: list[str], idx: int, *, platemap_shape: tuple[int, int] | None = None
) -> tuple[int, tuple[Any, ...]]:
    _req(idx < len(lines), "Truncated Kaleido plate grid.")
    hdr = _csv_fields(lines[idx])
    trailing = len(hdr) in (14, 26) and hdr[-1] == ""
    body = hdr[:-1] if trailing else hdr
    ncols = len(body) - 1
    _req(ncols in _SHAPES and body[0] == "" and tuple(body[1:]) == _SHAPES[ncols][1], "Bad header.")
    rows = _SHAPES[ncols][0]
    nrows, exp_len = len(rows), ncols + 1 + int(trailing)
    _req(platemap_shape is None or (nrows, ncols) == platemap_shape, "Platemap shape mismatch.")
    _req(idx + 1 + nrows <= len(lines), "Truncated Kaleido plate grid rows.")
    values, states, src, tokens = [], [], [], []
    for off, label in enumerate(rows):
        cells = _csv_fields(lines[idx + 1 + off])
        ok = len(cells) == exp_len and (not trailing or cells[-1] == "") and cells[0] == label
        _req(ok, "Invalid or misaligned Kaleido plate row.")
        row_cells = cells[1 : ncols + 1]
        if platemap_shape is not None:
            _req(all(c == "-" for c in row_cells), "Unsupported non-empty Kaleido platemap.")
            continue
        parsed = [
            (None, "missing") if c == "" else (None, "overflow") if c == "Overflow"
            else (_parse_float(c), "measured")
            for c in row_cells
        ]  # fmt: skip
        values.append([v for v, _ in parsed])
        states.append([s for _, s in parsed])
        src.append(idx + 2 + off)
        tokens.append(row_cells)
    next_idx = idx + 1 + nrows
    _req(next_idx == len(lines) or lines[next_idx] == "", "Unexpected extra row after plate grid.")
    return next_idx, (idx + 1, nrows, ncols, values, states, src, tokens)


def _kv_section(
    lines: list[str], idx: int, heading: str, stop: str, *, sep_cols: int,
    allowed: frozenset[str] | None = None, subtable: str | None = None, tail: bool = False,
) -> tuple[int, dict[str, str]]:  # fmt: skip
    idx, out, seen, sep = _expect(lines, idx, heading), {}, set(), "," * sep_cols
    while idx < len(lines):
        line = lines[idx]
        if not line:
            idx += 1
            continue
        norm = line.replace("\xa0", " ").strip()
        if norm == stop or (tail and norm.startswith("Exported with ")):
            break
        _req(not norm.startswith(_BLOCKED), "Unexpected section inside Kaleido metadata.")
        if subtable is not None and line == subtable:
            idx += 1
            while idx < len(lines) and lines[idx] not in ("", stop):
                _req(not lines[idx].replace("\xa0", " ").strip().startswith(_BLOCKED), "Bad block.")
                idx += 1
            continue
        head, found, _ = line.partition(sep)
        if found and head.removesuffix(":") in _FREE_META and (allowed is None or head in allowed):
            _req(head not in seen, "Duplicate metadata field in Kaleido export.")
            seen.add(head)
            idx += 1
            continue
        cells = _csv_fields(line)
        _req(len(cells) == sep_cols + 1 and not any(cells[1:sep_cols]), "Malformed metadata row.")
        key, val = cells[0], cells[sep_cols]
        _req((allowed is None or key in allowed) and key not in seen, "Unsupported/duplicate key.")
        low = key.lower()
        is_rep = ("repeat" in low or "loop" in low) and not low.startswith("start plate repeat")
        _req(allowed is not None or not is_rep or val == "1", "Unsupported repeat/loop setting.")
        seen.add(key)
        out[key] = val
        idx += 1
    return idx, out


def _check_tail(lines: list[str], idx: int, *, version: str, allow_xslt: bool) -> None:
    idx = _skip(lines, idx)
    end = next((i for i in range(len(lines) - 1, -1, -1) if lines[i] != ""), -1)
    _req(idx <= end, "Missing Kaleido export footer.")
    prefix, footer = f"Exported with {version}", lines[end]
    tail = footer[len(prefix) :]
    xslt_ok = allow_xslt and footer.startswith(prefix) and bool(_V2_XSLT_RE.fullmatch(tail))
    _req(footer == prefix or xslt_ok, "Missing or mismatched Kaleido export footer.")
    if idx == end:
        return
    _req(lines[idx] == "Comments:", "Unexpected trailing section in Kaleido export.")
    for line in lines[idx + 1 : end]:
        norm = line.replace("\xa0", " ").strip()
        _req(not norm.startswith(_BLOCKED) and norm not in ("Platemap", "Comments:"), "Bad tail.")


def _result(
    ver: str, kind: str, exc: float, ems: float | None, direction: str | None,
    grid: tuple[Any, ...], d_rows: int, d_cols: int, rev: bool,
) -> dict[str, Any]:  # fmt: skip
    return {
        "software_version": ver, "signal_kind": kind, "excitation_nm": exc, "emission_nm": ems,
        "direction": direction, "rows": grid[1], "columns": grid[2], "header_line": grid[0],
        "declared_rows": d_rows, "declared_columns": d_cols, "dimensions_reversed": rev,
        "values": grid[3], "states": grid[4], "source_lines": grid[5], "tokens": grid[6],
    }  # fmt: skip


def _match_identifier(grid: str, metadata: str | None) -> None:
    # Compare the two private fields before projecting values or settings.
    # Real and virtual barcodes are both opaque. Never coerce leading zeros.
    _req(bool(grid.strip()) and grid == metadata, "Missing or conflicting plate identifier.")


def _parse_v2(lines: list[str], idx: int) -> dict[str, Any]:
    op = lines[idx].replace("\xa0", " ")[len("Results for ") :]
    _req(bool(_V2_OP_RE.fullmatch(op)), "Unsupported Kaleido 2.0 measurement technique.")
    idx = _skip(lines, idx + 1)
    _req(idx < len(lines), "Truncated Kaleido 2.0 header.")
    parts = _csv_fields(lines[idx])
    _req(len(parts) == 3 and parts[0].replace("\xa0", " ").startswith("Barcode:"), "Bad v2 header.")
    for part, want in zip(parts[1:], ("PlateRepeat", "WellRepeat"), strict=True):
        key, sep, val = part.replace("\xa0", " ").strip(" ").partition(":")
        _req(sep == ":" and key == want and val.strip(" ") == "1", "Unsupported v2 repeat.")
    idx, grid = _parse_grid(lines, _skip(lines, idx + 1))
    idx = _skip(lines, _expect(lines, _skip(lines, idx), "Analysis Result", norm=True))
    idx, basic = _kv_section(lines, idx, "Measurement Basic Information", "Plate Type", sep_cols=2)
    barcode = parts[0].removeprefix("Barcode:")
    if barcode.startswith((" ", "\xa0")):
        barcode = barcode[1:]
    _match_identifier(barcode, basic.get("Barcode:"))
    ver = basic.get("Software version:", "")
    _req(
        bool(_V2_VER_RE.fullmatch(ver))
        and len(ver) <= 64
        and basic.get("Number of plate repeats") == "1",
        "Bad v2.",
    )
    idx, plate = _kv_section(lines, idx, "Plate Type", "Platemap", sep_cols=2)
    d_rows, d_cols, _ = _dims(plate, grid[1], grid[2], v3=False)
    pm_idx = _expect(lines, _expect(lines, idx, "Platemap"), "Plate")
    idx, _ = _parse_grid(lines, pm_idx, platemap_shape=(grid[1], grid[2]))
    idx = _skip(lines, _expect(lines, _skip(lines, idx), "Operations:"))
    idx, meas = _kv_section(lines, idx, "Measurements:", "Analysis:", sep_cols=4, allowed=_V2_MEAS)
    ok_meas = (
        meas.get("Meas", "") == "" and meas.get("Tech") == op
        and meas.get("Exc. filter [nm]", "") == "" and meas.get("Measurement mode") == "Single"
    )  # fmt: skip
    _req(ok_meas, "Incompatible Kaleido 2.0 measurement metadata.")
    exc = _parse_float(meas.get("Excitation wavelength [nm]", ""), positive=True)
    _check_tail(lines, _expect(lines, idx, "Analysis:"), version=ver, allow_xslt=True)
    return _result(ver, "absorbance", exc, None, None, grid, d_rows, d_cols, False)


def _parse_v3(lines: list[str], idx: int) -> dict[str, Any]:
    ok_p = idx + 2 < len(lines) and lines[idx + 1].startswith("Protocol Name,")
    _req(ok_p and lines[idx + 2].startswith("Measurement Date,"), "Malformed Kaleido 3.0 preamble.")
    idx = _skip(lines, idx + 3)
    _req(idx + 2 < len(lines) and lines[idx].startswith("Result for "), "Missing v3 heading.")
    op = lines[idx][len("Result for ") :]
    _req(bool(_V3_OP_RE.fullmatch(op)), "Unsupported EnSight Kaleido 3.0 measurement technique.")
    hdr = _csv_fields(lines[idx + 1])
    trailing = len(hdr) == len(_V3_HDR) + 1 and hdr[-1] == ""
    _req(tuple(hdr[:-1] if trailing else hdr) == _V3_HDR, "Unsupported v3 result header.")
    qrow = _csv_fields(lines[idx + 2])
    ok_q = len(qrow) == len(hdr) and (not trailing or qrow[-1] == "")
    _req(ok_q and qrow[1] == "1" and not any(qrow[2:10]), "Unsupported v3 qualifier/repeat.")
    idx, grid = _parse_grid(lines, _skip(lines, idx + 3))
    idx, secs = _skip(lines, idx), {}
    for head, stop, sub in (
        ("Measurement Information", "Instrument Information", None),
        ("Instrument Information", "Protocol Information", None),
        ("Protocol Information", "Plate Type Information", None),
        ("Plate Type Information", "Platemap", "Plate Type Coordinates [mm]"),
    ):
        idx, secs[head] = _kv_section(lines, idx, head, stop, sep_cols=2, subtable=sub)
    _match_identifier(qrow[0], secs["Measurement Information"].get("Barcode"))
    ver = secs["Instrument Information"].get("Software Version", "")
    _req(
        bool(_V3_VER_RE.fullmatch(ver)) and len(ver) <= 64,
        "Unsupported EnSight Kaleido 3.0 software version.",
    )
    d_rows, d_cols, rev = _dims(secs["Plate Type Information"], grid[1], grid[2], v3=True)
    idx, _ = _parse_grid(lines, _expect(lines, idx, "Platemap"), platemap_shape=(grid[1], grid[2]))
    idx = _expect(lines, _skip(lines, idx), "Measurement Sequence")
    det, post = "Details of Measurement Sequence", "Post Processing Sequence"
    end_seq = next((i for i in range(idx, len(lines)) if lines[i] == det), len(lines))
    _req([x for x in lines[idx:end_seq] if x] == [op], "Unsupported v3 Measurement Sequence.")
    idx, meas = _kv_section(lines, end_seq, det, post, sep_cols=3, allowed=_V3_MEAS)
    direction = meas.get("Excitation / Emission")
    ok_m = meas.get("Operation") == op and meas.get("Measurement Mode") == "Single"
    _req(ok_m and direction in ("TOP", "BOTTOM"), "Incompatible v3 measurement metadata.")
    exc = _parse_float(meas.get("Excitation Wavelength [nm]", ""), positive=True)
    ems = _parse_float(meas.get("Emission Wavelength [nm]", ""), positive=True)
    idx = _skip(lines, _expect(lines, idx, post))
    idx, pp = _kv_section(lines, idx, "EXPORT", "Comments:", sep_cols=3, allowed=_V3_PP, tail=True)
    ok_pp = pp.get("Export Format") == "CSV_PLATE"
    _req(ok_pp and pp.get("Format Options", "Standard") == "Standard", "Unsupported v3 export.")
    _check_tail(lines, idx, version=ver, allow_xslt=False)
    return _result(ver, "fluorescence", exc, ems, direction, grid, d_rows, d_cols, rev)


def parse_kaleido(data: bytes) -> dict[str, Any]:
    """Parse a supported single-endpoint Kaleido 2.0/3.0 CSV_PLATE export."""
    lines = _decode_lines(data)
    idx = _skip(lines, 0)
    if lines[idx] == "EnSight Results from":
        return _parse_v3(lines, idx)
    if lines[idx].replace("\xa0", " ").startswith("Results for "):
        return _parse_v2(lines, idx)
    raise ValueError("Unrecognized Kaleido CSV_PLATE export signature.")
