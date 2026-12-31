"""Well group estimates, missingness, saved scope and independent replay."""

from __future__ import annotations

import csv
import io
import json
import math
from zipfile import ZipFile

import pytest
from test_gen5_reader import COLS_96, ROWS_96, _build_synthetic_gen5
from test_kaleido_reader import _build_v2, _build_v3

from loci_engine import instrument_export as exports
from loci_engine import instrument_runs as runs
from loci_engine.cli import main
from loci_engine.instrument_observations import observations
from loci_engine.research_interchange import export_project, import_project
from loci_engine.research_project import ResearchProject

VIEW = {"reading": 14, "compare": 2, "cursor": 1, "window": [0, 1]}
GROUPS = {"1": {"wells": [2, 14, 26], "omit": [26]}, "2": {"wells": [3, 15, 95], "omit": []}}
GROUPED = {**VIEW, "groups": GROUPS}


@pytest.fixture
def plate(tmp_path):
    path = tmp_path / "Private.txt"
    path.write_bytes(
        _build_synthetic_gen5(
            layout_cols=COLS_96[::-1],
            results_rows=ROWS_96[::-1],
            kinetic_well_order=[f"{r}{c}" for c in COLS_96[::-1] for r in ROWS_96],
            frame_times=[0, 150, 450],
            layout_overrides={"B3": ("LocalLabel", "0"), "A3": ("LocalLabel", "0")},
            reading_overrides={
                (0, "A3"): "-5",
                (0, "B3"): "0.0",
                (0, "C3"): "5.0000",
                (1, "A3"): "0.135",
                (1, "B3"): "0.1440",
                (1, "C3"): "0.174",
                (1, "A4"): "",
                (1, "H12"): "OVRFLW",
                (1, "B4"): "82.438",
                (2, "C3"): "OVRFLW",
            },
        )
    )
    return path


@pytest.fixture
def study(tmp_path):
    return ResearchProject.create(tmp_path / "Groups.loci-study", "Well groups")


def test_groups_follow_recorded_rounds_and_physical_addresses_even_on_light_reads(plate):
    data = runs.inspect([str(plate)])
    assert "groups" not in data.page(VIEW)["plate"]
    page = data.page(GROUPED, index=False)
    assert page["plate"]["grid"] is None and page["plate"]["times"] == [0, 150, 450]
    groups = page["plate"]["groups"]
    assert groups == data.page(GROUPED)["plate"]["groups"]
    assert groups["1"]["all"][0] == dict(numeric=3, missing=0, overflow=0, mean=0, sample_sd=5)
    assert groups["1"]["kept"][0]["mean"] == -2.5
    assert groups["1"]["kept"][1]["mean"] == pytest.approx(0.1395)
    assert groups["1"]["kept"][1]["sample_sd"] == pytest.approx(0.009 / math.sqrt(2))
    assert groups["1"]["all"][2] == dict(
        numeric=2, missing=0, overflow=1, mean=None, sample_sd=None
    )
    assert groups["1"]["kept"][2]["mean"] is not None
    assert set(groups["2"]) == {"all"}
    assert groups["2"]["all"][1] == dict(
        numeric=1, missing=1, overflow=1, mean=None, sample_sd=None
    )
    # This data never crosses a two-well grant. The members and every statistic stay private.
    for offset in (0, 2):
        assert observations(data, GROUPED, offset=offset, limit=2) == observations(
            data, VIEW, offset=offset, limit=2
        )


@pytest.mark.parametrize("large", [False, True])
def test_endpoint_precision_extremes_and_single_well_sd(tmp_path, study, large):
    path = tmp_path / "Raw.csv"
    values = {(0, 0): "10000000000000000", (0, 1): "10000000000000002", (0, 2): "Overflow"}
    path.write_bytes(
        (_build_v3 if large else _build_v2)(cell_fn=lambda i, j: values.get((i, j), "0"))
    )
    data = runs.inspect([str(path)])
    state = dict(
        runs.initial_view(),
        groups={
            "2": {"wells": [0, 1, 2], "omit": [2]},
            "1": {"wells": [len(data.readings) - 1], "omit": []},
        },
    )
    got = data.page(state)["plate"]["groups"]
    assert got["1"]["all"] == [dict(numeric=1, missing=0, overflow=0, mean=0, sample_sd=None)]
    assert got["2"]["all"][0]["mean"] is None
    assert got["2"]["kept"][0]["sample_sd"] == pytest.approx(math.sqrt(2))
    runs.keep(study, data, state)
    archive = tmp_path / "Endpoint.zip"
    exports.export(study, data.sha256, 1, str(archive))
    with ZipFile(archive) as z:
        rows = list(csv.DictReader(io.StringIO(z.read("groups.csv").decode())))
    assert len(rows) == 3 and {r["elapsed_s"] for r in rows} == {""}
    assert rows[0]["wells"] == ("P24" if large else "H12")
    assert rows[0]["sample_sd"] == "" and rows[1]["mean"] == ""
    assert rows[2]["wells"] == "A1 A2"


