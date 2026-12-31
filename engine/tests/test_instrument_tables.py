"""Synthetic regression tests for pure-stdlib instrument CSV table export."""

from __future__ import annotations

import copy
import csv
import io
import json
import math
from pathlib import Path

import pytest

from loci_engine import instrument_runs as runs
from loci_engine.instrument_tables import tables

REPORT = (
    "Date\tSample Name\tNucleic Acid(ng/uL)\tA260/A280\tA260/A230\tA260\tA280\t"
    "Nucleic Acid Factor\tBaseline Correction (nm)\tBaseline Absorbance\n"
)
ACCLARO_HEADER = (
    "Date\tSample Name\tNucleic Acid(ng/\u00b5L)\tA260/A280\tA260/A230\tA260\tA280\t"
    "Nucleic Acid Factor\tBaseline Correction (nm)\tBaseline Absorbance\t"
    "Corrected (ng/\u00b5L)\tCorrected %CV\t"
    "Impurity 1\tImpurity 1 A260\tImpurity 1 %CV\tImpurity 1 mM\t"
    "Impurity 2\tImpurity 2 A260\tImpurity 2 %CV\tImpurity 2 mM\t"
    "Impurity 3\tImpurity 3 A260\tImpurity 3 %CV\tImpurity 3 mM\n"
)
ROW1 = "12:31:04\tSame\t2.584\t2.673\t0.010\t0.052\t0.019\t50.00\t340\t0.083\n"
ROW2 = "12:32:18\tSame\t0\t\t0\t0\t0.000\t50.00\t340\t0.00\n"
SPECTRUM = "Wavelength (nm)\t10mm Absorbance\n"
TRACE1 = (
    "Same\n12:31:04\n" + SPECTRUM + "A260/A280\t2.6730\n230.0\t5.358\n259.5\t-0.038\n260.0\t0.052\n"
    "261.25\t\n280.0\t0.019\n340\t0.000\n"
)
TRACE2 = "Same\n12:32:18\n" + SPECTRUM + "230\t9\n260\t0\n280\t0\n"
VIEW = {"reading": 0, "compare": 1, "cursor": 2, "window": [1, 4]}


def _parse_csv(raw: bytes) -> list[dict[str, str]]:
    text = raw.decode("utf-8")
    assert "\r" not in text
    assert text.endswith("\n")
    return list(csv.DictReader(io.StringIO(text, newline="")))


@pytest.fixture
def paired_run(tmp_path: Path):
    summary = tmp_path / "Private summary.tsv"
    spectra = tmp_path / "Trace.tsv"
    summary.write_bytes((REPORT + ROW2 + ROW1).encode("utf-16"))
    spectra.write_bytes((TRACE1 + "\n" + TRACE2).encode("utf-8"))
    return runs.inspect([str(summary), str(spectra)])


