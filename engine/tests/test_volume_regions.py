"""Replay named regions against coordinate-predicate oracles and cold study files."""

import copy
import hashlib
from contextlib import contextmanager

import numpy as np
import pytest
from test_volume_labels import scene  # noqa: F401

from loci_engine.research_interchange import export_project, import_project
from loci_engine.research_project import ResearchProject, canonical_json
from loci_engine.volume_regions import measure
from loci_engine.workbench import Workbench


def test_exact_membership_roundtrip(scene, tmp_path):  # noqa: F811
    wb, source, _, result, labels, query, affine = scene
    payload = wb.execute("volume_labels", query)
    request = {
        **query,
        "source_sha256": source["sha256"],
        "label_sha256": payload["result"]["label_sha256"],
    }
    box = {"name": "Near corner", "start_xyz": [2, 1, 1], "stop_xyz": [5, 4, 5], "rule": "any"}
    assert wb.execute("volume_region_list", request)["boxes"] == []
    z, y, x = np.indices(labels.shape)
    inside = (x + 2 < 5) & (y + 1 < 4) & (z + 1 < 5)
    expected = []
    for label in (17, 65536, 2**32 - 1):
        voxels = labels == label
        numerator = int(np.count_nonzero(inside & voxels))
        expected.append(
            {
                "label": label,
                "inside": numerator,
                "total": int(voxels.sum()),
                "included": numerator > 0,
            }
        )
    assert [(r["inside"], r["total"]) for r in expected] == [(0, 1), (16, 16), (1, 2)]
    any_request = {**request, "box": box, "expected_revision": 0}
    first = wb.execute("volume_region_save", any_request)
    assert first["rows"] == expected
    np.testing.assert_allclose(first["binding"]["geometry"]["affine"], affine)
    with pytest.raises(ValueError, match="changed"):
        wb.execute("volume_region_save", any_request)
    full = {**box, "name": "All centres", "rule": "full"}
    second = wb.execute("volume_region_save", {**request, "box": full, "expected_revision": 1})
    assert [r["included"] for r in second["rows"]] == [False, True, False]
    with reopened_study(wb.project.root) as reopened:
        assert reopened.execute("volume_region_list", request)["boxes"] == [box, full]
        assert (
            reopened.execute("volume_region_inspect", {**request, "box": box})["rows"] == expected
        )
    np.testing.assert_array_equal(wb.project.load_array(result["arrays"]["labels"]), labels)
    for key, value in (
        ("t", True),
        ("revision_hash", "x"),
        ("source_sha256", "x"),
        ("label_sha256", "x"),
    ):
        with pytest.raises(ValueError):
            wb.execute("volume_region_list", {**request, key: value})
    for key, value in (
        ("stop_xyz", [5, 4, 6]),
        ("start_xyz", [1, 1, 1]),
        ("start_xyz", [3, 1, 5]),
        ("rule", "majority"),
    ):
        with pytest.raises(ValueError):
            wb.execute(
                "volume_region_save",
                {**any_request, "expected_revision": 2, "box": {**box, key: value}},
            )
    archive = tmp_path / "regions.zip"
    receipt = export_project(wb.project, archive)
    restored = import_project(
        archive, tmp_path / "portable", expected_archive_sha256=receipt["archive_sha256"]
    )
    assert restored.documents("volume_regions") == wb.project.documents("volume_regions")
    doc = copy.deepcopy(wb.project.documents("volume_regions")[0])
    doc["data"]["counts"][0][0][1] = 1
    stored = doc["data"]
    stored["checksum"] = hashlib.sha256(
        canonical_json([stored["binding"], stored["boxes"], stored["counts"]]).encode()
    ).hexdigest()
    with wb.project.connection() as connection:
        connection.execute(
            "UPDATE documents SET record=? WHERE kind=? AND id=?",
            (canonical_json(doc), "volume_regions", result["id"]),
        )
    with pytest.raises(ValueError, match="differs"):
        wb.execute("volume_region_inspect", {**request, "box": box})
    with pytest.raises(ValueError, match="membership"):
        export_project(wb.project, tmp_path / "corrupt.zip")
    assert not (tmp_path / "corrupt.zip").exists()


@contextmanager
def reopened_study(root):
    reopened = Workbench(ResearchProject(root))
    try:
        yield reopened
    finally:
        reopened.close()


def test_label_cardinality_bound():
    labels = np.arange(4098, dtype=np.uint32).reshape(2, 3, 683)
    with pytest.raises(ValueError, match="4096"):
        measure(labels, {"start_xyz": [0, 0, 0], "stop_xyz": [1, 1, 1], "rule": "any"}, [0, 0, 0])


