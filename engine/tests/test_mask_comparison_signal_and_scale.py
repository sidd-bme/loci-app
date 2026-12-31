"""Regression tests for C-09 (paired measurement ranking & topology) and N-03 (scale & stepping)."""

from __future__ import annotations

import copy
import math
import shutil
import warnings
from pathlib import Path

import numpy as np
import pytest
import tifffile

from loci_engine import annotation_evaluation, research_annotation_evaluation
from loci_engine.annotation_evaluation import (
    compare_labels,
    compare_labels_dense_legacy,
    overlap_topology,
)
from loci_engine.research_annotation_evaluation import execute_annotation_evaluation, report_get
from loci_engine.research_project import ResearchProject, canonical_json
from loci_engine.workbench import Workbench


def test_multiple_measured_channels_need_a_choice():
    resolve = research_annotation_evaluation._resolve_channel_choice
    choices = [{"index": 0, "name": "A"}, {"index": 2, "name": "B"}]
    assert resolve(choices, None, None) == (None, "select-shared-channel")
    assert resolve(choices, 0, None) == (choices[0], None)
    assert resolve(choices, 2, None) == (choices[1], None)
    with pytest.raises(ValueError, match="compatible"):
        resolve(choices, 1, None)


@pytest.fixture
def saved_dense_agreement(tmp_path, monkeypatch):
    """Simulate the pre-sparse writer, then reopen its immutable study with the real reader."""

    def save(reference, prediction):
        path = tmp_path / "row.ome.tif"
        image = np.zeros(reference.shape, np.uint16)
        tifffile.imwrite(path, image, ome=True, metadata={"axes": "YX"})
        wb = Workbench(ResearchProject.create(tmp_path / "study", "Dense replay"))
        try:
            source = wb.import_native(str(path))
            _, geometry, selection = wb.load_scalar(
                source["id"],
                dict(x=0, y=0, width=image.shape[1], height=1, z=0, c=0, t=0, level=0),
            )
            ref, pred = [
                wb.project.save_result(
                    source_id=source["id"],
                    kind="segmentation",
                    arrays={"image": image, "labels": labels},
                    provenance={"geometry": geometry.to_dict(), "selection": selection},
                )
                for labels in (reference, prediction)
            ]
            request = {
                **research_annotation_evaluation._binding(pred),
                "reference": research_annotation_evaluation._binding(ref),
                "semantics": "instances",
                "iou_thresholds": [0.30],
                "reference_declaration": "Synthetic dense replay fixture",
                "working_bytes": 512 * 1024**2,
            }
            # Source file identities at 4890e7b0, immediately before sparse matching.
            software = research_annotation_evaluation._software()
            software["kernel_sha256"] = (
                "ed38e65a9f7eb231f0c560c173ab20c464a593d33e5023715b354bf369cb497d"
            )
            software["dispatcher_sha256"] = (
                "23822fc3e735784e1049b923236d54f993aed94fe45e8114380b242c5d5229a5"
            )
            with monkeypatch.context() as legacy:
                legacy.setattr(research_annotation_evaluation, "_software", lambda: software)
                legacy.setattr(
                    research_annotation_evaluation, "compare_labels", compare_labels_dense_legacy
                )
                saved = execute_annotation_evaluation(wb, request)["result"]
            record = wb.project.result(saved["id"], verify_scientific_arrays=False)
            arrays = {k: wb.project.load_array(v) for k, v in record["arrays"].items()}
            return record, arrays
        finally:
            wb.close()

    return save


def _rehash(record):
    record.pop("revision_hash", None)
    record["revision_hash"] = research_annotation_evaluation._hash(record)