def test_paired_repeated_samples_tables_and_privacy(paired_run, tmp_path: Path) -> None:
    page = paired_run.page(VIEW)
    snapshot = copy.deepcopy(page)
    result = tables(page)
    assert page == snapshot
    assert result == tables(paired_run.page(VIEW, index=False))
    assert result == tables(json.loads(json.dumps(page, allow_nan=False)))
    assert list(result) == ["measurements.csv", "reported.csv", "calculated.csv"]

    for raw in result.values():
        text = raw.decode("utf-8")
        for private in (str(tmp_path), "Private summary", "Trace.tsv", "Same", "12:31:04", "12:32"):
            assert private not in text

    summary_sha = page["members"]["summary"]["sha256"]
    spectra_sha = page["members"]["spectra"]["sha256"]

    meas = _parse_csv(result["measurements.csv"])
    assert len(meas) == 9
    assert [(r["selection"], r["reading"], r["wavelength_nm"], r["absorbance"]) for r in meas] == [
        ("selected", "1", "230.0", "5.358"),
        ("selected", "1", "259.5", "-0.038"),
        ("selected", "1", "260.0", "0.052"),
        ("selected", "1", "261.25", ""),
        ("selected", "1", "280.0", "0.019"),
        ("selected", "1", "340.0", "0.0"),
        ("comparison", "2", "230.0", "9.0"),
        ("comparison", "2", "260.0", "0.0"),
        ("comparison", "2", "280.0", "0.0"),
    ]
    assert [r["source_line"] for r in meas] == ["5", "6", "7", "8", "9", "10", "15", "16", "17"]
    assert all(r["source_column"] == "2" for r in meas)
    assert all(r["member_sha256"] == spectra_sha for r in meas)
    assert all(r["absorbance_basis"] == "10 mm absorbance as exported" for r in meas)
    assert [r["status"] for r in meas] == [
        "measured",
        "measured",
        "measured",
        "missing",
        "measured",
        "measured",
        "measured",
        "measured",
        "measured",
    ]
    assert [r["in_view"] for r in meas] == [
        "false",
        "true",
        "true",
        "true",
        "true",
        "false",
        "false",
        "true",
        "true",
    ]
    assert [r["at_cursor"] for r in meas] == [
        "false",
        "false",
        "true",
        "false",
        "false",
        "false",
        "false",
        "true",
        "false",
    ]

    rep = _parse_csv(result["reported.csv"])
    assert len(rep) == 17  # 8 summary + 1 spectra for reading 1; 8 summary for reading 2
    a280_rows = [r for r in rep if r["field"] == "A260/A280"]
    assert a280_rows == [
        {
            "selection": "selected",
            "reading": "1",
            "source_role": "summary",
            "member_sha256": summary_sha,
            "source_line": "3",
            "source_column": "4",
            "field": "A260/A280",
            "value": "2.673",
            "status": "reported",
        },
        {
            "selection": "selected",
            "reading": "1",
            "source_role": "spectra",
            "member_sha256": spectra_sha,
            "source_line": "4",
            "source_column": "2",
            "field": "A260/A280",
            "value": "2.6730",
            "status": "reported",
        },
        {
            "selection": "comparison",
            "reading": "2",
            "source_role": "summary",
            "member_sha256": summary_sha,
            "source_line": "2",
            "source_column": "4",
            "field": "A260/A280",
            "value": "",
            "status": "missing",
        },
    ]
    zero_summary = [r for r in rep if r["reading"] == "2" and r["field"] == "A280"][0]
    assert zero_summary["value"] == "0.000" and zero_summary["status"] == "reported"

    calc = _parse_csv(result["calculated.csv"])
    assert calc == [
        {
            "selection": "selected",
            "reading": "1",
            "member_sha256": spectra_sha,
            "ratio": "A260/A280",
            "value": repr(0.052 / 0.019),
            "status": "calculated",
            "absorbance_basis": "10 mm absorbance as exported",
            "numerator_wavelength_nm": "260.0",
            "numerator_line": "7",
            "numerator_absorbance": "0.052",
            "denominator_wavelength_nm": "280.0",
            "denominator_line": "9",
            "denominator_absorbance": "0.019",
        },
        {
            "selection": "selected",
            "reading": "1",
            "member_sha256": spectra_sha,
            "ratio": "A260/A230",
            "value": repr(0.052 / 5.358),
            "status": "calculated",
            "absorbance_basis": "10 mm absorbance as exported",
            "numerator_wavelength_nm": "260.0",
            "numerator_line": "7",
            "numerator_absorbance": "0.052",
            "denominator_wavelength_nm": "230.0",
            "denominator_line": "5",
            "denominator_absorbance": "5.358",
        },
        {
            "selection": "comparison",
            "reading": "2",
            "member_sha256": spectra_sha,
            "ratio": "A260/A280",
            "value": "",
            "status": "zero-denominator",
            "absorbance_basis": "10 mm absorbance as exported",
            "numerator_wavelength_nm": "260.0",
            "numerator_line": "16",
            "numerator_absorbance": "0.0",
            "denominator_wavelength_nm": "280.0",
            "denominator_line": "17",
            "denominator_absorbance": "0.0",
        },
        {
            "selection": "comparison",
            "reading": "2",
            "member_sha256": spectra_sha,
            "ratio": "A260/A230",
            "value": "0.0",
            "status": "calculated",
            "absorbance_basis": "10 mm absorbance as exported",
            "numerator_wavelength_nm": "260.0",
            "numerator_line": "16",
            "numerator_absorbance": "0.0",
            "denominator_wavelength_nm": "230.0",
            "denominator_line": "15",
            "denominator_absorbance": "9.0",
        },
    ]


