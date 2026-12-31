"""Targeted synthetic unit tests for the bounded Gen5 3.x kinetic absorbance reader."""

from __future__ import annotations

import json

import pytest

from loci_engine.gen5_reader import (
    COLS_96,
    MAX_BYTES,
    PROFILE_ID,
    ROWS_96,
    parse_gen5,
)


def _format_hms(total_seconds: int) -> str:
    h, rem = divmod(total_seconds, 3600)
    m, s = divmod(rem, 60)
    return f"{h}:{m:02d}:{s:02d}"


def _build_synthetic_gen5(
    *,
    version: str = "3.12.08",
    extra_preamble: list[str] | None = None,
    plate_type: str = "96 WELL PLATE",
    kinetic_spec: str = "Runtime 0:30:00 (HH:MM:SS), Interval 0:00:30, 61 Reads",
    read_mode: str = "Absorbance Endpoint",
    read_area: str = "Full Plate",
    wavelength_line: str = "Wavelengths:  420",
    read_speed_line: str | None = "Read Speed: Normal",
    layout_rows: tuple[str, ...] = ROWS_96,
    layout_cols: tuple[str, ...] = COLS_96,
    layout_overrides: dict[str, tuple[str, str]] | None = None,
    section_wavelength: str = "420",
    temp_header: str = "T\u00b0 420",
    kinetic_well_order: list[str] | None = None,
    frame_times: list[int] | None = None,
    frame_temps: list[str] | None = None,
    reading_overrides: dict[tuple[int, str], str] | None = None,
    results_rows: tuple[str, ...] = ROWS_96,
    results_cols: tuple[str, ...] = COLS_96,
    results_mean_v_label: str = "Mean V [420]",
    results_overrides: dict[str, tuple[str, str]] | None = None,
    include_curve_footnote: bool = True,
    trailing_lines: list[str] | None = None,
    newline: str = "\n",
) -> bytes:
    lines: list[str] = [
        f"Software Version\t{version}",
        "",
        "Experiment File Path:\tC:\\Synthetic\\Secret_Path\\run.xpt",
        "Protocol File Path:\tC:\\Synthetic\\Secret_Proto\\assay.prt",
        "",
        "Plate Number\tPlate 1",
        "Date\t1/2/2026",
        "Time\t8:05:09 AM",
        "Reader Type:\tn/a",
        "Reader Serial Number:\tSN-999999-SECRET",
        "Reading Type\tFile",
    ]
    if extra_preamble:
        lines.extend(extra_preamble)

    lines.extend(
        [
            "",
            "Procedure Details",
            "",
            f"Plate Type\t{plate_type}",
            f"Start Kinetic\t{kinetic_spec}",
            f"    Read\t{read_mode}",
            f"\t{read_area}",
            f"\t{wavelength_line}",
        ]
    )
    if read_speed_line is not None:
        lines.append(f"\t{read_speed_line}")
    lines.extend(["End Kinetic", "", "Layout", "\t" + "\t".join(layout_cols)])

    layout_overrides = layout_overrides or {}
    for r in layout_rows:
        ids: list[str] = []
        concs: list[str] = []
        for c in layout_cols:
            well = f"{r}{c}"
            if well in layout_overrides:
                wid, cd = layout_overrides[well]
            elif r in ("A", "B"):
                wid = f"STD{c}"
                cd = "0" if c == "12" else str(int(c) * 2)
            else:
                wid = f"SPL{c}"
                cd = ""
            ids.append(wid)
            concs.append(cd)
        lines.append(f"{r}\t" + "\t".join(ids) + "\tWell ID")
        lines.append("\t" + "\t".join(concs) + "\tConc/Dil")

    wells_hdr = kinetic_well_order or [f"{r}{c}" for r in ROWS_96 for c in COLS_96]
    times = frame_times if frame_times is not None else [0, 150, 300]
    temps = frame_temps if frame_temps is not None else [""] * len(times)
    reading_overrides = reading_overrides or {}
    lines.extend(["", section_wavelength, "", f"Time\t{temp_header}\t" + "\t".join(wells_hdr)])
    for fi, t_sec in enumerate(times):
        row_vals = [reading_overrides.get((fi, w), f"{0.05 + 0.01 * fi:.3f}") for w in wells_hdr]
        lines.append(f"{_format_hms(t_sec)}\t{temps[fi]}\t" + "\t".join(row_vals))

    results_overrides = results_overrides or {}
    lines.extend(["", "Results", "\t" + "\t".join(results_cols)])
    for r in results_rows:
        mvs: list[str] = []
        rconcs: list[str] = []
        for c in results_cols:
            well = f"{r}{c}"
            if well in results_overrides:
                mv, rc = results_overrides[well]
            elif c == "2":
                mv, rc = "34.100", ">40.000"
            elif c == "12":
                mv, rc = "0.250", "<0.000"
            else:
                mv, rc = "12.500", "10.250"
            mvs.append(mv)
            rconcs.append(rc)
        lines.append(f"{r}\t" + "\t".join(mvs) + f"\t{results_mean_v_label}")
        lines.append("\t" + "\t".join(rconcs) + "\t[Concentration]")

    if include_curve_footnote:
        lines.extend(
            [
                "",
                "Curve Fitting Results",
                "",
                "Curve Name\tCurve Formula\tA\tB\tC\tD\tR2\tFit F Prob",
                "Curve\tY = (A-D)/(1+(X/C)^B) + D\t1.0\t2.0\t3.0\t4.0\t0.999\t?????",
            ]
        )
    if trailing_lines:
        lines.extend(trailing_lines)
    lines.append("")
    return newline.join(lines).encode("utf-8")


