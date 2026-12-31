"""Particle motion on saved masks, both lag definitions and reviewed ZIP publication."""

import csv
import hashlib
import io
import json
import math
import zipfile
from contextlib import closing

import numpy as np
import pytest
from test_radial_profile import scene as scene

from loci_engine import json_export, particle_motion, research_rpc
from loci_engine.agent_actions import _schema_check
from loci_engine.research_action_registry import REQUESTS
from loci_engine.research_project import ResearchProject
from loci_engine.workbench import Workbench


def motion(track_request, lag_by="seconds", unit="um"):
    radial = track_request["radial_profile"]
    return {
        "result_id": track_request["result_id"],
        "revision_hash": track_request["revision_hash"],
        "particle_motion": {
            "start_frame_id": radial["start_frame_id"],
            "start_label": radial["start_label"],
            "lag_by": lag_by,
            "unit": unit,
        },
    }


def test_all_pairs_use_actual_lags_and_preserve_seconds_across_reopen(scene):
    w, _, frames, track, movie = scene
    before = movie.read_bytes()
    saved = track()
    request = motion(saved)
    view = w.execute("tracking_result", request)
    assert view["spacing_yx"] == [1, 0.5] and view["msd_unit"] == "um^2"
    assert view["time_declaration"] == "manual test clock"
    assert view["frames"][0]["step"] is None
    assert view["frames"][0]["from_start"] == 0
    for i, row in enumerate(view["frames"][1:], 1):
        assert row["elapsed_s"] == frames[i]["time_s"]
        assert row["from_start"] == 0.5 * i
        assert row["step"] == {
            "from_frame": i,
            "dx": 0.5,
            "dy": 0,
            "distance": 0.5,
            "skipped_t": 0,
            "dt_s": frames[i]["time_s"] - frames[i - 1]["time_s"],
        }
    assert [(r["lag"], r["msd"], r["pairs"]) for r in view["lags"]] == [
        (0.125, 0.25, 1),
        (2.875, 0.25, 1),
        (3, 1, 1),
        (25, 0.25, 1),
        (27.875, 1, 1),
        (28, 2.25, 1),
    ]
    schedule = w.execute("tracking_result", motion(saved, "schedule"))
    assert [(r["min_s"], r["max_s"], r["msd"], r["pairs"]) for r in schedule["lags"]] == [
        (0.125, 25, 0.25, 3),
        (3, 27.875, 1, 2),
        (28, 28, 2.25, 1),
    ]
    assert view["motion_sha256"] != schedule["motion_sha256"]
    with closing(Workbench(ResearchProject(w.project.root))) as reopened:
        assert reopened.execute("tracking_result", request) == view
    assert movie.read_bytes() == before


@pytest.mark.parametrize("scene", ["pixel"], indirect=True)
def test_uncalibrated_movie_retains_pixel_units_and_roundoff_only_groups(scene):
    w, _, frames, track, _ = scene
    saved = track([{**row, "time_s": s} for row, s in zip(frames, [0, 0.1, 0.2, 0.3], strict=True)])
    with pytest.raises(ValueError, match="saved distance unit"):
        w.execute("tracking_result", motion(saved))
    view = w.execute("tracking_result", motion(saved, unit="pixel"))
    assert view["msd_unit"] == "pixel^2"
    assert [(row["pairs"], row["msd"]) for row in view["lags"]] == [(3, 1), (2, 4), (1, 9)]
    assert view["lags"][0]["min_s"] == 0.3 - 0.2
    assert view["lags"][0]["max_s"] == 0.1


def test_saved_translation_cancels_motion_without_moving_the_raw_centres(scene):
    w, _, _, track, _ = scene
    request = motion(track(registration={"method": "translation", "upsample_factor": 1}))
    view = w.execute("tracking_result", request)
    assert view["registration"] == "translation"
    assert [r["centre_yx"] for r in view["frames"]] == [[5, 2 + i] for i in range(4)]
    assert [r["shift_yx"] for r in view["frames"]] == [[0, -i] for i in range(4)]
    assert all(r["msd"] == 0 for r in view["lags"])
    assert view["frames"][1]["step"]["distance"] == 0
    assert view["frames"][-1]["from_start"] == 0