def test_reversed_selection_uses_primary_reading_ordinal_and_domain(paired_run) -> None:
    view = {"reading": 1, "compare": 0, "cursor": 2, "window": [1, 2]}
    meas = _parse_csv(tables(paired_run.page(view))["measurements.csv"])
    assert [
        (r["selection"], r["reading"], r["wavelength_nm"], r["in_view"], r["at_cursor"])
        for r in meas
    ] == [
        ("selected", "2", "230.0", "false", "false"),
        ("selected", "2", "260.0", "true", "false"),
        ("selected", "2", "280.0", "true", "true"),
        ("comparison", "1", "230.0", "false", "false"),
        ("comparison", "1", "259.5", "false", "false"),
        ("comparison", "1", "260.0", "true", "false"),
        ("comparison", "1", "261.25", "true", "false"),
        ("comparison", "1", "280.0", "true", "true"),
        ("comparison", "1", "340.0", "false", "false"),
    ]


def test_unequal_grids_no_interpolation_exact_cursor_and_primary_domain(tmp_path: Path) -> None:
    spectra = tmp_path / "unequal.tsv"
    spectra.write_text(
        "A\n12:00:01\n"
        + SPECTRUM
        + "230\t1.0\n250\t2.0\n260\t3.0\n270\t4.0\n280\t5.0\n\n"
        + "B\n12:00:02\n"
        + SPECTRUM
        + "220\t0.5\n255\t1.5\n260.5\t2.5\n270\t3.5\n300\t4.5\n",
        encoding="utf-8",
    )
    run = runs.inspect([str(spectra)])

    zoomed = tables(run.page({"reading": 0, "compare": 1, "cursor": 2, "window": [1, 3]}))
    assert list(zoomed) == ["measurements.csv", "calculated.csv"]
    rows = _parse_csv(zoomed["measurements.csv"])
    assert len(rows) == 10
    assert [(r["selection"], r["wavelength_nm"], r["in_view"], r["at_cursor"]) for r in rows] == [
        ("selected", "230.0", "false", "false"),
        ("selected", "250.0", "true", "false"),
        ("selected", "260.0", "true", "true"),
        ("selected", "270.0", "true", "false"),
        ("selected", "280.0", "false", "false"),
        ("comparison", "220.0", "false", "false"),
        ("comparison", "255.0", "true", "false"),
        ("comparison", "260.5", "true", "false"),
        ("comparison", "270.0", "true", "false"),
        ("comparison", "300.0", "false", "false"),
    ]

    full = _parse_csv(
        tables(run.page({"reading": 0, "compare": 1, "cursor": None, "window": None}))[
            "measurements.csv"
        ]
    )
    assert [(r["selection"], r["wavelength_nm"], r["in_view"], r["at_cursor"]) for r in full] == [
        ("selected", "230.0", "true", "false"),
        ("selected", "250.0", "true", "false"),
        ("selected", "260.0", "true", "false"),
        ("selected", "270.0", "true", "false"),
        ("selected", "280.0", "true", "false"),
        ("comparison", "220.0", "false", "false"),
        ("comparison", "255.0", "true", "false"),
        ("comparison", "260.5", "true", "false"),
        ("comparison", "270.0", "true", "false"),
        ("comparison", "300.0", "false", "false"),
    ]


def test_ratio_edge_states_and_spectra_only_without_reported(tmp_path: Path) -> None:
    spectra = tmp_path / "ratios.tsv"
    spectra.write_text(
        "R1\n12:00:01\n"
        + SPECTRUM
        + "231\t3\n260\t-0.05\n280\t\n\n"
        + "R2\n12:00:02\n"
        + SPECTRUM
        + "230\t1e-300\n260\t1e300\n280\t-2.5\n\n"
        + "R3\n12:00:03\n"
        + SPECTRUM
        + "230\t0.25\n260\t-0.05\n280\t0.2\n",
        encoding="utf-8",
    )
    run = runs.inspect([str(spectra)])

    out12 = tables(run.page({"reading": 0, "compare": 1, "cursor": None, "window": None}))
    assert list(out12) == ["measurements.csv", "calculated.csv"]
    calc12 = _parse_csv(out12["calculated.csv"])
    assert [
        (
            r["selection"],
            r["ratio"],
            r["status"],
            r["value"],
            r["numerator_line"],
            r["numerator_absorbance"],
            r["denominator_wavelength_nm"],
            r["denominator_line"],
            r["denominator_absorbance"],
        )
        for r in calc12
    ] == [
        ("selected", "A260/A280", "missing", "", "5", "-0.05", "280.0", "6", ""),
        ("selected", "A260/A230", "absent-wavelength", "", "5", "-0.05", "", "", ""),
        (
            "comparison",
            "A260/A280",
            "negative-denominator",
            "",
            "12",
            "1e+300",
            "280.0",
            "13",
            "-2.5",
        ),
        ("comparison", "A260/A230", "out-of-range", "", "12", "1e+300", "230.0", "11", "1e-300"),
    ]

    calc3 = _parse_csv(
        tables(run.page({"reading": 2, "compare": None, "cursor": None, "window": None}))[
            "calculated.csv"
        ]
    )
    assert [(r["ratio"], r["status"], r["value"]) for r in calc3] == [
        ("A260/A280", "calculated", repr(-0.05 / 0.2)),
        ("A260/A230", "calculated", repr(-0.05 / 0.25)),
    ]