def test_n03_reopen_dense_component_over_sparse_cap(tmp_path, saved_dense_agreement):
    ref = np.repeat(np.arange(1, 1002, dtype=np.uint32), 2)[None, :]
    pred = np.roll(ref, 1, axis=1)
    saved, arrays = saved_dense_agreement(ref, pred)
    before = canonical_json(saved)
    with pytest.raises(ValueError, match="component exceeds"):
        compare_labels(
            ref, pred, semantics="instances", iou_thresholds=[0.30], working_bytes=512 * 1024**2
        )
    wb = Workbench(ResearchProject(tmp_path / "study"))
    try:
        query = {**research_annotation_evaluation._binding(saved), "table": "matches"}
        with pytest.warns(RuntimeWarning, match="legacy dense.*sparse.*limit"):
            page = report_get(wb, query)
        assert page["total"] == 1001
        score = saved["provenance"]["annotation_evaluation"]["metrics"]["instances"]["scores"][0]
        assert page["rows"] == score["matches"][:100]
        assert all(row["iou"] == 1 / 3 for row in score["matches"])
        reread = wb.project.result(saved["id"], verify_scientific_arrays=False)
        assert canonical_json(reread) == before
        with warnings.catch_warnings():
            warnings.simplefilter("error", RuntimeWarning)
            # A verified page must not authorize a later, smaller replay allowance.
            assert report_get(wb, {**query, "offset": 1000})["rows"] == score["matches"][-1:]
            with pytest.raises(ValueError, match="replay budget"):
                report_get(wb, query, working_bytes=0)
            with pytest.raises(ValueError, match="memory budget"):
                report_get(wb, query, working_bytes=64 * 1024**2)
            forged = copy.deepcopy(saved)
            forged["provenance"]["annotation_evaluation"]["metrics"]["region"]["iou"] = 0.5
            _rehash(forged)
            with pytest.raises(ValueError, match="endpoints"):
                research_annotation_evaluation.validate_arrays(forged, arrays)
    finally:
        wb.close()


def test_n03_dense_tie_replay_requires_an_immutable_legacy_candidate(saved_dense_agreement):
    ref = np.array([[1, 2, 2]], np.uint32)
    pred = np.array([[0, 1, 2]], np.uint32)
    saved, arrays = saved_dense_agreement(ref, pred)
    record = saved["provenance"]["annotation_evaluation"]
    sparse = compare_labels(
        ref, pred, semantics="instances", iou_thresholds=[0.30], working_bytes=1024**2
    )
    assert sparse["instances"]["scores"][0]["matches"][0]["prediction_label"] == 1
    assert record["metrics"]["instances"]["scores"][0]["matches"][0]["prediction_label"] == 2
    with pytest.warns(RuntimeWarning, match="legacy dense.*assignment differed"):
        research_annotation_evaluation.validate_arrays(saved, arrays)

    del saved["revision_hash"]
    with pytest.raises(ValueError, match="endpoints"):
        research_annotation_evaluation.validate_arrays(saved, arrays)
    record["software"] = research_annotation_evaluation._software()
    _rehash(saved)
    with pytest.raises(ValueError, match="endpoints"):
        research_annotation_evaluation.validate_arrays(saved, arrays)
    record["metrics"] = sparse
    _rehash(saved)
    with warnings.catch_warnings():
        warnings.simplefilter("error", RuntimeWarning)
        research_annotation_evaluation.validate_arrays(saved, arrays)


def test_n03_frozen_dense_replay_only_recovers_sparse_limits(saved_dense_agreement, monkeypatch):
    ref = np.array([[7, 8]], np.uint32)
    saved, arrays = saved_dense_agreement(ref, ref)
    software = saved["provenance"]["annotation_evaluation"]["software"]
    software["kernel_sha256"] = software["dispatcher_sha256"] = "f" * 64
    _rehash(saved)
    monkeypatch.setattr(annotation_evaluation, "MAX_SPARSE_EDGES", 1)
    with pytest.warns(RuntimeWarning, match="legacy dense.*sparse.*limit"):
        research_annotation_evaluation.validate_arrays(saved, arrays)

    def fail_scan(*args, **kwargs):
        raise ValueError("cancelled during sparse scan")

    monkeypatch.setattr(annotation_evaluation, "_sparse_overlaps", fail_scan)
    with pytest.raises(ValueError, match="cancelled during sparse scan"):
        research_annotation_evaluation.validate_arrays(saved, arrays)


def test_n03_dense_replay_enforces_scan_matrix_and_report_limits_before_allocation(monkeypatch):
    def unexpected_matrix(*args, **kwargs):
        pytest.fail("Dense matrix allocated before the resource checks")

    monkeypatch.setattr(np, "bincount", unexpected_matrix)
    options = dict(semantics="instances", iou_thresholds=[0.5], working_bytes=1024**2)
    labels = np.arange(1, 101, dtype=np.uint32)[None, :]
    with pytest.raises(ValueError, match="shapes"):
        compare_labels_dense_legacy(labels, labels.T, **options)
    with pytest.raises(ValueError, match="aggregate working-memory"):
        compare_labels_dense_legacy(labels, labels, **options)
    big = np.ones((1, 12_000), np.uint32)
    with pytest.raises(ValueError, match="scan exceeds"):
        compare_labels_dense_legacy(big, big, **options)
    many = np.arange(1, 2001, dtype=np.uint32)[None, :]
    with pytest.raises(ValueError, match="Pairwise instance matrix"):
        compare_labels_dense_legacy(many, many, **options)


