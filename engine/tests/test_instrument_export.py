"""Cold, portable and interrupted instrument comparisons."""

import csv
import hashlib
import io
import json
import xml.etree.ElementTree as ET
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

import pytest
from PIL import Image

from loci_engine import instrument_export as exchange
from loci_engine import instrument_runs as runs
from loci_engine.cli import main
from loci_engine.research_project import ResearchProject
from loci_engine.research_rpc import dispatch_research

VIEW = {"reading": 0, "compare": 1, "cursor": 2, "window": [1, 5]}
HEADER = "Wavelength (nm)\t10mm Absorbance\n"
NAME = "Private sample"
FIRST = f"{NAME}\n12:00:01\n{HEADER}//WLCalib: Shift\t0.04\n//QSpecEnd:\n"
TRACE = (
    FIRST + "230\t2\n249\t-0.08\n260\t0.052\n261\t\n280\t0.019\n282\t0.015\n340\t0\n\n"
    f"{NAME}\n12:00:04\n{HEADER}250\t0.15\n260.1\t0.06\n280\t0.01\n"
)


@pytest.fixture
def saved(tmp_path):
    source = tmp_path / "Confidential.tsv"
    source.write_bytes(TRACE.encode())
    destination = tmp_path / "comparison.zip"
    project = ResearchProject.create(tmp_path / "Test.loci-study", "Sensitive title")
    data = runs.inspect([str(source)])
    runs.keep(project, data, VIEW)
    return project, source, destination, data.sha256


def test_figures_and_exact_tables_replay_after_relink_and_new_pin(saved):
    project, source, dest, run = saved
    key = runs.catalog(project)[0]["view_sha256"]
    result = exchange.export(project, run, 1, str(dest), expected_view=key)
    assert result["archive_sha256"] == hashlib.sha256(dest.read_bytes()).hexdigest()
    other = dest.with_name("other.zip")
    exchange.export(project, run, 1, str(other))
    assert dest.read_bytes() == other.read_bytes()
    with ZipFile(dest) as z:
        assert set(z.namelist()) == {
            "manifest.json",
            "measurements.csv",
            "calculated.csv",
            "trace_difference.csv",
            "figure.png",
            "figure.svg",
        }
        for private in (NAME, source.name, "Sensitive title", "12:00", str(source.parent)):
            assert private.encode() not in dest.read_bytes()
        manifest = json.loads(z.read("manifest.json"))
        assert manifest["view_sha256"] == key
        assert (
            manifest["members"]["spectra"]["sha256"]
            == hashlib.sha256(source.read_bytes()).hexdigest()
        )
        assert manifest["observations"][0]["wavelength_calibration"] == [
            {"line": 4, "field": "Shift", "value": "0.04"}
        ]
        assert manifest["figure"]["visible_measured_counts"] == [4, 3]
        assert manifest["figure"]["x"]["limits"] == [249, 282]
        for name, ref in manifest["files"].items():
            assert ref == {
                "bytes": len(z.read(name)),
                "sha256": hashlib.sha256(z.read(name)).hexdigest(),
            }
        obs = list(csv.DictReader(io.StringIO(z.read("measurements.csv").decode())))
        assert len(obs) == 10
        assert [r["source_line"] for r in obs if r["at_cursor"] == "true"] == ["8"]
        assert obs[3]["status"] == "missing" and obs[0]["in_view"] == "false"
        svg = ET.fromstring(z.read("figure.svg"))
        lines = svg.findall("{*}polyline")
        # Exactly two black two-point segments in the view, separated by a missing value.
        traces = [
            e for e in lines if e.get("stroke-width") == "1.7" and e.get("stroke") == "#202425"
        ]
        assert len(traces) == 3  # legend and two segments
        assert all(len(line.get("points").split()) == 2 for line in traces)
        assert any(n.get("stroke-dasharray") for n in lines)
        assert len(svg.findall("{*}circle")) == 1  # no snapping on the other grid
        with Image.open(io.BytesIO(z.read("figure.png"))) as image:
            assert image.size == (2160, 1350)
            assert image.info["dpi"][0] == pytest.approx(300, abs=0.01)
            image.verify()

    moved = source.rename(source.with_name("moved.tsv"))
    runs.relink(project, run, 1, [str(moved)])
    runs.save_view(project, run, 2, runs.initial_view())
    new = ResearchProject(project.root)
    verified = exchange.verify(new, run, 3, str(dest))
    assert verified["receipt_matched"] is False
    assert exchange.verify(new, run, 3, str(dest), expected_archive=result["archive_sha256"])[
        "receipt_matched"
    ]
    with pytest.raises(ValueError, match="receipt"):
        exchange.verify(new, run, 3, str(dest), expected_archive="a" * 64)
    assert verified["matches_saved_view"] is False
    assert verified["view"] == VIEW and verified["revision"] == 1
    assert runs.catalog(new)[0]["view"] == runs.initial_view()
    moved.write_bytes(TRACE.replace("0.052", "0.051").encode())
    with pytest.raises(ValueError, match="changed"):
        exchange.verify(new, run, 3, str(dest))


