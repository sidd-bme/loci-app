"""Generated native 10x-shaped inputs. No biomedical data or network dependency."""

import hashlib
import json
import os
from pathlib import Path

import h5py
import numpy as np
import pytest
from local_links import file_link
from PIL import Image

from loci_engine import cytassist_matrix as matrix
from loci_engine import research_cytassist as spatial
from loci_engine.research_project import ResearchProject
from loci_engine.research_rpc import dispatch_research

HEADER = ",".join(spatial.COLUMNS)


@pytest.fixture
def inputs(tmp_path):
    project = ResearchProject.create(tmp_path / "spatial.loci-study", "Spatial")
    image = tmp_path / "hires.png"
    Image.new("RGB", (80, 60)).save(image)
    source = project.register_source(
        image, hashlib.sha256(image.read_bytes()).hexdigest(), {"format": "PNG"}
    )
    positions = tmp_path / "positions.csv"
    positions.write_text(HEADER + "\nB,1,0,0,22,14\nX,0,0,2,49,80\nA,1,1,1,10,99\n")
    factors = tmp_path / "factors.json"
    factors.write_text('{"tissue_hires_scalef":0.5,"spot_diameter_fullres":15}')
    h5 = tmp_path / "counts.h5"
    with h5py.File(h5, "w") as f:
        f.attrs.update(software_version="spaceranger-2.0.0", filetype="matrix", version=2)
        f.attrs["library_ids"] = np.array([b"L"])
        f.attrs["chemistry_description"] = "Visium V4 Slide"
        m = f.create_group("matrix")
        for key, values in {
            "shape": [2, 2],
            "data": [9, 7],
            "indices": [0, 1],
            "indptr": [0, 1, 2],
            "barcodes": [b"A", b"B"],
        }.items():
            m[key] = np.asarray(values)
        g = m.create_group("features")
        g["id"] = np.array([b"g1", b"g2"])
        g["name"] = np.array([b"shared", b"shared"])
        g["feature_type"] = np.array([b"Gene Expression"] * 2)
    req = {
        "library_id": "L",
        "section_id": "S",
        "sample_id": "sample",
        "space_ranger_version": "2.0.0",
        "source_id": source["id"],
        "matrix_path": str(h5),
        "positions_path": str(positions),
        "scalefactors_path": str(factors),
    }
    return project, req


def test_native_rpc_join_sections_reopen_and_pages(inputs, monkeypatch):
    project, req = inputs
    monkeypatch.setattr(matrix, "STRIPE_ENTRIES", 1)

    def call(action, **fields):
        return dispatch_research(
            "research_cytassist_" + action, {"project": str(project.root), **fields}
        )

    sec = call("import", **req)["section"]
    assert str(project.root.parent) not in json.dumps(sec)
    assert sec["spot_diameter_hires_px"] == 7.5
    first = sec["id"]
    assert call("search", id=first, query="shared", limit=10)["features"] == [
        {"feature_id": "g1", "symbol": "shared"},
        {"feature_id": "g2", "symbol": "shared"},
    ]
    result = call("gene", id=first, feature_id="g1", limit=2, offset=0)
    assert result["summary"] == {"total_umi": 9, "zero_spots": 1, "positive_spots": 1}
    assert [(r["barcode"], r["x"], r["y"], r["umi"]) for r in result["rows"]] == [
        ("A", 49.5, 5, 9),
        ("B", 7, 11, 0),
    ]
    end = call("gene", id=first, feature_id="g1", limit=2, offset=result["next_offset"])
    assert end["next_offset"] is None and end["rows"][0]["state"] == "excluded"
    for gene, barcode, state in [
        ("unknown", "A", "missing_feature"),
        ("g1", "Z", "missing_observation"),
        ("g1", "X", "excluded"),
    ]:
        row = call("lookup", id=first, feature_id=gene, barcode=barcode)
        assert row["state"] == state and row["umi"] is None
    with pytest.raises(ValueError, match="already registered"):
        call("import", **req)
    # Independent matrix columns permuted and counts changed on section 2.
    import shutil

    other = Path(req["matrix_path"]).with_name("second.h5")
    shutil.copyfile(req["matrix_path"], other)
    with h5py.File(other, "r+") as f:
        f["matrix/barcodes"][:] = [b"B", b"A"]
        f["matrix/indices"][:] = [1, 0]
        f["matrix/data"][:] = [7, 13]
    second = call("import", **dict(req, section_id="T", matrix_path=str(other)))["section"]
    assert second["frame_id"] != sec["frame_id"]
    reopened = ResearchProject(project.root)
    assert len(spatial.dispatch(reopened, "list", {})["sections"]) == 2
    for sid, val in [(first, 9), (second["id"], 13)]:
        assert (
            spatial.dispatch(reopened, "lookup", {"id": sid, "barcode": "A", "feature_id": "g1"})[
                "umi"
            ]
            == val
        )


