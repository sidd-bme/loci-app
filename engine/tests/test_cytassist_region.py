"""Focused unit, boundary, security, budget, and local 10x fixture checks for SPATIAL-07."""

from __future__ import annotations

import csv
import hashlib
import json
import math
import os
from fractions import Fraction
from pathlib import Path

import h5py
import numpy as np
import pytest
from PIL import Image

from loci_engine import cytassist_region as region_mod
from loci_engine import research_cytassist as spatial
from loci_engine.cytassist_region import ExactPolygonSelector
from loci_engine.research_project import ResearchProject
from loci_engine.research_rpc import dispatch_research
from loci_engine.workbench import Workbench

HEADER = ",".join(spatial.COLUMNS)
LOCAL_CYTASSIST_ROOT = os.environ.get("LOCI_QA_CYTASSIST_ROOT")
PINNED_FIXTURE_SHA256 = {
    "section-1": {
        "filtered_feature_bc_matrix.h5": (
            "aaf724eba5940e66c00b78d667ec8ac23ac461ff0cd43152c836c2510c1de40b"
        ),
        "spatial/tissue_positions.csv": (
            "241f32421bb72eda1999ae042e9e9d9967029db822023ee98608650e99ba2b95"
        ),
        "spatial/scalefactors_json.json": (
            "a73f4078b69550c0d9098fb7e7c4ff0d617a22cb653de4ad41630d9e337a5c71"
        ),
        "spatial/tissue_hires_image.png": (
            "443c367fdde1bc99dbd4ce2d5da18074cb8785c9a55ff2bbbb1a05c85e7c0274"
        ),
    },
    "section-2": {
        "filtered_feature_bc_matrix.h5": (
            "74f8abbad5888adece2faacc0ef624dc1c55da4a09125c8795e1506508950a3b"
        ),
        "spatial/tissue_positions.csv": (
            "d964880808040227fa61b12f11516d56bb2617a1cee8973d54e3dc46e87232b1"
        ),
        "spatial/scalefactors_json.json": (
            "a8d8f10004b8cc5d341188efc2a7e277bb89f974d5bf93399e0a9195bf66d6c7"
        ),
        "spatial/tissue_hires_image.png": (
            "4c225373a4877babc4d99ecf5cb13166c02a5a53263704a989ae64a775d01d25"
        ),
    },
}


