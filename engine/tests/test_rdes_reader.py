"""Synthetic regression tests for the pure-stdlib RDES v1 TSV reader."""

from __future__ import annotations

from dataclasses import FrozenInstanceError

import pytest

from loci_engine import rdes_reader
from loci_engine.rdes_reader import (
    MAX_BYTES,
    MAX_LINE_CHARS,
    MAX_NAME_CHARS,
    MAX_POINTS_PER_ROW,
    MAX_REACTIONS,
    MAX_TM_CALLS,
    MAX_TOTAL_READINGS,
    Reaction,
    Table,
    recognize,
)

BASE_HEADER = ("Well", "Sample", "Sample Type", "Target", "Target Type", "Dye")


def _build_table(
    call_col: str,
    axis: list[str],
    rows: list[list[str]],
    *,
    trailing_header_tab: bool = False,
    eol: str = "\n",
    final_eol: bool = True,
    bom: bool = False,
) -> bytes:
    header_cells = [*BASE_HEADER, call_col, *axis]
    if trailing_header_tab:
        header_cells.append("")
    lines = ["\t".join(header_cells), *("\t".join(row) for row in rows)]
    text = eol.join(lines) + (eol if final_eol else "")
    raw = text.encode("utf-8")
    return (b"\xef\xbb\xbf" + raw) if bom else raw


def _amp_row(
    well: str = "A1",
    sample: str = "S1",
    sample_type: str = "unkn",
    target: str = "Exon 1",
    target_type: str = "toi",
    dye: str = "SYBRGreen I",
    cq: str = "25.749",
    values: list[str] | None = None,
) -> list[str]:
    return [
        well,
        sample,
        sample_type,
        target,
        target_type,
        dye,
        cq,
        *(values if values is not None else ["668.43", "658"]),
    ]


def _melt_row(
    well: str = "A1",
    sample: str = "S1",
    sample_type: str = "unkn",
    target: str = "Exon 1",
    target_type: str = "toi",
    dye: str = "SYBRGreen I",
    tm: str = "87.800",
    values: list[str] | None = None,
) -> list[str]:
    return [
        well,
        sample,
        sample_type,
        target,
        target_type,
        dye,
        tm,
        *(values if values is not None else ["2779.61", "417.73"]),
    ]


@pytest.mark.parametrize(
    "unrelated",
    [
        b"",
        b"   \r\n\t\r\n",
        b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR",
        b"Date,Sample Name,Nucleic Acid(ng/uL)\n1/1/2024,S1,10.0\n",
        b"\xff\xfe" + "Date\tSample Name\n1/1/2024\tS1\n".encode("utf-16-le"),
        b"Software Version\t3.11\nPlate Number\t1\n",
        b"EnSight Results from Plate 1\n",
        b"Method name:\tAbsorbance\n",
        b"Well\tValue\nA1\t1.0\n",
        b"Well\tSample\tValue\nA1\tS1\t1.0\n",
        b"Well\tSample\tSample Type\tTarget\tTarget Type\tDyeExtra\tCq\t1\n"
        b"A1\tS1\tunkn\tT1\ttoi\tD1\t20\t1\n",
        b"X" * (MAX_BYTES + 16),
    ],
)
def test_unrelated_formats_return_none(unrelated: bytes) -> None:
    assert recognize(unrelated) is None


@pytest.mark.parametrize("bad_type", ["not bytes", None, bytearray(b"Well\tSample")])
def test_rejects_non_bytes_input(bad_type: object) -> None:
    with pytest.raises(ValueError):
        recognize(bad_type)  # type: ignore[arg-type]


