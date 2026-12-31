"""Bounded pure-stdlib reader for public RDML Data Exchange Standard (RDES) v1 TSV tables."""

from __future__ import annotations

import math
import re
import sys
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Literal

__all__ = [
    "MAX_BYTES",
    "MAX_LINE_CHARS",
    "MAX_NAME_CHARS",
    "MAX_POINTS_PER_ROW",
    "MAX_REACTIONS",
    "MAX_TM_CALLS",
    "MAX_TOTAL_READINGS",
    "SAMPLE_TYPES",
    "TARGET_TYPES",
    "Reaction",
    "Table",
    "recognize",
]

MAX_BYTES = 8 * 1024 * 1024
MAX_REACTIONS = 2048
MAX_POINTS_PER_ROW = 4096
MAX_TOTAL_READINGS = 250_000
MAX_LINE_CHARS = 65_536
MAX_NAME_CHARS = 128
MAX_NUMBER_CHARS = 64
MAX_CYCLE_CHARS = 12
MAX_TM_CALLS = 64

SAMPLE_TYPES = frozenset({"unkn", "ntc", "nac", "std", "ntp", "nrt", "pos", "opt"})
TARGET_TYPES = frozenset({"toi", "ref"})

_CANONICAL_PREFIX = ("Well", "Sample", "Sample Type", "Target", "Target Type", "Dye")
_TAB_PREFIX_LOWER = b"well\tsample\tsample type\ttarget\ttarget type\tdye"
_CSV_PREFIX_LOWER = b"well,sample,sample type,target,target type,dye"
_PREFIX_DELIMITERS = frozenset(b"\t,\r\n ")
_VALID_WELLS = frozenset(f"{row}{col}" for row in "ABCDEFGHIJKLMNOP" for col in range(1, 25))

_POS_INT_RE = re.compile(r"^[1-9][0-9]*$", re.ASCII)
_PLAIN_DECIMAL_RE = re.compile(r"^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$", re.ASCII)
_FAILED_CQ_RE = re.compile(r"^-1(?:\.0+)?$", re.ASCII)
_DRIVE_PREFIX_RE = re.compile(r"^[A-Za-z]:", re.ASCII)
_FORBIDDEN_LINE_RE = re.compile(
    r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069\ufeff\ufffd]"
)

_UTF_UNSUPPORTED_PREFIXES = tuple(
    bom + text.encode(enc)
    for bom, enc in (
        (b"\xff\xfe\x00\x00", "utf-32-le"),
        (b"\x00\x00\xfe\xff", "utf-32-be"),
        (b"\xff\xfe", "utf-16-le"),
        (b"\xfe\xff", "utf-16-be"),
    )
    for text in (
        "Well\tSample\tSample Type\tTarget\tTarget Type\tDye",
        "Well,Sample,Sample Type,Target,Target Type,Dye",
    )
)


@dataclass(frozen=True, slots=True)
class Reaction:
    """Immutable single reaction row from an RDES v1 table."""

    well: str
    sample: str
    sample_type: str
    target: str
    target_type: str
    dye: str
    row: int
    raw_call: str
    calls: tuple[float, ...]
    state: Literal["reported", "missing", "failed"]
    values: tuple[float | None, ...]
    raw_values: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class Table:
    """Immutable parsed RDES v1 amplification or melting table."""

    role: Literal["amplification", "melting"]
    encoding: Literal["utf-8", "utf-8-sig"]
    axis: tuple[int, ...] | tuple[float, ...]
    raw_axis: tuple[str, ...]
    rows: tuple[Reaction, ...]


def _matches_ascii_prefix(sample: bytes) -> bool:
    lowered = sample[:64].lower()
    for prefix in (_TAB_PREFIX_LOWER, _CSV_PREFIX_LOWER):
        if lowered.startswith(prefix):
            end = len(prefix)
            if end == len(lowered) or lowered[end] in _PREFIX_DELIMITERS:
                return True
    return False