def test_summary_only_hides_free_text_and_names(tmp_path):
    source = tmp_path / "private.tsv"
    header = [
        "Date",
        "Sample Name",
        "Nucleic Acid(ng/uL)",
        "A260/A280",
        "A260/A230",
        "A260",
        "A280",
        "Nucleic Acid Factor",
        "Baseline Correction (nm)",
        "Baseline Absorbance",
        "Corrected (ng/uL)",
        "Corrected %CV",
    ] + [f"Impurity {i}{suffix}" for i in (1, 2, 3) for suffix in ("", " A260", " %CV", " mM")]
    row = [
        "12:31:29",
        NAME,
        "2.54",
        "2.673",
        "",
        "0.052",
        "0.019",
        "50.0",
        "340",
        "0",
        "2",
        "0.3",
        "/private/path",
        "1",
        "0.2",
        "0.03",
    ] + [""] * 8
    source.write_text("\t".join(header) + "\n" + "\t".join(row) + "\n")
    project = ResearchProject.create(tmp_path / "Summary.loci-study", "Test")
    data = runs.inspect([str(source)])
    runs.keep(project, data, runs.initial_view())
    dest = tmp_path / "summary.zip"
    result = exchange.export(project, data.sha256, 1, str(dest))
    assert result["figure_omitted"].startswith("Summary only")
    assert b"/private/path" not in dest.read_bytes()
    with ZipFile(dest) as z:
        assert set(z.namelist()) == {"reported.csv", "manifest.json"}
        assert b"text-withheld" in z.read("reported.csv")
        assert b"2.673" in z.read("reported.csv")


@pytest.mark.parametrize("mutation", ["source", "revision", "destination"])
def test_change_at_publication_never_overwrites_or_leaves_scratch(saved, monkeypatch, mutation):
    project, source, dest, run = saved
    publish = exchange.publish_bytes

    def interrupt(*args, **kwargs):
        if mutation == "source":
            source.write_text(TRACE.replace("0.052", "0.055"))
        elif mutation == "revision":
            runs.save_view(project, run, 1, runs.initial_view())
        else:
            dest.write_bytes(b"preserve")
        return publish(*args, **kwargs)

    monkeypatch.setattr(exchange, "publish_bytes", interrupt)
    with pytest.raises((ValueError, FileExistsError)):
        exchange.export(project, run, 1, str(dest))
    assert not list(dest.parent.glob(".loci-json-*"))
    assert dest.read_bytes() == b"preserve" if mutation == "destination" else not dest.exists()


def test_replay_refuses_noncanonical_changed_and_untrusted_content(saved):
    project, _, dest, run = saved
    exchange.export(project, run, 1, str(dest))
    with ZipFile(dest) as z:
        doc = json.loads(z.read("manifest.json"))
    raw = dest.read_bytes()
    assert b"0.052" in raw
    for blob in (raw[:-1], raw + b"replaced", b"PK\x01\x02" * 120, raw.replace(b"0.052", b"0.059")):
        dest.write_bytes(blob)
        with pytest.raises(ValueError):
            exchange.verify(project, run, 1, str(dest))
    for manifest in (
        None,
        {"schema": "wrong"},
        {**doc, "revision": True},
        {**doc, "view": {**VIEW, "cursor": True}},
        {**doc, "view": runs.initial_view()},
    ):
        dest.write_bytes(exchange._zip({"manifest.json": json.dumps(manifest).encode()}))
        with pytest.raises(ValueError):
            exchange.verify(project, run, 1, str(dest))
    with ZipFile(dest, "w", compression=ZIP_DEFLATED) as z:
        z.writestr("manifest.json", json.dumps(doc))
    with pytest.raises(ValueError, match="intact"):
        exchange.verify(project, run, 1, str(dest))


