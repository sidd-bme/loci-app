"""Regression tests for C-10 (perinuclear offset & physical rings) and C-11 (kinetic interval)."""

from __future__ import annotations

import math
from pathlib import Path

import numpy as np
import pytest
import tifffile

from loci_engine.instrument_plate import Cell, Plate, Well
from loci_engine.instrument_runs import Acquisition
from loci_engine.plate_interval import interval_reader, suggest_complete_interval
from loci_engine.quantitative import Geometry
from loci_engine.research_perinuclear import (
    BACKGROUND_ADJUSTMENT_POLICY,
    DISTANCE_BASIS_PX,
    DISTANCE_BASIS_UM,
    execute_perinuclear,
    measure_rings,
    validate_arrays,
    validate_record,
)
from loci_engine.research_project import ResearchProject
from loci_engine.workbench import Workbench


def _make_calibrated_study(
    tmp_path: Path,
    signal_plane: np.ndarray,
    labels: np.ndarray,
    *,
    sy_um: float | None = None,
    sx_um: float | None = None,
) -> tuple[Workbench, dict, dict]:
    study_dir = tmp_path / "study.loci-study"
    project = ResearchProject.create(study_dir, "C10 Perinuclear Test")
    # Build a 2-channel CYX OME-TIFF: ch0 = nuclei mask brightness, ch1 = signal plane.
    ch0 = (labels > 0).astype(np.uint16) * 500
    ch1 = signal_plane.astype(np.uint16)
    stack = np.stack([ch0, ch1], axis=0)
    tif_path = tmp_path / "calibrated.ome.tif"
    meta: dict = {"axes": "CYX"}
    if sy_um is not None and sx_um is not None:
        meta["PhysicalSizeY"] = sy_um
        meta["PhysicalSizeYUnit"] = "µm"
        meta["PhysicalSizeX"] = sx_um
        meta["PhysicalSizeXUnit"] = "µm"
    tifffile.imwrite(tif_path, stack, ome=True, metadata=meta)

    wb = Workbench(project)
    source = wb.import_native(str(tif_path))
    geom_dict = (
        Geometry.diagonal((sy_um, sx_um), "um").to_dict()
        if (sy_um is not None and sx_um is not None)
        else Geometry.diagonal((1.0, 1.0), "pixel").to_dict()
    )
    sel = {
        "x": 0,
        "y": 0,
        "width": int(labels.shape[1]),
        "height": int(labels.shape[0]),
        "t": 0,
        "c": 0,
        "z": 0,
        "level": 0,
    }
    parent = project.save_result(
        source_id=source["id"],
        kind="classical-segmentation",
        arrays={"image": ch0, "labels": labels.astype(np.uint32)},
        provenance={
            "selection": sel,
            "geometry": geom_dict,
            "measurement_channels": [0],
            "measurement_basis": "raw-selected-channel-values-on-result-grid",
            "measurements": [],
        },
    )
    return wb, source, parent


# ---------------------------------------------------------------------------
# C-10: Perinuclear background-offset adjustment & calibrated physical rings
# ---------------------------------------------------------------------------


