"""Integration tests for calibrated physical brush edits on immutable ZYX label volumes."""

from __future__ import annotations

import copy
import csv
import hashlib
from contextlib import contextmanager

import numpy as np
import pytest
import SimpleITK as sitk
import tifffile

from loci_engine import research_rpc, volume_brush, volume_contact_scan, worker
from loci_engine.research_action_registry import REQUESTS as AGENT_ACTION_REQUESTS
from loci_engine.research_annotations import label_array_sha256
from loci_engine.research_interchange import export_project, import_project
from loci_engine.research_project import ResearchProject, canonical_json
from loci_engine.volume_contacts import export_contacts
from loci_engine.workbench import Workbench


def _brute_force_brush_mask(
    shape_zyx: tuple[int, int, int],
    offset_xyz: list[int],
    affine: np.ndarray,
    points_source_xyz: list[list[int]],
    radius: float,
) -> np.ndarray:
    """Independent physical swept-sphere oracle evaluating exact Euclidean capsule distances."""
    basis = np.asarray(affine, dtype=np.float64)[:3, :3]
    ox, oy, oz = offset_xyz
    pts = [np.array([p[0] - ox, p[1] - oy, p[2] - oz], dtype=np.float64) for p in points_source_xyz]
    mask = np.zeros(shape_zyx, dtype=bool)
    segments = list(zip(pts, pts[1:], strict=False)) if len(pts) > 1 else [(pts[0], pts[0])]
    for z, y, x in np.ndindex(shape_zyx):
        voxel = np.array([float(x), float(y), float(z)], dtype=np.float64)
        for a, b in segments:
            if np.array_equal(a, b):
                dist = float(np.linalg.norm(basis @ (voxel - a)))
            else:
                ab = basis @ (b - a)
                ap = basis @ (voxel - a)
                denom = float(np.dot(ab, ab))
                t = max(0.0, min(1.0, float(np.dot(ap, ab)) / denom))
                dist = float(np.linalg.norm(ap - t * ab))
            if dist <= radius:
                mask[z, y, x] = True
                break
    return mask


def _worker_execute(project_root, operation: str, request: dict) -> dict:
    response = worker.handle_request(
        {
            "id": 1,
            "method": "research_execute",
            "params": {
                "project": str(project_root),
                "operation": operation,
                "request": request,
            },
        }
    )
    if "error" in response:
        raise ValueError(f"{response['error']['type']}: {response['error']['message']}")
    return response["result"]


def _close_worker_rpc() -> None:
    if research_rpc._ACTIVE is not None:
        research_rpc._ACTIVE.close()
        research_rpc._ACTIVE = None


@contextmanager
def _reopened(project_root):
    wb = Workbench(ResearchProject(project_root))
    try:
        yield wb
    finally:
        wb.close()


def _create_anisotropic_study(tmp_path, *, rotated: bool = False):
    """Build a synthetic anisotropic 3D volume with nonzero source offset and sparse uint32 IDs."""
    study_dir = tmp_path / ("study_rot" if rotated else "study_aniso")
    wb = Workbench(ResearchProject.create(study_dir, "Brush edit integration"))
    raw = np.arange(2 * 1 * 8 * 12 * 14, dtype=np.uint16).reshape(2, 1, 8, 12, 14)
    if rotated:
        path = tmp_path / "aniso_rotated.nii"
        image = sitk.GetImageFromArray(raw[0, 0])
        image.SetOrigin((100.0, 200.0, 300.0))
        image.SetSpacing((0.5, 1.25, 3.0))
        image.SetDirection((0.0, -1.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0))
        sitk.WriteImage(image, str(path), False)
        source = wb.project.register_medical_source(str(path))
        selected_t = 0
    else:
        path = tmp_path / "aniso.ome.tif"
        tifffile.imwrite(
            path,
            raw,
            ome=True,
            photometric="minisblack",
            metadata={
                "axes": "TCZYX",
                "PhysicalSizeX": 0.5,
                "PhysicalSizeY": 1.25,
                "PhysicalSizeZ": 3.0,
                "PhysicalSizeXUnit": "µm",
                "PhysicalSizeYUnit": "µm",
                "PhysicalSizeZUnit": "µm",
            },
        )
        source = wb.import_native(str(path))
        selected_t = 1
    selection = {
        "x": 3,
        "y": 2,
        "width": 10,
        "height": 8,
        "z": 1,
        "z_stop": 7,
        "t": selected_t,
        "c": 0,
        "level": 0,
    }
    image_arr, geometry, resolved = wb.load_scalar(source["id"], selection)
    # Shape ZYX = (6, 8, 10), source offset XYZ = [3, 2, 1]
    labels = np.zeros((6, 8, 10), dtype=np.uint32)
    labels[1:5, 1:4, 1:4] = 65536
    labels[2:4, 4:7, 5:8] = 17
    labels[0, 0, 0] = 2**32 - 1
    labels[5, 7, 9] = 2**32 - 1
    parent = wb.project.save_result(
        source_id=source["id"],
        kind="segmentation",
        arrays={"image": image_arr, "labels": labels},
        provenance={"selection": resolved, "geometry": geometry.to_dict()},
    )
    wb.project.review(parent["id"], parent["revision_hash"], "reviewed")
    binding = {
        "source_id": source["id"],
        "source_sha256": source["sha256"],
        "result_id": parent["id"],
        "revision_hash": parent["revision_hash"],
        "label_sha256": label_array_sha256(labels),
        "t": selected_t,
    }
    return wb, source, parent, labels, binding, [3, 2, 1], np.asarray(geometry.affine, dtype=float)


