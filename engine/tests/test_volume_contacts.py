"""End-to-end spatial, revision, file and calibrated export checks on three native sources."""

import csv
import hashlib

import numpy as np
import pytest
from test_volume_labels import scene  # noqa: F401
from test_volume_regions import reopened_study

from loci_engine.research_annotations import label_array_sha256
from loci_engine.research_interchange import export_project, import_project
from loci_engine.volume_contacts import export_contacts


def binding_for(fixture):
    _, source, _, _, labels, query, _ = fixture
    return {**query, "source_sha256": source["sha256"], "label_sha256": label_array_sha256(labels)}


def change(binding):
    return {
        **binding,
        "from_label": 0,
        "to_label": 17,
        "start_xyz": [5, 2, 1],
        "stop_xyz": [6, 4, 5],
    }


def test_contact_correction_reopen_and_export(scene, tmp_path, monkeypatch):  # noqa: F811
    wb, source, _, parent, labels, _, affine = scene
    binding = binding_for(scene)
    edit = change(binding)
    expected = labels.copy()
    expected[:, 1:3, 3] = 17
    digest = label_array_sha256(expected)
    with monkeypatch.context() as patch:

        def no_full_read(*args, **kwargs):
            pytest.fail("Correction must stream retained volumes")

        patch.setattr(wb.project, "load_array", no_full_read)
        before = wb.project.artifact_bytes_used()
        preview = wb.execute("volume_relabel_preview", edit)
        assert preview == {"binding": binding, "changed_voxels": 8, "output_sha256": digest}
        assert wb.project.artifact_bytes_used() == before
        saved = wb.execute("volume_relabel", {**edit, "output_sha256": digest})
        assert saved["changed_voxels"] == 8 and saved["label_sha256"] == digest
        child = wb.project.result(saved["result_id"])
        assert wb.project.artifact_bytes_used() - before == child["arrays"]["labels"]["bytes"]
    assert child["parent_id"] == parent["id"]
    assert child["arrays"]["image"] == parent["arrays"]["image"]
    assert child["provenance"]["parent_result"]["revision_hash"] == parent["revision_hash"]
    assert child["provenance"]["runtime"]["resolved_device"] == "cpu"
    details = wb.execute(
        "describe_result", {"result_id": child["id"], "revision_hash": child["revision_hash"]}
    )
    assert details["parents"][0]["revision_bound"] is True
    assert details["parents"][0]["result_id"] == parent["id"]
    correction = {r["name"]: r["value"] for r in details["correction"]}
    assert correction["output_sha256"] == digest
    assert correction["start_xyz"] == edit["start_xyz"]
    assert correction["changed_voxels"] == 8
    assert [row["voxel_count"] for row in child["provenance"]["measurements"]] == [9, 16, 2]
    population = wb.execute(
        "population_query", {"result_id": child["id"], "revision_hash": child["revision_hash"]}
    )
    assert population["total_count"] == 3
    for row in child["provenance"]["measurements"]:
        coords = np.argwhere(expected == row["label"])
        assert row["bbox_start"] == coords.min(axis=0).tolist()
        assert row["bbox_stop_exclusive"] == (coords.max(axis=0) + 1).tolist()
        assert row["intensity"] == {}
        np.testing.assert_allclose(row["centroid_index"], coords.mean(axis=0))
        np.testing.assert_allclose(
            row["centroid_world_xyz"], (affine @ [*coords.mean(axis=0)[::-1], 1])[:3]
        )
    assert not wb.project.review_history(child["id"])
    np.testing.assert_array_equal(wb.project.load_array(parent["arrays"]["labels"]), labels)
    np.testing.assert_array_equal(wb.project.load_array(child["arrays"]["labels"]), expected)
    revised = {
        **binding,
        **{key: saved[key] for key in ("result_id", "revision_hash", "label_sha256")},
    }
    with reopened_study(wb.project.root) as cold:
        report = cold.execute("volume_contacts", revised)
        assert report["binding"] == revised
        assert len(report["contacts"]) == 1
        pair = report["contacts"][0]
        assert (pair["a"], pair["b"], pair["faces_xyz"]) == (17, 65536, [8, 0, 0])
        assert pair["area"] == pytest.approx(
            8 * np.linalg.norm(affine[:3, 1]) * np.linalg.norm(affine[:3, 2])
        )
        target = tmp_path / "contacts.csv"
        receipt = export_contacts(cold, revised, str(target))
        assert receipt["sha256"] == hashlib.sha256(target.read_bytes()).hexdigest()
        with target.open(newline="") as handle:
            rows = list(csv.DictReader(handle))
        assert receipt["rows"] == len(rows) == 2
        assert rows[1]["label_a"] == str(2**32 - 1) and rows[1]["label_b"] == ""
        assert rows[1]["shared_face_area"] == "" and rows[1]["review"] == "pending"
        row = rows[0]
        assert (
            row["revision_hash"] == child["revision_hash"]
            and row["source_sha256"] == source["sha256"]
        )
        assert float(row["volume_a"]) == pytest.approx(9 * abs(np.linalg.det(affine[:3, :3])))
        for side in "ab":
            x, y, z = [int(row[f"{side}_{axis}"]) for axis in "xyz"]
            assert expected[z - 1, y - 1, x - 2] == int(row[f"label_{side}"])
        assert float(row["shared_face_area"]) == pair["area"]
        with pytest.raises(ValueError, match="exists"):
            export_contacts(cold, revised, str(target))
        with pytest.raises(ValueError, match="outside"):
            export_contacts(cold, revised, str(cold.project.root / "study.csv"))
    archive = tmp_path / "portable.zip"
    info = export_project(wb.project, archive)
    restored = import_project(
        archive, tmp_path / "restored", expected_archive_sha256=info["archive_sha256"]
    )
    assert restored.result(child["id"])["revision_hash"] == saved["revision_hash"]