def test_amplification_table_all_states_codes_and_trailing_header_tab() -> None:
    rows = [
        _amp_row(
            "P24", "S1", "unkn", "Exon 1", "toi", "SYBRGreen I", "25.749", ["668.43", "0", ""]
        ),
        _amp_row(
            "A1", "NTC", "ntc", "Exon 1", "toi", "SYBRGreen I", "-1.0", ["0.00", "", "554.79"]
        ),
        _amp_row("B12", "NAC1", "nac", "Ref 1", "ref", "FAM", "", ["", "", ""]),
        _amp_row("C3", "STD1", "std", "Ref 1", "ref", "FAM", "0.0", ["10", "20.5", "30.25"]),
        _amp_row("D4", "NTP1", "ntp", "Ref 1", "ref", "FAM", "-1", ["1.0", "2.0", "3.0"]),
        _amp_row("E5", "NRT1", "nrt", "Ref 1", "ref", "FAM", "0", ["0", "0.0", "1"]),
        _amp_row("F6", "POS1", "pos", "Ref 1", "ref", "FAM", "18.2", ["5", "6", "7"]),
        _amp_row("G7", "OPT1", "opt", "Ref 1", "ref", "FAM", "12", ["8", "9", "10"]),
    ]
    payload = _build_table(
        "Cq",
        ["3", "4", "40"],
        rows,
        trailing_header_tab=True,
        eol="\r\n",
        bom=True,
    )

    table = recognize(payload)
    assert isinstance(table, Table)
    assert table.role == "amplification"
    assert table.encoding == "utf-8-sig"
    assert table.axis == (3, 4, 40)
    assert all(type(c) is int for c in table.axis)
    assert table.raw_axis == ("3", "4", "40")
    assert len(table.rows) == 8

    # File order preserved (P24 before A1) and 1-based physical lines
    assert [r.well for r in table.rows] == ["P24", "A1", "B12", "C3", "D4", "E5", "F6", "G7"]
    assert [r.row for r in table.rows] == [2, 3, 4, 5, 6, 7, 8, 9]

    r0, r1, r2, r3, r4, r5 = table.rows[:6]
    assert isinstance(r0, Reaction)
    assert r0.state == "reported"
    assert r0.raw_call == "25.749"
    assert r0.calls == (25.749,)
    assert r0.values == (668.43, 0.0, None)
    assert r0.raw_values == ("668.43", "0", "")

    assert r1.state == "failed"
    assert r1.raw_call == "-1.0"
    assert r1.calls == ()
    assert r1.values == (0.0, None, 554.79)
    assert r1.raw_values == ("0.00", "", "554.79")

    assert r2.state == "missing"
    assert r2.raw_call == ""
    assert r2.calls == ()
    assert r2.values == (None, None, None)
    assert r2.raw_values == ("", "", "")

    assert r3.state == "reported"
    assert r3.raw_call == "0.0"
    assert r3.calls == (0.0,)

    assert r4.state == "failed"
    assert r4.raw_call == "-1"
    assert r4.calls == ()

    assert r5.state == "reported"
    assert r5.raw_call == "0"
    assert r5.calls == (0.0,)
    assert type(r5.calls[0]) is float

    # Table and Reaction immutability
    with pytest.raises(FrozenInstanceError):
        table.role = "melting"  # type: ignore[misc]
    with pytest.raises(FrozenInstanceError):
        r0.well = "A2"  # type: ignore[misc]


def test_melting_table_single_multi_and_missing_tm_without_trailing_tab() -> None:
    rows = [
        _melt_row(
            "A1", "gDNA", "unkn", "Exon 1", "toi", "SYBRGreen I", "87.800", ["2779.61", "417.73"]
        ),
        _melt_row(
            "A2", "gDNA", "unkn", "Exon 2", "toi", "SYBRGreen I", "82.600;79.000", ["3005.2", "0"]
        ),
        _melt_row("A11", "NTC", "ntc", "Exon 1", "toi", "SYBRGreen I", "", ["", "253.94"]),
    ]
    payload = _build_table(
        "Tm",
        ["60", "92.4"],
        rows,
        trailing_header_tab=False,
        final_eol=False,
    )

    table = recognize(payload)
    assert table is not None
    assert table.role == "melting"
    assert table.encoding == "utf-8"
    assert table.axis == (60.0, 92.4)
    assert all(type(t) is float for t in table.axis)
    assert table.raw_axis == ("60", "92.4")

    r0, r1, r2 = table.rows
    assert r0.state == "reported"
    assert r0.raw_call == "87.800"
    assert r0.calls == (87.8,)

    # Order of multiple Tm peaks preserved verbatim
    assert r1.state == "reported"
    assert r1.raw_call == "82.600;79.000"
    assert r1.calls == (82.6, 79.0)

    assert r2.state == "missing"
    assert r2.raw_call == ""
    assert r2.calls == ()
    assert r2.values == (None, 253.94)
    assert r2.raw_values == ("", "253.94")


