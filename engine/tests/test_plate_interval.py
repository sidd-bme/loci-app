import csv
import io
import json
from zipfile import ZipFile

import pytest
from test_gen5_reader import _build_synthetic_gen5

from loci_engine import instrument_export as exports
from loci_engine import instrument_runs as runs
from loci_engine.cli import main
from loci_engine.instrument_observations import observations, plate_comparison
from loci_engine.research_interchange import export_project, import_project
from loci_engine.research_project import ResearchProject

VIEW = dict(runs.initial_view(), interval=[0, 2], cursor=3, window=[2, 3])


@pytest.fixture
def plate(tmp_path):
    path = tmp_path / "Original.txt"
    data = {
        "A1": ["-1.00", "3", "5", "99"],
        "A2": ["0", "", "5", "9"],
        "A3": ["0", "OVRFLW", "", "9"],
        "A4": ["Overflow", "1", "2", "3"],
        "A5": ["0", "0", "0", ""],
        "A6": ["10000000000000000", "1", "10000000000000001", "1"],
        "A7": ["-1", "1", "-1", "0"],
        "A8": ["5", "3", "-9", "0"],
    }
    path.write_bytes(
        _build_synthetic_gen5(
            frame_times=[0, 10, 40, 90],
            reading_overrides={
                (i, w): x for w, series in data.items() for i, x in enumerate(series)
            },
        )
    )
    return str(path)


def test_exact_recorded_times_and_incomplete_wells(plate):
    data = runs.inspect([plate])
    page = data.page(VIEW)
    rows = page["plate"]["interval"]
    first, end = (page["current"]["cells"][i] for i in (0, 2))
    assert rows[0] == dict(
        well="A1",
        start_s=0,
        end_s=40,
        rounds=3,
        missing=0,
        overflow=0,
        start_reading="-1.00",
        end_reading="5",
        change=6,
        area_signal_s=130,
        time_mean=3.25,
        start_line=first["row"],
        end_line=end["row"],
        source_column=first["column"],
    )
    assert rows[1]["missing"] == 1 and rows[1]["change"] == 5
    assert rows[2]["missing"] == rows[2]["overflow"] == rows[3]["overflow"] == 1
    assert rows[2]["change"] is rows[3]["change"] is None
    assert all(r["area_signal_s"] is r["time_mean"] is None for r in rows[1:4])
    assert rows[4]["change"] == rows[4]["area_signal_s"] == rows[4]["time_mean"] == 0
    assert rows[5]["change"] == 1
    assert rows[6]["area_signal_s"] == rows[6]["time_mean"] == 0
    assert rows[7]["change"] == -14 and rows[7]["area_signal_s"] == -50
    assert rows[7]["time_mean"] == -1.25
    assert data.page(dict(VIEW, window=None, cursor=0, reading=8))["plate"]["interval"] == rows
    shorter = data.page(dict(VIEW, interval=[1, 2]))["plate"]["interval"]
    assert shorter[0]["area_signal_s"] == 120 and shorter[0]["time_mean"] == 4
    assert shorter[3]["change"] == 1 and shorter[3]["overflow"] == 0


def test_only_two_ordered_kinetic_rounds(plate):
    data = runs.inspect([plate])
    for interval in (
        None,
        [0],
        [1, 2, 3],
        [0, 0],
        [2, 1],
        [False, 1],
        [1, 2.0],
        [-1, 1],
        [2, 4],
        {"lo": 0, "hi": 1},
    ):
        with pytest.raises(ValueError):
            data.page(dict(VIEW, interval=interval))
    for reader in (None, "kaleido-endpoint/1", "spark-endpoint/1", "rdes/1"):
        with pytest.raises(ValueError, match="kinetic plate"):
            runs.validate_view(VIEW, [4] * 96, reader)
    with pytest.raises(ValueError):
        runs.validate_view(
            dict(runs.initial_view(), interval=[0, 1]), [1] * 96, data.identity["reader"]
        )


