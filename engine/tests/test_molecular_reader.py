"""Independent tiny matrices and optional original-publisher readbacks."""

import hashlib
import json
import os
from pathlib import Path

import h5py
import numpy as np
import pytest

from loci_engine.cli import main
from loci_engine.research_rpc import dispatch_research
from loci_engine.xenium_reader import BundleError, _focus_plane, _matrix


def tagged(obj, kind, version="0.1.0"):
    obj.attrs.update({"encoding-type": kind, "encoding-version": version})
    return obj


def strings(g, key, values):
    return tagged(
        g.create_dataset(key, data=values, dtype=h5py.string_dtype()), "string-array", "0.2.0"
    )


def frame(file, key, labels):
    g = tagged(file.create_group(key), "dataframe", "0.2.0")
    g.attrs["_index"] = "_index"
    g.attrs["column-order"] = np.array([], dtype=h5py.string_dtype())
    strings(g, "_index", labels)
    return g


def sparse(root, key, kind, ptr, indices, data, shape=(3, 2)):
    m = tagged(root.create_group(key), kind + "_matrix")
    m.attrs["shape"] = shape
    m["indptr"], m["indices"], m["data"] = ptr, indices, data


@pytest.fixture
def sample(tmp_path):
    path = tmp_path / "study.h5ad"
    with h5py.File(path, "w") as f:
        tagged(f, "anndata")
        obs = frame(f, "obs", ["two:A", "one:A", "one:B"])
        strings(obs, "barcode", ["A", "A", "B"])
        group = tagged(obs.create_group("sample_id"), "categorical", "0.2.0")
        group["codes"] = [1, 0, 0]
        strings(group, "categories", ["one", "two"])
        var = frame(f, "var", ["shared", "shared"])
        strings(var, "gene_ids", ["marker2", "marker1"])
        sparse(f, "X", "csr", [0, 2, 2, 3], [1, 0, 1], [0.25, -5.0, 2.0])
        sparse(
            tagged(f.create_group("layers"), "dict"),
            "counts",
            "csc",
            [0, 1, 3],
            [0, 2, 0],
            [9, 8, 1],
        )
        raw = tagged(f.create_group("raw"), "raw")
        frame(raw, "var", ["other"])
        sparse(raw, "X", "csr", [0, 0, 1, 1], [0], [3.125], (3, 1))
        obsm = tagged(f.create_group("obsm"), "dict")
        tagged(obsm.create_dataset("X_umap", data=[[0, 1], [3, -1], [5, 8]]), "array", "0.2.0")
    return path


def inspect(path):
    return dispatch_research("research_anndata_inspect", {"path": str(path)})


def marker(path, sha, matrix="X", feature="marker1"):
    return dispatch_research(
        "research_anndata_marker",
        {"path": str(path), "matrix": matrix, "feature": feature, "sha256": sha},
    )["values"]


def test_both_orientations_and_independent_raw_axis(sample):
    sha = hashlib.sha256(sample.read_bytes()).hexdigest()
    got = inspect(sample)
    assert got["sha256"] == sha
    assert [o["sample"] for o in got["observations"]] == ["two", "one", "one"]
    assert [o["barcode"] for o in got["observations"]] == ["A", "A", "B"]
    assert [f["label"] for f in got["features"]] == ["shared", "shared"]
    assert got["embeddings"]["X_umap"] == [[0, 1], [3, -1], [5, 8]]
    assert marker(sample, sha) == [0.25, 0, 2]
    assert marker(sample, sha, "layers/counts") == [1, 0, 8]
    assert marker(sample, sha, "raw/X", "other") == [0, 3.125, 0]
    with pytest.raises(ValueError, match="absent"):
        marker(sample, sha, "raw/X")
    assert hashlib.sha256(sample.read_bytes()).hexdigest() == sha
    with h5py.File(sample, "r+") as f:
        f["X/data"][0] = 3
    with pytest.raises(ValueError, match="changed"):
        marker(sample, sha)


@pytest.mark.parametrize(
    ("key", "index", "value"),
    [
        ("X/indices", 0, 0),
        ("X/indices", 0, 2),
        ("X/data", 0, np.nan),
        ("X/indptr", 2, 1),
        ("var/gene_ids", 1, "marker2"),
        ("obs/_index", 2, "one:A"),
        ("obs/sample_id/codes", 0, -1),
        ("obs/sample_id/categories", 0, "a" * 129),
        ("obs/barcode", 2, "é" * 65),
        ("layers/counts/data", 0, 2**53),
    ],
)
def test_invalid_identity_and_sparse_values(sample, key, index, value):
    with h5py.File(sample, "r+") as f:
        f[key][index] = value
    with pytest.raises(ValueError):
        marker(
            sample, inspect(sample)["sha256"], "layers/counts" if key.startswith("layers") else "X"
        )


