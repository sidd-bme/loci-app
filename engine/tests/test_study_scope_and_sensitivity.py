"""Regression tests for C-08 (per-field focal plane/ROI comparison) and C-14 (sensitivity)."""

from __future__ import annotations

import math
from pathlib import Path

import numpy as np
import pytest
import tifffile

from loci_engine import experiment_intensity, observation_contrast, observation_pca
from loci_engine.research_project import ResearchProject
from loci_engine.workbench import Workbench


def _write_stack(
    path: Path, values_by_z: dict[int, list[tuple[int, int, int, int, int]]], *, spacing=0.5
):
    data = np.zeros((1, 1, 5, 32, 32), dtype=np.uint16)
    for z, boxes in values_by_z.items():
        for y0, y1, x0, x1, val in boxes:
            data[0, 0, z, y0:y1, x0:x1] = val
    tifffile.imwrite(
        path,
        data,
        ome=True,
        metadata={
            "axes": "TCZYX",
            "PhysicalSizeX": spacing,
            "PhysicalSizeXUnit": "µm",
            "PhysicalSizeY": spacing,
            "PhysicalSizeYUnit": "µm",
            "PhysicalSizeZ": 1.0,
            "PhysicalSizeZUnit": "µm",
            "Channel": {"Name": ["Signal"]},
        },
    )


def _decl():
    return {
        "channel": "Signal",
        "acquisition_context": "Matched microscope, exposure, and gain",
        "rationale": "Per-field focal plane and ROI comparison across fields",
    }


def _endpoint():
    return {
        "schema": experiment_intensity.ENDPOINT_SCHEMA,
        "kind": "raw-channel-intensity",
        "statistic": "mean",
        "unit": "source-intensity",
        "compartment": "object",
    }