def test_missing_unlinked_and_uncertain_intervals_survive_export(scene, tmp_path):
    w, _, frames, track, _ = scene
    missing = {"frame_id": "absent", "time_s": 2.01, "missing_reason": "=1+1"}
    request = motion(track([frames[0], missing, *frames[1:]]), "schedule")
    graph = w.project.result(request["result_id"])["provenance"]["tracking"]
    changes = [
        {
            "op": "remove",
            **{
                key: edge[key]
                for key in ("source_frame_id", "source_label", "target_frame_id", "target_label")
            },
        }
        for edge in graph["edges"][:2]
    ]
    changes.append(
        {
            "op": "add",
            "source_frame_id": frames[0]["result_id"],
            "source_label": "1",
            "target_frame_id": frames[2]["result_id"],
            "target_label": "1",
            "identity_uncertain": True,
        }
    )
    edited = w.execute(
        "correct_tracks",
        {k: v for k, v in request.items() if k != "particle_motion"} | {"changes": changes},
    )["result"]
    request.update(result_id=edited["id"], revision_hash=edited["revision_hash"])
    w.project.review(edited["id"], edited["revision_hash"], "reviewed")
    view = w.execute("tracking_result", request)
    assert [r["status"] for r in view["frames"]] == [
        "observed",
        "missing",
        "unlinked",
        "observed",
        "observed",
    ]
    assert [
        (r["lag"], r["gap_pairs"], r["uncertain_pairs"], r["skipped_t_pairs"]) for r in view["lags"]
    ] == [
        (1, 0, 0, 0),
        (3, 1, 1, 1),
        (4, 1, 1, 1),
    ]
    assert view["frames"][3]["step"]["dt_s"] == 3
    assert view["frames"][3]["step"]["from_frame"] == 1
    path = tmp_path / "motion.zip"
    particle_motion.export_motion(w, {**request, "motion_sha256": view["motion_sha256"]}, str(path))
    with zipfile.ZipFile(path) as z:
        assert b"=1+1" not in z.read("displacements.csv")
        rows = list(csv.DictReader(io.StringIO(z.read("displacements.csv").decode())))
        assert all(r["motion_sha256"] == view["motion_sha256"] for r in rows)
        assert rows[0]["step_distance"] == "" and float(rows[0]["distance_from_start"]) == 0
        assert all(
            r["step_distance"] == r["label"] == r["distance_from_start"] == "" for r in rows[1:3]
        )
        assert rows[1]["source_t"] == "" and rows[2]["source_t"] == "1"
        assert rows[3]["gap_before"] == "2" and rows[3]["skipped_t"] == "1"
        assert rows[3]["association"] == "manual" and rows[3]["uncertain_link"] == "True"
        provenance = json.loads(z.read("provenance.json"))
        assert provenance["tracking_correction"]["changes"]
        assert provenance["frames"][1]["missing_reason"] == "=1+1"


def test_unequal_axes_overlapping_pairs_and_anchored_time_groups():
    times = [0, 1, 2 + 8e-13, 3 + 2.4e-12]
    rows = [
        {"elapsed_s": s, "t": i, "frame": 10 + i, "uncertain_link": i == 1}
        for i, s in enumerate(times)
    ]
    xy = np.array([[0, 0], [0, 3], [-2, 3], [1, 1]], dtype=float)
    lags = particle_motion._lags(rows, xy, [0.5, 2], "seconds")
    assert [r["pairs"] for r in lags] == [2, 1, 2, 1]
    assert lags[0]["msd"] == (36 + 1) / 2
    assert lags[1]["msd"] == 18.25
    assert sum(r["uncertain_pairs"] for r in lags) == 3
    assert sum(r["gap_pairs"] for r in lags) == 0
    for invalid in [float("nan"), float("inf"), 0, -1]:
        rows[1]["elapsed_s"] = invalid
        with pytest.raises(ValueError, match="increasing"):
            particle_motion._lags(rows, xy, [1, 1], "seconds")


def test_limit_handles_all_1000_positions_and_declines_truncation_on_irregular_clock():
    rows = [{"elapsed_s": i, "t": i, "frame": i + 1, "uncertain_link": False} for i in range(1000)]
    xy = np.stack((np.arange(1000), np.zeros(1000)), axis=1)
    lags = particle_motion._lags(rows, xy, [1, 1], "seconds")
    assert len(lags) == 999 and sum(r["pairs"] for r in lags) == 499500
    assert all(r["pairs"] == 1000 - r["lag"] and r["msd"] == r["lag"] ** 2 for r in lags)
    irregular = [{**r, "elapsed_s": i + i**2 / 100000} for i, r in enumerate(rows[:100])]
    with pytest.raises(ValueError, match="scheduled frames"):
        particle_motion._lags(irregular, xy[:100], [1, 1], "seconds")
    assert len(particle_motion._lags(irregular, xy[:100], [1, 1], "schedule")) == 99