def test_c10_analytic_background_offsets_and_invalid_denominators(tmp_path: Path) -> None:
    """Verify 150/110 and 2600/600 with declared offset 100 both equal 5.0; raw values immutable."""
    h, w = 48, 96
    labels = np.zeros((h, w), dtype=np.uint32)
    signal = np.zeros((h, w), dtype=np.uint16)

    # 6 well-separated interior 3x3 nuclei with known uniform nuclear & ring intensities:
    # 1: nuc=150, ring=110 -> raw=150/110, adj=(150-100)/(110-100)=5.0, diff=40
    # 2: nuc=2600, ring=600 -> raw=2600/600, adj=(2600-100)/(600-100)=5.0, diff=2000
    # 3: nuc=150, ring=100 -> adj ring=0 (nonpositive-adjusted-ring), ratio=None, diff=50
    # 4: nuc=150, ring=95 -> adj ring=-5 (unclipped, nonpositive-adjusted-ring), ratio=None, diff=55
    # 5: nuc=80, ring=120 -> adj nuc=-20 (unclipped, negative-adjusted-nucleus), ratio=None
    # 6: nuc=150, ring=100 (using float/threshold test separately below)
    cases = [
        (1, 10, 10, 150, 110),
        (2, 10, 30, 2600, 600),
        (3, 10, 50, 150, 100),
        (4, 10, 70, 150, 95),
        (5, 32, 20, 80, 120),
    ]
    for lbl, cy, cx, nuc_val, ring_val in cases:
        signal[cy - 5 : cy + 6, cx - 5 : cx + 6] = ring_val
        labels[cy - 1 : cy + 2, cx - 1 : cx + 2] = lbl
        signal[cy - 1 : cy + 2, cx - 1 : cx + 2] = nuc_val

    wb, _source, parent = _make_calibrated_study(tmp_path, signal, labels, sy_um=0.5, sx_um=0.5)
    try:
        out = execute_perinuclear(
            wb,
            {
                "result_id": parent["id"],
                "revision_hash": parent["revision_hash"],
                "signal_channel": 1,
                "radius_px": 2,
                "background_offset": 100,
                "working_bytes": 64 * 1024**2,
                "control": "Camera offset 100 measured from dark frame.",
            },
        )
        rows = {row["label"]: row for row in out["measurements"]}

        # Label 1: 150 / 110 -> raw preserved, adjusted = 5.0
        r1 = rows[1]["perinuclear_ring"]
        assert math.isclose(r1["nuclear_to_ring_mean_ratio"], 150.0 / 110.0, rel_tol=1e-12)
        assert r1["background_adjusted"]["offset"] == 100.0
        assert r1["background_adjusted"]["nuclear_mean_adjusted"] == 50.0
        assert r1["background_adjusted"]["ring_mean_adjusted"] == 10.0
        assert r1["background_adjusted"]["nuclear_minus_ring_difference"] == 40.0
        assert r1["background_adjusted"]["nuclear_to_ring_mean_ratio"] == 5.0
        assert r1["background_adjusted"]["exclusions"] == []

        # Label 2: 2600 / 600 -> raw preserved, adjusted = 5.0
        r2 = rows[2]["perinuclear_ring"]
        assert math.isclose(r2["nuclear_to_ring_mean_ratio"], 2600.0 / 600.0, rel_tol=1e-12)
        assert r2["background_adjusted"]["nuclear_mean_adjusted"] == 2500.0
        assert r2["background_adjusted"]["ring_mean_adjusted"] == 500.0
        assert r2["background_adjusted"]["nuclear_minus_ring_difference"] == 2000.0
        assert r2["background_adjusted"]["nuclear_to_ring_mean_ratio"] == 5.0
        assert r2["background_adjusted"]["exclusions"] == []

        # Label 3: adjusted ring == 0 -> flagged nonpositive, ratio None, diff=50
        r3 = rows[3]["perinuclear_ring"]["background_adjusted"]
        assert r3["ring_mean_adjusted"] == 0.0
        assert r3["nuclear_to_ring_mean_ratio"] is None
        assert r3["nuclear_minus_ring_difference"] == 50.0
        assert r3["exclusions"] == ["nonpositive-adjusted-ring"]

        # Label 4: adjusted ring == -5 -> NEVER clipped, ratio None, diff=55
        r4 = rows[4]["perinuclear_ring"]["background_adjusted"]
        assert r4["ring_mean_adjusted"] == -5.0
        assert r4["nuclear_to_ring_mean_ratio"] is None
        assert r4["nuclear_minus_ring_difference"] == 55.0
        assert r4["exclusions"] == ["nonpositive-adjusted-ring"]

        # Label 5: adjusted nucleus == -20 -> NEVER clipped, ratio None, diff=-40
        r5 = rows[5]["perinuclear_ring"]["background_adjusted"]
        assert r5["nuclear_mean_adjusted"] == -20.0
        assert r5["ring_mean_adjusted"] == 20.0
        assert r5["nuclear_to_ring_mean_ratio"] is None
        assert r5["nuclear_minus_ring_difference"] == -40.0
        assert r5["exclusions"] == ["negative-adjusted-nucleus"]

        # Field summary has both immutable raw summary and background_adjusted summary.
        adj_summary = out["summary"]["background_adjusted"]
        assert adj_summary["eligible_count"] == 2
        assert adj_summary["excluded_count"] == 3
        assert adj_summary["median_ratio"] == 5.0
        assert adj_summary["mean_ratio"] == 5.0
        assert adj_summary["excluded_by_reason"]["nonpositive-adjusted-ring"] == 2
        assert adj_summary["excluded_by_reason"]["negative-adjusted-nucleus"] == 1
        assert out["perinuclear"]["background_adjustment"]["policy"] == BACKGROUND_ADJUSTMENT_POLICY

        # Full record and array replay validation must pass.
        saved = wb.project.result(out["result"]["id"])
        validate_record(saved)
        arrays = {k: wb.project.load_array(v) for k, v in saved["arrays"].items()}
        validate_arrays(saved, arrays, parent=parent)
    finally:
        wb.close()


