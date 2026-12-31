"""Signed differences keep the reference, original decimals and missing rounds explicit."""

import csv
import io
import json
from zipfile import ZipFile

import pytest
from test_gen5_reader import _build_synthetic_gen5
from test_kaleido_reader import _build_v2

from loci_engine import instrument_export as exports
from loci_engine import instrument_runs as runs
from loci_engine.cli import main
from loci_engine.instrument_observations import observations, plate_comparison
from loci_engine.research_interchange import export_project, import_project
from loci_engine.research_project import ResearchProject

BASE = dict(
    runs.initial_view(),
    groups={
        "1": {"wells": [0, 1, 2], "omit": [2]},
        "2": {"wells": [3, 4], "omit": []},
    },
)
VIEW = dict(BASE, reference_group="2")


@pytest.fixture
def study(tmp_path):
    return ResearchProject.create(tmp_path / "Difference.loci-study", "Reference")


@pytest.fixture
def plate(tmp_path):
    p = tmp_path / "Plate.txt"
    rows = [
        ["0.135", "0.144", "0.143", "0.14", "0.14"],
        ["0.1", "0.30", "OVRFLW", "0.20", "0.2"],
        ["-2", "0.0", "2", "", "0"],
    ]
    p.write_bytes(
        _build_synthetic_gen5(
            frame_times=[0, 150, 450],
            reading_overrides={
                (r, f"A{c + 1}"): cell for r, line in enumerate(rows) for c, cell in enumerate(line)
            },
        )
    )
    return str(p)


def test_per_round_sign_change_decimal_zero_gaps_and_unshared_comparison(plate):
    data = runs.inspect([plate])
    old = data.page(BASE)["plate"]
    assert "difference" not in old
    result = data.page(VIEW, index=False)["plate"]
    assert result["grid"] is None and result["groups"] == old["groups"]
    assert result["difference"] == {"all": [1 / 1500, None, None], "kept": [-0.0005, 0, None]}
    result["difference"]["all"][0] = 999
    assert data.page(VIEW)["plate"]["difference"]["all"][0] == 1 / 1500
    reverse = dict(VIEW, reference_group="1")
    assert data.page(reverse)["plate"]["difference"] == {
        "all": [-1 / 1500, None, None],
        "kept": [0.0005, 0, None],
    }
    for view in (VIEW, reverse):
        assert observations(data, view, offset=0, limit=3) == observations(
            data, BASE, offset=0, limit=3
        )
    both = dict(VIEW, groups={**BASE["groups"], "2": {"wells": [3, 4], "omit": [3]}})
    assert data.page(both)["plate"]["difference"]["kept"][-1] == -1


def test_shared_round_preserves_missing_overflows_zeros_and_subtraction_order(plate):
    data = runs.inspect([plate])
    with pytest.raises(ValueError, match="two well groups"):
        plate_comparison(data, BASE)
    frame = plate_comparison(data, dict(VIEW, window=[1, 2]))
    assert frame["elapsed_s"] == 150 and frame["round"] == 2
    assert frame["difference"] == {"all": None, "kept": 0}
    first = frame["groups"]["1"]
    assert first["wells"][2]["status"] == "overflow" and first["wells"][2]["omitted"]
    assert first["all"]["mean"] is None and first["all"]["sample_sd"] is None
    assert first["kept"]["mean"] == 0.2
    both = dict(
        VIEW,
        cursor=2,
        reference_group="1",
        groups={**BASE["groups"], "2": {"wells": [3, 4], "omit": [3]}},
    )
    last = plate_comparison(data, both)
    assert last["difference"] == {"all": None, "kept": 1}
    second = last["groups"]["2"]
    assert second["wells"][0]["status"] == "missing"
    assert second["wells"][1]["value"] == second["kept"]["mean"] == 0
    assert second["kept"]["sample_sd"] is None
    assert last["group"] == "2" and last["reference_group"] == "1"
    assert last["elapsed_s"] == 450 and last["round"] == 3


