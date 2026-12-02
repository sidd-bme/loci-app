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


def test_streamed_scanner_matches_in_memory_measure_on_rotated_and_translated_grids(scene):  # noqa: F811
    from loci_engine.volume_regions import _stream_measure

    wb, _, _, result, labels, query, affine = scene
    payload = wb.execute("volume_labels", query)
    offset = payload["source_offset_xyz"]
    geometry = {"affine": affine.tolist(), "unit": payload["unit"], "frame": payload["frame"]}
    box = {"name": "Box", "start_xyz": [2, 1, 1], "stop_xyz": [5, 4, 5], "rule": "full"}
    sphere = {
        "name": "Sphere",
        "center_source_xyz": [offset[0] + 1, offset[1] + 2, offset[2]],
        "unit": payload["unit"],
        "radius": float(np.linalg.norm(affine[:3, 2])),
        "rule": "any",
    }
    digest, streamed = _stream_measure(
        wb.project, result["arrays"]["labels"], [box, sphere], offset, geometry
    )
    assert digest == payload["result"]["label_sha256"]
    assert streamed[0] == measure(labels, box, offset, geometry)
    assert streamed[1] == measure(labels, sphere, offset, geometry)


def test_streamed_large_volume_regions_roundtrip_export_bounds_and_off_roi_drift(
    tmp_path, monkeypatch
):
    import json
    import time
    import tracemalloc

    import tifffile

    from loci_engine import volume_region_export as exporter

    # 34 * 512 * 512 * 4 = 35,651,584 bytes (34 MiB > 32 MiB display cap).
    raw_shape = (2, 2, 38, 524, 528)
    label_shape = (34, 512, 512)
    spacing = (0.5, 1.5, 2.5)
    offset = [12, 8, 2]
    source_file = tmp_path / "large-anisotropic.ome.tif"
    raw = np.zeros(raw_shape, dtype=np.uint8)
    raw[1, 1, 2:36, 8:520, 12:524] = 42
    tifffile.imwrite(
        source_file,
        raw,
        ome=True,
        photometric="minisblack",
        compression="deflate",
        metadata={
            "axes": "TCZYX",
            "PhysicalSizeX": spacing[0],
            "PhysicalSizeY": spacing[1],
            "PhysicalSizeZ": spacing[2],
        },
    )
    del raw

    wb = Workbench(ResearchProject.create(tmp_path / "study", "Streamed >32 MiB regions"))
    try:
        source = wb.import_native(str(source_file))
        selection = wb.selection(
            source["id"],
            {
                "x": offset[0],
                "y": offset[1],
                "width": label_shape[2],
                "height": label_shape[1],
                "z": offset[2],
                "z_stop": offset[2] + label_shape[0],
                "t": 1,
                "c": 1,
                "level": 0,
            },
        )
        geometry = wb._native_geometry(wb._session(source["id"]), selection, True)
        affine = np.asarray(geometry.affine, dtype=np.float64)

        # Authored sparse uint32 labels: whole, partial/disconnected, outside, and boundary cases.
        labels = np.zeros(label_shape, dtype=np.uint32)
        labels[2:6, 40:46, 50:56] = 17  # 144 voxels inside box
        labels[33, 500, 500] = 17  # 1 disconnected voxel far outside crop & regions (total=145)
        labels[4:8, 60:66, 70:76] = 65536  # 144 voxels fully enclosed in box & sphere
        # Exact box boundary: start inclusive (local [48,38,2]), stop-1 inclusive ([79,69,9]),
        # and stop exclusive ([80,38,2] -> outside box).
        labels[2, 38, 48] = 70001
        labels[9, 69, 79] = 70001
        labels[2, 38, 80] = 70001
        # Exact sphere boundary voxels around local centre [72, 62, 6] with radius 25.0 um:
        # dx = +50 * 0.5 = 25.0 um (distance == 25.0 -> inside), dx = +51 * 0.5 = 25.5 um (outside).
        labels[6, 62, 122] = 70001
        labels[6, 62, 123] = 70001
        # Max uint32 outside both box and sphere.
        labels[12:15, 220:226, 240:246] = 2**32 - 1

        box = {
            "name": "Large box",
            "start_xyz": [offset[0] + 48, offset[1] + 38, offset[2] + 2],
            "stop_xyz": [offset[0] + 80, offset[1] + 70, offset[2] + 10],
            "rule": "any",
        }
        sphere = {
            "name": "Large sphere",
            "center_source_xyz": [offset[0] + 72, offset[1] + 62, offset[2] + 6],
            "radius": 25.0,
            "unit": "um",
            "rule": "full",
        }

        # Independent NumPy coordinate-predicate oracles (computed before discarding labels).
        box_start = np.array(box["start_xyz"])
        box_stop = np.array(box["stop_xyz"])
        sphere_center_world = (affine @ [72, 62, 6, 1])[:3]
        expected_box, expected_sphere = [], []
        for label in (17, 65536, 70001, 2**32 - 1):
            zyx = np.argwhere(labels == label)
            xyz_local = zyx[:, ::-1]
            xyz_source = xyz_local + np.array(offset)
            b_in = int(np.all((box_start <= xyz_source) & (xyz_source < box_stop), axis=1).sum())
            world = xyz_local @ affine[:3, :3].T + affine[:3, 3]
            s_in = int(
                np.count_nonzero(np.linalg.norm(world - sphere_center_world, axis=1) <= 25.0)
            )
            total = len(zyx)
            expected_box.append(
                {"label": label, "inside": b_in, "total": total, "included": b_in > 0}
            )
            expected_sphere.append(
                {"label": label, "inside": s_in, "total": total, "included": s_in == total}
            )
        assert [(r["inside"], r["total"]) for r in expected_box] == [
            (144, 145),
            (144, 144),
            (2, 5),
            (0, 108),
        ]
        # Label 65536 is fully enclosed; 17 is partial; 70001 hits exact radius=25.0 um (not 25.5);
        # 2**32 - 1 is outside.
        assert expected_sphere[0]["inside"] < expected_sphere[0]["total"] == 145
        assert expected_sphere[1] == {"label": 65536, "inside": 144, "total": 144, "included": True}
        assert expected_sphere[2]["inside"] == 2 and expected_sphere[2]["total"] == 5
        assert expected_sphere[3] == {
            "label": 2**32 - 1,
            "inside": 0,
            "total": 108,
            "included": False,
        }

        result = wb.project.save_result(
            source_id=source["id"],
            kind="segmentation",
            arrays={"labels": labels},
            provenance={"selection": selection, "geometry": geometry.to_dict()},
        )
        del labels

        # Forbid whole-array materialisation across the entire >32 MiB workflow.
        def forbid_load(*_args, **_kwargs):
            pytest.fail("Whole-grid load_array must not be called on >32 MiB labels")

        monkeypatch.setattr(wb.project, "load_array", forbid_load)

        query = {
            "source_id": source["id"],
            "result_id": result["id"],
            "revision_hash": result["revision_hash"],
            "t": 1,
        }
        with pytest.raises(ValueError, match="32 MiB"):
            wb.execute("volume_labels", query)
        crop = wb.execute(
            "volume_labels",
            {
                **query,
                "source_extent_xyzxyz": [
                    offset[0] + 50,
                    offset[0] + 55,
                    offset[1] + 40,
                    offset[1] + 45,
                    offset[2] + 2,
                    offset[2] + 5,
                ],
            },
        )
        assert crop["schema"] == "loci.volume-label-region/v1"
        assert crop["region"]["result_dimensions_xyz"] == [512, 512, 34]
        bound = {
            **query,
            "source_sha256": source["sha256"],
            "label_sha256": crop["result"]["label_sha256"],
        }
        assert wb.execute("volume_region_list", bound)["boxes"] == []
        assert wb.execute("volume_sphere_list", bound)["spheres"] == []

        # Measure peak Python/NumPy memory and wall time for both streamed inspections.
        tracemalloc.start()
        try:
            t0 = time.perf_counter()
            inspected_box = wb.execute("volume_region_inspect", {**bound, "box": box})
            inspected_sphere = wb.execute("volume_sphere_inspect", {**bound, "sphere": sphere})
            elapsed = time.perf_counter() - t0
            _, peak = tracemalloc.get_traced_memory()
        finally:
            tracemalloc.stop()
        assert peak < 16 * 1024**2, f"Expected bounded streaming scratch (<16 MiB), got {peak}"
        assert elapsed < 10.0, f"Expected fast streamed scan (<10s), got {elapsed:.2f}s"
        assert inspected_box["rows"] == expected_box
        assert inspected_sphere["rows"] == expected_sphere

        # Cancellation mid-scan via publication_guard must abort without saving.
        guard_calls = 0

        def cancel_mid_scan():
            nonlocal guard_calls
            guard_calls += 1
            if guard_calls >= 3:
                raise ValueError("Cancelled during streamed region scan")

        with pytest.raises(ValueError, match="Cancelled"):
            wb.execute(
                "volume_region_save",
                {**bound, "box": box, "expected_revision": 0},
                publication_guard=cancel_mid_scan,
            )
        assert guard_calls == 3
        assert wb.execute("volume_region_list", bound)["boxes"] == []

        saved_box = wb.execute(
            "volume_region_save", {**bound, "box": box, "expected_revision": 0}
        )
        saved_sphere = wb.execute(
            "volume_sphere_save", {**bound, "sphere": sphere, "expected_revision": 0}
        )
        assert saved_box["rows"] == expected_box
        assert saved_sphere["rows"] == expected_sphere

        box_json = tmp_path / "large-box.json"
        sphere_json = tmp_path / "large-sphere.json"
        box_export_req = {
            **bound,
            "box": box,
            "expected_revision": 1,
            "saved_region_sha256": saved_box["saved_region_sha256"],
        }
        sphere_export_req = {
            **bound,
            "sphere": sphere,
            "expected_revision": 1,
            "saved_region_sha256": saved_sphere["saved_region_sha256"],
        }
        exporter.export_membership(wb, box_export_req, str(box_json))
        exporter.export_membership(wb, sphere_export_req, str(sphere_json))
        assert json.loads(box_json.read_bytes())["rows"] == expected_box
        assert json.loads(sphere_json.read_bytes())["rows"] == expected_sphere

        # Cold reopen + byte-identical re-export + portable archive roundtrip without load_array.
        with reopened_study(wb.project.root) as reopened:
            monkeypatch.setattr(reopened.project, "load_array", forbid_load)
            assert reopened.execute("volume_region_list", bound)["boxes"] == [box]
            assert reopened.execute("volume_sphere_list", bound)["spheres"] == [sphere]
            assert (
                reopened.execute("volume_region_inspect", {**bound, "box": box})["rows"]
                == expected_box
            )
            assert (
                reopened.execute("volume_sphere_inspect", {**bound, "sphere": sphere})["rows"]
                == expected_sphere
            )
            box_json_2 = tmp_path / "large-box-reopened.json"
            sphere_json_2 = tmp_path / "large-sphere-reopened.json"
            exporter.export_membership(reopened, box_export_req, str(box_json_2))
            exporter.export_membership(reopened, sphere_export_req, str(sphere_json_2))
            assert box_json_2.read_bytes() == box_json.read_bytes()
            assert sphere_json_2.read_bytes() == sphere_json.read_bytes()
            archive = tmp_path / "large-portable.zip"
            receipt = export_project(reopened.project, archive)
            restored = import_project(
                archive,
                tmp_path / "restored-large",
                expected_archive_sha256=receipt["archive_sha256"],
            )
            assert restored.documents("volume_regions") == reopened.project.documents(
                "volume_regions"
            )
            assert restored.documents("volume_spheres") == reopened.project.documents(
                "volume_spheres"
            )

        # Off-ROI single-byte drift at the very end of the retained NPY must fail closed.
        artifact_file = wb.project.arrays / (result["arrays"]["labels"]["sha256"] + ".npy")
        with artifact_file.open("r+b") as stream:
            stream.seek(-1, 2)
            last = stream.read(1)
            stream.seek(-1, 2)
            stream.write(bytes([last[0] ^ 1]))
        for op, req in (
            ("volume_region_list", bound),
            ("volume_region_inspect", {**bound, "box": box}),
            ("volume_sphere_inspect", {**bound, "sphere": sphere}),
        ):
            with pytest.raises(ValueError, match="hash|changed"):
                wb.execute(op, req)
        with pytest.raises(ValueError, match="hash|changed"):
            exporter.export_membership(wb, box_export_req, str(tmp_path / "tampered.json"))
        assert not (tmp_path / "tampered.json").exists()
    finally:
        wb.close()


