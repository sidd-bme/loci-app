"""Synthetic unit tests for loci_engine.spark_reader."""

from __future__ import annotations

import csv
import math
from dataclasses import FrozenInstanceError

import pytest

from loci_engine.spark_reader import (
    MAX_BLOCKS,
    MAX_BYTES,
    MAX_FIELD_CHARS,
    MAX_LINE_CHARS,
    MAX_LINES,
    Sample,
    Signal,
    parse_spark,
)

_ROW_MAJOR_WELLS = tuple(f"{r}{c}" for r in "ABCDEFGH" for c in range(1, 13))
_BLANK = ",,,,,,"


def _row(*cols: str) -> str:
    padded = list(cols) + [""] * (7 - len(cols))
    return ",".join(padded[:7])


def _abs_block(
    *,
    name: str = "BLK_ABS",
    mode: str = "Absorbance",
    wl: str = "600",
    wl_unit: str = "nm",
    flashes: str = "10",
    flashes_unit: str = "",
    settle: str = "50",
    settle_unit: str = "ms",
    part: str = "A1-H12",
    temp: str = "28.5",
    temp_unit: str = "\u00b0C",
    table_header: tuple[str, ...] = ("<>", "Value", "Time [ms]"),
    wells: list[str] | None = None,
    overrides: dict[str, tuple[str, str]] | None = None,
    extra_settings: list[str] | None = None,
    omit_setting: str | None = None,
    include_end_time: bool = True,
    start_time: str = "01/02/2025 10:00",
    end_time: str = "01/02/2025 10:01",
) -> list[str]:
    well_list = list(_ROW_MAJOR_WELLS) if wells is None else list(wells)
    ov = overrides or {}
    settings = [
        ("Measurement wavelength", _row("Measurement wavelength", "", "", "", wl, wl_unit)),
        ("Number of flashes", _row("Number of flashes", "", "", "", flashes, flashes_unit)),
        ("Settle time", _row("Settle time", "", "", "", settle, settle_unit)),
        ("Part of Plate", _row("Part of Plate", "", "", "", part)),
    ]
    lines = [
        _row("Mode", mode),
        _row("Name", name),
        *(line for key, line in settings if key != omit_setting),
        *(extra_settings or []),
        _BLANK,
        _row("Start Time", "", "", "", start_time),
        _row("Temperature", "", "", "", temp, temp_unit),
        _BLANK,
        _row(*table_header),
    ]
    for idx, well in enumerate(well_list):
        val_tok, time_tok = ov.get(well, (f"{0.1 + idx * 0.001:.4f}", str(idx * 200)))
        lines.append(_row(well, val_tok, time_tok))
    if include_end_time:
        lines.extend([_BLANK, _BLANK, _row("End Time", "", "", "", end_time)])
    return lines


