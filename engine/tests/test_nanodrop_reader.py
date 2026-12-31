"""Synthetic regression tests for the pure-stdlib NanoDrop One reader."""

from __future__ import annotations

import csv
import json

import pytest

from loci_engine import nanodrop_reader
from loci_engine.nanodrop_reader import (
    MAX_BYTES,
    MAX_LINE_CHARS,
    MAX_MEASUREMENTS,
    MAX_POINTS_PER_TRACE,
    MAX_TOTAL_POINTS,
    parse_nanodrop,
)

PREFIX_10 = [
    "Date",
    "Sample Name",
    "Nucleic Acid(ng/uL)",
    "A260/A280",
    "A260/A230",
    "A260",
    "A280",
    "Nucleic Acid Factor",
    "Baseline Correction (nm)",
    "Baseline Absorbance",
]

ACCLARO_14_U = [
    " Corrected (ng/uL)",
    " Corrected %CV",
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
]

ACCLARO_14_MICRO = [" Corrected (ng/\u00b5L)", *ACCLARO_14_U[1:]]


def _make_spectra_block(
    sample: str,
    timestamp: str,
    points: list[tuple[str, str]],
    *,
    calibration: bool = True,
    metrics: list[tuple[str, str]] | None = None,
    eol: str = "\r\n",
) -> str:
    lines = [sample, timestamp, "Wavelength (nm)\t10mm Absorbance"]
    if calibration:
        lines.extend(
            [
                "//WLCalib: Shift \t0.17000\t",
                "//WLCalib: 261S \t-0.08000\t",
                "//QSpecEnd: ",
            ]
        )
    if metrics:
        for key, val in metrics:
            lines.append(f"{key}\t{val}")
    for wl, ab in points:
        lines.append(f"{wl}\t{ab}")
    return eol.join(lines)


def test_spectra_with_calibration_and_embedded_metrics() -> None:
    block1 = _make_spectra_block(
        "Sample A",
        "1/11/2024 1:05:30 AM",
        [("220.0", "9.686"), ("220.5", "0.000"), ("225.25", ""), ("350.0", "-0.007")],
        calibration=True,
        metrics=[
            (" A260/A280 ", "2.673"),
            ("A260/A230", "0.000"),
            ("A260", ""),
            ("A280", "-0.004"),
        ],
    )
    block2 = _make_spectra_block(
        "Sample A",
        "1/11/2024 1:05:30 AM",
        [("190.0", "-0.0"), ("260.0", "1.250")],
        calibration=False,
        metrics=None,
    )
    payload = (block1 + "\r\n\r\n\r\n" + block2 + "\r\n\r\n").encode("utf-8")

    result = parse_nanodrop(payload)
    assert json.loads(json.dumps(result, allow_nan=False)) == result
    assert result["role"] == "spectra"
    assert result["encoding"] == "utf-8"
    assert len(result["measurements"]) == 2

    m1, m2 = result["measurements"]
    assert m1["sample"] == "Sample A"
    assert m1["timestamp"] == "1/11/2024 1:05:30 AM"
    assert m1["row"] == 1
    assert m1["metrics"] == {
        "A260/A280": "2.673",
        "A260/A230": "0.000",
        "A260": None,
        "A280": "-0.004",
    }
    assert m1["points"] == [
        [220.0, 9.686, 11],
        [220.5, 0.0, 12],
        [225.25, None, 13],
        [350.0, -0.007, 14],
    ]

    # Duplicate sample preserved as distinct measurement with exact physical row
    assert m2["sample"] == "Sample A"
    assert m2["timestamp"] == "1/11/2024 1:05:30 AM"
    assert m2["row"] == 17
    assert m2["metrics"] == {}
    assert m2["points"] == [[190.0, 0.0, 20], [260.0, 1.25, 21]]