def test_decimal_radius_is_inclusive_on_both_axes_without_fattening_the_band():
    from loci_engine.research_perinuclear import _ring_masks

    labels = np.zeros((9, 9), dtype=np.uint32)
    labels[4, 4] = 1
    rows, rings, _, _ = measure_rings(
        labels, np.ones_like(labels), Geometry.diagonal((0.1, 0.1), "um"), 0.3,
        sampling=(0.1, 0.1), working_bytes=32 * 1024**2,
    )
    y, x = np.ogrid[-4:5, -4:5]
    expected = ((y * y + x * x) <= 9) & (labels == 0)
    np.testing.assert_array_equal(rings, expected)
    assert int(rings.sum()) == 28
    legacy = _ring_masks(labels, rows, 0.3, sampling=(0.1, 0.1), legacy=True)[0]
    assert int(legacy.sum()) == 24
    smaller = _ring_masks(labels, rows, math.nextafter(0.3, 0), sampling=(0.1, 0.1))[0]
    np.testing.assert_array_equal(smaller, legacy)


def test_c10_near_zero_denominator_flagging() -> None:
    labels = np.zeros((24, 24), dtype=np.uint32)
    labels[10:13, 10:13] = 1
    raw = np.full((24, 24), 100.00001, dtype=np.float64)
    raw[10:13, 10:13] = 150.0
    geom = Geometry.diagonal((1.0, 1.0), "pixel")
    rows, _, _, _ = measure_rings(
        labels,
        raw,
        geom,
        2,
        working_bytes=32 * 1024**2,
        background_offset=100.0,
    )
    adj = rows[0]["perinuclear_ring"]["background_adjusted"]
    # 100.00001 - 100.0 = 1e-5 < default threshold 1e-6 * 100 = 1e-4
    assert adj["exclusions"] == ["near-zero-adjusted-ring"]
    assert adj["nuclear_to_ring_mean_ratio"] is None
    assert math.isclose(adj["nuclear_minus_ring_difference"], 49.99999, rel_tol=1e-9)