def test_references_require_two_exact_plate_groups():
    one = {"1": BASE["groups"]["1"]}
    for item in [
        dict(VIEW, groups=one),
        dict(runs.initial_view(), reference_group="2"),
        *(dict(VIEW, reference_group=v) for v in [None, True, 2, "", "3", [], {}]),
    ]:
        with pytest.raises(ValueError):
            runs.validate_view(item, [3] * 96, "gen5-kinetic/1")
    with pytest.raises(ValueError):
        runs.validate_view(VIEW, [3] * 96, runs.spectra.READER)


def endpoint(tmp_path, values):
    p = tmp_path / "Endpoint.csv"
    p.write_bytes(_build_v2(cell_fn=lambda r, c: values[c] if not r and c < len(values) else "0"))
    return runs.inspect([str(p)])


def test_round_only_after_subtraction_and_no_spurious_kept(tmp_path, study):
    data = endpoint(
        tmp_path, ["10000000000000000", "10000000000000002", "10000000000000000", "0e99999999999"]
    )
    view = dict(VIEW, groups={"1": {"wells": [0, 1], "omit": []}, "2": {"wells": [2], "omit": []}})
    page = data.page(view)["plate"]
    assert page["groups"]["1"]["all"][0]["mean"] == page["groups"]["2"]["all"][0]["mean"]
    assert page["difference"] == {"all": [1]}
    assert plate_comparison(data, view)["difference"] == {"all": 1}
    runs.keep(study, data, view)
    p = tmp_path / "Endpoint.zip"
    exports.export(study, data.sha256, 1, str(p))
    assert exports.verify(study, data.sha256, 1, str(p))["matches_saved_view"]
    with ZipFile(p) as z:
        assert not any(name.endswith(".png") for name in z.namelist())
        assert z.read("difference.csv").splitlines()[1] == b",all,1,2,1.0"


@pytest.mark.parametrize(
    "tokens",
    [
        ["1.7e308", "-1.7e308"],
        ["2.22507385850720200001e-308", "2.22507385850720200002e-308"],
    ],
)
def test_unrepresentable_difference_preserves_the_last_view(tmp_path, study, tokens):
    data = endpoint(tmp_path, tokens)
    base = dict(BASE, groups={"1": {"wells": [0], "omit": []}, "2": {"wells": [1], "omit": []}})
    previous = runs.keep(study, data, base)
    with pytest.raises(ValueError, match="difference"):
        runs.save_view(study, data.sha256, 1, dict(base, reference_group="2"))
    assert runs.catalog(study) == [previous]


def test_export_relink_and_replay_previous_and_modified_views(plate, study, tmp_path):
    data = runs.inspect([plate])
    run = data.sha256
    first = runs.keep(study, data, BASE)
    old, new, broken = (tmp_path / n for n in ("Groups.zip", "Difference.zip", "Invalid.zip"))
    exports.export(study, run, 1, str(old))
    saved = runs.save_view(study, run, 1, VIEW)
    assert saved["view_sha256"] != first["view_sha256"]
    with pytest.raises(ValueError, match="Save this view"):
        exports.export(study, run, 2, str(new), expected_view=first["view_sha256"])
    assert not new.exists()
    receipt = exports.export(study, run, 2, str(new))
    assert exports.verify(study, run, 2, str(new), expected_archive=receipt["archive_sha256"])[
        "matches_saved_view"
    ]
    with ZipFile(old) as original, ZipFile(new) as z:
        assert set(z.namelist()) == set(original.namelist()) | {
            "difference.csv",
            "difference.svg",
            "difference.png",
        }
        for k in original.namelist():
            if k != "manifest.json":
                assert z.read(k) == original.read(k)
        files = {name: z.read(name) for name in z.namelist()}
        assert json.loads(files["manifest.json"])["figure"]["difference"][
            "visible_measured_counts"
        ] == [1, 2]
        rows = list(csv.DictReader(io.StringIO(files["difference.csv"].decode())))
        assert len(rows) == 6
        assert [
            (r["elapsed_s"], r["scope"], r["difference"]) for r in rows if r["elapsed_s"] == "150"
        ] == [("150", "all", ""), ("150", "kept", "0.0")]
    for tampered in ({**files, "difference.csv": b"0"}, {**files, "extra.txt": b"0"}):
        broken.write_bytes(exports._zip(tampered))
        with pytest.raises(ValueError):
            exports.verify(study, run, 2, str(broken))
    bundle = tmp_path / "Portable.zip"
    export_project(study, bundle)
    copied = import_project(bundle, tmp_path / "Copied.loci-study")
    moved = (tmp_path / "Plate.txt").rename(tmp_path / "Moved.txt")
    rev = runs.relink(copied, run, 2, [str(moved)])["revision"]
    assert runs.load(copied, run, rev)[1] == VIEW
    assert exports.verify(copied, run, rev, str(new))["matches_saved_view"]
    assert not exports.verify(copied, run, rev, str(old))["matches_saved_view"]


