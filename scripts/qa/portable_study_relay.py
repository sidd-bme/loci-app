"""Cross-platform relay of a generated, calibrated study. Never send a real study."""

from __future__ import annotations

import argparse
import hashlib
import json
import platform
from pathlib import Path

import numpy as np
import tifffile

from loci_engine.native_image import NativeSourceChangedError
from loci_engine.research_interchange import (
    export_project,
    import_project,
    relink_interchanged_source,
)
from loci_engine.research_project import ResearchProject, canonical_json
from loci_engine.workbench import Workbench


def fixture(root):
    source = root / "raw.ome.tif"
    channels = np.zeros((2, 5, 20, 22), np.uint16)
    channels[0, 1:4, 3:7, 3:7] = 100
    channels[0, 1:4, 11:15, 12:16] = 110
    z, y, x = np.indices(channels.shape[1:])
    channels[1] = 10 * z + y + 2 * x + 1
    tifffile.imwrite(
        source,
        channels,
        photometric="minisblack",
        ome=True,
        metadata={
            "UUID": "urn:uuid:12c95a33-e8ab-42b3-80e6-8737a284061d",
            "axes": "CZYX",
            "PhysicalSizeX": 0.5,
            "PhysicalSizeY": 0.5,
            "PhysicalSizeZ": 2.0,
            "PhysicalSizeXUnit": "µm",
            "PhysicalSizeYUnit": "µm",
            "PhysicalSizeZUnit": "µm",
            "Channel": {"Name": ["Objects", "Signal"]},
        },
    )
    return source, channels


def create(target, source):
    wb = Workbench(ResearchProject.create(target, "Calibrated 3D · 体积"))
    try:
        sid = wb.import_native(str(source))["id"]
        saved = wb.execute(
            "run_recipe",
            {
                "source_id": sid,
                "selection": {"z": 0, "z_stop": 5},
                "recipe": {
                    "segmentation": {"method": "components", "threshold": 50},
                    "measurement_channels": [0, 1],
                },
            },
        )["result"]
        binding = {"result_id": saved["id"], "revision_hash": saved["revision_hash"]}
        wb.project.review(saved["id"], saved["revision_hash"], "reviewed")
        info = wb.execute("correction_info", binding)
        wb.execute(
            "correct_result",
            {
                **binding,
                "operations": [
                    {
                        "op": "merge",
                        "expected_input_sha256": info["label_sha256"],
                        "source_labels": [1, 2],
                        "target_label": 2,
                    }
                ],
            },
        )
        wb.project.put_document("sample", sid, {"condition": "Synthetic β"}, expected_revision=0)
        wb.project.put_document(
            "model",
            "c" * 32,
            {
                "schema": "loci.managed-model/v1",
                "private_path": str(target.parent / "absent-model"),
                "package": {"package_sha256": "7" * 64},
                "reference_qualification": {"passed": True},
                "import_working_bytes": 1024**2,
            },
            expected_revision=0,
        )
    finally:
        wb.close()


def verify(project, channels):
    results = list(project.iter_results())
    parent, child = sorted(results, key=lambda r: bool(r.get("parent_id")))
    assert child["parent_id"] == parent["id"]
    assert child["provenance"]["correction"]["parent_revision_hash"] == parent["revision_hash"]
    review = project.review_state(parent["id"])
    assert review["disposition"] == "reviewed" and project.review_state(child["id"]) is None
    expected = (channels[0] == 100).astype(np.uint32) + 2 * (channels[0] == 110).astype(np.uint32)
    for result, labels in ((parent, expected), (child, np.where(expected, 2, 0).astype(np.uint32))):
        actual = project.load_array(result["arrays"]["labels"])
        np.testing.assert_array_equal(actual, labels)
        rows = result["provenance"]["measurements"]
        assert len(rows) == len(np.unique(labels)) - 1
        for row in rows:
            voxels = labels == row["label"]
            assert row["voxel_count"] == voxels.sum()
            assert row["measure"] == voxels.sum() * 0.5
            for c, name in enumerate(("1: Objects", "2: Signal")):
                stats = row["intensity"][name]
                assert stats["sum"] == channels[c][voxels].sum()
                assert stats["mean"] == channels[c][voxels].mean()
    (sample,) = project.documents("sample")
    assert sample["data"] == {"condition": "Synthetic β"}
    state = [project.meta, sample, results, review]
    return hashlib.sha256(canonical_json(state).encode()).hexdigest()


def relay(root: Path, archive=None, sha256=None):
    if not __debug__ or not root.is_absolute() or bool(archive) != bool(sha256):
        raise ValueError("Provide a new absolute directory, and both archive and digest on receipt")
    root.mkdir(mode=0o700)
    source, channels = fixture(root)
    target = root / "Relay β.loci-study"
    if archive:
        project = import_project(archive, target, expected_archive_sha256=sha256)
        (source_row,) = project.list_sources()
        assert source_row["locator_state"] == "relink-required"
        (model,) = project.documents("model")
        assert model["data"]["interchange_state"] == "model-package-not-included"
        assert "private_path" not in model["data"]
        wrong = root / "wrong.ome.tif"
        wrong.write_bytes(source.read_bytes() + b"X")
        try:
            relink_interchanged_source(project, source_row["id"], wrong)
        except NativeSourceChangedError:
            pass
        else:
            raise AssertionError("Accepted a file with changed bytes")
        relink_interchanged_source(project, source_row["id"], source)
    else:
        create(target, source)
    cold = ResearchProject(target)
    (source_row,) = cold.list_sources()
    sha = hashlib.sha256(source.read_bytes()).hexdigest()
    assert cold.source(source_row["id"], verify=True)["sha256"] == sha
    scientific = verify(cold, channels)
    path = root / "relay.zip"
    receipt = export_project(cold, path)
    assert receipt["archive_sha256"] == hashlib.sha256(path.read_bytes()).hexdigest()
    return {
        "host": platform.system(),
        "source_sha256": sha,
        "received": sha256,
        "state_sha256": scientific,
        "archive_sha256": receipt["archive_sha256"],
        "bytes": path.stat().st_size,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("--archive", type=Path)
    parser.add_argument("--sha256")
    print(json.dumps(relay(**vars(parser.parse_args())), sort_keys=True))
