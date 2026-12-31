"""Constructed boundary tests. Public assay evidence uses scripts/qa/plate_assay_readback.py."""

import csv
import io
import json
from copy import deepcopy
from xml.etree import ElementTree
from zipfile import ZipFile

import pytest
from test_kaleido_reader import _build_v2
from test_spark_reader import _abs_block, _build_spark, _fluor_block

from loci_engine import agent_instrument, instrument_export
from loci_engine import instrument_runs as runs
from loci_engine.cli import main
from loci_engine.instrument_observations import observations, plate_comparison
from loci_engine.research_interchange import export_project, import_project
from loci_engine.research_project import ResearchProject


def named(index, role="specimen", level=None, name="Code 001", omit=False):
    return dict(index=index, role=role, name=name, level=level, omit=omit)


def layout():
    return {
        "version": 1,
        "signal": 1,
        "unit": "ng/mL",
        "weighting": "well",
        "background": "mean",
        "wells": [
            named(0, "blank"),
            named(1, "blank"),
            named(2, "standard", "1"),
            named(3, "standard", "2.0"),
            named(4, "standard", "3e0"),
            named(5, "control", "1.5"),
            named(6),
            named(7),
            named(8, name="Check"),
            named(9, name="Check"),
            named(10, name="Check"),
            named(11, name="Check"),
        ],
    }


@pytest.fixture
def endpoint(tmp_path):
    def create(values=("0", "2", "12", "22", "32", "17", "12", "32", "11", "33", "", "Overflow")):
        path = tmp_path / "Local.csv"
        path.write_bytes(_build_v2(cell_fn=lambda r, c: "0" if r else values[c]))
        return runs.inspect([str(path)])

    return create


def test_intercept_blank_invariance_kept_specimens_and_range(endpoint):
    data = endpoint()
    view = {**runs.initial_view(), "assay": layout()}
    result = data.page(view)["plate"]["assay"]
    assert result["blank_mean"] == 1 and result["blank_sd"] == pytest.approx(2**0.5)
    assert (
        result["fit"]
        == result["alternate"]
        == {
            "slope": 10,
            "intercept": 1,
            "low": 1,
            "high": 3,
            "low_response": 11,
            "high_response": 31,
            "rmse": 0,
        }
    )
    assert result["rows"][0]["response"] == -1
    assert result["rows"][5]["residual"] == 0 and result["rows"][5]["estimate"] == 1.5
    assert [r["status"] for r in result["rows"][8:]] == [
        "below range",
        "above range",
        "missing",
        "overflow",
    ]
    assert all(r["estimate"] is None for r in result["rows"][8:])
    pair, missing = result["specimens"]
    assert pair["mean"] == 2 and pair["sample_sd"] == pytest.approx(2**0.5)
    assert missing["mean"] is missing["mean_response"] is None
    view["assay"]["background"] = "none"
    raw = data.page(view)["plate"]["assay"]
    assert raw["fit"]["intercept"] == 2 and raw["rows"][0]["response"] == 0
    assert [r["estimate"] for r in raw["rows"]] == [r["estimate"] for r in result["rows"]]
    view["assay"]["wells"][6]["omit"] = True
    kept = data.page(view)["plate"]["assay"]
    assert kept["specimens"][0]["mean"] == 3 and kept["specimens"][0]["sample_sd"] is None
    assert kept["rows"][6]["status"] == "excluded" and kept["rows"][6]["estimate"] is None


def test_all_and_retained_comparison_and_unequal_weighting(endpoint):
    data = endpoint()
    a = layout()
    a["wells"][5] = named(5, "standard", "1.0")
    a["wells"][11] = named(11, "standard", "4")
    view = {**runs.initial_view(), "assay": a}
    result = data.page(view)["plate"]["assay"]
    assert result["fit"] is None and "overflow" in result["problem"]
    a["wells"][11]["omit"] = True
    retained = data.page(view)["plate"]["assay"]
    assert retained["all"]["problem"] == result["problem"]
    assert retained["alternate"]["slope"] == pytest.approx(8.75)
    assert retained["fit"]["slope"] != retained["alternate"]["slope"]
    a["weighting"] = "level"
    assert data.page(view)["plate"]["assay"]["fit"] == retained["alternate"]
    a["wells"][10] = named(10, "blank")
    assert "blank" in data.page(view)["plate"]["assay"]["problem"]
    a["background"] = "none"
    assert data.page(view)["plate"]["assay"]["fit"] is not None
    a["wells"][4]["omit"] = True
    assert "three" in data.page(view)["plate"]["assay"]["problem"]


