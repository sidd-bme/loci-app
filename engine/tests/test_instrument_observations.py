"""Synthetic unit tests and privacy canaries for loci_engine.instrument_observations."""

from __future__ import annotations

import copy
import json
import math
from dataclasses import replace
from pathlib import Path

import pytest
from test_gen5_reader import COLS_96, ROWS_96, _build_synthetic_gen5
from test_kaleido_reader import _build_v2, _build_v3

from loci_engine import instrument_observations as obs
from loci_engine import instrument_runs as runs
from loci_engine.instrument_observations import MAX_LIMIT, SCHEMA, observations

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
SPECTRUM = "Wavelength (nm)\t10mm Absorbance\n"


def _dump(payload: dict) -> str:
    text = json.dumps(payload, allow_nan=False)
    assert json.loads(text) == payload
    return text


def test_gen5_kinetic_projection_paging_precision_warnings_and_canaries(tmp_path: Path) -> None:
    sample = tmp_path / "Private_Gen5_Canary.txt"
    sample.write_bytes(
        _build_synthetic_gen5(
            kinetic_spec="Runtime 0:05:00 (HH:MM:SS), Interval 0:00:30, 61 Reads",
            read_speed_line="Read Speed: CANARY_SPEED",
            temp_header="T\ufffd 420",
            layout_cols=COLS_96[::-1],
            results_rows=ROWS_96[::-1],
            frame_times=[0, 150, 450],
            kinetic_well_order=[f"{r}{c}" for c in COLS_96 for r in ROWS_96],
            layout_overrides={
                "B3": ("CANARY_WELL_B3", "0"),
                "A3": ("CANARY_WELL_A3", "25"),
                "A1": ("CANARY_UNSELECTED_A1", "99"),
            },
            reading_overrides={
                (0, "A1"): "-999.123",
                (2, "H12"): "8888.456",
                (0, "B3"): "0.000",
                (1, "B3"): "0.1440",
                (2, "B3"): "",
                (0, "A3"): "-0.034",
                (1, "A3"): "OVRFLW",
                (2, "A3"): "0.2500",
            },
            results_overrides={
                "B3": ("10.10", "<0.1"),
                "A3": ("", "12.50"),
                "A1": ("777.77", "555.55"),
            },
        )
    )
    data = runs.inspect([str(sample)])
    lines = sample.read_text(encoding="utf-8").splitlines()
    sample.unlink()  # Projection must perform zero IO.

    view = {"reading": 14, "compare": 2, "cursor": 1, "window": [0, 1]}
    view_before = copy.deepcopy(view)
    p1 = observations(data, view, offset=0, limit=2)
    p2 = observations(data, view, offset=2, limit=2)
    p3 = observations(data, view, offset=5, limit=2)
    assert view == view_before

    raw_json = _dump(p1) + _dump(p2)
    for forbidden in (
        str(tmp_path),
        "Private_Gen5_Canary",
        "Secret_Path",
        "Secret_Proto",
        "SN-999999-SECRET",
        "CANARY_WELL_B3",
        "CANARY_WELL_A3",
        "CANARY_UNSELECTED_A1",
        "CANARY_SPEED",
        "STD1",
        "SPL1",
        "1/2/2026",
        "8:05:09 AM",
        "3.12.08",
        "Well ID",
        "-999.123",
        "8888.456",
        "777.77",
        "555.55",
    ):
        assert forbidden not in raw_json

    assert p1["schema"] == SCHEMA
    assert p1["reader"] == "gen5-kinetic/1"
    assert p1["selection"] == {
        "primary": "B3",
        "comparison": "A3",
        "cursor": {"index": 1, "x": 150, "unit": "s"},
        "zoom": {"indices": [0, 1], "x": [0, 150], "unit": "s"},
    }
    assert p2["selection"] == p1["selection"]

    inst = p1["instrument"]
    assert inst["kind"] == "kinetic-plate"
    assert inst["signal"] == "Absorbance"
    assert inst["x_unit"] == "s"
    assert inst["y_unit"] is None and inst["y_basis"] == "unspecified"
    assert inst["plate"] == {"rows": 8, "columns": 12, "rounds": 3, "orientation_warning": False}
    assert inst["settings"]["wavelength_nm"] == 420
    assert inst["settings"]["temperature_header_damaged"] is True
    assert any("uneven" in w and "61" in w for w in inst["warnings"])
    assert any("450 s" in w and "300 s" in w for w in inst["warnings"])
    assert any("temperature" in w.lower() for w in inst["warnings"])

    assert p1["paging"] == {
        "index_basis": "zero-based-point-index",
        "offset": 0,
        "limit": 2,
        "has_more": True,
        "next_offset": 2,
    }
    assert p2["paging"]["has_more"] is False and p2["paging"]["next_offset"] is None
    assert p3["paging"]["has_more"] is False and all(
        s["trace"]["points"] == [] for s in p3["series"]
    )

    b3_pts = p1["series"][0]["trace"]["points"] + p2["series"][0]["trace"]["points"]
    a3_pts = p1["series"][1]["trace"]["points"] + p2["series"][1]["trace"]["points"]
    assert p1["series"][0]["well"] == "B3" and p1["series"][1]["well"] == "A3"
    assert p1["series"][0]["endpoint"] is None and p1["series"][0]["trace"]["total"] == 3
    assert [(pt["index"], pt["x"], pt["y"], pt["raw"], pt["status"]) for pt in b3_pts] == [
        (0, 0, 0.0, "0.000", "measured"),
        (1, 150, 0.144, "0.1440", "measured"),
        (2, 450, None, None, "missing"),
    ]
    assert [(pt["index"], pt["x"], pt["y"], pt["raw"], pt["status"]) for pt in a3_pts] == [
        (0, 0, -0.034, "-0.034", "measured"),
        (1, 150, None, None, "overflow"),
        (2, 450, 0.25, "0.2500", "measured"),
    ]
    for pt in b3_pts + a3_pts:
        assert pt["role"] == "plate"
        cell_text = lines[pt["line"] - 1].split("\t")[pt["column"] - 1]
        if pt["status"] == "measured":
            assert cell_text == pt["raw"]
        elif pt["status"] == "missing":
            assert cell_text == ""
        else:
            assert cell_text == "OVRFLW"

    b3_rep = {r["name"]: r for r in p1["series"][0]["reported"]}
    assert set(b3_rep) == {"Conc/Dil", "Mean V", "Concentration"}
    assert b3_rep["Conc/Dil"]["value"] == 0.0 and b3_rep["Conc/Dil"]["raw"] == "0"
    assert b3_rep["Mean V"]["value"] == 10.1 and b3_rep["Mean V"]["raw"] == "10.10"
    assert b3_rep["Concentration"]["status"] == "qualified"
    assert b3_rep["Concentration"]["qualifier"] == "<"
    assert b3_rep["Concentration"]["bound"] == 0.1
    assert b3_rep["Concentration"]["value"] is None
    assert b3_rep["Concentration"]["raw"] == "<0.1"

    a3_rep = {r["name"]: r for r in p1["series"][1]["reported"]}
    assert a3_rep["Mean V"]["status"] == "missing" and a3_rep["Mean V"]["value"] is None
    assert a3_rep["Concentration"]["status"] == "reported"
    assert a3_rep["Concentration"]["value"] == 12.5 and a3_rep["Concentration"]["raw"] == "12.50"

    single = observations(data, runs.initial_view(), offset=0, limit=10)
    assert len(single["series"]) == 1 and single["series"][0]["well"] == "A1"
    assert single["selection"] == {
        "primary": "A1",
        "comparison": None,
        "cursor": None,
        "zoom": None,
    }