def test_spectra_without_calibration_with_metrics_and_without_metrics() -> None:
    block_metrics = _make_spectra_block(
        "6 1",
        "5/14/2024 5:04 PM",
        [("230.0", "1.500"), ("260.0", "2.000")],
        calibration=False,
        metrics=[("A260", "2.000")],
        eol="\n",
    )
    block_plain = _make_spectra_block(
        "6 2",
        "5/14/2024 5:05 PM",
        [("190.0", "10.666"), ("191.5", "-0.507")],
        calibration=True,
        metrics=None,
        eol="\n",
    )
    payload = (block_metrics + "\n\n" + block_plain + "\n").encode("utf-8")

    result = parse_nanodrop(payload)
    assert result["role"] == "spectra"
    assert len(result["measurements"]) == 2
    assert result["measurements"][0]["metrics"] == {"A260": "2.000"}
    assert result["measurements"][0]["points"] == [[230.0, 1.5, 5], [260.0, 2.0, 6]]
    assert result["measurements"][1]["row"] == 8
    assert result["measurements"][1]["metrics"] == {}
    assert result["measurements"][1]["points"] == [[190.0, 10.666, 14], [191.5, -0.507, 15]]


def test_spectra_utf16_and_utf8_sig_encodings() -> None:
    text = _make_spectra_block("S1", "2024-01-11 01:05", [("260.0", "0.500")], calibration=False)

    res_sig = parse_nanodrop(b"\xef\xbb\xbf" + text.encode("utf-8"))
    assert res_sig["encoding"] == "utf-8-sig"
    assert res_sig["measurements"][0]["points"] == [[260.0, 0.5, 4]]

    res_le = parse_nanodrop(b"\xff\xfe" + text.encode("utf-16-le"))
    assert res_le["encoding"] == "utf-16-le"
    assert res_le["measurements"][0]["sample"] == "S1"

    res_be = parse_nanodrop(b"\xfe\xff" + text.encode("utf-16-be"))
    assert res_be["encoding"] == "utf-16-be"
    assert res_be["measurements"][0]["sample"] == "S1"


def test_summary_csv_10_col_utf8_sig_preserves_precision_and_negatives() -> None:
    lines = [
        ",".join(PREFIX_10),
        '01/11/2024 01:05,"Sample, 1",2.584,2.673,0.010,0.052,0.019,50,340,0.083',
        "01/11/2024 01:52,Sample 2,-0.026,-4.970,0,-0.001,-0.009,50.00,340,0.051",
    ]
    payload = b"\xef\xbb\xbf" + "\r\n".join(lines).encode("utf-8")

    result = parse_nanodrop(payload)
    assert json.loads(json.dumps(result, allow_nan=False)) == result
    assert result["role"] == "summary"
    assert result["encoding"] == "utf-8-sig"
    assert len(result["measurements"]) == 2

    m1, m2 = result["measurements"]
    assert m1["row"] == 2
    assert m1["sample"] == "Sample, 1"
    assert m1["timestamp"] == "01/11/2024 01:05"
    assert m1["points"] == []
    assert m1["metrics"] == {
        "Nucleic Acid(ng/uL)": "2.584",
        "A260/A280": "2.673",
        "A260/A230": "0.010",
        "A260": "0.052",
        "A280": "0.019",
        "Nucleic Acid Factor": "50",
        "Baseline Correction (nm)": "340",
        "Baseline Absorbance": "0.083",
    }

    assert m2["row"] == 3
    assert m2["metrics"]["Nucleic Acid(ng/uL)"] == "-0.026"
    assert m2["metrics"]["A260/A280"] == "-4.970"
    assert m2["metrics"]["A260/A230"] == "0"
    assert m2["metrics"]["Nucleic Acid Factor"] == "50.00"