@pytest.mark.parametrize(
    "fault",
    [
        "unknown_barcode",
        "duplicate_feature",
        "mixed_feature_types",
        "duplicate_position",
        "duplicate_entry",
        "bad_count",
        "external_link",
        "external_storage",
        "wrong_version",
        "oversize",
        "wrong_image",
        "nonfinite",
        "symlink",
        "missing_matrix",
    ],
)
def test_import_refusals_are_atomic(inputs, fault):
    project, req = inputs
    h5 = Path(req["matrix_path"])
    if fault == "missing_matrix":
        h5.unlink()
    elif fault == "duplicate_position":
        pos = Path(req["positions_path"])
        pos.write_text(pos.read_text() + "A,1,5,2,1,1\n")
    elif fault == "symlink":
        link = h5.with_name("link.h5")
        file_link(link, h5)
        req["matrix_path"] = str(link)
    elif fault == "wrong_image":
        Image.new("RGB", (70, 60)).save(h5.with_name("hires.png"))
    elif fault == "nonfinite":
        Path(req["scalefactors_path"]).write_text('{"tissue_hires_scalef":NaN}')
    else:
        with h5py.File(h5, "r+") as f:
            if fault == "duplicate_feature":
                f["matrix/features/id"][0] = b"g2"
            elif fault == "mixed_feature_types":
                f["matrix/features/feature_type"][1] = b"Antibody Capture"
            elif fault == "unknown_barcode":
                f["matrix/barcodes"][0] = b"Q"
            elif fault == "duplicate_entry":
                f["matrix/indptr"][:] = [0, 0, 2]
                f["matrix/indices"][:] = [1, 1]
            elif fault == "bad_count":
                f["matrix/data"][0] = -1
            elif fault == "external_link":
                f["unused"] = h5py.ExternalLink("absent.h5", "/m")
            elif fault == "external_storage":
                f.create_dataset("unused", shape=(1,), dtype="i4", external=[("absent.bin", 0, 4)])
            elif fault == "wrong_version":
                f.attrs["software_version"] = "spaceranger-3.0.0"
            else:
                f["matrix/shape"][0] = matrix.MAX_FEATURES + 1
    with pytest.raises(ValueError):
        spatial.dispatch(project, "import", req)
    assert spatial.dispatch(project, "list", {}) == {"sections": []}


def test_cancellation_corruption_and_drift(inputs):
    project, req = inputs

    def cancel():
        raise ValueError("cancelled")

    with pytest.raises(ValueError, match="cancelled"):
        spatial.import_section(project, req, check=cancel)
    sec = spatial.dispatch(project, "import", req)["section"]
    with project.connection() as db:
        db.execute("UPDATE cytassist_blocks SET payload=x'00' WHERE stripe=0")
    with pytest.raises(ValueError, match="integrity"):
        spatial.dispatch(
            project, "gene", {"id": sec["id"], "feature_id": "g1", "offset": 0, "limit": 3}
        )
    Path(req["positions_path"]).write_text(HEADER)
    reopened = ResearchProject(project.root)
    assert spatial.dispatch(reopened, "list", {})["sections"] == [sec]
    with pytest.raises(spatial.SpatialInputUnavailable, match="changed"):
        spatial.dispatch(
            reopened, "gene", {"id": sec["id"], "feature_id": "g1", "offset": 0, "limit": 3}
        )


def test_library_mismatch_and_late_rollback(inputs, monkeypatch):
    project, req = inputs
    with pytest.raises(ValueError, match="embedded matrix library"):
        spatial.dispatch(project, "import", dict(req, library_id="other-library"))
    built = False
    original = spatial.timestamp

    def finished(*args):
        nonlocal built
        result = original(*args)
        built = True
        return result

    monkeypatch.setattr(spatial, "timestamp", finished)

    def cancel_at_publication():
        if built:
            raise ValueError("cancelled")

    with pytest.raises(ValueError, match="cancelled"):
        spatial.import_section(project, req, check=cancel_at_publication)
    assert spatial.dispatch(project, "list", {}) == {"sections": []}
    with project.connection() as db:
        assert not db.execute(
            "SELECT name FROM sqlite_master WHERE name LIKE 'cytassist_%'"
        ).fetchall()
    spatial.dispatch(project, "import", req)


