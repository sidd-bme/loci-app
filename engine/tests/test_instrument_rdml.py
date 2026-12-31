"""The original XML and any matching RDES remain separately attributable."""

import csv
import io
import json
from copy import deepcopy
from hashlib import sha256
from zipfile import ZipFile

import pytest

from loci_engine import agent_instrument as access
from loci_engine import instrument_export as exports
from loci_engine import instrument_runs as runs
from loci_engine.cli import main
from loci_engine.instrument_observations import observations
from loci_engine.research_interchange import export_project, import_project
from loci_engine.research_project import ResearchProject

XML = """<rdml version="1.3" xmlns="http://www.rdml.org">
<dye id="Blue"/><sample id="Private"><type>unkn</type></sample>
<target id="Gene"><type>toi</type><dyeId id="Blue"/>
<meltingTemperature>82</meltingTemperature></target>
<experiment id="One"><run id="Run"><pcrFormat><rows>8</rows><columns>12</columns>
<rowLabel>ABC</rowLabel><columnLabel>123</columnLabel></pcrFormat>
<react id="15"><sample id="Private"/><data><tar id="Gene"/><cq>21.750</cq>
<adp><cyc>4</cyc><fluor>2</fluor></adp><adp><cyc>8</cyc><fluor>3</fluor></adp>
<mdp><tmp>60.00</tmp><fluor>4</fluor></mdp><mdp><tmp>62</tmp><fluor>2</fluor></mdp></data></react>
<react id="12"><sample id="Private"/><data><tar id="Gene"/><cq>-1.0</cq><excl>Hidden</excl>
<adp><cyc>4</cyc><fluor>0</fluor></adp><adp><cyc>8</cyc><fluor>1.00</fluor></adp>
<mdp><tmp>60.00</tmp><fluor>6</fluor></mdp><mdp><tmp>62</tmp><fluor>5</fluor></mdp></data></react>
</run></experiment></rdml>"""
HEADER = "Well\tSample\tSample Type\tTarget\tTarget Type\tDye\t"
A = "A12\tPrivate\tunkn\tGene\ttoi\tBlue\t"
B = "B3\tPrivate\tunkn\tGene\ttoi\tBlue\t"
AMP = HEADER + "Cq\t4\t8\n" + B + "21.75\t2.0\t3\n" + A + "-1\t0\t1\n"
MELT = HEADER + "Tm\t60\t62\n" + A + "63.000\t6\t5\n" + B + "\t4\t2\n"
VIEW = dict(reading=0, compare=1, trace="amplification", cursor=0, window=None)


@pytest.fixture
def files(tmp_path):
    path = tmp_path / "one.rdml"
    with ZipFile(path, "w") as z:
        z.writestr("rdml_data.xml", XML)
    other = tmp_path / "other.tsv"
    other.write_text(AMP)
    return str(path), str(other)


@pytest.fixture
def study(tmp_path):
    return ResearchProject.create(tmp_path / "Study.loci-study", "Study")


def test_open_archived_run_and_compare_original_calls_without_borrowing_values(files):
    from pathlib import Path

    original, other = files
    source = runs.inspect([original])
    assert source.identity["axes"] == {"amplification": 2, "melting": 2}
    assert source.identity["xml_sha256"] == sha256(XML.encode()).hexdigest()
    assert source.identity["layout"] == [8, 12]
    assert source.page()["current"]["reaction"]["state"] == "unavailable"
    paired = runs.inspect(list(files))
    assert paired.sha256 == runs.inspect([other, original]).sha256 != source.sha256
    page = paired.page(VIEW)
    first = page["current"]["reaction"]
    assert first["react_id"] == 12 and first["data_index"] == 1 and first["excluded"]
    assert first["rdes"] == {
        "agreement": "different",
        "row": 3,
        "raw_call": "-1",
        "state": "failed",
    }
    assert page["comparison"]["reaction"]["rdes"]["agreement"] == "same"
    assert page["comparison"]["reaction"]["rdes"]["row"] == 2
    assert page["current"]["points"] == [[4, 0, 1], [8, 1, 2]]
    second = paired.page({**VIEW, "trace": "melting"})
    assert second["rdes"]["pairing"] is None
    assert "rdes" not in second["current"]["reaction"]
    assert second["current"]["reaction"]["state"] == "missing"
    Path(other).write_text(MELT)
    selected = runs.inspect(list(files)).page({**VIEW, "trace": "melting"})
    assert selected["current"]["reaction"]["raw_call"] == ""
    assert selected["current"]["reaction"]["rdes"]["agreement"] == "rdes_only"
    assert selected["comparison"]["reaction"]["rdes"]["agreement"] == "both_missing"