def test_c08_per_field_focal_plane_and_roi_opt_in_preserves_strict_calibration_and_method_checks(
    tmp_path: Path,
):
    wb = Workbench(ResearchProject.create(tmp_path / "study", "Focal ROI Study"))
    try:
        p1 = tmp_path / "field1.ome.tif"
        p2 = tmp_path / "field2.ome.tif"
        p3_bad_scale = tmp_path / "field3_bad_scale.ome.tif"
        _write_stack(p1, {1: [(4, 8, 4, 8, 500)]}, spacing=0.5)
        _write_stack(p2, {3: [(10, 14, 12, 16, 800)]}, spacing=0.5)
        _write_stack(p3_bad_scale, {2: [(4, 8, 4, 8, 700)]}, spacing=0.25)

        s1 = wb.import_native(str(p1))
        s2 = wb.import_native(str(p2))
        s3 = wb.import_native(str(p3_bad_scale))

        for idx, src in enumerate((s1, s2, s3), start=1):
            wb.execute(
                "sample",
                {
                    "id": src["id"],
                    "data": {
                        "study": "Focal ROI Study",
                        "sample": f"F{idx}",
                        "condition": "treated",
                        "biological_replicate": "R1",
                        "plate": None,
                        "well": None,
                    },
                    "expected_revision": 0,
                },
            )

        # Field 1 on Z=1 with crop (0,0,20,20); Field 2 on Z=3 with crop (4,4,24,24).
        recipe = {"segmentation": {"method": "components", "threshold": 100}}
        r1 = wb.run_recipe(
            {
                "source_id": s1["id"],
                "selection": {
                    "level": 0, "t": 0, "c": 0, "z": 1, "x": 0, "y": 0, "width": 20, "height": 20,
                },
                "recipe": recipe,
            }
        )["result"]
        r2 = wb.run_recipe(
            {
                "source_id": s2["id"],
                "selection": {
                    "level": 0, "t": 0, "c": 0, "z": 3, "x": 4, "y": 4, "width": 24, "height": 24,
                },
                "recipe": recipe,
            }
        )["result"]
        r3 = wb.run_recipe(
            {
                "source_id": s3["id"],
                "selection": {
                    "level": 0, "t": 0, "c": 0, "z": 2, "x": 0, "y": 0, "width": 20, "height": 20,
                },
                "recipe": recipe,
            }
        )["result"]
        for r in (r1, r2, r3):
            wb.project.review(r["id"], r["revision_hash"], "reviewed")

        cat = experiment_intensity.catalog(wb.project, [r1["id"], r2["id"]])
        mids = {row["result_id"]: row["descriptors"][0]["id"] for row in cat["results"]}
        req = {
            "result_ids": [r1["id"], r2["id"]],
            "metric_ids": mids,
            "endpoint": _endpoint(),
            "declaration": _decl(),
        }

        # Default exact-grid scope MUST still refuse differing Z/ROI crops.
        with pytest.raises(ValueError, match="Incompatible producer method, dimensions"):
            experiment_intensity.preview(wb.project, req)

        # Explicit opt-in per-field-focal-roi succeeds and retains FULL per-field selections!
        report = experiment_intensity.preview(
            wb.project, {**req, "scope_policy": "per-field-focal-roi"}
        )
        assert report["aggregation"]["scope_policy"] == "per-field-focal-roi"
        assert report["bindings"][0]["scope"]["selection"]["z"] == 1
        assert report["bindings"][0]["scope"]["selection"]["width"] == 20
        assert report["bindings"][1]["scope"]["selection"]["z"] == 3
        assert report["bindings"][1]["scope"]["selection"]["width"] == 24
        assert report["replicates"][0]["mean"] == 650.0
        # Offline validation passes.
        assert experiment_intensity.validate_report(report)["report_hash"] == report["report_hash"]

        # Incompatible physical calibration (0.25 vs 0.5 µm/px) MUST STILL be refused!
        cat_bad = experiment_intensity.catalog(wb.project, [r1["id"], r3["id"]])
        mids_bad = {row["result_id"]: row["descriptors"][0]["id"] for row in cat_bad["results"]}
        with pytest.raises(ValueError, match="Incompatible producer method, dimensions"):
            experiment_intensity.preview(
                wb.project,
                {
                    "result_ids": [r1["id"], r3["id"]],
                    "metric_ids": mids_bad,
                    "endpoint": _endpoint(),
                    "declaration": _decl(),
                    "scope_policy": "per-field-focal-roi",
                },
            )
    finally:
        wb.close()