def test_physical_sphere_roundtrip(scene, tmp_path):  # noqa: F811
    wb, source, _, _, labels, query, affine = scene
    payload = wb.execute("volume_labels", query)
    request = {
        **query,
        "source_sha256": source["sha256"],
        "label_sha256": payload["result"]["label_sha256"],
    }
    offset = np.array(payload["source_offset_xyz"])
    local = np.array([1, 2, 0])
    # Boundary distance exactly one native Z step. Rotated patient image,
    # translated NGFF and nonzero cropped T all use the same world-space oracle.
    radius = float(np.linalg.norm(affine[:3, 2]))
    xyz = np.indices(labels.shape).reshape(3, -1)[::-1].T
    world = xyz @ affine[:3, :3].T + affine[:3, 3]
    mask = (np.linalg.norm(world - (affine @ [*local, 1])[:3], axis=1) <= radius).reshape(
        labels.shape
    )
    sphere = {
        "name": "Surface",
        "center_source_xyz": (offset + local).tolist(),
        "unit": payload["unit"],
        "radius": radius,
        "rule": "any",
    }
    for rev, rule in enumerate(("any", "full")):
        item = {**sphere, "name": rule, "rule": rule}
        saved = wb.execute(
            "volume_sphere_save", {**request, "sphere": item, "expected_revision": rev}
        )
        with reopened_study(wb.project.root) as reopened:
            assert reopened.execute("volume_sphere_list", request)["spheres"][-1] == item
            rows = reopened.execute("volume_sphere_inspect", {**request, "sphere": item})["rows"]
        assert rows == saved["rows"]
        for row in rows:
            obj = labels == row["label"]
            inside, total = int((obj & mask).sum()), int(obj.sum())
            assert row == {
                "label": row["label"],
                "inside": inside,
                "total": total,
                "included": inside == total if rule == "full" else inside > 0,
            }
    assert wb.execute("volume_region_list", request)["boxes"] == []
    for key, invalid in (
        ("unit", "pixel"),
        ("radius", True),
        ("radius", float("nan")),
        ("radius", float("inf")),
        ("radius", 0),
        ("center_source_xyz", [0, 0, 0]),
        ("center_source_xyz", [2, 1, 1.5]),
    ):
        with pytest.raises(ValueError):
            wb.execute(
                "volume_sphere_save",
                {**request, "expected_revision": 2, "sphere": {**sphere, key: invalid}},
            )
    archive = tmp_path / "spheres.zip"
    receipt = export_project(wb.project, archive)
    imported = import_project(
        archive, tmp_path / "roundtrip", expected_archive_sha256=receipt["archive_sha256"]
    )
    assert imported.documents("volume_spheres") == wb.project.documents("volume_spheres")


def test_sphere_refuses_uncalibrated_and_sheared_grids():
    from loci_engine.volume_regions import validate_sphere

    grid = {"axes": "ZYX", "unit": "pixel", "frame": "image", "affine": np.eye(4).tolist()}
    sphere = {
        "name": "No calibration",
        "center_source_xyz": [0, 0, 0],
        "radius": 2,
        "unit": "pixel",
        "rule": "full",
    }
    with pytest.raises(ValueError, match="calibrated"):
        validate_sphere(sphere, [0] * 3, [4] * 3, grid)
    grid["unit"] = sphere["unit"] = "mm"
    grid["affine"][0][1] = 0.3
    with pytest.raises(ValueError, match="sheared"):
        validate_sphere(sphere, [0] * 3, [4] * 3, grid)


def test_uncalibrated_box_export_reverifies_bytes_at_publication(tmp_path, monkeypatch):
    import json

    import tifffile

    from loci_engine import volume_region_export as exporter

    source_file = tmp_path / "uncalibrated.ome.tif"
    labels = np.zeros((3, 4, 5), np.uint32)
    labels[0, 0, :2] = 2**32 - 1
    tifffile.imwrite(
        source_file,
        labels.astype("uint16"),
        metadata={"axes": "ZYX"},
        ome=True,
        photometric="minisblack",
    )
    wb = Workbench(ResearchProject.create(tmp_path / "study", "Uncalibrated native grid"))
    try:
        source = wb.import_native(str(source_file))
        _, geometry, selection = wb.load_scalar(source["id"], {"z": 0, "z_stop": 3})
        assert geometry.unit == "pixel"
        result = wb.project.save_result(
            source_id=source["id"],
            kind="segmentation",
            arrays={"labels": labels},
            provenance={
                "geometry": geometry.to_dict(),
                "selection": selection,
            },
        )
        query = {
            "source_id": source["id"],
            "result_id": result["id"],
            "revision_hash": result["revision_hash"],
            "t": 0,
        }
        numerical = wb.execute("volume_labels", query)["result"]["label_sha256"]
        box = {"name": "Corner", "rule": "any", "start_xyz": [0, 0, 0], "stop_xyz": [1, 1, 1]}
        bound = {**query, "source_sha256": source["sha256"], "label_sha256": numerical, "box": box}
        saved = wb.execute("volume_region_save", {**bound, "expected_revision": 0})
        request = {
            **bound,
            "expected_revision": 1,
            "saved_region_sha256": saved["saved_region_sha256"],
        }
        exported = tmp_path / "uncalibrated.json"
        exporter.export_membership(wb, request, str(exported))
        doc = json.loads(exported.read_bytes())
        assert doc["binding"]["geometry"]["unit"] == "pixel" and doc["physical_spacing_xyz"] is None
        assert doc["review"] == {"actor": None, "disposition": "pending", "receipt_sha256": None}
        assert doc["rows"] == [{"label": 2**32 - 1, "inside": 1, "total": 2, "included": True}]
        publish = exporter.publish_json

        def change_input(target, encoded, *, before_publish):
            with source_file.open("ab") as stream:
                stream.write(b"changed after inspection")
            return publish(target, encoded, before_publish=before_publish)

        monkeypatch.setattr(exporter, "publish_json", change_input)
        output = tmp_path / "changed.json"
        with pytest.raises(ValueError, match="changed|fingerprint|verification"):
            exporter.export_membership(wb, request, str(output))
        assert not output.exists() and not list(tmp_path.glob(".loci-json-*"))
    finally:
        wb.close()