def _fluor_block(
    *,
    name: str = "BLK_FLUOR",
    mode: str = "Fluorescence Top Reading",
    exc_kind: str = "Monochromator",
    exc_wl: str = "488",
    exc_wl_unit: str = "nm",
    exc_bw: str = "20",
    exc_bw_unit: str = "nm",
    em_kind: str = "Monochromator",
    em_wl: str = "530",
    em_wl_unit: str = "nm",
    em_bw: str = "20",
    em_bw_unit: str = "nm",
    gain: str = "40",
    gain_mode: str = "Manual",
    mirror: str = "Automatic (Dichroic 510)",
    flashes: str = "30",
    integ: str = "40",
    integ_unit: str = "\u00b5s",
    lag: str = "0",
    lag_unit: str = "\u00b5s",
    settle: str = "0",
    settle_unit: str = "ms",
    z_pos: str = "20000",
    z_unit: str = "\u00b5m",
    z_mode: str = "Manual",
    part: str = "A1-H12",
    temp: str = "28.4",
    temp_unit: str = "\u00b0C",
    wells: list[str] | None = None,
    overrides: dict[str, tuple[str, str]] | None = None,
    extra_settings: list[str] | None = None,
    omit_setting: str | None = None,
) -> list[str]:
    well_list = list(_ROW_MAJOR_WELLS) if wells is None else list(wells)
    ov = overrides or {}
    settings = [
        ("Excitation", _row("Excitation", "", "", "", exc_kind)),
        ("Excitation wavelength", _row("Excitation wavelength", "", "", "", exc_wl, exc_wl_unit)),
        ("Excitation bandwidth", _row("Excitation bandwidth", "", "", "", exc_bw, exc_bw_unit)),
        ("Emission", _row("Emission", "", "", "", em_kind)),
        ("Emission wavelength", _row("Emission wavelength", "", "", "", em_wl, em_wl_unit)),
        ("Emission bandwidth", _row("Emission bandwidth", "", "", "", em_bw, em_bw_unit)),
        ("Gain", _row("Gain", "", "", "", gain, gain_mode)),
        ("Mirror", _row("Mirror", "", "", "", mirror)),
        ("Number of flashes", _row("Number of flashes", "", "", "", flashes)),
        ("Integration time", _row("Integration time", "", "", "", integ, integ_unit)),
        ("Lag time", _row("Lag time", "", "", "", lag, lag_unit)),
        ("Settle time", _row("Settle time", "", "", "", settle, settle_unit)),
        ("Z-Position", _row("Z-Position", "", "", "", z_pos, z_unit)),
        ("Z-Position mode", _row("Z-Position mode", "", "", "", z_mode)),
        ("Part of Plate", _row("Part of Plate", "", "", "", part)),
    ]
    lines = [
        _row("Mode", mode),
        _row("Name", name),
        *(line for key, line in settings if key != omit_setting),
        *(extra_settings or []),
        _BLANK,
        _row("Start Time", "", "", "", "01/02/2025 10:02"),
        _row("Temperature", "", "", "", temp, temp_unit),
        _BLANK,
        _row("<>", "Value", "Time [ms]"),
    ]
    for idx, well in enumerate(well_list):
        val_tok, time_tok = ov.get(well, (str(100 + idx * 10), str(idx * 500)))
        lines.append(_row(well, val_tok, time_tok))
    lines.extend([_BLANK, _BLANK, _row("End Time", "", "", "", "01/02/2025 10:03")])
    return lines


def _build_spark(
    *,
    actions: list[tuple[str, str]] | None = None,
    blocks: list[list[str]] | None = None,
    method_row: str | None = None,
    app_row: str | None = None,
    device_row: str | None = None,
    firmware_row: str | None = None,
    run_meta: list[str] | None = None,
    plate_scope_rows: list[str] | None = None,
    layout_rows: list[str] | None = None,
    trailing_rows: list[str] | None = None,
    bom: bool = True,
    newline: str = "\n",
    trailing_newline: bool = True,
) -> bytes:
    if actions is None:
        actions = [("Absorbance", "BLK_ABS")]
    if blocks is None:
        blocks = [_abs_block()]
    meta = (
        [
            _row("Date:", "", "", "", "01/02/2025"),
            _row("Time:", "", "", "", "10:00 AM"),
            _row("System", "", "", "", "SYNTH"),
            _row("User", "", "", "", "OP1"),
            _row("Plate", "", "", "", "[PLATE96] - Synthetic 96 Flat"),
            _row("Lid lifter", "", "", "", "No lid"),
            _row("Humidity Cassette", "", "", "", "No humidity cassette"),
            _row("Smooth mode", "", "", "", "Not selected"),
        ]
        if run_meta is None
        else run_meta
    )
    action_lines = (
        [_row("Plate"), *(_row("", mode, "", "", "", "", name) for mode, name in actions)]
        if plate_scope_rows is None
        else plate_scope_rows
    )
    layout = (
        [
            _row("Name", "", "", "", "PLATE96"),
            _row("Plate layout"),
            _row("Plate area", "", "", "", "A1-H12"),
        ]
        if layout_rows is None
        else layout_rows
    )
    lines = [
        _row("Method name: synth") if method_row is None else method_row,
        _row("Application: SparkControl", "", "", "", "V2.3") if app_row is None else app_row,
        _row("Device: Spark", "", "", "", "Serial number: 000001")
        if device_row is None
        else device_row,
        _row("Firmware:", "", "", "", "ABS:V1.0|FLUOR:V1.0")
        if firmware_row is None
        else firmware_row,
        _BLANK,
        *meta,
        _BLANK,
        _row("List of actions in this measurement script:"),
        *action_lines,
        _BLANK,
        *layout,
        _BLANK,
    ]
    for block_i, block in enumerate(blocks):
        if block_i > 0:
            lines.append(_BLANK)
        lines.extend(block)
    if trailing_rows:
        lines.extend(trailing_rows)
    text = newline.join(lines) + (newline if trailing_newline else "")
    return (b"\xef\xbb\xbf" if bom else b"") + text.encode("utf-8")


