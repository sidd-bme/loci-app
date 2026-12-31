"""File identity, reaction alignment, saved selection and disclosure boundaries."""

import csv
import io
import json
from copy import deepcopy
from zipfile import ZipFile

import pytest

from loci_engine import agent_instrument as access
from loci_engine import instrument_export as exports
from loci_engine import instrument_runs as runs
from loci_engine.cli import main
from loci_engine.instrument_observations import observations
from loci_engine.research_interchange import export_project, import_project
from loci_engine.research_project import ResearchProject

HEADER = "Well\tSample\tSample Type\tTarget\tTarget Type\tDye\t"
AMP = HEADER + (
    "Cq\t3\t5\t8\t\n"
    "H4\t=Secret\tunkn\tGene A\ttoi\tDye A\t-1.0\t0\t\t32.70\n"
    "H6\tOther\tntc\tGene A\ttoi\tDye A\t\t0\t1.00\t2\n"
    "P24\tThird\tstd\tGene B\tref\tDye B\t78.918\t13854\t20216\t38213\n"
)
MELT = HEADER + (
    "Tm\t60.000\t60.35\t61.0\t63.50000000000000001\t81\n"
    "P24\tThird\tstd\tGene B\tref\tDye B\t79.115\t9999\t8123\t5112\t3841\t2100\n"
    "H6\tOther\tntc\tGene A\ttoi\tDye A\t\t31\t30\t23\t25\t0\n"
    "H4\t=Secret\tunkn\tGene A\ttoi\tDye A\t82.00;81.0\t100.10\t99.4\t\t10\t2.0\n"
)
VIEW = dict(trace="melting", reading=0, compare=1, cursor=3, window=[1, 4])


@pytest.fixture
def files(tmp_path):
    a, b = tmp_path / "private-a", tmp_path / "private-b"
    a.write_text(AMP)
    b.write_text(MELT)
    return [str(a), str(b)]


@pytest.fixture
def study(tmp_path):
    return ResearchProject.create(tmp_path / "Study.loci-study", "Study")


def test_pair_uses_all_six_fields_and_each_original_source_position(files):
    data = runs.inspect(files[::-1])
    assert data.sha256 == runs.inspect(files).sha256
    start = data.page()
    assert start["view"]["trace"] == "amplification"
    assert start["rdes"]["axes"] == {"amplification": 3, "melting": 5}
    assert start["current"]["reaction"]["state"] == "failed"
    assert start["current"]["points"] == [[3, 0, 8], [5, None, 9], [8, 32.7, 10]]
    page = data.page(VIEW, index=False)
    assert page["view_sha256"] != start["view_sha256"]
    assert page["current"]["reaction"]["row"] == 4
    assert page["current"]["well_id"] == "H4"
    assert page["comparison"]["well_id"] == "H6"
    assert page["readings"][0]["reaction"]["raw_call"] == "82.00;81.0"
    assert page["current"]["points"][-1] == [81.0, 2.0, 12]
    assert page["comparison"]["reaction"]["state"] == "missing"
    single = runs.inspect(files[1:]).page()
    assert single["view"]["trace"] == "melting" and not single["rdes"]["pairing"]
    assert single["current"]["well_id"] == "P24"
    with pytest.raises(ValueError):
        runs.inspect(files[:1]).page(VIEW)
    with pytest.raises(ValueError):
        runs.inspect([files[0], files[0]])


@pytest.mark.parametrize(
    ("old", "new"),
    [
        ("H4", "H2"),
        ("=Secret", "Changed"),
        ("unkn", "nrt"),
        ("Gene A", "Gene C"),
        ("toi", "ref"),
        ("Dye A", "Dye X"),
    ],
)
def test_pair_refuses_any_mismatch(files, tmp_path, old, new):
    other = tmp_path / "other"
    other.write_text(MELT.replace(old, new))
    with pytest.raises(ValueError, match="Open them separately"):
        runs.inspect([files[0], str(other)])


@pytest.mark.parametrize(
    "patch",
    [
        {"signal": 1},
        {"trace": "amplification"},
        {"trace": "summary"},
        {"trace": None},
        {"cursor": 5},
        {"window": [1, 5]},
        {"compare": 0},
        {"groups": {"1": {"wells": [0], "omit": []}}},
    ],
)
def test_invalid_view_cannot_be_saved(study, files, patch):
    data = runs.inspect(files)
    with pytest.raises(ValueError):
        runs.keep(study, data, {**VIEW, **patch})
    assert runs.catalog(study) == []


def test_saved_shapes_are_required_even_without_links(study, files):
    data = runs.inspect(files)
    runs.keep(study, data, VIEW)
    doc = runs._saved(study, data.sha256, 1)["data"]
    for axes in (
        None,
        {"melting": 5},
        {"melting": 5, "amplification": 2},
        {"melting": True, "amplification": 3},
        {"melting": 4097, "amplification": 3},
    ):
        record = deepcopy(doc)
        record["identity"]["axes"] = axes
        with pytest.raises(ValueError):
            runs.validate_record(record, data.sha256[:32])


