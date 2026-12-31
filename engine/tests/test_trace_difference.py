"""Compare the desktop and saved results with independently keyed source tokens."""

import csv
import hashlib
import io
import json
from decimal import Decimal
from fractions import Fraction
from zipfile import ZipFile

import pytest

from loci_engine import instrument_export as exchange
from loci_engine import instrument_runs as runs
from loci_engine.research_project import ResearchProject, canonical_json
from loci_engine.research_rpc import dispatch_research

SPECTRA = (
    "Private label\n12:00:00\nWavelength (nm)\t10mm Absorbance\n"
    "//WLCalib: Shift\t0.030\n//QSpecEnd:\n"
    "230\t-2.0\n250\t\n259.5\t0.000\n260\t0.052\n261\t0\n280\t1.00000000000000001\n300\t4.20\n\n"
    "Private label\n12:00:01\nWavelength (nm)\t10mm Absorbance\n"
    "230.0\t2\n240\t1\n250\t2.10\n259.50000000000006\t1\n260.0\t0.050\n261\t-0.00\n"
    "280\t1.00000000000000002\n300\t\n"
)
HEADER = "Well\tSample\tSample Type\tTarget\tTarget Type\tDye\t"
AMPLIFICATION = (
    HEADER + "Cq\t3\t6\t12\t40\n"
    "F5\tPrivate\tunkn\tTarget A\ttoi\tDye A\t-1.0\t0\t\t561.83\t2.0\n"
    "F6\tPrivate\tunkn\tTarget A\ttoi\tDye A\t\t0.0\t1\t693.11\t1\n"
    "B2\tOther\tunkn\tTarget B\ttoi\tDye B\t\t0.0\t1\t693.11\t1\n"
)
MELTING = (
    HEADER + "Tm\t81.600\t82.00000000000000001\n"
    "B2\tOther\tunkn\tTarget B\ttoi\tDye B\t\t3\t2\n"
    "F6\tPrivate\tunkn\tTarget A\ttoi\tDye A\t\t1528.46\t\n"
    "F5\tPrivate\tunkn\tTarget A\ttoi\tDye A\t81.800\t1282.53\t4.1\n"
)
VIEW = dict(reading=0, compare=1, window=[1, 5], cursor=3)
NAME = "trace_difference.csv"


def source(tmp_path, text, filename="spectra.tsv"):
    path = tmp_path / filename
    path.write_bytes(text.encode())
    return str(path)


def preview(paths, view):
    return dispatch_research(
        "research_instrument_preview", dict(paths=paths, expected=None, view=view)
    )


def export(tmp_path, paths, view):
    study = ResearchProject.create(tmp_path / "test.loci-study", "Study")
    data = runs.inspect(paths)
    runs.keep(study, data, view)
    archive = tmp_path / "pair.zip"
    receipt = exchange.export(study, data.sha256, 1, str(archive))
    with ZipFile(archive) as z:
        files = {name: z.read(name) for name in z.namelist()}
    assert (
        exchange.verify(study, data.sha256, 1, str(archive))["archive_sha256"]
        == receipt["archive_sha256"]
    )
    return study, data.sha256, files


def test_exact_wavelengths_decimal_precision_and_originals_survive_cold_read(tmp_path):
    paths = [source(tmp_path, SPECTRA)]
    page = preview(paths, VIEW)
    assert page["current"]["raw_values"][2:4] == ["0.000", "0.052"]
    assert page["comparison"]["raw_values"][4] == "0.050"
    assert page["current"]["calibration"] == [["Shift", "0.030", 4]]
    assert page["trace_difference"] == [
        [0, "-4"],
        [2, None],
        [None, None],
        [4, "0.002"],
        [5, "0"],
        [6, "-0.00000000000000001"],
        [7, None],
    ]
    study, run, files = export(tmp_path, paths, VIEW)
    assert len(files) == 6 and b"Private label" not in files[NAME]
    manifest = json.loads(files["manifest.json"])
    assert manifest["trace_difference"]["in_view"] == {
        "paired": 3,
        "missing": 1,
        "absent": 1,
        "minimum": "-0.00000000000000001",
        "maximum": "0.002",
    }
    actual = list(csv.DictReader(io.StringIO(files[NAME].decode())))
    # Parse the original independently. Compare exact rational arithmetic, not a
    # second subtraction of rounded binary floats or the worker's display result.
    lines = SPECTRA.splitlines()
    lookup = {Fraction(line.split("\t")[0]): i for i, line in enumerate(lines[16:], 17)}
    assert len(actual) == 7
    for i, row in enumerate(actual, 6):
        x, a = lines[i - 1].split("\t")
        j = lookup.get(Fraction(x))
        b = lines[j - 1].split("\t")[1] if j else ""
        assert row["selected_line"] == str(i)
        assert row["comparison_line"] == (str(j) if j else "")
        assert row["selected_value"] == a and row["comparison_value"] == b
        assert row["comparison_state"] == ("absent" if not j else "measured" if b else "missing")
        assert row["in_view"] == str(int(7 <= i <= 11))
        assert row["at_cursor"] == str(int(i == 9))
        if a and b:
            assert Fraction(row["selected_minus_comparison"]) == Fraction(a) - Fraction(b)
        else:
            assert not row["selected_minus_comparison"]
    restored = dispatch_research(
        "research_instrument_read",
        dict(
            project=str(study.root),
            project_id=study.meta["project_id"],
            sha256=run,
            revision=1,
            view=None,
        ),
    )
    assert restored["trace_difference"] == page["trace_difference"]
    reverse = preview(paths, dict(reading=1, compare=0, window=None, cursor=4))
    assert reverse["trace_difference"][4] == [3, "-0.002"]
    assert "trace_difference" not in preview(paths, {**VIEW, "compare": None})