def test_parses_mixed_absorbance_and_fluorescence_blocks_in_file_order() -> None:
    raw = _build_spark(
        actions=[
            ("Absorbance", "READ_1"),
            ("Fluorescence Top Reading", "READ_2"),
            ("Fluorescence Top Reading", "READ_3"),
        ],
        blocks=[
            _abs_block(
                name="READ_1",
                wl="600",
                overrides={
                    "A1": ("0.0000", "0"),
                    "A2": ("-0.0125", "205"),
                    "A3": ("", "410"),
                    "A4": ("OVER", "615"),
                    "H12": ("1.2345", "19500"),
                },
            ),
            _fluor_block(
                name="READ_2",
                exc_kind="Monochromator",
                exc_wl="488",
                em_kind="Monochromator",
                em_wl="530",
                gain="0",
                overrides={
                    "A1": ("0", "0"),
                    "A2": ("-0.0", "500"),
                    "A3": ("OVER", "1000"),
                    "A4": ("", "1500"),
                },
            ),
            _fluor_block(
                name="READ_3",
                exc_kind="Filter",
                exc_wl="585",
                em_kind="Filter",
                em_wl="620",
                gain="255",
                z_mode="Calculated from well A1",
            ),
        ],
    )
    signals = parse_spark(raw)
    assert isinstance(signals, tuple)
    assert len(signals) == 3

    s0, s1, s2 = signals
    assert isinstance(s0, Signal)
    assert s0.wavelengths_nm == (600,)
    assert s0.gain is None
    assert len(s0.cells) == 96
    assert s0.cells[0] == Sample(line=36, token="0.0000", value=0.0, state="value", time_ms=0)
    assert s0.cells[1] == Sample(
        line=37, token="-0.0125", value=-0.0125, state="value", time_ms=205
    )
    assert s0.cells[2] == Sample(line=38, token="", value=None, state="missing", time_ms=410)
    assert s0.cells[3] == Sample(line=39, token="OVER", value=None, state="overflow", time_ms=615)
    assert s0.cells[-1] == Sample(
        line=131, token="1.2345", value=1.2345, state="value", time_ms=19500
    )

    assert s1.wavelengths_nm == (488, 530)
    assert s1.gain == 0
    assert s1.cells[0] == Sample(line=158, token="0", value=0.0, state="value", time_ms=0)
    assert s1.cells[1] == Sample(line=159, token="-0.0", value=0.0, state="value", time_ms=500)
    assert math.copysign(1.0, s1.cells[1].value or 0.0) == 1.0
    assert s1.cells[2] == Sample(line=160, token="OVER", value=None, state="overflow", time_ms=1000)
    assert s1.cells[3] == Sample(line=161, token="", value=None, state="missing", time_ms=1500)

    assert s2.wavelengths_nm == (585, 620)
    assert s2.gain == 255


def test_accepts_no_bom_crlf_no_trailing_newline_and_quoted_single_line_metadata() -> None:
    meta = [
        _row("Date:", "", "", "", "2025-02-01"),
        _row("Time:", "", "", "", "14:30:00"),
        _row("System", "", "", "", ""),
        _row("User", "", "", "", ""),
        'Plate,,,,"[PLATE96] - Vendor ""A"", 96 Flat",,',
    ]
    raw = _build_spark(
        run_meta=meta,
        bom=False,
        newline="\r\n",
        trailing_newline=False,
    )
    signals = parse_spark(raw)
    assert len(signals) == 1
    assert signals[0].wavelengths_nm == (600,)
    assert signals[0].gain is None
    assert len(signals[0].cells) == 96