@pytest.mark.parametrize(
    "bad",
    [
        {},
        None,
        [],
        {"3": GROUPS["1"]},
        {"1": {"wells": [1], "omit": [], "name": "extra"}},
        {"1": {"wells": [], "omit": []}},
        {"1": {"wells": [True], "omit": []}},
        {"1": {"wells": [0.0], "omit": []}},
        {"1": {"wells": [96], "omit": []}},
        {"1": {"wells": [1, 1], "omit": []}},
        {"1": {"wells": [2, 1], "omit": []}},
        {"1": {"wells": [0], "omit": [0]}},
        {"1": {"wells": [0], "omit": [1]}},
        {"1": GROUPS["1"], "2": {"wells": [26], "omit": []}},
        {"1": {"wells": [0, 1], "omit": [False]}},
    ],
)
def test_invalid_or_ambiguous_members_cannot_be_saved(bad):
    with pytest.raises(ValueError):
        runs.validate_view({**VIEW, "groups": bad}, [3] * 96, "gen5-kinetic/1")


def test_reuse_only_on_identical_plate_and_addresses_and_never_share_a_mutable_result(
    plate, monkeypatch
):
    from loci_engine import plate_groups

    data = runs.inspect([str(plate)])
    original = data.page(GROUPED)["plate"]["groups"]
    original["1"]["all"][0]["mean"] = 99
    seen = []
    summarize = plate_groups._summary

    def record(cells):
        seen.append(len(cells))
        return summarize(cells)

    monkeypatch.setattr(plate_groups, "_summary", record)
    other = runs.inspect([str(plate)], cached=data)
    assert other.page(dict(GROUPED, reading=7))["plate"]["groups"]["1"]["all"][0]["mean"] == 0
    assert seen == []
    changed = {"1": {"wells": [2, 14, 26], "omit": [2]}, "2": GROUPS["2"]}
    assert (
        data.page(dict(GROUPED, groups=changed))["plate"]["groups"]["1"]["kept"][0]["mean"] == 2.5
    )
    assert seen == [2, 2, 2]
    plate.write_bytes(plate.read_bytes().replace(b"5.0000", b"9.0000"))
    replacement = runs.inspect([str(plate)], cached=data)
    assert replacement.sha256 != data.sha256
    assert replacement.page(GROUPED)["plate"]["groups"]["1"]["all"][0]["mean"] == pytest.approx(
        4 / 3
    )


def test_no_groups_on_spectra_even_with_the_same_number_of_traces():
    with pytest.raises(ValueError, match="plate reader"):
        runs.validate_view(GROUPED, [3] * 96, runs.spectra.READER)


def test_round_trip_legacy_and_grouped_views_with_unchanged_readings(plate, study, tmp_path):
    data = runs.inspect([str(plate)])
    receipt = runs.keep(study, data, VIEW)
    run = data.sha256
    first, second = [tmp_path / name for name in ("plain.zip", "grouped.zip")]
    exports.export(study, run, 1, str(first))
    grouped = runs.save_view(study, run, 1, GROUPED)
    assert grouped["revision"] == 2 and grouped["view_sha256"] != receipt["view_sha256"]
    assert runs.save_view(study, run, 2, GROUPED) == grouped
    assert runs.load(ResearchProject(study.root), run, 2)[1] == GROUPED
    assert not exports.verify(study, run, 2, str(first))["matches_saved_view"]
    with pytest.raises(ValueError, match="Save this view before exporting the comparison"):
        exports.export(study, run, 2, str(second), expected_view=receipt["view_sha256"])
    assert not second.exists()
    exports.export(study, run, 2, str(second))
    assert exports.verify(study, run, 2, str(second))["matches_saved_view"]
    with ZipFile(first) as a, ZipFile(second) as b:
        assert set(b.namelist()) == {*a.namelist(), "groups.csv", "groups.png", "groups.svg"}
        assert b.read("groups.png").startswith(b"\x89PNG")
        assert b"Group 1" in b.read("groups.svg")
        assert json.loads(b.read("manifest.json"))["figure"]["group_means"][
            "visible_measured_counts"
        ] == [2, 1]
        for name in a.namelist():
            if name != "manifest.json":
                assert a.read(name) == b.read(name)
        assert json.loads(b.read("manifest.json"))["view"] == GROUPED
        assert not any(b"LocalLabel" in b.read(name) for name in b.namelist())
        rows = list(csv.DictReader(io.StringIO(b.read("groups.csv").decode())))
        assert len(rows) == 9 and {r["elapsed_s"] for r in rows} == {"0", "150", "450"}
        assert rows[4]["wells"] == "A3 B3" and rows[4]["scope"] == "kept"
        assert float(rows[4]["mean"]) == pytest.approx(0.1395)
        assert rows[7]["mean"] == rows[7]["sample_sd"] == ""
        assert rows[7]["missing"] == rows[7]["overflow"] == "1"
    portable = tmp_path / "Portable.zip"
    export_project(study, portable)
    copy = import_project(portable, tmp_path / "Copy.loci-study")
    moved = plate.rename(tmp_path / "Moved.txt")
    rev = runs.relink(copy, run, 2, [str(moved)])["revision"]
    assert runs.load(copy, run, rev)[1] == GROUPED
    assert exports.verify(copy, run, rev, str(second))["matches_saved_view"]