def test_selection_only_access_paging_and_revocation(files, study):
    data = runs.inspect(files)
    saved = runs.keep(study, data, VIEW)
    pin = {k: saved[k] for k in ("sha256", "revision", "view_sha256")}
    assert access.selection_scope(study, pin) == dict(
        reading=0, compare=1, plate_size=None, trace="melting"
    )
    source, view = access.verified(study, pin)
    result = observations(source, view, offset=1, limit=2)
    assert result["selection"]["cursor"] == dict(
        index=3, x=63.5, unit="°C", raw_x="63.50000000000000001"
    )
    assert result["selection"]["zoom"]["raw_x"] == ["60.35", "81"]
    assert result["series"][0]["trace"]["points"][0]["raw_x"] == "60.35"
    assert result["paging"]["next_offset"] == 3
    assert result["instrument"]["trace"] == "melting"
    a, b = result["series"]
    assert a["reported"][0]["values"] == [82, 81] and b["reported"][0]["status"] == "missing"
    assert [p["raw"] for p in a["trace"]["points"]] == ["99.4", ""]
    assert a["trace"]["points"][1]["y"] is None
    assert [p["column"] for p in a["trace"]["points"]] == [9, 10]
    for term in (
        "Secret",
        "P24",
        "private",
        "Gene A",
        "Dye A",
        "amplification",
        "79.115",
        "32.70",
        "ntc",
    ):
        assert term not in json.dumps(result)
    amp = {**VIEW, "trace": "amplification", "window": None, "cursor": None}
    runs.save_view(study, data.sha256, 1, amp)
    with pytest.raises(ValueError):
        access.verified(study, pin)
    call = observations(data, amp, offset=0, limit=3)["series"][0]["reported"][0]
    assert call["status"] == "failed" and call["values"] == [] and call["raw"] == "-1.0"


def test_exact_export_replay_and_portable_relink(files, study, tmp_path):
    data = runs.inspect(files)
    first = runs.keep(study, data, VIEW)
    path = tmp_path / "out.zip"
    receipt = exports.export(study, data.sha256, 1, str(path), expected_view=first["view_sha256"])
    with ZipFile(path) as z:
        assert set(z.namelist()) == {
            "manifest.json",
            "calls.csv",
            "fluorescence.csv",
            "trace_difference.csv",
            "figure.svg",
            "figure.png",
        }
        contents = b"".join(z.read(p) for p in z.namelist() if not p.endswith(".png"))
        for word in (b"=Secret", b"private", b"Gene A", b"Dye", b"P24", b"32.70", b"79.115"):
            assert word not in contents
        points = list(csv.reader(io.StringIO(z.read("fluorescence.csv").decode())))
        assert len(points) == 11 and points[1] == [
            "1",
            "H4",
            "60.000",
            "100.10",
            "measured",
            "4",
            "8",
        ]
        assert points[3][3:] == ["", "missing", "4", "10"]
        assert b"82.00;81.0,reported,4,7" in z.read("calls.csv")
        assert b"H6,,missing" in z.read("calls.csv")
    saved = runs.save_view(study, data.sha256, 1, runs.initial_view(data.identity))
    replay = exports.verify(
        study, data.sha256, 2, str(path), expected_archive=receipt["archive_sha256"]
    )
    assert replay["receipt_matched"] and replay["view"] == VIEW and not replay["matches_saved_view"]
    portable = tmp_path / "portable.zip"
    export_project(study, portable)
    clone = import_project(portable, tmp_path / "Clone.loci-study")
    assert runs.catalog(clone) == [{**saved, "linked": False, "file_labels": {}}]
    runs.relink(clone, data.sha256, 2, files[::-1])
    restored, view = runs.load(clone, data.sha256, 3)
    assert restored.page(view) == data.page()
    # Even unselected traces participate in the full source identity.
    (tmp_path / "private-b").write_text(MELT.replace("9999", "7777"))
    with pytest.raises(ValueError, match="changed"):
        runs.load(study, data.sha256, 2, cached=data)


def test_cli_uses_exact_printed_positions_and_explicit_axes(files, capsys, study):
    def call(*args, invalid=False):
        assert main(["--json", "instrument", *args]) == int(invalid)
        response = capsys.readouterr()
        return json.loads(response.err if invalid else response.out)

    value = call(
        "inspect", *files, "--well", "h4", "--compare-well", "H6", "--temperature-c", "60.350"
    )
    assert value["current"]["points"] == [[60.35, 99.4, 9]]
    assert "79.115" not in json.dumps(value)
    for options in (
        ["--cycle", "4"],
        ["--well", "A3"],
        ["--seconds", "1"],
        ["--cycle", "3", "--trace", "melting"],
        ["--cycle", "3", "--temperature-c", "60"],
        ["--temperature-c", "60.35000000000000001"],
    ):
        call("inspect", *files, *options, invalid=True)
    root = ["--project", str(study.root)]
    saved = call("add", *root, *files, "--temperature-c", "81")["runs"][0]
    call("add", *root, *files, "--trace", "amplification", invalid=True)
    switched = call(
        "pin", *root, "--run", saved["sha256"], "--revision", "1", "--trace", "amplification"
    )["runs"][0]
    assert switched["view"]["cursor"] is None
    assert call("read", *root, "--run", saved["sha256"], "--cycle", "5")["current"]["points"] == [
        [5, None, 9]
    ]


def test_multiplex_requires_an_ordinal_for_ambiguous_well(files, tmp_path, capsys):
    (tmp_path / "private-a").write_text(
        AMP + "H4\t=Secret\tunkn\tGene B\tref\tDye B\t30\t1\t2\t3\n"
    )
    assert main(["--json", "instrument", "inspect", files[0], "--well", "H4"]) == 1
    assert "--reading" in capsys.readouterr().err
    assert main(["--json", "instrument", "inspect", files[0], "--reading", "4"]) == 0
    assert json.loads(capsys.readouterr().out)["current"]["reaction"]["target"] == "Gene B"
