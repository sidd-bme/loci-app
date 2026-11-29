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