def test_matrix_at_position_and_stripe_caps(inputs):
    project, req = inputs
    nf = matrix.MAX_FEATURES
    spots = matrix.MAX_SPOTS - 1
    entries = 16 * 32000
    barcodes = [f"B{i:05}" for i in range(spots)]
    positions = Path(req["positions_path"])
    csv = (
        HEADER
        + "\n"
        + "".join(f"{barcode},1,{i},0,12,14\n" for i, barcode in enumerate(barcodes))
        + f"excluded,0,{spots},0,-1,14\n"
    )
    positions.write_text(csv + f"overflow,0,{spots + 1},0,-1,14\n")
    with pytest.raises(ValueError, match="position budget exceeded"):
        spatial.dispatch(project, "import", req)
    assert spatial.dispatch(project, "list", {}) == {"sections": []}
    positions.write_text(csv)
    with h5py.File(req["matrix_path"], "r+") as f:
        del f["matrix"]
        m = f.create_group("matrix")
        m["shape"] = [nf, spots]
        m["barcodes"] = np.asarray(barcodes, dtype="S6")
        m["indptr"] = np.minimum(np.arange(spots + 1, dtype=np.int64) * 32000, entries)
        m["indices"] = np.tile(np.arange(32000, dtype=np.uint64), 16)
        m["data"] = np.full(entries, 3, dtype=np.uint64)
        features = m.create_group("features")
        features["id"] = np.asarray([f"f{i}" for i in range(nf)], dtype="S6")
        features["name"] = np.full(nf, b"symbol")
        features["feature_type"] = np.full(nf, b"Gene Expression")

    sid = spatial.dispatch(project, "import", req)["section"]["id"]
    for offset in range(0, matrix.MAX_SPOTS, 1000):
        result = spatial.dispatch(
            project, "gene", {"id": sid, "feature_id": "f3200", "offset": offset, "limit": 1000}
        )
        assert len(result["rows"]) == 1000
        assert result["summary"] == {
            "positive_spots": 16,
            "zero_spots": spots - 16,
            "total_umi": 48,
        }
        if offset == 0:
            assert [row["umi"] for row in result["rows"][:17]] == [3] * 16 + [0]
    assert result["next_offset"] is None
    assert result["rows"][-1]["state"] == "excluded" and result["rows"][-1]["umi"] is None


def test_preflight_refuses_oversized_raw_chunk_before_label_reads(inputs, monkeypatch):
    project, req = inputs
    with h5py.File(req["matrix_path"], "r+") as f:
        m = f["matrix"]
        del m["data"]
        data = m.create_dataset("data", (2,), dtype="i4", chunks=(2,), compression="gzip")
        data.id.write_direct_chunk((0,), bytes((2 * matrix.CHUNK_BYTES) + 1))

    def unused(*_args, **_kwargs):
        pytest.fail("Reading labels after an invalid data chunk")

    monkeypatch.setattr(matrix, "labels", unused)
    with pytest.raises(ValueError, match="stored chunks"):
        spatial.dispatch(project, "import", req)
    assert spatial.dispatch(project, "list", {}) == {"sections": []}


def test_catalog_admission_fails_before_json_expansion(monkeypatch):
    monkeypatch.setattr(spatial, "CATALOG_OBJECT_BUDGET", 1024)
    with pytest.raises(ValueError, match="structure or working budget"):
        spatial.admit_catalog(b'["a","b","c","d","e","f","g","h"]', lambda: None)
    with pytest.raises(ValueError, match="structure or working budget"):
        spatial.admit_catalog(b"[[[[]]]]", lambda: None)


def test_cancel_native_gene_while_reading_sparse_blocks(inputs, monkeypatch, tmp_path):
    project, req = inputs
    monkeypatch.setattr(matrix, "STRIPE_ENTRIES", 1)
    section = spatial.dispatch(project, "import", req)["section"]
    marker = tmp_path / "read-marker"
    marker.mkdir()
    original = spatial.block

    def read_block(db, sid, stripe, group, checksum):
        if stripe == 0:
            marker.rmdir()
        elif stripe == 1:
            pytest.fail("Read another stripe after cancellation")
        return original(db, sid, stripe, group, checksum)

    monkeypatch.setattr(spatial, "block", read_block)
    with pytest.raises(spatial.CytAssistCancelled):
        dispatch_research(
            "research_cytassist_gene",
            {
                "project": str(project.root),
                "id": section["id"],
                "feature_id": "g1",
                "offset": 0,
                "limit": 2,
                "_cancel_marker": str(marker),
            },
        )
    assert spatial.dispatch(project, "list", {})["sections"] == [section]


def test_budget_refusal_and_unavailable_are_distinct(inputs):
    project, req = inputs
    budget = project.meta["disk_budget_bytes"]
    project.meta["disk_budget_bytes"] = 1024
    with pytest.raises(ValueError, match="storage budget"):
        spatial.dispatch(project, "import", req)
    project.meta["disk_budget_bytes"] = budget
    sid = spatial.dispatch(project, "import", req)["section"]["id"]
    Path(req["matrix_path"]).unlink()
    with pytest.raises(spatial.SpatialInputUnavailable):
        spatial.dispatch(project, "lookup", {"id": sid, "barcode": "A", "feature_id": "g1"})