def test_share_scopes_exclude_intervals_and_full_export_replays(plate, tmp_path):
    study = ResearchProject.create(tmp_path / "Plate.loci-study", "Interval")
    data = runs.inspect([plate])
    run = data.sha256
    base = dict(
        runs.initial_view(),
        groups={
            "1": {"wells": [0, 1], "omit": [1]},
            "2": {"wells": [6], "omit": []},
        },
        reference_group="2",
    )
    view = dict(base, interval=[0, 2])
    assert plate_comparison(data, base) == plate_comparison(data, view)
    assert observations(data, base, offset=0, limit=4) == observations(
        data, view, offset=0, limit=4
    )
    saved = runs.keep(study, data, base)
    old, new, bad = (tmp_path / name for name in ("Old.zip", "Interval.zip", "Bad.zip"))
    exports.export(study, run, 1, str(old))
    second = runs.save_view(study, run, 1, view)
    assert saved["view_sha256"] != second["view_sha256"]
    with pytest.raises(ValueError, match="Save this view"):
        exports.export(study, run, 2, str(new), expected_view=saved["view_sha256"])
    exports.export(study, run, 2, str(new))
    with ZipFile(old) as before, ZipFile(new) as after:
        assert len(after.namelist()) == 12
        assert set(after.namelist()) == set(before.namelist()) | {"interval.csv"}
        files = {k: after.read(k) for k in after.namelist()}
        assert all(files[k] == before.read(k) for k in before.namelist() if k != "manifest.json")
        manifest = json.loads(files["manifest.json"])
        assert "trapezoids" in manifest["method"] and manifest["view"] == view
        rows = list(csv.DictReader(io.StringIO(files["interval.csv"].decode())))
        assert len(rows) == 96 and rows[0]["start_reading"] == "-1.00"
        assert rows[1]["missing"] == "1" and rows[1]["time_mean"] == ""
        assert rows[4]["time_mean"] == "0.0" and rows[2]["change"] == ""
    bad.write_bytes(exports._zip({**files, "interval.csv": b"changed"}))
    with pytest.raises(ValueError):
        exports.verify(study, run, 2, str(bad))
    bundle = tmp_path / "Portable.zip"
    export_project(study, bundle)
    other = import_project(bundle, tmp_path / "Other.loci-study")
    revision = runs.relink(other, run, 2, [plate])["revision"]
    assert runs.load(other, run, revision)[1] == view
    assert exports.verify(other, run, revision, str(new))["matches_saved_view"]
    assert not exports.verify(other, run, revision, str(old))["matches_saved_view"]


@pytest.mark.parametrize(
    "tokens", [["1e308", "1e308"], ["-1e308", "1e308"], ["1e-307", "1.0000000000000000001e-307"]]
)
def test_unrepresentable_summary_does_not_displace_readable_view(tmp_path, tokens):
    path = tmp_path / "Limits.txt"
    path.write_bytes(
        _build_synthetic_gen5(
            reading_overrides={(i, "A1"): token for i, token in enumerate(tokens)}
        )
    )
    study = ResearchProject.create(tmp_path / "Study.loci-study", "Limits")
    data = runs.inspect([str(path)])
    runs.keep(study, data, runs.initial_view())
    with pytest.raises(ValueError, match="interval result"):
        runs.save_view(study, data.sha256, 1, dict(runs.initial_view(), interval=[0, 1]))
    assert runs.load(study, data.sha256, 1)[1] == runs.initial_view()


def test_cli_exact_times_separate_from_point_selection(plate, tmp_path, capsys):
    def call(*args, invalid=False):
        assert main(["--json", "instrument", *args]) == int(invalid)
        response = capsys.readouterr()
        return json.loads(response.err if invalid else response.out)

    args = ["--interval", "0", "40", "--compare-well", "A2", "--seconds", "90"]
    result = call("inspect", plate, *args)
    assert result["at_seconds"] == 90 and result["view"]["interval"] == [0, 2]
    assert [r["time_mean"] for r in result["plate"]["interval"]] == [3.25, None]
    assert main(["--plain", "instrument", "inspect", plate, *args]) == 0
    plain = capsys.readouterr().out
    assert all(v in plain for v in ("0–40 s", "Time mean", "3.25", "Missing", "A1", "A2"))
    for bounds in (("0", "30"), ("0", "0"), ("40", "10")):
        assert "error" in call("inspect", plate, "--interval", *bounds, invalid=True)
    study = ResearchProject.create(tmp_path / "Plate.loci-study", "CLI")
    project = ["--project", str(study.root)]
    call("add", plate, *project, *args)
    assert "error" in call("add", plate, *project, "--interval", "10", "40", invalid=True)
    run = [*project, "--run", result["sha256"]]
    assert call("read", *run, "--well", "A4")["view"]["interval"] == [0, 2]
    assert "interval" not in call("read", *run, "--clear-interval")["plate"]
    assert call("read", *run)["view"] == result["view"]
    assert (
        "interval"
        not in call("pin", *run, "--revision", "1", "--clear-interval")["runs"][0]["view"]
    )
