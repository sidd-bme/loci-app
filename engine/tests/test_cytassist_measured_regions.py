"""Exact ranking, identity and independent public section readback."""

import csv
import hashlib
import json
import os
from pathlib import Path

import h5py
import numpy as np
import pytest
from PIL import Image
from scipy.sparse import csc_matrix
from scipy.spatial import cKDTree
from scipy.special import entr

from loci_engine import cytassist_matrix as matrix
from loci_engine import research_cytassist as spatial
from loci_engine.research_project import ResearchProject
from loci_engine.research_rpc import dispatch_research


def _bind(section):
    return {key: section[key] for key in ("id", "source_id", "input_sha256")}


def _search(project, ref, peer, barcode="0-0", **extra):
    return dispatch_research(
        "research_cytassist_measured_regions",
        dict(project=str(project.root), reference=ref, comparison=peer, barcode=barcode, **extra),
    )


def _import(project, name, root):
    png = root / "spatial/tissue_hires_image.png"
    source = project.register_source(
        png, hashlib.sha256(png.read_bytes()).hexdigest(), {"format": "PNG"}
    )
    req = dict(
        source_id=source["id"],
        section_id=name,
        library_id=name,
        sample_id="same sample",
        space_ranger_version="2.0.0",
        matrix_path=str(root / "filtered_feature_bc_matrix.h5"),
        positions_path=str(root / "spatial/tissue_positions.csv"),
        scalefactors_path=str(root / "spatial/scalefactors_json.json"),
    )
    return _bind(spatial.dispatch(project, "import", req)["section"])


def _fixture(project, name, columns, *, fault=None):
    root = project.root.parent / name
    files = root / "spatial"
    files.mkdir(parents=True)
    Image.new("RGB", (240, 40), ord(name)).save(files / "tissue_hires_image.png")
    (files / "scalefactors_json.json").write_text(
        '{"tissue_hires_scalef":0.5,"spot_diameter_fullres":8}'
    )
    # Disconnected islands. The last one lacks a measured neighbor.
    rows = [",".join(spatial.COLUMNS)]
    values, barcodes = [], []
    for i, profile in enumerate([*columns, columns[0]]):
        for j, (row, col) in enumerate([(2, 2), (2, 4), (2, 0), (1, 1), (3, 1), (3, 3), (1, 3)]):
            barcode = f"{i}-{j}"
            tissue = int(i != len(columns) or j != 1)
            col += 8 * i
            rows.append(f"{barcode},{tissue},{row},{col},{row * 10},{col * 5}")
            if tissue:
                barcodes.append(barcode)
                values.append(profile)
    (files / "tissue_positions.csv").write_text("\n".join(rows))
    # Deliberately shuffle columns, reverse the peer's feature order, repeat symbols.
    keys = [f"gene-{i}" for i in range(len(columns[0]))]
    if fault == "id":
        keys[0] = "other"
    order = slice(None, None, -1 if name == "B" else 1)
    counts = csc_matrix(np.array(values, dtype=np.uint32).T[order, ::-1])
    with h5py.File(root / "filtered_feature_bc_matrix.h5", "w") as f:
        f.attrs.update(
            software_version="spaceranger-2.0.0",
            filetype="matrix",
            version=2,
            library_ids=np.array([name.encode()]),
            chemistry_description="Visium V4 Slide",
        )
        m = f.create_group("matrix")
        for key in ("data", "indices", "indptr", "shape"):
            m[key] = getattr(counts, key)
        m["barcodes"] = np.array(barcodes[::-1], dtype="S")
        g = m.create_group("features")
        g["id"] = np.array(keys[order], dtype="S")
        symbols = [b"same"] * len(keys)
        if fault == "symbol":
            symbols[0] = b"unexpected"
        g["name"] = np.array(symbols)
        g["feature_type"] = np.array([b"Gene Expression"] * len(keys))
        if fault != "missing":
            g["genome"] = np.array([b"mm10" if fault != "genome" else b"mm39"] * len(keys))
        panel = "Different" if fault == "panel" else "Synthetic"
        indices = list(range(len(keys)))
        if fault == "target":
            indices[0] = 1
        g.create_group("target_sets")[panel] = np.array(indices, dtype="S")
    return _import(project, name, root)


@pytest.fixture
def study(tmp_path):
    return ResearchProject.create(tmp_path / "regions.loci-study", "Regions")


