"""A signal remains tied to one physical block across every saved-view boundary."""

import csv
import io
import json
from copy import deepcopy
from xml.etree import ElementTree as ET
from zipfile import ZipFile

import pytest
from test_spark_reader import _abs_block, _build_spark, _fluor_block

from loci_engine import agent_instrument as access
from loci_engine import instrument_export as exports
from loci_engine import instrument_runs as runs
from loci_engine.cli import main
from loci_engine.instrument_observations import observations, plate_comparison
from loci_engine.research_interchange import export_project, import_project
from loci_engine.research_project import ResearchProject

VIEW = {
    **runs.initial_view(),
    "signal": 2,
    "compare": 11,
    "groups": {"1": {"wells": [0, 1], "omit": [1]}, "2": {"wells": [11], "omit": []}},
    "reference_group": "2",
}


@pytest.fixture
def source(tmp_path):
    path = tmp_path / "Local-only title.csv"
    path.write_bytes(
        _build_spark(
            actions=[
                ("Absorbance", "BLK_ABS"),
                ("Fluorescence Top Reading", "Private label"),
                ("Fluorescence Top Reading", "Private label"),
            ],
            blocks=[
                _abs_block(overrides={"A1": ("0.1234500", "0")}),
                _fluor_block(
                    name="Private label",
                    gain="40",
                    overrides={
                        "A1": ("18", "0"),
                        "A2": ("22", "777"),
                        "A3": ("278924", "1500"),
                        "A12": ("0", "7480"),
                    },
                ),
                _fluor_block(
                    name="Private label",
                    gain="70",
                    overrides={
                        "A1": ("OVER", "0"),
                        "A2": ("", "775"),
                        "A12": ("91382", "7500"),
                    },
                ),
            ],
        )
    )
    return path


@pytest.fixture
def study(tmp_path):
    return ResearchProject.create(tmp_path / "Signals.loci-study", "Private study")


def test_each_map_has_its_own_grid_clock_and_groups(source):
    data = runs.inspect([str(source)])
    default = data.page()
    assert default["view"]["signal"] == 1 and default["current"]["cells"][0]["raw"] == "0.1234500"
    page = data.page(VIEW, index=False)
    assert [s["current"]["well"] for s in page["plate"]["signals"]] == ["A1"] * 3
    assert [s["comparison"]["well"] for s in page["plate"]["signals"]] == ["A12"] * 3
    assert page["plate"]["grid"][0][:3] == [18, 22, 278924]
    assert page["plate"]["difference"] == {"all": [20], "kept": [18]}
    assert page["comparison"]["cells"][0]["time_ms"] == 7480
    assert page["plate"]["settings"]["integration_us"] == 40
    assert page["plate"]["settings"]["emission_bandwidth_nm"] == 20
    assert page["plate"]["settings"]["flashes"] == 30
    other = data.page({**VIEW, "signal": 3}, index=False)
    assert other["plate"]["grid"][0][:2] == ["overflow", None]
    assert other["plate"]["settings"]["gain"] == 70 and other["plate"]["times"] == []
    assert other["readings"][11]["endpoint"]["time_ms"] == 7500
    assert other["plate"]["difference"] == {"all": [None], "kept": [None]}
    assert page["sha256"] == other["sha256"] and page["view_sha256"] != other["view_sha256"]
    assert data.page(VIEW) == page


def test_only_the_saved_signal_and_group_members_are_shared(source):
    data = runs.inspect([str(source)])
    frame = plate_comparison(data, dict(VIEW, reading=2, compare=3))
    assert frame["signal_index"] == 2 and frame["optics"]["gain"] == 40
    assert frame["elapsed_s"] is None and frame["round"] is None
    assert frame["evidence"]["traces"] == "not_recorded"
    assert frame["difference"] == {"all": 20, "kept": 18}
    first = frame["groups"]["1"]["wells"]
    assert [(c["value"], c["time_ms"]) for c in first] == [(18, 0), (22, 777)]
    for private in ("278924", "91382", "0.1234500", "Private label", "grid", "A3", "A4"):
        assert private not in str(frame)
    other = plate_comparison(data, dict(VIEW, signal=3))
    assert other["difference"] == {"all": None, "kept": None}
    assert [c["status"] for c in other["groups"]["1"]["wells"]] == ["overflow", "missing"]
    assert other["groups"]["2"]["wells"][0]["time_ms"] == 7500


def test_signal_boundaries_reject_unverifiable_state(source, study):
    data = runs.inspect([str(source)])
    for view in [
        runs.initial_view(),
        {**VIEW, "cursor": 0},
        {**VIEW, "window": [0, 1]},
        *({**VIEW, "signal": x} for x in (True, None, 1.0, "1", 0, -1, 4)),
    ]:
        with pytest.raises(ValueError):
            runs.keep(study, data, view)
    assert runs.catalog(study) == []
    saved = runs.keep(study, data, VIEW)
    original = runs._saved(study, saved["sha256"], 1)["data"]
    for change in ({"gain": True}, {"gain": 256}, {"direction": "BOTTOM"}, {"free_text": "name"}):
        record = deepcopy(original)
        record["identity"]["signals"][1].update(change)
        record.update(runs._public(record["identity"], VIEW))
        with pytest.raises(ValueError):
            runs.validate_record(record, record["sha256"][:32])
    data.blocks[1].settings["gain"] = 99
    with pytest.raises(ValueError, match="Signal settings"):
        observations(data, VIEW, offset=0, limit=2)


