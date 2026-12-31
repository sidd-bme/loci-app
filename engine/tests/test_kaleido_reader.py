"""Synthetic unit tests for loci_engine.kaleido_reader."""

from __future__ import annotations

import json

import pytest

from loci_engine.kaleido_reader import MAX_BYTES, MAX_LINE_CHARS, MAX_LINES, parse_kaleido

_EXPECTED_KEYS = {
    "software_version",
    "signal_kind",
    "excitation_nm",
    "emission_nm",
    "direction",
    "rows",
    "columns",
    "header_line",
    "declared_rows",
    "declared_columns",
    "dimensions_reversed",
    "values",
    "states",
    "source_lines",
    "tokens",
}


def _grid_lines(
    nrows: int,
    ncols: int,
    *,
    cell_fn=None,
    trailing_comma: bool = False,
    row_labels: list[str] | None = None,
    col_labels: list[str] | None = None,
) -> list[str]:
    suffix = "," if trailing_comma else ""
    cols = col_labels if col_labels is not None else [str(i) for i in range(1, ncols + 1)]
    rows = row_labels if row_labels is not None else [chr(ord("A") + r) for r in range(nrows)]
    lines = ["," + ",".join(cols) + suffix]
    for r, label in enumerate(rows):
        if cell_fn is None:
            vals = [f"{r + 1}.{c + 1:02d}" for c in range(len(cols))]
        else:
            vals = [cell_fn(r, c) for c in range(len(cols))]
        lines.append(label + "," + ",".join(vals) + suffix)
    return lines


def _build_v2(
    *,
    nrows: int = 8,
    ncols: int = 12,
    declared_rows: int | None = None,
    declared_columns: int | None = None,
    op: str = "ABS mono 1",
    tech: str | None = None,
    software_version: str = "Kaleido 2.0.100.1",
    footer: str | None = None,
    plate_repeat: str = "1",
    well_repeat: str = "1",
    num_plate_repeats: str = "1",
    exc_nm: str = "450",
    exc_filter: str = "",
    meas_mode: str = "Single",
    cell_fn=None,
    pm_cell_fn=None,
    pm_shape: tuple[int, int] | None = None,
    include_comments: bool = True,
    newline: str = "\r\n",
    nbsp: bool = True,
    extra_meas_lines: list[str] | None = None,
    extra_ops_lines: list[str] | None = None,
    extra_analysis_lines: list[str] | None = None,
    analysis_result_lines: list[str] | None = None,
    barcode: str = "SYNTH-BC-001",
    protocol_owner: str = "SYNTH_OWNER",
    protocol_name: str = "SYNTH_PROTO",
    serial: str = "99001122",
    comment_text: str = 'Notice, barcode "SYNTH-BC-001" assigned.',
) -> bytes:
    sp = "\xa0" if nbsp else " "
    d_rows = nrows if declared_rows is None else declared_rows
    d_cols = ncols if declared_columns is None else declared_columns
    pm_r, pm_c = (nrows, ncols) if pm_shape is None else pm_shape
    pm_fn = (lambda _r, _c: "-") if pm_cell_fn is None else pm_cell_fn
    lines: list[str] = [
        "",
        "",
        f"Results for{sp}{op}",
        "",
        f"Barcode:{sp}{barcode},{sp}PlateRepeat:{sp}{plate_repeat},{sp}WellRepeat:{sp}{well_repeat}",
        *_grid_lines(nrows, ncols, cell_fn=cell_fn),
        "",
        f"Analysis Result {sp}",
        *(analysis_result_lines or []),
        "",
        "Measurement Basic Information",
        f"Software version:,,{software_version}",
        "Measurement Signature:,,00000000-0000-0000-0000-000000000001",
        "Measurement Started:,,2025-01-02T03:04:05+00:00",
        "Measurement Finished:,,2025-01-02T03:05:05+00:00",
        f"Barcode:,,{barcode}",
        f"Instrument Serial Number:,,{serial}",
        f"Protocol Owner:,,{protocol_owner}",
        f"Protocol Name:,,{protocol_name}",
        f"Number of plate repeats,,{num_plate_repeats}",
        "Start plate repeat each [s],,0",
        "",
        "Plate Type",
        f"Plate Type Name:,,{nrows * ncols} General",
        f"Number of rows:,,{d_rows}",
        f"Number of columns:,,{d_cols}",
        "Optical index:,,1.58",
        "Platemap",
        "Plate",
        *_grid_lines(pm_r, pm_c, cell_fn=pm_fn),
        "",
        "Operations:",
        *(extra_ops_lines or []),
        "",
        "Measurements:",
        "Meas,,,,",
        f"Tech,,,,{op if tech is None else tech}",
        f"Exc. filter [nm],,,,{exc_filter}",
        f"Excitation wavelength [nm],,,,{exc_nm}",
        f"Measurement mode,,,,{meas_mode}",
        "Number of flashes,,,,100",
        *(extra_meas_lines or []),
        "",
        "Analysis:",
        *(extra_analysis_lines or []),
        "",
    ]
    if include_comments:
        lines.extend(
            [
                "Comments:",
                "TimeStamp,AuthenticationType,CreatorID,Type,Text,",
                f"2025-01-02T03:04:05+00:00,local,user1,Notification,{comment_text}",
                "",
            ]
        )
    lines.append(
        f"Exported with {software_version} and xslt version 2.0.0" if footer is None else footer
    )
    return newline.join(lines).encode("utf-8")