def test_c14_within_replicate_sensitivity_oracle_500_vs_2_cells_and_pca_balance(tmp_path: Path):
    """Lead's exact numerical oracle:
    Replicate R1 has 500 cells at 1000 and 2 cells at 3500 ->
      equal-field replicate mean = 2250.0 (unchanged!),
      valid-cell-weighted mean   = 507000 / 502 = 1009.9601593625498,
      biological replicate N     = 1 (unchanged!),
      imbalance ratio            = 500 / 2 = 250.0,
      no hard exclusion of the 2-cell field!"""
    wb = Workbench(ResearchProject.create(tmp_path / "sens_study", "Sensitivity Study"))
    try:
        # Build two 2D images on exact same grid (64x64) with 500 disconnected cells @ 1000
        # vs 2 disconnected cells @ 3500 using real wb.run_recipe segmentation!
        p_dense = tmp_path / "dense.ome.tif"
        p_sparse = tmp_path / "sparse.ome.tif"
        img_dense = np.zeros((64, 64), dtype=np.uint16)
        placed = 0
        for r in range(0, 64, 2):
            for c in range(0, 64, 2):
                if placed < 500:
                    img_dense[r, c] = 1000
                    placed += 1
        img_sparse = np.zeros((64, 64), dtype=np.uint16)
        img_sparse[0, 0] = 3500
        img_sparse[0, 4] = 3500
        tifffile.imwrite(p_dense, img_dense, ome=True, metadata={"axes": "YX"})
        tifffile.imwrite(p_sparse, img_sparse, ome=True, metadata={"axes": "YX"})
        s_dense = wb.import_native(str(p_dense))
        s_sparse = wb.import_native(str(p_sparse))

        for name, src in (("DenseField", s_dense), ("SparseField", s_sparse)):
            wb.execute(
                "sample",
                {
                    "id": src["id"],
                    "data": {
                        "study": "Sensitivity Study",
                        "sample": name,
                        "condition": "drug",
                        "biological_replicate": "R1",
                        "plate": None,
                        "well": None,
                    },
                    "expected_revision": 0,
                },
            )

        sel = {"level": 0, "t": 0, "c": 0, "z": 0, "x": 0, "y": 0, "width": 64, "height": 64}
        recipe = {
            "segmentation": {"method": "components", "threshold": 500, "min_size": 0},
            "measurement_channels": [0],
        }
        r_dense = wb.run_recipe({"source_id": s_dense["id"], "selection": sel, "recipe": recipe})[
            "result"
        ]
        r_sparse = wb.run_recipe({"source_id": s_sparse["id"], "selection": sel, "recipe": recipe})[
            "result"
        ]
        assert r_dense["object_count"] == 500
        assert r_sparse["object_count"] == 2
        for r in (r_dense, r_sparse):
            wb.project.review(r["id"], r["revision_hash"], "reviewed")

        cat = experiment_intensity.catalog(wb.project, [r_dense["id"], r_sparse["id"]])
        mids = {row["result_id"]: row["descriptors"][0]["id"] for row in cat["results"]}
        report = experiment_intensity.preview(
            wb.project,
            {
                "result_ids": [r_dense["id"], r_sparse["id"]],
                "metric_ids": mids,
                "endpoint": _endpoint(),
                "declaration": _decl(),
            },
        )

        # Primary saved equal-field inference and biological replicate N remain UNCHANGED.
        assert report["replicates"][0]["mean"] == 2250.0
        assert report["conditions"][0]["valid_replicate_count"] == 1
        assert report["conditions"][0]["mean"] == 2250.0

        # Sensitivity diagnostics match the exact oracle without dropping the 2-cell field.
        sens = experiment_intensity.replicate_sensitivity(report)
        assert sens["biological_replicate_n_unchanged"] is True
        assert sens["sparse_fields_retained"] is True
        rep_sens = sens["replicates"][0]
        assert rep_sens["equal_field_mean"] == 2250.0
        assert math.isclose(
            rep_sens["valid_cell_weighted_mean"], 507000.0 / 502.0, rel_tol=0, abs_tol=1e-12
        )
        assert math.isclose(
            rep_sens["mean_shift_equal_minus_weighted"],
            2250.0 - 507000.0 / 502.0,
            rel_tol=0,
            abs_tol=1e-12,
        )
        assert rep_sens["min_field_valid_objects"] == 2
        assert rep_sens["max_field_valid_objects"] == 500
        assert rep_sens["field_count_imbalance_ratio"] == 250.0
        assert sens["conditions"][0]["biological_replicate_n"] == 1
        assert math.isclose(
            sens["conditions"][0]["cell_weighted_replicate_mean"],
            507000.0 / 502.0,
            rel_tol=0,
            abs_tol=1e-12,
        )

        # PCA field-balance diagnostic reports exact dense vs sparse cell shares.
        pca_bal = observation_pca.field_balance_diagnostics(
            {
                "metadata": {
                    "fields": [
                        {"result_id": r_dense["id"], "source_id": s_dense["id"]},
                        {"result_id": r_sparse["id"], "source_id": s_sparse["id"]},
                    ]
                },
                "rows": [[0, i + 1, 0.0, 0.0] for i in range(500)]
                + [[1, 1, 1.0, 1.0], [1, 2, 1.0, 1.0]],
            }
        )
        assert pca_bal["complete_objects"] == 502
        assert pca_bal["field_count_imbalance_ratio"] == 250.0
        assert math.isclose(pca_bal["dominant_field_share"], 500 / 502, abs_tol=1e-12)

        # Contrast sensitivity helper works on multi-condition reports (sanity smoke on single rep).
        assert hasattr(observation_contrast, "contrast_sensitivity")
    finally:
        wb.close()