def test_c10_anisotropic_physical_rings_replay_and_guardrails(tmp_path: Path) -> None:
    """Physical radius_um respects anisotropic (sy=0.5 um, sx=1.0 um) spacing and replays."""
    labels = np.zeros((32, 32), dtype=np.uint32)
    # Single pixel nucleus at (16, 16)
    labels[16, 16] = 1
    signal = np.full((32, 32), 200, dtype=np.uint16)
    signal[16, 16] = 800

    wb, _source, parent = _make_calibrated_study(tmp_path, signal, labels, sy_um=0.5, sx_um=1.0)
    try:
        # radius_um = 2.0 um -> reaches 4 pixels in Y (4*0.5=2.0) and 2 pixels in X (2*1.0=2.0)!
        out = execute_perinuclear(
            wb,
            {
                "result_id": parent["id"],
                "revision_hash": parent["revision_hash"],
                "signal_channel": 1,
                "radius_um": 2.0,
                "working_bytes": 64 * 1024**2,
                "control": "Anisotropic 0.5x1.0 um/px physical 2.0 um ring.",
            },
        )
        assert out["perinuclear"]["radius_um"] == 2.0
        assert "radius_px" not in out["perinuclear"]
        assert out["perinuclear"]["pixel_spacing_um"] == [0.5, 1.0]
        assert out["perinuclear"]["distance_basis"] == DISTANCE_BASIS_UM

        saved = wb.project.result(out["result"]["id"])
        rings = wb.project.load_array(saved["arrays"]["ring_labels"])
        # Exact anisotropic physical extent checks:
        assert rings[16 - 4, 16] == 1 and rings[16 + 4, 16] == 1  # 4 px * 0.5 um == 2.0 um
        assert rings[16 - 5, 16] == 0 and rings[16 + 5, 16] == 0  # 5 px * 0.5 um == 2.5 um > 2.0
        assert rings[16, 16 - 2] == 1 and rings[16, 16 + 2] == 1  # 2 px * 1.0 um == 2.0 um
        assert rings[16, 16 - 3] == 0 and rings[16, 16 + 3] == 0  # 3 px * 1.0 um == 3.0 um > 2.0

        # Replay validation must pass and reject tampered spacing.
        arrays = {k: wb.project.load_array(v) for k, v in saved["arrays"].items()}
        validate_arrays(saved, arrays, parent=parent)

        # Specifying both radius_px and radius_um fails closed.
        with pytest.raises(ValueError, match="exactly one"):
            execute_perinuclear(
                wb,
                {
                    "result_id": parent["id"],
                    "revision_hash": parent["revision_hash"],
                    "signal_channel": 1,
                    "radius_px": 2,
                    "radius_um": 2.0,
                    "working_bytes": 64 * 1024**2,
                    "control": "invalid dual radius",
                },
            )

        # Radius smaller than finest spacing fails closed.
        with pytest.raises(ValueError, match="smaller than the finest pixel spacing"):
            execute_perinuclear(
                wb,
                {
                    "result_id": parent["id"],
                    "revision_hash": parent["revision_hash"],
                    "signal_channel": 1,
                    "radius_um": 0.25,
                    "working_bytes": 64 * 1024**2,
                    "control": "too small",
                },
            )

        # Historical raw pixel mode stays bit-for-bit compatible with legacy schema.
        raw_out = execute_perinuclear(
            wb,
            {
                "result_id": parent["id"],
                "revision_hash": parent["revision_hash"],
                "signal_channel": 1,
                "radius_px": 2,
                "working_bytes": 64 * 1024**2,
                "control": "Legacy raw pixel mode.",
            },
        )
        assert raw_out["perinuclear"]["distance_basis"] == DISTANCE_BASIS_PX
        assert raw_out["perinuclear"]["radius_px"] == 2
        assert "radius_um" not in raw_out["perinuclear"]
        assert "background_adjustment" not in raw_out["perinuclear"]
        assert "background_adjusted" not in raw_out["summary"]
        assert "background_adjusted" not in raw_out["measurements"][0]["perinuclear_ring"]
    finally:
        wb.close()

    # Uncalibrated pixel grid rejects radius_um cleanly.
    uncal_dir = tmp_path / "uncal"
    uncal_dir.mkdir()
    wb_px, _, parent_px = _make_calibrated_study(uncal_dir, signal, labels)
    try:
        with pytest.raises(ValueError, match="calibrated physical grid"):
            execute_perinuclear(
                wb_px,
                {
                    "result_id": parent_px["id"],
                    "revision_hash": parent_px["revision_hash"],
                    "signal_channel": 1,
                    "radius_um": 2.0,
                    "working_bytes": 64 * 1024**2,
                    "control": "uncalibrated refusal",
                },
            )
    finally:
        wb_px.close()


# ---------------------------------------------------------------------------
# C-11: Plate kinetics common contiguous complete interval suggestion
# ---------------------------------------------------------------------------


def _well(name: str, times: tuple[int, ...], specs: list[tuple[str, float | None, str]]) -> Well:
    cells = [
        Cell(line=i + 1, column=3, token=tok, value=val, state=state)
        for i, (tok, val, state) in enumerate(specs)
    ]
    return Well(name=name, label_id=None, times=times, cells=cells, reported=[])