def test_full_profile_join_zero_depth_disjoint_order_and_ties(study, monkeypatch):
    monkeypatch.setattr(matrix, "STRIPE_ENTRIES", 12)
    a = [10, 20, 30] + [0] * 126
    b = [10, 20, 30] + [0] * 125 + [60]
    ref = _fixture(study, "A", [a])
    peer = _fixture(study, "B", [b, [2 * x for x in a], a, [0] * 129, [10] + [0] * 128])
    result = _search(study, ref, peer)
    assert str(study.root.parent) not in json.dumps(result)
    assert result["schema"] == "loci.cytassist-measured-regions/v1"
    assert result["query"]["counts"] == [7 * x for x in a]
    assert result["features"] == [[f"gene-{i}", "same"] for i in range(129)]
    assert (result["complete"], result["nonempty"], result["eligible"]) == (5, 4, 3)
    exact, tie, far = result["matches"]
    assert [r["barcodes"][0] for r in (exact, tie, far)] == ["1-0", "2-0", "0-0"]
    assert exact["distance"] == tie["distance"] == 0
    assert exact["counts"] == [14 * x for x in a]
    assert far["counts"] == [7 * x for x in b]
    # Splitting an identical profile 50:50 with one new feature.
    assert far["distance"] == pytest.approx(0.5579230452841438, abs=1e-14)
    reverse = _search(study, peer, ref)
    assert reverse["matches"][0]["distance"] == pytest.approx(far["distance"], abs=1e-14)


@pytest.mark.parametrize("fault", ["id", "symbol", "genome", "target", "panel", "missing"])
def test_incompatible_assay_never_becomes_measured_zero(study, fault):
    ref = _fixture(study, "A", [[1, 2, 3]])
    peer = _fixture(study, "B", [[1, 2, 3]], fault=fault)
    with pytest.raises(ValueError, match="IDs and symbols|genome|probe set"):
        _search(study, ref, peer)


def test_no_single_gene_ranking_and_exact_uint64_sums(study):
    ref = _fixture(study, "A", [[2**32 - 1, 2, 3], [99, 0, 0], [0, 0, 0]])
    peer = _fixture(study, "B", [[20, 0, 0]])
    result = _search(study, ref, peer)
    assert result["query"]["counts"][0] == 7 * (2**32 - 1)
    assert result["matches"] == [] and result["eligible"] == 0
    for barcode, reason in [
        ("1-0", "three detected"),
        ("2-0", "nonzero library"),
        ("3-1", "excluded"),
        ("3-0", "six measured"),
        ("missing", "absent"),
    ]:
        with pytest.raises(ValueError, match=reason):
            _search(study, ref, peer, barcode)
    with pytest.raises(ValueError, match="three measured"):
        _search(study, ref, _fixture(study, "C", [[7]]))


def test_each_spot_library_is_verified_even_when_the_pooled_total_agrees(study, monkeypatch):
    ref = _fixture(study, "A", [[1, 2, 3]])
    peer = _fixture(study, "B", [[4, 5, 6]])
    original = spatial.spot_totals

    def shifted(db, section, *args):
        totals = original(db, section, *args).copy()
        if section["id"] == peer["id"]:
            totals[-1] -= 1
            totals[-2] += 1
        return totals

    monkeypatch.setattr(spatial, "spot_totals", shifted)
    with pytest.raises(ValueError, match="spot libraries"):
        _search(study, ref, peer)


def test_verify_and_cancel_before_return(study, tmp_path, monkeypatch):
    ref = _fixture(study, "A", [[1, 2, 3]])
    peer = _fixture(study, "B", [[4, 5, 6]])
    with pytest.raises(ValueError, match="distinct"):
        _search(study, ref, ref)
    with pytest.raises(ValueError, match="changed"):
        _search(study, ref, dict(peer, input_sha256=dict(peer["input_sha256"], matrix="a" * 64)))
    with pytest.raises(ValueError, match="fields"):
        _search(study, ref, peer, limit=1000)
    marker = tmp_path / "active"
    marker.mkdir()
    original = spatial.block

    def cancel(db, sid, stripe, group, checksum):
        if sid == peer["id"] and stripe >= 0 and marker.exists():
            marker.rmdir()
        return original(db, sid, stripe, group, checksum)

    monkeypatch.setattr(spatial, "block", cancel)
    with pytest.raises(spatial.CytAssistCancelled):
        _search(study, ref, peer, _cancel_marker=str(marker))
    assert len(_search(study, ref, peer)["matches"]) == 1
    with study.connection() as db:
        db.execute(
            "UPDATE cytassist_blocks SET payload=x'00' WHERE stripe=0 AND section=?", (peer["id"],)
        )
    with pytest.raises(ValueError, match="integrity"):
        _search(study, ref, peer)
    (tmp_path / "A/spatial/tissue_positions.csv").write_text("changed")
    with pytest.raises(spatial.SpatialInputUnavailable):
        _search(study, ref, peer)