def test_multiplex_same_well_and_replicates_across_wells() -> None:
    rows = [
        _amp_row("A1", "Patient 1", "unkn", "Gene A", "toi", "FAM", "21.5", ["100", "200"]),
        _amp_row("A2", "Patient 1", "unkn", "Gene A", "toi", "FAM", "21.7", ["105", "210"]),
        _amp_row("A1", "Patient 1", "unkn", "ACTB", "ref", "HEX", "19.2", ["300", "400"]),
        _amp_row("A2", "Patient 1", "unkn", "ACTB", "ref", "HEX", "19.4", ["305", "410"]),
    ]
    table = recognize(_build_table("Cq", ["1", "2"], rows))
    assert table is not None
    assert len(table.rows) == 4
    assert [(r.well, r.target, r.dye) for r in table.rows] == [
        ("A1", "Gene A", "FAM"),
        ("A2", "Gene A", "FAM"),
        ("A1", "ACTB", "HEX"),
        ("A2", "ACTB", "HEX"),
    ]


@pytest.mark.parametrize(
    "rows",
    [
        # Global sample type conflict across wells
        [
            _amp_row("A1", "S1", "unkn", "T1", "toi", "FAM"),
            _amp_row("A2", "S1", "std", "T1", "toi", "FAM"),
        ],
        # Global target type conflict across wells
        [
            _amp_row("A1", "S1", "unkn", "T1", "toi", "FAM"),
            _amp_row("A2", "S2", "unkn", "T1", "ref", "FAM"),
        ],
        # Global target dye conflict across wells
        [
            _amp_row("A1", "S1", "unkn", "T1", "toi", "FAM"),
            _amp_row("A2", "S2", "unkn", "T1", "toi", "HEX"),
        ],
        # Same well with different samples
        [
            _amp_row("A1", "S1", "unkn", "T1", "toi", "FAM"),
            _amp_row("A1", "S2", "unkn", "T2", "ref", "HEX"),
        ],
        # Exact duplicate reaction in same well
        [
            _amp_row("A1", "S1", "unkn", "T1", "toi", "FAM"),
            _amp_row("A1", "S1", "unkn", "T1", "toi", "FAM"),
        ],
        # Multiplex same well with duplicate dye
        [
            _amp_row("A1", "S1", "unkn", "T1", "toi", "SYBRGreen I"),
            _amp_row("A1", "S1", "unkn", "T2", "ref", "SYBRGreen I"),
        ],
    ],
)
def test_rejects_consistency_and_multiplex_violations(rows: list[list[str]]) -> None:
    with pytest.raises(ValueError):
        recognize(_build_table("Cq", ["1", "2"], rows))