def _build_v3(
    *,
    nrows: int = 16,
    ncols: int = 24,
    declared_rows: int | None = None,
    declared_columns: int | None = None,
    op: str = "Fluorescence intensity 1",
    seq_ops: list[str] | None = None,
    detail_op: str | None = None,
    software_version: str = "Kaleido 3.0.200.5",
    footer: str | None = None,
    repeat: str = "1",
    qualifiers: tuple[str, ...] = ("",) * 8,
    direction: str = "TOP",
    exc_nm: str = "485",
    ems_nm: str = "535",
    meas_mode: str = "Single",
    export_format: str = "CSV_PLATE",
    format_options: str | None = "Standard",
    cell_fn=None,
    pm_cell_fn=None,
    pm_shape: tuple[int, int] | None = None,
    trailing_comma: bool = True,
    include_comments: bool = True,
    newline: str = "\r\n",
    extra_detail_lines: list[str] | None = None,
    barcode: str = "SYNTH-BC-384",
    protocol_owner: str = "SYNTH_OWNER_3",
    protocol_name: str = "SYNTH_PROTO_3",
    serial: str = "88007766",
    export_path: str = r'S:\private\folder\with "quote"',
    comment_text: str = 'Warning, virtual barcode "SYNTH-BC-384" assigned.',
) -> bytes:
    d_rows = (
        24
        if (declared_rows is None and (nrows, ncols) == (16, 24))
        else (nrows if declared_rows is None else declared_rows)
    )
    d_cols = (
        16
        if (declared_columns is None and (nrows, ncols) == (16, 24))
        else (ncols if declared_columns is None else declared_columns)
    )
    pm_r, pm_c = (nrows, ncols) if pm_shape is None else pm_shape
    pm_fn = (lambda _r, _c: "-") if pm_cell_fn is None else pm_cell_fn
    tc = "," if trailing_comma else ""
    q_line = ",".join([barcode, repeat, *qualifiers]) + tc
    pp_lines = [f"Export Format,,,{export_format}"]
    if format_options is not None:
        pp_lines.append(f"Format Options,,,{format_options}")
    pp_lines.extend([f"Export Path,,,{export_path}", "File Name,,,[Barcode]"])
    lines: list[str] = [
        "EnSight Results from",
        f"Protocol Name,{protocol_name}",
        "Measurement Date,2025-05-06 10:11:12",
        "",
        "",
        f"Result for {op}",
        "Barcode,Repeat,Loop no,Well scan x,Well scan y,Exc wl / filter,"
        f"Ems wl,TRF Window,Analysis Parameter,Label-free Parameter{tc}",
        q_line,
        "",
        *_grid_lines(nrows, ncols, cell_fn=cell_fn, trailing_comma=trailing_comma),
        "",
        "",
        "Measurement Information",
        "Measurement Started,,2025-05-06 10:11:12",
        "Measurement Finished,,2025-05-06 10:13:00",
        "Measurement Signature,,00000000-0000-0000-0000-000000000002",
        f"Barcode,,{barcode}",
        "",
        "Instrument Information",
        f"Instrument Serial Number,,{serial}",
        f"Software Version,,{software_version}",
        "",
        "Protocol Information",
        f"Protocol Name,,{protocol_name}",
        "Protocol Signature,,00000000-0000-0000-0000-000000000003",
        f"Protocol Owner,,{protocol_owner}",
        "Sequence Executed By,,Plate Stack",
        "",
        "Plate Type Information",
        f"Plate Type Name,,{nrows * ncols} General",
        "Plate Type Owner,,owner_private",
        "Plate Type Date,,1/1/2020 12:00:00 AM",
        "Plate Type Signature,,00000000-0000-0000-0000-000000000004",
        f"Number of Rows,,{d_rows}",
        f"Number of Columns,,{d_cols}",
        "Well Volume [µl],,100",
        "Plate Type Coordinates [mm]",
        ",,X,Y",
        ",Upper Left,10.0,5.0",
        ",Lower Right,110.0,70.0",
        "",
        "Platemap",
        *_grid_lines(pm_r, pm_c, cell_fn=pm_fn, trailing_comma=trailing_comma),
        "",
        "Measurement Sequence",
        *(seq_ops if seq_ops is not None else [op]),
        "",
        "Details of Measurement Sequence",
        "",
        f"Operation,,,{op if detail_op is None else detail_op}",
        f"Measurement Mode,,,{meas_mode}",
        f"Excitation / Emission,,,{direction}",
        f"Excitation Wavelength [nm],,,{exc_nm}",
        f"Emission Wavelength [nm],,,{ems_nm}",
        "Number of Flashes,,,100",
        *(extra_detail_lines or []),
        "",
        "Post Processing Sequence",
        "",
        "EXPORT",
        *pp_lines,
        "",
    ]
    if include_comments:
        lines.extend(
            [
                "Comments:",
                "Time,Author,Analysis Result,Message",
                f"2025 - 05 - 06 10: 11:12,Admin,,{comment_text}",
                "",
            ]
        )
    lines.extend([f"Exported with {software_version}" if footer is None else footer, "", ""])
    return newline.join(lines).encode("utf-8")