def test_parse_nominal_synthetic_with_damaged_temp_and_cadence_mismatch() -> None:
    raw = _build_synthetic_gen5(
        extra_preamble=["Comments\tCONFIDENTIAL_LAB_COMMENT"],
        temp_header="T\ufffd 420",
        frame_times=[0, 150, 300],
        frame_temps=["", "", ""],
        layout_overrides={
            "A1": ("STD1", "40"),
            "B1": ("STD1", "40"),
            "A12": ("BLK", "0"),
            "C1": ("", ""),
        },
        reading_overrides={
            (0, "A1"): "-0.012",
            (0, "A2"): "0.000",
            (0, "A3"): "",
            (0, "A4"): "OVRFLW",
            (1, "A4"): "Overflow",
            (2, "H12"): "+1.234",
        },
        results_overrides={
            "A1": ("-1.250", "<=0.500"),
            "A2": ("35.000", ">40.000"),
            "A3": ("", ""),
            "A12": ("0.100", "<0.000"),
            "B1": ("10.500", ">=25.000"),
        },
        include_curve_footnote=True,
    )
    res = parse_gen5(raw)
    serialized = json.dumps(res, allow_nan=False)

    assert res["profile"] == PROFILE_ID
    assert res["metadata"] == {
        "software_version": "3.12.08",
        "plate_number": "Plate 1",
        "date": "1/2/2026",
        "time": "8:05:09 AM",
        "reader_type": "n/a",
        "reading_type": "File",
    }
    assert res["protocol"] == {
        "plate_type": "96 WELL PLATE",
        "read_mode": "Absorbance Endpoint",
        "read_area": "Full Plate",
        "wavelength_nm": 420,
        "read_speed": "Normal",
        "declared_runtime_seconds": 1800,
        "declared_interval_seconds": 30,
        "declared_reads": 61,
    }

    # Sensitive paths, serials, comments and curve formulae never returned.
    for forbidden in (
        "Secret_Path",
        "Secret_Proto",
        "SN-999999-SECRET",
        "CONFIDENTIAL_LAB_COMMENT",
        "Y = (A-D)",
        "?????",
    ):
        assert forbidden not in serialized

    # Layout: repeated labels preserved, zero distinct from blank, units never inferred.
    assert res["layout"]["concentration_unit"] is None
    assert res["layout"]["wells"]["A1"]["well_id"] == "STD1"
    assert res["layout"]["wells"]["B1"]["well_id"] == "STD1"
    assert res["layout"]["wells"]["A12"]["conc_dil"] == 0.0
    assert res["layout"]["wells"]["C1"]["well_id"] is None
    assert res["layout"]["wells"]["C1"]["conc_dil"] is None
    assert res["layout"]["wells"]["A1"]["column"] == 2
    assert res["layout"]["wells"]["A12"]["column"] == 13

    # Kinetic timing surfaces both declared (61 / 30 s) and actual (3 / 150 s) without inventing.
    kin = res["kinetic"]
    assert kin["temperature_header_damaged"] is True
    assert kin["timing"] == {
        "actual_frame_count": 3,
        "actual_first_seconds": 0,
        "actual_last_seconds": 300,
        "actual_interval_seconds": 150,
        "actual_unique_intervals_seconds": [150],
        "matches_declared_reads": False,
        "matches_declared_interval": False,
    }
    assert res["warnings"] == [
        "damaged_temperature_header_replacement_char",
        "declared_and_observed_read_count_differ",
        "declared_and_observed_interval_differ",
    ]

    # Signed, zero, missing, OVRFLW and Overflow preserved as distinct states with 1-based coords.
    col_by_well = {
        entry["well"]: (idx, entry["column"]) for idx, entry in enumerate(kin["well_columns"])
    }
    assert col_by_well["A1"] == (0, 3)
    assert col_by_well["H12"] == (95, 98)
    f0, f1, f2 = kin["frames"]
    assert f0["line"] == kin["header_line"] + 1
    assert f1["line"] == kin["header_line"] + 2
    assert f2["line"] == kin["header_line"] + 3
    assert f0["values"][0] == -0.012 and f0["states"][0] == "value"
    assert f0["values"][1] == 0.0 and f0["states"][1] == "value"
    assert f0["values"][2] is None and f0["states"][2] == "missing"
    assert f0["values"][3] is None and f0["states"][3] == "overflow"
    assert f1["values"][3] is None and f1["states"][3] == "overflow"
    assert f2["values"][95] == 1.234 and f2["states"][95] == "value"

    # Vendor results separate Mean V and verbatim qualified concentration.
    vr = res["vendor_results"]
    assert vr["concentration_unit"] is None
    assert vr["wells"]["A1"]["mean_v"] == -1.25
    assert vr["wells"]["A1"]["concentration"] == {"raw": "<=0.500", "qualifier": "<=", "value": 0.5}
    assert vr["wells"]["A2"]["concentration"] == {"raw": ">40.000", "qualifier": ">", "value": 40.0}
    assert vr["wells"]["A3"]["mean_v"] is None and vr["wells"]["A3"]["concentration"] is None
    assert vr["wells"]["A12"]["concentration"] == {"raw": "<0.000", "qualifier": "<", "value": 0.0}
    assert vr["wells"]["B1"]["concentration"] == {
        "raw": ">=25.000",
        "qualifier": ">=",
        "value": 25.0,
    }
    assert vr["wells"]["C3"]["concentration"] == {
        "raw": "10.250",
        "qualifier": None,
        "value": 10.25,
    }
    raw_lines = raw.decode("utf-8").splitlines()
    assert res["curve_footnote"] == {
        "present": True,
        "header_line": raw_lines.index("Curve Name\tCurve Formula\tA\tB\tC\tD\tR2\tFit F Prob") + 1,
        "row_count": 1,
    }
    assert raw_lines[f0["line"] - 1].startswith("0:00:00\t\t-0.012\t0.000\t\tOVRFLW")
    assert raw_lines[res["layout"]["wells"]["A1"]["well_id_line"] - 1].startswith("A\tSTD1\t")
    assert raw_lines[vr["wells"]["A1"]["mean_v_line"] - 1].startswith("A\t-1.250\t")
    assert raw_lines[vr["wells"]["A1"]["concentration_line"] - 1].startswith("\t<=0.500\t")