def test_summary_csv_24_col_acclaro_duplicates_and_missing_vs_zero() -> None:
    header = ",".join(PREFIX_10 + ACCLARO_14_U)
    row1 = (
        "7/19/2023 3:27:29 PM,Sample 1,715.462,1.882,0.000,14.309,7.601,50,340,0.812,"
        '700.100,1.25,"Phenol, residual",0.120,0.50,0.015,,,,,,,,'
    )
    row2 = "7/12/2023 5:52:34 PM,Sample 1,1011.898,1.903,2.068,,,,,,,,,,,,,,,,,,,"
    payload = ("\r\n".join([header, row1, row2]) + "\r\n\r\n").encode("utf-8")

    result = parse_nanodrop(payload)
    assert result["role"] == "summary"
    assert result["encoding"] == "utf-8"
    assert len(result["measurements"]) == 2

    m1, m2 = result["measurements"]
    assert m1["row"] == 2
    assert m1["sample"] == "Sample 1"
    assert m1["metrics"]["A260/A230"] == "0.000"
    assert m1["metrics"]["Corrected (ng/uL)"] == "700.100"
    assert m1["metrics"]["Corrected %CV"] == "1.25"
    assert m1["metrics"]["Impurity 1"] == "Phenol, residual"
    assert m1["metrics"]["Impurity 1 A260"] == "0.120"
    assert m1["metrics"]["Impurity 2"] is None
    assert m1["metrics"]["Impurity 3 mM"] is None

    assert m2["row"] == 3
    assert m2["sample"] == "Sample 1"
    assert m2["timestamp"] == "7/12/2023 5:52:34 PM"
    assert m2["metrics"]["A260"] is None
    assert m2["metrics"]["Baseline Absorbance"] is None
    assert m2["metrics"]["Corrected (ng/uL)"] is None


def test_summary_tsv_utf16_24_header_with_exact_10_and_24_data_cols() -> None:
    header = "\t".join(PREFIX_10 + ACCLARO_14_MICRO)
    row_10 = "\t".join(
        [
            "1/11/2024 1:05:30 AM",
            "Sample 1",
            "2.584",
            "2.673",
            "0.010",
            "0.052",
            "0.019",
            "50.00",
            "340",
            "0.083",
        ]
    )
    row_24 = "\t".join(
        [
            "1/11/2024 1:14:56 AM",
            "Sample 2",
            "-0.026",
            "0.055",
            "0.000",
            "-0.001",
            "-0.009",
            "50.00",
            "340",
            "0.051",
            "2.400",
            "0.80",
            "Protein",
            "0.010",
            "1.0",
            "0.002",
            "",
            "",
            "",
            "",
            "",
            "",
            "",
            "",
        ]
    )
    payload = b"\xff\xfe" + ("\r\n".join([header, row_10, row_24]) + "\r\n").encode("utf-16-le")

    result = parse_nanodrop(payload)
    assert result["role"] == "summary"
    assert result["encoding"] == "utf-16-le"
    assert len(result["measurements"]) == 2

    m1, m2 = result["measurements"]
    assert m1["row"] == 2
    assert len(m1["metrics"]) == 22
    assert m1["metrics"]["Corrected (ng/\u00b5L)"] is None
    assert m1["metrics"]["Corrected %CV"] is None
    assert m1["metrics"]["Impurity 3 mM"] is None

    assert m2["row"] == 3
    assert m2["metrics"]["Corrected (ng/\u00b5L)"] == "2.400"
    assert m2["metrics"]["Impurity 1"] == "Protein"
    assert m2["metrics"]["Impurity 2"] is None


def test_summary_cp1252_micro_sign_supported() -> None:
    header = ",".join(PREFIX_10 + ACCLARO_14_MICRO)
    row = "1/11/2024 1:05:30 AM,S1,10.0,1.8,2.0,0.2,0.1,50,340,0.01" + "," * 14
    payload = (header + "\r\n" + row).encode("cp1252")

    result = parse_nanodrop(payload)
    assert result["role"] == "summary"
    assert result["encoding"] == "cp1252"
    assert "Corrected (ng/\u00b5L)" in result["measurements"][0]["metrics"]


