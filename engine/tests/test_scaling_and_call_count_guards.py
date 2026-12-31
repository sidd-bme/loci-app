"""Deterministic CI call-count and scaling guards (N-03, N-04, N-06, N-07, N-14, N-15)."""

from __future__ import annotations

import os
from pathlib import Path

import numpy as np
import pytest
import tifffile

from loci_engine import native_image, research_activity, research_project
from loci_engine.annotation_evaluation import compare_labels
from loci_engine.native_image import NativeImageSession
from loci_engine.research_activity import activity_update
from loci_engine.research_project import ResearchProject
from loci_engine.viewer_image import viewer_tile
from loci_engine.workbench import Workbench


def test_n06_384_well_batch_stays_on_conditional_activity_cursor_and_catches_in_place_edits(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    """384-well queued batch must keep fast activity cursor (0 full snapshots on idle/progress)
    while catching in-place queued transitions and external SQLite writes immediately."""
    project = ResearchProject.create(tmp_path / "plate384.loci-study", "384-well Plate")
    wb = Workbench(project)
    try:
        jobs = [project.submit("run_recipe", {"well": i}, f"well-{i:03d}") for i in range(384)]
        running_job = project.update_job(
            jobs[0]["id"], expected_state="queued", state="running", pid=os.getpid()
        )
        baseline = activity_update(wb, project.meta["project_id"], None)
        assert baseline["kind"] == "snapshot"
        assert baseline["cursor"] is not None, "384-well batch must not drop conditional cursor!"
        token = baseline["cursor"]

        # Guard: neither navigation_snapshot nor list_jobs runs during idle/progress ticks!
        def fail_snapshot(*args, **kwargs):
            pytest.fail("384-well activity tick rebuilt full navigation snapshot")

        monkeypatch.setattr(Workbench, "navigation_snapshot", fail_snapshot)
        monkeypatch.setattr(ResearchProject, "list_jobs", fail_snapshot)

        idle = activity_update(wb, project.meta["project_id"], token)
        assert idle["kind"] == "idle"

        project.update_job(running_job["id"], expected_state="running", progress=0.45)
        prog = activity_update(wb, project.meta["project_id"], token)
        assert prog["kind"] == "progress"
        assert len(prog["changes"]) == 1 and prog["changes"][0]["progress"] == 0.45
        token = prog["cursor"]
        monkeypatch.undo()

        # In-place transition on well #250 (queued -> running) MUST invalidate cursor!
        project.update_job(
            jobs[250]["id"], expected_state="queued", state="running", pid=os.getpid()
        )
        after_start = activity_update(wb, project.meta["project_id"], token)
        assert after_start["kind"] == "snapshot"
        assert after_start["snapshot"]["jobs"][250]["state"] == "running"
        token2 = after_start["cursor"]
        assert token2 is not None

        # External writer in-place edit on well #383 MUST invalidate cursor!
        external = ResearchProject(project.root)
        external.update_job(jobs[383]["id"], expected_state="queued", state="cancelled")
        after_ext = activity_update(wb, project.meta["project_id"], token2)
        assert after_ext["kind"] == "snapshot"
        assert after_ext["snapshot"]["jobs"][383]["state"] == "cancelled"
    finally:
        wb.close()


def test_n15_ci_call_count_and_scaling_guards(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Deterministic CI guards on SHA-256 pass counts, viewer reads, and 5k sparse matching."""
    tif_path = tmp_path / "guard.ome.tif"
    rng = np.random.default_rng(42)
    arr = rng.integers(0, 4096, size=(2, 64, 64), dtype=np.uint16)
    arr[0, 10:25, 10:25] = 3500
    tifffile.imwrite(
        tif_path,
        arr,
        ome=True,
        metadata={
            "axes": "CYX",
            "PhysicalSizeX": 0.5,
            "PhysicalSizeXUnit": "µm",
            "PhysicalSizeY": 0.5,
            "PhysicalSizeYUnit": "µm",
            "Channel": {"Name": ["Nuclei", "Marker"]},
        },
    )
    wb = Workbench(ResearchProject.create(tmp_path / "guard_study", "CI Guards"))
    try:
        src = wb.import_native(str(tif_path))

        # Guard 1 (N-14): single SHA-256 pass on OME-TIFF source(verify=True).
        stable_hashes = 0
        native_hashes = 0
        orig_stable = research_project._sha256_file_stable
        orig_native = native_image._sha256

        def count_stable(*a, **kw):
            nonlocal stable_hashes
            stable_hashes += 1
            return orig_stable(*a, **kw)

        def count_native(*a, **kw):
            nonlocal native_hashes
            native_hashes += 1
            return orig_native(*a, **kw)

        monkeypatch.setattr(research_project, "_sha256_file_stable", count_stable)
        monkeypatch.setattr(native_image, "_sha256", count_native)
        wb.project.source(src["id"], verify=True)
        assert stable_hashes == 0 and native_hashes == 1

        # Guard 2 (N-04): warm population_query performs 0 SHA-256 passes.
        run = wb.run_recipe(
            {
                "source_id": src["id"],
                "selection": {"level": 0, "t": 0, "c": 0, "z": 0},
                "recipe": {
                    "steps": [],
                    "segmentation": {"method": "components", "threshold": 2000, "min_size": 4},
                },
            }
        )
        res = run["result"]
        wb.execute(
            "population_query",
            {"result_id": res["id"], "revision_hash": res["revision_hash"]},
        )
        native_hashes = 0
        wb.execute(
            "population_query",
            {"result_id": res["id"], "revision_hash": res["revision_hash"], "offset": 0},
        )
        assert native_hashes == 0

        # Guard 3 (N-07): hidden channel skips read & LUT edit reuses sampled overview raw plane.
        with NativeImageSession(str(tif_path)) as session:
            reads: list[int] = []
            orig_read = NativeImageSession.read_region

            def count_read(self, sel):
                if self is session:
                    reads.append(sel.c)
                return orig_read(self, sel)

            monkeypatch.setattr(NativeImageSession, "read_region", count_read)
            ch = [
                {
                    "channel": 0,
                    "visible": True,
                    "low": 0.0,
                    "high": 4095.0,
                    "gamma": 1.0,
                    "color": "#ffffff",
                    "opacity": 1.0,
                },
                {
                    "channel": 1,
                    "visible": False,
                    "low": 0.0,
                    "high": 4095.0,
                    "gamma": 1.0,
                    "color": "#00ff00",
                    "opacity": 1.0,
                },
            ]
            viewer_tile(
                session,
                {
                    "source_id": src["id"],
                    "overview": True,
                    "t": 0,
                    "z": 0,
                    "max_edge": 64,
                    "channels": ch,
                },
            )
            assert reads == [0]
            reads.clear()
            ch_lut = [{**ch[0], "gamma": 1.5}, ch[1]]
            viewer_tile(
                session,
                {
                    "source_id": src["id"],
                    "overview": True,
                    "t": 0,
                    "z": 0,
                    "max_edge": 64,
                    "channels": ch_lut,
                },
            )
            assert reads == []

        # Guard 4 (N-03): 5,000 sparse objects match cleanly within 128 MiB budget.
        g = np.zeros((5_000, 2), dtype=np.uint32)
        g[:, 0] = np.arange(1, 5_001, dtype=np.uint32)
        cmp = compare_labels(
            g, g, semantics="instances", iou_thresholds=[0.5], working_bytes=128 * 1024**2
        )
        assert cmp["instances"]["scores"][0]["true_positive"] == 5_000
    finally:
        wb.close()
        assert research_activity.MAX_ACTIVE_JOBS >= 384