@pytest.mark.parametrize("large", [False, True])
def test_kaleido_endpoint_single_value_optics_orientation_and_canaries(
    tmp_path: Path, large: bool
) -> None:
    path = tmp_path / "Private_Kaleido.csv"

    def cells(r: int, c: int) -> str:
        return {
            (0, 0): "0.043160960819347817",
            (0, 1): "0",
            (1, 0): "Overflow",
            (1, 1): "",
            (2, 2): "-7777.5",
            (3, 3): "99999.25",
        }.get((r, c), str(r * 100 + c))

    path.write_bytes(
        _build_v3(
            cell_fn=cells,
            declared_rows=24,
            declared_columns=16,
            barcode="CANARY-BC-V3",
            protocol_owner="CANARY_OWNER",
            protocol_name="CANARY_PROTO",
            serial="99887766",
            comment_text="CANARY_COMMENT",
        )
        if large
        else _build_v2(
            cell_fn=cells,
            exc_nm="280.5",
            barcode="CANARY-BC-V2",
            protocol_owner="CANARY_OWNER",
            protocol_name="CANARY_PROTO",
            serial="99887766",
            comment_text="CANARY_COMMENT",
        )
    )
    data = runs.inspect([str(path)])
    count, last = (384, "P24") if large else (96, "H12")
    cols = 24 if large else 12

    out = observations(
        data,
        {"reading": count - 1, "compare": 0, "cursor": None, "window": None},
        offset=0,
        limit=10,
    )
    raw = _dump(out)
    for forbidden in (
        str(tmp_path),
        "Private_Kaleido",
        "CANARY-BC",
        "CANARY_OWNER",
        "CANARY_PROTO",
        "CANARY_COMMENT",
        "99887766",
        "-7777.5",
        "99999.25",
        "Kaleido",
    ):
        assert forbidden not in raw

    inst = out["instrument"]
    assert inst["kind"] == "endpoint-plate"
    assert inst["x_unit"] is None and inst["y_unit"] is None and inst["y_basis"] == "unspecified"
    assert inst["plate"]["orientation_warning"] is large
    if large:
        assert inst["signal"] == "Fluorescence"
        assert inst["settings"] == {
            "excitation_nm": 485.0,
            "emission_nm": 535.0,
            "direction": "TOP",
        }
        assert inst["plate"]["declared_rows"] == 24 and inst["plate"]["declared_columns"] == 16
        assert len(inst["warnings"]) == 1 and "orientation" in inst["warnings"][0].lower()
    else:
        assert inst["signal"] == "Absorbance"
        assert inst["settings"] == {"wavelength_nm": 280.5}
        assert inst["warnings"] == []

    assert out["paging"]["has_more"] is False and out["paging"]["next_offset"] is None
    assert [s["well"] for s in out["series"]] == [last, "A1"]
    assert all(s["trace"]["total"] == 0 and s["trace"]["points"] == [] for s in out["series"])
    assert out["series"][0]["endpoint"]["value"] == (1523.0 if large else 711.0)
    assert out["series"][0]["endpoint"]["column"] == (25 if large else 13)
    assert out["series"][1]["endpoint"]["raw"] == "0.043160960819347817"
    assert out["series"][1]["endpoint"]["status"] == "measured"

    # Zero, overflow and missing endpoint states remain distinct.
    st_view = {"reading": cols, "compare": cols + 1, "cursor": None, "window": None}
    edge = observations(data, st_view, offset=0, limit=1)
    assert edge["series"][0]["well"] == "B1"
    assert edge["series"][0]["endpoint"]["status"] == "overflow"
    assert (
        edge["series"][0]["endpoint"]["value"] is None
        and edge["series"][0]["endpoint"]["raw"] is None
    )
    assert edge["series"][1]["well"] == "B2"
    assert edge["series"][1]["endpoint"]["status"] == "missing"
    assert (
        edge["series"][1]["endpoint"]["value"] is None
        and edge["series"][1]["endpoint"]["raw"] is None
    )

    zero_out = observations(
        data, {"reading": 1, "compare": None, "cursor": None, "window": None}, offset=0, limit=1
    )
    assert zero_out["series"][0]["well"] == "A2"
    assert zero_out["series"][0]["endpoint"]["status"] == "measured"
    assert zero_out["series"][0]["endpoint"]["value"] == 0.0
    assert zero_out["series"][0]["endpoint"]["raw"] == "0"