def test_bounded_sparse_reads_and_gene_group_selection(inputs, monkeypatch):
    project, req = inputs
    with h5py.File(req["matrix_path"], "r+") as f:
        m = f["matrix"]
        nf = matrix.GROUP + 1
        for key in ["data", "indices", "indptr"]:
            del m[key]
        m["shape"][:] = [nf, 2]
        m["data"] = [5, 9, 7, 2]
        m["indices"] = [0, nf - 1, 0, nf - 1]
        m["indptr"] = [0, 2, 4]
        for key, values in {
            "id": [f"g{i}".encode() for i in range(nf)],
            "name": [b"gene"] * nf,
            "feature_type": [b"Gene Expression"] * nf,
        }.items():
            del m["features"][key]
            m["features"][key] = np.array(values)
    monkeypatch.setattr(matrix, "STRIPE_ENTRIES", 2)
    reads = []
    get = h5py.Dataset.__getitem__

    def read(dataset, selection):
        if dataset.name in {"/matrix/data", "/matrix/indices"}:
            assert isinstance(selection, slice)
            reads.append(selection.stop - selection.start)
        return get(dataset, selection)

    monkeypatch.setattr(h5py.Dataset, "__getitem__", read)
    sid = spatial.dispatch(project, "import", req)["section"]["id"]
    assert reads == [2, 2, 2, 2]
    with project.connection() as db:
        db.execute("UPDATE cytassist_blocks SET payload=x'00' WHERE feature_group=0")
    result = spatial.dispatch(
        project, "gene", {"id": sid, "feature_id": f"g{nf - 1}", "limit": 3, "offset": 0}
    )
    assert result["summary"] == {"total_umi": 11, "positive_spots": 2, "zero_spots": 0}
    with pytest.raises(ValueError, match="integrity"):
        spatial.dispatch(project, "gene", {"id": sid, "feature_id": "g0", "limit": 3, "offset": 0})


def test_linked_save_as_keeps_independent_sections_and_restore(inputs):
    import shutil

    from loci_engine.research_session import clone_study

    project, req = inputs
    first = spatial.dispatch(project, "import", req)["section"]
    a = Path(req["matrix_path"])
    b = a.with_name("other.h5")
    shutil.copyfile(a, b)
    second = spatial.dispatch(project, "import", dict(req, section_id="T", matrix_path=str(b)))[
        "section"
    ]
    saved = clone_study(project, project.root.with_name("linked.loci-study"))
    moved = a.rename(a.with_name("unmounted.h5"))
    spatial._VERIFIED.clear()
    reopened = ResearchProject(saved.root)
    assert sorted(
        spatial.dispatch(reopened, "list", {})["sections"], key=lambda s: s["section_id"]
    ) == [first, second]
    for section in (first, second):
        q = {"id": section["id"], "feature_id": "g1", "limit": 1, "offset": 0}
        if section == first:
            with pytest.raises(spatial.SpatialInputUnavailable):
                spatial.dispatch(reopened, "gene", q)
        else:
            assert spatial.dispatch(reopened, "gene", q)["summary"]["total_umi"] == 9
    moved.rename(a)
    assert (
        spatial.dispatch(
            reopened, "lookup", {"id": first["id"], "feature_id": "g1", "barcode": "A"}
        )["umi"]
        == 9
    )
    with reopened.connection() as db:
        db.execute(
            "UPDATE documents SET record=replace(record, 'top-left', 'bottom-left') WHERE id=?",
            (first["id"],),
        )
    with pytest.raises(ValueError, match="verification"):
        spatial.dispatch(reopened, "list", {})


@pytest.mark.parametrize("transform", ["log1p", "per_10000"])
def test_saved_view_reopens_with_the_original_section_and_observation(inputs, transform):
    import shutil

    from loci_engine.research_session import clone_study

    project, req = inputs
    assert spatial.dispatch(project, "get_view", {}) == {"view": None, "revision": 0}
    a = spatial.dispatch(project, "import", req)["section"]
    other_h5 = Path(req["matrix_path"]).with_name("second.h5")
    shutil.copyfile(req["matrix_path"], other_h5)
    with h5py.File(other_h5, "r+") as h5:
        h5["matrix/data"][0] = 43
    b = spatial.dispatch(project, "import", dict(req, section_id="T", matrix_path=str(other_h5)))[
        "section"
    ]

    def binding(section):
        return {key: section[key] for key in ("id", "source_id", "source_sha256")}

    view = dict(
        active=binding(b),
        comparison=binding(a),
        feature_id="g1",
        barcode="A",
        color_transform=transform,
        scale_scope="shared",
        opacity=0.4,
        show_excluded=False,
        show_overlay=True,
    )

    def call(action, **fields):
        return dispatch_research(
            "research_cytassist_" + action, {"project": str(project.root), **fields}
        )

    expected = {"revision": 1, "view": view}
    assert call("save_view", view=view, expected_revision=0) == expected
    with pytest.raises(ValueError, match="changed"):
        call(
            "save_view",
            view=dict(view, active=binding(a), comparison=binding(b)),
            expected_revision=0,
        )
    reopened = ResearchProject(clone_study(project, project.root.with_name("copy.loci-study")).root)
    result = spatial.dispatch(reopened, "get_view", {})
    assert result == expected
    for role, value in (("active", 43), ("comparison", 9)):
        selected = result["view"]
        spot = spatial.dispatch(
            reopened,
            "lookup",
            {
                "id": selected[role]["id"],
                "feature_id": selected["feature_id"],
                "barcode": selected["barcode"],
            },
        )
        assert spot["umi"] == value

    for change in (
        {"barcode": "unknown"},
        {"feature_id": "missing"},
        {"comparison": binding(b)},
        {"active": dict(binding(b), source_sha256="0" * 64)},
        {"opacity": float("nan")},
        {"show_excluded": 1},
        {"scale_scope": "cohort"},
        {"comparison": None},
        {"counts": [9]},
        {"matrix_path": str(other_h5)},
    ):
        with pytest.raises(ValueError):
            call("save_view", view=dict(view, **change), expected_revision=1)
        assert call("get_view") == expected

    excluded = dict(view, barcode="X", scale_scope="section", comparison=None)
    assert call("save_view", view=excluded, expected_revision=1) == {
        "revision": 2,
        "view": excluded,
    }
    no_spot = dict(excluded, barcode=None, opacity=0)
    assert call("save_view", view=no_spot, expected_revision=2) == {"revision": 3, "view": no_spot}
    # Settings remain readable offline. A count and a new save both require the bound original.
    other_h5.rename(other_h5.with_suffix(".offline"))
    assert call("get_view") == {"revision": 3, "view": no_spot}
    with pytest.raises(spatial.SpatialInputUnavailable):
        call("save_view", view=no_spot, expected_revision=3)
    with pytest.raises(spatial.SpatialInputUnavailable):
        call("lookup", id=b["id"], feature_id="g1", barcode="A")
    with project.connection() as db:
        db.execute(
            "UPDATE documents SET record=replace(record,?,'linear') WHERE kind=?",
            (transform, "cytassist_view"),
        )
    with pytest.raises(ValueError, match="verification"):
        call("get_view")


