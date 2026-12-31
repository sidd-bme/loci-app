"""Cross-channel spot counting and same-grid mask comparison (C-02/C-03)."""

from __future__ import annotations

import numpy as np
import pytest
import tifffile

from loci_engine.research_annotation_evaluation import (
    CROSS_CHANNEL_ALIGNMENT_NOTE,
    validate_parents,
    validate_record,
    validate_source,
)
from loci_engine.research_project import ResearchProject
from loci_engine.research_spot_counts import CROSS_CHANNEL_NOTE, count, export_counts
from loci_engine.workbench import Workbench


def _make_two_channel_stack(tmp_path):
    """Build a 2-channel 3D calibrated OME-TIFF (C=2, Z=12, Y=36, X=44)."""
    data = np.full((1, 2, 12, 36, 44), 20, dtype=np.uint16)
    # Channel 0: two nuclear blobs on Z=2..5 and Z=7..10
    data[0, 0, 2:6, 8:16, 10:18] = 800
    data[0, 0, 7:11, 20:28, 24:32] = 850
    # Channel 1: distinct puncta peaks at known (z, y, x):
    # - peak A at (z=4, y=11, x=14) -> inside object 10 in 3D and on Z=4 footprint
    # - peak B at (z=9, y=11, x=14) -> outside object 10 in 3D, inside object 10 in XY footprint!
    # - peak C at (z=8, y=23, x=27) -> inside object 20 in 3D, outside on Z=4 footprint
    # - peak D at (z=5, y=30, x=6)  -> outside all objects in both modes
    for z, y, x, amp in (
        (4, 11, 14, 4200),
        (9, 11, 14, 3800),
        (8, 23, 27, 4600),
        (5, 30, 6, 3500),
    ):
        data[0, 1, z, y, x] = amp
    path = tmp_path / "dual_channel.ome.tif"
    tifffile.imwrite(
        path,
        data,
        ome=True,
        metadata={
            "axes": "TCZYX",
            "PhysicalSizeX": 0.1,
            "PhysicalSizeXUnit": "µm",
            "PhysicalSizeY": 0.1,
            "PhysicalSizeYUnit": "µm",
            "PhysicalSizeZ": 0.25,
            "PhysicalSizeZUnit": "µm",
            "Channel": {"Name": ["DAPI", "RNA-FISH"]},
        },
    )
    return path


def _setup_two_channel_workbench(tmp_path):
    img_path = _make_two_channel_stack(tmp_path)
    project = ResearchProject.create(tmp_path / "study", "Cross-channel Study")
    w = Workbench(project)
    source = w.import_native(str(img_path))
    return w, source


def _save_spots_on_channel(w, source, c: int, crop=None):
    selection = crop or {
        "level": 0,
        "t": 0,
        "c": c,
        "z": 1,
        "z_stop": 11,
        "x": 4,
        "y": 4,
        "width": 36,
        "height": 30,
    }
    req = {
        "source_id": source["id"],
        "selection": selection,
        "output": "centers",
        "sigma": 0.25,
        "raw_threshold": 500.0,
        "minimum_distance": 0.4,
        "aperture_radius": 0.25,
        "exclude_border": False,
        "working_bytes": 128 * 1024**2,
    }
    preview = w.execute("puncta_preview", req)
    saved = w.execute(
        "puncta_run",
        {
            **req,
            "response_threshold": preview["response_floor"],
            "control": "Synthetic 2-channel control",
            "expected_preview_sha256": preview["preview_sha256"],
        },
    )["result"]
    return saved, selection