@pytest.mark.parametrize(
    "bad_input",
    [
        b"",
        b"   \r\n\t\r\n",
        b"\xef\xbb\xbf",
        b"\xff\xfe",
        b"\xff\xfe\x00\x00Date",
        b"\x00\x00\xfe\xffDate",
        b"Date\x00,Sample Name",
        b"\xff\xfeA",
        b"Sample 1\r1/1/2024\rWavelength (nm)\t10mm Absorbance\r220.0\t1.0",
        b"Sample 1\n1/1/2024\x07\nWavelength (nm)\t10mm Absorbance\n220.0\t1.0",
        ("Sample 1\n1/1/2024\u2028\nWavelength (nm)\t10mm Absorbance\n220.0\t1.0").encode("utf-8"),
    ],
)
def test_rejects_empty_binary_and_bad_encoding_inputs(bad_input: bytes) -> None:
    with pytest.raises(ValueError):
        parse_nanodrop(bad_input)


def test_rejects_non_bytes_input() -> None:
    with pytest.raises(ValueError):
        parse_nanodrop("not bytes")  # type: ignore[arg-type]


def test_rejects_wide_table_format() -> None:
    wide_header = "\t".join(
        ["Date and Time", "Sample Name", "Username", "A260/A280", "220.0", "220.5"]
    )
    wide_row = "\t".join(["1/11/2024 1:05:30 AM", "Sample 1", "2.673", "0.010", "9.686", "9.532"])
    payload = "\r\n".join(
        [
            "Application:\tdsDNA",
            "Serial number:\tAZY0000001",
            wide_header,
            wide_row,
        ]
    ).encode("utf-8")

    with pytest.raises(ValueError):
        parse_nanodrop(payload)


@pytest.mark.parametrize(
    "payload_text",
    [
        # Header only, no rows
        ",".join(PREFIX_10) + "\n",
        # Wrong column order
        ",".join(["Sample Name", "Date", *PREFIX_10[2:]]) + "\nS1,1/1/2024,1,1,1,1,1,50,340,0.1\n",
        # Partial Acclaro header (11 cols)
        ",".join(PREFIX_10 + [" Corrected (ng/uL)"]) + "\n1/1/2024,S1,1,1,1,1,1,50,340,0.1,1\n",
        # Extra trailing comma on 10-col header
        ",".join(PREFIX_10) + ",\n1/1/2024,S1,1,1,1,1,1,50,340,0.1,\n",
        # 9 data cols on 10-col header
        ",".join(PREFIX_10) + "\n1/1/2024,S1,1,1,1,1,1,50,340\n",
        # 11 data cols on 24-col header (must be exact 10 or exact 24)
        "\t".join(PREFIX_10 + ACCLARO_14_U)
        + "\n"
        + "\t".join(["1/1/2024", "S1", "1", "1", "1", "1", "1", "50", "340", "0.1", "2.0"])
        + "\n",
        # 23 data cols on 24-col header
        ",".join(PREFIX_10 + ACCLARO_14_U)
        + "\n"
        + ",".join(["1/1/2024", "S1", "1", "1", "1", "1", "1", "50", "340", "0.1"] + [""] * 13)
        + "\n",
        # Interior blank row
        ",".join(PREFIX_10)
        + "\n1/1/2024,S1,1,1,1,1,1,50,340,0.1\n\n1/1/2024,S2,1,1,1,1,1,50,340,0.1\n",
        # Missing timestamp
        ",".join(PREFIX_10) + "\n,S1,1,1,1,1,1,50,340,0.1\n",
        # Missing sample name
        ",".join(PREFIX_10) + "\n1/1/2024,   ,1,1,1,1,1,50,340,0.1\n",
        # Non-finite NaN / Inf / overflow
        ",".join(PREFIX_10) + "\n1/1/2024,S1,NaN,1,1,1,1,50,340,0.1\n",
        ",".join(PREFIX_10) + "\n1/1/2024,S1,1,inf,1,1,1,50,340,0.1\n",
        ",".join(PREFIX_10) + "\n1/1/2024,S1,1e500,1,1,1,1,50,340,0.1\n",
        # Underscore float / non-numeric text / Unicode digits
        ",".join(PREFIX_10) + "\n1/1/2024,S1,1_000,1,1,1,1,50,340,0.1\n",
        ",".join(PREFIX_10) + "\n1/1/2024,S1,N/A,1,1,1,1,50,340,0.1\n",
        ",".join(PREFIX_10) + "\n1/1/2024,S1,\u0661\u0662,1,1,1,1,50,340,0.1\n",
        # Malformed CSV quotes
        ",".join(PREFIX_10) + '\n1/1/2024,"S1,1,1,1,1,1,50,340,0.1\n',
        ",".join(PREFIX_10) + '\n1/1/2024,"S1"extra,1,1,1,1,1,50,340,0.1\n',
        ",".join(PREFIX_10) + '\n1/1/2024,S"1,1,1,1,1,1,50,340,0.1\n',
    ],
)
def test_rejects_malformed_summary_inputs(payload_text: str) -> None:
    with pytest.raises(ValueError):
        parse_nanodrop(payload_text.encode("utf-8"))