def test_portable_zip_refuses_before_reading_sources_or_creating_archive(inputs):
    from loci_engine.research_interchange import export_project

    project, req = inputs
    spatial.dispatch(project, "import", req)
    # Even with the image offline, explain the archive limitation first.
    Path(project.source(req["source_id"])["private_path"]).unlink()
    target = project.root.with_name("portable.zip")
    existing = set(target.parent.iterdir())
    with pytest.raises(ValueError, match="Portable ZIP.*CytAssist.*Save study as") as failure:
        export_project(project, target)
    assert str(project.root.parent) not in str(failure.value)
    assert set(target.parent.iterdir()) == existing
    assert not target.exists()


def test_excluded_signed_centres_survive_reopen_and_paging(inputs):
    project, req = inputs
    with Path(req["positions_path"]).open("a") as positions:
        positions.write("Y,0,3,1,-81,+340\nZ,0,3,2,242,-518\n")
    sid = spatial.dispatch(project, "import", req)["section"]["id"]
    page = spatial.dispatch(
        ResearchProject(project.root),
        "gene",
        {"id": sid, "feature_id": "g1", "limit": 2, "offset": 3},
    )
    assert page["total"] == 5
    assert [
        (r["barcode"], r["fullres_col"], r["fullres_row"], r["x"], r["y"], r["state"], r["umi"])
        for r in page["rows"]
    ] == [
        ("Y", 340, -81, 170, -40.5, "excluded", None),
        ("Z", -518, 242, -259, 121, "excluded", None),
    ]


@pytest.mark.parametrize(
    "replacement",
    [
        "B,1,0,0,-1,14",
        "B,1,0,0,22,-1",
        "B,1,0,0,120,14",
        "B,1,0,0,22,160",
        "B,1,-1,0,22,14",
        "B,1,0,-1,22,14",
        "B,1,0,0,-12345678901,14",
    ],
)
def test_reject_out_of_frame_measured_spots_and_invalid_lattice(inputs, replacement):
    project, req = inputs
    path = Path(req["positions_path"])
    path.write_text(path.read_text().replace("B,1,0,0,22,14", replacement))
    with pytest.raises(ValueError, match="position"):
        spatial.dispatch(project, "import", req)
    assert spatial.dispatch(project, "list", {}) == {"sections": []}


@pytest.mark.parametrize("legacy", [False, True])
def test_per_spot_filtered_library_sizes(inputs, legacy):
    project, req = inputs
    with h5py.File(req["matrix_path"], "r+") as f:
        # A has both genes, including a count large enough to overflow a uint32 sum.
        # B is in tissue, but has an empty matrix column. X is outside tissue.
        f["matrix/data"][:] = [8, 2**32 - 1]
        f["matrix/indptr"][:] = [0, 2, 2]
    section = spatial.dispatch(project, "import", req)["section"]
    sid = section["id"]
    if legacy:
        with project.connection() as db:
            envelope = json.loads(
                db.execute(
                    "SELECT record FROM documents WHERE kind=? AND id=?", (spatial.KIND, sid)
                ).fetchone()[0]
            )
            record = envelope["data"]
            del record["section"]["library_totals_sha256"]
            del record["record_sha256"]
            record["record_sha256"] = spatial.digest(record)
            db.execute(
                "UPDATE documents SET record=? WHERE kind=? AND id=?",
                (json.dumps(envelope), spatial.KIND, sid),
            )
            db.execute("DELETE FROM cytassist_blocks WHERE section=? AND stripe=-2", (sid,))
    reopened = ResearchProject(project.root)
    rows = spatial.dispatch(reopened, "gene", dict(id=sid, feature_id="g1", offset=0, limit=3))
    assert [(r["barcode"], r["umi"], r["library_umi"]) for r in rows["rows"]] == [
        ("A", 8, 2**32 + 7),
        ("B", 0, 0),
        ("X", None, None),
    ]