@pytest.mark.parametrize(
    ("old", "new"),
    [
        ("A12", "A11"),
        ("Private", "Another"),
        ("unkn", "std"),
        ("Gene", "X"),
        ("toi", "ref"),
        ("Blue", "Green"),
        ("4\t8", "4\t9"),
        ("0\t1\n", "0\t1.000000000000001\n"),
        ("0\t1\n", "0\t1.00000000000000001\n"),
        ("0\t1\n", "\t1\n"),
        (B + "21.75\t2.0\t3\n", ""),
    ],
)
def test_compare_only_when_all_records_and_printed_numbers_match(tmp_path, files, old, new):
    assert old in AMP
    (tmp_path / "other.tsv").write_text(AMP.replace(old, new))
    with pytest.raises(ValueError, match="separately"):
        runs.inspect(list(files))


@pytest.mark.parametrize(
    ("cq", "reference", "outcome"),
    [
        ("-1.0", "", "different"),
        (None, "-1", "different"),
        ("1", "", "rdml_only"),
        ("1.00000000000000001", "1", "different"),
        ("1.00", "1", "same"),
    ],
)
def test_compare_status_before_value(files, tmp_path, cq, reference, outcome):
    with ZipFile(files[0], "w") as z:
        z.writestr("rdml_data.xml", XML.replace("<cq>-1.0</cq>", f"<cq>{cq}</cq>" if cq else ""))
    (tmp_path / "other.tsv").write_text(AMP.replace("-1\t", reference + "\t"))
    result = runs.inspect(list(files)).page()["current"]["reaction"]["rdes"]
    assert result["agreement"] == outcome


def test_reject_unverifiable_records_and_mixed_files(files, study):
    with pytest.raises(ValueError):
        runs.inspect([files[0], files[0]])
    data = runs.inspect(list(files))
    runs.keep(study, data, VIEW)
    doc = runs._saved(study, data.sha256, 1)["data"]
    for patch in (
        {"axes": {}},
        {"axes": {"melting": 2}},
        {"layout": [8.0, 12]},
        {"layout": [16, 12]},
        {"layout": None},
        {"xml_sha256": "x"},
        {"members": {"amplification": data.identity["members"]["amplification"]}},
    ):
        identity = deepcopy(doc["identity"])
        identity.update(patch)
        # Even a freshly calculated outer hash cannot authorize an invalid structure.
        record = {**doc, "identity": identity, "private_files": None}
        record["sha256"] = runs._digest(identity)
        record["view_sha256"] = runs._digest({"run": record["sha256"], "view": VIEW})
        with pytest.raises(ValueError):
            runs.validate_record(record, record["sha256"][:32], portable=True)