@pytest.mark.parametrize(
    "payload_text",
    [
        # Wrong spectra header
        "S1\n1/1/2024\nWavelength (nm)\tAbsorbance\n220.0\t1.0\n",
        # Leading blank line
        "\nS1\n1/1/2024\nWavelength (nm)\t10mm Absorbance\n220.0\t1.0\n",
        # Empty points block
        "S1\n1/1/2024\nWavelength (nm)\t10mm Absorbance\n//QSpecEnd: \n\n",
        # Duplicate wavelength
        "S1\n1/1/2024\nWavelength (nm)\t10mm Absorbance\n220.0\t1.0\n220.0\t1.1\n",
        # Decreasing wavelength
        "S1\n1/1/2024\nWavelength (nm)\t10mm Absorbance\n221.0\t1.0\n220.5\t1.1\n",
        # Zero / negative wavelength
        "S1\n1/1/2024\nWavelength (nm)\t10mm Absorbance\n0.0\t1.0\n",
        "S1\n1/1/2024\nWavelength (nm)\t10mm Absorbance\n-220.0\t1.0\n",
        # Non-finite wavelength or absorbance (including first row)
        "S1\n1/1/2024\nWavelength (nm)\t10mm Absorbance\nNaN\t1.0\n",
        "S1\n1/1/2024\nWavelength (nm)\t10mm Absorbance\ninf\t1.0\n",
        "S1\n1/1/2024\nWavelength (nm)\t10mm Absorbance\n220.0\tNaN\n",
        "S1\n1/1/2024\nWavelength (nm)\t10mm Absorbance\n220.0\t-inf\n",
        "S1\n1/1/2024\nWavelength (nm)\t10mm Absorbance\n220.0\t1e500\n",
        # Corrupted wavelength must not be misclassified as embedded metric
        "S1\n1/1/2024\nWavelength (nm)\t10mm Absorbance\n220nm\t1.0\n221.0\t1.1\n",
        # Metric row appearing after spectral points began
        "S1\n1/1/2024\nWavelength (nm)\t10mm Absorbance\n220.0\t1.0\nA260\t0.5\n",
        # Duplicate embedded metric key
        "S1\n1/1/2024\nWavelength (nm)\t10mm Absorbance\nA260\t0.5\nA260\t0.6\n220.0\t1.0\n",
        # Non-finite / non-numeric embedded metric value
        "S1\n1/1/2024\nWavelength (nm)\t10mm Absorbance\nA260\tNaN\n220.0\t1.0\n",
        "S1\n1/1/2024\nWavelength (nm)\t10mm Absorbance\nA260\tbad\n220.0\t1.0\n",
        # Bad calibration directive / calibration after QSpecEnd / calibration after points
        "S1\n1/1/2024\nWavelength (nm)\t10mm Absorbance\n//Unknown:\t1.0\n220.0\t1.0\n",
        "S1\n1/1/2024\nWavelength (nm)\t10mm Absorbance\n//WLCalib: Shift\tNaN\n220.0\t1.0\n",
        (
            "S1\n1/1/2024\nWavelength (nm)\t10mm Absorbance\n"
            "//QSpecEnd: \n//WLCalib: Shift\t0.1\n220.0\t1.0\n"
        ),
        "S1\n1/1/2024\nWavelength (nm)\t10mm Absorbance\n220.0\t1.0\n//WLCalib: Shift\t0.1\n",
        # Extra column in point row
        "S1\n1/1/2024\nWavelength (nm)\t10mm Absorbance\n220.0\t1.0\t0.2\n",
        # Second block malformed
        (
            "S1\n1/1/2024\nWavelength (nm)\t10mm Absorbance\n220.0\t1.0\n\n"
            "S2\n1/1/2024\nBad\tHdr\n220.0\t1.0\n"
        ),
    ],
)
def test_rejects_malformed_spectra_inputs(payload_text: str) -> None:
    with pytest.raises(ValueError):
        parse_nanodrop(payload_text.encode("utf-8"))