def test_n03_dense_replay_honours_cancellation_between_thresholds(monkeypatch):
    labels = np.array([[1, 2]], np.uint32)
    calls = 0
    assignment = annotation_evaluation.linear_sum_assignment

    def solve(*args, **kwargs):
        nonlocal calls
        calls += 1
        return assignment(*args, **kwargs)

    def check():
        if calls:
            raise RuntimeError("cancelled")

    monkeypatch.setattr(annotation_evaluation, "linear_sum_assignment", solve)
    with pytest.raises(RuntimeError, match="cancelled"):
        compare_labels_dense_legacy(
            labels,
            labels,
            semantics="instances",
            iou_thresholds=[0.3, 0.9],
            working_bytes=1024**2,
            check=check,
        )
    assert calls == 1


def test_n03_sparse_scales_to_10000_objects_and_matches_dense_including_disconnected_ties():
    # 1. Exact parity with legacy dense matching including disconnected symmetric ties.
    ref = np.zeros((12, 12), dtype=np.uint32)
    pred = np.zeros((12, 12), dtype=np.uint32)
    # Two disconnected 2x2 symmetric tie components + one isolated pair.
    ref[0:2, 0:2] = 10
    ref[0:2, 2:4] = 20
    pred[0:2, 1:3] = 100
    pred[0:2, 0:1] = 200
    pred[0:2, 3:4] = 200
    # Second disconnected component with sparse high IDs.
    ref[6:8, 0:2] = 4_000_000_001
    ref[6:8, 2:4] = 4_000_000_002
    pred[6:8, 1:3] = 3_000_000_001
    pred[6:8, 0:1] = 3_000_000_002
    pred[6:8, 3:4] = 3_000_002
    # Isolated 1:1 pair.
    ref[10:12, 10:12] = 7
    pred[10:12, 10:12] = 99

    sparse = compare_labels(
        ref, pred, semantics="instances", iou_thresholds=[0.2, 0.5], working_bytes=64 * 1024**2
    )
    dense = compare_labels_dense_legacy(
        ref, pred, semantics="instances", iou_thresholds=[0.2, 0.5], working_bytes=64 * 1024**2
    )
    assert sparse == dense

    # 2. Scale to 5,000 and 10,000 sparse objects within 128 MiB budget.
    for count in (5_000, 10_000):
        grid = np.zeros((count, 2), dtype=np.uint32)
        grid[:, 0] = np.arange(1, count + 1, dtype=np.uint32)
        grid_pred = grid.copy()
        # Shift 10 objects to partial 0.5 overlap.
        grid_pred[:10, 1] = np.arange(1, 11, dtype=np.uint32)
        res = compare_labels(
            grid,
            grid_pred,
            semantics="instances",
            iou_thresholds=[0.5, 0.75],
            working_bytes=128 * 1024**2,
        )
        assert res["instances"]["reference_count"] == count
        assert res["instances"]["prediction_count"] == count
        assert res["instances"]["scores"][0]["true_positive"] == count
        assert res["instances"]["scores"][1]["true_positive"] == count - 10


def test_n03_pathological_dense_component_fails_closed(monkeypatch):
    monkeypatch.setattr(annotation_evaluation, "MAX_COMPONENT_CELLS", 25)
    # 6 ref horizontal bars crossing 6 pred vertical bars -> single 6x6 = 36 > 25 clique.
    ref = np.zeros((6, 6), dtype=np.uint32)
    pred = np.zeros((6, 6), dtype=np.uint32)
    for i in range(6):
        ref[i, :] = i + 1
        pred[:, i] = i + 1
    with pytest.raises(ValueError, match="component exceeds"):
        compare_labels(
            ref, pred, semantics="instances", iou_thresholds=[0.05], working_bytes=64 * 1024**2
        )