def test_correction_rejects_invalid_or_stale_input(scene, tmp_path):  # noqa: F811
    wb, _, _, parent, _, _, _ = scene
    binding = binding_for(scene)
    edit = change(binding)
    before = wb.project.artifact_bytes_used()
    for key, value in (
        ("source_sha256", "0" * 64),
        ("revision_hash", "0" * 64),
        ("label_sha256", "0" * 64),
        ("t", True),
        ("from_label", False),
        ("to_label", 0),
        ("to_label", 42),
        ("to_label", 2**32),
        ("start_xyz", [1, 2, 1]),
        ("start_xyz", [2, 1.5, 1]),
        ("stop_xyz", [7, 4, 6]),
        ("stop_xyz", [5, 4, 4]),
        ("extra", True),
        ("from_label", 65536),
    ):
        with pytest.raises(ValueError):
            wb.execute("volume_relabel_preview", {**edit, key: value})
    with pytest.raises(ValueError, match="differ from the preview"):
        wb.execute("volume_relabel", {**edit, "output_sha256": "a" * 64})
    assert [r["id"] for r in wb.project.list_results()] == [parent["id"]]
    assert wb.project.artifact_bytes_used() == before
    assert not list(wb.project.root.glob(".array-*"))
    target = tmp_path / "bad.csv"
    with pytest.raises(ValueError, match="fingerprint"):
        export_contacts(wb, {**binding, "label_sha256": "a" * 64}, str(target))
    assert not target.exists()


def test_rejected_contact_scan_cleans_staged_correction(scene, monkeypatch):  # noqa: F811
    from loci_engine import volume_contact_scan

    wb = scene[0]
    edit = change(binding_for(scene))
    before = wb.project.artifact_bytes_used()
    preview = wb.execute("volume_relabel_preview", edit)
    monkeypatch.setattr(volume_contact_scan, "_MAX_PAIRS", 0)
    with pytest.raises(ValueError, match="distinct label pairs"):
        wb.execute("volume_relabel", {**edit, "output_sha256": preview["output_sha256"]})
    assert not list(wb.project.root.glob(".array-*"))
    assert wb.project.artifact_bytes_used() == before
    assert len(wb.project.list_results()) == 1