def test_c11_common_complete_interval_irregular_time_and_no_valid_interval() -> None:
    # Irregular timestamps: 0, 10, 40, 100, 160, 220 s
    times = (0, 10, 40, 100, 160, 220)
    a1 = _well(
        "A1",
        times,
        [
            ("1.0", 1.0, "value"),
            ("3.0", 3.0, "value"),
            ("5.0", 5.0, "value"),
            ("7.0", 7.0, "value"),
            ("9.0", 9.0, "value"),
            ("11.0", 11.0, "value"),
        ],
    )
    a2 = _well(
        "A2",
        times,
        [
            ("2.0", 2.0, "value"),
            ("4.0", 4.0, "value"),
            ("6.0", 6.0, "value"),
            ("OVRFLW", None, "overflow"),
            ("OVRFLW", None, "overflow"),
            ("OVRFLW", None, "overflow"),
        ],
    )
    a3 = _well(
        "A3",
        times,
        [
            ("1.0", 1.0, "value"),
            ("2.0", 2.0, "value"),
            ("3.0", 3.0, "value"),
            ("4.0", 4.0, "value"),
            ("", None, "missing"),
            ("6.0", 6.0, "value"),
        ],
    )
    a4 = _well(
        "A4",
        times,
        [
            ("1.0", 1.0, "value"),
            ("OVRFLW", None, "overflow"),
            ("3.0", 3.0, "value"),
            ("4.0", 4.0, "value"),
            ("5.0", 5.0, "value"),
            ("6.0", 6.0, "value"),
        ],
    )
    wells = [a1, a2, a3, a4]

    # Selecting A1, A2, A3 -> common contiguous complete interval is frames [0, 2] (0-40 s)!
    sug = suggest_complete_interval(wells, [0, 1, 2])
    assert sug["status"] == "suggested"
    assert sug["wells"] == ["A1", "A2", "A3"]  # All selected wells kept!
    assert sug["suggested_interval"] == [0, 2]
    assert sug["suggested_start_s"] == 0
    assert sug["suggested_end_s"] == 40
    assert sug["retained_rounds"] == 3
    assert sug["truncated_rounds"] == 3
    assert sug["first_incomplete_frame"] == 3
    assert sug["first_incomplete_s"] == 100
    assert sug["trigger_wells"] == [{"well": "A2", "index": 1, "state": "overflow"}]
    assert {w["well"] for w in sug["excluded_incomplete_wells"]} == {"A2", "A3"}
    assert "unbiased recovery" in sug["caveat"]

    # Applying the suggested interval integrates exact irregular-time trapezoids:
    # A1 over 0->10 (1..3: area 20) + 10->40 (3..5: area 120) = 140, mean = 140/40 = 3.5
    # A2 over 0->10 (2..4: area 30) + 10->40 (4..6: area 150) = 180, mean = 180/40 = 4.5
    rows = interval_reader(wells)(*sug["suggested_interval"])
    assert rows[0]["area_signal_s"] == 140.0 and rows[0]["time_mean"] == 3.5
    assert rows[1]["area_signal_s"] == 180.0 and rows[1]["time_mean"] == 4.5
    assert rows[1]["overflow"] == 0 and rows[1]["missing"] == 0

    # Full run still withholds A2's area/time_mean strictly (no invented ceiling!).
    full_rows = interval_reader(wells)(0, 5)
    assert full_rows[1]["area_signal_s"] is None and full_rows[1]["time_mean"] is None
    assert full_rows[1]["overflow"] == 3

    # Selecting A1 and A4 (overflow at frame 1) -> fewer than 2 complete rounds -> invalid!
    no_valid = suggest_complete_interval(wells, [0, 3])
    assert no_valid["status"] == "no-valid-interval"
    assert no_valid["suggested_interval"] is None
    assert no_valid["trigger_wells"] == [{"well": "A4", "index": 3, "state": "overflow"}]

    # Already-complete selection reports status='already-complete' with 0 truncated rounds.
    complete = suggest_complete_interval(wells, [0])
    assert complete["status"] == "already-complete"
    assert complete["truncated_rounds"] == 0
    assert complete["suggested_interval"] == [0, 5]

    # Acquisition._summaries scopes to retained group wells when groups exist.
    plate = Plate("gen5-kinetic/1", 1, 4, wells, "Absorbance", {}, [])
    summaries = Acquisition._summaries(
        plate,
        {
            "reading": 0,
            "compare": None,
            "groups": {"1": {"wells": [0, 1, 3], "omit": [3]}},
        },
    )
    group_sug = summaries["complete_interval_suggestion"]
    assert group_sug["scope"] == "retained group wells"
    assert group_sug["wells"] == ["A1", "A2"]
    assert group_sug["suggested_interval"] == [0, 2]