def test_comparison_only_reported_metrics_still_emits_reported_table(tmp_path: Path) -> None:
    spectra = tmp_path / "one_with_metrics.tsv"
    spectra.write_text(TRACE2 + "\n" + TRACE1, encoding="utf-8")
    run = runs.inspect([str(spectra)])
    out = tables(run.page({"reading": 0, "compare": 1, "cursor": None, "window": None}))
    assert list(out) == ["measurements.csv", "reported.csv", "calculated.csv"]
    rep = _parse_csv(out["reported.csv"])
    assert len(rep) == 1
    assert rep[0]["selection"] == "comparison"
    assert rep[0]["reading"] == "2"
    assert rep[0]["source_role"] == "spectra"
    assert rep[0]["value"] == "2.6730"


def test_summary_only_partial_acclaro_table_and_csv_formula_safety(tmp_path: Path) -> None:
    summary = tmp_path / "acclaro.tsv"
    full_row = (
        '12:00:01\t=HYPERLINK("http://evil")\t42.50\t1.85\t2.10\t+0.850\t0.460\t50\t340\t-0.004\t'
        "40.1\t1.2\t"
        "=cmd|' /C calc'!A0\t0.10\t0.5\t0.02\t"
        "\t\t\t\t"
        "@SUM(1,2)\t0.01\t0.2\t0.001\n"
    )
    partial_row = "12:00:02\t/private/patient/id\t0\t\t1.5\t0.000\t0.000\t50\t340\t0\n"
    extra_safety = (
        "12:00:03\tSafe\t1.0\t1.0\t1.0\t1.0\t1.0\t50\t340\t0\t"
        "1.0\t0.0\t"
        "-1+1\t0\t0\t0\t"
        "'=1+1\t0\t0\t0\t"
        "\u00a0+1+1\t0\t0\t0\n"
    )
    quoted_row = (
        "12:00:04\tSafe2\t1.0\t1.0\t1.0\t1.0\t1.0\t50\t340\t0\t"
        "1.0\t0.0\t"
        'Phenol, "high"\t0\t0\t0\t'
        "+cmd|x\t0\t0\t0\t"
        "Guanidine\t0\t0\t0\n"
    )
    summary.write_text(
        ACCLARO_HEADER + full_row + partial_row + extra_safety + quoted_row, encoding="utf-8"
    )
    run = runs.inspect([str(summary)])

    out = tables(run.page({"reading": 0, "compare": 1, "cursor": None, "window": None}))
    assert list(out) == ["reported.csv"]
    raw_text = out["reported.csv"].decode("utf-8")
    assert "HYPERLINK" not in raw_text
    assert "/private/patient/id" not in raw_text

    rows = _parse_csv(out["reported.csv"])
    by_key = {(r["selection"], r["field"]): r for r in rows}

    assert by_key[("selected", "Nucleic Acid(ng/\u00b5L)")]["value"] == "42.50"
    assert by_key[("selected", "Nucleic Acid Factor")]["value"] == "50"
    assert by_key[("selected", "Baseline Absorbance")]["value"] == "-0.004"
    assert by_key[("selected", "A260")]["value"] == "'+0.850"
    assert by_key[("selected", "Impurity 1")]["value"] == "'=cmd|' /C calc'!A0"
    assert by_key[("selected", "Impurity 3")]["value"] == "'@SUM(1,2)"

    # Blank cell in full row -> missing with preserved source_column.
    assert by_key[("selected", "Impurity 2")]["status"] == "missing"
    assert by_key[("selected", "Impurity 2")]["source_column"] == "17"
    assert by_key[("selected", "Impurity 2")]["value"] == ""

    # Blank cell in partial row's 10-column prefix -> missing with source_column.
    assert by_key[("comparison", "A260/A280")]["status"] == "missing"
    assert by_key[("comparison", "A260/A280")]["source_column"] == "4"

    # Absent Acclaro columns in 10-column partial row -> omitted with empty source_column.
    omitted = [r for r in rows if r["selection"] == "comparison" and r["status"] == "omitted"]
    assert len(omitted) == 14
    assert all(r["source_column"] == "" and r["value"] == "" for r in omitted)

    out2 = _parse_csv(
        tables(run.page({"reading": 2, "compare": 3, "cursor": None, "window": None}))[
            "reported.csv"
        ]
    )
    by_key2 = {(r["selection"], r["field"]): r for r in out2}
    assert by_key2[("selected", "Impurity 1")]["value"] == "'-1+1"
    assert by_key2[("selected", "Impurity 2")]["value"] == "''=1+1"
    assert by_key2[("selected", "Impurity 3")]["value"] == "'\u00a0+1+1"
    assert by_key2[("comparison", "Impurity 1")]["value"] == 'Phenol, "high"'
    assert by_key2[("comparison", "Impurity 2")]["value"] == "'+cmd|x"
    assert by_key2[("comparison", "Impurity 3")]["value"] == "Guanidine"