def test_parse_v2_absorbance_96_and_special_values() -> None:
    special = {
        (0, 0): "2.718281828459045",
        (0, 1): "0",
        (0, 2): "-0.0",
        (0, 3): "-0.0425",
        (0, 4): "+1.75",
        (0, 5): "1.25e-4",
        (0, 6): "",
        (0, 7): "Overflow",
        (0, 8): '"3.5"',
        (0, 9): '"Overflow"',
        (0, 10): '""',
        (0, 11): "",
    }
    raw = _build_v2(cell_fn=lambda r, c: special.get((r, c), f"{r * 0.1 + c * 0.01:.4f}"))
    res = parse_kaleido(raw)

    assert set(res) == _EXPECTED_KEYS
    assert res["tokens"][0][:10] == [
        "2.718281828459045",
        "0",
        "-0.0",
        "-0.0425",
        "+1.75",
        "1.25e-4",
        "",
        "Overflow",
        "3.5",
        "Overflow",
    ]
    assert res["software_version"] == "Kaleido 2.0.100.1"
    assert res["signal_kind"] == "absorbance"
    assert res["excitation_nm"] == 450.0 and type(res["excitation_nm"]) is float
    assert res["emission_nm"] is None
    assert res["direction"] is None
    assert (res["rows"], res["columns"]) == (8, 12)
    assert (res["declared_rows"], res["declared_columns"]) == (8, 12)
    assert res["dimensions_reversed"] is False
    assert res["header_line"] == 6
    assert res["source_lines"] == list(range(7, 15))
    assert res["values"][0] == [
        2.718281828459045, 0.0, 0.0, -0.0425, 1.75, 0.000125,
        None, None, 3.5, None, None, None,
    ]  # fmt: skip
    assert res["states"][0] == [
        "measured", "measured", "measured", "measured", "measured", "measured",
        "missing", "overflow", "measured", "overflow", "missing", "missing",
    ]  # fmt: skip