def test_nanodrop_paired_independent_paging_ratios_reversed_and_canaries(tmp_path: Path) -> None:
    summary = tmp_path / "Private_ND_Summary.tsv"
    spectra = tmp_path / "Private_ND_Spectra.tsv"
    row1 = "12:31:04\tCANARY_SAMPLE_1\t2.584\t2.673\t0.010\t0.052\t0.019\t50.00\t340\t0.083\n"
    row2 = "12:32:18\tCANARY_SAMPLE_2\t0\t\t0\t0\t0.000\t50.00\t340\t0.00\n"
    row3 = "12:33:59\tUNSELECTED_SAMPLE_3\t999.888\t1.99\t2.22\t88.8\t44.4\t50.00\t340\t0.01\n"
    trace1 = (
        "CANARY_SAMPLE_1\n12:31:04\n"
        + SPECTRUM
        + "//WLCalib:SECRET_CALIB_HEADING\t1.25\n//QSpecEnd:\n"
        + "A260/A280\t2.6730\n"
        + "230.0\t5.358\n259.5\t-0.038\n260.0\t0.052\n261.25\t\n280.0\t0.019\n340\t0.000\n"
    )
    trace2 = "CANARY_SAMPLE_2\n12:32:18\n" + SPECTRUM + "230\t9\n260\t0\n280\t0\n"
    trace3 = "UNSELECTED_SAMPLE_3\n12:33:59\n" + SPECTRUM + "230\t777.7\n260\t888.8\n280\t444.4\n"
    summary.write_bytes((REPORT + row3 + row2 + row1).encode("utf-16"))
    spectra.write_bytes((trace1 + "\n" + trace2 + "\n" + trace3).encode("utf-8"))

    data = runs.inspect([str(summary), str(spectra)])
    view = {"reading": 0, "compare": 1, "cursor": 2, "window": [1, 4]}

    pages = [observations(data, view, offset=off, limit=2) for off in (0, 2, 4)]
    combined = "".join(_dump(p) for p in pages)
    for forbidden in (
        str(tmp_path),
        "Private_ND_Summary",
        "Private_ND_Spectra",
        "CANARY_SAMPLE_1",
        "CANARY_SAMPLE_2",
        "UNSELECTED_SAMPLE_3",
        "12:31:04",
        "12:32:18",
        "12:33:59",
        "SECRET_CALIB_HEADING",
        "999.888",
        "777.7",
        "888.8",
        "444.4",
    ):
        assert forbidden not in combined

    assert pages[0]["instrument"]["kind"] == "spectra"
    assert pages[0]["instrument"]["x_unit"] == "nm"
    assert pages[0]["instrument"]["y_unit"] is None
    assert pages[0]["instrument"]["y_basis"] == "10 mm absorbance as exported"
    assert pages[0]["selection"] == {
        "primary": 1,
        "comparison": 2,
        "cursor": {"index": 2, "x": 260.0, "unit": "nm"},
        "zoom": {"indices": [1, 4], "x": [259.5, 280.0], "unit": "nm"},
    }
    assert [p["paging"]["has_more"] for p in pages] == [True, True, False]
    assert [p["paging"]["next_offset"] for p in pages] == [2, 4, None]

    # Independent per-series paging over unequal lengths (6 vs 3).
    assert [len(p["series"][0]["trace"]["points"]) for p in pages] == [2, 2, 2]
    assert [len(p["series"][1]["trace"]["points"]) for p in pages] == [2, 1, 0]
    assert [p["series"][0]["trace"]["has_more"] for p in pages] == [True, True, False]
    assert [p["series"][1]["trace"]["has_more"] for p in pages] == [True, False, False]

    s1_pts = [pt for p in pages for pt in p["series"][0]["trace"]["points"]]
    assert [(pt["index"], pt["x"], pt["y"], pt["status"], pt["column"]) for pt in s1_pts] == [
        (0, 230.0, 5.358, "measured", 2),
        (1, 259.5, -0.038, "measured", 2),
        (2, 260.0, 0.052, "measured", 2),
        (3, 261.25, None, "missing", 2),
        (4, 280.0, 0.019, "measured", 2),
        (5, 340.0, 0.0, "measured", 2),
    ]
    assert pages[0]["series"][0]["calculated"] == [
        {
            "label": "A260/A280",
            "state": "calculated",
            "role": "spectra",
            "value": 0.052 / 0.019,
            "numerator_line": 9,
            "denominator_line": 11,
        },
        {
            "label": "A260/A230",
            "state": "calculated",
            "role": "spectra",
            "value": 0.052 / 5.358,
            "numerator_line": 9,
            "denominator_line": 7,
        },
    ]
    assert pages[0]["series"][1]["calculated"][0]["state"] == "zero-denominator"
    assert pages[0]["series"][1]["calculated"][0]["value"] is None
    assert pages[0]["series"][1]["calculated"][1]["value"] == 0.0

    # Summary vs spectra numeric spellings and exact line/column/role.
    a280_rep = [r for r in pages[0]["series"][0]["reported"] if r["name"] == "A260/A280"]
    assert a280_rep == [
        {
            "role": "summary",
            "line": 4,
            "column": 4,
            "name": "A260/A280",
            "status": "reported",
            "value": 2.673,
            "raw": "2.673",
        },
        {
            "role": "spectra",
            "line": 6,
            "column": 2,
            "name": "A260/A280",
            "status": "reported",
            "value": 2.673,
            "raw": "2.6730",
        },
    ]

    # Reversed selection uses primary reading (reading 2) axis for cursor and zoom.
    rev = observations(
        data,
        {"reading": 1, "compare": 0, "cursor": 2, "window": [1, 2]},
        offset=0,
        limit=10,
    )
    assert rev["selection"] == {
        "primary": 2,
        "comparison": 1,
        "cursor": {"index": 2, "x": 280.0, "unit": "nm"},
        "zoom": {"indices": [1, 2], "x": [260.0, 280.0], "unit": "nm"},
    }