def _detect_encoding(data: bytes) -> Literal["utf-8", "utf-8-sig"] | None:
    head = data[:256]
    if not head:
        return None

    for prefix in _UTF_UNSUPPORTED_PREFIXES:
        if head.startswith(prefix):
            raise ValueError("RDES input must be UTF-8 encoded.")

    if head.startswith(b"\xef\xbb\xbf"):
        encoding: Literal["utf-8", "utf-8-sig"] = "utf-8-sig"
        body = head[3:]
        if body.startswith(b"\xef\xbb\xbf"):
            unbommed = body
            while unbommed.startswith(b"\xef\xbb\xbf"):
                unbommed = unbommed[3:]
            if _matches_ascii_prefix(unbommed.lstrip(b" \r\n")):
                raise ValueError("Unexpected duplicate byte order mark in RDES input.")
            return None
    else:
        encoding = "utf-8"
        body = head

    if _matches_ascii_prefix(body.lstrip(b" \r\n")):
        return encoding
    return None


def _iter_lines(text: str) -> Iterator[tuple[int, str]]:
    pos = 0
    total = len(text)
    row_num = 0
    while pos < total:
        row_num += 1
        nl = text.find("\n", pos)
        raw_end = total if nl == -1 else nl
        line_end = (
            raw_end - 1 if (nl != -1 and raw_end > pos and text[raw_end - 1] == "\r") else raw_end
        )
        if line_end - pos > MAX_LINE_CHARS:
            raise ValueError(f"RDES row {row_num} exceeds maximum allowed line length.")
        line = text[pos:line_end]
        if "\r" in line:
            raise ValueError(f"RDES input contains bare carriage return at row {row_num}.")
        if _FORBIDDEN_LINE_RE.search(line):
            raise ValueError(
                "RDES input contains unsupported control or bidirectional characters "
                f"at row {row_num}."
            )
        yield row_num, line
        pos = total if nl == -1 else nl + 1


def _parse_plain_decimal(token: str, *, error_msg: str) -> float:
    if len(token) > MAX_NUMBER_CHARS or _PLAIN_DECIMAL_RE.fullmatch(token) is None:
        raise ValueError(error_msg)
    val = float(token)
    if not math.isfinite(val):
        raise ValueError(error_msg)
    if val == 0.0:
        if any(ch in "123456789" for ch in token):
            raise ValueError(error_msg)
        return 0.0
    if val < sys.float_info.min:
        raise ValueError(error_msg)
    return val


def _parse_cycle(token: str, col_num: int) -> int:
    if len(token) > MAX_CYCLE_CHARS or _POS_INT_RE.fullmatch(token) is None:
        raise ValueError(f"Invalid cycle label in RDES header at column {col_num}.")
    return int(token)


def _validate_name(value: str, *, field_label: str, row_num: int, col_num: int) -> str:
    if not value or len(value) > MAX_NAME_CHARS:
        raise ValueError(f"Invalid {field_label} in RDES table at row {row_num}, column {col_num}.")
    if value[0].isspace() or value[-1].isspace():
        raise ValueError(
            f"Unexpected surrounding whitespace in {field_label} "
            f"at row {row_num}, column {col_num}."
        )
    if not value.isprintable() or "\ufffd" in value:
        raise ValueError(
            f"Unsupported characters in {field_label} at row {row_num}, column {col_num}."
        )
    if (
        value == "."
        or "/" in value
        or "\\" in value
        or ".." in value
        or "://" in value
        or _DRIVE_PREFIX_RE.match(value) is not None
    ):
        raise ValueError(
            f"Unsafe path-like token in {field_label} at row {row_num}, column {col_num}."
        )
    return value