def test_cross_channel_zyx_spot_counts_match_direct_voxel_lookup(tmp_path):
    w, source = _setup_two_channel_workbench(tmp_path)
    try:
        spots, stack_sel = _save_spots_on_channel(w, source, c=1)
        # Build 3D labels on channel 0 with:
        # - label 10 covering Z=[2..6), Y=[8..16), X=[10..18) in source coordinates
        # - label 20 covering Z=[7..11), Y=[20..28), X=[24..32) in source coordinates
        # - label 30 empty of spots covering Z=[2..4), Y=[5..7), X=[5..7)
        x0, y0, z0 = stack_sel["x"], stack_sel["y"], stack_sel["z"]
        grid_3d = np.zeros(
            (stack_sel["z_stop"] - z0, stack_sel["height"], stack_sel["width"]),
            dtype=np.uint32,
        )
        grid_3d[2 - z0 : 6 - z0, 8 - y0 : 16 - y0, 10 - x0 : 18 - x0] = 10
        grid_3d[7 - z0 : 11 - z0, 20 - y0 : 28 - y0, 24 - x0 : 32 - x0] = 20
        grid_3d[2 - z0 : 4 - z0, 5 - y0 : 7 - y0, 5 - x0 : 7 - x0] = 30

        label_sel_3d = {**stack_sel, "c": 0}
        labels_3d = w.project.save_result(
            source_id=source["id"],
            kind="cell-segmentation",
            arrays={"image": np.zeros(grid_3d.shape, np.float32), "labels": grid_3d},
            provenance={
                "selection": label_sel_3d,
                "geometry": w._native_geometry(
                    w._session(source["id"]), label_sel_3d, True
                ).to_dict(),
                "channel_metadata": w.channel_metadata(source["id"]),
                "measurements": [{"label": 10}, {"label": 20}, {"label": 30}],
            },
        )
        spots_bind = {"result_id": spots["id"], "revision_hash": spots["revision_hash"]}
        labels_bind = {"result_id": labels_3d["id"], "revision_hash": labels_3d["revision_hash"]}

        # Default (allow_cross_channel omitted/False) MUST refuse channel mismatch.
        with pytest.raises(ValueError, match="Match the saved"):
            count(w, {"spots": spots_bind, "labels": labels_bind, "mode": "volume"})

        # Explicit opt-in counts accurately against direct voxel lookup.
        vol = count(
            w,
            {
                "spots": spots_bind,
                "labels": labels_bind,
                "mode": "volume",
                "allow_cross_channel": True,
            },
        )
        assert vol["cross_channel"] is True
        assert vol["spots_channel"] == {"index": 1, "name": "RNA-FISH"}
        assert vol["labels_channel"] == {"index": 0, "name": "DAPI"}
        assert CROSS_CHANNEL_NOTE in vol["rule"]
        expected_vol = [
            int(grid_3d[p["z_index"] - z0, p["y_px"] - y0, p["x_px"] - x0])
            for p in vol["spots"]["points"]
        ]
        assert vol["assignments"] == expected_vol
        assert vol["objects"] == [
            {"label": 10, "count": expected_vol.count(10)},
            {"label": 20, "count": expected_vol.count(20)},
            {"label": 30, "count": 0},
        ]
        assert vol["outside"] == expected_vol.count(0)
        # Peak B at (z=9, y=11, x=14) and Peak D at (z=5, y=30, x=6) are outside in 3D.
        assert vol["outside"] >= 2
        assert dict((o["label"], o["count"]) for o in vol["objects"])[10] == 1
        assert dict((o["label"], o["count"]) for o in vol["objects"])[20] == 1
        assert dict((o["label"], o["count"]) for o in vol["objects"])[30] == 0

        # 2D footprint on Z=4 projects label 10 across all Z, capturing both Peak A and Peak B!
        grid_2d = grid_3d[4 - z0].copy()  # Z=4 has label 10 (and no label 20/30)
        grid_2d[0, 0] = 30  # empty object on footprint plane
        label_sel_2d = {**label_sel_3d, "z": 4}
        label_sel_2d.pop("z_stop")
        labels_2d = w.project.save_result(
            source_id=source["id"],
            kind="segmentation",
            arrays={"image": np.zeros(grid_2d.shape, np.float32), "labels": grid_2d},
            provenance={
                "selection": label_sel_2d,
                "geometry": w._native_geometry(
                    w._session(source["id"]), label_sel_2d, False
                ).to_dict(),
                "channel_metadata": w.channel_metadata(source["id"]),
                "measurements": [{"label": 10}, {"label": 30}],
            },
        )
        fp = count(
            w,
            {
                "spots": spots_bind,
                "labels": {
                    "result_id": labels_2d["id"],
                    "revision_hash": labels_2d["revision_hash"],
                },
                "mode": "footprint",
                "allow_cross_channel": True,
            },
        )
        expected_fp = [
            int(grid_2d[p["y_px"] - y0, p["x_px"] - x0])
            for p in fp["spots"]["points"]
        ]
        assert fp["mode"] == "footprint"
        assert fp["cross_channel"] is True
        assert fp["assignments"] == expected_fp
        # Footprint assigns both Peak A (z=4) and Peak B (z=9) to label 10 (unlike 3D volume).
        assert dict((o["label"], o["count"]) for o in fp["objects"])[10] == 2
        assert dict((o["label"], o["count"]) for o in fp["objects"])[30] == 0
        assert "Footprint overlap does not establish 3D containment." in fp["rule"]

        # Review both and verify atomic export replay preserves cross-channel metadata.
        w.project.review(spots["id"], spots["revision_hash"], "reviewed")
        w.project.review(labels_3d["id"], labels_3d["revision_hash"], "reviewed")
        vol_reviewed = count(
            w,
            {
                "spots": spots_bind,
                "labels": labels_bind,
                "mode": "volume",
                "allow_cross_channel": True,
            },
        )
        export_path = tmp_path / "cross_channel_counts.zip"
        receipt = export_counts(
            w,
            {
                "spots": spots_bind,
                "labels": labels_bind,
                "mode": "volume",
                "allow_cross_channel": True,
                "counts_sha256": vol_reviewed["counts_sha256"],
            },
            str(export_path),
        )
        assert receipt["objects"] == 3
        assert receipt["peaks"] == len(vol_reviewed["assignments"])

        # Mismatched spatial crop / affine / transform MUST still be refused.
        bad_sel = {**label_sel_3d, "x": stack_sel["x"] + 1}
        bad_labels = w.project.save_result(
            source_id=source["id"],
            kind="cell-segmentation",
            arrays={"image": np.zeros(grid_3d.shape, np.float32), "labels": grid_3d},
            provenance={
                "selection": bad_sel,
                "geometry": w._native_geometry(w._session(source["id"]), bad_sel, True).to_dict(),
                "channel_metadata": w.channel_metadata(source["id"]),
                "measurements": [{"label": 10}],
            },
        )
        with pytest.raises(ValueError, match="Match the saved"):
            count(
                w,
                {
                    "spots": spots_bind,
                    "labels": {
                        "result_id": bad_labels["id"],
                        "revision_hash": bad_labels["revision_hash"],
                    },
                    "mode": "volume",
                    "allow_cross_channel": True,
                },
            )
    finally:
        w.close()