def test_parse_clean_temp_no_footnote_crlf_bom_and_matching_cadence() -> None:
    raw = b"\xef\xbb\xbf" + _build_synthetic_gen5(
        kinetic_spec="Runtime 0:01:00 (HH:MM:SS), Interval 0:00:30, 3 Reads",
        read_speed_line=None,
        temp_header="T\u00b0 420",
        frame_times=[0, 30, 60],
        frame_temps=["25.1", "25.2", "25.3"],
        include_curve_footnote=False,
        newline="\r\n",
    )
    res = parse_gen5(raw)
    assert res["warnings"] == []
    assert res["protocol"]["read_speed"] is None
    assert res["kinetic"]["temperature_header_damaged"] is False
    assert [f["temperature"] for f in res["kinetic"]["frames"]] == [25.1, 25.2, 25.3]
    assert res["kinetic"]["timing"]["matches_declared_reads"] is True
    assert res["kinetic"]["timing"]["matches_declared_interval"] is True
    assert res["curve_footnote"] == {"present": False, "row_count": 0}


def test_single_frame_and_nonuniform_intervals() -> None:
    one = parse_gen5(
        _build_synthetic_gen5(
            kinetic_spec="Runtime 0:00:00 (HH:MM:SS), Interval 0:00:30, 1 Reads",
            frame_times=[0],
            frame_temps=[""],
            include_curve_footnote=False,
        )
    )
    assert one["kinetic"]["timing"]["actual_interval_seconds"] is None
    assert one["kinetic"]["timing"]["matches_declared_interval"] is None
    assert one["warnings"] == []

    nonuniform = parse_gen5(
        _build_synthetic_gen5(
            kinetic_spec="Runtime 0:03:00 (HH:MM:SS), Interval 0:01:00, 3 Reads",
            frame_times=[0, 60, 180],
            frame_temps=["", "", ""],
            include_curve_footnote=False,
        )
    )
    assert nonuniform["kinetic"]["timing"]["actual_interval_seconds"] is None
    assert nonuniform["kinetic"]["timing"]["actual_unique_intervals_seconds"] == [60, 120]
    assert nonuniform["warnings"] == ["declared_and_observed_interval_differ"]