def test_enforces_size_and_count_bounds(monkeypatch: pytest.MonkeyPatch) -> None:
    # Byte bound (actual constant check)
    with pytest.raises(ValueError):
        parse_nanodrop(b"a" * (MAX_BYTES + 1))

    # Line length bound
    long_sample = "S" * (MAX_LINE_CHARS + 1)
    long_line_payload = (
        f"{long_sample}\n1/1/2024\nWavelength (nm)\t10mm Absorbance\n220\t1\n"
    ).encode()
    with pytest.raises(ValueError):
        parse_nanodrop(long_line_payload)

    # Measurement bound in summary
    monkeypatch.setattr(nanodrop_reader, "MAX_MEASUREMENTS", 2)
    header = ",".join(PREFIX_10)
    row = "1/1/2024,S,1,1,1,1,1,50,340,0.1"
    assert len(parse_nanodrop("\n".join([header, row, row]).encode())["measurements"]) == 2
    with pytest.raises(ValueError):
        parse_nanodrop("\n".join([header, row, row, row]).encode())

    # Measurement bound in spectra
    blk = _make_spectra_block("S", "1/1/2024", [("220.0", "1.0")], calibration=False, eol="\n")
    assert len(parse_nanodrop("\n\n".join([blk, blk]).encode())["measurements"]) == 2
    with pytest.raises(ValueError):
        parse_nanodrop("\n\n".join([blk, blk, blk]).encode())

    # Points per trace bound
    monkeypatch.setattr(nanodrop_reader, "MAX_POINTS_PER_TRACE", 2)
    blk_ok = _make_spectra_block(
        "S", "1/1/2024", [("220.0", "1.0"), ("221.0", "1.1")], calibration=False, eol="\n"
    )
    assert len(parse_nanodrop(blk_ok.encode())["measurements"][0]["points"]) == 2
    blk_bad = _make_spectra_block(
        "S",
        "1/1/2024",
        [("220.0", "1.0"), ("221.0", "1.1"), ("222.0", "1.2")],
        calibration=False,
        eol="\n",
    )
    with pytest.raises(ValueError):
        parse_nanodrop(blk_bad.encode())

    # Total points bound across traces
    monkeypatch.setattr(nanodrop_reader, "MAX_POINTS_PER_TRACE", 3)
    monkeypatch.setattr(nanodrop_reader, "MAX_TOTAL_POINTS", 3)
    blk_two = _make_spectra_block(
        "S", "1/1/2024", [("220.0", "1.0"), ("221.0", "1.1")], calibration=False, eol="\n"
    )
    blk_one = _make_spectra_block("S2", "1/1/2024", [("220.0", "1.0")], calibration=False, eol="\n")
    assert len(parse_nanodrop((blk_two + "\n\n" + blk_one).encode())["measurements"]) == 2
    with pytest.raises(ValueError):
        parse_nanodrop((blk_two + "\n\n" + blk_two).encode())

    # Sanity-check exported production bounds
    assert MAX_BYTES == 8 * 1024 * 1024
    assert MAX_MEASUREMENTS == 2048
    assert MAX_TOTAL_POINTS == 250_000
    assert MAX_POINTS_PER_TRACE == 32_000