def test_public_filtered_spot_totals_match_source_oracle(tmp_path, monkeypatch):
    import os

    fixture = os.environ.get("LOCI_QA_CYTASSIST_ROOT")
    if not fixture:
        pytest.skip("Set LOCI_QA_CYTASSIST_ROOT to the two published 10x mouse sections")
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[2] / "scripts" / "qa"))
    from cytassist_oracle import FEATURES, FILES, oracle

    root = Path(fixture).resolve()
    # This independent reader verifies the eight pinned digests before import.
    reference = oracle(root)
    project = ResearchProject.create(tmp_path / "10x.loci-study", "Filtered spot totals")
    for expected in reference["sections"]:
        folder = root / expected["section_id"]
        files = {role: folder / name for role, name in FILES.items()}
        source = project.register_source(
            files["hires_image"], expected["file_sha256"]["hires_image"], {"format": "PNG"}
        )
        request = {
            key: expected[key]
            for key in ("section_id", "sample_id", "library_id", "space_ranger_version")
        }
        section = spatial.dispatch(
            project,
            "import",
            dict(
                request,
                source_id=source["id"],
                matrix_path=str(files["matrix"]),
                positions_path=str(files["positions"]),
                scalefactors_path=str(files["scale_factors"]),
            ),
        )["section"]
        for feature in FEATURES:
            observed = {}
            for offset in range(0, expected["position_count"], 997):
                page = spatial.dispatch(
                    project,
                    "gene",
                    dict(
                        id=section["id"],
                        feature_id=feature,
                        limit=997,
                        offset=offset,
                    ),
                )
                observed.update((r["barcode"], (r["umi"], r["library_umi"])) for r in page["rows"])
            assert observed == {
                barcode: (row["umis"][feature], row["library_umi"])
                for barcode, row in expected["positions"].items()
            }


def test_portable_cytassist_originals_offline_save_as_and_reexport(inputs, tmp_path):
    import shutil
    import zipfile

    from loci_engine.research_interchange import export_project, import_project
    from loci_engine.research_session import clone_study
    from loci_engine.study_storage import inventory
    from loci_engine.workbench import Workbench

    project, req = inputs
    # Register the image through the actual native reader.
    image = tmp_path / "registered.png"
    shutil.copyfile(tmp_path / "hires.png", image)
    wb = Workbench(project)
    try:
        req["source_id"] = wb.import_native(str(image))["id"]
    finally:
        wb.close()
    section = spatial.import_section(project, req)["section"]
    expected_originals = sum(
        Path(req[role + "_path"]).stat().st_size for role in spatial.ROLE_LIMITS
    )
    expected_originals += image.stat().st_size
    archive = tmp_path / "study.zip"
    export_project(project, archive, include_cytassist=True)
    image.unlink()
    Path(req["matrix_path"]).unlink()
    # The linked inventory uses registrations even when the originals are offline.
    if os.scandir in os.supports_fd:
        linked = inventory(project.root)
        assert (
            linked["linked_inputs"]["known_bytes"]
            == expected_originals + (tmp_path / "hires.png").stat().st_size
        )
        assert linked["linked_inputs"]["unknown_sizes"] == 0
        assert linked["categories"]["originals"] == 0
        with project.connection() as db:
            db.execute("DROP TABLE cytassist_input_sizes")
        legacy = inventory(project.root)
        assert legacy["linked_inputs"]["unknown_sizes"] == 3
    with pytest.raises((ValueError, OSError)):
        export_project(project, tmp_path / "missing.zip", include_cytassist=True)
    assert not (tmp_path / "missing.zip").exists()
    with zipfile.ZipFile(archive) as z:
        names = [n for n in z.namelist() if n.startswith("cytassist-originals/")]
        assert len(names) == 4
        assert all(Path(n).stem == hashlib.sha256(z.read(n)).hexdigest() for n in names)
        assert all(str(tmp_path).encode() not in z.read(n) for n in z.namelist() if n not in names)
        forged = tmp_path / "changed.zip"
        with zipfile.ZipFile(forged, "w") as bad:
            for item in z.infolist():
                data = z.read(item)
                bad.writestr(item, bytes(len(data)) if item.filename.endswith(".h5") else data)
    with pytest.raises(ValueError, match="fingerprint"):
        import_project(forged, tmp_path / "bad")
    assert not (tmp_path / "bad").exists()
    # Rewriting the ZIP manifest cannot authorize an unregistered payload or waive
    # the requirement for a section's exact set of originals.
    from loci_engine.research_interchange import _zip_info

    for change in ("extra", "missing", "legacy"):
        tampered = tmp_path / f"{change}.zip"
        with zipfile.ZipFile(archive) as original, zipfile.ZipFile(tampered, "w") as changed:
            members = {n: original.read(n) for n in original.namelist() if n != "manifest.json"}
            manifest = json.loads(original.read("manifest.json"))
            if change == "extra":
                data = b"unused"
                digest = hashlib.sha256(data).hexdigest()
                name = f"cytassist-originals/{digest}.csv"
                members[name] = data
                manifest["members"].append(
                    dict(
                        path=name,
                        sha256=digest,
                        size_bytes=len(data),
                        media_type="application/octet-stream",
                    )
                )
                manifest["members"].sort(key=lambda m: m["path"])
            elif change == "missing":
                del members[names[0]]
                manifest["members"] = [m for m in manifest["members"] if m["path"] != names[0]]
            else:
                manifest.update(schema="loci.study-interchange/v2", raw_sources_included=False)
            for name, data in sorted(members.items()):
                changed.writestr(_zip_info(name), data)
            changed.writestr(_zip_info("manifest.json"), json.dumps(manifest))
        with pytest.raises(ValueError, match="original"):
            import_project(tampered, tmp_path / "bad")
        assert not (tmp_path / "bad").exists()
    restored = import_project(archive, tmp_path / "restored")
    clone = clone_study(restored, tmp_path / "copy.loci-study")
    restored.root.rename(tmp_path / "moved")
    if os.scandir in os.supports_fd:
        managed = inventory(clone.root)
        assert managed["categories"]["originals"] == expected_originals
        assert managed["linked_inputs"]["registrations"] == 1  # The unrelated first PNG.
        assert {row["sections"][0]["id"] for row in managed["largest_managed_originals"]} == {
            section["id"]
        }
    assert (
        spatial.query(clone, "lookup", dict(id=section["id"], feature_id="g1", barcode="A"))["umi"]
        == 9
    )
    assert export_project(clone, tmp_path / "again.zip", include_cytassist=True)[
        "raw_sources_included"
    ]