def _parse_header(
    line: str,
) -> tuple[
    Literal["amplification", "melting"],
    tuple[int, ...] | tuple[float, ...],
    tuple[str, ...],
]:
    if not line:
        raise ValueError("RDES table must not have leading blank lines.")
    if "\t" not in line and "," in line:
        raise ValueError("RDES tables must be tab-separated.")
    if line.count("\t") > 7 + MAX_POINTS_PER_ROW:
        raise ValueError("RDES header exceeds maximum allowed points per row.")

    cells = line.split("\t")
    if len(cells) < 7 or tuple(cells[:6]) != _CANONICAL_PREFIX:
        raise ValueError(
            "RDES header must begin with canonical tab-separated columns "
            "Well, Sample, Sample Type, Target, Target Type, Dye."
        )

    call_header = cells[6]
    if call_header == "Cq":
        role: Literal["amplification", "melting"] = "amplification"
    elif call_header == "Tm":
        role = "melting"
    else:
        raise ValueError("RDES header column 7 must be Cq or Tm.")

    # Both official RDES v1 examples end the header row with one extra trailing tab.
    raw_axis_list = cells[7:-1] if len(cells) >= 8 and cells[-1] == "" else cells[7:]

    if not raw_axis_list:
        raise ValueError("RDES header must include at least one axis column.")
    if len(raw_axis_list) > MAX_POINTS_PER_ROW:
        raise ValueError("RDES header exceeds maximum allowed points per row.")

    raw_axis = tuple(raw_axis_list)
    if role == "amplification":
        cycles: list[int] = []
        prev_cycle: int | None = None
        for idx, token in enumerate(raw_axis, start=8):
            cycle = _parse_cycle(token, idx)
            if prev_cycle is not None and cycle <= prev_cycle:
                raise ValueError(
                    f"Cycle labels in RDES header must be strictly increasing at column {idx}."
                )
            cycles.append(cycle)
            prev_cycle = cycle
        return role, tuple(cycles), raw_axis

    temps: list[float] = []
    prev_temp: float | None = None
    for idx, token in enumerate(raw_axis, start=8):
        temp = _parse_plain_decimal(
            token,
            error_msg=f"Invalid temperature label in RDES header at column {idx}.",
        )
        if prev_temp is not None and temp <= prev_temp:
            raise ValueError(
                f"Temperature labels in RDES header must be strictly increasing at column {idx}."
            )
        temps.append(temp)
        prev_temp = temp
    return role, tuple(temps), raw_axis


def _parse_call(
    raw_call: str,
    *,
    role: Literal["amplification", "melting"],
    row_num: int,
) -> tuple[tuple[float, ...], Literal["reported", "missing", "failed"]]:
    if raw_call == "":
        return (), "missing"

    if role == "amplification":
        msg = f"Invalid Cq value in RDES table at row {row_num}, column 7."
        if raw_call.startswith("-"):
            if len(raw_call) <= MAX_NUMBER_CHARS and _FAILED_CQ_RE.fullmatch(raw_call) is not None:
                return (), "failed"
            raise ValueError(msg)
        return (_parse_plain_decimal(raw_call, error_msg=msg),), "reported"

    msg = f"Invalid Tm value in RDES table at row {row_num}, column 7."
    if raw_call.count(";") >= MAX_TM_CALLS:
        raise ValueError(msg)
    parts = raw_call.split(";")
    calls = tuple(_parse_plain_decimal(part, error_msg=msg) for part in parts)
    return calls, "reported"