def test_nanodrop_long_trace_max_limit_and_all_ratio_edge_states(tmp_path: Path) -> None:
    spectra = tmp_path / "long_and_ratios.tsv"
    long_pts = "".join(f"{200 + i}\t{0.01 * i:.3f}\n" for i in range(135))
    body = (
        "S1\n12:00:01\n" + SPECTRUM + long_pts + "\n"
        "S2\n12:00:02\n" + SPECTRUM + "231\t3\n260\t-0.05\n280\t\n\n"
        "S3\n12:00:03\n" + SPECTRUM + "230\t1e-300\n260\t1e300\n280\t-2.5\n"
    )
    spectra.write_text(body, encoding="utf-8")
    data = runs.inspect([str(spectra)])

    v01 = {"reading": 0, "compare": 1, "cursor": None, "window": None}
    p0 = observations(data, v01, offset=0, limit=MAX_LIMIT)
    p1 = observations(data, v01, offset=MAX_LIMIT, limit=MAX_LIMIT)
    t0 = p0["series"][0]["trace"]
    t1 = p1["series"][0]["trace"]
    assert len(t0["points"]) == 100 and t0["total"] == 135
    assert t0["has_more"] is True and t0["next_offset"] == 100
    assert len(t1["points"]) == 35 and t1["has_more"] is False
    assert t1["points"][0]["index"] == 100
    assert p1["series"][1]["trace"]["points"] == [] and p1["series"][1]["trace"]["total"] == 3

    calc1 = [
        (c["label"], c["state"], c["value"], c["denominator_line"])
        for c in p0["series"][1]["calculated"]
    ]
    assert calc1 == [
        ("A260/A280", "missing", None, 145),
        ("A260/A230", "absent-wavelength", None, None),
    ]
    r3 = observations(
        data, {"reading": 2, "compare": None, "cursor": None, "window": None}, offset=0, limit=10
    )
    assert [(c["label"], c["state"], c["value"]) for c in r3["series"][0]["calculated"]] == [
        ("A260/A280", "negative-denominator", None),
        ("A260/A230", "out-of-range", None),
    ]