@pytest.mark.parametrize("trace", ["amplification", "melting"])
def test_same_label_rdes_uses_active_header_and_exact_source_positions(tmp_path, trace):
    paths = [source(tmp_path, AMPLIFICATION, "a.tsv"), source(tmp_path, MELTING, "m.tsv")]
    view = dict(trace=trace, reading=0, compare=1, cursor=0, window=None)
    page = preview(paths, view)
    _, _, files = export(tmp_path, paths, view)
    assert b"Private" not in files[NAME] and b"Target A" not in files[NAME]
    rows = list(csv.DictReader(io.StringIO(files[NAME].decode())))
    if trace == "amplification":
        assert page["trace_difference"] == [[0, "0"], [1, None], [2, "-131.28"], [3, "1"]]
        assert b"-1.0,failed" in files["calls.csv"]
        assert [row["cycle"] for row in rows] == ["3", "6", "12", "40"]
        assert rows[1]["selected_state"] == "missing" and not rows[1]["selected_minus_comparison"]
        assert rows[2]["selected_minus_comparison"] == "-131.28"
    else:
        assert page["trace_difference"] == [[0, "-245.93"], [1, None]]
        assert rows[0]["temperature_c"] == "81.600"
        assert rows[1]["temperature_c"] == "82.00000000000000001"
        assert [rows[0][s] for s in ("selected_line", "comparison_line", "source_column")] == [
            "4",
            "3",
            "8",
        ]
        assert b"81.800,reported" in files["calls.csv"]


def test_different_target_and_dye_are_overlay_only(tmp_path):
    paths = [source(tmp_path, AMPLIFICATION)]
    view = dict(trace="amplification", reading=0, compare=2, cursor=0, window=None)
    assert "trace_difference" not in preview(paths, view)
    _, _, files = export(tmp_path, paths, view)
    assert NAME not in files and "trace_difference" not in json.loads(files["manifest.json"])


def test_no_pairs_and_no_extrema_are_distinct_from_zero(tmp_path):
    paths = [source(tmp_path, SPECTRA)]
    _, _, files = export(tmp_path, paths, {**VIEW, "window": [1, 2], "cursor": None})
    assert json.loads(files["manifest.json"])["trace_difference"]["in_view"] == {
        "paired": 0,
        "absent": 1,
        "missing": 1,
        "minimum": None,
        "maximum": None,
    }


def test_extreme_decimals_are_bounded_and_never_rounded_to_zero(tmp_path):
    src = SPECTRA.replace("-2.0", "-1e308").replace("230.0\t2", "230.0\t1e308")
    src = src.replace("0.052", "0e" + "9" * 110).replace("0.050", "5e-324")
    values = preview([source(tmp_path, src)], VIEW)["trace_difference"]
    assert Decimal(values[0][1]) == Decimal("-2e308")
    assert Decimal(values[3][1]) == Decimal("-5e-324")


@pytest.mark.parametrize("rdes", [True, False])
def test_previous_archive_replays_but_rewritten_difference_does_not(tmp_path, rdes):
    view = dict(reading=0, compare=1, cursor=1, window=None)
    if rdes:
        view["trace"] = "amplification"
    paths = [source(tmp_path, AMPLIFICATION if rdes else SPECTRA)]
    study, run, files = export(tmp_path, paths, view)
    manifest = json.loads(files.pop("manifest.json"))
    files[NAME] = files[NAME].replace(b"-131.28" if rdes else b"0.002", b"999")
    manifest["files"][NAME] = dict(
        bytes=len(files[NAME]), sha256=hashlib.sha256(files[NAME]).hexdigest()
    )

    def write(filename):
        path = tmp_path / filename
        payload = {"manifest.json": (canonical_json(manifest) + "\n").encode(), **files}
        path.write_bytes(exchange._zip(payload))
        return str(path)

    with pytest.raises(ValueError, match="reproduced"):
        exchange.verify(study, run, 1, write("altered.zip"))
    del manifest["trace_difference"]
    with pytest.raises(ValueError, match="reproduced"):
        exchange.verify(study, run, 1, write("mixed.zip"))
    del files[NAME], manifest["files"][NAME]
    assert exchange.verify(study, run, 1, write("legacy.zip"))["matches_saved_view"]