def recognize(data: bytes) -> Table | None:
    """Recognize and validate an RDES v1 amplification or melting TSV table.

    Returns ``None`` only for unrelated formats. Raises ``ValueError`` for
    invalid input types or malformed RDES tables.
    """
    if not isinstance(data, bytes):
        raise ValueError("RDES input must be raw bytes.")

    encoding = _detect_encoding(data)
    if encoding is None:
        return None

    if len(data) > MAX_BYTES:
        raise ValueError("RDES input exceeds maximum allowed byte size.")

    raw_body = data[3:] if encoding == "utf-8-sig" else data
    if b"\x00" in raw_body:
        raise ValueError("RDES input contains unsupported NUL bytes.")
    try:
        text = raw_body.decode("utf-8")
    except UnicodeDecodeError:
        raise ValueError("RDES input could not be decoded as UTF-8 text.") from None

    line_iter = _iter_lines(text)
    try:
        _, header_line = next(line_iter)
    except StopIteration:
        raise ValueError("RDES input is empty.") from None

    role, axis, raw_axis = _parse_header(header_line)
    num_points = len(raw_axis)
    expected_tabs = 6 + num_points

    rows: list[Reaction] = []
    total_readings = 0
    sample_types: dict[str, str] = {}
    target_defs: dict[str, tuple[str, str]] = {}
    well_state: dict[str, tuple[str, str, set[str], set[str]]] = {}

    for row_num, line in line_iter:
        if not line:
            raise ValueError(f"Unexpected blank line in RDES table at row {row_num}.")
        if len(rows) >= MAX_REACTIONS:
            raise ValueError("RDES table exceeds maximum allowed reaction count.")
        total_readings += num_points
        if total_readings > MAX_TOTAL_READINGS:
            raise ValueError("RDES table exceeds maximum allowed total readings.")
        if line.count("\t") != expected_tabs:
            raise ValueError(f"RDES row {row_num} has an unexpected column count.")

        cells = line.split("\t")
        well = cells[0]
        if well not in _VALID_WELLS:
            raise ValueError(f"Invalid well identifier in RDES table at row {row_num}, column 1.")

        sample = _validate_name(cells[1], field_label="sample name", row_num=row_num, col_num=2)

        sample_type = cells[2]
        if sample_type not in SAMPLE_TYPES:
            raise ValueError(f"Invalid sample type code in RDES table at row {row_num}, column 3.")

        target = _validate_name(cells[3], field_label="target name", row_num=row_num, col_num=4)

        target_type = cells[4]
        if target_type not in TARGET_TYPES:
            raise ValueError(f"Invalid target type code in RDES table at row {row_num}, column 5.")

        dye = _validate_name(cells[5], field_label="dye name", row_num=row_num, col_num=6)

        existing_sample_type = sample_types.get(sample)
        if existing_sample_type is None:
            sample_types[sample] = sample_type
        elif existing_sample_type != sample_type:
            raise ValueError(f"Inconsistent sample type for sample at row {row_num}.")

        target_def = (target_type, dye)
        existing_target_def = target_defs.get(target)
        if existing_target_def is None:
            target_defs[target] = target_def
        elif existing_target_def != target_def:
            raise ValueError(f"Inconsistent target definition for target at row {row_num}.")

        well_entry = well_state.get(well)
        if well_entry is None:
            well_state[well] = (sample, sample_type, {target}, {dye})
        else:
            well_sample, well_sample_type, seen_targets, seen_dyes = well_entry
            if sample != well_sample or sample_type != well_sample_type:
                raise ValueError(
                    f"Inconsistent sample or sample type within well at row {row_num}."
                )
            if target in seen_targets:
                raise ValueError(f"Duplicate target within well at row {row_num}.")
            if dye in seen_dyes:
                raise ValueError(f"Duplicate dye within well at row {row_num}.")
            seen_targets.add(target)
            seen_dyes.add(dye)

        raw_call = cells[6]
        calls, state = _parse_call(raw_call, role=role, row_num=row_num)

        raw_values = tuple(cells[7:])
        values_list: list[float | None] = []
        for idx, token in enumerate(raw_values, start=8):
            if token == "":
                values_list.append(None)
            else:
                values_list.append(
                    _parse_plain_decimal(
                        token,
                        error_msg=(
                            f"Invalid fluorescence reading in RDES table at row {row_num}, "
                            f"column {idx}."
                        ),
                    )
                )

        rows.append(
            Reaction(
                well=well,
                sample=sample,
                sample_type=sample_type,
                target=target,
                target_type=target_type,
                dye=dye,
                row=row_num,
                raw_call=raw_call,
                calls=calls,
                state=state,
                values=tuple(values_list),
                raw_values=raw_values,
            )
        )

    if not rows:
        raise ValueError("RDES table contains no reaction rows.")

    return Table(
        role=role,
        encoding=encoding,
        axis=axis,
        raw_axis=raw_axis,
        rows=tuple(rows),
    )
