"""Hand-checkable native arrays, independent bin membership and trusted boundaries."""

from __future__ import annotations

import csv
import hashlib
import json

import h5py
import numpy as np
import pytest

from loci_engine import boundary_study
from loci_engine.cli import main
from loci_engine.hd_region import from_section, replay
from loci_engine.hd_spatialdata import read_region, write_region
from loci_engine.research_cytassist import digest
from loci_engine.research_interchange import export_project, import_project
from loci_engine.research_project import ResearchProject
from loci_engine.research_rpc import dispatch_research
from loci_engine.visium_hd import RegionError, open_section
from loci_engine.workbench import Workbench


def rpc(action, **args):
    return dispatch_research("research_visium_" + action, args)


@pytest.fixture
def slide(tmp_path):
    path = tmp_path / "feature_slice.h5"
    height, width = 17, 21
    y, x = np.indices((height, width))
    tissue = (y < 14) & (x > 5)
    counts = (x + 3 * y) % 5
    image = 255 - (x + 10 * y)

    def plane(name, kind, values, scale=1):
        group = h5.create_group(name)
        group.attrs["metadata_json"] = json.dumps(
            dict(
                kind=kind,
                binning_scale=scale,
                domain="filtered_spots" if kind == "binary_mask" else "all_spots",
            )
        )
        r, c = np.nonzero(values)
        group["row"] = r.astype("u4")
        group["col"] = c.astype("u4")
        group["data"] = values[r, c].astype("u4")

    with h5py.File(path, "w") as h5:
        h5.attrs.update(
            filetype="feature_slice",
            version="0.1.0",
            software_version="spaceranger-3.0.0",
            metadata_json=json.dumps(
                dict(
                    ncols=width,
                    nrows=height,
                    spot_pitch=2.0,
                    transform_matrices=dict(
                        spot_colrow_to_microscope_colrow=[[3, 0, 1], [0, -3, 4], [0, 0, 1]]
                    ),
                )
            ),
        )
        h5["features/id"] = np.array([b"F1", b"F2", b"F3"])
        h5["features/name"] = np.array([b"Target", b"Target", b"Other"])
        h5["features/feature_type"] = np.array([b"Gene Expression"] * 3)
        h5["features/target_sets/Panel"] = [0, 1]
        plane("masks/filtered", "binary_mask", tissue)
        for s in [4, 8]:
            mask = np.array(
                [
                    [np.any(tissue[r : r + s, c : c + s]) for c in range(0, width, s)]
                    for r in range(0, height, s)
                ]
            )
            plane(f"masks/square_{2 * s:03}um", "binary_mask", mask, s)
        plane("images/microscope", "gray_image_u8", image)
        plane("feature_slices/0", "raw_counts", counts)
    return path, image, tissue, counts


def query(path):
    doc = rpc("inspect", path=str(path))
    assert doc["features"] == [dict(id=k, label="Target") for k in ("F1", "F2")]
    assert str(path) not in json.dumps(doc)
    return dict(
        path=str(path),
        sha256=doc["source"]["sha256"],
        feature="F1",
        region=dict(x=4, y=4, width=14, height=11),
    )


@pytest.mark.parametrize(
    "box",
    [
        (4, 4, 14, 11),
        (1, 3, 3, 4),
        (8, 0, 8, 16),
        (20, 16, 1, 1),
        (0, 0, 21, 17),
        (7, 9, 14, 8),
        (0, 0, 1, 1),
        (2, 2, 4, 4),
    ],
)
def test_sum_then_filter_with_clipped_bins_half_open_and_offsets(slide, box):
    path, image, tissue, counts = slide
    section = open_section(path)
    x, y, w, h = box
    region = dict(x=x, y=y, width=w, height=h)
    area = from_section(section, "F1", region)
    assert replay(area.payload()).metadata == area.metadata
    crop = area.metadata["frame"]
    assert np.array_equal(
        area.image,
        image[crop["y"] : crop["y"] + crop["height"], crop["x"] : crop["x"] + crop["width"]],
    )
    native = counts[y : y + h, x : x + w][tissue[y : y + h, x : x + w]].sum()
    for g, k in zip(area.grids, (1, 4, 8), strict=True):
        selected = []
        excluded = 0
        for r in range(0, 17, k):
            for c in range(0, 21, k):
                a = counts[r : r + k, c : c + k]
                if x <= c + a.shape[1] / 2 < x + w and y <= r + a.shape[0] / 2 < y + h:
                    if tissue[r : r + k, c : c + k].any():
                        selected.append(a.sum())
                    else:
                        excluded += 1
        s = g.summary
        assert s["umi"] == (sum(selected) if selected else None)
        assert s["bins"] == len(selected) and s["excluded"] == excluded
        assert s["positive"] == (np.count_nonzero(selected) if selected else None)
        assert native + s["gained"] + s["off_mask"] - s["lost"] == (s["umi"] or 0)