def test_indexed_and_cytassist_require_separate_inclusion_choices(inputs, tmp_path):
    from test_research_large import _fixture, _published

    from loci_engine.research_interchange import export_project, import_project

    _, reg = inputs
    wb, _, _, request, _, _ = _fixture(tmp_path / "indexed")
    try:
        _, _, result = _published(wb, request)
        png = wb.import_native(str(tmp_path / "hires.png"))
        section = spatial.import_section(wb.project, dict(reg, source_id=png["id"]))["section"]
        archive = tmp_path / "mixed.zip"
        with pytest.raises(ValueError, match="CytAssist"):
            export_project(wb.project, archive, include_indexed=True)
        with pytest.raises(ValueError, match="indexed result crops"):
            export_project(wb.project, archive, include_cytassist=True)
        assert not archive.exists()
        export_project(wb.project, archive, include_indexed=True, include_cytassist=True)
    finally:
        wb.close()
    restored = import_project(archive, tmp_path / "restored")
    assert restored.result(result["id"]) == result
    assert (
        spatial.query(restored, "lookup", dict(id=section["id"], feature_id="g1", barcode="A"))[
            "umi"
        ]
        == 9
    )


@pytest.mark.skipif(os.name != "nt", reason="Requires native NTFS handles and junctions")
def test_native_cytassist_rejects_links_and_holds_selected_input(tmp_path):
    from contextlib import ExitStack

    from local_links import directory_link

    folder = tmp_path / "组织"
    folder.mkdir()
    path = folder / "matrix.h5"
    data = bytes(range(256))
    path.write_bytes(data)
    with ExitStack() as stack:
        reader, signature = spatial.open_input(stack, path, len(data))
        assert reader.read() == data
        assert signature == spatial.signature(path, len(data))
        with pytest.raises(OSError):
            path.write_bytes(data[::-1])
    alias = tmp_path / "alias"
    directory_link(alias, folder)
    with pytest.raises(ValueError), ExitStack() as stack:
        spatial.open_input(stack, alias / path.name, len(data))
    assert path.read_bytes() == data


def test_cytassist_rechecks_same_size_overwrite_at_original_mtime(inputs):
    project, req = inputs
    sec = spatial.dispatch(project, "import", req)["section"]
    paths = {role: req[role + "_path"] for role in spatial.ROLE_LIMITS}
    spatial.verify_inputs(project, sec, paths)
    path = Path(paths["positions"])
    before = path.stat()
    data = path.read_bytes()
    changed = data.replace(b"B,1,0,0,22,14", b"B,1,0,0,21,14")
    assert changed != data and len(changed) == len(data)
    path.write_bytes(changed)
    os.utime(path, ns=(before.st_atime_ns, before.st_mtime_ns))
    with pytest.raises(ValueError, match="changed"):
        spatial.verify_inputs(project, sec, paths)


