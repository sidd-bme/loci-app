"""An address and measured time are meaningful after reordering and reopening."""

from __future__ import annotations

import csv
import io
import json
from xml.etree import ElementTree
from zipfile import ZipFile

import pytest
from test_gen5_reader import COLS_96, ROWS_96, _build_synthetic_gen5
from test_kaleido_reader import _build_v2, _build_v3

from loci_engine import instrument_export as exports
from loci_engine import instrument_runs as runs
from loci_engine.cli import main
from loci_engine.research_interchange import export_project, import_project
from loci_engine.research_project import ResearchProject

VIEW = {"reading": 14, "compare": 2, "cursor": 1, "window": [0, 1]}


@pytest.fixture
def plate(tmp_path):
    sample = tmp_path / "Private labels.txt"
    sample.write_bytes(
        _build_synthetic_gen5(
            layout_cols=COLS_96[::-1],
            results_rows=ROWS_96[::-1],
            frame_times=[0, 150, 450],
            kinetic_well_order=[f"{r}{c}" for c in COLS_96 for r in ROWS_96],
            layout_overrides={"B3": ("LocalLabel", "0"), "A3": ("LocalLabel", "0")},
            reading_overrides={
                (0, "A1"): "-0.034",
                (1, "B3"): "0.1440",
                (1, "A3"): "0.135",
                (1, "A4"): "",
                (1, "H12"): "OVRFLW",
                (0, "G11"): "0.000",
                (2, "H12"): "1.089",
            },
            results_overrides={"B3": ("10.1", "<0.1")},
        )
    )
    return sample


@pytest.fixture
def study(tmp_path):
    return ResearchProject.create(tmp_path / "Plate.loci-study", "Instrument review")


def test_addresses_and_missing_states_survive_three_different_grid_orders(plate):
    data = runs.inspect([str(plate)])
    page = data.page(VIEW)
    assert page["reader"] == "gen5-kinetic/1"
    assert page["members"].keys() == {"plate"}
    assert "Secret_Path" not in json.dumps(page, allow_nan=False)
    assert str(plate.parent) not in json.dumps(page)
    frame = page["plate"]
    assert (frame["rows"], frame["columns"], frame["signal"], frame["unit"]) == (
        8,
        12,
        "Absorbance",
        None,
    )
    assert frame["settings"]["wavelength_nm"] == 420
    assert frame["times"] == [0, 150, 450]
    assert frame["limits"] == [-0.034, 1.089]
    assert frame["grid"][0][82] == 0
    assert frame["grid"][1][3] is None
    assert frame["grid"][1][-1] == "overflow"
    assert frame["grid"][1][14] == 0.144
    assert "uneven" in frame["warnings"][0] and "61" in frame["warnings"][0]
    primary, reference = page["current"], page["comparison"]
    assert primary["sample"] == "B3" and reference["sample"] == "A3"
    assert primary["well_id"] == reference["well_id"] == "LocalLabel"
    assert primary["cells"][1]["column"] == 20
    assert reference["cells"][1]["column"] == 19
    assert primary["cells"][1]["raw"] == "0.1440"
    assert primary["points"][1][0:2] == (150, 0.144)
    assert reference["points"][1][0:2] == (150, 0.135)
    fields = primary["reported"]
    assert fields[0]["column"] == 11 and fields[2]["column"] == 4
    assert fields[1]["value"] == "0" and fields[-1]["value"] == "<0.1"
    for entry in (primary, reference):
        lines = plate.read_text(encoding="utf-8").splitlines()
        for field in entry["reported"]:
            assert lines[field["row"] - 1].split("\t")[field["column"] - 1] == (
                field["value"] or ""
            )
        for c in entry["cells"]:
            assert lines[c["row"] - 1].split("\t")[c["column"] - 1] == c["raw"]
    focused = data.page(VIEW, index=False)
    assert focused["plate"]["grid"] is None and focused["readings"] is None
    assert focused["current"] == primary
    with pytest.raises(ValueError, match="one plate"):
        runs.inspect([str(plate), str(plate)])