def _source_windows(folder):
    """Independent CSV lattice and direct sparse CSC columns, bypassing study indexes."""
    with (folder / "spatial/tissue_positions.csv").open() as file:
        locations = {
            r["barcode"]: (float(r["array_col"]), np.sqrt(3) * float(r["array_row"]))
            for r in csv.DictReader(file)
            if r["in_tissue"] == "1"
        }
    with h5py.File(folder / "filtered_feature_bc_matrix.h5", "r") as f:
        matrix = f["matrix"]
        barcodes = matrix["barcodes"].asstr()[:]
        genes = list(
            zip(matrix["features/id"].asstr()[:], matrix["features/name"].asstr()[:], strict=True)
        )
        sites = [locations[b] for b in barcodes]
        rings = cKDTree(sites).query_ball_point(sites, 2.001)
        raw = csc_matrix(
            (matrix["data"][:], matrix["indices"][:], matrix["indptr"][:]),
            shape=tuple(matrix["shape"][:]),
        )
    windows = {
        barcode: ring for barcode, ring in zip(barcodes, rings, strict=True) if len(ring) == 7
    }

    def profile(key):
        ring = windows[key]
        return set(barcodes[ring]), np.asarray(raw[:, ring].sum(axis=1, dtype=np.int64)).ravel()

    return genes, windows, profile


@pytest.mark.parametrize(
    ("start", "center", "candidate_count"),
    [(0, "TAAGTGGCCGCTCACC-1", 1900), (1, "GTAGACCTGTCAACCA-1", 2040)],
)
def test_published_mouse_brain_ranking(study, monkeypatch, start, center, candidate_count):
    fixture = os.environ.get("LOCI_QA_CYTASSIST_ROOT")
    if not fixture:
        pytest.skip("Set LOCI_QA_CYTASSIST_ROOT to the public paired mouse sections")
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[2] / "scripts/qa"))
    from cytassist_oracle import FILES, REFERENCE, sha256

    sections = []
    folders = [Path(fixture).resolve() / f"section-{i}" for i in (1, 2)]
    for i, folder in enumerate(folders):
        assert tuple(sha256(folder / name) for name in FILES.values()) == REFERENCE[i]["sha256"]
        sections.append(_import(study, f"CytAssist_FFPE_Mouse_Brain_Rep{i + 1}", folder))
    if start:
        folders.reverse()
        sections.reverse()
    response = _search(study, *sections, center)
    first, _, ref = _source_windows(folders[0])
    members, query = ref(center)
    del ref
    assert set(response["query"]["barcodes"]) == members
    assert response["features"] == [list(feature) for feature in first]
    assert np.array_equal(query, response["query"]["counts"])
    second, matches, profile = _source_windows(folders[1])
    assert first == second
    assert len(matches) == response["complete"] == response["eligible"] == candidate_count
    # Independent information identity H((P + Q)/2) - (H(P) + H(Q))/2, in bits.
    p = query / query.sum()
    expected = []
    for key in matches:
        _, counts = profile(key)
        q = counts / counts.sum()
        js = entr((p + q) / 2).sum() - (entr(p).sum() + entr(q).sum()) / 2
        expected.append((np.sqrt(js / np.log(2)), key))
    used, top = set(), []
    for distance, key in sorted(expected):
        members, counts = profile(key)
        if members.isdisjoint(used):
            top.append((key, members, counts, distance))
            used.update(members)
            if len(top) == 5:
                break
    assert len(response["matches"]) == 5
    for observed, (key, members, counts, distance) in zip(response["matches"], top, strict=True):
        assert observed["barcodes"][0] == key and set(observed["barcodes"]) == members
        assert np.array_equal(observed["counts"], counts)
        assert observed["distance"] == pytest.approx(distance, abs=1e-12, rel=0)