@pytest.fixture
def aniso_study(tmp_path):
    study = _create_anisotropic_study(tmp_path, rotated=False)
    try:
        yield study
    finally:
        study[0].close()
        _close_worker_rpc()


@pytest.fixture
def rotated_study(tmp_path):
    study = _create_anisotropic_study(tmp_path, rotated=True)
    try:
        yield study
    finally:
        study[0].close()
        _close_worker_rpc()


@pytest.mark.parametrize("use_rotated", [False, True])
def test_brush_worker_save_reopen_recalculation_and_undo(tmp_path, monkeypatch, use_rotated):
    wb, source, parent, labels, binding, offset, affine = _create_anisotropic_study(
        tmp_path, rotated=use_rotated
    )
    unit = parent["provenance"]["geometry"]["unit"]
    project_root = wb.project.root
    try:
        # Swept diagonal polyline bridging label 65536 and label 17 across Z, Y and X.
        points = [[6, 4, 2], [8, 5, 3], [9, 6, 4]]
        radius = 1.6
        request = {
            **binding,
            "from_label": 0,
            "to_label": 17,
            "points_source_xyz": points,
            "radius": radius,
            "unit": unit,
        }
        brush_mask = _brute_force_brush_mask(labels.shape, offset, affine, points, radius)
        expected = labels.copy()
        expected[brush_mask & (labels == 0)] = 17
        expected_changed = int(np.count_nonzero(expected != labels))
        expected_digest = label_array_sha256(expected)
        assert expected_changed > 0

        # Baseline measurements on parent before edit.
        probe_sphere = {
            "name": "Bridge probe",
            "center_source_xyz": [7, 5, 3],
            "radius": 2.0,
            "unit": unit,
            "rule": "any",
        }
        probe_box = {
            "name": "Bridge box",
            "start_xyz": [5, 3, 2],
            "stop_xyz": [11, 7, 5],
            "rule": "any",
        }
        parent_contacts = wb.execute("volume_contacts", binding)
        parent_sphere_rows = wb.execute(
            "volume_sphere_inspect", {**binding, "sphere": probe_sphere}
        )["rows"]
        parent_box_rows = wb.execute("volume_region_inspect", {**binding, "box": probe_box})["rows"]

        # Ensure preview and save stream without full load_array reads.
        before_bytes = wb.project.artifact_bytes_used()
        wb.close()

        # Execute preview and save through the actual worker JSON-lines boundary.
        with monkeypatch.context() as patch:
            patch.setattr(
                ResearchProject,
                "load_array",
                lambda *args, **kwargs: pytest.fail("Brush edit must stream retained volumes"),
            )
            preview = _worker_execute(project_root, "volume_relabel_preview", request)
            assert preview["binding"] == binding
            assert preview["changed_voxels"] == expected_changed
            assert preview["output_sha256"] == expected_digest
            expected_edit_sha = hashlib.sha256(
                canonical_json(
                    {
                        **binding,
                        "from_label": 0,
                        "to_label": 17,
                        "points_source_xyz": points,
                        "radius": radius,
                        "unit": unit,
                    }
                ).encode()
            ).hexdigest()
            assert preview["edit_sha256"] == expected_edit_sha
            assert research_rpc._ACTIVE.project.artifact_bytes_used() == before_bytes

            save_request = {
                **request,
                "output_sha256": preview["output_sha256"],
                "edit_sha256": preview["edit_sha256"],
            }
            saved = _worker_execute(project_root, "volume_relabel", save_request)
            assert saved["binding"] == binding
            assert saved["changed_voxels"] == expected_changed
            assert saved["label_sha256"] == expected_digest

            revised_worker = {
                **binding,
                "result_id": saved["result_id"],
                "revision_hash": saved["revision_hash"],
                "label_sha256": expected_digest,
            }
            worker_contacts = _worker_execute(project_root, "volume_contacts", revised_worker)
            assert worker_contacts["binding"] == revised_worker
            assert {o["label"]: o["voxels"] for o in worker_contacts["objects"]}[17] == int(
                np.count_nonzero(expected == 17)
            )

        worker_sphere = _worker_execute(
            project_root, "volume_sphere_inspect", {**revised_worker, "sphere": probe_sphere}
        )
        assert next(r for r in worker_sphere["rows"] if r["label"] == 17)["total"] == int(
            np.count_nonzero(expected == 17)
        )

        # Persist selection to child, then undo back to parent through worker RPC.
        selected_child = _worker_execute(
            project_root,
            "select_result",
            {
                "result_id": saved["result_id"],
                "revision_hash": saved["revision_hash"],
                "expected_revision": 0,
            },
        )
        assert selected_child["selection"]["data"] == {
            "result_id": saved["result_id"],
            "revision_hash": saved["revision_hash"],
        }
        undone = _worker_execute(
            project_root,
            "select_result",
            {
                "result_id": parent["id"],
                "revision_hash": parent["revision_hash"],
                "expected_revision": selected_child["selection"]["revision"],
            },
        )
        assert undone["selection"]["data"] == {
            "result_id": parent["id"],
            "revision_hash": parent["revision_hash"],
        }

        _close_worker_rpc()

        # Cold reopen from disk and verify provenance, immutability, recalculations, and undo state.
        with _reopened(project_root) as cold:
            child = cold.project.result(saved["result_id"])
            assert (
                cold.project.artifact_bytes_used() - before_bytes
                == (child["arrays"]["labels"]["bytes"])
            )
            assert child["kind"] == "volume-correction"
            assert child["parent_id"] == parent["id"]
            assert child["arrays"]["image"] == parent["arrays"]["image"]
            assert child["provenance"]["parent_result"] == {
                "result_id": parent["id"],
                "revision_hash": parent["revision_hash"],
                "source_id": source["id"],
                "source_sha256": source["sha256"],
            }
            context = cold.execute(
                "describe_result",
                {"result_id": child["id"], "revision_hash": child["revision_hash"]},
            )
            fields = {row["name"]: row["value"] for row in context["correction"]}
            assert fields["point_count"] == len(points)
            assert "points_source_xyz" not in fields
            assert fields["operation"] == "replace-id-in-physical-brush"
            assert fields["edit_sha256"] == expected_edit_sha
            vol_edit = child["provenance"]["volume_edit"]
            assert vol_edit == {
                "schema": "loci.volume-edit/v1",
                "input_sha256": binding["label_sha256"],
                "operation": "replace-id-in-physical-brush",
                "from_label": 0,
                "to_label": 17,
                "points_source_xyz": points,
                "radius": radius,
                "unit": unit,
                "edit_sha256": expected_edit_sha,
                "changed_voxels": expected_changed,
                "output_sha256": expected_digest,
            }
            assert child["provenance"]["measurement_channels"] == []
            assert not cold.project.review_history(child["id"])
            assert len(cold.project.review_history(parent["id"])) == 1

            # Verify parent is untouched and child matches oracle voxel-for-voxel.
            np.testing.assert_array_equal(
                cold.project.load_array(parent["arrays"]["labels"]), labels
            )
            np.testing.assert_array_equal(
                cold.project.load_array(child["arrays"]["labels"]), expected
            )

            # Verify describe_result lineage binding and correction summary.
            details = cold.execute(
                "describe_result",
                {"result_id": child["id"], "revision_hash": child["revision_hash"]},
            )
            assert details["parents"][0]["revision_bound"] is True
            assert details["parents"][0]["result_id"] == parent["id"]
            correction = {r["name"]: r["value"] for r in details["correction"]}
            assert correction["operation"] == "replace-id-in-physical-brush"
            assert correction["edit_sha256"] == expected_edit_sha
            assert correction["output_sha256"] == expected_digest
            assert correction["changed_voxels"] == expected_changed

            # Verify measurements & population_query recalculation.
            population = cold.execute(
                "population_query",
                {"result_id": child["id"], "revision_hash": child["revision_hash"]},
            )
            assert population["total_count"] == 3
            for row in child["provenance"]["measurements"]:
                coords = np.argwhere(expected == row["label"])
                assert row["voxel_count"] == int(coords.shape[0])
                assert row["bbox_start"] == coords.min(axis=0).tolist()
                assert row["bbox_stop_exclusive"] == (coords.max(axis=0) + 1).tolist()
                assert row["intensity"] == {}
                np.testing.assert_allclose(row["centroid_index"], coords.mean(axis=0))
                np.testing.assert_allclose(
                    row["centroid_world_xyz"], (affine @ [*coords.mean(axis=0)[::-1], 1])[:3]
                )

            # Verify contacts, sphere-region (spot) and box-region recalculation on child vs parent.
            revised = {
                **binding,
                "result_id": child["id"],
                "revision_hash": child["revision_hash"],
                "label_sha256": expected_digest,
            }
            child_contacts = cold.execute("volume_contacts", revised)
            assert child_contacts["binding"] == revised
            obj_counts = {o["label"]: o["voxels"] for o in child_contacts["objects"]}
            assert obj_counts[17] == int(np.count_nonzero(expected == 17))
            assert obj_counts[65536] == int(np.count_nonzero(expected == 65536))
            assert obj_counts[2**32 - 1] == 2
            # Verify exported contacts CSV binds to the new revision.
            csv_path = tmp_path / f"contacts_{int(use_rotated)}.csv"
            receipt = export_contacts(cold, revised, str(csv_path))
            assert receipt["sha256"] == hashlib.sha256(csv_path.read_bytes()).hexdigest()
            with csv_path.open(newline="") as handle:
                rows = list(csv.DictReader(handle))
            assert all(r["revision_hash"] == child["revision_hash"] for r in rows)

            child_sphere_rows = cold.execute(
                "volume_sphere_inspect", {**revised, "sphere": probe_sphere}
            )["rows"]
            child_box_rows = cold.execute("volume_region_inspect", {**revised, "box": probe_box})[
                "rows"
            ]
            child_sphere_17 = next(r for r in child_sphere_rows if r["label"] == 17)
            parent_sphere_17 = next(r for r in parent_sphere_rows if r["label"] == 17)
            assert child_sphere_17["total"] == parent_sphere_17["total"] + expected_changed
            assert child_sphere_17["inside"] > parent_sphere_17["inside"]
            child_box_17 = next(r for r in child_box_rows if r["label"] == 17)
            parent_box_17 = next(r for r in parent_box_rows if r["label"] == 17)
            assert child_box_17["total"] == parent_box_17["total"] + expected_changed
            assert child_box_17["inside"] > parent_box_17["inside"]

            # Verify undo selection persisted across cold reopen and parent metrics are preserved.
            selection_docs = cold.project.documents("selection", document_id=source["id"])
            assert len(selection_docs) == 1
            assert selection_docs[0]["data"] == {
                "result_id": parent["id"],
                "revision_hash": parent["revision_hash"],
            }
            assert cold.execute("volume_contacts", binding) == parent_contacts
            assert (
                cold.execute("volume_sphere_inspect", {**binding, "sphere": probe_sphere})["rows"]
                == parent_sphere_rows
            )
            assert (
                cold.execute("volume_region_inspect", {**binding, "box": probe_box})["rows"]
                == parent_box_rows
            )

            # Verify chaining a second brush edit (erase back to 0) on the volume-correction child.
            erase_req = {
                **revised,
                "from_label": 17,
                "to_label": 0,
                "points_source_xyz": [[9, 6, 4]],
                "radius": 0.6,
                "unit": unit,
            }
            erase_preview = cold.execute("volume_relabel_preview", erase_req)
            erase_saved = cold.execute(
                "volume_relabel",
                {
                    **erase_req,
                    "output_sha256": erase_preview["output_sha256"],
                    "edit_sha256": erase_preview["edit_sha256"],
                },
            )
            grandchild = cold.project.result(erase_saved["result_id"])
            assert grandchild["parent_id"] == child["id"]
            assert (
                grandchild["provenance"]["parent_result"]["revision_hash"]
                == (child["revision_hash"])
            )
            assert grandchild["provenance"]["volume_edit"]["operation"] == (
                "replace-id-in-physical-brush"
            )

            # Portable archive round-trip preserves brush correction revision.
            archive = tmp_path / f"portable_{int(use_rotated)}.zip"
            info = export_project(cold.project, archive)
            restored = import_project(
                archive,
                tmp_path / f"restored_{int(use_rotated)}",
                expected_archive_sha256=info["archive_sha256"],
            )
            assert restored.result(child["id"])["revision_hash"] == child["revision_hash"]
    finally:
        wb.close()
        _close_worker_rpc()