def test_rdml_selection_retains_exclusions_without_sharing_other_calls(files, study):
    data = runs.inspect(list(files))
    selected = {**VIEW, "compare": None}
    saved = runs.keep(study, data, selected)
    pin = {k: saved[k] for k in ("revision", "sha256", "view_sha256")}
    original, view = access.verified(study, pin)
    result = observations(original, view, offset=0, limit=1)
    (item,) = result["series"]
    assert item["excluded"] and item["reported"][0]["excluded"]
    assert item["reported"][0]["status"] == "unavailable" and item["reported"][0]["values"] == []
    assert result["instrument"]["source_positions"]["point_index"] == "one-based-within-trace"
    (point,) = item["trace"]["points"]
    assert point["index"] == 0 and point["point_index"] == point["data_index"] == 1
    assert point["react_id"] == 12 and point["y"] == 0 and point["raw_x"] == "4"
    for text in ("Private", "Gene", "Blue", "Hidden", "B3", "21.75", "rdes", "failed", "other.tsv"):
        assert text not in json.dumps(result)
    runs.save_view(study, data.sha256, 1, {**selected, "trace": "melting"})
    with pytest.raises(ValueError):
        access.verified(study, pin)


def test_rdml_export_reopen_portable_relink_and_drift(files, study, tmp_path):
    data = runs.inspect(list(files))
    saved = runs.keep(study, data, VIEW)
    path = tmp_path / "paired.zip"
    receipt = exports.export(study, data.sha256, 1, str(path), expected_view=saved["view_sha256"])
    with ZipFile(path) as z:
        manifest = json.loads(z.read("manifest.json"))
        assert manifest["xml_sha256"] == data.identity["xml_sha256"]
        assert manifest["layout"] == [8, 12]
        points = list(csv.reader(io.StringIO(z.read("fluorescence.csv").decode())))
        assert points[1] == ["1", "A12", "4", "0", "measured", "12", "1", "1", "1"]
        calls = list(csv.reader(io.StringIO(z.read("calls.csv").decode())))
        assert calls[1] == [
            "1",
            "A12",
            "-1.0",
            "unavailable",
            "12",
            "1",
            "1",
            "-1",
            "failed",
            "3",
            "7",
            "different",
        ]
        assert calls[2][-5:] == ["21.75", "reported", "2", "7", "same"]
        assert b"A12 #1 excl." in z.read("figure.svg")
        for word in (b"Private", b"Gene", b"Blue", b"Hidden", b"other.tsv"):
            assert all(word not in z.read(p) for p in z.namelist() if not p.endswith(".png"))
    runs.save_view(study, data.sha256, 1, {**VIEW, "trace": "melting"})
    checked = exports.verify(
        study, data.sha256, 2, str(path), expected_archive=receipt["archive_sha256"]
    )
    assert (
        checked["view"] == VIEW and checked["receipt_matched"] and not checked["matches_saved_view"]
    )
    portable = tmp_path / "study.zip"
    export_project(study, portable)
    copy = import_project(portable, tmp_path / "copy.loci-study")
    assert not runs.catalog(copy)[0]["linked"]
    runs.relink(copy, data.sha256, 2, list(files)[::-1])
    fresh, view = runs.load(copy, data.sha256, 3)
    assert fresh.page(view) == data.page(view)
    (tmp_path / "other.tsv").write_text(AMP.replace("21.75", "21.76"))
    with pytest.raises(ValueError, match="changed"):
        runs.load(copy, data.sha256, 3, cached=fresh)


@pytest.mark.parametrize("compare", [False, True])
def test_plain_and_json_show_both_sources_for_selected_wells(files, capsys, compare):
    args = ["instrument", "inspect", *files, "--well", "A12", "--cycle", "8"]
    if compare:
        args.extend(["--compare-well", "B3"])
    assert main(["--plain", *args]) == 0
    plain = capsys.readouterr().out
    assert "EXCLUDED in RDML" in plain and "Calculation failed" in plain
    assert "Unavailable" in plain and "react 12, data 1" in plain and "line 3, column 7" in plain
    assert ("21.750" in plain) == compare and "Hidden" not in plain
    assert main(["--json", *args]) == 0
    result = json.loads(capsys.readouterr().out)
    assert result["current"]["points"] == [[8, 1, 2]]
    assert result["current"]["reaction"]["excluded"]
    assert all(
        "rdes" not in r["reaction"] and "excluded" not in r["reaction"] for r in result["readings"]
    )