@pytest.mark.parametrize(("a_px", "b_px"), [(480, 480), (500, 450)])
def test_c09_merges_and_kirillov_theorem1_threshold_independent_topology(a_px, b_px):
    """Lead verified: both 480+480 and 500+450 merges retain 1 match at IoU=0.50 and 0 at 0.55/0.75,
    while threshold-independent merge count stays 1."""
    total = a_px + b_px
    ref = np.zeros((1, total + 100), dtype=np.uint32)
    pred = np.zeros((1, total + 100), dtype=np.uint32)
    ref[0, :a_px] = 1
    ref[0, a_px:total] = 2
    pred[0, :total] = 10  # merges ref 1 and ref 2 into one prediction object

    metrics = compare_labels(
        ref,
        pred,
        semantics="instances",
        iou_thresholds=[0.50, 0.55, 0.75],
        working_bytes=64 * 1024**2,
    )
    tps = [s["true_positive"] for s in metrics["instances"]["scores"]]
    assert tps == [1, 0, 0]
    assert metrics["instances"]["merge_prediction_any_overlap"] == 1

    topo = overlap_topology(ref, pred, working_bytes=64 * 1024**2)
    assert topo["counts"]["merge"] == 1
    assert topo["merge_prediction_any_overlap"] == 1
    assert topo["counts"]["unambiguous_one_to_one"] == 0

    # Kirillov et al. Theorem 1: isolated 1:1 overlap with IoU == 0.50 or tiny 2-px overlap is
    # low_overlap_one_to_one (ambiguous), ONLY strict IoU > 0.50 is unambiguous_one_to_one!
    ref2 = np.zeros((1, 40), dtype=np.uint32)
    pred2 = np.zeros((1, 40), dtype=np.uint32)
    # Pair A: exact IoU = 4/8 = 0.50 -> NOT unambiguous
    ref2[0, 0:6] = 1
    pred2[0, 2:8] = 1
    # Pair B: tiny incidental overlap (1 px out of 9) -> NOT unambiguous
    ref2[0, 10:15] = 2
    pred2[0, 14:19] = 2
    # Pair C: strict IoU = 5/6 > 0.50 -> unambiguous
    ref2[0, 22:27] = 3
    pred2[0, 22:28] = 3
    topo2 = overlap_topology(ref2, pred2, working_bytes=64 * 1024**2)
    assert topo2["counts"]["unambiguous_one_to_one"] == 1
    assert topo2["counts"]["low_overlap_one_to_one"] == 2
    assert topo2["components"]["unambiguous_one_to_one"][0]["reference_labels"] == [3]