@pytest.mark.parametrize(
    "raw_payload",
    [
        # Two trailing header tabs
        b"Well\tSample\tSample Type\tTarget\tTarget Type\tDye\tCq\t1\t2\t\t\n"
        b"A1\tS1\tunkn\tT1\ttoi\tFAM\t20\t1\t2\n",
        # Extra trailing tab in data row (even when header has one trailing tab)
        b"Well\tSample\tSample Type\tTarget\tTarget Type\tDye\tCq\t1\t2\t\n"
        b"A1\tS1\tunkn\tT1\ttoi\tFAM\t20\t1\t2\t\n",
        # Short / ragged data row
        b"Well\tSample\tSample Type\tTarget\tTarget Type\tDye\tCq\t1\t2\n"
        b"A1\tS1\tunkn\tT1\ttoi\tFAM\t20\t1\n",
        # Long / data-shift row
        b"Well\tSample\tSample Type\tTarget\tTarget Type\tDye\tCq\t1\t2\n"
        b"A1\tS1\tunkn\tT1\ttoi\tFAM\t20\t1\t2\t3\n",
        # Missing axis columns
        b"Well\tSample\tSample Type\tTarget\tTarget Type\tDye\tCq\n",
        b"Well\tSample\tSample Type\tTarget\tTarget Type\tDye\tCq\t\n",
        # Header only, no reaction rows
        b"Well\tSample\tSample Type\tTarget\tTarget Type\tDye\tCq\t1\t2\n",
        # Invalid column 7
        b"Well\tSample\tSample Type\tTarget\tTarget Type\tDye\tCt\t1\n"
        b"A1\tS1\tunkn\tT1\ttoi\tFAM\t20\t1\n",
        b"Well\tSample\tSample Type\tTarget\tTarget Type\tDye\tCq \t1\n"
        b"A1\tS1\tunkn\tT1\ttoi\tFAM\t20\t1\n",
        # Wrong case, CSV, leading blank/space, or trailing space in col 6
        b"well\tsample\tsample type\ttarget\ttarget type\tdye\tcq\t1\n"
        b"A1\tS1\tunkn\tT1\ttoi\tFAM\t20\t1\n",
        b"Well,Sample,Sample Type,Target,Target Type,Dye,Cq,1\nA1,S1,unkn,T1,toi,FAM,20,1\n",
        b"\nWell\tSample\tSample Type\tTarget\tTarget Type\tDye\tCq\t1\n"
        b"A1\tS1\tunkn\tT1\ttoi\tFAM\t20\t1\n",
        b" Well\tSample\tSample Type\tTarget\tTarget Type\tDye\tCq\t1\n"
        b"A1\tS1\tunkn\tT1\ttoi\tFAM\t20\t1\n",
        b"Well\tSample\tSample Type\tTarget\tTarget Type\tDye \tCq\t1\n"
        b"A1\tS1\tunkn\tT1\ttoi\tFAM\t20\t1\n",
        # Interior blank line and trailing blank line
        b"Well\tSample\tSample Type\tTarget\tTarget Type\tDye\tCq\t1\n"
        b"A1\tS1\tunkn\tT1\ttoi\tFAM\t20\t1\n\n"
        b"A2\tS1\tunkn\tT1\ttoi\tFAM\t21\t2\n",
        b"Well\tSample\tSample Type\tTarget\tTarget Type\tDye\tCq\t1\n"
        b"A1\tS1\tunkn\tT1\ttoi\tFAM\t20\t1\n\n",
        # Unsupported encodings, double BOM, bare CR, NUL, invalid UTF-8
        b"\xff\xfe"
        + "Well\tSample\tSample Type\tTarget\tTarget Type\tDye\tCq\t1\n".encode("utf-16-le"),
        b"\xfe\xff"
        + "Well\tSample\tSample Type\tTarget\tTarget Type\tDye\tCq\t1\n".encode("utf-16-be"),
        b"\xff\xfe\x00\x00"
        + "Well\tSample\tSample Type\tTarget\tTarget Type\tDye\tCq\t1\n".encode("utf-32-le"),
        b"\x00\x00\xfe\xff"
        + "Well\tSample\tSample Type\tTarget\tTarget Type\tDye\tCq\t1\n".encode("utf-32-be"),
        b"\xef\xbb\xbf\xef\xbb\xbfWell\tSample\tSample Type\tTarget\tTarget Type\tDye\tCq\t1\n"
        b"A1\tS1\tunkn\tT1\ttoi\tFAM\t20\t1\n",
        b"Well\tSample\tSample Type\tTarget\tTarget Type\tDye\tCq\t1\r"
        b"A1\tS1\tunkn\tT1\ttoi\tFAM\t20\t1\r",
        b"Well\tSample\tSample Type\tTarget\tTarget Type\tDye\tCq\t1\n"
        b"A1\tS1\tunkn\tT1\ttoi\tFAM\t20\t1\r",
        b"Well\tSample\tSample Type\tTarget\tTarget Type\tDye\tCq\t1\n"
        b"A1\tS\x001\tunkn\tT1\ttoi\tFAM\t20\t1\n",
        b"Well\tSample\tSample Type\tTarget\tTarget Type\tDye\tCq\t1\n"
        b"A1\tS\xff1\tunkn\tT1\ttoi\tFAM\t20\t1\n",
    ],
)
def test_rejects_malformed_structure_and_encoding(raw_payload: bytes) -> None:
    with pytest.raises(ValueError):
        recognize(raw_payload)