def test_normalizes_non_row_major_well_order_to_row_major_preserving_source_lines() -> None:
    col_major = [f"{r}{c}" for c in range(1, 13) for r in "ABCDEFGH"]
    raw = _build_spark(
        blocks=[
            _abs_block(
                wells=col_major,
                overrides={
                    "A1": ("0.111", "0"),
                    "B1": ("0.222", "100"),
                    "A2": ("0.333", "800"),
                    "H12": ("0.999", "9500"),
                },
            )
        ]
    )
    (sig,) = parse_spark(raw)
    # Row-major index: A1=0, A2=1, B1=12, H12=95.
    # File positions in col_major: A1 is 1st, B1 is 2nd, A2 is 9th, H12 is 96th.
    a1_line = sig.cells[0].line
    assert sig.cells[0] == Sample(
        line=a1_line, token="0.111", value=0.111, state="value", time_ms=0
    )
    assert sig.cells[1] == Sample(
        line=a1_line + 8, token="0.333", value=0.333, state="value", time_ms=800
    )
    assert sig.cells[12] == Sample(
        line=a1_line + 1, token="0.222", value=0.222, state="value", time_ms=100
    )
    assert sig.cells[95] == Sample(
        line=a1_line + 95, token="0.999", value=0.999, state="value", time_ms=9500
    )


def test_preserves_repeated_physical_blocks_and_ignores_block_names_for_optics() -> None:
    raw = _build_spark(
        actions=[
            ("Absorbance", "GFP 488/530 gain 90"),
            ("Absorbance", "GFP 488/530 gain 90"),
            ("Fluorescence Top Reading", "OD600"),
            ("Fluorescence Top Reading", "OD600"),
        ],
        blocks=[
            _abs_block(name="GFP 488/530 gain 90", wl="600", overrides={"A1": ("0.10", "0")}),
            _abs_block(name="GFP 488/530 gain 90", wl="600", overrides={"A1": ("0.20", "0")}),
            _fluor_block(
                name="OD600", exc_wl="488", em_wl="530", gain="65", overrides={"A1": ("1000", "0")}
            ),
            _fluor_block(
                name="OD600", exc_wl="488", em_wl="530", gain="65", overrides={"A1": ("1050", "0")}
            ),
        ],
    )
    signals = parse_spark(raw)
    assert len(signals) == 4
    assert [(s.wavelengths_nm, s.gain, s.cells[0].value) for s in signals] == [
        ((600,), None, 0.10),
        ((600,), None, 0.20),
        ((488, 530), 65, 1000.0),
        ((488, 530), 65, 1050.0),
    ]


def test_accepts_maximum_32_blocks_and_rejects_33_blocks() -> None:
    actions_32 = [("Absorbance", f"B{i}") for i in range(MAX_BLOCKS)]
    blocks_32 = [_abs_block(name=f"B{i}", wl=str(400 + i)) for i in range(MAX_BLOCKS)]
    signals = parse_spark(_build_spark(actions=actions_32, blocks=blocks_32))
    assert len(signals) == MAX_BLOCKS
    assert [s.wavelengths_nm for s in signals] == [(400 + i,) for i in range(MAX_BLOCKS)]

    actions_33 = [("Absorbance", f"B{i}") for i in range(MAX_BLOCKS + 1)]
    blocks_33 = [_abs_block(name=f"B{i}") for i in range(MAX_BLOCKS + 1)]
    with pytest.raises(ValueError):
        parse_spark(_build_spark(actions=actions_33, blocks=blocks_33))