def test_c09_paired_measurement_ranking_conservation_and_n03_fast_stepping_and_locate_past_200(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    """Test exact verified row joins (sparse IDs, shuffled order, 0 vs null vs missing, opposite
    mean/sum leaders, conserved totals), fast replay cache w/ tamper check, and >200 locate."""
    img = np.zeros((20, 40), dtype=np.uint16)
    # Place 4 objects with deliberate opposite mean vs sum changes + an omission + an addition:
    # - Object ref=100 / pred=700: tiny high-mean change (4 px -> 6 px), Δmean = +400, Δsum = +1000
    # - Object ref=200 / pred=800: large area gain with equal mean (mean=500 -> 500, 4->16 px),
    #   Δmean = 0.0, Δsum = +6000! (opposite sum vs mean leaders!)
    # - Object ref=300 / pred=900: zero intensity (0.0 vs 0.0 -> value 0.0, NOT missing/null)
    # - Object ref=400: omission (only in reference)
    # - Object pred=950: addition (only in prediction)
    img[0:2, 0:2] = 100
    # Adding these 2 px raises mean from 100 to (400+2600)/6=500 (+400), sum +2600.
    img[0:2, 2:3] = 1300
    img[4:8, 0:4] = 500
    img[10:12, 0:2] = 0
    img[14:16, 0:2] = 750
    img[14:16, 10:12] = 900

    tif_path = tmp_path / "signal.ome.tif"
    tifffile.imwrite(
        tif_path,
        img,
        ome=True,
        metadata={
            "axes": "YX",
            "PhysicalSizeX": 0.5,
            "PhysicalSizeXUnit": "µm",
            "PhysicalSizeY": 0.5,
            "PhysicalSizeYUnit": "µm",
            "Channel": {"Name": ["Fluorescence"]},
        },
    )
    wb = Workbench(ResearchProject.create(tmp_path / "study", "Signal Rank Study"))
    try:
        src = wb.import_native(str(tif_path))
        sel = {"level": 0, "t": 0, "c": 0, "z": 0, "x": 0, "y": 0, "width": 40, "height": 20}
        geom = wb._native_geometry(wb._session(src["id"]), sel, False).to_dict()
        ch_meta = wb.channel_metadata(src["id"])

        ref_labels = np.zeros((20, 40), dtype=np.uint32)
        ref_labels[0:2, 0:2] = 100
        ref_labels[4:6, 0:2] = 200
        ref_labels[10:12, 0:2] = 300
        ref_labels[14:16, 0:2] = 400

        pred_labels = np.zeros((20, 40), dtype=np.uint32)
        pred_labels[0:2, 0:3] = 700
        pred_labels[4:8, 0:4] = 800
        pred_labels[10:12, 0:2] = 900
        pred_labels[14:16, 10:12] = 950

        # Deliberately shuffle measurement row order (proves joins use exact label, not row index!).
        ref_meas = [
            {
                "label": 400,
                "measure": 1.0,
                "measure_unit": "um^2",
                "intensity": {"1: Fluorescence": {"mean": 750.0, "sum": 3000.0}},
            },
            {
                "label": 300,
                "measure": 1.0,
                "measure_unit": "um^2",
                "intensity": {"1: Fluorescence": {"mean": 0.0, "sum": 0.0}},
            },
            {
                "label": 200,
                "measure": 1.0,
                "measure_unit": "um^2",
                "intensity": {"1: Fluorescence": {"mean": 500.0, "sum": 2000.0}},
            },
            {
                "label": 100,
                "measure": 1.0,
                "measure_unit": "um^2",
                "intensity": {"1: Fluorescence": {"mean": 100.0, "sum": 400.0}},
            },
        ]
        pred_meas = [
            {
                "label": 950,
                "measure": 1.0,
                "measure_unit": "um^2",
                "intensity": {"1: Fluorescence": {"mean": 900.0, "sum": 3600.0}},
            },
            {
                "label": 700,
                "measure": 1.5,
                "measure_unit": "um^2",
                "intensity": {"1: Fluorescence": {"mean": 500.0, "sum": 3000.0}},
            },
            {
                "label": 900,
                "measure": 1.0,
                "measure_unit": "um^2",
                "intensity": {"1: Fluorescence": {"mean": 0.0, "sum": 0.0}},
            },
            {
                "label": 800,
                "measure": 4.0,
                "measure_unit": "um^2",
                "intensity": {"1: Fluorescence": {"mean": 500.0, "sum": 8000.0}},
            },
        ]

        ref_res = wb.project.save_result(
            source_id=src["id"],
            kind="segmentation",
            arrays={"image": img, "labels": ref_labels},
            provenance={
                "selection": sel,
                "geometry": geom,
                "channel_metadata": ch_meta,
                "measurement_channels": [0],
                "measurement_basis": "raw-selected-channel-values-on-result-grid",
                "measurements": ref_meas,
            },
        )
        pred_res = wb.project.save_result(
            source_id=src["id"],
            kind="segmentation",
            arrays={"image": img, "labels": pred_labels},
            provenance={
                "selection": sel,
                "geometry": geom,
                "channel_metadata": ch_meta,
                "measurement_channels": [0],
                "measurement_basis": "raw-selected-channel-values-on-result-grid",
                "measurements": pred_meas,
            },
        )

        ag = execute_annotation_evaluation(
            wb,
            {
                "result_id": pred_res["id"],
                "revision_hash": pred_res["revision_hash"],
                "reference": {
                    "result_id": ref_res["id"],
                    "revision_hash": ref_res["revision_hash"],
                },
                "semantics": "instances",
                "iou_thresholds": [0.2],
                "reference_declaration": "Signal ranking test",
                "working_bytes": 64 * 1024**2,
            },
        )["result"]
        bind = {"result_id": ag["id"], "revision_hash": ag["revision_hash"]}

        stored = report_get(wb, {**bind, "table": "matches"})
        pixels = report_get(wb, {**bind, "table": "matches", "rank_by": "differing_pixels"})
        assert pixels["rank_by"] == "differing_pixels"
        assert [r["reference_label"] for r in pixels["rows"]] == [200, 100, 300]
        assert report_get(wb, {**bind, "table": "matches"}) == stored

        # Rank by |Δmean| -> ref=100/pred=700 (+400) leads over ref=200/pred=800 (0.0)!
        by_mean = report_get(
            wb, {**bind, "table": "changed_matches", "rank_by": "abs_mean_delta"}
        )
        assert by_mean["channels"] == [by_mean["channel"]]
        assert by_mean["rows"][0]["reference_label"] == 100
        assert by_mean["rows"][0]["measurements"]["delta_mean"] == 400.0
        assert by_mean["rows"][1]["reference_label"] == 200
        assert by_mean["rows"][1]["measurements"]["delta_mean"] == 0.0

        # Rank by |Δsum| -> opposite leader: ref=200/pred=800 (+6000) beats ref=100/pred=700 (+2600)
        by_sum = report_get(wb, {**bind, "table": "changed_matches", "rank_by": "abs_sum_delta"})
        assert by_sum["rows"][0]["reference_label"] == 200
        assert by_sum["rows"][0]["measurements"]["delta_sum"] == 6000.0
        assert by_sum["rows"][1]["reference_label"] == 100
        assert by_sum["rows"][1]["measurements"]["delta_sum"] == 2600.0

        # Exact zero (0.0) preserved as "value" (not null/missing) on ref=300/pred=900!
        all_matches = report_get(wb, {**bind, "table": "matches", "rank_by": "abs_mean_delta"})
        zero_row = next(r for r in all_matches["rows"] if r["reference_label"] == 300)
        assert zero_row["measurements"]["reference_mean"] == 0.0
        assert zero_row["measurements"]["statuses"]["reference_mean"] == "value"

        # Null vs missing vs incompatible channel tests:
        # Save a variant where ref=300 has explicit null mean and ref=200 omits intensity entirely.
        ref_null_meas = [
            {
                "label": 400,
                "measure": 1.0,
                "measure_unit": "um^2",
                "intensity": {"1: Fluorescence": {"mean": 750.0, "sum": 3000.0}},
            },
            {
                "label": 300,
                "measure": 1.0,
                "measure_unit": "um^2",
                "intensity": {"1: Fluorescence": {"mean": None, "sum": 0.0}},
            },
            {"label": 200, "measure": 1.0, "measure_unit": "um^2"},
            {
                "label": 100,
                "measure": 1.0,
                "measure_unit": "um^2",
                "intensity": {"1: Fluorescence": {"mean": 100.0, "sum": 400.0}},
            },
        ]
        ref_null_res = wb.project.save_result(
            source_id=src["id"],
            kind="segmentation",
            arrays={"image": img, "labels": ref_labels},
            provenance={
                "selection": sel,
                "geometry": geom,
                "channel_metadata": ch_meta,
                "measurement_channels": [0],
                "measurement_basis": "raw-selected-channel-values-on-result-grid",
                "measurements": ref_null_meas,
            },
        )
        ag_null = execute_annotation_evaluation(
            wb,
            {
                "result_id": pred_res["id"],
                "revision_hash": pred_res["revision_hash"],
                "reference": {
                    "result_id": ref_null_res["id"],
                    "revision_hash": ref_null_res["revision_hash"],
                },
                "semantics": "instances",
                "iou_thresholds": [0.2],
                "reference_declaration": "Null vs missing test",
                "working_bytes": 64 * 1024**2,
            },
        )["result"]
        null_matches = report_get(
            wb,
            {
                "result_id": ag_null["id"],
                "revision_hash": ag_null["revision_hash"],
                "table": "matches",
                "rank_by": "abs_mean_delta",
            },
        )
        r300 = next(r for r in null_matches["rows"] if r["reference_label"] == 300)
        r200 = next(r for r in null_matches["rows"] if r["reference_label"] == 200)
        assert r300["measurements"]["statuses"]["reference_mean"] == "null"
        assert r300["measurements"]["delta_mean"] is None
        assert r200["measurements"]["statuses"]["reference_mean"] == "missing"
        assert r200["measurements"]["delta_mean"] is None

        # Threshold-independent topology conserves total integrated signal across all categories!
        topo_reply = report_get(wb, {**bind, "table": "topology"})
        topo = topo_reply["topology"]
        assert topo["totals"]["reference_sum"] == 5400.0  # 3000 + 0 + 2000 + 400
        assert topo["totals"]["prediction_sum"] == 14600.0  # 3600 + 3000 + 0 + 8000
        assert math.isclose(
            sum(c["reference_sum"] for c in topo["category_summary"].values()),
            topo["totals"]["reference_sum"],
        )
        assert math.isclose(
            sum(c["prediction_sum"] for c in topo["category_summary"].values()),
            topo["totals"]["prediction_sum"],
        )

        # Fast verified stepping (N-03): subsequent report_get calls do NOT re-run compare_labels(),
        # yet tampering 1 byte in labels.npy STILL fails closed immediately!
        replay_calls = 0
        orig_compare = research_annotation_evaluation.compare_labels

        def counted_compare(*args, **kwargs):
            nonlocal replay_calls
            replay_calls += 1
            return orig_compare(*args, **kwargs)

        monkeypatch.setattr(research_annotation_evaluation, "compare_labels", counted_compare)
        report_get(wb, {**bind, "table": "matches", "offset": 0, "limit": 2})
        report_get(wb, {**bind, "table": "locate", "role": "prediction", "label": 700})
        assert replay_calls == 0

        # Exact row location past the first 200 rows (position 255 of 300, sparse label ID 9000255).
        many_rows = [
            {"label": 9_000_000 + i, "measure": float(i), "measure_unit": "pixel^2"}
            for i in range(300)
        ]
        res_300 = wb.project.save_result(
            source_id=src["id"],
            kind="segmentation",
            arrays={"image": img, "labels": pred_labels},
            provenance={"selection": sel, "geometry": geom, "measurements": many_rows},
        )
        located_page = wb.execute(
            "result",
            {"result_id": res_300["id"], "offset": 0, "limit": 200, "locate_label": 9_000_255},
        )
        assert located_page["offset"] == 200
        assert located_page["located_index"] == 55
        assert located_page["measurements"][55]["label"] == 9_000_255

        # Now flip 1 byte on disk and verify tamper detection STILL catches it!
        ag_full = wb.project.result(ag["id"])
        lbl_art = wb.project.arrays / (ag_full["arrays"]["labels"]["sha256"] + ".npy")
        with lbl_art.open("r+b") as fh:
            fh.seek(-1, 2)
            b = fh.read(1)[0]
            fh.seek(-1, 2)
            fh.write(bytes([b ^ 1]))
        with pytest.raises(ValueError, match="hash/size"):
            report_get(wb, {**bind, "table": "locate", "role": "prediction", "label": 700})
    finally:
        wb.close()


def test_c09_public_bbbc039_copy_125_changed_pairs_and_distinct_label_90_vs_21_leaders(
    tmp_path: Path,
):
    """Run on a disposable copy of the public BBBC039 walkthrough study (do not touch original)."""
    evidence_dir = (
        Path(__file__).resolve().parents[2]
        / ".loci"
        / "evidence"
        / "2026-12-24"
        / "mask-walkthrough"
    )
    study_src = evidence_dir / "BBBC039 mask comparison.loci-study"
    if not study_src.is_dir():
        pytest.skip("Public BBBC039 walkthrough study not present in this checkout")
    copy_dir = tmp_path / "bbbc039_copy.loci-study"
    shutil.copytree(study_src, copy_dir)
    wb = Workbench(ResearchProject(copy_dir))
    try:
        agreements = [r for r in wb.project.list_results() if r["kind"] == "annotation-agreement"]
        assert agreements, "Expected saved annotation agreement in BBBC039 walkthrough copy"
        ag = agreements[-1]
        bind = {"result_id": ag["id"], "revision_hash": ag["revision_hash"]}

        by_pixels = report_get(
            wb, {**bind, "table": "changed_matches", "offset": 0, "limit": 100}
        )
        assert by_pixels["total"] == 125
        top_pixels = by_pixels["rows"][0]
        assert top_pixels["prediction_label"] == 21 or top_pixels["reference_label"] == 21

        by_mean = report_get(
            wb,
            {
                **bind,
                "table": "changed_matches",
                "rank_by": "abs_mean_delta",
                "offset": 0,
                "limit": 10,
            },
        )
        assert by_mean["total"] == 125
        top_mean = by_mean["rows"][0]
        assert top_mean["prediction_label"] == 90 or top_mean["reference_label"] == 90
        assert top_mean["reference_label"] != top_pixels["reference_label"]
        assert abs(top_mean["measurements"]["delta_mean"]) > 20.0
    finally:
        wb.close()