def test_parse_v2_384_bom_lf_no_comments() -> None:
    raw = b"\xef\xbb\xbf" + _build_v2(
        nrows=16, ncols=24, exc_nm="280.5", include_comments=False, newline="\n", nbsp=False
    )
    res = parse_kaleido(raw)
    assert (res["rows"], res["columns"]) == (16, 24)
    assert (res["declared_rows"], res["declared_columns"]) == (16, 24)
    assert res["dimensions_reversed"] is False
    assert res["excitation_nm"] == 280.5
    assert res["source_lines"] == list(range(7, 23))


def test_parse_v3_fluorescence_384_reversed_dimensions_flagged() -> None:
    special = {(0, 0): "42010", (0, 23): "", (15, 0): "Overflow", (15, 23): "-12.5"}
    raw = _build_v3(cell_fn=lambda r, c: special.get((r, c), str(r * 100 + c)))
    res = parse_kaleido(raw)

    assert set(res) == _EXPECTED_KEYS
    assert res["software_version"] == "Kaleido 3.0.200.5"
    assert res["signal_kind"] == "fluorescence"
    assert res["excitation_nm"] == 485.0 and res["emission_nm"] == 535.0
    assert res["direction"] == "TOP"
    assert (res["rows"], res["columns"]) == (16, 24)
    assert (res["declared_rows"], res["declared_columns"]) == (24, 16)
    assert res["dimensions_reversed"] is True
    assert res["header_line"] == 10
    assert res["source_lines"] == list(range(11, 27))
    assert res["values"][0][0] == 42010.0 and type(res["values"][0][0]) is float
    assert res["values"][0][23] is None and res["states"][0][23] == "missing"
    assert res["values"][15][0] is None and res["states"][15][0] == "overflow"
    assert res["values"][15][23] == -12.5 and res["states"][15][23] == "measured"


def test_parse_v3_non_reversed_and_96_bottom_without_comments() -> None:
    res384 = parse_kaleido(
        _build_v3(
            nrows=16,
            ncols=24,
            declared_rows=16,
            declared_columns=24,
            direction="BOTTOM",
            include_comments=False,
            format_options=None,
        )
    )
    assert res384["dimensions_reversed"] is False
    assert res384["direction"] == "BOTTOM"
    assert (res384["declared_rows"], res384["declared_columns"]) == (16, 24)

    res96 = parse_kaleido(
        _build_v3(nrows=8, ncols=12, declared_rows=8, declared_columns=12, trailing_comma=False)
    )
    assert (res96["rows"], res96["columns"]) == (8, 12)
    assert res96["dimensions_reversed"] is False


@pytest.mark.parametrize(
    "payload",
    [
        pytest.param(
            _build_v2(nrows=16, ncols=24, declared_rows=24, declared_columns=16),
            id="v2_384_reversed",
        ),
        pytest.param(
            _build_v2(nrows=8, ncols=12, declared_rows=12, declared_columns=8),
            id="v2_96_reversed",
        ),
        pytest.param(
            _build_v3(nrows=8, ncols=12, declared_rows=12, declared_columns=8),
            id="v3_96_reversed",
        ),
        pytest.param(
            _build_v3(nrows=16, ncols=24, declared_rows=8, declared_columns=12),
            id="v3_mismatch",
        ),
        pytest.param(_build_v2(declared_rows=8, declared_columns=24), id="v2_mismatch"),
    ],
)
def test_rejects_incompatible_declared_dimensions(payload: bytes) -> None:
    with pytest.raises(ValueError):
        parse_kaleido(payload)


def test_rejects_platemap_defects() -> None:
    # Non-empty well label in platemap
    with pytest.raises(ValueError):
        parse_kaleido(_build_v2(pm_cell_fn=lambda r, c: "S1" if (r, c) == (0, 0) else "-"))
    with pytest.raises(ValueError):
        parse_kaleido(_build_v3(pm_cell_fn=lambda r, c: "" if (r, c) == (3, 4) else "-"))
    # Mismatched platemap shape
    with pytest.raises(ValueError):
        parse_kaleido(_build_v2(nrows=8, ncols=12, pm_shape=(16, 24)))
    with pytest.raises(ValueError):
        parse_kaleido(_build_v3(nrows=16, ncols=24, pm_shape=(8, 12)))
    # Missing Platemap section
    raw = _build_v2().replace(b"Platemap\r\nPlate\r\n", b"")
    with pytest.raises(ValueError):
        parse_kaleido(raw)