def test_signal_and_sample_are_immutable_and_csv_globals_untouched() -> None:
    limit_before = csv.field_size_limit()
    dialects_before = csv.list_dialects()
    (sig,) = parse_spark(_build_spark())

    assert csv.field_size_limit() == limit_before
    assert csv.list_dialects() == dialects_before

    with pytest.raises(FrozenInstanceError):
        sig.gain = 10  # type: ignore[misc]
    with pytest.raises(FrozenInstanceError):
        sig.extra = 1  # type: ignore[attr-defined]
    with pytest.raises(FrozenInstanceError):
        sig.cells[0].value = 9.9  # type: ignore[misc]
    with pytest.raises(FrozenInstanceError):
        sig.cells[0].extra = 1  # type: ignore[attr-defined]


@pytest.mark.parametrize(
    "payload",
    [
        "not bytes",
        bytearray(b"abc"),
        None,
        b"",
        b"\xef\xbb\xbf",
        b"\xef\xbb\xbf\xef\xbb\xbf" + _build_spark(bom=False),
        b"\xff\xfe" + _build_spark(bom=False),
        b"\xfe\xff" + _build_spark(bom=False),
        b"\x00\x00\xfe\xff" + _build_spark(bom=False),
        _build_spark(bom=False) + b"\x00",
        b"\xff\xfe\xfd",
        _build_spark(bom=False).replace(b"\xc2\xb0", b"\xb0"),
        _build_spark(bom=False).replace(b"\n", b"\r"),
        _build_spark(bom=False).replace(b"SYNTH", b"SYN\x07TH"),
        _build_spark(bom=False).replace(b"SYNTH", "SYN\u202eTH".encode()),
        _build_spark(bom=False).replace(b"SYNTH", "SYN\ufffdTH".encode()),
        b"a" * (MAX_BYTES + 1),
    ],
)
def test_rejects_bad_input_types_encodings_controls_and_oversized_bytes(payload: object) -> None:
    with pytest.raises(ValueError):
        parse_spark(payload)  # type: ignore[arg-type]


def test_rejects_oversized_lines_fields_line_count_multiline_and_bad_quoting() -> None:
    with pytest.raises(ValueError):
        parse_spark(_build_spark(method_row=_row("Method name: " + "x" * MAX_FIELD_CHARS)))
    with pytest.raises(ValueError):
        parse_spark(_build_spark(method_row="Method name: " + "x" * MAX_LINE_CHARS + ",,,,,,"))
    with pytest.raises(ValueError):
        parse_spark(_build_spark(trailing_rows=[_BLANK] * (MAX_LINES + 1)))
    with pytest.raises(ValueError):
        parse_spark(_build_spark(method_row='"Method name: line1\nline2",,,,,,'))
    with pytest.raises(ValueError):
        parse_spark(_build_spark(method_row='"Method name: unclosed,,,,,,'))
    with pytest.raises(ValueError):
        parse_spark(_build_spark(method_row='Method name: bad"quote,,,,,,'))
    with pytest.raises(ValueError):
        parse_spark(_build_spark(method_row="Method name: six_fields,,,,,"))
    with pytest.raises(ValueError):
        parse_spark(_build_spark(method_row="Method name: eight_fields,,,,,,,"))
    with pytest.raises(ValueError):
        # Empty line "" instead of 7-field ",,,,,,".
        parse_spark(_build_spark(bom=False).replace(b"\n,,,,,,\n", b"\n\n", 1))