@pytest.mark.parametrize(("selected", "size"), [(0, 9), (3, 7)])
def test_missing_reference_never_draws_zero_and_missing_figures_replay(
    tmp_path, study, selected, size
):
    p = tmp_path / "Missing.txt"
    p.write_bytes(
        _build_synthetic_gen5(
            frame_times=[0, 150, 450], reading_overrides={(r, "A4"): "" for r in range(3)}
        )
    )
    data = runs.inspect([str(p)])
    view = dict(VIEW, reading=selected)
    runs.keep(study, data, view)
    dest = tmp_path / "Missing.zip"
    receipt = exports.export(study, data.sha256, 1, str(dest))
    assert "No difference plot." in receipt["figure_omitted"]
    with ZipFile(dest) as z:
        assert len(z.namelist()) == size and "difference.svg" not in z.namelist()
        assert all(
            not record["difference"]
            for record in csv.DictReader(io.StringIO(z.read("difference.csv").decode()))
        )
    assert exports.verify(study, data.sha256, 1, str(dest))["matches_saved_view"]


def test_cli_previews_and_pins_direction_without_replacing_the_groups(plate, study, capsys):
    def call(*args, bad=False):
        assert main(["--json", "instrument", *args]) == int(bad)
        out = capsys.readouterr()
        return json.loads(out.err if bad else out.out)

    root = ["--project", str(study.root)]
    opts = ["--group", "1=A1,A2,A3", "--omit", "1=A3", "--group", "2=A4,A5"]
    ref = ["--reference-group", "2"]
    first = call("add", *root, plate, *opts, *ref)["runs"][0]
    assert first["view"] == VIEW
    run = [*root, "--run", first["sha256"]]
    assert "pin --revision" in str(
        call("add", *root, plate, *opts, "--reference-group", "1", bad=True)
    )
    at = call("read", *run, "--seconds", "150")
    assert at["plate"]["difference"] == {"all": [None], "kept": [0]}
    assert main(["--plain", "instrument", "read", *run, "--seconds", "0"]) == 0
    assert "Group 1 minus Group 2" in capsys.readouterr().out
    assert "difference" not in call("read", *run, "--clear-reference")["plate"]
    assert call("read", *run, "--clear-groups")["view"] == runs.initial_view()
    call("read", *run, "--clear-groups", *ref, bad=True)
    call("read", *run, "--clear-reference", *ref, bad=True)
    pinned = call("pin", *run, "--revision", "1", "--reference-group", "1")["runs"][0]
    assert pinned["revision"] == 2 and pinned["view"] == dict(VIEW, reference_group="1")
    assert call("pin", *run, "--revision", "2", "--clear-reference")["runs"][0]["view"] == BASE