def test_nanodrop_summary_only_excludes_text_and_emits_no_trace_points(tmp_path: Path) -> None:
    summary = tmp_path / "Acclaro_Private.tsv"
    full = (
        "12:00:01\tCANARY_PATIENT\t42.50\t1.85\t2.10\t+0.850\t0.460\t50\t340\t-0.004\t"
        "40.1\t1.2\t"
        "=cmd|SECRET_IMPURITY_1\t0.10\t0.5\t0.02\t"
        "SECRET_IMPURITY_2\t\t\t\t"
        "Phenol_SECRET_3\t0.01\t0.2\t0.001\n"
    )
    partial = "12:00:02\tCANARY_PARTIAL\t0\t\t1.5\t0.000\t0.000\t50\t340\t0\n"
    summary.write_text(ACCLARO_HEADER + full + partial, encoding="utf-8")

    data = runs.inspect([str(summary)])
    out = observations(
        data, {"reading": 0, "compare": 1, "cursor": None, "window": None}, offset=0, limit=50
    )
    raw = _dump(out)
    for forbidden in (
        str(tmp_path),
        "Acclaro_Private",
        "CANARY_PATIENT",
        "CANARY_PARTIAL",
        "12:00:01",
        "12:00:02",
        "SECRET_IMPURITY_1",
        "SECRET_IMPURITY_2",
        "Phenol_SECRET_3",
        '"Impurity 1"',
        '"Impurity 2"',
        '"Impurity 3"',
    ):
        assert forbidden not in raw

    assert out["instrument"]["kind"] == "summary"
    assert out["instrument"]["x_unit"] is None and out["instrument"]["y_basis"] is None
    assert out["paging"]["has_more"] is False
    assert all(
        s["endpoint"] is None
        and s["calculated"] == []
        and s["trace"]["total"] == 0
        and s["trace"]["points"] == []
        for s in out["series"]
    )
    rep0 = {r["name"]: r for r in out["series"][0]["reported"]}
    assert "Impurity 1" not in rep0 and "Impurity 2" not in rep0 and "Impurity 3" not in rep0
    assert rep0["Nucleic Acid(ng/\u00b5L)"]["value"] == 42.5
    assert rep0["Corrected (ng/\u00b5L)"]["value"] == 40.1
    assert rep0["Impurity 1 mM"]["value"] == 0.02
    assert (
        rep0["Impurity 2 A260"]["status"] == "missing" and rep0["Impurity 2 A260"]["column"] == 18
    )

    rep1 = {r["name"]: r for r in out["series"][1]["reported"]}
    assert rep1["A260/A280"]["status"] == "missing" and rep1["A260/A280"]["column"] == 4
    assert (
        rep1["A280"]["status"] == "reported"
        and rep1["A280"]["value"] == 0.0
        and rep1["A280"]["raw"] == "0.000"
    )
    assert (
        rep1["Corrected (ng/\u00b5L)"]["status"] == "omitted"
        and rep1["Corrected (ng/\u00b5L)"]["column"] is None
    )