def test_zero_absent_changed_and_rehashed(slide):
    path, *_ = slide
    ref = query(path)
    record = rpc("measure", input=ref, overview=True)
    assert len(record["overview"]) == 48
    area = record["area"]
    assert area["levels"][1]["off_mask"] > 0
    with pytest.raises(RegionError):
        rpc("measure", input=dict(ref, feature="F3"), overview=False)
    zeros = rpc("measure", input=dict(ref, feature="F2"), overview=False)
    assert zeros["area"]["levels"][0]["umi"] == 0 and "overview" not in zeros
    area["levels"][1]["umi"] += 1
    del area["content_sha256"]
    area["content_sha256"] = digest(area)
    with pytest.raises(RegionError):
        replay(area)
    for bad in [dict(x=True), dict(width=0), dict(width=513), dict(x=10), dict(path=str(path))]:
        with pytest.raises(RegionError):
            rpc("measure", input=dict(ref, region={**ref["region"], **bad}), overview=True)
    with h5py.File(path, "r+") as f:
        f.attrs["extra"] = 1
    with pytest.raises(RegionError, match="changed"):
        rpc("measure", input=ref, overview=False)


@pytest.mark.parametrize(
    "problem", ["mask", "duplicate", "link", "wrong-version", "off-axis", "nonfinite"]
)
def test_unsafe_or_inconsistent_input_is_rejected(slide, problem):
    path, *_ = slide
    with h5py.File(path, "r+") as f:
        if problem == "mask":
            f["masks/square_008um/data"][0] = 2
        elif problem == "duplicate":
            for axis in ["col", "row"]:
                v = f["masks/filtered/" + axis]
                v[0] = v[1]
        elif problem == "link":
            del f["features/id"]
            f["features/id"] = h5py.ExternalLink("other.h5", "id")
        elif problem == "wrong-version":
            f.attrs["software_version"] = "spaceranger-4.0.0"
        elif problem == "off-axis":
            f["images/microscope/col"][0] = 21
        else:
            f.attrs["metadata_json"] = '{"ncols":NaN}'
    with pytest.raises(RegionError) as error:
        rpc("inspect", path=str(path))
    assert str(path.parent) not in str(error.value)


def test_export_and_no_publication_after_change(slide, tmp_path):
    path, *_ = slide
    ref = query(path)
    area = rpc("measure", input=ref, overview=False)["area"]
    dst = tmp_path / "saved.zarr"
    args = dict(input=ref, destination=str(dst), content_sha256=area["content_sha256"])
    with pytest.raises(RegionError):
        rpc("export", **dict(args, content_sha256="0" * 64))

    def changed():
        raise ValueError("changed")

    with pytest.raises(ValueError, match="changed"):
        write_region(replay(area), str(dst), changed)
    assert not dst.exists() and not list(tmp_path.glob(".loci-hd-*"))

    def changed_stage():
        chunk = next(tmp_path.glob(".loci-hd-*/region.zarr/images/square_016um/s0/c/0/0/0"))
        original = chunk.read_bytes()
        chunk.write_bytes(bytes([original[0] ^ 1]) + original[1:])

    with pytest.raises(RegionError):
        write_region(replay(area), str(dst), changed_stage)
    assert not dst.exists() and not list(tmp_path.glob(".loci-hd-*"))
    rpc("export", **args)
    with pytest.raises(RegionError, match="exists"):
        rpc("export", **args)
    assert rpc("inspect", path=str(dst)) == dict(kind="region", area=area)
    store = dict(path=str(dst))
    confirm = dict(input=store, original=str(path), content_sha256=area["content_sha256"])
    assert rpc("verify", **confirm)["content_sha256"] == area["content_sha256"]
    with h5py.File(path, "r+") as f:
        f.attrs["modified"] = 1
    with pytest.raises(RegionError, match="different"):
        rpc("verify", **confirm)
    (dst / ".DS_Store").write_bytes(b"metadata")
    assert read_region(dst).payload() == area
    bad = dst / "images/square_016um/s0/c/0/0/0"
    old = bad.read_bytes()
    bad.write_bytes(bytes([old[0] ^ 1]) + old[1:])
    with pytest.raises(RegionError):
        read_region(dst)
    bad.unlink()
    bad.symlink_to(path)
    with pytest.raises(RegionError):
        read_region(dst)


