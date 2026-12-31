"""Regression tests for C-12 (spatial interpretation) and C-13 (gap/time-aware tracking)."""

from __future__ import annotations

import math
from pathlib import Path

import numpy as np
import tifffile

from loci_engine.hd_region import level_interpretation, measure
from loci_engine.molecular_software import molecular_software
from loci_engine.quantitative import Geometry
from loci_engine.research_project import ResearchProject
from loci_engine.research_temporal import execute_temporal, gap_and_interop_summary, validate_inputs
from loci_engine.temporal import Detection, TimeFrame, track_detections, validate_track_graph
from loci_engine.workbench import Workbench
from loci_engine.xenium_review import describe_z_distribution

# ---------------------------------------------------------------------------
# C-12: Visium HD calibrated bin/area density & clipped edge / off-tissue checks
# ---------------------------------------------------------------------------


def test_c12_visium_hd_clipped_edge_off_tissue_and_count_conservation() -> None:
    # 12x12 native 2 um grid (12 is NOT a multiple of 8 -> clipped 16 um edge bins!).
    source = {
        "width": 12,
        "height": 12,
        "pitch_um": 2,
        "sha256": "a" * 64,
        "panel": "Test panel",
        "version": "spaceranger-3.0.0",
        "to_microscope": [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
    }
    feature = {"id": "ENSG0001", "label": "GENE1"}
    software = molecular_software(("hd_region.py",))
    image = np.full((12, 12), 120, dtype=np.uint8)
    mask = np.zeros((12, 12), dtype=np.uint8)
    # Place tissue on the right clipped edge (cols 8..11, rows 0..3 -> 4x4 = 16 squares = 64 um^2)
    mask[0:4, 8:12] = 1
    raw = np.zeros((12, 12), dtype="<u4")
    raw[0:4, 8:12] = 5  # 16 squares * 5 = 80 UMIs

    # Clipped region covering [x=8..12, y=0..5] (4x5 = 20 native squares, of which 16 are tissue).
    # Includes the clipped 16 um bin [x=8..12, y=0..8] whose center (10.0, 4.0) lies inside y < 5!
    region = {"x": 8, "y": 0, "width": 4, "height": 5}
    area = measure(
        source,
        feature,
        region,
        image[0:8, 8:12],
        mask[0:8, 8:12],
        raw[0:8, 8:12],
        software=software,
    )
    # Level 0 (2 um): 20 covered, 16 occupied, 64 um^2, 80 UMIs -> 5.0 UMI/bin, 1.25 UMI/um^2
    i2 = level_interpretation(area.grids[0], region)
    assert i2["covered_bins"] == 20 and i2["occupied_bins"] == 16
    assert i2["occupied_tissue_squares_2um"] == 16
    assert i2["occupied_tissue_area_um2"] == 64
    assert i2["umi_per_occupied_bin"] == 5.0
    assert math.isclose(i2["umi_per_um2_tissue"], 80.0 / 64.0, rel_tol=1e-12)
    assert i2["library_total_umi"] is None and i2["compositional_per_10k"] is None

    # Level 2 (16 um, k=8): clipped edge bin has 4x8=32 squares total, of which 16 are on tissue!
    # Area density uses EXACT 16 occupied tissue squares (64 um^2), NOT a nominal 256 um^2 full bin!
    i16 = level_interpretation(area.grids[2], region)
    assert i16["occupied_bins"] == 1
    assert i16["occupied_tissue_squares_2um"] == 16
    assert i16["occupied_tissue_area_um2"] == 64
    assert math.isclose(i16["umi_per_um2_tissue"], 80.0 / 64.0, rel_tol=1e-12)

    # Off-tissue region -> 0 occupied bins -> denominators explicitly None (never 0 or NaN!)
    off_region = {"x": 0, "y": 8, "width": 4, "height": 4}
    off_area = measure(
        source,
        feature,
        off_region,
        image[8:12, 0:8],
        mask[8:12, 0:8],
        raw[8:12, 0:8],
        software=software,
    )
    i_off = level_interpretation(off_area.grids[0], off_region)
    assert i_off["covered_bins"] == 16 and i_off["occupied_bins"] == 0
    assert i_off["occupied_tissue_area_um2"] == 0
    assert i_off["umi_per_occupied_bin"] is None
    assert i_off["umi_per_um2_tissue"] is None


# ---------------------------------------------------------------------------
# C-12: Xenium descriptive Z distribution & discordance (2D XY placement only)
# ---------------------------------------------------------------------------


def _synthetic_xenium_field_and_result(changed_zs: list, retained_zs: list):
    cells = [{"id": "aaaaaaaa-1", "label": 1, "area_px": 100, "complete": True}]
    molecules = []
    changes = []
    uid = 1
    for z in changed_zs:
        molecules.append([str(uid), 0, -1, 10.0, 10.0, z, 30.0])
        changes.append(
            {
                "transcript": str(uid),
                "feature": "G1",
                "quality": 30.0,
                "before": None,
                "after": "aaaaaaaa-1",
            }
        )
        uid += 1
    for z in retained_zs:
        molecules.append([str(uid), 0, 0, 5.0, 5.0, z, 30.0])
        uid += 1
    # Add one below-Q20 changed detection to verify Q20 filtering & count accounting.
    molecules.append([str(uid), 0, -1, 11.0, 11.0, 99.0, 10.0])
    changes.append(
        {
            "transcript": str(uid),
            "feature": "G1",
            "quality": 10.0,
            "before": None,
            "after": "aaaaaaaa-1",
        }
    )
    field = {"cells": cells, "molecules": molecules}
    result = {"cells": [{"cell": "aaaaaaaa-1"}], "changes": changes}
    return field, result


def test_c12_xenium_z_distribution_discordance_overlap_missing_and_conservation() -> None:
    # 1) Separated focal planes (changed near 15 um vs retained near 2 um): flags discordance!
    f_sep, r_sep = _synthetic_xenium_field_and_result(
        [14.0, 14.5, 15.0, 15.5, 16.0, 16.5],
        [1.5, 2.0, 2.2, 2.5, 2.8, 3.0],
    )
    d_sep = describe_z_distribution(f_sep, r_sep)
    assert d_sep["status"] == "compared"
    assert d_sep["z_discordance_flagged"] is True
    assert d_sep["cliffs_delta"] == 1.0
    assert d_sep["range_overlap"] is False
    assert d_sep["iqr_overlap_fraction"] == 0.0
    assert d_sep["changed_q20_count"] == 6 and d_sep["retained_q20_count"] == 6
    assert d_sep["affected_q20_total"] == 12
    assert d_sep["below_q20_changed_count"] == 1
    assert "2D-XY-mask-only" in d_sep["placement_mode"]

    # 2) Overlapping depths: no discordance flag, range_overlap=True.
    f_ov, r_ov = _synthetic_xenium_field_and_result(
        [2.0, 2.5, 3.0, 3.5, 4.0, 4.5],
        [2.1, 2.4, 3.1, 3.4, 3.9, 4.4],
    )
    d_ov = describe_z_distribution(f_ov, r_ov)
    assert d_ov["status"] == "compared"
    assert d_ov["range_overlap"] is True
    assert d_ov["z_discordance_flagged"] is False

    # 3) Missing/non-finite Z and small sample -> insufficient-data without crashing!
    f_miss, r_miss = _synthetic_xenium_field_and_result(
        [float("nan"), None, 5.0, 5.5],
        [2.0, 2.5, 3.0, 3.5, 4.0],
    )
    d_miss = describe_z_distribution(f_miss, r_miss)
    assert d_miss["status"] == "insufficient-data"
    assert d_miss["changed"]["count"] == 2
    assert d_miss["changed"]["missing_z_count"] == 2
    assert d_miss["changed_q20_count"] == 4
    assert d_miss["z_discordance_flagged"] is False

    # 4) Constant Z -> status='constant-z'.
    f_flat, r_flat = _synthetic_xenium_field_and_result([5.0] * 5, [5.0] * 5)
    d_flat = describe_z_distribution(f_flat, r_flat)
    assert d_flat["status"] == "constant-z"
    assert d_flat["cliffs_delta"] == 0.0
    assert d_flat["z_discordance_flagged"] is False


# ---------------------------------------------------------------------------
# C-13: Time-aware tracking, competing gap candidates, crossings & interop
# ---------------------------------------------------------------------------


def test_c13_time_aware_speed_gating_and_competing_gap_candidates() -> None:
    # Object A at t=0 (0,0), missing at t=1 (t=10s), reappears at t=2 (t=20s, x=36).
    # Object B appears at t=1 (t=10s, x=34) and moves to t=2 (t=20s, x=36) — wait:
    # Stage 1 (adjacent gap=0) MUST let B (t=1 -> t=2, dist=2) win over A (t=0 -> t=2, gap=1)!
    frames = [
        TimeFrame("f0", 0.0, (Detection("A", (0.0, 0.0, 0.0)),)),
        TimeFrame("f1", 10.0, (Detection("B", (34.0, 0.0, 0.0)),)),
        TimeFrame("f2", 20.0, (Detection("C", (36.0, 0.0, 0.0)),)),
    ]
    g = track_detections(
        frames,
        distance_mode="time-aware",
        max_speed=2.0,
        max_gap_frames=1,
    )
    validate_track_graph(g)
    # Adjacent B->C (dist 2 over 10s = 0.2/s) MUST NOT be stolen by gap-1 A->C (dist 36 over 20s)!
    edge_tuples = [
        (e.source_frame_id, e.source_label, e.target_frame_id, e.target_label, e.gap)
        for e in g.edges
    ]
    assert edge_tuples == [("f1", "B", "f2", "C", 0)]

    # Now true missing frame at t=1 (empty frame): A moves 36 um over 20 s (1.8 um/s <= 2.0 um/s),
    # while a 10 s step at 36 um (3.6 um/s > 2.0 um/s) is rejected!
    gap_frames = [
        TimeFrame("f0", 0.0, (Detection("A", (0.0, 0.0, 0.0)),)),
        TimeFrame("f1", 10.0, ()),
        TimeFrame("f2", 20.0, (Detection("A2", (36.0, 0.0, 0.0)),)),
    ]
    g_time = track_detections(
        gap_frames,
        distance_mode="time-aware",
        max_speed=2.0,
        max_gap_frames=1,
        max_gap_seconds=25.0,
    )
    validate_track_graph(g_time)
    assert len(g_time.edges) == 1
    assert g_time.edges[0].gap == 1 and math.isclose(g_time.edges[0].cost, 36.0)
    # Empty frame still has 0 detections — never invented!
    assert g_time.frames[1].detections == ()

    # max_gap_seconds=15.0 blocks the 20 s gap even when max_gap_frames=1!
    g_blocked = track_detections(
        gap_frames,
        distance_mode="time-aware",
        max_speed=2.0,
        max_gap_frames=1,
        max_gap_seconds=15.0,
    )
    assert g_blocked.edges == ()


def test_c13_crossing_tracks_across_missing_frame_flag_ambiguity() -> None:
    # Symmetric crossing over missing frame f1:
    # f0: A=(0,0), B=(0,10); f1: empty; f2: C=(10,0), D=(10,10).
    # Wait: (A->C, B->D) sum=20, (A->D, B->C) sum=2*sqrt(200)=28.28 -> choose symmetric equidistant
    # crossing: A=(0,0), B=(0,10) -> C=(5, 5.0), D=(5, 5.01) or exact (5,5) vs (5.01,5)!
    frames = [
        TimeFrame(
            "f0",
            0.0,
            (Detection("1", (0.0, 0.0, 0.0)), Detection("2", (0.0, 10.0, 0.0))),
        ),
        TimeFrame("f1", 10.0, ()),
        TimeFrame(
            "f2",
            20.0,
            (Detection("1", (5.0, 4.9, 0.0)), Detection("2", (5.0, 5.1, 0.0))),
        ),
    ]
    g = track_detections(
        frames,
        distance_mode="time-aware",
        max_speed=1.0,
        max_gap_frames=1,
        ambiguity_distance=0.5,
    )
    validate_track_graph(g)
    assert len(g.edges) == 2
    assert all(e.gap == 1 and e.identity_uncertain for e in g.edges)
    assert any(h.kind == "ambiguous" for h in g.hypotheses)


def test_c13_persisted_time_aware_tracking_replay_and_adjacent_interop(tmp_path: Path) -> None:
    study_dir = tmp_path / "study.loci-study"
    project = ResearchProject.create(study_dir, "C13 Tracking Test")
    geom = Geometry.diagonal((1.0, 1.0), "um").to_dict()
    wb = Workbench(project)
    try:
        # Two timepoints on separate planes of a 2-frame TYX image.
        frames_res = []
        for t, cx in ((0, 5.0), (1, 25.0)):
            img = np.full((32, 32), 100 + t * 10, dtype=np.uint16)
            lbl = np.zeros((32, 32), dtype=np.uint32)
            lbl[5:8, int(cx) : int(cx) + 3] = 1
            path = tmp_path / f"t{t}.tif"
            tifffile.imwrite(path, img)
            src = wb.import_native(str(path))
            res = project.save_result(
                source_id=src["id"],
                kind="classical-segmentation",
                arrays={"image": img, "labels": lbl},
                provenance={
                    "selection": {
                        "x": 0, "y": 0, "width": 32, "height": 32,
                        "t": 0, "c": 0, "z": 0, "level": 0,
                    },
                    "geometry": geom,
                    "measurements": [
                        {"label": 1, "centroid_world_xyz": [cx, 6.0, 0.0], "measure": 9.0}
                    ],
                },
            )
            frames_res.append(res)

        out = execute_temporal(
            wb,
            "track_results",
            {
                "frames": [
                    {
                        "result_id": frames_res[0]["id"],
                        "revision_hash": frames_res[0]["revision_hash"],
                        "time_s": 0.0,
                    },
                    {
                        "frame_id": "missing-t1",
                        "time_s": 10.0,
                        "missing_reason": "out of focus",
                    },
                    {
                        "result_id": frames_res[1]["id"],
                        "revision_hash": frames_res[1]["revision_hash"],
                        "time_s": 20.0,
                    },
                ],
                "time_declaration": "Calibrated 10 s interval with missing t=10 s frame.",
                "distance_mode": "time-aware",
                "max_speed": 1.5,
                "max_gap_frames": 1,
                "max_gap_seconds": 25.0,
                "registration": {"method": "none"},
            },
        )
        assert out["gap_summary"]["gap_edge_count"] == 1
        assert out["gap_summary"]["max_observed_gap_frames"] == 1
        assert out["gap_summary"]["missing_frame_count"] == 1
        interop = out["gap_summary"]["adjacent_only_interop"]
        assert interop["adjacent_frames_only"] is False
        assert interop["exports_aut"] is False
        assert ".aut" in interop["note"]

        # Exact replay validation in validate_inputs must succeed!
        saved = project.result(out["result"]["id"])
        results_map = {r["id"]: r for r in [saved, *frames_res]}
        validate_inputs(saved, results_map)
        # Summary helper matches response.
        assert gap_and_interop_summary(
            track_detections(
                [
                    TimeFrame(frames_res[0]["id"], 0.0, (Detection("1", (5.0, 6.0, 0.0), 9.0),)),
                    TimeFrame("missing-t1", 10.0, ()),
                    TimeFrame(frames_res[1]["id"], 20.0, (Detection("1", (25.0, 6.0, 0.0), 9.0),)),
                ],
                distance_mode="time-aware",
                max_speed=1.5,
                max_gap_frames=1,
                max_gap_seconds=25.0,
            ),
            saved["provenance"]["temporal_inputs"],
        ) == out["gap_summary"]
    finally:
        wb.close()