@pytest.mark.parametrize(
    "bad_cycles",
    [
        ["0", "1"],
        ["-1", "1"],
        ["01", "2"],
        ["1.0", "2.0"],
        ["3", "3"],
        ["4", "3"],
        [" 1", "2"],
        ["1 ", "2"],
        ["1e1", "20"],
        ["1_0", "20"],
        ["\u0661", "\u0662"],
        ["1234567890123"],
    ],
)
def test_rejects_invalid_cycle_axes(bad_cycles: list[str]) -> None:
    row = _amp_row(values=["1.0"] * len(bad_cycles))
    with pytest.raises(ValueError):
        recognize(_build_table("Cq", bad_cycles, [row]))


@pytest.mark.parametrize(
    "bad_temps",
    [
        ["60.0", "60.0"],
        ["60", "60.0"],
        ["61.0", "60.5"],
        ["-1.0", "60.0"],
        ["60,4", "60,8"],
        ["6e1", "61"],
        [" 60", "61"],
        ["60 ", "61"],
        ["60.", "61"],
        [".5", "1.0"],
        ["060", "61"],
        ["+60", "61"],
        ["NaN", "61"],
        ["inf", "61"],
        ["60.0000000000000001", "60.0000000000000002"],
    ],
)
def test_rejects_invalid_temperature_axes(bad_temps: list[str]) -> None:
    row = _melt_row(values=["1.0"] * len(bad_temps))
    with pytest.raises(ValueError):
        recognize(_build_table("Tm", bad_temps, [row]))


@pytest.mark.parametrize(
    "bad_well",
    ["", "A0", "A25", "Q1", "Z12", "A01", "a1", "1", "R1C1", " A1", "A1 ", "A-1"],
)
def test_rejects_invalid_wells(bad_well: str) -> None:
    with pytest.raises(ValueError):
        recognize(_build_table("Cq", ["1", "2"], [_amp_row(well=bad_well)]))


@pytest.mark.parametrize("bad_sample_type", ["", "UNKN", "unknown", " ntc", "ntc ", "ctrl"])
def test_rejects_invalid_sample_types(bad_sample_type: str) -> None:
    with pytest.raises(ValueError):
        recognize(_build_table("Cq", ["1", "2"], [_amp_row(sample_type=bad_sample_type)]))


@pytest.mark.parametrize("bad_target_type", ["", "TOI", "REF", "reference", " toi", "ref "])
def test_rejects_invalid_target_types(bad_target_type: str) -> None:
    with pytest.raises(ValueError):
        recognize(_build_table("Cq", ["1", "2"], [_amp_row(target_type=bad_target_type)]))


@pytest.mark.parametrize(
    "bad_name",
    [
        "",
        " ",
        " S1",
        "S1 ",
        "A" * (MAX_NAME_CHARS + 1),
        "S1\x07",
        "S1\x7f",
        "S1\x85",
        "S1\u202e",
        "S1\u2066",
        "S1\u200e",
        "S1\u200f",
        "S1\u061c",
        "S1\u2028",
        "S1\u2029",
        "S1\ufeff",
        "S1\ufffd",
        "S1\u200b",
        "S1\xa0x",
        "/etc/passwd",
        "dir/sample",
        r"C:\lab\sample.tsv",
        r"\\server\share",
        "../secret",
        "..",
        ".",
        "file:///etc/passwd",
        "C:secret.tsv",
    ],
)
@pytest.mark.parametrize("field", ["sample", "target", "dye"])
def test_rejects_invalid_names_controls_bidi_and_paths(field: str, bad_name: str) -> None:
    row = _amp_row(**{field: bad_name})
    with pytest.raises(ValueError):
        recognize(_build_table("Cq", ["1", "2"], [row]))


@pytest.mark.parametrize(
    "bad_val",
    [
        "-1",
        "-0.1",
        "-0.0",
        "-0",
        "+1.0",
        "NaN",
        "nan",
        "inf",
        "-inf",
        "Infinity",
        "1e3",
        "1E+2",
        "1e-400",
        "1e-320",
        "1e500",
        "1,5",
        "1,000",
        "1_000",
        ".5",
        "5.",
        "01.5",
        " 1.0",
        "1.0 ",
        " ",
        "N/A",
        "\u0661\u0662",
        "0." + "0" * 350 + "1",
        "9" * 350,
    ],
)
def test_rejects_invalid_fluorescence_readings(bad_val: str) -> None:
    row = _amp_row(values=["100.0", bad_val])
    with pytest.raises(ValueError):
        recognize(_build_table("Cq", ["1", "2"], [row]))