@pytest.mark.parametrize(
    "field,value",
    [
        ("role", "well"),
        ("name", "=H1"),
        ("name", "a/b"),
        ("name", "name\n"),
        ("name", ""),
        ("index", False),
        ("index", 3),
        ("index", 384),
        ("omit", 0),
        ("extra", 0),
        ("level", True),
        ("level", "nan"),
        ("level", "1e-19"),
        ("level", "0"),
        ("level", "1e99999"),
        ("level", "2.0000000000000000001"),
    ],
)
def test_rejects_ambiguous_or_unsafe_assay_entries(endpoint, field, value):
    a = layout()
    a["wells"][2][field] = value
    with pytest.raises(ValueError):
        endpoint().page({**runs.initial_view(), "assay": a})


def test_nonmonotone_and_duplicate_standard_values(endpoint):
    data = endpoint()
    a = layout()
    a["wells"][3]["level"] = "4"
    view = {**runs.initial_view(), "assay": a}
    assert "increase" in data.page(view)["plate"]["assay"]["problem"]
    a["wells"][3]["level"] = "1.0"
    assert "three" in data.page(view)["plate"]["assay"]["problem"]
    with pytest.raises(ValueError):
        runs.validate_view(view, [2] * 96, "gen5-kinetic/1")
    with pytest.raises(ValueError):
        runs.validate_view(view, [0] * 96, "other")


def test_replay_original_scope_and_relink(tmp_path, endpoint):
    study = ResearchProject.create(tmp_path / "Test.loci-study", "Test")
    data = endpoint()
    view = {
        **runs.initial_view(),
        "assay": layout(),
        "reference_group": "2",
        "groups": {"1": {"wells": [6], "omit": []}, "2": {"wells": [7], "omit": []}},
    }
    saved = runs.keep(study, data, view)
    pin = {k: saved[k] for k in ("sha256", "revision", "view_sha256")}
    verified, selection = agent_instrument.verified(study, pin)
    for safe in [
        observations(verified, selection, offset=0, limit=2),
        plate_comparison(verified, selection),
        agent_instrument.selection_scope(study, pin),
    ]:
        for term in ("Code 001", "assay", "ng/mL", "intercept", "specimens"):
            assert term not in json.dumps(safe)
    archive = tmp_path / "First.zip"
    receipt = instrument_export.export(study, data.sha256, 1, str(archive))
    with ZipFile(archive) as z:
        manifest = json.loads(z.read("manifest.json"))
        assert manifest["view"] == view and "Local.csv" not in str(manifest)
        assert "Code 001" not in z.read("measurements.csv").decode()
        assert "Code 001" in z.read("specimens.csv").decode()
        assert json.loads(z.read("assay.json")) == data.page(view)["plate"]["assay"]
        rows = list(csv.DictReader(io.StringIO(z.read("assay.csv").decode())))
        assert rows[9]["estimate"] == "" and rows[9]["status"] == "above range"
        assert len(ElementTree.fromstring(z.read("calibration.svg")).findall(".//{*}circle")) == 6
    new = deepcopy(view)
    new["assay"]["wells"][4]["omit"] = True
    runs.save_view(study, data.sha256, 1, new)
    with pytest.raises(ValueError):
        agent_instrument.verified(study, pin)
    earlier = instrument_export.verify(
        study, data.sha256, 2, str(archive), expected_archive=receipt["archive_sha256"]
    )
    assert not earlier["matches_saved_view"] and earlier["view"] == view
    unfit = instrument_export.export(study, data.sha256, 2, str(tmp_path / "NoFit.zip"))
    assert "calibration.svg" not in unfit["files"] and "three" in unfit["figure_omitted"]
    assert instrument_export.verify(study, data.sha256, 2, str(tmp_path / "NoFit.zip"))[
        "matches_saved_view"
    ]
    export_project(study, tmp_path / "portable.zip")
    clone = import_project(tmp_path / "portable.zip", tmp_path / "Clone.loci-study")
    assert not runs.catalog(clone)[0]["linked"]
    runs.relink(clone, data.sha256, 2, [str(tmp_path / "Local.csv")])
    reopened, restored = runs.load(clone, data.sha256, 3)
    assert restored == new and reopened.page(restored) == data.page(new)