def test_reads_declared_row_column_and_well_ids_without_transposition() -> None:
    rev_cols = tuple(reversed(COLS_96))
    swapped_rows = ("B", "A", "C", "D", "E", "F", "G", "H")
    col_major_wells = [f"{r}{c}" for c in COLS_96 for r in ROWS_96]
    raw = _build_synthetic_gen5(
        layout_rows=swapped_rows,
        layout_cols=rev_cols,
        layout_overrides={"A1": ("TARGET_A1", "7.5"), "B12": ("TARGET_B12", "0")},
        kinetic_well_order=col_major_wells,
        reading_overrides={(0, "A1"): "0.111", (0, "B1"): "0.222", (0, "B12"): "0.999"},
        results_rows=swapped_rows,
        results_cols=rev_cols,
        results_overrides={"A1": ("11.1", "5.5"), "B12": ("22.2", "<0.000")},
    )
    res = parse_gen5(raw)
    assert res["layout"]["rows"] == list(swapped_rows)
    assert res["layout"]["columns"] == list(rev_cols)
    assert res["layout"]["wells"]["A1"]["well_id"] == "TARGET_A1"
    assert res["layout"]["wells"]["A1"]["column"] == 13  # column "1" is last in reversed header
    assert res["layout"]["wells"]["B12"]["column"] == 2  # column "12" is first in reversed header
    assert res["vendor_results"]["wells"]["A1"]["mean_v"] == 11.1
    assert res["vendor_results"]["wells"]["B12"]["mean_v"] == 22.2
    assert res["kinetic"]["well_columns"][0] == {"well": "A1", "column": 3}
    assert res["kinetic"]["well_columns"][1] == {"well": "B1", "column": 4}
    assert res["kinetic"]["frames"][0]["values"][0] == 0.111
    assert res["kinetic"]["frames"][0]["values"][1] == 0.222


def test_rejects_damaged_temp_header_when_any_temp_present_or_extra_ufffd() -> None:
    with pytest.raises(ValueError) as exc:
        parse_gen5(
            _build_synthetic_gen5(
                temp_header="T\ufffd 420",
                frame_times=[0, 150],
                frame_temps=["", "25.0"],
            )
        )
    assert "25.0" not in str(exc.value)

    with pytest.raises(ValueError):
        parse_gen5(
            _build_synthetic_gen5(
                temp_header="T\u00b0 420",
                layout_overrides={"A1": ("BAD\ufffdLABEL", "1")},
            )
        )

    with pytest.raises(ValueError):
        parse_gen5(
            _build_synthetic_gen5(
                temp_header="T\ufffd 420",
                extra_preamble=["Comments\thidden\ufffdchar"],
                frame_times=[0, 150],
                frame_temps=["", ""],
            )
        )