def test_errors_never_leak_raw_values_or_paths() -> None:
    sentinels = ("SECRET_SAMPLE_999", "/private/lab/patient_42.tsv", "BAD_TOKEN_XYZ")
    bad_payloads = [
        f"{sentinels[0]}\n{sentinels[1]}\nWrong\tHeader\n220\t1\n".encode(),
        (
            f"{','.join(PREFIX_10)}\n1/1/2024,{sentinels[0]},{sentinels[2]},1,1,1,1,50,340,0.1\n"
        ).encode(),
        (
            f"{sentinels[0]}\n1/1/2024\nWavelength (nm)\t10mm Absorbance\n220.0\t{sentinels[2]}\n"
        ).encode(),
        (
            f"{sentinels[0]}\n1/1/2024\nWavelength (nm)\t10mm Absorbance\n"
            f"//BadDir:{sentinels[1]}\t1.0\n220.0\t1.0\n"
        ).encode(),
        b"\xef\xbb\xbf" + sentinels[0].encode() + b"\xff\xfe",
    ]
    for payload in bad_payloads:
        with pytest.raises(ValueError) as exc_info:
            parse_nanodrop(payload)
        message = str(exc_info.value)
        for sentinel in sentinels:
            assert sentinel not in message


def test_does_not_mutate_global_csv_settings() -> None:
    limit_before = csv.field_size_limit()
    dialects_before = csv.list_dialects()

    payload = (",".join(PREFIX_10) + "\n1/1/2024,S1,1.0,1.8,2.0,0.2,0.1,50,340,0.01\n").encode()
    parse_nanodrop(payload)

    assert csv.field_size_limit() == limit_before
    assert csv.list_dialects() == dialects_before


@pytest.mark.parametrize("value", ["4e-900", "-0.1E-400", "1" * 160])
def test_rejects_underflow_instead_of_turning_a_measurement_into_zero(value):
    raw = _make_spectra_block("A", "1:00", [("255.5", value)])
    with pytest.raises(ValueError):
        parse_nanodrop(raw.encode())


def test_corrupt_text_cannot_merge_samples_or_hide_a_malformed_first_wavelength():
    raw = _make_spectra_block("A", "1:00", [("255", "-1.34"), ("280", "-0")])
    for payload in [
        b"\xc3" + raw.encode(),
        raw.replace("255", "O55").encode(),
        raw.replace("255", "foo").encode(),
        raw.replace("1:00", "\u202e1:00").encode(),
        raw.replace("1:00", "w" * 1000).encode(),
    ]:
        with pytest.raises(ValueError):
            parse_nanodrop(payload)


def test_preserves_physical_rows_for_reported_metrics_and_calibration():
    raw = _make_spectra_block(
        "A", "1:00", [("255", "-1.34")], metrics=[("A260", "0.20"), ("A280", "0")]
    )
    row = parse_nanodrop(raw.encode())["measurements"][0]
    assert row["metric_rows"] == {"A260": 7, "A280": 8}
    assert row["calibration"] == [["Shift", "0.17000", 4], ["261S", "-0.08000", 5]]