def test_cross_channel_same_grid_mask_comparison_and_refusals(tmp_path):
    w, source = _setup_two_channel_workbench(tmp_path)
    try:
        base_sel = {"level": 0, "t": 0, "z": 4, "x": 4, "y": 4, "width": 32, "height": 28}
        sel_c0 = {**base_sel, "c": 0}
        sel_c1 = {**base_sel, "c": 1}
        geom = w._native_geometry(w._session(source["id"]), sel_c0, False).to_dict()

        mask_a = np.zeros((28, 32), dtype=np.uint32)
        mask_a[4:12, 6:14] = 1
        mask_a[16:22, 18:24] = 2

        mask_b = np.zeros((28, 32), dtype=np.uint32)
        mask_b[4:12, 6:14] = 5  # exact overlap with label 1
        mask_b[16:20, 18:24] = 6  # partial overlap (IoU = 24/36 = 2/3)

        res_c0 = w.project.save_result(
            source_id=source["id"],
            kind="segmentation",
            arrays={"image": np.zeros((28, 32), np.float32), "labels": mask_a},
            provenance={
                "selection": sel_c0,
                "geometry": geom,
                "channel_metadata": w.channel_metadata(source["id"]),
                "measurements": [{"label": 1}, {"label": 2}],
            },
        )
        res_c1 = w.project.save_result(
            source_id=source["id"],
            kind="segmentation",
            arrays={"image": np.zeros((28, 32), np.float32), "labels": mask_b},
            provenance={
                "selection": sel_c1,
                "geometry": geom,
                "channel_metadata": w.channel_metadata(source["id"]),
                "measurements": [{"label": 5}, {"label": 6}],
            },
        )

        base_req = {
            "result_id": res_c0["id"],
            "revision_hash": res_c0["revision_hash"],
            "reference": {"result_id": res_c1["id"], "revision_hash": res_c1["revision_hash"]},
            "semantics": "instances",
            "iou_thresholds": [0.5],
            "reference_declaration": (
                "Compare Ch 1 DAPI mask against Ch 2 RNA-FISH mask on same native grid"
            ),
            "working_bytes": 64 * 1024**2,
        }

        # Default without opt-in MUST refuse cross-channel masks.
        with pytest.raises(ValueError, match="same|exact source, crop, C/Z/T"):
            w.execute("annotation_evaluation_run", base_req)

        # Opt-in succeeds and records both channel identities + alignment caveat.
        reply = w.execute("annotation_evaluation_run", {**base_req, "allow_cross_channel": True})
        agreement_summary = reply["annotation_evaluation"]
        assert agreement_summary["cross_channel"] is True
        assert agreement_summary["alignment_note"] == CROSS_CHANNEL_ALIGNMENT_NOTE
        assert agreement_summary["inputs"]["prediction"]["channel"] == {"index": 0, "name": "DAPI"}
        assert agreement_summary["inputs"]["reference"]["channel"] == {
            "index": 1,
            "name": "RNA-FISH",
        }
        assert agreement_summary["metrics"]["instances"]["scores"][0]["true_positive"] == 2

        # Offline validation + reopen + report_get MUST pass.
        saved_agreement = w.project.result(reply["result"]["id"])
        validate_record(saved_agreement)
        validate_parents(saved_agreement, {res_c0["id"]: res_c0, res_c1["id"]: res_c1})
        validate_source(saved_agreement, w.project.source(source["id"], verify=True))
        report = w.execute(
            "annotation_evaluation_get",
            {
                "result_id": saved_agreement["id"],
                "revision_hash": saved_agreement["revision_hash"],
                "table": "summary",
            },
        )
        assert report["annotation_evaluation"]["cross_channel"] is True

        # Mismatched Z plane MUST still fail even with allow_cross_channel=True.
        sel_other_z = {**base_sel, "c": 1, "z": 5}
        res_other_z = w.project.save_result(
            source_id=source["id"],
            kind="segmentation",
            arrays={"image": np.zeros((28, 32), np.float32), "labels": mask_b},
            provenance={
                "selection": sel_other_z,
                "geometry": w._native_geometry(
                    w._session(source["id"]), sel_other_z, False
                ).to_dict(),
                "channel_metadata": w.channel_metadata(source["id"]),
                "measurements": [{"label": 5}, {"label": 6}],
            },
        )
        with pytest.raises(ValueError, match="same level-0 crop|calibrated grid"):
            w.execute(
                "annotation_evaluation_run",
                {
                    **base_req,
                    "allow_cross_channel": True,
                    "reference": {
                        "result_id": res_other_z["id"],
                        "revision_hash": res_other_z["revision_hash"],
                    },
                },
            )

        # Transformed/registered provenance MUST be refused even with allow_cross_channel=True.
        res_transformed = w.project.save_result(
            source_id=source["id"],
            kind="segmentation",
            arrays={"image": np.zeros((28, 32), np.float32), "labels": mask_b},
            provenance={
                "selection": sel_c1,
                "geometry": geom,
                "channel_metadata": w.channel_metadata(source["id"]),
                "transform": {"kind": "affine"},
                "measurements": [{"label": 5}, {"label": 6}],
            },
        )
        with pytest.raises(ValueError, match="unresampled native scalar"):
            w.execute(
                "annotation_evaluation_run",
                {
                    **base_req,
                    "allow_cross_channel": True,
                    "reference": {
                        "result_id": res_transformed["id"],
                        "revision_hash": res_transformed["revision_hash"],
                    },
                },
            )
    finally:
        w.close()