@pytest.mark.parametrize(
    "kwargs",
    [
        {"method_row": _row("Protocol: wrong")},
        {"method_row": _row("Method name: synth", "extra")},
        {"app_row": _row("Application: SparkControl", "", "", "", "V2.2")},
        {"app_row": _row("Application: SparkControl", "", "", "", "V3.0")},
        {"app_row": _row("Application: Magellan", "", "", "", "V2.3")},
        {"device_row": _row("Device: Infinite", "", "", "", "Serial number: 1")},
        {"device_row": _row("Device: Spark", "", "", "", "NoSerial")},
        {"firmware_row": _row("Firmware:", "", "", "", "")},
        {"run_meta": [_row("Date:", "", "", "", "01/02/2025")]},
        {
            "run_meta": [
                _row("Date:", "", "", "", "01/02/2025"),
                _row("Time:", "", "", "", "10:00"),
                _row("System", "", "", "", "S"),
                _row("User", "", "", "", "U"),
                _row("Plate", "", "", "", ""),
            ]
        },
        {
            "run_meta": [
                _row("Date:", "", "", "", "nodigits"),
                _row("Time:", "", "", "", "10:00"),
                _row("System", "", "", "", "S"),
                _row("User", "", "", "", "U"),
                _row("Plate", "", "", "", "P"),
            ]
        },
        {
            "run_meta": [
                _row("Date:", "", "", "", "01/02/2025"),
                _row("Date:", "", "", "", "01/02/2025"),
                _row("Time:", "", "", "", "10:00"),
                _row("System", "", "", "", "S"),
                _row("User", "", "", "", "U"),
                _row("Plate", "", "", "", "P"),
            ]
        },
        {
            "run_meta": [
                _row("Date:", "", "", "", "01/02/2025"),
                _row("Time:", "", "", "", "10:00"),
                _row("System", "", "", "", "S"),
                _row("User", "", "", "", "U"),
                _row("Plate", "", "", "", "P"),
                _row("UnknownHeader", "", "", "", "X"),
            ]
        },
        {"plate_scope_rows": [_row("Plate")]},
        {"plate_scope_rows": [_row("Kinetic Cycle"), _row("", "Absorbance", "", "", "", "", "A")]},
        {
            "plate_scope_rows": [
                _row("Plate"),
                _row("", "Fluorescence Bottom Reading", "", "", "", "", "A"),
            ]
        },
        {
            "plate_scope_rows": [
                _row("Plate"),
                _row("", "Luminescence", "", "", "", "", "A"),
            ]
        },
        {
            "plate_scope_rows": [
                _row("Plate"),
                _row("", "Absorbance", "", "", "", "", ""),
            ]
        },
        {
            "plate_scope_rows": [
                _row("Plate"),
                _row("", "Absorbance", "", "", "", "", "A"),
                _row("Plate"),
                _row("", "Absorbance", "", "", "", "", "B"),
            ]
        },
        {
            "layout_rows": [
                _row("Name", "", "", "", "PLATE96"),
                _row("Plate layout"),
                _row("Plate area", "", "", "", "A1-D6"),
            ]
        },
        {
            "layout_rows": [
                _row("Name", "", "", "", "PLATE96"),
                _row("Plate layout"),
                _row("Plate area", "", "", "", "A1-P24"),
            ]
        },
        {
            "layout_rows": [
                _row("Name", "", "", "", ""),
                _row("Plate layout"),
                _row("Plate area", "", "", "", "A1-H12"),
            ]
        },
        {
            "layout_rows": [
                _row("Name", "", "", "", "PLATE96"),
                _row("Plate layout"),
                _row("Plate area", "", "", "", "A1-H12"),
                _row("ExtraLayout", "", "", "", "1"),
            ]
        },
        {"trailing_rows": [_BLANK]},
        {"trailing_rows": [_BLANK, _row("Unexpected", "trailing")]},
    ],
)
def test_rejects_header_action_layout_and_trailing_violations(kwargs: dict[str, object]) -> None:
    with pytest.raises(ValueError):
        parse_spark(_build_spark(**kwargs))  # type: ignore[arg-type]


def test_rejects_action_block_reconciliation_mismatches_and_truncation() -> None:
    # Swapped block names vs action list.
    with pytest.raises(ValueError):
        parse_spark(
            _build_spark(
                actions=[("Absorbance", "A"), ("Absorbance", "B")],
                blocks=[_abs_block(name="B"), _abs_block(name="A")],
            )
        )
    # Mode mismatch.
    with pytest.raises(ValueError):
        parse_spark(
            _build_spark(
                actions=[("Absorbance", "A")],
                blocks=[_fluor_block(name="A")],
            )
        )
    # Fewer blocks than actions.
    with pytest.raises(ValueError):
        parse_spark(
            _build_spark(
                actions=[("Absorbance", "A"), ("Absorbance", "B")],
                blocks=[_abs_block(name="A")],
            )
        )
    # More blocks than actions.
    with pytest.raises(ValueError):
        parse_spark(
            _build_spark(
                actions=[("Absorbance", "A")],
                blocks=[_abs_block(name="A"), _abs_block(name="B")],
            )
        )
    # Missing End Time.
    with pytest.raises(ValueError):
        parse_spark(_build_spark(blocks=[_abs_block(include_end_time=False)]))