def test_maximum_utf8_and_unsupported_links(sample):
    with h5py.File(sample, "r+") as f:
        f["obs/_index"][0] = "é" * 64
    assert inspect(sample)["observations"][0]["id"] == "é" * 64
    with h5py.File(sample, "r+") as f:
        f["alias"] = h5py.ExternalLink("unrelated.h5", "/")
    with pytest.raises(ValueError, match="self-contained"):
        inspect(sample)
    with pytest.raises(ValueError):
        dispatch_research("research_anndata_inspect", {"path": str(sample), "source": {}})


def test_wrong_focus_channel_cannot_be_supplied_by_a_second_plane():
    xml = (
        '<OME UUID="a"><Image><Pixels SizeX="2" SizeY="3" PhysicalSizeX="0.5" '
        'PhysicalSizeXUnit="µm" PhysicalSizeY="0.5" PhysicalSizeYUnit="µm">'
        '<Channel Name="DAPI" SamplesPerPixel="1"/>'
        '<TiffData FirstC="0" PlaneCount="1">'
        '<UUID FileName="morphology_focus_0000.ome.tif">a</UUID></TiffData>'
        "</Pixels></Image></OME>"
    )
    _focus_plane(xml, (3, 2), 0.5)
    with pytest.raises(BundleError):
        _focus_plane(
            xml.replace("DAPI", "other").replace("<TiffData", '<Channel Name="DAPI"/><TiffData'),
            (3, 2),
            0.5,
        )


def test_xenium_requires_every_feature_and_cell_to_match(tmp_path):
    path = tmp_path / "matrix.h5"
    with h5py.File(path, "w") as h5:
        m = h5.create_group("matrix")
        m["barcodes"], m["shape"] = np.array([b"A", b"B"]), [1, 2]
        m["data"], m["indices"], m["indptr"] = [1], [0], [0, 1, 1]
        var = m.create_group("features")
        var["id"], var["name"], var["feature_type"] = (
            np.array([b"F"]),
            np.array([b"test"]),
            np.array([b"Gene Expression"]),
        )
    records = [["1", 0, 0, 0, 0, 0, 20], ["2", 0, 1, 0, 0, 0, 19.99], ["3", 0, -1, 0, 0, 0, 30]]
    assert _matrix(path, ["A", "B"], ["test"], records)[0]["counts"] == [[0, 1]]
    records[0][2] = 1
    with pytest.raises(BundleError, match="reproduce"):
        _matrix(path, ["A", "B"], ["test"], records)


def test_public_xoa_300(capsys):
    if not (path := os.getenv("LOCI_QA_XENIUM_ZIP")):
        pytest.skip("Set LOCI_QA_XENIUM_ZIP to the multimodal XOA 3.0 mouse ileum sample")
    assert hashlib.sha256(Path(path).read_bytes()).hexdigest() == (
        "c4d028676e8b74d0241f77306685d12c237acb9d7ded7d41333ca9398ddc56bf"
    )
    result = dispatch_research("research_xenium_inspect", {"path": path})
    assert result["version"] == "xenium-3.0.0.15" and len(result["cells"]) == 36
    assert len(result["molecules"]) == 1985
    assert (
        sum(
            sum(v for c, v in row["counts"])
            for row in result["features"]
            if row["kind"] == "Gene Expression"
        )
        == 464
    )
    assert result["cells"][30]["id"] == "niehkpen-1"
    assert result["molecules"][0] == [
        "281474976711277",
        1168,
        30,
        409.25,
        301.453125,
        13.953125,
        40.0,
    ]
    assert main(["--json", "molecular", path, "--feature", "ENSMUSG00000074439"]) == 0
    counts = json.loads(capsys.readouterr().out)
    assert (counts["assigned"], counts["outside"], counts["below_quality"]) == (352, 51, 269)
    assert len(counts["rows"]) == 36
    assert counts["rows"][30] == {"id": "niehkpen-1", "count": 65}
    assert sum(row["count"] for row in counts["rows"]) == counts["assigned"]
    assert "png" not in str(counts) and path not in str(counts)

    args = ["molecular", path, "--feature", "ENSMUSG00000074439"]
    for identifier, value in [("jedneilm-1", 9), ("aaamobki-1", 0)]:
        assert main(["--json", *args, "--id", identifier]) == 0
        selected = json.loads(capsys.readouterr().out)
        assert selected["rows"] == [{"id": identifier, "count": value}]
        assert selected["row_filter"] == {"field": "id", "value": identifier}
        assert selected["file_totals"] == {"assigned": 352, "outside": 51, "below_quality": 269}
        assert "assigned" not in selected and "png" not in str(selected)
    assert main(["--plain", *args, "--id", "jedneilm-1"]) == 0
    text = capsys.readouterr().out
    assert "jedneilm-1" in text and "File totals" in text and "First cells" not in text
    assert main(["--json", *args, "--barcode", "jedneilm-1"]) == 1
    assert "AnnData" in json.loads(capsys.readouterr().err)["error"]["message"]