def test_sphere_relabels_exact_native_centres_across_reopen(scene, monkeypatch):  # noqa: F811
    wb, _, _, parent, labels, _, affine = scene
    binding = binding_for(scene)
    unit = parent["provenance"]["geometry"]["unit"]
    center = [4, 3, 2]
    radius = float(np.linalg.norm(affine[:3, 2]))
    request = {
        **binding,
        "from_label": 0,
        "to_label": 17,
        "center_source_xyz": center,
        "unit": unit,
        "radius": radius,
    }
    expected = labels.copy()
    for z, y, x in np.ndindex(labels.shape):
        delta = np.array([x + 2, y + 1, z + 1]) - center
        if np.linalg.norm(affine[:3, :3] @ delta) <= radius and labels[z, y, x] == 0:
            expected[z, y, x] = 17
    changed = int(np.count_nonzero(expected != labels))
    digest = label_array_sha256(expected)
    assert changed > 0
    before = wb.project.artifact_bytes_used()
    with monkeypatch.context() as patch:
        patch.setattr(wb.project, "load_array", lambda *_: pytest.fail("unexpected full read"))
        checked = wb.execute("volume_relabel_preview", request)
        assert checked["changed_voxels"] == changed and checked["output_sha256"] == digest
        assert wb.project.artifact_bytes_used() == before
        save = {**request, "output_sha256": digest, "edit_sha256": checked["edit_sha256"]}
        with pytest.raises(ValueError, match="sphere differs"):
            wb.execute("volume_relabel", {**save, "radius": radius + 1e-10})
        with pytest.raises(ValueError, match="differ from"):
            wb.execute("volume_relabel", {**save, "output_sha256": "0" * 64})
        assert wb.project.artifact_bytes_used() == before
        saved = wb.execute("volume_relabel", save)
    with reopened_study(wb.project.root) as cold:
        child = cold.project.result(saved["result_id"])
        assert child["parent_id"] == parent["id"]
        np.testing.assert_array_equal(cold.project.load_array(parent["arrays"]["labels"]), labels)
        np.testing.assert_array_equal(cold.project.load_array(child["arrays"]["labels"]), expected)
        fields = cold.execute(
            "describe_result",
            {"result_id": child["id"], "revision_hash": child["revision_hash"]},
        )["correction"]
        description = {r["name"]: r["value"] for r in fields}
        for key in ("center_source_xyz", "radius", "unit", "edit_sha256", "output_sha256"):
            assert description[key] == save[key]
        assert description["operation"] == "replace-id-in-physical-sphere"


def test_sphere_rejects_incomplete_ambiguous_and_invalid_shapes(scene):  # noqa: F811
    wb, _, _, parent, _, _, _ = scene
    request = {
        **binding_for(scene),
        "from_label": 65536,
        "to_label": 0,
        "center_source_xyz": [3, 2, 1],
        "radius": 0.01,
        "unit": parent["provenance"]["geometry"]["unit"],
    }
    assert wb.execute("volume_relabel_preview", request)["changed_voxels"] == 1
    before = wb.project.artifact_bytes_used()
    for key, value in (
        ("center_source_xyz", [1, 2, 1]),
        ("center_source_xyz", [3, True, 1]),
        ("unit", "pixel"),
        ("unit", "cm"),
        ("radius", False),
        ("radius", "2"),
        ("radius", 0),
        ("radius", -1.0),
        ("radius", float("nan")),
        ("radius", float("inf")),
        ("start_xyz", [2, 1, 1]),
        ("stop_xyz", [4, 3, 2]),
    ):
        with pytest.raises(ValueError):
            wb.execute("volume_relabel_preview", {**request, key: value})
    with pytest.raises(ValueError, match="No matching"):
        wb.execute("volume_relabel_preview", {**request, "from_label": 17})
    with pytest.raises(ValueError):
        wb.execute("volume_relabel", {**request, "output_sha256": "0" * 64})
    assert wb.project.artifact_bytes_used() == before