def test_rejects_bounds_encoding_and_never_echoes_secrets() -> None:
    with pytest.raises(ValueError):
        parse_gen5("not bytes")  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        parse_gen5(b"")
    with pytest.raises(ValueError):
        parse_gen5(b"x" * (MAX_BYTES + 1))
    with pytest.raises(ValueError):
        parse_gen5(b"Software Version\t3.12.08\x00\n")
    with pytest.raises(ValueError):
        parse_gen5(b"\xff\xfeinvalid")
    with pytest.raises(ValueError):
        parse_gen5(_build_synthetic_gen5(newline="\r"))
    with pytest.raises(ValueError):
        parse_gen5(_build_synthetic_gen5(extra_preamble=["Comments\tbad\x07ctrl"]))
    with pytest.raises(ValueError):
        parse_gen5(_build_synthetic_gen5(extra_preamble=["Software Version\t3.12.08"]))

    # Exceed MAX_WELL_FRAMES (2605 * 96 = 250,080 > 250,000) while remaining << 8 MiB.
    too_many_frames = _build_synthetic_gen5(
        frame_times=list(range(2605)),
        frame_temps=[""] * 2605,
        include_curve_footnote=False,
    )
    assert len(too_many_frames) < MAX_BYTES
    with pytest.raises(ValueError):
        parse_gen5(too_many_frames)

    # Error messages must never echo user tokens or sensitive values.
    canary = "CANARY_SECRET_XYZ_987"
    with pytest.raises(ValueError) as exc:
        parse_gen5(_build_synthetic_gen5(extra_preamble=[f"UnknownKey\t{canary}"]))
    assert canary not in str(exc.value)


@pytest.mark.parametrize(
    "bad_token",
    [
        "NaN",
        "Inf",
        "-Inf",
        "Infinity",
        "1e400",
        "1e-400",
        "-1e-400",
        "1e-320",
        "Underflow",
        "UNDFLW",
        "?????",
        "abc",
    ],
)
def test_rejects_invalid_nonfinite_and_underflow_readings(bad_token: str) -> None:
    with pytest.raises(ValueError) as exc:
        parse_gen5(_build_synthetic_gen5(reading_overrides={(0, "A1"): bad_token}))
    assert bad_token not in str(exc.value)


@pytest.mark.parametrize("bad_conc", ["NaN", "Inf", "1e-400", ">NaN", "<1e-400", "?????", "=1+1"])
def test_rejects_invalid_vendor_concentrations(bad_conc: str) -> None:
    with pytest.raises(ValueError) as exc:
        parse_gen5(_build_synthetic_gen5(results_overrides={"A1": ("10.0", bad_conc)}))
    assert bad_conc not in str(exc.value)


@pytest.mark.parametrize("bad_num", ["NaN", "Inf", "1e-400", "?????", "Underflow"])
def test_rejects_invalid_mean_v_and_clean_temperature(bad_num: str) -> None:
    with pytest.raises(ValueError) as exc1:
        parse_gen5(_build_synthetic_gen5(results_overrides={"A1": (bad_num, "10.0")}))
    assert bad_num not in str(exc1.value)

    with pytest.raises(ValueError) as exc2:
        parse_gen5(
            _build_synthetic_gen5(
                temp_header="T\u00b0 420",
                frame_times=[0, 150],
                frame_temps=["25.0", bad_num],
            )
        )
    assert bad_num not in str(exc2.value)


def test_rejects_unsupported_and_malformed_layouts_and_procedures() -> None:
    # Unsupported Gen5 version, plate type, read mode, area, multi-wavelength.
    with pytest.raises(ValueError):
        parse_gen5(_build_synthetic_gen5(version="2.09"))
    with pytest.raises(ValueError):
        parse_gen5(_build_synthetic_gen5(plate_type="384 WELL PLATE"))
    with pytest.raises(ValueError):
        parse_gen5(_build_synthetic_gen5(read_mode="Fluorescence Endpoint"))
    with pytest.raises(ValueError):
        parse_gen5(_build_synthetic_gen5(read_area="A1:D6"))
    with pytest.raises(ValueError):
        parse_gen5(_build_synthetic_gen5(wavelength_line="Wavelengths:  420, 560"))
    with pytest.raises(ValueError):
        parse_gen5(_build_synthetic_gen5(section_wavelength="560"))
    with pytest.raises(ValueError):
        parse_gen5(_build_synthetic_gen5(results_mean_v_label="Mean V [560]"))

    # Duplicate or transposed layout columns/rows.
    with pytest.raises(ValueError):
        parse_gen5(_build_synthetic_gen5(layout_cols=("1", "1", *COLS_96[2:])))
    with pytest.raises(ValueError):
        parse_gen5(_build_synthetic_gen5(layout_cols=ROWS_96))
    with pytest.raises(ValueError):
        parse_gen5(_build_synthetic_gen5(layout_rows=("A", "A", *ROWS_96[2:])))
    with pytest.raises(ValueError):
        parse_gen5(_build_synthetic_gen5(layout_rows=ROWS_96[:-1]))

    # Negative Conc/Dil and unsafe Well IDs (formula, script, path).
    for bad_layout in (
        {"A1": ("STD1", "-1")},
        {"A1": ("=CMD()", "1")},
        {"A1": ("<script>", "1")},
        {"A1": ("C:\\secret", "1")},
    ):
        with pytest.raises(ValueError):
            parse_gen5(_build_synthetic_gen5(layout_overrides=bad_layout))