def test_unknown_time_bad_request_changed_scope_and_stale_arrays_fail_closed(scene):
    w, _, frames, track, _ = scene
    for bad in [None, True, float("nan"), frames[0]["time_s"]]:
        with pytest.raises(ValueError):
            track([frames[0], {**frames[1], "time_s": bad}])
    request = motion(track())
    with pytest.raises(ValueError, match="undeclared"):
        _schema_check(request, REQUESTS["tracking_result"])
    for patch in [
        {"start_label": True},
        {"start_frame_id": frames[1]["result_id"]},
        {"lag_by": "auto"},
        {"fps": 100},
        {"unit": "pixel"},
    ]:
        with pytest.raises(ValueError):
            w.execute(
                "tracking_result",
                {**request, "particle_motion": {**request["particle_motion"], **patch}},
            )
    with pytest.raises(ValueError, match="exact temporal"):
        w.execute("tracking_result", {**request, "revision_hash": "0" * 64})
    with pytest.raises(ValueError, match="unknown"):
        w.execute("tracking_result", {**request, "radial_profile": {}})
    artifact = w.project.result(frames[-1]["result_id"])["arrays"]["labels"]
    path = w.project._array_artifact_path(artifact)
    data = bytearray(path.read_bytes())
    data[-4] ^= 1
    path.write_bytes(data)
    with pytest.raises(ValueError, match="hash|integrity|verification"):
        w.execute("tracking_result", request)


def test_review_and_settings_are_pinned_and_rpc_reopens_for_atomic_export(
    scene, tmp_path, monkeypatch
):
    w, _, _, track, movie = scene
    request = motion(track())
    view = w.execute("tracking_result", request)
    path = tmp_path / "picked.zip"
    pinned = {**request, "motion_sha256": view["motion_sha256"]}
    with pytest.raises(ValueError, match="Review"):
        particle_motion.export_motion(w, pinned, str(path))
    w.project.review(request["result_id"], request["revision_hash"], "reviewed")
    with pytest.raises(ValueError, match="changed"):
        particle_motion.export_motion(w, pinned, str(path))
    view = w.execute("tracking_result", request)
    pinned.update(motion_sha256=view["motion_sha256"])
    altered = {**pinned, "particle_motion": {**pinned["particle_motion"], "lag_by": "schedule"}}
    with pytest.raises(ValueError, match="changed"):
        particle_motion.export_motion(w, altered, str(path))
    assert not path.exists()
    monkeypatch.setattr(research_rpc, "_ACTIVE", None)
    monkeypatch.setattr(research_rpc, "_ACTIVE_READONLY", False)
    try:
        params = {"project": str(w.project.root), "request": pinned, "destination": str(path)}
        receipt = research_rpc.dispatch_research("research_particle_motion_export", params)
        assert receipt["sha256"] == hashlib.sha256(path.read_bytes()).hexdigest()
        assert receipt["motion_sha256"] == view["motion_sha256"]
        assert receipt["frames"] == 4 and receipt["lags"] == 6
        assert str(tmp_path).encode() not in path.read_bytes()
        with zipfile.ZipFile(path) as z:
            assert json.loads(z.read("particle-motion.json")) == view
            for name, sha in json.loads(z.read("manifest.json"))["sha256"].items():
                assert hashlib.sha256(z.read(name)).hexdigest() == sha
            assert (
                json.loads(z.read("provenance.json"))["tracking_review"]["current_sha256"]
                == view["review_sha256"]
            )
            lags = list(csv.DictReader(io.StringIO(z.read("msd.csv").decode())))
            assert all(r["motion_sha256"] == view["motion_sha256"] for r in lags)
            assert len(lags) == 6 and lags[-1]["msd_unit"] == "um^2"
            assert math.isclose(float(lags[-1]["msd"]), 2.25)
        with pytest.raises(ValueError, match="exists"):
            research_rpc.dispatch_research("research_particle_motion_export", params)
    finally:
        if research_rpc._ACTIVE is not None:
            research_rpc._ACTIVE.close()
    original = json_export.publish_bytes

    def drift(*args, **kwargs):
        movie.write_bytes(movie.read_bytes() + b"changed")
        return original(*args, **kwargs)

    monkeypatch.setattr(json_export, "publish_bytes", drift)
    target = tmp_path / "changed.zip"
    with pytest.raises(ValueError):
        particle_motion.export_motion(w, pinned, str(target))
    assert not target.exists() and not list(tmp_path.glob(".loci-json-*"))