def _file_sha256(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def _write_h5(
    path: Path,
    library_id: str,
    features: list[tuple[str, str]],
    barcode_counts: dict[str, dict[str, int]],
) -> None:
    barcodes = list(barcode_counts)
    nf = len(features)
    ns = len(barcodes)
    indptr = [0]
    indices: list[int] = []
    data: list[int] = []
    id_to_row = {fid: idx for idx, (fid, _) in enumerate(features)}
    for bc in barcodes:
        col_entries = sorted(
            (id_to_row[fid], umi) for fid, umi in barcode_counts[bc].items() if umi > 0
        )
        for row_idx, umi in col_entries:
            indices.append(row_idx)
            data.append(umi)
        indptr.append(len(data))

    with h5py.File(path, "w") as hdf:
        hdf.attrs.update(software_version="spaceranger-2.1.0", filetype="matrix", version=2)
        hdf.attrs["library_ids"] = np.array([library_id.encode("utf-8")])
        hdf.attrs["chemistry_description"] = "Visium V4 Slide"
        m = hdf.create_group("matrix")
        m["shape"] = np.asarray([nf, ns], dtype=np.int32)
        m["data"] = np.asarray(data, dtype=np.int32)
        m["indices"] = np.asarray(indices, dtype=np.int32)
        m["indptr"] = np.asarray(indptr, dtype=np.int64)
        m["barcodes"] = np.asarray([bc.encode("utf-8") for bc in barcodes])
        fg = m.create_group("features")
        fg["id"] = np.asarray([fid.encode("utf-8") for fid, _ in features])
        fg["name"] = np.asarray([sym.encode("utf-8") for _, sym in features])
        fg["feature_type"] = np.asarray([b"Gene Expression"] * nf)


def _add_annotation(
    workbench: Workbench,
    source_id: str,
    source_sha256: str,
    expected_revision: int,
    kind: str,
    points: list[dict[str, float]],
    label: str = "",
) -> dict:
    return workbench.execute(
        "annotate_source",
        {
            "source_id": source_id,
            "source_sha256": source_sha256,
            "expected_revision": expected_revision,
            "action": "add",
            "annotation": {
                "kind": kind,
                "points": points,
                "label": label,
                "color": "#ffd36a",
                "z": 0,
                "t": 0,
            },
            "annotation_id": None,
        },
    )


def _independent_membership(vertices, x, y):
    x, y = Fraction(x), Fraction(y)
    ring = [(Fraction(px), Fraction(py)) for px, py in vertices]
    crossings = 0
    for (ax, ay), (bx, by) in zip(ring, ring[1:] + ring[:1], strict=True):
        if ay == by:
            if y == ay and min(ax, bx) <= x <= max(ax, bx):
                return True, True
            continue
        if min(ay, by) <= y <= max(ay, by):
            intersect_x = ax + (y - ay) * (bx - ax) / (by - ay)
            if x == intersect_x:
                return True, True
            if y != max(ay, by) and x < intersect_x:
                crossings += 1
    return crossings % 2 == 1, False


def test_asymmetric_boundary_just_outside_and_vertex_rays():
    vertices = [(10.0, 20.0), (40.0, 35.0), (52.0, 65.0), (28.0, 50.0), (10.0, 62.0)]
    # Asymmetric concave polygon, exact slanted edge, adjacent float64 values, and vertex rays.
    cases = [
        ((10.0, 20.0), (True, True)),
        ((28.0, 50.0), (True, True)),
        ((25.0, 27.5), (True, True)),
        ((27.5, 25.0), (False, False)),
        ((25.0, math.nextafter(27.5, -math.inf)), (False, False)),
        ((25.0, math.nextafter(27.5, math.inf)), (True, False)),
        ((math.nextafter(10.0, -math.inf), 40.0), (False, False)),
        ((10.0, 40.0), (True, True)),
        ((math.nextafter(10.0, math.inf), 40.0), (True, False)),
        ((20.0, 50.0), (True, False)),
        ((35.0, 50.0), (True, False)),
        ((28.0, 56.0), (False, False)),
    ]
    for ring in (vertices, vertices[::-1]):
        xy = np.asarray([p for p, _ in cases])
        selected, boundary = ExactPolygonSelector(ring).classify_many(*xy.T)
        assert list(zip(selected, boundary, strict=True)) == [expected for _, expected in cases]
    for bad in (math.nan, math.inf, -math.inf):
        with pytest.raises(ValueError, match="finite"):
            ExactPolygonSelector(vertices).classify_many(np.array([bad]), np.array([40.0]))
        with pytest.raises(ValueError, match="finite"):
            ExactPolygonSelector(vertices + [(3.0, bad)])


def test_region_rpc_two_sections_repeated_barcodes_states_stale_and_export(tmp_path, monkeypatch):
    study_dir = tmp_path / "study.loci-study"
    ext_dir = tmp_path / "external"
    out_dir = tmp_path / "exports"
    ext_dir.mkdir()
    out_dir.mkdir()

    project = ResearchProject.create(study_dir, "CytAssist Regions")

    # Section 1 PNG (120 x 90) and Section 2 PNG (110 x 100) — distinct frames and scales!
    png1 = ext_dir / "sec1.png"
    png2 = ext_dir / "sec2.png"
    Image.new("RGB", (120, 90), (220, 200, 210)).save(png1)
    Image.new("RGB", (110, 100), (210, 215, 225)).save(png2)
    wb_init = Workbench(project)
    try:
        src1 = wb_init.import_native(str(png1))
        src2 = wb_init.import_native(str(png2))
    finally:
        wb_init.close()

    # Section 1: hires_scale = 0.25 (exact unrounded coords).
    # - SHARED-1: in_tissue=1, (col=60, row=80) -> (15.0, 20.0) ON BOUNDARY vertex, umi=17
    # - ZERO-1:   in_tissue=1, (col=100, row=120) -> (25.0, 30.0) INSIDE, umi=0 (measured zero)
    # - EXCL-IN:  in_tissue=0, (col=108, row=128) -> (27.0, 32.0) INSIDE, excluded (umi=None)
    # - JUST-OUT: in_tissue=1, (col=59, row=80) -> (14.75, 20.0) JUST OUTSIDE x=15.0, umi=99
    # - FAR-OUT:  in_tissue=0, (col=-40, row=300) -> (-10.0, 75.0) signed excluded outside
    pos1 = ext_dir / "pos1.csv"
    pos1.write_text(
        HEADER
        + "\n"
        + "\n".join(
            [
                "SHARED-1,1,0,0,80,60",
                "ZERO-1,1,0,1,120,100",
                "EXCL-IN,0,0,2,128,108",
                "JUST-OUT,1,1,0,80,59",
                "FAR-OUT,0,1,1,300,-40",
            ]
        )
        + "\n"
    )
    sf1 = ext_dir / "sf1.json"
    sf1.write_text('{"tissue_hires_scalef":0.25,"spot_diameter_fullres":24.0}')
    h5_1 = ext_dir / "mat1.h5"
    _write_h5(
        h5_1,
        "LIB_A1",
        [("ENSG0001", "GeneA"), ("ENSG0002", "GeneB")],
        {
            "SHARED-1": {"ENSG0001": 17, "ENSG0002": 3},
            "ZERO-1": {"ENSG0001": 0, "ENSG0002": 5},
            "JUST-OUT": {"ENSG0001": 99, "ENSG0002": 1},
        },
    )

    # Section 2: reuses "SHARED-1" and "ZERO-1" at distinct coordinates and counts.
    pos2 = ext_dir / "pos2.csv"
    pos2.write_text(
        HEADER
        + "\n"
        + "\n".join(
            [
                "SHARED-1,1,0,0,100,140",  # scale 0.5 -> (x=70.0, y=50.0), umi=421
                "ZERO-1,1,0,1,40,44",  # scale 0.5 -> (x=22.0, y=20.0), umi=88
            ]
        )
        + "\n"
    )
    sf2 = ext_dir / "sf2.json"
    sf2.write_text('{"tissue_hires_scalef":0.5,"spot_diameter_fullres":18.0}')
    h5_2 = ext_dir / "mat2.h5"
    _write_h5(
        h5_2,
        "LIB_D1",
        [("ENSG0001", "GeneA")],
        {
            "SHARED-1": {"ENSG0001": 421},
            "ZERO-1": {"ENSG0001": 88},
        },
    )

    def rpc(action: str, **kwargs):
        return dispatch_research(
            f"research_cytassist_{action}", {"project": str(study_dir), **kwargs}
        )

    sec1 = rpc(
        "import",
        source_id=src1["id"],
        library_id="LIB_A1",
        section_id="A1",
        sample_id="Mouse_Brain_1",
        space_ranger_version="2.1.0",
        matrix_path=str(h5_1),
        positions_path=str(pos1),
        scalefactors_path=str(sf1),
    )["section"]
    sec2 = rpc(
        "import",
        source_id=src2["id"],
        library_id="LIB_D1",
        section_id="D1",
        sample_id="Mouse_Brain_2",
        space_ranger_version="2.1.0",
        matrix_path=str(h5_2),
        positions_path=str(pos2),
        scalefactors_path=str(sf2),
    )["section"]

    # Initially no annotations exist (revision 0).
    assert rpc("regions", id=sec1["id"]) == {
        "id": sec1["id"],
        "source_id": src1["id"],
        "source_sha256": src1["sha256"],
        "annotation_revision": 0,
        "coordinate_space": "level0-pixel-edges",
        "regions": [],
    }

    wb = Workbench(ResearchProject(study_dir))
    try:
        # Add a line annotation (revision 1) — must NOT appear as an eligible spatial region,
        # and querying it directly must be refused.
        rev1 = _add_annotation(
            wb,
            src1["id"],
            src1["sha256"],
            0,
            "line",
            [{"x": 10.0, "y": 10.0}, {"x": 50.0, "y": 50.0}],
            "transect-line",
        )
        line_id = rev1["annotations"][0]["id"]
        listed_rev1 = rpc("regions", id=sec1["id"])
        assert listed_rev1["annotation_revision"] == 1
        assert listed_rev1["regions"] == []
        with pytest.raises(ValueError, match="rectangle or simple polygon"):
            rpc(
                "region",
                id=sec1["id"],
                feature_id="ENSG0001",
                annotation_id=line_id,
                annotation_revision=1,
                region_sha256="0" * 64,
            )

        # Add an asymmetric polygon on Section 1 (revision 2) with exact vertex at (15.0, 20.0)
        # so SHARED-1 is ON BOUNDARY, ZERO-1 & EXCL-IN are INSIDE, and JUST-OUT is OUTSIDE.
        poly_points = [
            {"x": 15.0, "y": 20.0},
            {"x": 42.0, "y": 22.0},
            {"x": 36.0, "y": 48.0},
            {"x": 15.0, "y": 40.0},
        ]
        rev2 = _add_annotation(
            wb, src1["id"], src1["sha256"], 1, "polygon", poly_points, "Asymmetric cortex ROI"
        )
        poly_id = rev2["annotations"][1]["id"]

        # Add a rectangle on Section 2 (revision 1 on src2) selecting SHARED-1 (umi=421) only.
        sec2_rect = [
            {"x": 60.0, "y": 40.0},
            {"x": 80.0, "y": 40.0},
            {"x": 80.0, "y": 60.0},
            {"x": 60.0, "y": 60.0},
        ]
        rev_s2 = _add_annotation(
            wb, src2["id"], src2["sha256"], 0, "rectangle", sec2_rect, "Sec2 box"
        )
        sec2_rect_id = rev_s2["annotations"][0]["id"]
    finally:
        wb.close()

    listed_s1 = rpc("regions", id=sec1["id"])
    assert listed_s1["annotation_revision"] == 2
    assert len(listed_s1["regions"]) == 1
    reg_s1 = listed_s1["regions"][0]
    assert reg_s1["annotation_id"] == poly_id
    assert reg_s1["kind"] == "polygon"

    # Evaluate Section 1 region for ENSG0001.
    eval_s1 = rpc(
        "region",
        id=sec1["id"],
        feature_id="ENSG0001",
        annotation_id=poly_id,
        annotation_revision=2,
        region_sha256=reg_s1["region_sha256"],
    )
    assert eval_s1["state"] == "measured"
    assert eval_s1["symbol"] == "GeneA"
    assert eval_s1["summary"] == {
        "position_count": 5,
        "selected_position_count": 3,
        "selected_in_tissue_count": 2,
        "positive_spots": 1,
        "zero_spots": 1,
        "selected_excluded_count": 1,
        "not_selected_count": 2,
        "not_selected_in_tissue_count": 1,
        "not_selected_excluded_count": 1,
        "total_umi": 17,
    }
    by_bc = {row["barcode"]: row for row in eval_s1["rows"]}
    assert set(by_bc) == {"EXCL-IN", "SHARED-1", "ZERO-1"}
    assert by_bc["SHARED-1"]["on_boundary"] is True
    assert by_bc["SHARED-1"]["umi"] == 17
    assert by_bc["SHARED-1"]["selection_state"] == "selected_measured"
    assert by_bc["ZERO-1"]["on_boundary"] is False
    assert by_bc["ZERO-1"]["umi"] == 0
    assert by_bc["ZERO-1"]["state"] == "measured"
    assert by_bc["EXCL-IN"]["umi"] is None
    assert by_bc["EXCL-IN"]["state"] == "excluded"
    assert by_bc["EXCL-IN"]["selection_state"] == "selected_excluded"

    # Repeated barcode isolation: Section 2 gets SHARED-1 with umi=421 at (70.0, 50.0).
    eval_s2 = rpc(
        "region",
        id=sec2["id"],
        feature_id="ENSG0001",
        annotation_id=sec2_rect_id,
        annotation_revision=1,
        region_sha256=rpc("regions", id=sec2["id"])["regions"][0]["region_sha256"],
    )
    assert [r["barcode"] for r in eval_s2["rows"]] == ["SHARED-1"]
    assert eval_s2["rows"][0]["umi"] == 421
    assert (eval_s2["rows"][0]["x"], eval_s2["rows"][0]["y"]) == (70.0, 50.0)

    region_query = {
        "id": sec1["id"],
        "feature_id": "ENSG0001",
        "annotation_id": poly_id,
        "annotation_revision": 2,
        "region_sha256": reg_s1["region_sha256"],
    }
    with monkeypatch.context() as budget:
        budget.setattr(spatial, "_ADMITTED_CATALOGS", set())
        budget.setattr(spatial, "CATALOG_OBJECT_BUDGET", 1)
        with pytest.raises(ValueError, match="working budget"):
            rpc("region", **region_query)
        destination = out_dir / "over-budget.json"
        with pytest.raises(ValueError, match="working budget"):
            rpc(
                "region_export",
                **region_query,
                source_id=src1["id"],
                source_sha256=src1["sha256"],
                destination=str(destination),
            )
        assert not destination.exists()
    with pytest.raises(ValueError, match="geometry or revision changed"):
        rpc("region", **(region_query | {"region_sha256": "0" * 64}))
    disconnected = h5_1.with_suffix(".offline")
    h5_1.rename(disconnected)
    try:
        with pytest.raises(spatial.SpatialInputUnavailable):
            rpc("region", **region_query)
        failed_destination = out_dir / "offline.json"
        with pytest.raises(spatial.SpatialInputUnavailable):
            rpc(
                "region_export",
                **region_query,
                source_id=src1["id"],
                source_sha256=src1["sha256"],
                destination=str(failed_destination),
            )
        assert not failed_destination.exists()
    finally:
        disconnected.rename(h5_1)

    # Wrong section / cross-section annotation ID must be refused!
    with pytest.raises(ValueError, match="does not exist on this section"):
        rpc(
            "region",
            id=sec1["id"],
            feature_id="ENSG0001",
            annotation_id=sec2_rect_id,
            annotation_revision=2,
            region_sha256="0" * 64,
        )

    # Missing feature is distinguished on query and refused on export!
    missing = rpc(
        "region",
        id=sec1["id"],
        feature_id="ENSG_MISSING",
        annotation_id=poly_id,
        annotation_revision=2,
        region_sha256=reg_s1["region_sha256"],
    )
    assert missing["state"] == "missing_feature"
    assert missing["symbol"] is None
    assert missing["summary"] is None
    assert missing["rows"] == []
    with pytest.raises(ValueError, match="not present"):
        rpc(
            "region_export",
            id=sec1["id"],
            source_id=src1["id"],
            source_sha256=src1["sha256"],
            feature_id="ENSG_MISSING",
            annotation_id=poly_id,
            annotation_revision=2,
            region_sha256=reg_s1["region_sha256"],
            destination=str(out_dir / "missing.json"),
        )
    assert not (out_dir / "missing.json").exists()

    # Valid guarded atomic export on Section 1.
    export_file = out_dir / "cytassist-region-counts.json"
    receipt = rpc(
        "region_export",
        id=sec1["id"],
        source_id=src1["id"],
        source_sha256=src1["sha256"],
        feature_id="ENSG0001",
        annotation_id=poly_id,
        annotation_revision=2,
        region_sha256=reg_s1["region_sha256"],
        destination=str(export_file),
    )
    assert receipt["schema"] == region_mod.RECEIPT_SCHEMA
    assert receipt["basename"] == "cytassist-region-counts.json"
    assert receipt["sha256"] == _file_sha256(export_file)
    assert receipt["selected_in_tissue_count"] == 2
    assert receipt["selected_excluded_count"] == 1
    assert receipt["total_umi"] == 17

    raw_exported = export_file.read_text(encoding="utf-8")
    for forbidden in (str(tmp_path), str(study_dir), str(ext_dir), str(h5_1)):
        assert forbidden not in raw_exported

    exported = json.loads(raw_exported)
    assert exported["schema"] == region_mod.EXPORT_SCHEMA
    assert exported["provenance"]["section"]["microns_per_pixel"] is None
    assert exported["provenance"]["section"]["input_sha256"]["histology"] == src1["sha256"]
    assert exported["provenance"]["region"]["source_annotations_revision"] == 2
    assert exported["provenance"]["region"]["region_sha256"] == reg_s1["region_sha256"]
    assert exported["provenance"]["region"]["points"] == poly_points
    assert exported["dictionary"]["inclusion_rule"]["id"] == region_mod.INCLUSION_RULE
    assert exported["summary"] == eval_s1["summary"]
    interp = eval_s1["interpretation"]
    assert interp["covered_positions"] == 3
    assert interp["occupied_in_tissue_spots"] == 2
    assert interp["excluded_off_tissue_positions"] == 1
    assert interp["raw_feature_umi"] == 17
    assert interp["region_library_umi"] == 25
    assert interp["mean_umi_per_in_tissue_spot"] == pytest.approx(8.5)
    assert interp["compositional_per_10k_region"] == pytest.approx(6800.0)
    assert interp["calibrated_area_um2"] is None
    assert interp["area_density_umi_per_um2"] is None
    assert "compositional" in interp["compositional_basis"].lower()
    assert exported["interpretation"] == interp
    assert [
        (o["barcode"], o["umi"], o["state"], o["on_boundary"]) for o in exported["observations"]
    ] == [
        ("EXCL-IN", None, "excluded", False),
        ("SHARED-1", 17, "measured", True),
        ("ZERO-1", 0, "measured", False),
    ]

    # Atomic no-overwrite: second export to same destination refuses and preserves original bytes.
    original_bytes = export_file.read_bytes()
    with pytest.raises(ValueError, match="already exists"):
        rpc(
            "region_export",
            id=sec1["id"],
            source_id=src1["id"],
            source_sha256=src1["sha256"],
            feature_id="ENSG0002",
            annotation_id=poly_id,
            annotation_revision=2,
            region_sha256=reg_s1["region_sha256"],
            destination=str(export_file),
        )
    assert export_file.read_bytes() == original_bytes

    # Unsafe destinations refused fail-closed.
    symlink_dir = tmp_path / "linked-out"
    symlink_dir.symlink_to(out_dir)
    for bad_dest in [
        "relative.json",
        str(study_dir / "inside-study.json"),
        str(symlink_dir / "via-symlink.json"),
        str(out_dir / "CON.json"),
        str(out_dir / ".hidden.json"),
        str(out_dir / "not-json.txt"),
        str(out_dir / "bad\nname.json"),
    ]:
        with pytest.raises(ValueError):
            rpc(
                "region_export",
                id=sec1["id"],
                source_id=src1["id"],
                source_sha256=src1["sha256"],
                feature_id="ENSG0001",
                annotation_id=poly_id,
                annotation_revision=2,
                region_sha256=reg_s1["region_sha256"],
                destination=bad_dest,
            )

    # Stale annotation refusal: adding another annotation bumps revision 2 -> 3.
    wb2 = Workbench(ResearchProject(study_dir))
    try:
        _add_annotation(
            wb2,
            src1["id"],
            src1["sha256"],
            2,
            "rectangle",
            [
                {"x": 20.0, "y": 25.0},
                {"x": 30.0, "y": 25.0},
                {"x": 30.0, "y": 35.0},
                {"x": 20.0, "y": 35.0},
            ],
            "Updated ROI",
        )
    finally:
        wb2.close()

    with pytest.raises(ValueError, match="annotations changed"):
        rpc(
            "region",
            id=sec1["id"],
            feature_id="ENSG0001",
            annotation_id=poly_id,
            annotation_revision=2,
            region_sha256=reg_s1["region_sha256"],
        )
    stale_dest = out_dir / "stale-should-not-exist.json"
    with pytest.raises(ValueError, match="annotations changed"):
        rpc(
            "region_export",
            id=sec1["id"],
            source_id=src1["id"],
            source_sha256=src1["sha256"],
            feature_id="ENSG0001",
            annotation_id=poly_id,
            annotation_revision=2,
            region_sha256=reg_s1["region_sha256"],
            destination=str(stale_dest),
        )
    assert not stale_dest.exists()

    # An empty (but valid) measured region retains its identity and exports zero rows.
    fresh_regions = rpc("regions", id=sec1["id"])["regions"]
    assert fresh_regions[0]["region_sha256"] != reg_s1["region_sha256"]
    wb3 = Workbench(ResearchProject(study_dir))
    try:
        _add_annotation(
            wb3,
            src1["id"],
            src1["sha256"],
            3,
            "rectangle",
            [{"x": 1, "y": 2}, {"x": 3, "y": 2}, {"x": 3, "y": 4}, {"x": 1, "y": 4}],
            "Empty ROI",
        )
    finally:
        wb3.close()
    empty = rpc("regions", id=sec1["id"])["regions"][-1]
    empty_query = region_query | {
        key: empty[key] for key in ("annotation_id", "annotation_revision", "region_sha256")
    }
    empty_eval = rpc("region", **empty_query)
    assert empty_eval["state"] == "measured"
    assert empty_eval["rows"] == []
    assert empty_eval["summary"]["total_umi"] == 0
    assert empty_eval["summary"]["not_selected_count"] == 5
    empty_file = out_dir / "empty.json"
    rpc(
        "region_export",
        **empty_query,
        source_id=src1["id"],
        source_sha256=src1["sha256"],
        destination=str(empty_file),
    )
    assert json.loads(empty_file.read_bytes())["observations"] == []

    # Wrong grid / tampered annotation dimensions must be refused fail-closed.
    with project.connection() as db:
        row = db.execute(
            "SELECT record FROM documents WHERE kind='annotations' AND id=?", (src1["id"],)
        ).fetchone()
        tampered = json.loads(row[0])
        tampered["data"]["dimensions"]["x"] = 999
        db.execute(
            "UPDATE documents SET record=? WHERE kind='annotations' AND id=?",
            (json.dumps(tampered), src1["id"]),
        )
    with pytest.raises(ValueError, match="grid|dimensions|inconsistent|matches"):
        rpc("regions", id=sec1["id"])


def test_maximum_polygon_positions_and_vertex_ray_ambiguity(monkeypatch):
    n_verts = region_mod.MAX_REGION_VERTICES
    angles = np.linspace(0.0, 2.0 * math.pi, n_verts, endpoint=False)
    radii = np.where(np.arange(n_verts) % 2 == 0, 800.0, 760.0)
    vertices = [
        (1000.0 + float(r * math.cos(theta)), 1000.0 + float(r * math.sin(theta)))
        for r, theta in zip(radii, angles, strict=True)
    ]
    selector = ExactPolygonSelector(vertices)
    rng = np.random.default_rng(42)
    xs = rng.uniform(200.0, 1800.0, size=region_mod.MAX_REGION_POSITIONS)
    # Every row shares the height of a vertex. These ray ties must not trigger
    # an exact scan of the entire polygon per spot.
    ys = np.full_like(xs, vertices[0][1])
    xs[:10], ys[:10] = np.asarray(vertices[:10]).T
    calls = 0
    orient = region_mod._exact_orientation

    def counted(*points):
        nonlocal calls
        calls += 1
        return orient(*points)

    monkeypatch.setattr(region_mod, "_exact_orientation", counted)
    inc, bnd = selector.classify_many(xs, ys)
    assert 0 < calls < 100
    assert np.all(inc[:10]) and np.all(bnd[:10])
    for idx in range(0, 500, 20):
        assert (bool(inc[idx]), bool(bnd[idx])) == _independent_membership(
            vertices, float(xs[idx]), float(ys[idx])
        )
    with pytest.raises(ValueError, match="budget"):
        ExactPolygonSelector(vertices + [(1800.0, 1001.0)])
    with pytest.raises(ValueError, match="budget"):
        selector.classify_many(
            np.zeros(region_mod.MAX_REGION_POSITIONS + 1),
            np.zeros(region_mod.MAX_REGION_POSITIONS + 1),
        )


@pytest.mark.skipif(
    not LOCAL_CYTASSIST_ROOT,
    reason="Local 10x CytAssist public fixtures are not provisioned on this machine",
)
def test_public_10x_cytassist_two_sections_bounded_region_oracle(tmp_path):
    fixture_root = Path(LOCAL_CYTASSIST_ROOT)
    # Verify pinned original bytes BEFORE touching anything (read-only guarantee).
    spatial._VERIFIED.clear()
    for section_name, expected_files in PINNED_FIXTURE_SHA256.items():
        for rel_path, expected_sha in expected_files.items():
            assert _file_sha256(fixture_root / section_name / rel_path) == expected_sha

    study_dir = tmp_path / "public-10x-region.loci-study"
    export_dir = tmp_path / "exports"
    export_dir.mkdir()
    ResearchProject.create(study_dir, "Public 10x Region Check")
    feature_id = "ENSMUSG00000070570"  # Slc17a7

    def independent_region_oracle(
        section_dir: Path, poly: list[tuple[float, float]]
    ) -> tuple[dict[str, int], dict[str, tuple[bool, bool, int | None, float, float]]]:
        scale = json.loads((section_dir / "spatial/scalefactors_json.json").read_text())[
            "tissue_hires_scalef"
        ]
        with h5py.File(section_dir / "filtered_feature_bc_matrix.h5", "r") as hdf:
            m = hdf["matrix"]
            barcodes = m["barcodes"].asstr()[:].tolist()
            fids = m["features/id"].asstr()[:].tolist()
            target_row = fids.index(feature_id)
            indptr = m["indptr"][:]
            indices = m["indices"][:]
            data = m["data"][:]
            umi_by_bc: dict[str, int] = {}
            for col_i, bc in enumerate(barcodes):
                s, e = int(indptr[col_i]), int(indptr[col_i + 1])
                col_rows = indices[s:e]
                pos_match = np.flatnonzero(col_rows == target_row)
                umi_by_bc[bc] = int(data[s + int(pos_match[0])]) if pos_match.size else 0

        selected: dict[str, tuple[bool, bool, int | None, float, float]] = {}
        pos_spots = zero_spots = excl_spots = not_sel = total_umi = 0
        with (section_dir / "spatial/tissue_positions.csv").open(newline="", encoding="utf-8") as f:
            for row in csv.DictReader(f):
                bc = row["barcode"]
                in_tissue = row["in_tissue"] == "1"
                c = int(row["pxl_col_in_fullres"])
                r = int(row["pxl_row_in_fullres"])
                x = c * scale
                y = r * scale
                inside, on_bnd = _independent_membership(poly, x, y)
                if not inside:
                    not_sel += 1
                    continue
                if in_tissue:
                    u = umi_by_bc[bc]
                    if u > 0:
                        pos_spots += 1
                    else:
                        zero_spots += 1
                    total_umi += u
                else:
                    u = None
                    excl_spots += 1
                selected[bc] = (in_tissue, on_bnd, u, x, y)
        return (
            {
                "positive_spots": pos_spots,
                "zero_spots": zero_spots,
                "selected_excluded_count": excl_spots,
                "not_selected_count": not_sel,
                "total_umi": total_umi,
            },
            selected,
        )

    section_results = []
    for idx in (1, 2):
        sec_name = f"section-{idx}"
        sec_dir = fixture_root / sec_name
        png_path = sec_dir / "spatial/tissue_hires_image.png"
        wb_imp = Workbench(ResearchProject(study_dir))
        try:
            src = wb_imp.import_native(str(png_path))
        finally:
            wb_imp.close()
        imported = dispatch_research(
            "research_cytassist_import",
            {
                "project": str(study_dir),
                "source_id": src["id"],
                "library_id": f"CytAssist_FFPE_Mouse_Brain_Rep{idx}",
                "section_id": sec_name,
                "sample_id": f"Coronal section {idx}",
                "space_ranger_version": "2.0.0",
                "matrix_path": str(sec_dir / "filtered_feature_bc_matrix.h5"),
                "positions_path": str(sec_dir / "spatial/tissue_positions.csv"),
                "scalefactors_path": str(sec_dir / "spatial/scalefactors_json.json"),
            },
        )["section"]

        # Find one real in-tissue spot near the tissue margin to anchor a polygon vertex
        # right on its exact (x, y) centre so boundary inclusion, positive, zero, and
        # excluded off-tissue positions are all exercised on the real 10x slide!
        page0 = dispatch_research(
            "research_cytassist_gene",
            {
                "project": str(study_dir),
                "id": imported["id"],
                "feature_id": feature_id,
                "offset": 0,
                "limit": 500,
            },
        )
        anchor = next(
            r
            for r in page0["rows"]
            if r["in_tissue"] and 250 < r["x"] < 1400 and 250 < r["y"] < 1500
        )
        poly_tuples = [
            (anchor["x"], anchor["y"]),
            (min(imported["width"] - 10.0, anchor["x"] + 520.0), max(10.0, anchor["y"] - 180.0)),
            (
                min(imported["width"] - 10.0, anchor["x"] + 610.0),
                min(imported["height"] - 10.0, anchor["y"] + 470.0),
            ),
            (max(10.0, anchor["x"] - 140.0), min(imported["height"] - 10.0, anchor["y"] + 390.0)),
        ]
        wb = Workbench(ResearchProject(study_dir))
        try:
            ann_receipt = _add_annotation(
                wb,
                src["id"],
                src["sha256"],
                0,
                "polygon",
                [{"x": px, "y": py} for px, py in poly_tuples],
                f"ROI {sec_name}",
            )
            ann_id = ann_receipt["annotations"][0]["id"]
        finally:
            wb.close()

        reg_list = dispatch_research(
            "research_cytassist_regions", {"project": str(study_dir), "id": imported["id"]}
        )
        reg_sha = reg_list["regions"][0]["region_sha256"]

        evaluated = dispatch_research(
            "research_cytassist_region",
            {
                "project": str(study_dir),
                "id": imported["id"],
                "feature_id": feature_id,
                "annotation_id": ann_id,
                "annotation_revision": 1,
                "region_sha256": reg_sha,
            },
        )
        out_path = export_dir / f"{sec_name}-slc17a7-region.json"
        receipt = dispatch_research(
            "research_cytassist_region_export",
            {
                "project": str(study_dir),
                "id": imported["id"],
                "source_id": src["id"],
                "source_sha256": src["sha256"],
                "feature_id": feature_id,
                "annotation_id": ann_id,
                "annotation_revision": 1,
                "region_sha256": reg_sha,
                "destination": str(out_path),
            },
        )
        exported = json.loads(out_path.read_text(encoding="utf-8"))
        oracle_summary, oracle_rows = independent_region_oracle(sec_dir, poly_tuples)

        for key, val in oracle_summary.items():
            assert evaluated["summary"][key] == val
            assert exported["summary"][key] == val
        assert evaluated["summary"]["positive_spots"] > 0
        assert evaluated["summary"]["zero_spots"] > 0
        assert evaluated["summary"]["selected_excluded_count"] > 0

        assert len(exported["observations"]) == len(oracle_rows)
        anchor_found = False
        for obs in exported["observations"]:
            exp_tissue, exp_bnd, exp_umi, exp_x, exp_y = oracle_rows[obs["barcode"]]
            assert obs["in_tissue"] is exp_tissue
            assert obs["on_boundary"] is exp_bnd
            assert obs["umi"] == exp_umi
            assert obs["x"] == exp_x
            assert obs["y"] == exp_y
            if obs["barcode"] == anchor["barcode"]:
                anchor_found = True
                assert obs["on_boundary"] is True
        assert anchor_found
        assert receipt["total_umi"] == oracle_summary["total_umi"]
        section_results.append((imported, exported))

    # Confirm distinct frames and section-scoped observations across the two real 10x sections.
    assert section_results[0][0]["id"] != section_results[1][0]["id"]
    bcs_1 = {o["barcode"]: o for o in section_results[0][1]["observations"]}
    bcs_2 = {o["barcode"]: o for o in section_results[1][1]["observations"]}
    shared_selected = set(bcs_1) & set(bcs_2)
    for bc in shared_selected:
        assert (bcs_1[bc]["x"], bcs_1[bc]["y"]) != (bcs_2[bc]["x"], bcs_2[bc]["y"])
        assert bcs_1[bc]["library_id"] != bcs_2[bc]["library_id"]

    # Re-verify pinned original bytes AFTER the test (zero mutation of raw sample data).
    for section_name, expected_files in PINNED_FIXTURE_SHA256.items():
        for rel_path, expected_sha in expected_files.items():
            assert _file_sha256(fixture_root / section_name / rel_path) == expected_sha