def test_rejects_truncated_trailing_raw_reads_and_duplicate_or_multiplate_sections() -> None:
    base = _build_synthetic_gen5(include_curve_footnote=False).decode("utf-8")

    # Truncated kinetic row (drop last tab column).
    truncated = base.replace(
        "\n0:02:30\t\t" + "\t".join(["0.060"] * 96), "\n0:02:30\t\t" + "\t".join(["0.060"] * 95)
    )
    with pytest.raises(ValueError):
        parse_gen5(truncated.encode("utf-8"))

    # Trailing extra tab column on kinetic row.
    trailing_col = base.replace(
        "\n0:02:30\t\t" + "\t".join(["0.060"] * 96),
        "\n0:02:30\t\t" + "\t".join(["0.060"] * 96) + "\t",
    )
    with pytest.raises(ValueError):
        parse_gen5(trailing_col.encode("utf-8"))

    # Trailing orphaned kinetic read after blank line before Results.
    orphan_read = base.replace(
        "\n\nResults\n",
        "\n\n0:07:30\t\t" + "\t".join(["0.080"] * 96) + "\n\nResults\n",
    )
    with pytest.raises(ValueError):
        parse_gen5(orphan_read.encode("utf-8"))

    # Missing End Kinetic and truncated file before Results.
    with pytest.raises(ValueError):
        parse_gen5(base.replace("End Kinetic\n", "").encode("utf-8"))
    with pytest.raises(ValueError):
        parse_gen5(base.split("\nResults\n")[0].encode("utf-8"))

    # Non-increasing or zero kinetic frames.
    with pytest.raises(ValueError):
        parse_gen5(_build_synthetic_gen5(frame_times=[]))
    with pytest.raises(ValueError):
        parse_gen5(_build_synthetic_gen5(frame_times=[0, 150, 150]))
    with pytest.raises(ValueError):
        parse_gen5(_build_synthetic_gen5(frame_times=[0, 300, 150]))

    # Duplicate well in kinetic header.
    dup_wells = [f"{r}{c}" for r in ROWS_96 for c in COLS_96]
    dup_wells[-1] = "A1"
    with pytest.raises(ValueError):
        parse_gen5(_build_synthetic_gen5(kinetic_well_order=dup_wells))

    # Ambiguous multi-plate / duplicate trailing sections.
    with pytest.raises(ValueError):
        parse_gen5(_build_synthetic_gen5(trailing_lines=["", "Plate Number\tPlate 2"]))
    with pytest.raises(ValueError):
        parse_gen5(
            _build_synthetic_gen5(include_curve_footnote=False, trailing_lines=["", "Results"])
        )
    with pytest.raises(ValueError):
        parse_gen5(_build_synthetic_gen5(trailing_lines=["", "Curve Fitting Results"]))

    # Truncated curve footnote (header only, no curve rows).
    with pytest.raises(ValueError):
        parse_gen5(
            _build_synthetic_gen5(
                include_curve_footnote=False,
                trailing_lines=["", "Curve Fitting Results", "", "Curve Name\tCurve Formula\tA"],
            )
        )


def test_source_spelling_and_field_limits():
    signals = {(0, "A1"): "1.23000", (0, "A2"): "OVRFLW", (0, "A3"): ""}
    result = parse_gen5(_build_synthetic_gen5(reading_overrides=signals))
    assert result["kinetic"]["frames"][0]["tokens"][:3] == ["1.23000", "OVRFLW", ""]
    for payload in (
        _build_synthetic_gen5(layout_overrides={"A1": ("label/private/id", "")}),
        _build_synthetic_gen5(layout_overrides={"A1": (" =CALC", "")}),
        _build_synthetic_gen5(reading_overrides={(0, "A1"): "０.١"}),
        _build_synthetic_gen5(reading_overrides={(0, "A1"): "1" * 65}),
        _build_synthetic_gen5() + b"\n" * 8193,
        _build_synthetic_gen5(extra_preamble=["Comment\t" + "x" * 16_384]),
    ):
        with pytest.raises(ValueError):
            parse_gen5(payload)