def test_count_survives_branched_history_and_portable_reopen(inputs, tmp_path, monkeypatch):
    from loci_engine import cytassist_counts
    from loci_engine.research_interchange import export_project, import_project
    from loci_engine.workbench import Workbench

    project, req = inputs
    image = tmp_path / "registered.png"
    image.write_bytes((tmp_path / "hires.png").read_bytes())
    wb = Workbench(project)
    try:
        source = wb.import_native(str(image))
        section = spatial.import_section(project, dict(req, source_id=source["id"]))["section"]
        sid = section["id"]
        binding = {k: section[k] for k in ("source_id", "source_sha256")}
        wb.execute(
            "annotate_source",
            dict(
                **binding,
                action="add",
                expected_revision=0,
                annotation_id=None,
                annotation=dict(
                    kind="rectangle",
                    z=0,
                    t=0,
                    label="Field",
                    color="#446677",
                    points=[dict(x=x, y=y) for x, y in [(7, 5), (60, 5), (60, 40), (7, 40)]],
                ),
            ),
        )
        region = spatial.dispatch(project, "regions", {"id": sid})["regions"][0]
        target = {k: region[k] for k in ("annotation_id", "annotation_revision", "region_sha256")}
        live = dict(id=sid, feature_id="g1", **target)
        result = spatial.dispatch(project, "region", live)
        assert [(r["barcode"], r["umi"]) for r in result["rows"]] == [
            ("A", 9),
            ("B", 0),
            ("X", None),
        ]
        assert result["rows"][1]["on_boundary"]
        ref = dict(target, count_sha256=result["count_sha256"])
        historical = dict(live, count_sha256=result["count_sha256"])
        view = dict(
            active=dict(id=sid, **binding),
            comparison=None,
            feature_id="g1",
            barcode="B",
            color_transform="per_10000",
            scale_scope="section",
            opacity=0.5,
            show_excluded=False,
            show_overlay=True,
            region=ref,
        )

        def save(revision, value):
            return spatial.dispatch(
                project, "save_view", dict(expected_revision=revision, view=value)
            )

        with pytest.raises(ValueError, match="count changed"):
            save(0, dict(view, region=dict(ref, count_sha256="1" * 64)))
        with monkeypatch.context() as patch:

            def changed(*args):
                raise ValueError("changed during save")

            patch.setattr(cytassist_counts, "verify_inputs", changed)
            with pytest.raises(ValueError, match="changed during save"):
                save(0, view)
        assert not project.documents(cytassist_counts.KIND)
        assert spatial.dispatch(project, "get_view", {})["revision"] == 0
        saved = save(0, view)
        with pytest.raises(ValueError, match="changed"):
            save(0, view)
        wb.execute("annotate_source", dict(**binding, action="undo", expected_revision=1))
        wb.execute(
            "annotate_source",
            dict(
                **binding,
                action="add",
                expected_revision=2,
                annotation_id=None,
                annotation=dict(
                    kind="polygon",
                    z=0,
                    t=0,
                    label="Field",
                    color="#446677",
                    points=[dict(x=x, y=y) for x, y in [(1, 1), (15, 1), (7, 23)]],
                ),
            ),
        )
    finally:
        wb.close()
    with pytest.raises(ValueError, match="changed"):
        spatial.dispatch(project, "region", live)
    with pytest.raises(ValueError, match="another section"):
        spatial.dispatch(project, "region", dict(historical, feature_id="g2"))
    assert spatial.dispatch(project, "get_view", {}) == saved
    assert spatial.dispatch(project, "region", historical) == result
    assert save(1, dict(view, opacity=0.2))["revision"] == 2
    assert len(project.documents(cytassist_counts.KIND)) == 1
    other = dict(view, feature_id="g2")
    del other["region"]
    save(2, other)
    assert spatial.dispatch(project, "regions", {"id": sid})["saved_counts"] == [
        dict(ref, feature_id="g1", label="Field", symbol="shared")
    ]
    save(3, view)
    archive = tmp_path / "with-count.zip"
    export_project(project, archive, include_cytassist=True)
    image.unlink()
    with pytest.raises(ValueError):
        spatial.dispatch(project, "region", historical)
    reopened = import_project(archive, tmp_path / "reopened")
    assert spatial.dispatch(reopened, "get_view", {})["view"] == view
    assert spatial.dispatch(reopened, "region", historical) == result
    with monkeypatch.context() as patch:
        used = reopened.database.stat().st_size + reopened.artifact_bytes_used()
        patch.setitem(reopened.meta, "disk_budget_bytes", used + 1)
        with pytest.raises(ValueError, match="storage budget"):
            spatial.dispatch(
                reopened, "save_view", dict(expected_revision=4, view=dict(view, opacity=0.9))
            )
        assert spatial.dispatch(reopened, "get_view", {}) == {"revision": 4, "view": view}
    dest = tmp_path / "original.json"
    spatial.dispatch(reopened, "region_export", dict(historical, **binding, destination=str(dest)))
    exported = json.loads(dest.read_text())
    assert exported["provenance"]["saved_count_sha256"] == ref["count_sha256"]
    assert exported["summary"] == result["summary"]
    (doc,) = reopened.documents(cytassist_counts.KIND)
    data = doc["data"]
    assert exported["provenance"]["saved_count_software"] == data["software"]
    data["count"]["members"][1][1] = False  # A boolean must never substitute for measured zero.
    data["record_sha256"] = spatial.digest([data["schema"], data["count"], data["software"]])
    with reopened.connection() as db:
        db.execute(
            "UPDATE documents SET record=? WHERE kind=?", (json.dumps(doc), cytassist_counts.KIND)
        )
    with pytest.raises(ValueError, match="original measurements"):
        spatial.dispatch(reopened, "region", historical)
    with pytest.raises(ValueError, match="original measurements"):
        export_project(reopened, tmp_path / "bad.zip", include_cytassist=True)
    assert not (tmp_path / "bad.zip").exists()