def test_brush_seam_crossing_chunks_and_z_bounds_skipping(aniso_study, monkeypatch):
    wb, _, parent, labels, binding, offset, affine = aniso_study
    unit = parent["provenance"]["geometry"]["unit"]
    # Keep brush at local z=2 (source z=3) with radius 1.4 < sz=3.0 -> z_bounds == (1, 4).
    points = [[6, 4, 3], [8, 5, 3]]
    radius = 1.4
    request = {
        **binding,
        "from_label": 0,
        "to_label": 17,
        "points_source_xyz": points,
        "radius": radius,
        "unit": unit,
    }
    expected_mask = _brute_force_brush_mask(labels.shape, offset, affine, points, radius)
    expected = labels.copy()
    expected[expected_mask & (labels == 0)] = 17
    expected_digest = label_array_sha256(expected)
    expected_changed = int(np.count_nonzero(expected != labels))
    assert expected_changed > 0

    baseline = wb.execute("volume_relabel_preview", request)
    assert baseline["changed_voxels"] == expected_changed
    assert baseline["output_sha256"] == expected_digest

    # Force unaligned seam-crossing chunks: 28 bytes (7 voxels) and 4 bytes (1 voxel).
    orig_scan = ResearchProject.scan_label_volume
    orig_contains = volume_brush.Brush.contains
    for chunk_bytes in (28, 4):
        seen_z: set[int] = set()

        def spy_contains(self, x, y, z, *, check=None, seen=seen_z):
            seen.update(int(v) for v in z.tolist())
            return orig_contains(self, x, y, z, check=check)

        def chunked_scan(self, artifact, visitor=None, *, chunk_bytes=chunk_bytes, guard=None):
            return orig_scan(self, artifact, visitor=visitor, chunk_bytes=chunk_bytes, guard=guard)

        with monkeypatch.context() as patch:
            patch.setattr(ResearchProject, "scan_label_volume", chunked_scan)
            patch.setattr(volume_brush.Brush, "contains", spy_contains)
            preview = wb.execute("volume_relabel_preview", request)
            assert preview == baseline
            # Plane z=5 is strictly outside brush z_bounds=(1, 4) for all chunk sizes;
            # single-voxel chunks must visit only z in [1, 4).
            assert 5 not in seen_z
            if chunk_bytes == 4:
                assert seen_z == {1, 2, 3}

            saved = wb.execute(
                "volume_relabel",
                {
                    **request,
                    "output_sha256": preview["output_sha256"],
                    "edit_sha256": preview["edit_sha256"],
                },
            )
            child = wb.project.result(saved["result_id"])
            np.testing.assert_array_equal(
                wb.project.load_array(child["arrays"]["labels"]), expected
            )