def test_plate_local_portable_and_relinked_studies_keep_the_same_wells(plate, study, tmp_path):
    data = runs.inspect([str(plate)])
    receipt = runs.keep(study, data, VIEW)
    restored, view = runs.load(ResearchProject(study.root), data.sha256, 1, cached=data)
    assert view == VIEW and restored.page(view) == data.page(VIEW)
    assert runs.catalog(study) == [receipt]
    export = tmp_path / "Portable.zip"
    export_project(study, export)
    with ZipFile(export) as archive:
        for name in archive.namelist():
            raw = archive.read(name)
            for private in (str(plate.parent), plate.name, "LocalLabel", "0.1440"):
                assert private.encode() not in raw
    clone = import_project(export, tmp_path / "Imported.loci-study")
    assert runs.catalog(clone) == [{**receipt, "linked": False, "file_labels": {}}]
    with pytest.raises(ValueError, match="relink"):
        runs.load(clone, data.sha256, 1)
    moved = plate.rename(tmp_path / "Moved.tsv")
    changed = tmp_path / "changed.txt"
    changed.write_bytes(moved.read_bytes().replace(b"0.1440", b"0.1441"))
    with pytest.raises(ValueError, match="changed"):
        runs.relink(clone, data.sha256, 1, [str(changed)])
    verified = runs.relink(clone, data.sha256, 1, [str(moved)])
    assert verified["view_sha256"] == receipt["view_sha256"]
    relinked, view = runs.load(clone, data.sha256, 2)
    assert relinked.page(view)["comparison"] == data.page(VIEW)["comparison"]
    moved.write_bytes(changed.read_bytes())
    with pytest.raises(ValueError, match="changed"):
        runs.save_view(clone, data.sha256, 2, VIEW, cached=relinked)


@pytest.mark.parametrize(
    "alter",
    [
        {"reader": "nanodrop-one/1"},
        {"reader": "kaleido-endpoint/1"},
        {"lengths": [3] * 95},
        {"lengths": [3] * 95 + [2]},
        {"lengths": [0] * 96},
        {"lengths": [2605] * 96},
    ],
)
def test_shape_must_match_reader_even_with_recalculated_hashes(plate, alter):
    data = runs.inspect([str(plate)])
    record = runs._public({**data.identity, **alter}, runs.initial_view())
    with pytest.raises(ValueError):
        runs.validate_record(
            {**record, "private_files": None}, record["sha256"][:32], portable=True
        )


def test_cli_addresses_exact_time_gaps_and_comparison(plate, study, capsys):
    def call(*args, invalid=False):
        assert main(["--json", "instrument", *args]) == int(invalid)
        response = capsys.readouterr()
        return json.loads(response.err if invalid else response.out)

    root = ["--project", str(study.root)]
    args = ["--well", "b3", "--compare-well", "A3", "--seconds", "150"]
    raw = call("inspect", str(plate), *args)
    assert raw["at_seconds"] == 150 and raw["current"]["cells"][0]["raw"] == "0.1440"
    assert len(raw["current"]["cells"]) == len(raw["current"]["points"]) == 1
    assert "grid" not in raw["plate"]
    assert main(["--plain", "instrument", "inspect", str(plate), *args]) == 0
    text = capsys.readouterr().out
    assert all(v in text for v in ["B3", "A3", "0.1440", "0.135", "61", "150", "Absorbance"])
    assert "spectrum" not in text.lower()
    for bad in (
        ["--seconds", "300"],
        ["--well", "P24"],
        ["--well", "H0"],
        ["--well", "A01"],
        ["--well", "B3", "--reading", "15"],
        ["--at", "420"],
        ["--well", "A2", "--compare-well", "A2"],
        ["--compare", "1", "--compare-well", "B3"],
    ):
        assert "error" in call("inspect", str(plate), *bad, invalid=True)
    call("add", str(plate), *root, *args, "--expect", raw["sha256"])
    query = [*root, "--run", raw["sha256"]]
    assert call("read", *query)["view"] == raw["view"]
    swapped = call("pin", *query, "--revision", "1", "--well", "A3")["runs"][0]
    assert swapped["view"] == {**raw["view"], "reading": 2, "compare": 14}
    cleared = call("pin", *query, "--revision", "2", "--clear-compare", "--seconds", "0")["runs"][0]
    assert cleared["view"] == {**swapped["view"], "compare": None, "cursor": 0}
    assert (
        call("read", *query, "--well", "H12", "--seconds", "150")["current"]["cells"][0]["state"]
        == "overflow"
    )