def test_strict_validation_rejects_bad_paging_views_free_text_and_tampering(tmp_path: Path) -> None:
    sample = tmp_path / "plate.txt"
    sample.write_bytes(_build_synthetic_gen5(frame_times=[0, 30, 60]))
    data = runs.inspect([str(sample)])
    valid = {"reading": 0, "compare": 1, "cursor": 0, "window": [0, 1]}

    for bad_offset, bad_limit in [(-1, 10), (True, 10), ("0", 10), (0, 0), (0, 101), (0, True)]:
        with pytest.raises(ValueError):
            observations(data, valid, offset=bad_offset, limit=bad_limit)  # type: ignore[arg-type]

    for bad_view in [
        {**valid, "compare": 0},
        {**valid, "cursor": 99},
        {**valid, "window": [1, 1]},
        {**valid, "extra": 1},
    ]:
        with pytest.raises(ValueError):
            observations(data, bad_view, offset=0, limit=10)

    with pytest.raises(ValueError):
        observations("not-an-acquisition", valid, offset=0, limit=10)  # type: ignore[arg-type]

    # Tampered plate.warnings string is never echoed.
    tampered_warn = copy.deepcopy(data)
    tampered_warn.plate = replace(tampered_warn.plate, warnings=["SECRET_RAW_WARNING"])
    assert "SECRET_RAW_WARNING" not in _dump(observations(tampered_warn, valid, offset=0, limit=10))

    # Unknown vendor summary field is excluded; free text in allowlisted numeric field is rejected.
    extra_rep = copy.deepcopy(data)
    extra_rep.plate.wells[0].reported.append(
        {"role": "plate", "name": "Secret Note", "value": "FREE_TEXT", "row": 5, "column": 2}
    )
    assert "FREE_TEXT" not in _dump(observations(extra_rep, valid, offset=0, limit=10))

    bad_num = copy.deepcopy(data)
    bad_num.plate.wells[0].reported[2]["value"] = "Above curve"
    with pytest.raises(ValueError):
        observations(bad_num, valid, offset=0, limit=10)

    # Geometry-mismatch well name, NaN value or bad orientation warning fails closed.
    bad_addr = copy.deepcopy(data)
    bad_addr.plate.wells[0] = replace(bad_addr.plate.wells[0], name="SECRET_WELL")
    with pytest.raises(ValueError):
        observations(bad_addr, valid, offset=0, limit=10)

    bad_nan = copy.deepcopy(data)
    bad_nan.plate.wells[0].cells[0] = replace(bad_nan.plate.wells[0].cells[0], value=math.nan)
    with pytest.raises(ValueError):
        observations(bad_nan, valid, offset=0, limit=10)

    # Single-frame Gen5 and single-point NanoDrop work without zoom.
    one_frame = tmp_path / "one_frame.txt"
    one_frame.write_bytes(
        _build_synthetic_gen5(
            kinetic_spec="Runtime 0:00:30 (HH:MM:SS), Interval 0:00:30, 1 Reads",
            frame_times=[0],
        )
    )
    one_f_out = observations(
        runs.inspect([str(one_frame)]),
        {"reading": 0, "compare": None, "cursor": 0, "window": None},
        offset=0,
        limit=10,
    )
    assert one_f_out["instrument"]["warnings"] == []
    assert one_f_out["selection"]["cursor"] == {"index": 0, "x": 0, "unit": "s"}
    assert one_f_out["series"][0]["trace"]["total"] == 1

    one_pt = tmp_path / "one_pt.tsv"
    one_pt.write_text("One\n12:00:01\n" + SPECTRUM + "260\t0.5\n", encoding="utf-8")
    one_p_data = runs.inspect([str(one_pt)])
    one_p_out = observations(
        one_p_data, {"reading": 0, "compare": None, "cursor": 0, "window": None}, offset=0, limit=10
    )
    assert one_p_out["selection"]["cursor"] == {"index": 0, "x": 260.0, "unit": "nm"}
    assert one_p_out["series"][0]["trace"]["total"] == 1

    # Tampered Kaleido orientation warning and NanoDrop free text fail closed.
    kaleido = tmp_path / "k.csv"
    kaleido.write_bytes(_build_v2())
    k_bad = copy.deepcopy(runs.inspect([str(kaleido)]))
    k_bad.plate = replace(k_bad.plate, orientation_warning=True)
    with pytest.raises(ValueError):
        observations(k_bad, runs.initial_view(), offset=0, limit=10)

    nd_summary = tmp_path / "nd_s.tsv"
    nd_summary.write_text(
        REPORT + "12:00:01\tS\t10\t1.8\t2.0\t0.5\t0.25\t50\t340\t0.0\n", encoding="utf-8"
    )
    nd_bad = copy.deepcopy(runs.inspect([str(nd_summary)]))
    nd_bad.readings[0].summary["metrics"]["A260"] = "FREE_TEXT"
    with pytest.raises(ValueError):
        observations(nd_bad, runs.initial_view(), offset=0, limit=10)

    # Verify imported source comes from this worktree.
    assert Path(obs.__file__).resolve() == (
        Path(__file__).resolve().parents[1] / "src" / "loci_engine" / "instrument_observations.py"
    )