def test_rejects_grid_shape_order_duplication_truncation_interleaving() -> None:
    # Unsupported 6-well grid (2x3)
    with pytest.raises(ValueError):
        parse_kaleido(_build_v2(nrows=2, ncols=3, declared_rows=2, declared_columns=3))
    # Transposed columns/rows in v2
    transposed = _build_v2().replace(b",1,2,3,4,5,6,7,8,9,10,11,12", b",A,B,C,D,E,F,G,H,I,J,K,L", 1)
    with pytest.raises(ValueError):
        parse_kaleido(transposed)
    # Duplicate row label (B repeated as A)
    dup_row = _build_v2().replace(b"\r\nB,", b"\r\nA,", 1)
    with pytest.raises(ValueError):
        parse_kaleido(dup_row)
    # Duplicate column header
    dup_col = _build_v2().replace(b",1,2,3,4,5,6,7,8,9,10,11,12", b",1,2,2,4,5,6,7,8,9,10,11,12", 1)
    with pytest.raises(ValueError):
        parse_kaleido(dup_col)
    # Out-of-order column header
    swapped_col = _build_v2().replace(
        b",1,2,3,4,5,6,7,8,9,10,11,12", b",1,3,2,4,5,6,7,8,9,10,11,12", 1
    )
    with pytest.raises(ValueError):
        parse_kaleido(swapped_col)
    # Out-of-order row labels (swap A and B)
    lines = _build_v2().decode("utf-8").split("\r\n")
    idx_a_v2 = next(i for i, line in enumerate(lines) if line.startswith("A,"))
    swapped_rows = list(lines)
    swapped_rows[idx_a_v2], swapped_rows[idx_a_v2 + 1] = (
        swapped_rows[idx_a_v2 + 1],
        swapped_rows[idx_a_v2],
    )
    with pytest.raises(ValueError):
        parse_kaleido("\r\n".join(swapped_rows).encode("utf-8"))
    # Extra column on a data row
    extra_col = list(lines)
    extra_col[idx_a_v2] = extra_col[idx_a_v2] + ",9.9"
    with pytest.raises(ValueError):
        parse_kaleido("\r\n".join(extra_col).encode("utf-8"))
    # Missing row (drop row H)
    no_h = "\r\n".join(line for line in lines if not line.startswith("H,")).encode("utf-8")
    with pytest.raises(ValueError):
        parse_kaleido(no_h)
    # Interleaved blank line between row C and D
    interleaved = _build_v2().replace(b"\r\nD,", b"\r\n\r\nD,", 1)
    with pytest.raises(ValueError):
        parse_kaleido(interleaved)
    # Extra row I after H
    extra_row_i = b"\r\nI," + b",".join([b"0"] * 12) + b"\r\n\r\nAnalysis Result"
    extra_row = _build_v2().replace(b"\r\n\r\nAnalysis Result", extra_row_i, 1)
    with pytest.raises(ValueError):
        parse_kaleido(extra_row)
    # Truncated v3 row missing trailing comma (25 fields instead of 26)
    v3_lines = _build_v3().decode("utf-8").split("\r\n")
    idx_a = next(i for i, line in enumerate(v3_lines) if line.startswith("A,"))
    v3_lines[idx_a] = v3_lines[idx_a][:-1]
    with pytest.raises(ValueError):
        parse_kaleido("\r\n".join(v3_lines).encode("utf-8"))
    # Truncated file mid-metadata
    raw = _build_v3()
    with pytest.raises(ValueError):
        parse_kaleido(raw[: len(raw) // 2])


@pytest.mark.parametrize(
    "payload",
    [
        pytest.param(_build_v2(plate_repeat="2"), id="v2_plate_repeat"),
        pytest.param(_build_v2(well_repeat="2"), id="v2_well_repeat"),
        pytest.param(_build_v2(num_plate_repeats="2"), id="v2_basic_repeats"),
        pytest.param(_build_v2(meas_mode="Kinetic"), id="v2_kinetic"),
        pytest.param(_build_v2(exc_filter="450"), id="v2_exc_filter"),
        pytest.param(_build_v2(op="Luminescence 1"), id="v2_unsupported_op"),
        pytest.param(_build_v2(tech="ABS mono 2"), id="v2_tech_mismatch"),
        pytest.param(_build_v2(software_version="Kaleido 3.0.1"), id="v2_wrong_version"),
        pytest.param(_build_v2(footer="Exported with Kaleido 2.0.999.0"), id="v2_footer_mismatch"),
        pytest.param(
            _build_v2(extra_meas_lines=["Emission wavelength [nm],,,,535"]),
            id="v2_extra_ems",
        ),
        pytest.param(
            _build_v2(extra_meas_lines=["Tech,,,,ABS mono 1,ABS mono 2"]),
            id="v2_multiplex_col",
        ),
        pytest.param(_build_v2(extra_ops_lines=["Shake,,,,10"]), id="v2_extra_ops"),
        pytest.param(_build_v2(extra_analysis_lines=["Mean,,,,1.0"]), id="v2_extra_analysis"),
        pytest.param(_build_v2(analysis_result_lines=["Derived,1"]), id="v2_analysis_result"),
        pytest.param(_build_v2(exc_nm="0"), id="v2_zero_wl"),
        pytest.param(_build_v2(exc_nm="450/535"), id="v2_multi_wl"),
        pytest.param(_build_v3(repeat="2"), id="v3_repeat"),
        pytest.param(_build_v3(qualifiers=("1", "", "", "", "", "", "", "")), id="v3_loop"),
        pytest.param(_build_v3(qualifiers=("", "1", "", "", "", "", "", "")), id="v3_well_scan_x"),
        pytest.param(_build_v3(qualifiers=("", "", "1", "", "", "", "", "")), id="v3_well_scan_y"),
        pytest.param(_build_v3(qualifiers=("", "", "", "485", "", "", "", "")), id="v3_exc_qual"),
        pytest.param(_build_v3(qualifiers=("", "", "", "", "535", "", "", "")), id="v3_ems_qual"),
        pytest.param(_build_v3(qualifiers=("", "", "", "", "", "100", "", "")), id="v3_trf"),
        pytest.param(
            _build_v3(qualifiers=("", "", "", "", "", "", "Ratio", "")),
            id="v3_analysis_param",
        ),
        pytest.param(
            _build_v3(qualifiers=("", "", "", "", "", "", "", "Shift")),
            id="v3_labelfree_param",
        ),
        pytest.param(
            _build_v3(seq_ops=["Fluorescence intensity 1", "Fluorescence intensity 2"]),
            id="v3_two_seq",
        ),
        pytest.param(_build_v3(detail_op="Fluorescence intensity 2"), id="v3_op_mismatch"),
        pytest.param(_build_v3(op="TRF 1"), id="v3_unsupported_op"),
        pytest.param(_build_v3(direction="SIDE"), id="v3_bad_direction"),
        pytest.param(_build_v3(meas_mode="Scan"), id="v3_scan_mode"),
        pytest.param(_build_v3(export_format="CSV_LIST"), id="v3_csv_list"),
        pytest.param(_build_v3(format_options="Transposed"), id="v3_transposed_opt"),
        pytest.param(_build_v3(software_version="Kaleido 2.0.1"), id="v3_wrong_version"),
        pytest.param(_build_v3(footer="Exported with Kaleido 3.0.999"), id="v3_footer_mismatch"),
        pytest.param(
            _build_v3(extra_detail_lines=["Excitation Wavelength [nm],,,500"]),
            id="v3_dup_wl",
        ),
        pytest.param(
            _build_v3(extra_detail_lines=["Excitation Filter,,,F485"]),
            id="v3_filter_key",
        ),
        pytest.param(_build_v3(ems_nm="-535"), id="v3_neg_ems"),
    ],
)
def test_rejects_repeats_multiplex_and_incompatible_metadata(payload: bytes) -> None:
    with pytest.raises(ValueError):
        parse_kaleido(payload)


def test_rejects_concatenated_exports_and_duplicate_metadata() -> None:
    with pytest.raises(ValueError):
        parse_kaleido(_build_v2() + b"\r\n" + _build_v2())
    with pytest.raises(ValueError):
        parse_kaleido(_build_v3() + b"\r\n" + _build_v3())
    dup_ver = _build_v2().replace(
        b"Software version:,,Kaleido 2.0.100.1",
        b"Software version:,,Kaleido 2.0.100.1\r\nSoftware version:,,Kaleido 2.0.100.1",
        1,
    )
    with pytest.raises(ValueError):
        parse_kaleido(dup_ver)
    dup_bc = _build_v3().replace(
        b"Barcode,,SYNTH-BC-384",
        b"Barcode,,SYNTH-BC-384\r\nBarcode,,SYNTH-BC-384",
        1,
    )
    with pytest.raises(ValueError):
        parse_kaleido(dup_bc)


@pytest.mark.parametrize(
    "bad_cell",
    [
        "NaN",
        "nan",
        "Inf",
        "-Inf",
        "Infinity",
        "1e309",
        "-1e309",
        "1e-400",
        "overflow",
        "OVERFLOW",
        "-",
        "N/A",
        " 1.0",
        "1.0 ",
        "1.0\xa0",
        "1_000",
        '"1.0',
        '1"0',
    ],
)
def test_rejects_non_finite_and_malformed_well_fields(bad_cell: str) -> None:
    raw = _build_v2(cell_fn=lambda r, c: bad_cell if (r, c) == (0, 0) else "1.0")
    with pytest.raises(ValueError):
        parse_kaleido(raw)


def test_rejects_bad_types_encodings_controls_and_limits() -> None:
    for bad in ("not bytes", bytearray(b"abc"), b"", b"   \r\n", b"\xff\xfeabc", b"abc\x00def"):
        with pytest.raises(ValueError):
            parse_kaleido(bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        parse_kaleido(b"\x80\x81")  # invalid UTF-8
    with pytest.raises(ValueError):
        parse_kaleido(_build_v2(newline="\r"))  # bare CR
    with pytest.raises(ValueError):
        parse_kaleido(_build_v2(comment_text="bad\u202econtrol"))
    with pytest.raises(ValueError):
        parse_kaleido(b"a" * (MAX_BYTES + 1))
    with pytest.raises(ValueError):
        parse_kaleido(b"\n" * (MAX_LINES + 2) + b"x")
    with pytest.raises(ValueError):
        parse_kaleido(b"x" * (MAX_LINE_CHARS + 1))


def test_no_private_metadata_leakage_in_results_or_errors() -> None:
    sentinels = [
        "SECRET_BC_991",
        "SECRET_OWNER_992",
        "SECRET_PROTO_993",
        "SECRET_SERIAL_994",
        "SECRET_PATH_995",
        "SECRET_COMMENT_996",
        "2025-05-06",
    ]
    valid = _build_v3(
        barcode=sentinels[0],
        protocol_owner=sentinels[1],
        protocol_name=sentinels[2],
        serial=sentinels[3],
        export_path=rf"S:\lab\{sentinels[4]}\plate",
        comment_text=f"note {sentinels[5]}",
    )
    res_json = json.dumps(parse_kaleido(valid))
    for secret in sentinels:
        assert secret not in res_json

    bad = _build_v3(
        barcode=sentinels[0],
        protocol_owner=sentinels[1],
        protocol_name=sentinels[2],
        serial=sentinels[3],
        export_path=rf"S:\lab\{sentinels[4]}\plate",
        comment_text=f"note {sentinels[5]}",
        cell_fn=lambda r, c: "NaN" if (r, c) == (0, 0) else "1",
    )
    with pytest.raises(ValueError) as exc_info:
        parse_kaleido(bad)
    err = str(exc_info.value)
    for secret in sentinels:
        assert secret not in err

    v2_valid = _build_v2(
        barcode=sentinels[0],
        protocol_owner=sentinels[1],
        protocol_name=sentinels[2],
        serial=sentinels[3],
        comment_text=f"note {sentinels[5]}",
    )
    v2_json = json.dumps(parse_kaleido(v2_valid))
    for secret in sentinels:
        assert secret not in v2_json


@pytest.mark.parametrize("make,prefix", [(_build_v2, b"Barcode:,,"), (_build_v3, b"Barcode,,")])
def test_reject_conflicting_or_missing_plate_identifier_privately(make, prefix):
    public = b"001234"
    raw = make(barcode=public.decode())
    assert raw.count(prefix + public) == 1
    assert public.decode() not in json.dumps(parse_kaleido(raw))
    for replacement in (b"1234", b"001235", b""):
        with pytest.raises(ValueError, match="plate identifier") as err:
            parse_kaleido(raw.replace(prefix + public, prefix + replacement))
        assert public.decode() not in str(err.value)
        assert "001235" not in str(err.value)