@pytest.mark.parametrize(
    "block",
    [
        _abs_block(wl="0"),
        _abs_block(wl="-600"),
        _abs_block(wl="600.5"),
        _abs_block(wl="10001"),
        _abs_block(wl_unit="um"),
        _abs_block(wl_unit=""),
        _abs_block(flashes="0"),
        _abs_block(flashes_unit="x"),
        _abs_block(settle="-1"),
        _abs_block(settle_unit="s"),
        _abs_block(part="A1-H6"),
        _abs_block(omit_setting="Measurement wavelength"),
        _abs_block(omit_setting="Part of Plate"),
        _abs_block(extra_settings=[_row("Reference wavelength", "", "", "", "750", "nm")]),
        _abs_block(extra_settings=[_row("Gain", "", "", "", "40", "Manual")]),
        _abs_block(extra_settings=[_row("Measurement wavelength", "", "", "", "600", "nm")]),
        _abs_block(temp="NaN"),
        _abs_block(temp="1e-400"),
        _abs_block(temp="500"),
        _abs_block(temp_unit="F"),
        _abs_block(table_header=("<>", "Value", "Time [s]")),
        _abs_block(table_header=("Cycle Nr.", "Time [s]", "Temp. [\u00b0C]")),
        _abs_block(start_time="nodigits"),
        _abs_block(end_time=""),
    ],
)
def test_rejects_invalid_absorbance_optics_units_and_headers(block: list[str]) -> None:
    with pytest.raises(ValueError):
        parse_spark(_build_spark(actions=[("Absorbance", "BLK_ABS")], blocks=[block]))


@pytest.mark.parametrize(
    "block",
    [
        _fluor_block(exc_kind="Bottom"),
        _fluor_block(em_kind="Laser"),
        _fluor_block(exc_wl="0"),
        _fluor_block(exc_wl_unit="um"),
        _fluor_block(em_wl="10001"),
        _fluor_block(em_wl_unit=""),
        _fluor_block(exc_bw="0"),
        _fluor_block(exc_bw_unit="mm"),
        _fluor_block(em_bw="1001"),
        _fluor_block(em_bw_unit=""),
        _fluor_block(gain_mode="Optimal"),
        _fluor_block(gain_mode="Calculated from well A1"),
        _fluor_block(gain_mode=""),
        _fluor_block(gain="-1"),
        _fluor_block(gain="256"),
        _fluor_block(gain="40.5"),
        _fluor_block(mirror=""),
        _fluor_block(flashes="0"),
        _fluor_block(integ="0"),
        _fluor_block(integ_unit="us"),
        _fluor_block(integ_unit="ms"),
        _fluor_block(lag="-1"),
        _fluor_block(lag_unit="ms"),
        _fluor_block(settle_unit="s"),
        _fluor_block(z_pos="-10"),
        _fluor_block(z_unit="um"),
        _fluor_block(z_unit="mm"),
        _fluor_block(z_mode=""),
        _fluor_block(part="A1-D12"),
        _fluor_block(omit_setting="Gain"),
        _fluor_block(omit_setting="Emission wavelength"),
        _fluor_block(extra_settings=[_row("Measurement wavelength", "", "", "", "600", "nm")]),
        _fluor_block(extra_settings=[_row("Gain", "", "", "", "40", "Manual")]),
    ],
)
def test_rejects_invalid_fluorescence_optics_gain_and_units(block: list[str]) -> None:
    with pytest.raises(ValueError):
        parse_spark(
            _build_spark(actions=[("Fluorescence Top Reading", "BLK_FLUOR")], blocks=[block])
        )