def test_brush_repeated_reversed_paths_and_tampered_previews_including_equal_masks(aniso_study):
    wb, _, parent, labels, binding, offset, affine = aniso_study
    unit = parent["provenance"]["geometry"]["unit"]
    forward = [[6, 4, 2], [8, 5, 3], [9, 6, 4]]
    reversed_path = list(reversed(forward))
    repeated_path = [
        [6, 4, 2],
        [6, 4, 2],
        [8, 5, 3],
        [9, 6, 4],
        [8, 5, 3],
        [9, 6, 4],
        [9, 6, 4],
    ]
    radius = 1.6
    base = {**binding, "from_label": 0, "to_label": 17, "radius": radius, "unit": unit}

    p_fwd = wb.execute("volume_relabel_preview", {**base, "points_source_xyz": forward})
    p_rev = wb.execute("volume_relabel_preview", {**base, "points_source_xyz": reversed_path})
    p_rep = wb.execute("volume_relabel_preview", {**base, "points_source_xyz": repeated_path})

    # Reversed and repeated paths produce the exact same voxel mask and output digest,
    # but each carries its own exact edit_sha256 bound to the submitted polyline.
    assert p_fwd["output_sha256"] == p_rev["output_sha256"] == p_rep["output_sha256"]
    assert p_fwd["changed_voxels"] == p_rev["changed_voxels"] == p_rep["changed_voxels"] > 0
    assert len({p_fwd["edit_sha256"], p_rev["edit_sha256"], p_rep["edit_sha256"]}) == 3

    # Single-point brush matches physical sphere output identically, with distinct edit_sha256.
    single_pt = [6, 4, 2]
    p_single = wb.execute("volume_relabel_preview", {**base, "points_source_xyz": [single_pt]})
    p_single_rep = wb.execute(
        "volume_relabel_preview", {**base, "points_source_xyz": [single_pt, single_pt, single_pt]}
    )
    p_sphere = wb.execute("volume_relabel_preview", {**base, "center_source_xyz": single_pt})
    assert p_single["output_sha256"] == p_single_rep["output_sha256"] == p_sphere["output_sha256"]
    assert (
        p_single["changed_voxels"] == p_single_rep["changed_voxels"] == p_sphere["changed_voxels"]
    )
    assert len({p_single["edit_sha256"], p_single_rep["edit_sha256"], p_sphere["edit_sha256"]}) == 3

    # Tampered previews that produce IDENTICAL output masks MUST still be refused on save.
    before_bytes = wb.project.artifact_bytes_used()
    save_fwd = {
        **base,
        "points_source_xyz": forward,
        "output_sha256": p_fwd["output_sha256"],
        "edit_sha256": p_fwd["edit_sha256"],
    }
    # 1. Reversed stroke reusing forward edit_sha256 (equal output_sha256).
    with pytest.raises(ValueError, match="brush differs"):
        wb.execute("volume_relabel", {**save_fwd, "points_source_xyz": reversed_path})
    # 2. Repeated stroke reusing forward edit_sha256 (equal output_sha256).
    with pytest.raises(ValueError, match="brush differs"):
        wb.execute("volume_relabel", {**save_fwd, "points_source_xyz": repeated_path})
    # 3. Slightly perturbed radius with equal mask reusing forward edit_sha256.
    p_eps = wb.execute(
        "volume_relabel_preview",
        {**base, "points_source_xyz": forward, "radius": radius + 1e-10},
    )
    assert p_eps["output_sha256"] == p_fwd["output_sha256"]
    with pytest.raises(ValueError, match="brush differs"):
        wb.execute("volume_relabel", {**save_fwd, "radius": radius + 1e-10})
    # 4. Sphere edit_sha256 reused on equivalent singleton brush.
    with pytest.raises(ValueError, match="brush differs"):
        wb.execute(
            "volume_relabel",
            {
                **base,
                "points_source_xyz": [single_pt],
                "output_sha256": p_single["output_sha256"],
                "edit_sha256": p_sphere["edit_sha256"],
            },
        )
    # 5. Tampered output_sha256 with valid edit_sha256.
    with pytest.raises(ValueError, match="differ from the preview"):
        wb.execute("volume_relabel", {**save_fwd, "output_sha256": "0" * 64})
    # 6. Missing edit_sha256 or uppercase hex.
    with pytest.raises(ValueError):
        wb.execute("volume_relabel", {k: v for k, v in save_fwd.items() if k != "edit_sha256"})
    with pytest.raises(ValueError, match="Invalid volume fingerprint"):
        wb.execute("volume_relabel", {**save_fwd, "edit_sha256": p_fwd["edit_sha256"].upper()})

    assert [r["id"] for r in wb.project.list_results()] == [parent["id"]]
    assert wb.project.artifact_bytes_used() == before_bytes
    assert not list(wb.project.root.glob(".array-*"))