def test_cli_and_worker_require_saved_revisions_and_same_project(saved, capsys):
    project, _, dest, run = saved
    args = ["--project", str(project.root), "--run", run, "--revision", "1"]
    assert main(["--json", "instrument", "export", *args, "--output", str(dest)]) == 0
    exported = json.loads(capsys.readouterr().out)
    assert main(["--json", "instrument", "verify", *args, "--input", str(dest)]) == 0
    verified = json.loads(capsys.readouterr().out)
    assert verified["archive_sha256"] == exported["archive_sha256"]
    assert verified["matches_saved_view"]
    assert main(["--plain", "instrument", "verify", *args, "--input", str(dest)]) == 0
    printed = capsys.readouterr().out
    assert "Declared archive revision 1" in printed and "matches saved revision 1" in printed
    assert exported["archive_sha256"] in printed
    assert (
        main(
            [
                "--plain",
                "instrument",
                "verify",
                *args,
                "--input",
                str(dest),
                "--expect-archive",
                exported["archive_sha256"],
            ]
        )
        == 0
    )
    assert "matches the supplied export receipt" in capsys.readouterr().out
    req = {
        "project": str(project.root),
        "project_id": project.meta["project_id"],
        "revision": 1,
        "sha256": run,
    }
    assert dispatch_research("research_instrument_verify", {**req, "source": str(dest)}) == verified
    out = str(dest.with_name("another.zip"))
    for fields in (
        {"project_id": "other"},
        {"revision": 2},
        {"view_sha256": "a" * 64},
        {"view_sha256": None},
        {"destination": str(project.root / "private.zip")},
        {"destination": str(dest)},
    ):
        with pytest.raises(ValueError):
            dispatch_research(
                "research_instrument_export",
                {**req, "view_sha256": verified["view_sha256"], "destination": out, **fields},
            )
    assert not Path(out).exists()
    response = dispatch_research(
        "research_instrument_export",
        {**req, "view_sha256": verified["view_sha256"], "destination": out},
    )
    assert response == exported and dest.read_bytes() == Path(out).read_bytes()


def test_create_publishes_only_verified_first_run(saved, monkeypatch):
    _, source, _, run = saved
    folder = source.parent / "First.loci-study"
    req = {
        "path": str(folder),
        "title": "First",
        "paths": [str(source)],
        "sha256": run,
        "view": VIEW,
    }
    with monkeypatch.context() as mp:

        def stale(*args):
            raise ValueError("changed")

        mp.setattr(runs, "keep", stale)
        with pytest.raises(ValueError, match="changed"):
            dispatch_research("research_instrument_create", req)
    assert not folder.exists() and not list(folder.parent.glob(".loci-instrument-*"))
    result = dispatch_research("research_instrument_create", req)
    project = ResearchProject(folder)
    assert result == {"project_id": project.meta["project_id"], "receipt": runs.catalog(project)[0]}
    with pytest.raises(ValueError):
        dispatch_research("research_instrument_create", req)


@pytest.mark.parametrize("row", ["260\t0", "260\t\n270\t", "250\t1e308\n260\t-1e308"])
def test_singleton_missing_and_extreme_values_keep_the_table(tmp_path, row):
    source = tmp_path / "rare.tsv"
    source.write_text(FIRST + row + "\n")
    project = ResearchProject.create(tmp_path / "a.loci-study", "Test")
    data = runs.inspect([str(source)])
    runs.keep(project, data, runs.initial_view())
    result = exchange.export(project, data.sha256, 1, str(tmp_path / "out.zip"))
    assert "measurements.csv" in result["files"]
    assert ("figure.png" in result["files"]) == (row == "260\t0")