def test_rejects_duplicate_missing_and_invalid_wells_and_extra_well_columns() -> None:
    # Duplicate well keeping total count at 96 (H12 replaced by second A1).
    dup_96 = list(_ROW_MAJOR_WELLS[:-1]) + ["A1"]
    with pytest.raises(ValueError):
        parse_spark(_build_spark(blocks=[_abs_block(wells=dup_96)]))

    # Duplicate well making 97 rows.
    dup_97 = list(_ROW_MAJOR_WELLS) + ["A1"]
    with pytest.raises(ValueError):
        parse_spark(_build_spark(blocks=[_abs_block(wells=dup_97)]))

    # Missing well (95 rows).
    with pytest.raises(ValueError):
        parse_spark(_build_spark(blocks=[_abs_block(wells=list(_ROW_MAJOR_WELLS[:-1]))]))

    # Out-of-plate well address.
    bad_addr = list(_ROW_MAJOR_WELLS[:-1]) + ["I1"]
    with pytest.raises(ValueError):
        parse_spark(_build_spark(blocks=[_abs_block(wells=bad_addr)]))

    # Unexpected data in column 4 of a well row.
    block = _abs_block()
    idx = next(i for i, line in enumerate(block) if line.startswith("A1,"))
    block[idx] = _row("A1", "0.1000", "0", "EXTRA")
    with pytest.raises(ValueError):
        parse_spark(_build_spark(blocks=[block]))


@pytest.mark.parametrize(
    "bad_val",
    [
        "NaN",
        "nan",
        "Inf",
        "-Inf",
        "Infinity",
        "1e400",
        "1e-400",
        "-1e-400",
        "1e-320",
        "1e10",
        "-1e10",
        "1e308",
        "over",
        "Overflow",
        "OVER ",
        " 0.5",
        "0.5 ",
        " ",
        "Underflow",
        "N/A",
        "-",
        "1,000",
        "1_000",
        "abc",
        "1" * 65,
    ],
)
def test_rejects_nonfinite_underflow_out_of_range_and_malformed_well_values(bad_val: str) -> None:
    raw = _build_spark(blocks=[_abs_block(overrides={"A1": (bad_val, "0")})])
    with pytest.raises(ValueError) as exc:
        parse_spark(raw)
    if len(bad_val.strip()) > 1:
        assert bad_val not in str(exc.value)


@pytest.mark.parametrize(
    "bad_time",
    ["", "-1", "+1", "01", "10.0", "1e3", " 0", "0 ", "99999999999"],
)
def test_rejects_invalid_well_time_ms(bad_time: str) -> None:
    raw = _build_spark(blocks=[_abs_block(overrides={"A1": ("0.1", bad_time)})])
    with pytest.raises(ValueError) as exc:
        parse_spark(raw)
    if bad_time.strip():
        assert bad_time not in str(exc.value)


def test_rejects_conflicting_layout_and_plate_identifiers() -> None:
    data = _build_spark().replace(b"[PLATE96]", b"[OtherPlate]")
    with pytest.raises(ValueError, match="layout"):
        parse_spark(data)


def test_error_messages_never_reflect_source_text() -> None:
    sentinel = "PRIVATE_SENTINEL_TOKEN_98765"
    cases = [
        _build_spark(method_row=_row(f"BadPrefix {sentinel}")),
        _build_spark(app_row=_row("Application: SparkControl", "", "", "", sentinel)),
        _build_spark(
            plate_scope_rows=[_row("Plate"), _row("", sentinel, "", "", "", "", "BLK_ABS")]
        ),
        _build_spark(
            actions=[("Absorbance", sentinel)],
            blocks=[_abs_block(name="OTHER_NAME")],
        ),
        _build_spark(blocks=[_abs_block(wl_unit=sentinel)]),
        _build_spark(blocks=[_abs_block(overrides={"A1": (sentinel, "0")})]),
        _build_spark(blocks=[_abs_block(overrides={"A1": ("0.1", sentinel)})]),
        _build_spark(trailing_rows=[_BLANK, _row(sentinel)]),
    ]
    for raw in cases:
        with pytest.raises(ValueError) as exc:
            parse_spark(raw)
        assert sentinel not in str(exc.value)