def test_molecular_command_preserves_axis_order_zeros_and_row_identity(sample, capsys):
    def run(*options):
        assert main(["--json", "molecular", str(sample), *options]) == 0
        return json.loads(capsys.readouterr().out)

    header = run()
    assert header["matrix_features"] == {"X": 2, "layers/counts": 2, "raw/X": 1}
    assert "rows" not in header and str(sample) not in str(header)
    matches = run("--matrix", "X", "--search", "shared")["matches"]
    assert [m["id"] for m in matches] == ["marker2", "marker1"]
    args = ["--feature", "marker1", "--sha256", header["sha256"]]
    x = run("--matrix", "X", *args)
    assert [row["id"] for row in x["rows"]] == ["two:A", "one:A", "one:B"]
    assert [row["value"] for row in x["rows"]] == [0.25, 0, 2]
    assert [row["barcode"] for row in x["rows"]] == ["A", "A", "B"]
    assert [row["sample"] for row in x["rows"]] == ["two", "one", "one"]
    assert [r["value"] for r in run("--matrix", "layers/counts", *args)["rows"]] == [1, 0, 8]
    raw = run("--matrix", "raw/X", "--feature", "other")
    assert [row["value"] for row in raw["rows"]] == [0, 3.125, 0]
    assert main(["--plain", "molecular", str(sample), "--matrix", "X", *args]) == 0
    text = capsys.readouterr().out
    assert "values as stored" in text and "0.25" in text


@pytest.mark.parametrize(
    "flag,value,other",
    [
        ("--id", "absent", "one:A"),
        ("--barcode", "absent", "A"),
        ("--matrix", "X", "layers/counts"),
        ("--feature", "marker2", "marker1"),
        ("--search", "one", "two"),
        ("--sha256", "0" * 64, "1" * 64),
    ],
)
def test_repeated_molecular_options_do_not_replace_a_selector(sample, flag, value, other, capsys):
    args = ["--json", "molecular", str(sample), flag, value, f"{flag}={other}"]
    if flag != "--matrix":
        args.extend(["--matrix", "X"])
    if flag not in {"--search", "--feature"}:
        args.extend(["--feature", "marker1"])
    assert main(args) == 2
    captured = capsys.readouterr()
    message = json.loads(captured.err)["error"]["message"]
    assert flag in message and "only once" in message
    assert not captured.out and str(sample) not in message


def test_molecular_display_distinguishes_trailing_spaces_from_column_padding(sample, capsys):
    with h5py.File(sample, "a") as f:
        f["obs/_index"][0] = "same"
        f["obs/_index"][1] = "same "
    args = ["molecular", str(sample), "--matrix", "X", "--feature", "marker1"]
    assert main(["--plain", *args, "--barcode", "A"]) == 0
    assert '"same "' in capsys.readouterr().out
    assert main(["--json", *args, "--id", "same "]) == 0
    (row,) = json.loads(capsys.readouterr().out)["rows"]
    assert row["id"] == "same " and row["value"] == 0


def test_molecular_lookup_distinguishes_reused_barcodes_and_measured_zero(sample, capsys):
    args = ["molecular", str(sample), "--feature", "marker1", "--matrix", "X"]
    assert main(["--json", *args, "--barcode", "A"]) == 0
    both = json.loads(capsys.readouterr().out)
    assert both["row_filter"] == {"field": "barcode", "value": "A"}
    assert both["observations"] == 3
    assert [(r["id"], r["value"]) for r in both["rows"]] == [("two:A", 0.25), ("one:A", 0)]
    assert main(["--json", *args, "--id", "one:A", "--sha256", both["sha256"]]) == 0
    zero = json.loads(capsys.readouterr().out)
    assert zero["rows"] == [both["rows"][1]]
    assert main(["--plain", *args, "--barcode", "A"]) == 0
    text = capsys.readouterr().out
    assert "two:A" in text and "one:A" in text and "one:B" not in text
    assert "Sample" in text and "First observations" not in text


@pytest.mark.parametrize(
    "options",
    [
        ["--feature", "marker1"],
        ["--matrix", "raw/X", "--feature", "marker1"],
        ["--matrix", "X", "--feature", "shared"],
        ["--sha256", "0" * 64],
        ["--matrix", "counts"],
        ["--matrix", "X", "--search", " "],
        ["--matrix", "X", "--id", "one:A"],
        ["--matrix", "X", "--feature", "marker1", "--id", "A"],
        ["--matrix", "X", "--feature", "marker1", "--barcode", "a"],
        ["--matrix", "X", "--feature", "marker1", "--id", "one:"],
        ["--matrix", "X", "--feature", "marker1", "--barcode", ""],
    ],
)
def test_molecular_command_refuses_uncertain_measurements(sample, options, capsys):
    assert main(["--json", "molecular", str(sample), *options]) == 1
    captured = capsys.readouterr()
    assert not captured.out and json.loads(captured.err)["error"]
    assert str(sample) not in captured.err
