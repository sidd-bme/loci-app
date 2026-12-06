"""Adopt the two public InstanSeg reference compartments as independent results."""

import hashlib
from pathlib import Path

import numpy as np
import tifffile

from loci_engine.research_jobs import run_job, submit_job
from loci_engine.research_labels_import import ALIGNMENT, create_import_grant
from loci_engine.research_project import ResearchProject
from loci_engine.workbench import Workbench

FIXTURE = (
    Path(__file__).resolve().parents[2]
    / "desktop/src/renderer/model-zoo/examples/instanseg-fluorescence"
)


def test_native_return_of_both_instanseg_reference_compartments(tmp_path):
    image_path = FIXTURE / "source-crop.tif"
    image = tifffile.imread(image_path)
    assert image.shape == (2, 256, 256) and image.dtype == np.uint8
    assert hashlib.sha256(image.tobytes()).hexdigest() == (
        "508b050a873eb5a20bcd69e7a9e600c389494e845c8bb41826029fdd2dd64831"
    )
    wb = Workbench(ResearchProject.create(tmp_path / "project", "InstanSeg reference"))
    try:
        source = wb.import_native(str(image_path))
        compartments = [
            (
                "nuclei",
                0,
                list(range(1, 26)),
                6074,
                "4e31c3cd992a683448b55772b09b98a35d6b119fcad5f272cc1e318c89f10b73",
            ),
            (
                "cells",
                1,
                [*range(1, 27), 29, 36, 38, 55],
                17419,
                "cb2d1e108f34b67e4f8a8fe38ac487fbb2dbebd238a2a29d9bc4f7bf0eb882b5",
            ),
        ]
        for name, channel, ids, foreground, pixel_hash in compartments:
            mask_path = FIXTURE / f"{name}-labels.tif"
            labels = tifffile.imread(mask_path)
            assert labels.shape == image.shape[1:] and labels.dtype == np.uint16
            assert hashlib.sha256(labels.astype("<u2").tobytes()).hexdigest() == pixel_hash
            grant = create_import_grant(
                wb,
                str(mask_path),
                source["id"],
                source["sha256"],
                {"t": 0, "c": channel, "z": 0, "level": 0},
            )
            assert grant["object_count"] == len(ids)
            job = submit_job(
                wb,
                {
                    "source_id": source["id"],
                    "source_sha256": source["sha256"],
                    "grant_id": grant["grant_id"],
                    "alignment": ALIGNMENT,
                    "producer": {"name": "InstanSeg", "version": "0.1.1", "mode": name},
                },
                f"adopt-instanseg-{name}",
                "labels_import",
            )
            output = run_job(wb, job["id"])
            result = wb.project.result(output["result"]["id"])
            assert result["kind"] == "external-labels"
            origin = result["provenance"]["external_labels"]
            assert origin["measurement_channel"]["index"] == channel
            assert origin["producer"]["mode"] == name
            assert origin["upstream_validation"] == "unknown"
            np.testing.assert_array_equal(wb.project.load_array(result["arrays"]["labels"]), labels)
            np.testing.assert_array_equal(
                wb.project.load_array(result["arrays"]["image"]), image[channel]
            )
            rows = result["provenance"]["measurements"]
            assert [row["label"] for row in rows] == ids
            assert sum(row["voxel_count"] for row in rows) == foreground
            for row in rows:
                pixels = image[channel][labels == row["label"]]
                assert row["measure_unit"] == "pixel^2"
                assert row["measure"] == row["voxel_count"] == pixels.size
                intensity = row["intensity"][origin["measurement_channel"]["name"]]
                assert intensity["sum"] == pixels.sum()
                assert intensity["mean"] == pixels.mean()
        assert len(wb.project.list_results()) == 2
    finally:
        wb.close()