def test_cli_signal_boundary_and_clear(tmp_path, capsys):
    source = tmp_path / "spark.csv"
    source.write_bytes(
        _build_spark(
            actions=[("Absorbance", "BLK_ABS"), ("Fluorescence Top Reading", "Private label")],
            blocks=[_abs_block(), _fluor_block(name="Private label", gain="70")],
        )
    )
    study = ResearchProject.create(tmp_path / "Local.loci-study", "Test")
    file = tmp_path / "layout.csv"
    file.write_text("well,role,name,level,omit\nA3,standard,Cal,3,0\nA1,specimen,001,,0\n")

    def call(*args, invalid=False):
        assert main(["--json", "instrument", *args]) == int(invalid)
        response = capsys.readouterr()
        return json.loads(response.err if invalid else response.out)

    root = ["--project", str(study.root)]
    info = call("add", str(source), *root, "--signal", "2", "--assay", str(file), "--unit", "nM")[
        "runs"
    ][0]
    args = [*root, "--run", info["sha256"], "--revision", "1"]
    first = call("read", *args)
    assert first["plate"]["assay"]["rows"][0]["name"] == "001"
    assert first["view"]["assay"]["unit"] == "nM"
    call("read", *args, "--signal", "1", invalid=True)
    assert main(["--plain", "instrument", "read", *args]) == 0
    assert "Assigned wells" in capsys.readouterr().out
    file.write_text("well,role,name,level,omit\nA1,blank,Code,,0\na1,specimen,Code,,0\n")
    call("pin", *args, "--assay", str(file), invalid=True)
    call("pin", *args, "--clear-assay", "--signal", "1")
    assert "assay" not in call("list", *root)["runs"][0]["view"]


def test_decimal_range_endpoints_use_printed_measurements_and_zero_exponents(endpoint):
    data = endpoint(
        (
            "0e999999999999999999",
            "0",
            "0.1",
            "0.2",
            "0.3",
            "0.15",
            "0.1",
            "0.3",
            "0.0999999",
            "0.300001",
            "",
            "Overflow",
        )
    )
    assay = data.page({**runs.initial_view(), "assay": layout()})["plate"]["assay"]
    assert assay["fit"]["rmse"] == 0 and assay["fit"]["intercept"] == 0
    assert [r["estimate"] for r in assay["rows"][6:10]] == [1, 3, None, None]


def test_full_grid_max_codes_levels_and_groups_fit_existing_record_and_manifest_budgets(tmp_path):
    path = tmp_path / "Large.csv"
    path.write_bytes(_build_v2(nrows=16, ncols=24))
    data = runs.inspect([str(path)])
    study = ResearchProject.create(tmp_path / "Large.loci-study", "Large")
    config = layout()
    config["wells"] = [
        named(i, "standard", str(1 + i % 3) + "." + "0" * 22, "x" * 28, omit=i % 2 == 0)
        for i in range(384)
    ]
    view = {
        **runs.initial_view(),
        "assay": config,
        "groups": {"1": {"wells": list(range(384)), "omit": list(range(383))}},
    }
    runs.keep(study, data, view)
    archive = tmp_path / "Large.zip"
    instrument_export.export(study, data.sha256, 1, str(archive))
    assert instrument_export.verify(study, data.sha256, 1, str(archive))["matches_saved_view"]