def test_brush_validation_ranges_geometry_disjoint_variants_and_box_sphere_intact(
    aniso_study, tmp_path
):
    wb, source, parent, labels, binding, offset, _ = aniso_study
    unit = parent["provenance"]["geometry"]["unit"]
    valid = {
        **binding,
        "from_label": 0,
        "to_label": 17,
        "points_source_xyz": [[6, 4, 2], [8, 5, 3]],
        "radius": 1.5,
        "unit": unit,
    }
    before_bytes = wb.project.artifact_bytes_used()

    # Exact upper point count boundary (2048 points) succeeds; 2049 points is rejected.
    max_pts = [[6, 4, 2] if i % 2 == 0 else [7, 4, 2] for i in range(2048)]
    p_max = wb.execute("volume_relabel_preview", {**valid, "points_source_xyz": max_pts})
    assert p_max["changed_voxels"] > 0

    invalid_cases = (
        ("points_source_xyz", []),
        ("points_source_xyz", max_pts + [[6, 4, 2]]),
        ("points_source_xyz", ([6, 4, 2],)),
        ("points_source_xyz", [(6, 4, 2)]),
        ("points_source_xyz", [[6, 4]]),
        ("points_source_xyz", [[6, 4, 2, 0]]),
        ("points_source_xyz", [[True, 4, 2]]),
        ("points_source_xyz", [[6.0, 4, 2]]),
        ("points_source_xyz", [[2, 4, 2]]),  # below source offset x=3
        ("points_source_xyz", [[13, 4, 2]]),  # at offset + width = 13
        ("points_source_xyz", [[6, 1, 2]]),  # below source offset y=2
        ("points_source_xyz", [[6, 10, 2]]),  # at offset + height = 10
        ("points_source_xyz", [[6, 4, 0]]),  # below source offset z=1
        ("points_source_xyz", [[6, 4, 7]]),  # at offset + depth = 7
        ("radius", 0),
        ("radius", -0.0),
        ("radius", -1.5),
        ("radius", False),
        ("radius", "1.5"),
        ("radius", float("nan")),
        ("radius", float("inf")),
        ("unit", "pixel"),
        ("unit", "mm"),
        ("unit", 123),
        ("from_label", 17),  # same as to_label
        ("from_label", False),
        ("to_label", 999),  # absent from grid
        ("to_label", 2**32),
        ("from_label", 999),  # no matching voxels in brush
        ("center_source_xyz", [6, 4, 2]),  # mixed brush + sphere
        ("start_xyz", [3, 2, 1]),  # mixed brush + box
        ("stop_xyz", [5, 4, 3]),  # mixed brush + box
        ("edit_sha256", "a" * 64),  # preview must not accept edit_sha256
        ("output_sha256", "a" * 64),  # preview must not accept output_sha256
        ("extra", True),
        ("source_sha256", "0" * 64),
        ("revision_hash", "0" * 64),
        ("label_sha256", "0" * 64),
        ("t", 0),
    )
    for key, value in invalid_cases:
        with pytest.raises(ValueError):
            wb.execute("volume_relabel_preview", {**valid, key: value})

    # Mixing box + sphere + brush is also rejected.
    with pytest.raises(ValueError, match="exactly one"):
        wb.execute(
            "volume_relabel_preview",
            {**valid, "start_xyz": [3, 2, 1], "stop_xyz": [5, 4, 3]},
        )

    # Box and sphere variants remain completely intact on the same study.
    box_preview = wb.execute(
        "volume_relabel_preview",
        {
            **binding,
            "from_label": 0,
            "to_label": 17,
            "start_xyz": [7, 4, 2],
            "stop_xyz": [9, 6, 4],
        },
    )
    assert "edit_sha256" not in box_preview and box_preview["changed_voxels"] > 0
    sphere_preview = wb.execute(
        "volume_relabel_preview",
        {
            **binding,
            "from_label": 0,
            "to_label": 17,
            "center_source_xyz": [6, 4, 2],
            "radius": 1.5,
            "unit": unit,
        },
    )
    assert "edit_sha256" in sphere_preview and sphere_preview["changed_voxels"] > 0

    # Uncalibrated pixel-unit volume must refuse brush edits.
    uncal_wb = Workbench(ResearchProject.create(tmp_path / "uncal_study", "Uncalibrated"))
    try:
        raw = np.arange(4 * 5 * 6, dtype=np.uint16).reshape(4, 5, 6)
        uncal_path = tmp_path / "uncal.ome.tif"
        tifffile.imwrite(
            uncal_path, raw, ome=True, photometric="minisblack", metadata={"axes": "ZYX"}
        )
        uncal_src = uncal_wb.import_native(str(uncal_path))
        img, geom, sel = uncal_wb.load_scalar(
            uncal_src["id"],
            {
                "x": 0,
                "y": 0,
                "width": 6,
                "height": 5,
                "z": 0,
                "z_stop": 4,
                "t": 0,
                "c": 0,
                "level": 0,
            },
        )
        assert geom.unit == "pixel"
        uncal_lbl = np.zeros((4, 5, 6), dtype=np.uint32)
        uncal_lbl[1, 1, 1] = 5
        uncal_res = uncal_wb.project.save_result(
            source_id=uncal_src["id"],
            kind="segmentation",
            arrays={"image": img, "labels": uncal_lbl},
            provenance={"selection": sel, "geometry": geom.to_dict()},
        )
        with pytest.raises(ValueError, match="calibrated"):
            uncal_wb.execute(
                "volume_relabel_preview",
                {
                    "source_id": uncal_src["id"],
                    "source_sha256": uncal_src["sha256"],
                    "result_id": uncal_res["id"],
                    "revision_hash": uncal_res["revision_hash"],
                    "label_sha256": label_array_sha256(uncal_lbl),
                    "t": 0,
                    "from_label": 0,
                    "to_label": 5,
                    "points_source_xyz": [[1, 1, 1], [2, 1, 1]],
                    "radius": 1.0,
                    "unit": "pixel",
                },
            )
    finally:
        uncal_wb.close()

    # Singular/invalid affine geometry on result record must refuse brush edits.
    bad_wb = Workbench(ResearchProject.create(tmp_path / "bad_geom_study", "Bad geometry"))
    try:
        raw = np.arange(4 * 5 * 6, dtype=np.uint16).reshape(4, 5, 6)
        p = tmp_path / "bad_geom.ome.tif"
        tifffile.imwrite(
            p,
            raw,
            ome=True,
            photometric="minisblack",
            metadata={
                "axes": "ZYX",
                "PhysicalSizeX": 0.5,
                "PhysicalSizeY": 1.0,
                "PhysicalSizeZ": 2.0,
            },
        )
        src = bad_wb.import_native(str(p))
        img, geom, sel = bad_wb.load_scalar(
            src["id"],
            {
                "x": 0,
                "y": 0,
                "width": 6,
                "height": 5,
                "z": 0,
                "z_stop": 4,
                "t": 0,
                "c": 0,
                "level": 0,
            },
        )
        lbl = np.zeros((4, 5, 6), dtype=np.uint32)
        lbl[1, 1, 1] = 5
        res = bad_wb.project.save_result(
            source_id=src["id"],
            kind="segmentation",
            arrays={"image": img, "labels": lbl},
            provenance={"selection": sel, "geometry": geom.to_dict()},
        )
        updated = copy.deepcopy(bad_wb.project.result(res["id"], verify_scientific_arrays=False))
        updated["provenance"]["geometry"]["affine"][0][0] = 0.0
        updated.pop("revision_hash")
        updated["revision_hash"] = hashlib.sha256(canonical_json(updated).encode()).hexdigest()
        with bad_wb.project.connection() as conn:
            conn.execute(
                "UPDATE results SET record=? WHERE id=?", (canonical_json(updated), res["id"])
            )
        with pytest.raises(ValueError):
            bad_wb.execute(
                "volume_relabel_preview",
                {
                    "source_id": src["id"],
                    "source_sha256": src["sha256"],
                    "result_id": res["id"],
                    "revision_hash": updated["revision_hash"],
                    "label_sha256": label_array_sha256(lbl),
                    "t": 0,
                    "from_label": 0,
                    "to_label": 5,
                    "points_source_xyz": [[1, 1, 1]],
                    "radius": 1.0,
                    "unit": geom.unit,
                },
            )
    finally:
        bad_wb.close()

    assert [r["id"] for r in wb.project.list_results()] == [parent["id"]]
    assert wb.project.artifact_bytes_used() == before_bytes
    assert not list(wb.project.root.glob(".array-*"))


