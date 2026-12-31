"""Study-level contracts for external instrument exports. No image source is needed."""

import json
from pathlib import Path
from zipfile import ZipFile

import pytest

from loci_engine import instrument_runs as runs
from loci_engine.research_interchange import export_project, import_project
from loci_engine.research_project import ResearchProject
from loci_engine.research_session import clone_study

REPORT = (
    "Date\tSample Name\tNucleic Acid(ng/uL)\tA260/A280\tA260/A230\tA260\tA280\t"
    "Nucleic Acid Factor\tBaseline Correction (nm)\tBaseline Absorbance\n"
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


@pytest.fixture
def pair(tmp_path):
    summary = tmp_path / "Private summary.tsv"
    spectra = tmp_path / "Trace.tsv"
    summary.write_bytes((REPORT + ROW2 + ROW1).encode("utf-16"))
    spectra.write_bytes((TRACE1 + "\n" + TRACE2).encode())
    return [str(summary), str(spectra)]


@pytest.fixture
def study(tmp_path):
    return ResearchProject.create(tmp_path / "Instrument.loci-study", "Plate and trace")


def test_join_uses_sample_and_time_not_position_or_sample_alone(pair):
    run = runs.inspect(pair)
    assert runs.inspect(pair[::-1]).sha256 == run.sha256
    page = run.page(VIEW)
    assert str(Path(pair[0]).parent) not in json.dumps(page, allow_nan=False)
    assert page["readings"][0]["summary_row"] == 3
    assert page["readings"][0]["reported_overview"] is None
    assert runs.inspect(pair[:1]).page()["readings"][0]["reported_overview"] == {
        "Nucleic Acid(ng/uL)": "0",
        "A260/A280": None,
        "A260/A230": "0",
    }
    assert page["readings"][1]["summary_row"] == 2
    selected = page["current"]
    assert selected["reported"][1] == {
        "role": "summary",
        "row": 3,
        "column": 4,
        "name": "A260/A280",
        "value": "2.673",
    }
    assert selected["points"][1:4] == [[259.5, -0.038, 6], [260, 0.052, 7], [261.25, None, 8]]
    assert selected["points"][-1][1] == 0
    assert selected["calculated"][0] == {
        "label": "A260/A280",
        "state": "calculated",
        "value": 0.052 / 0.019,
        "rows": [7, 9],
    }
    assert selected["calculated"][1]["value"] == pytest.approx(0.052 / 5.358)
    second = page["comparison"]
    assert second["calculated"][0]["state"] == "zero-denominator"
    assert second["calculated"][0]["value"] is None
    assert second["calculated"][1]["value"] == 0
    assert second["reported"][0]["value"] == "0"
    assert second["reported"][1]["value"] is None


@pytest.mark.parametrize(
    ("value", "state"),
    [
        ("", "missing"),
        ("-2", "negative-denominator"),
        ("0", "zero-denominator"),
    ],
)
def test_absent_grid_point_and_no_invented_value(tmp_path, value, state):
    f = tmp_path / "export.txt"
    f.write_text("One\n12:00\n" + SPECTRUM + f"231\t3\n260\t0.01\n280\t{value}\n")
    detail = runs.inspect([str(f)]).page()["current"]
    assert [r["state"] for r in detail["calculated"]] == [state, "absent-wavelength"]
    assert all(r["value"] is None for r in detail["calculated"])


def test_summary_and_spectrum_can_stand_alone(pair):
    report = runs.inspect(pair[:1])
    assert report.page()["current"]["points"] == report.page()["current"]["calculated"] == []
    with pytest.raises(ValueError):
        report.page({**VIEW, "cursor": 0})
    detail = runs.inspect(pair[1:]).page()["current"]
    assert detail["summary_row"] is None
    assert detail["reported"][0]["row"] == 4


@pytest.mark.parametrize(
    "rows",
    [
        ROW1 + ROW1,
        ROW2 + ROW2,
        ROW2,
        ROW1.replace("2.673", "2.670") + ROW2,
        ROW1.replace("12:31:04", "12:31") + ROW2,
        ROW1.replace("Same", "same") + ROW2,
    ],
)
def test_decline_ambiguous_or_conflicting_reports(rows, pair):
    Path(pair[0]).write_text(REPORT + rows)
    assert len(runs.inspect(pair[:1]).readings) == len(rows.splitlines())
    with pytest.raises(ValueError, match="separately"):
        runs.inspect(pair)


@pytest.mark.parametrize("when", ["unknown", "12:31", "12:31 PM", "25:63:56", "13:00:01 AM"])
def test_identically_imprecise_or_invalid_times_do_not_justify_pairing(pair, when):
    Path(pair[0]).write_text(REPORT + ROW1.replace("12:31:04", when))
    Path(pair[1]).write_text(TRACE1.replace("12:31:04", when))
    assert runs.inspect(pair[:1]).readings[0].label()["timestamp"] == when
    assert runs.inspect(pair[1:]).readings[0].label()["timestamp"] == when
    with pytest.raises(ValueError, match="seconds"):
        runs.inspect(pair)


def test_study_can_clone_reopen_relocate_and_refuse_drift(study, pair, tmp_path):
    data = runs.inspect(pair)
    first = runs.keep(study, data, VIEW)
    assert first["revision"] == 1
    assert first["file_labels"] == {"summary": "Private summary.tsv", "spectra": "Trace.tsv"}
    assert runs.keep(study, data, runs.initial_view()) == first
    assert study.summary()["counts"]["sources"] == 0
    assert study.summary()["counts"]["instrument_runs"] == 1
    clone = clone_study(study, tmp_path / "Saved.loci-study")
    reopened = ResearchProject(clone.root)
    assert runs.catalog(reopened) == [first]
    run = data.sha256
    assert runs.load(reopened, run, 1)[1] == VIEW
    assert str(tmp_path) not in json.dumps(first)
    renamed = Path(pair[1]).rename(tmp_path / "renamed.tsv")
    assert runs.catalog(ResearchProject(study.root)) == [first]
    with pytest.raises(ValueError, match="relink"):
        runs.load(reopened, run, 1, cached=data)
    other = tmp_path / "changed.tsv"
    other.write_bytes(renamed.read_bytes().replace(b"0.038", b"0.018"))
    with pytest.raises(ValueError, match="changed"):
        runs.relink(reopened, run, 1, [pair[0], str(other)])
    assert runs.catalog(reopened) == [first]
    relinked = runs.relink(reopened, run, 1, [str(renamed), pair[0]])
    assert relinked["revision"] == 2 and relinked["view"] == VIEW
    assert relinked["view_sha256"] == first["view_sha256"]
    with pytest.raises(ValueError, match="changed"):
        runs.save_view(reopened, run, 1, runs.initial_view())
    second = runs.save_view(reopened, run, 2, runs.initial_view())
    assert second["revision"] == 3 and second["sha256"] == first["sha256"]
    assert second["view_sha256"] != first["view_sha256"]
    assert runs.catalog(study) == [first]
    loaded = runs.load(reopened, run, 3)[0]
    renamed.write_bytes(other.read_bytes())
    with pytest.raises(ValueError, match="changed"):
        runs.save_view(reopened, run, 3, VIEW, cached=loaded)
    assert runs.catalog(reopened) == [second]


def test_portable_interchange_discards_private_paths_and_requires_relink(study, pair, tmp_path):
    data = runs.inspect(pair)
    receipt = runs.keep(study, data, VIEW)
    archive = tmp_path / "share.zip"
    export_project(study, archive)
    with ZipFile(archive) as z:
        for entry in z.namelist():
            raw = z.read(entry)
            for sensitive in [str(tmp_path), "Private summary", "12:31:04", "Same"]:
                assert sensitive.encode() not in raw
    restored = import_project(archive, tmp_path / "Returned.loci-study")
    assert runs.catalog(restored) == [{**receipt, "linked": False, "file_labels": {}}]
    export_project(restored, tmp_path / "Unlinked.zip")
    with pytest.raises(ValueError, match="relink"):
        runs.load(restored, data.sha256, 1)
    runs.relink(restored, data.sha256, 1, pair)
    restored_data, view = runs.load(restored, data.sha256, 2)
    assert restored_data.page(view) == data.page(VIEW)


@pytest.mark.parametrize("when", [1, 2])
def test_cannot_publish_portable_archive_after_signal_drift(
    study, pair, tmp_path, monkeypatch, when
):
    from loci_engine import research_interchange as interchange

    runs.keep(study, runs.inspect(pair), VIEW)
    original = interchange._verify_portable_sources
    checks = 0

    def change(project, snapshot):
        nonlocal checks
        checks += 1
        if when == checks:
            path = Path(pair[1])
            path.write_bytes(path.read_bytes().replace(b"0.038", b"0.039"))
        return original(project, snapshot)

    monkeypatch.setattr(interchange, "_verify_portable_sources", change)
    archive = tmp_path / "Stale.zip"
    with pytest.raises(ValueError, match="changed"):
        export_project(study, archive)
    assert checks == when and not archive.exists()


def test_changed_during_adoption_duplicate_role_or_symlink_never_publish(study, pair, tmp_path):
    with pytest.raises(ValueError, match="at most one"):
        runs.inspect([pair[0], pair[0]])
    link = tmp_path / "indirect"
    try:
        link.symlink_to(pair[0])
    except OSError:
        pass
    else:
        with pytest.raises(ValueError):
            runs.inspect([str(link)])
    data = runs.inspect(pair)
    Path(pair[1]).write_text("replaced")
    with pytest.raises(ValueError, match="changed"):
        runs.keep(study, data, VIEW)
    assert not runs.catalog(study)


@pytest.mark.parametrize(
    "change",
    [
        {"cursor": 6},
        {"cursor": True},
        {"compare": 0},
        {"reading": 2},
        {"reading": -1},
        {"window": [-1, 2]},
        {"window": [3, 3]},
        {"window": [2, 6]},
        {"path": "/unexpected"},
    ],
)
def test_bounded_saved_selection(change, study, pair):
    with pytest.raises(ValueError):
        runs.keep(study, runs.inspect(pair), {**VIEW, **change})
    assert not runs.catalog(study)


def test_reject_changed_view_on_open(study, pair):
    runs.keep(study, runs.inspect(pair), VIEW)
    with study.connection() as db:
        row = json.loads(
            db.execute("SELECT record FROM documents WHERE kind='instrument_run'").fetchone()[0]
        )
        row["data"]["view"]["cursor"] = 1
        db.execute("UPDATE documents SET record=? WHERE kind='instrument_run'", (json.dumps(row),))
    with pytest.raises(ValueError, match="changed"):
        ResearchProject(study.root)


def test_worker_keeps_paths_private_and_rechecks_bytes_on_cached_queries(study, pair, monkeypatch):
    from loci_engine.research_rpc import dispatch_research as rpc

    preview = rpc("research_instrument_preview", dict(paths=pair, expected=None, view=None))
    base = dict(project=str(study.root), project_id=study.meta["project_id"])
    run = preview["sha256"]
    assert rpc("research_instrument_list", base) == {"runs": []}
    chosen = rpc("research_instrument_preview", dict(paths=pair, expected=run, view=VIEW))
    assert chosen["readings"] is None and chosen["comparison"]["sample"] == "Same"
    assert chosen["file_labels"] == {"summary": "Private summary.tsv", "spectra": "Trace.tsv"}
    for bad in [dict(project_id="b" * 32), dict(sha256="a" * 64), dict(unknown=True)]:
        with pytest.raises(ValueError):
            rpc(
                "research_instrument_add",
                {**base, "paths": pair, "view": VIEW, "sha256": run, **bad},
            )
    assert not runs.catalog(study)
    added = rpc("research_instrument_add", dict(base, paths=pair, view=VIEW, sha256=run))
    assert rpc("research_instrument_list", base) == {"runs": [added]}
    args = dict(base, sha256=run, revision=1, view=None)
    repeated = rpc("research_instrument_read", args)
    assert repeated["current"] == preview["current"]
    assert repeated["comparison"]["summary_row"] == 2
    with monkeypatch.context() as m:
        m.setattr(runs.reader, "parse_nanodrop", lambda _: pytest.fail("unneeded parse"))
        thin = rpc("research_instrument_read", dict(args, view=runs.initial_view()))
        assert thin["readings"] is None and thin["current"] == preview["current"]
        pinned = rpc("research_instrument_pin", dict(args, view=runs.initial_view()))
        assert pinned["view_sha256"] == preview["view_sha256"]
    assert str(study.root.parent) not in json.dumps([preview, repeated, pinned, thin])
    with pytest.raises(ValueError):
        rpc("research_instrument_read", args)
    with pytest.raises(ValueError):
        rpc("research_instrument_read", dict(args, revision=2, paths=pair))
    original = Path(pair[1]).read_bytes()
    Path(pair[1]).write_bytes(original.replace(b"0.038", b"0.018"))
    with pytest.raises(ValueError, match="changed"):
        rpc("research_instrument_read", dict(args, revision=2))
    Path(pair[1]).write_bytes(original)
    moved = str(Path(pair[1]).rename(study.root.parent / "elsewhere.tsv"))
    reply = rpc(
        "research_instrument_relink", dict(base, sha256=run, revision=2, paths=[moved, pair[0]])
    )
    assert reply["revision"] == 3
    assert rpc("research_instrument_read", dict(args, revision=3)) == {
        **preview,
        "file_labels": {"summary": "Private summary.tsv", "spectra": "elsewhere.tsv"},
    }


def test_cli_reads_and_pins_one_exact_position(study, pair, capsys):
    from loci_engine.cli import main

    def call(*args, invalid=False):
        assert main(["--json", "instrument", *args]) == int(invalid)
        response = capsys.readouterr()
        return json.loads(response.err if invalid else response.out)

    project = ["--project", str(study.root)]
    preview = call("inspect", *pair, "--at", "260")
    assert preview["current"]["points"] == [[260, 0.052, 7]]
    assert call("list", *project)["runs"] == []
    assert "error" in call("inspect", *pair, "--at", "259", invalid=True)
    run = preview["sha256"]
    receipt = call("add", *project, *pair, "--expect", run)["runs"][0]
    assert call("add", *project, *pair, "--reading", "1")["runs"] == [receipt]
    for field, value in (("--at", "260"), ("--reading", "2"), ("--compare", "2")):
        conflict = call("add", *project, *pair, field, value, invalid=True)
        assert "pin --revision" in str(conflict)
        assert call("list", *project)["runs"] == [receipt]
    assert receipt["sha256"] == run
    query = [*project, "--run", run]
    changed = call(
        "pin", *query, "--revision", "1", "--reading", "2", "--compare", "1", "--at", "280"
    )
    assert changed["runs"][0]["view"]["cursor"] == 2
    picked = call("read", *query)
    assert picked["view"]["reading"] == 1
    assert picked["current"]["summary_row"] == 2
    assert picked["comparison"]["points"][1][1] == -0.038
    assert "error" in call("pin", *query, "--revision", "1", "--at", "260", invalid=True)
    assert "error" in call("read", *query, "--reading", "0", invalid=True)
    assert "error" in call("read", *query, "--reading", "-1", invalid=True)
    updated = call("relink", *query, "--revision", "2", *pair)
    assert updated["runs"][0]["view"] == picked["view"]
    assert main(["--plain", "instrument", "inspect", *pair, "--at", "260"]) == 0
    output = capsys.readouterr().out
    assert "A260/A280" in output and "0.052" in output and "2.673" in output
    assert output.count("2.673") == 1


@pytest.mark.parametrize("both", [True, False])
def test_relabelled_run_never_leaks_its_locators_as_sample_data(study, pair, both):
    runs.keep(study, runs.inspect(pair), VIEW)
    with study.connection() as db:
        db.execute("UPDATE documents SET kind='sample' WHERE kind='instrument_run'")
        if both:
            db.execute("UPDATE documents SET record=json_set(record,'$.kind','sample')")
    for read in (lambda: study.documents("sample"), lambda: study.documents_by_kinds(["sample"])):
        with pytest.raises(ValueError, match="index|private") as error:
            read()
        assert "Private summary" not in str(error.value)


def test_storage_counts_linked_measurements_without_probing_external_files(study, pair):
    from loci_engine.study_storage import inventory

    runs.keep(study, runs.inspect(pair), VIEW)
    size = sum(Path(p).stat().st_size for p in pair)
    for p in pair:
        Path(p).unlink()
    report = inventory(study.root)
    linked = report["linked_inputs"]
    assert linked["known_bytes"] == size and linked["registrations"] == 2
    assert {r["role"] for r in linked["largest"]} == {"spectra", "summary"}
    assert "Private summary" not in json.dumps(report)


def test_unsupported_decimal_wavelength_cannot_become_nominal_or_requested(pair, capsys):
    from loci_engine.cli import main

    assert main(["--json", "instrument", "inspect", *pair, "--at", "260.00000000000001"]) == 1
    assert "precision" in capsys.readouterr().err
    Path(pair[1]).write_text(TRACE1.replace("260.0", "260.00000000000001"))
    with pytest.raises(ValueError, match="precision"):
        runs.inspect(pair[1:])


def test_single_axis_cli_update_preserves_saved_comparison_and_zoom(study, pair, capsys):
    from loci_engine.cli import main

    run = runs.keep(study, runs.inspect(pair), VIEW)
    base = ["--json", "instrument", "pin", "--project", str(study.root), "--run", run["sha256"]]
    assert main([*base, "--revision", "1", "--at", "280"]) == 0
    assert json.loads(capsys.readouterr().out)["runs"][0]["view"] == {**VIEW, "cursor": 4}
    assert main([*base, "--revision", "2", "--at", "230", "--clear-compare"]) == 0
    assert json.loads(capsys.readouterr().out)["runs"][0]["view"] == {
        **VIEW,
        "cursor": 0,
        "window": None,
        "compare": None,
    }


def test_run_limit_does_not_block_updates_or_expose_an_oversized_record(study, pair, monkeypatch):
    monkeypatch.setattr(runs, "MAX_RUNS", 1)
    run = runs.keep(study, runs.inspect(pair), VIEW)
    with pytest.raises(ValueError, match="limit"):
        runs.keep(study, runs.inspect(pair[:1]), runs.initial_view())
    runs.save_view(study, run["sha256"], 1, runs.initial_view())
    with study.connection() as db:
        db.execute("UPDATE documents SET record=?", (" " * (runs.MAX_RECORD_BYTES + 1),))
    with pytest.raises(ValueError, match="limit"):
        runs.catalog(study)