def test_refuses_filtered_at_page_and_malformed_pages(paired_run, tmp_path: Path) -> None:
    from loci_engine.cli import main

    # Real CLI --at filtered page is refused.
    spectra = tmp_path / "single_at.tsv"
    spectra.write_text(TRACE1, encoding="utf-8")
    page = paired_run.page(VIEW)
    at_page = copy.deepcopy(page)
    at_page["current"]["points"] = [p for p in at_page["current"]["points"] if p[0] == 260.0]
    at_page["comparison"]["points"] = [p for p in at_page["comparison"]["points"] if p[0] == 260.0]
    at_page["at_nm"] = 260.0
    with pytest.raises(ValueError, match="complete"):
        tables(at_page)

    # Even if at_nm is stripped, length mismatch refuses the filtered points.
    stripped = copy.deepcopy(at_page)
    del stripped["at_nm"]
    with pytest.raises(ValueError, match="filtered"):
        tables(stripped)

    # Even a genuine 1-point spectrum marked with at_nm is refused.
    one_pt = tmp_path / "one_pt.tsv"
    one_pt.write_text("One\n12:00:01\n" + SPECTRUM + "260\t0.5\n", encoding="utf-8")
    one_page = runs.inspect([str(one_pt)]).page()
    assert len(_parse_csv(tables(one_page)["measurements.csv"])) == 1
    one_page["at_nm"] = 260.0
    with pytest.raises(ValueError, match="complete"):
        tables(one_page)

    # Confirm CLI --at actually produces the refused shape.
    buf = io.StringIO()
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr("sys.stdout", buf)
        assert main(["--json", "instrument", "inspect", str(spectra), "--at", "260"]) == 0
    cli_at_page = json.loads(buf.getvalue())
    with pytest.raises(ValueError, match="complete"):
        tables(cli_at_page)


@pytest.mark.parametrize(
    "mutator",
    [
        lambda p: p["view"].update({"compare": 0}),
        lambda p: p.update({"comparison": None}),
        lambda p: p["view"].update({"cursor": True}),
        lambda p: p["view"].update({"cursor": 99}),
        lambda p: p["view"].update({"window": [3, 3]}),
        lambda p: p["view"].update({"window": [0, 99]}),
        lambda p: p["current"]["points"][0].__setitem__(1, math.nan),
        lambda p: p["current"]["points"][0].__setitem__(1, math.inf),
        lambda p: p["current"]["points"][0].__setitem__(0, 260.0),  # breaks strict order
        lambda p: p["current"]["reported"][0].update({"column": None}),
        lambda p: p["current"]["reported"][0].update({"value": "bad\nline"}),
        lambda p: p["current"]["calculated"][0].update({"rows": [999, 9]}),
        lambda p: p["current"]["calculated"][0].update({"rows": [8, 9]}),  # missing absorbance
        lambda p: p["current"]["calculated"][0].update({"value": None}),
        lambda p: p["members"]["spectra"].update({"sha256": "not-a-sha"}),
        lambda p: p["members"].update({"extra": {"sha256": "a" * 64}}),
        lambda p: p.update({"sha256": "short"}),
    ],
)
def test_refuses_corrupt_or_inconsistent_pages(paired_run, mutator) -> None:
    bad = copy.deepcopy(paired_run.page(VIEW))
    mutator(bad)
    with pytest.raises(ValueError):
        tables(bad)