def test_brush_cancellation_refusal_cleanup_and_authority_boundaries(aniso_study, monkeypatch):
    wb, source, parent, labels, binding, _, _ = aniso_study
    unit = parent["provenance"]["geometry"]["unit"]
    # Build >16 distinct segments so BVH path and mid-brush cancellation checks are exercised.
    stroke = [[3 + (i % 9), 2 + ((i // 2) % 7), 1 + (i % 5)] for i in range(40)]
    request = {
        **binding,
        "from_label": 0,
        "to_label": 17,
        "points_source_xyz": stroke,
        "radius": 1.2,
        "unit": unit,
    }
    before_bytes = wb.project.artifact_bytes_used()
    preview = wb.execute("volume_relabel_preview", request)
    save_req = {
        **request,
        "output_sha256": preview["output_sha256"],
        "edit_sha256": preview["edit_sha256"],
    }

    # 1. Mid-brush cancellation inside Brush.contains() during save leaves no staged files.
    seen_checks = {"count": 0}
    orig_contains = volume_brush.Brush.contains

    def spy_contains(self, x, y, z, *, check=None):
        assert check is not None

        def wrapped():
            seen_checks["count"] += 1
            check()

        return orig_contains(self, x, y, z, check=wrapped)

    calls = {"n": 0}

    def cancel_inside_brush():
        calls["n"] += 1
        if seen_checks["count"] >= 2:
            raise RuntimeError("cancelled during brush stream")

    with monkeypatch.context() as patch:
        patch.setattr(volume_brush.Brush, "contains", spy_contains)
        with pytest.raises(RuntimeError, match="cancelled during brush stream"):
            wb.execute("volume_relabel", save_req, publication_guard=cancel_inside_brush)
    assert seen_checks["count"] >= 2
    assert not list(wb.project.root.glob(".array-*"))
    assert wb.project.artifact_bytes_used() == before_bytes
    assert [r["id"] for r in wb.project.list_results()] == [parent["id"]]

    # 2. Immediate cancellation before staging refuses preview and save cleanly.
    def cancel_now():
        raise RuntimeError("already cancelled")

    with pytest.raises(RuntimeError, match="already cancelled"):
        wb.execute("volume_relabel_preview", request, publication_guard=cancel_now)
    with pytest.raises(RuntimeError, match="already cancelled"):
        wb.execute("volume_relabel", save_req, publication_guard=cancel_now)
    assert not list(wb.project.root.glob(".array-*"))
    assert wb.project.artifact_bytes_used() == before_bytes

    # 3. Contact-scan pair limit refusal cleans up staged .array-* artifact.
    with monkeypatch.context() as patch:
        patch.setattr(volume_contact_scan, "_MAX_PAIRS", 0)
        with pytest.raises(ValueError, match="distinct label pairs"):
            wb.execute("volume_relabel", save_req)
    assert not list(wb.project.root.glob(".array-*"))
    assert wb.project.artifact_bytes_used() == before_bytes
    assert [r["id"] for r in wb.project.list_results()] == [parent["id"]]

    # 4. Authority boundary: volume_relabel_preview and volume_relabel stay out of agent actions.
    assert "volume_relabel_preview" not in AGENT_ACTION_REQUESTS
    assert "volume_relabel" not in AGENT_ACTION_REQUESTS

    # 5. Authority boundary: immutable derived result kinds/provenance refuse brush edits.
    image_arr = wb.project.load_array(parent["arrays"]["image"])
    derived = wb.project.save_result(
        source_id=source["id"],
        kind="segmentation",
        arrays={"image": image_arr, "labels": labels},
        provenance={
            "selection": parent["provenance"]["selection"],
            "geometry": parent["provenance"]["geometry"],
            "derived_measurement_arrays": ["custom"],
        },
    )
    with pytest.raises(ValueError, match="editable scalar segmentation"):
        wb.execute(
            "volume_relabel_preview",
            {
                **request,
                "result_id": derived["id"],
                "revision_hash": derived["revision_hash"],
            },
        )


def test_brush_nonzero_relabel_creates_contacts_and_full_erase_removes_sparse_id(aniso_study):
    wb, _, parent, labels, binding, offset, affine = aniso_study
    unit = parent["provenance"]["geometry"]["unit"]

    # Relabel part of 65536 into 17 so 17 and 65536 share exact voxel faces.
    points = [[4, 3, 2], [5, 3, 2]]
    radius = 0.6
    req = {
        **binding,
        "from_label": 65536,
        "to_label": 17,
        "points_source_xyz": points,
        "radius": radius,
        "unit": unit,
    }
    mask = _brute_force_brush_mask(labels.shape, offset, affine, points, radius)
    expected = labels.copy()
    expected[mask & (labels == 65536)] = 17
    preview = wb.execute("volume_relabel_preview", req)
    assert preview["changed_voxels"] == int(np.count_nonzero(expected != labels))
    assert preview["output_sha256"] == label_array_sha256(expected)
    saved = wb.execute(
        "volume_relabel",
        {**req, "output_sha256": preview["output_sha256"], "edit_sha256": preview["edit_sha256"]},
    )
    revised = {
        **binding,
        "result_id": saved["result_id"],
        "revision_hash": saved["revision_hash"],
        "label_sha256": saved["label_sha256"],
    }
    contacts = wb.execute("volume_contacts", revised)
    assert len(contacts["contacts"]) == 1
    pair = contacts["contacts"][0]
    assert (pair["a"], pair["b"]) == (17, 65536)
    assert sum(pair["faces_xyz"]) > 0 and pair["area"] > 0.0

    # Erase both sparse 2**32 - 1 corner voxels with one two-point brush stroke.
    erase_pts = [[3, 2, 1], [12, 9, 6]]
    erase_req = {
        **revised,
        "from_label": 2**32 - 1,
        "to_label": 0,
        "points_source_xyz": erase_pts,
        "radius": 0.1,
        "unit": unit,
    }
    erase_preview = wb.execute("volume_relabel_preview", erase_req)
    assert erase_preview["changed_voxels"] == 2
    erase_saved = wb.execute(
        "volume_relabel",
        {
            **erase_req,
            "output_sha256": erase_preview["output_sha256"],
            "edit_sha256": erase_preview["edit_sha256"],
        },
    )
    erased_binding = {
        **binding,
        "result_id": erase_saved["result_id"],
        "revision_hash": erase_saved["revision_hash"],
        "label_sha256": erase_saved["label_sha256"],
    }
    erased_contacts = wb.execute("volume_contacts", erased_binding)
    assert [o["label"] for o in erased_contacts["objects"]] == [17, 65536]
    erased_pop = wb.execute(
        "population_query",
        {"result_id": erase_saved["result_id"], "revision_hash": erase_saved["revision_hash"]},
    )
    assert erased_pop["total_count"] == 2