def test_exact_block_export_and_portable_relink(source, study, tmp_path):
    data = runs.inspect([str(source)])
    saved = runs.keep(study, data, VIEW)
    zip_path = tmp_path / "gain40.zip"
    old = exports.export(study, data.sha256, 1, str(zip_path), expected_view=saved["view_sha256"])
    with ZipFile(zip_path) as z:
        manifest = json.loads(z.read("manifest.json"))
        assert manifest["view"]["signal"] == 2
        assert manifest["plate"]["settings"]["gain"] == 40
        assert "Map limits span the selected signal." in manifest["method"]
        svg = ET.fromstring(z.read("plate.svg"))
        assert svg.attrib["data-gain"] == "40" and svg.attrib["data-signal-number"] == "2"
        assert "gain 40" in "".join(svg.itertext())
        values = list(csv.DictReader(io.StringIO(z.read("measurements.csv").decode())))
        assert len(values) == 96 and {v["signal"] for v in values} == {"2"}
        assert values[11]["time_ms"] == "7480" and values[11]["reading"] == "0"
        assert values[11]["elapsed_s"] == "" and values[11]["time_source_column"] == "3"
        assert all(
            term not in z.read(file)
            for file in z.namelist()
            for term in (b"Private label", source.name.encode(), b"0.1234500")
        )
    next_view = {**VIEW, "signal": 3}
    pin = runs.save_view(study, data.sha256, 1, next_view)
    assert pin["revision"] == 2 and pin["view_sha256"] != saved["view_sha256"]
    earlier = exports.verify(
        study, data.sha256, 2, str(zip_path), expected_archive=old["archive_sha256"]
    )
    assert (
        earlier["view"] == VIEW and earlier["receipt_matched"] and not earlier["matches_saved_view"]
    )
    with pytest.raises(ValueError):
        exports.export(
            study, data.sha256, 2, str(tmp_path / "stale.zip"), expected_view=saved["view_sha256"]
        )
    share = tmp_path / "portable.zip"
    export_project(study, share)
    clone = import_project(share, tmp_path / "Clone.loci-study")
    assert runs.catalog(clone) == [{**pin, "linked": False, "file_labels": {}}]
    # Edits to an unselected block still invalidate the acquisition.
    changed = tmp_path / "Changed.csv"
    changed.write_bytes(source.read_bytes().replace(b"0.1234500", b"0.1234501"))
    with pytest.raises(ValueError):
        runs.relink(clone, data.sha256, 2, [str(changed)])
    runs.relink(clone, data.sha256, 2, [str(source)])
    reopened, view = runs.load(clone, data.sha256, 3)
    assert view == next_view and reopened.page(view) == data.page(next_view)


def test_scoped_observations_hide_other_wells_blocks_and_groups(source, study):
    data = runs.inspect([str(source)])
    saved = runs.keep(study, data, VIEW)
    pin = {k: saved[k] for k in ("sha256", "revision", "view_sha256")}
    assert access.selection_scope(study, pin)["settings"]["gain"] == 40
    verified, view = access.verified(study, pin)
    result = observations(verified, view, offset=0, limit=2)
    assert result["instrument"]["signal_number"] == 2
    assert result["instrument"]["settings"]["gain"] == 40
    assert [r["endpoint"]["value"] for r in result["series"]] == [18, 0]
    assert [r["endpoint"]["time_ms"] for r in result["series"]] == [0, 7480]
    for term in (
        "Private label",
        "signals",
        "91382",
        "278924",
        "0.1234500",
        "groups",
        "difference",
    ):
        assert term not in json.dumps(result)
    runs.save_view(study, data.sha256, 1, {**VIEW, "signal": 3})
    with pytest.raises(ValueError):
        access.verified(study, pin)


def test_cli_selects_by_one_based_source_order_without_spilling_other_readings(
    source, study, capsys
):
    def call(*args, invalid=False):
        assert main(["--json", "instrument", *args]) == int(invalid)
        response = capsys.readouterr()
        return json.loads(response.err if invalid else response.out)

    root = ["--project", str(study.root)]
    raw = call("inspect", str(source), "--signal", "2", "--well", "A1")
    assert raw["current"]["cells"][0]["raw"] == "18"
    assert [s.get("gain") for s in raw["plate"]["signals"]] == [None, 40, 70]
    for term in ("91382", "278924", "0.1234500", "Private label"):
        assert term not in json.dumps(raw)
    assert all("endpoint" not in r for r in raw["readings"])
    assert "limits" not in raw["plate"] and "grid" not in raw["plate"]
    call("inspect", str(source), "--signal", "4", invalid=True)
    first = call("add", *root, str(source), "--signal", "2")["runs"][0]
    call("add", *root, str(source), "--signal", "3", invalid=True)
    query = [*root, "--run", first["sha256"], "--revision", "1"]
    assert call("read", *query, "--signal", "3")["current"]["cells"][0]["state"] == "overflow"
    assert call("list", *root)["runs"] == [first]
    assert call("pin", *query, "--signal", "3")["runs"][0]["view"]["signal"] == 3
    assert main(["--plain", "instrument", "read", *root, "--run", first["sha256"]]) == 0
    output = capsys.readouterr().out
    assert "gain 70" in output and "Time (ms)" in output and "91382" not in output