def test_saved_fields_study_transport_requires_consent(slide, tmp_path):
    path, *_ = slide
    ref = query(path)
    area = rpc("measure", input=ref, overview=False)["area"]
    project = ResearchProject.create(tmp_path / "Test.loci-study", "Test")
    study = dict(project=str(project.root), project_id=project.meta["project_id"])
    args = dict(study=study, content_sha256=area["content_sha256"])
    rpc("save", input=ref, **args)
    rpc("save", input=ref, **args)
    path.unlink()
    assert rpc("get", **args)["area"] == area
    entries = boundary_study.catalog(project)["items"]
    assert len(entries) == 1 and entries[0]["kind"] == "region" and entries[0]["created_at"]
    with pytest.raises(ValueError):
        boundary_study.load(project, area["content_sha256"])
    wb = Workbench(project)
    try:
        snapshot = wb.snapshot()
        assert snapshot["project"]["counts"]["visium_regions"] == 1
        assert area["image"] not in json.dumps(snapshot)
    finally:
        wb.close()
    archive = tmp_path / "project.zip"
    with pytest.raises(ValueError, match="include-boundary-fields"):
        export_project(project, archive)
    manifest = export_project(project, archive, include_boundary_fields=True)
    restored = import_project(
        archive, tmp_path / "imported", expected_archive_sha256=manifest["archive_sha256"]
    )
    assert boundary_study.load(restored, area["content_sha256"], kind="visium_region") == area

    with project.connection() as connection:
        connection.execute(
            "UPDATE documents SET record=json_set(record,'$.updated_at',null) "
            "WHERE kind='visium_region'"
        )
        connection.commit()
    with pytest.raises(ValueError, match="timestamp"):
        ResearchProject(project.root)
    with pytest.raises(ValueError, match="timestamp"):
        export_project(project, tmp_path / "invalid.zip", include_boundary_fields=True)


def test_cli_or_script_has_the_same_numbers(slide, tmp_path, capsys):
    path, *_ = slide
    args = ["molecular", str(path), "--json"]
    assert main([*args, "--search", "target"]) == 0
    info = json.loads(capsys.readouterr().out)
    assert len(info["matches"]) == 2
    dst = tmp_path / "out.zarr"
    assert (
        main(
            [
                *args,
                "--sha256",
                info["sha256"],
                "--feature",
                "F1",
                "--region",
                "4",
                "4",
                "14",
                "11",
                "--spatialdata",
                str(dst),
            ]
        )
        == 0
    )
    measured = json.loads(capsys.readouterr().out)
    summary = tmp_path / "out.csv"
    assert (
        main(
            [
                "molecular",
                str(dst),
                "--verify-source",
                str(path),
                "--counts-csv",
                str(summary),
                "--json",
            ]
        )
        == 0
    )
    restored = json.loads(capsys.readouterr().out)
    assert restored["original_verified"] and restored["levels"] == measured["levels"]
    assert hashlib.sha256(summary.read_bytes()).hexdigest() == restored["csv_sha256"]
    assert [int(row["umi"]) for row in csv.DictReader(summary.read_text().splitlines())] == [
        level["umi"] for level in measured["levels"]
    ]
    assert main(["molecular", str(dst), "--plain"]) == 0
    assert "Tissue bins" in capsys.readouterr().out


@pytest.mark.parametrize("renamed", ["00", "3", "unindexed"])
def test_bad_slice_index_never_becomes_an_apparent_zero(slide, renamed):
    path, *_ = slide
    with h5py.File(path, "r+") as file:
        file.move("feature_slices/0", "feature_slices/" + renamed)
    with pytest.raises(RegionError):
        rpc("inspect", path=str(path))


def test_partial_bin_uses_captured_footprint_and_names_it_in_zarr(slide, tmp_path):
    path, *_ = slide
    # A 16 µm bin from column 16 through 20 has a captured center at 18.5
    # (nominal center 20). The rightmost array edge is 21.
    area = from_section(open_section(path), "F1", dict(x=18, y=0, width=1, height=8))
    assert area.grids[-1].summary["bins"] == 1
    store = tmp_path / "edge.zarr"
    write_region(area, str(store), lambda: None)
    attrs = json.loads((store / "images/square_016um/zarr.json").read_text())["attributes"]
    assert attrs["ome"]["omero"]["channels"][2]["label"] == "clipped_center_in_region"
    assert read_region(store).payload() == area.payload()