def test_explicit_underflow_and_overflow_checks_independent_of_token_length(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(rdes_reader, "MAX_NUMBER_CHARS", 500)
    for bad in ("0." + "0" * 350 + "1", "0." + "0" * 315 + "1", "9" * 350):
        with pytest.raises(ValueError):
            recognize(_build_table("Cq", ["1", "2"], [_amp_row(values=["1.0", bad])]))


@pytest.mark.parametrize(
    "bad_cq",
    [
        "-0",
        "-0.0",
        "-0.5",
        "-1.5",
        "-2.0",
        "-01.0",
        "-1.",
        "-1.0001",
        "+25.0",
        "25.0;26.0",
        " 25.0",
        "25.0 ",
        "25,749",
        "2.5e1",
        "NaN",
        "inf",
        "N/A",
    ],
)
def test_rejects_invalid_cq_values(bad_cq: str) -> None:
    with pytest.raises(ValueError):
        recognize(_build_table("Cq", ["1", "2"], [_amp_row(cq=bad_cq)]))


@pytest.mark.parametrize(
    "bad_tm",
    [
        "-1.0",
        "-0.0",
        "79.0; 82.6",
        "79.0 ;82.6",
        "79.0;",
        ";79.0",
        "79.0;;82.6",
        ";",
        " 79.0",
        "79.0 ",
        "79,0",
        "7.9e1",
        "NaN",
        "inf",
        ";".join(["80.0"] * (MAX_TM_CALLS + 1)),
    ],
)
def test_rejects_invalid_tm_values(bad_tm: str) -> None:
    with pytest.raises(ValueError):
        recognize(_build_table("Tm", ["60", "61"], [_melt_row(tm=bad_tm)]))


def test_enforces_size_line_point_reaction_and_reading_bounds(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert MAX_BYTES == 8 * 1024 * 1024
    assert MAX_REACTIONS == 2048
    assert MAX_POINTS_PER_ROW == 4096
    assert MAX_TOTAL_READINGS == 250_000
    assert MAX_LINE_CHARS == 65_536

    # Byte bound on recognized RDES prefix
    prefix = b"Well\tSample\tSample Type\tTarget\tTarget Type\tDye\tCq\t1\n"
    with pytest.raises(ValueError):
        recognize(prefix + b"A" * (MAX_BYTES + 1 - len(prefix)))

    # Physical line length bound
    long_line = (
        "Well\tSample\tSample Type\tTarget\tTarget Type\tDye\tCq\t1\n"
        + "A1\t"
        + ("S" * MAX_LINE_CHARS)
        + "\tunkn\tT1\ttoi\tFAM\t20\t1\n"
    ).encode("utf-8")
    with pytest.raises(ValueError):
        recognize(long_line)

    # Points per row bound (with and without trailing header tab)
    monkeypatch.setattr(rdes_reader, "MAX_POINTS_PER_ROW", 3)
    assert (
        recognize(
            _build_table(
                "Cq",
                ["1", "2", "3"],
                [_amp_row(values=["1", "2", "3"])],
                trailing_header_tab=True,
            )
        )
        is not None
    )
    with pytest.raises(ValueError):
        recognize(
            _build_table(
                "Cq",
                ["1", "2", "3", "4"],
                [_amp_row(values=["1", "2", "3", "4"])],
            )
        )
    # Excessive tabs in header or data row rejected before split
    many_tabs_header = (
        "Well\tSample\tSample Type\tTarget\tTarget Type\tDye\tCq"
        + "\t1" * 20
        + "\nA1\tS1\tunkn\tT1\ttoi\tFAM\t20"
        + "\t1" * 20
        + "\n"
    ).encode()
    with pytest.raises(ValueError):
        recognize(many_tabs_header)
    many_tabs_row = (
        "Well\tSample\tSample Type\tTarget\tTarget Type\tDye\tCq\t1\n" + "\t" * 50_000 + "\n"
    ).encode()
    with pytest.raises(ValueError):
        recognize(many_tabs_row)

    # Reaction count bound
    monkeypatch.setattr(rdes_reader, "MAX_REACTIONS", 2)
    two_rows = [_amp_row(well="A1"), _amp_row(well="A2")]
    assert recognize(_build_table("Cq", ["1", "2"], two_rows)) is not None
    three_rows = [*two_rows, _amp_row(well="A3")]
    with pytest.raises(ValueError):
        recognize(_build_table("Cq", ["1", "2"], three_rows))

    # Total readings bound
    monkeypatch.setattr(rdes_reader, "MAX_REACTIONS", 10)
    monkeypatch.setattr(rdes_reader, "MAX_TOTAL_READINGS", 4)
    assert recognize(_build_table("Cq", ["1", "2"], two_rows)) is not None
    with pytest.raises(ValueError):
        recognize(_build_table("Cq", ["1", "2"], three_rows))


def test_errors_never_echo_private_text_filenames_or_cell_numbers() -> None:
    sentinels = (
        "SECRET_PATIENT_77",
        "/private/lab/patient_42.tsv",
        "PRIVATE_TARGET_99",
        "PRIVATE_DYE_88",
        "987654.321",
        "BAD_CELL_TOKEN",
    )
    bad_payloads = [
        _build_table("Cq", ["1", "2"], [_amp_row(well="BAD_CELL_TOKEN", sample=sentinels[0])]),
        _build_table("Cq", ["1", "2"], [_amp_row(sample=sentinels[1])]),
        _build_table(
            "Cq", ["1", "2"], [_amp_row(sample=sentinels[0], sample_type="BAD_CELL_TOKEN")]
        ),
        _build_table("Cq", ["1", "2"], [_amp_row(target=sentinels[1])]),
        _build_table(
            "Cq", ["1", "2"], [_amp_row(target=sentinels[2], target_type="BAD_CELL_TOKEN")]
        ),
        _build_table("Cq", ["1", "2"], [_amp_row(dye=sentinels[1])]),
        _build_table("Cq", ["1", "2"], [_amp_row(sample=sentinels[0], cq="-987654.321")]),
        _build_table(
            "Tm", ["60", "61"], [_melt_row(sample=sentinels[0], tm="987654.321;BAD_CELL_TOKEN")]
        ),
        _build_table(
            "Cq", ["1", "2"], [_amp_row(sample=sentinels[0], values=["1.0", "-987654.321"])]
        ),
        _build_table("Cq", ["987654.321"], [_amp_row(values=["1.0"])]),
        _build_table("Tm", ["987654.321", "987654.321"], [_melt_row(values=["1.0", "2.0"])]),
        _build_table(
            "Cq",
            ["1", "2"],
            [
                _amp_row("A1", sentinels[0], "unkn", sentinels[2], "toi", sentinels[3]),
                _amp_row("A2", sentinels[0], "std", sentinels[2], "toi", sentinels[3]),
            ],
        ),
        _build_table(
            "Cq",
            ["1", "2"],
            [
                _amp_row("A1", sentinels[0], "unkn", sentinels[2], "toi", sentinels[3]),
                _amp_row("A1", sentinels[0], "unkn", sentinels[2], "toi", sentinels[3]),
            ],
        ),
        (
            "Well\tSample\tSample Type\tTarget\tTarget Type\tDye\tCq\t1\n"
            f"A1\t{sentinels[0]}\tunkn\t{sentinels[2]}\ttoi\t{sentinels[3]}\t20\t1\t987654.321\n"
        ).encode(),
        (
            "Well\tSample\tSample Type\tTarget\tTarget Type\tDye\tCq\t1\n"
            f"A1\t{sentinels[0]}\tunkn\t{sentinels[2]}\ttoi\t{sentinels[3]}\t20\t1\n"
        ).encode()
        + b"\xff",
    ]
    for payload in bad_payloads:
        with pytest.raises(ValueError) as exc_info:
            recognize(payload)
        message = str(exc_info.value)
        for sentinel in sentinels:
            assert sentinel not in message