def test_streamed_large_volume_enforces_4096_label_limit(tmp_path, monkeypatch):
    import tifffile

    shape = (33, 512, 512)  # 33 MiB > 32 MiB
    source_file = tmp_path / "many-ids.ome.tif"
    tifffile.imwrite(
        source_file,
        shape=shape,
        dtype=np.uint8,
        ome=True,
        photometric="minisblack",
        metadata={"axes": "ZYX"},
    )
    wb = Workbench(ResearchProject.create(tmp_path / "study", "Cardinality >32 MiB"))
    try:
        source = wb.import_native(str(source_file))
        selection = wb.selection(
            source["id"],
            {
                "level": 0,
                "t": 0,
                "c": 0,
                "z": 0,
                "z_stop": 33,
                "x": 0,
                "y": 0,
                "width": 512,
                "height": 512,
            },
        )
        geometry = wb._native_geometry(wb._session(source["id"]), selection, True)
        labels = np.zeros(shape, dtype=np.uint32)
        labels.reshape(-1)[:4097] = np.arange(1, 4098, dtype=np.uint32)
        result = wb.project.save_result(
            source_id=source["id"],
            kind="segmentation",
            arrays={"labels": labels},
            provenance={"selection": selection, "geometry": geometry.to_dict()},
        )
        del labels
        monkeypatch.setattr(wb.project, "load_array", lambda *_: pytest.fail("no full load"))
        crop = wb.execute(
            "volume_labels",
            {
                "source_id": source["id"],
                "result_id": result["id"],
                "revision_hash": result["revision_hash"],
                "t": 0,
                "source_extent_xyzxyz": [0, 3, 0, 3, 0, 0],
            },
        )
        with pytest.raises(ValueError, match="4096"):
            wb.execute(
                "volume_region_inspect",
                {
                    "source_id": source["id"],
                    "source_sha256": source["sha256"],
                    "result_id": result["id"],
                    "revision_hash": result["revision_hash"],
                    "label_sha256": crop["result"]["label_sha256"],
                    "t": 0,
                    "box": {
                        "name": "Too many",
                        "start_xyz": [0, 0, 0],
                        "stop_xyz": [4, 4, 2],
                        "rule": "any",
                    },
                },
            )
    finally:
        wb.close()