def test_portable_plate_map_and_exact_measurements_match_the_saved_frame(plate, study, tmp_path):
    data = runs.inspect([str(plate)])
    saved = runs.keep(study, data, VIEW)
    out = tmp_path / "Plate.zip"
    result = exports.export(study, data.sha256, 1, str(out), expected_view=saved["view_sha256"])
    assert result["figure_omitted"] is None
    with ZipFile(out) as z:
        assert set(z.namelist()) == {
            "manifest.json",
            "measurements.csv",
            "plate.svg",
            "figure.svg",
            "figure.png",
        }
        manifest = json.loads(z.read("manifest.json"))
        assert manifest["wells"] == ["B3", "A3"]
        assert manifest["plate"]["rounds"] == 3 and manifest["plate"]["unit"] is None
        assert manifest["figure"]["elapsed_s"] == 150
        assert manifest["figure"]["scale"] == [-0.034, 1.089]
        assert manifest["figure"]["trace"]["visible_measured_counts"] == [2, 2]
        assert manifest["figure"]["trace"]["y"]["title"] == "Absorbance at 420 nm"
        assert manifest["plate"]["settings"]["declared_reads"] == 61
        assert b"420 nm" in z.read("plate.svg")
        assert b"420 nm" in z.read("figure.svg")
        for member in z.namelist():
            for forbidden in (
                b"LocalLabel",
                b"STD1",
                b"Private labels",
                b"Secret_Path",
                str(tmp_path).encode(),
            ):
                assert forbidden not in z.read(member)
        svg = ElementTree.fromstring(z.read("plate.svg"))
        assert svg.attrib["data-selected"] == "B3" and svg.attrib["data-compare"] == "A3"
        wells = {g.attrib["data-well"]: g.attrib for g in svg.iter() if "data-well" in g.attrib}
        assert len(wells) == 96
        lines = plate.read_text(encoding="utf-8").splitlines()
        entries = list(csv.DictReader(io.StringIO(z.read("measurements.csv").decode())))
        assert len(entries) == 288
        for item in entries:
            i, j = int(item["source_line"]) - 1, int(item["source_column"]) - 1
            assert item["reading"] == lines[i].split("\t")[j]
            if item["elapsed_s"] == "150":
                well = wells[item["well"]]
                assert well["data-state"] == item["status"]
                if item["status"] == "value":
                    assert float(well["data-value"]) == float(item["reading"])
        assert entries[14 * 3 + 1]["reading"] == "0.1440"
        assert entries[-2]["status"] == "overflow" and entries[10]["status"] == "missing"
    runs.save_view(study, data.sha256, 1, runs.initial_view())
    receipt = exports.verify(study, data.sha256, 2, out, expected_archive=result["archive_sha256"])
    assert (
        receipt["receipt_matched"] and not receipt["matches_saved_view"] and receipt["view"] == VIEW
    )
    damaged = tmp_path / "Damaged.zip"
    damaged.write_bytes(out.read_bytes().replace(b"0.1440", b"0.1450"))
    with pytest.raises(ValueError, match="reproduced"):
        exports.verify(study, data.sha256, 2, damaged)