def test_invalid_group_export_and_oversized_document_fail_before_publication(
    plate, study, tmp_path, monkeypatch
):
    data = runs.inspect([str(plate)])
    with monkeypatch.context() as patch:
        patch.setattr(runs, "MAX_RECORD_BYTES", 200)
        with pytest.raises(ValueError, match="supported limit"):
            runs.keep(study, data, GROUPED)
    assert runs.catalog(study) == []
    runs.keep(study, data, GROUPED)
    out = tmp_path / "Plate.zip"
    exports.export(study, data.sha256, 1, str(out))
    with ZipFile(out) as z:
        files = {name: z.read(name) for name in z.namelist()}
    files["groups.csv"] = files["groups.csv"].replace(b"A3 B3", b"A3 D3")
    out.write_bytes(exports._zip(files))
    with pytest.raises(ValueError, match="reproduced"):
        exports.verify(study, data.sha256, 1, str(out))


@pytest.mark.parametrize(
    "tokens",
    [
        ["1.7e308", "-1.7e308"],
        ["2.2250738585072014e-308"] * 4 + ["2.225073858507202e-308"],
        ["2.2250738585072014e-308", "-2.225073858507202e-308"],
    ],
)
def test_nonrepresentable_summary_never_replaces_a_readable_view(tmp_path, study, tokens):
    p = tmp_path / "Large.csv"
    p.write_bytes(_build_v2(cell_fn=lambda r, c: tokens[c % len(tokens)]))
    data = runs.inspect([str(p)])
    saved = runs.keep(study, data, runs.initial_view())
    view = dict(runs.initial_view(), groups={"1": {"wells": list(range(len(tokens))), "omit": []}})
    with pytest.raises(ValueError, match="numeric range|too small|non-finite"):
        runs.save_view(study, data.sha256, 1, view)
    assert runs.catalog(study) == [saved]


def test_group_cli_exact_time_legacy_read_and_new_omission(plate, study, capsys):
    def call(*args, invalid=False):
        assert main(["--json", "instrument", *args]) == int(invalid)
        out = capsys.readouterr()
        return json.loads(out.err if invalid else out.out)

    path = str(plate)
    root = ["--project", str(study.root)]
    options = ["--group", "1=B3,a3,C3", "--omit", "1=C3", "--group", "2=A4,B4,H12"]
    inspected = call("inspect", path, "--seconds", "150", *options)
    assert inspected["view"]["groups"] == GROUPS
    assert len(inspected["plate"]["groups"]["1"]["all"]) == 1
    assert inspected["plate"]["groups"]["2"]["all"][0]["overflow"] == 1
    assert main(["--plain", "instrument", "inspect", path, *options]) == 0
    text = capsys.readouterr().out
    assert "Group 1 (kept)" in text and "Sample SD" in text
    added = call("add", *root, path, *options)["runs"][0]
    key = [*root, "--run", added["sha256"]]
    assert call("add", *root, path, *options)["runs"] == [added]
    assert call("add", *root, path, "--well", "A1")["runs"] == [added]
    for field, value in (
        ("--well", "B1"),
        ("--reading", "2"),
        ("--compare-well", "C2"),
        ("--seconds", "0"),
    ):
        conflict = call("add", *root, path, *options, field, value, invalid=True)
        assert "pin --revision" in str(conflict)
        assert call("list", *root)["runs"] == [added]
    assert main(["--plain", "instrument", "list", *root]) == 0
    assert "Well A1" in capsys.readouterr().out
    duplicate = call("add", *root, path, "--group", "1=C1,C2", invalid=True)
    assert "pin --revision" in str(duplicate)
    assert call("read", *key)["view"]["groups"] == GROUPS
    assert call("pin", *key, "--revision", "1", "--omit", "1=B3")["runs"][0]["view"]["groups"]["1"][
        "omit"
    ] == [14]
    assert "groups" not in call("pin", *key, "--revision", "2", "--clear-groups")["runs"][0]["view"]
    for bad in (
        ["--group", "1=A1,A1"],
        ["--group", "1=P24"],
        ["--group", "1=A3", "--group", "1=B3"],
        ["--omit", "1=B2"],
        ["--group", "1=B3", "--group", "2=B3"],
    ):
        call("inspect", path, *bad, invalid=True)