def test_streamed_dense_large_volume_stays_within_bounded_scratch_and_refuses_fortran(
    tmp_path, monkeypatch
):
    import time
    import tracemalloc

    import tifffile

    shape = (33, 512, 512)  # 33 MiB all-foreground volume exercises 65,536-voxel sub-blocking.
    source_file = tmp_path / "dense.ome.tif"
    tifffile.imwrite(
        source_file,
        shape=shape,
        dtype=np.uint8,
        ome=True,
        photometric="minisblack",
        metadata={"axes": "ZYX", "PhysicalSizeX": 1.0, "PhysicalSizeY": 1.0, "PhysicalSizeZ": 2.0},
    )
    wb = Workbench(ResearchProject.create(tmp_path / "study", "Dense >32 MiB scratch"))
    try:
        source = wb.import_native(str(source_file))
        selection = wb.selection(
            source["id"],
            {
                "level": 0,
                "t": 0,
                "c": 0,
                "z": 0,
                "z_stop": 33,
                "x": 0,
                "y": 0,
                "width": 512,
                "height": 512,
            },
        )
        geometry = wb._native_geometry(wb._session(source["id"]), selection, True)
        labels = np.full(shape, 7, dtype=np.uint32)
        labels[0, 0, 0] = 99
        result = wb.project.save_result(
            source_id=source["id"],
            kind="segmentation",
            arrays={"labels": labels},
            provenance={"selection": selection, "geometry": geometry.to_dict()},
        )
        del labels
        monkeypatch.setattr(wb.project, "load_array", lambda *_: pytest.fail("no full load"))
        crop = wb.execute(
            "volume_labels",
            {
                "source_id": source["id"],
                "result_id": result["id"],
                "revision_hash": result["revision_hash"],
                "t": 0,
                "source_extent_xyzxyz": [0, 3, 0, 3, 0, 1],
            },
        )
        bound = {
            "source_id": source["id"],
            "source_sha256": source["sha256"],
            "result_id": result["id"],
            "revision_hash": result["revision_hash"],
            "label_sha256": crop["result"]["label_sha256"],
            "t": 0,
        }
        tracemalloc.start()
        try:
            t0 = time.perf_counter()
            out = wb.execute(
                "volume_sphere_inspect",
                {
                    **bound,
                    "sphere": {
                        "name": "Dense sphere",
                        "center_source_xyz": [0, 0, 0],
                        "radius": 1.0,
                        "unit": "um",
                        "rule": "any",
                    },
                },
            )
            elapsed = time.perf_counter() - t0
            _, peak = tracemalloc.get_traced_memory()
        finally:
            tracemalloc.stop()
        assert peak < 16 * 1024**2, f"Dense streamed peak exceeded 16 MiB: {peak}"
        assert elapsed < 10.0, f"Dense streamed scan too slow: {elapsed:.2f}s"
        # At spacing (1, 1, 2) um, radius 1.0 around (0,0,0) includes (0,0,0) [label 99],
        # (1,0,0) [label 7] and (0,1,0) [label 7]; (0,0,1) is at 2.0 um > 1.0 um.
        assert out["rows"] == [
            {"label": 7, "inside": 2, "total": 33 * 512 * 512 - 1, "included": True},
            {"label": 99, "inside": 1, "total": 1, "included": True},
        ]

        # Fortran-order NPY must be refused by scan_label_volume.
        fortran_path = wb.project.arrays / (result["arrays"]["labels"]["sha256"] + ".npy")
        fortran_arr = np.asfortranarray(np.zeros((2, 3, 4), dtype="<u4"))
        small_path = tmp_path / "fortran.npy"
        np.save(small_path, fortran_arr, allow_pickle=False)
        raw_bytes = small_path.read_bytes()
        digest = hashlib.sha256(raw_bytes).hexdigest()
        target = wb.project.arrays / (digest + ".npy")
        target.write_bytes(raw_bytes)
        bad_descriptor = {
            "sha256": digest,
            "bytes": len(raw_bytes),
            "shape": [2, 3, 4],
            "dtype": "uint32",
        }
        assert fortran_path.exists()
        with pytest.raises(ValueError, match="C-order"):
            wb.project.scan_label_volume(bad_descriptor)
    finally:
        wb.close()