@pytest.mark.parametrize("large", [False, True])
def test_kaleido_endpoint_roundtrip_addresses_and_original_precision(
    tmp_path, study, capsys, large
):
    path = tmp_path / "Data.csv"

    def signals(r, c):
        return {(0, 0): "0.043160960819347817", (1, 0): "Overflow", (1, 1): ""}.get(
            (r, c), str(r * 100 + c)
        )

    path.write_bytes(
        _build_v3(cell_fn=signals, declared_rows=24, declared_columns=16)
        if large
        else _build_v2(cell_fn=signals, exc_nm="280.5")
    )
    count, last = (384, "P24") if large else (96, "H12")
    view = {**runs.initial_view(), "reading": count - 1, "compare": 0}
    data = runs.inspect([str(path)])
    page = data.page(view)
    assert page["reader"] == "kaleido-endpoint/1"
    assert page["plate"]["times"] == [] and page["current"]["points"] == []
    assert page["plate"]["orientation_warning"] == large
    assert page["current"]["sample"] == last and page["comparison"]["sample"] == "A1"
    assert page["plate"]["grid"][0][-1] == (1523 if large else 711)
    assert page["plate"]["unit"] is None
    assert page["readings"][0]["endpoint"]["raw"] == "0.043160960819347817"
    assert page["readings"][0]["endpoint"]["column"] == 2
    assert page["readings"][-1]["endpoint"]["column"] == (25 if large else 13)
    with pytest.raises(ValueError):
        data.page({**view, "cursor": 0})
    args = ["--json", "instrument", "inspect", str(path), "--well", last]
    assert main(args + ["--seconds", "0"]) == 1
    assert "endpoint" in capsys.readouterr().err.lower()
    assert main(args) == 0
    assert json.loads(capsys.readouterr().out)["current"] == page["current"]
    runs.keep(study, data, view)
    archive = tmp_path / "Map.zip"
    receipt = exports.export(study, data.sha256, 1, str(archive))
    with ZipFile(archive) as z:
        assert set(z.namelist()) == {"manifest.json", "measurements.csv", "plate.svg"}
        manifest = json.loads(z.read("manifest.json"))
        assert manifest["figure"]["elapsed_s"] is None
        assert (
            manifest["wells"] == [last, "A1"] and manifest["plate"]["orientation_warning"] == large
        )
        svg = z.read("plate.svg")
        assert (b"Check orientation" in svg) == large
        assert (b"Ex 485 nm, Em 535 nm" if large else b"280.5 nm") in svg
        table = list(csv.DictReader(io.StringIO(z.read("measurements.csv").decode())))
        assert len(table) == count and table[0]["reading"] == "0.043160960819347817"
        assert all(e["elapsed_s"] == "" for e in table)
        assert table[-1]["well"] == last
        assert table[page["plate"]["columns"]]["status"] == "overflow"
        assert table[page["plate"]["columns"] + 1]["status"] == "missing"
    check = exports.verify(ResearchProject(study.root), data.sha256, 1, archive)
    assert check["archive_sha256"] == receipt["archive_sha256"] and check["matches_saved_view"]


def test_runtime_disagreement_and_printed_vendor_precision(tmp_path):
    path = tmp_path / "Timing.txt"
    path.write_bytes(
        _build_synthetic_gen5(
            kinetic_spec="Runtime 0:00:30 (HH:MM:SS), Interval 0:00:30, 3 Reads",
            frame_times=[0, 30, 60],
            layout_overrides={"A1": ("STD1", "40")},
            results_overrides={"A1": ("34.040", "<0.0010")},
        )
    )
    page = runs.inspect([str(path)]).page()
    assert page["plate"]["times"] == [0, 30, 60]
    assert any("60 s" in m and "30 s" in m for m in page["plate"]["warnings"])
    assert [f["value"] for f in page["current"]["reported"]] == ["STD1", "40", "34.040", "<0.0010"]


def test_receipts_explain_missing_trace_and_preserve_plate(tmp_path, study):
    path = tmp_path / "Gaps.txt"
    path.write_bytes(
        _build_synthetic_gen5(
            reading_overrides={
                (i, name): token
                for i in range(2)
                for name, token in (("B3", ""), ("A3", "Overflow"))
            }
        )
    )
    data = runs.inspect([str(path)])
    runs.keep(study, data, VIEW)
    output = tmp_path / "Gaps.zip"
    receipt = exports.export(study, data.sha256, 1, str(output))
    with ZipFile(output) as z:
        assert set(z.namelist()) == {"manifest.json", "measurements.csv", "plate.svg"}
        manifest = json.loads(z.read("manifest.json"))
    reason = manifest["figure"]["trace"]["omitted"]
    verified = exports.verify(study, data.sha256, 1, output)
    assert reason in receipt["figure_omitted"] == verified["figure_omitted"]
    assert "trace" in receipt["figure_omitted"].lower()
