"""Original-grid time series, immutable revisions and bounded radial profile export."""

import csv
import hashlib
import io
import json
import math
import zipfile
from contextlib import closing

import numpy as np
import pytest
import tifffile

from loci_engine import json_export, radial_profile
from loci_engine.agent_actions import _schema_check
from loci_engine.native_image import NativeSourceChangedError
from loci_engine.research_action_registry import REQUESTS
from loci_engine.research_project import ResearchProject
from loci_engine.workbench import Workbench


@pytest.fixture
def scene(tmp_path, request):
    path = tmp_path / "signal.ome.tif"
    movie = np.zeros((4, 2, 19, 24), np.float32)
    y, x = np.indices(movie.shape[-2:])
    for t in range(len(movie)):
        movie[t, 0, 7:10, 5 + t : 8 + t] = 100
        movie[t, 1] = x + 10 * y + t * 100 - 86
    tifffile.imwrite(
        path,
        movie,
        ome=True,
        photometric="minisblack",
        metadata={"axes": "TCYX"}
        if getattr(request, "param", None) == "pixel"
        else {
            "axes": "TCYX",
            "PhysicalSizeX": 0.5,
            "PhysicalSizeY": 1,
            "PhysicalSizeXUnit": "µm",
            "PhysicalSizeYUnit": "µm",
        },
    )
    with closing(Workbench(ResearchProject.create(tmp_path / "study.loci-study", "Radial"))) as w:
        source = w.import_native(str(path))
        frames = []
        for t, seconds in enumerate([2, 2.125, 5, 30]):
            out = w.execute(
                "run_recipe",
                {
                    "source_id": source["id"],
                    "selection": {"t": t, "c": 0, "x": 4, "y": 3, "width": 16, "height": 12},
                    "recipe": {
                        "segmentation": {"method": "components", "threshold": 50},
                        "measurement_channels": [0],
                    },
                },
            )["result"]
            frames.append(
                {"result_id": out["id"], "revision_hash": out["revision_hash"], "time_s": seconds}
            )

        def track(selected=frames, **options):
            r = w.execute(
                "track_results",
                {
                    "frames": selected,
                    "max_gap_frames": 2,
                    "max_distance": 8,
                    "time_declaration": "manual test clock",
                    **options,
                },
            )
            return {
                "result_id": r["result"]["id"],
                "revision_hash": r["result"]["revision_hash"],
                "radial_profile": {
                    "start_frame_id": selected[0]["result_id"],
                    "start_label": 1,
                    "channel": 1,
                    "width": 0.5,
                    "rings": 5,
                    "unit": "um",
                },
            }

        yield w, movie, frames, track, path


def test_half_open_edges_empty_zero_signed_and_partial_are_distinct():
    raw = np.array([[0, 10, 12], [-10, 20, 30]], np.int16)
    rows = radial_profile.annuli(raw, (0, 0), (2, 1), [0, 0.5, 1, 2, 3, 4])
    assert rows == [
        {"count": 1, "mean": 0, "clipped": False},
        {"count": 0, "mean": None, "clipped": True},
        {"count": 1, "mean": 10, "clipped": True},
        {"count": 4, "mean": 13, "clipped": True},
        {"count": 0, "mean": None, "clipped": True},
    ]
    # A complete tiny ring can be empty at a subpixel centre.
    assert radial_profile.annuli(raw, (0.5, 0.5), (2, 1), [0, 0.2])[0] == {
        "count": 0,
        "mean": None,
        "clipped": False,
    }
    values = np.array([[1e20, 1, -1e20]], np.float64)
    assert radial_profile.annuli(values, (0, 1), (1, 1), [0, 2])[0]["mean"] == 1 / 3
    with pytest.raises(ValueError, match="Non-finite"):
        radial_profile.annuli(np.array([[np.nan]]), (0, 0), (1, 1), [0, 1])


@pytest.mark.parametrize("scene", ["pixel"], indirect=True)
def test_raw_pixel_rings_do_not_imply_physical_calibration(scene):
    w, movie, _, track, _ = scene
    request = track()
    with pytest.raises(ValueError, match="saved distance unit"):
        w.execute("tracking_result", request)
    request["radial_profile"].update(unit="pixel", width=1)
    view = w.execute("tracking_result", request)
    assert view["spacing_yx"] == [1, 1]
    assert view["settings"]["unit"] == "pixel"
    for t, frame in enumerate(view["frames"]):
        assert frame["rings"][0] == {
            "count": 1,
            "mean": movie[t, 1, 8, 6 + t],
            "clipped": False,
        }


def test_drift_moves_graph_coordinates_only_and_uses_anisotropic_raw_signal(scene):
    w, movie, frames, track, path = scene
    request = track(registration={"method": "translation", "upsample_factor": 1})
    before = path.read_bytes()
    graph = w.project.result(request["result_id"])["provenance"]["tracking"]
    assert graph["trajectories"][0][-1]["path_length"] == pytest.approx(0)
    view = w.execute("tracking_result", request)
    assert view["spacing_yx"] == [1, 0.5]
    assert view["region"] == {"x": 4, "y": 3, "c": 1, "level": 0, "width": 16, "height": 12, "z": 0}
    assert view["edges"] == [0, 0.5, 1, 1.5, 2, 2.5]
    assert view["frames"][0]["rings"][0]["mean"] == 0
    for t, row in enumerate(view["frames"]):
        assert row["elapsed_s"] == frames[t]["time_s"]
        assert row["centre_yx"] == [5, 2 + t]
        assert row["mask_channel"] == 0
        for i, ring in enumerate(row["rings"]):
            samples = [
                float(movie[t, 1, y, x])
                for y in range(3, 15)
                for x in range(4, 20)
                if i <= math.hypot(x - (6 + t), 2 * (y - 8)) < i + 1
            ]
            assert ring == {
                "count": len(samples),
                "mean": sum(samples) / len(samples),
                "clipped": i + 1 > 2.5 + t,
            }
    assert before == path.read_bytes()
    with closing(Workbench(ResearchProject(w.project.root))) as reopened:
        assert reopened.execute("tracking_result", request) == view


def test_missing_slots_unlinked_acquisitions_and_manual_links(scene):
    w, _, frames, track, _ = scene
    missing = {"frame_id": "withheld", "missing_reason": "=1+1", "time_s": 2.01}
    request = track([frames[0], missing, *frames[1:]])
    graph = w.project.result(request["result_id"])["provenance"]["tracking"]
    changes = [
        {
            "op": "remove",
            **{
                k: v
                for k, v in edge.items()
                if k in {"source_frame_id", "target_frame_id", "source_label", "target_label"}
            },
        }
        for edge in graph["edges"][:2]
    ]
    changes.append(
        {
            "op": "add",
            "source_frame_id": frames[0]["result_id"],
            "target_frame_id": frames[2]["result_id"],
            "source_label": "1",
            "target_label": "1",
            "identity_uncertain": True,
        }
    )
    updated = w.execute(
        "correct_tracks",
        {k: v for k, v in request.items() if k != "radial_profile"} | {"changes": changes},
    )["result"]
    request.update(result_id=updated["id"], revision_hash=updated["revision_hash"])
    w.project.review(updated["id"], updated["revision_hash"], "reviewed")
    view = w.execute("tracking_result", request)
    assert [r["status"] for r in view["frames"]] == [
        "observed",
        "missing",
        "unlinked",
        "observed",
        "observed",
    ]
    _, gap, absent, linked, _ = view["frames"]
    assert gap["elapsed_s"] == 2.01 and gap["t"] is None and gap["missing_reason"] == "=1+1"
    assert absent["t"] == 1 and absent["elapsed_s"] == 2.125
    assert gap["rings"] is absent["rings"] is None
    assert (
        linked["uncertain_link"] and linked["gap_before"] == 2 and linked["association"] == "manual"
    )
    data = radial_profile._csv(view)
    assert b"=1+1" not in data
    rows = list(csv.DictReader(io.StringIO(data.decode())))
    assert rows[0]["raw_mean"] == "0.0" and rows[0]["centre_source_x_px"] == "6.0"
    assert all(r["pixel_count"] == r["raw_mean"] == "" for r in rows[5:15])


def test_invalid_params_ungranted_read_and_stale_scope_fail_closed(scene, monkeypatch):
    w, _, frames, track, _ = scene
    request = track()
    with pytest.raises(ValueError, match="undeclared"):
        _schema_check(request, REQUESTS["tracking_result"])
    for patch in [
        {"rings": True},
        {"rings": 1},
        {"rings": 33},
        {"width": -1},
        {"width": float("nan")},
        {"channel": 2},
        {"unit": "pixel"},
        {"unit": "nm"},
        {"start_label": 0},
        {"start_frame_id": frames[1]["result_id"]},
        {"extra": 0},
    ]:
        with pytest.raises(ValueError):
            w.execute(
                "tracking_result",
                {**request, "radial_profile": {**request["radial_profile"], **patch}},
            )
    with pytest.raises(ValueError, match="exact temporal"):
        w.execute("tracking_result", {**request, "revision_hash": "0" * 64})
    with pytest.raises(ValueError, match="unknown"):
        w.execute("tracking_result", {**request, "table": "tracks"})
    with pytest.raises(ValueError, match="increasing movie"):
        w.execute(
            "tracking_result", track([{**r, "time_s": i} for i, r in enumerate(reversed(frames))])
        )
    monkeypatch.setattr(radial_profile, "MAX_SERIES_PIXELS", 64)
    with pytest.raises(ValueError, match="shorter track"):
        w.execute("tracking_result", request)


def test_reviewed_export_identity_history_and_no_overwrite(scene, tmp_path):
    w, _, _, track, _ = scene
    request = track()
    path = str(tmp_path / "profile.zip")
    view = w.execute("tracking_result", request)
    pinned = {**request, "profile_sha256": view["profile_sha256"]}
    with pytest.raises(ValueError, match="exact radial"):
        radial_profile.export_profile(
            w, {k: v for k, v in pinned.items() if k != "radial_profile"}, path
        )
    with pytest.raises(ValueError, match="Review"):
        radial_profile.export_profile(w, pinned, path)
    w.project.review(request["result_id"], request["revision_hash"], "reviewed")
    with pytest.raises(ValueError, match="changed"):
        radial_profile.export_profile(w, pinned, path)
    assert not (tmp_path / "profile.zip").exists()
    view = w.execute("tracking_result", request)
    pinned["profile_sha256"] = view["profile_sha256"]
    with pytest.raises(ValueError, match="changed"):
        radial_profile.export_profile(
            w, {**pinned, "radial_profile": {**request["radial_profile"], "width": 0.75}}, path
        )
    receipt = radial_profile.export_profile(w, pinned, path)
    data = (tmp_path / "profile.zip").read_bytes()
    assert str(tmp_path).encode() not in data
    assert receipt["sha256"] == hashlib.sha256(data).hexdigest() and receipt["rows"] == 20
    with zipfile.ZipFile(path) as z:
        manifest = json.loads(z.read("manifest.json"))
        assert manifest["profile_sha256"] == view["profile_sha256"]
        for name, sha in manifest["sha256"].items():
            assert hashlib.sha256(z.read(name)).hexdigest() == sha
        assert json.loads(z.read("radial-profile.json")) == view
        provenance = json.loads(z.read("provenance.json"))
        assert provenance["tracking_review"]["current_sha256"] == view["review_sha256"]
        assert provenance["tracking_settings"]["time_declaration"] == "manual test clock"
        assert provenance["association_hypotheses"] == []
        for row in view["frames"]:
            producer = provenance["mask_producers"][row["result_id"]]
            assert producer["arrays"]["labels"] == row["label_sha256"]
            assert producer["kind"] == "segmentation" and len(producer["recipe_sha256"]) == 64
    with pytest.raises(ValueError, match="exists"):
        radial_profile.export_profile(w, pinned, path)
    assert data == (tmp_path / "profile.zip").read_bytes()


def test_changed_movie_during_publication_leaves_no_export(scene, tmp_path, monkeypatch):
    w, _, _, track, file = scene
    request = track()
    w.project.review(request["result_id"], request["revision_hash"], "reviewed")
    view = w.execute("tracking_result", request)
    publish = json_export.publish_bytes

    def changed(*args, **kwargs):
        file.write_bytes(file.read_bytes() + b"changed")
        return publish(*args, **kwargs)

    monkeypatch.setattr(json_export, "publish_bytes", changed)
    with pytest.raises(ValueError):
        radial_profile.export_profile(
            w, {**request, "profile_sha256": view["profile_sha256"]}, str(tmp_path / "drift.zip")
        )
    assert not (tmp_path / "drift.zip").exists()
    assert not list(tmp_path.glob(".loci-json-*"))
    with pytest.raises(NativeSourceChangedError, match="changed"):
        w.execute("tracking_result", request)


def test_replaced_mask_is_not_resampled(scene):
    w, _, frames, track, _ = scene
    request = track()
    artifact = w.project.result(frames[-1]["result_id"])["arrays"]["labels"]
    path = w.project._array_artifact_path(artifact)
    data = bytearray(path.read_bytes())
    data[-4] ^= 1
    path.write_bytes(data)
    with pytest.raises(ValueError, match="hash|integrity|verification"):
        w.execute("tracking_result", request)


def test_matching_grid_on_a_second_movie_is_not_authority_to_mix_sources(scene, tmp_path):
    w, _, frames, track, path = scene
    second = tmp_path / "second.ome.tif"
    second.write_bytes(path.read_bytes() + b"second")
    source = w.import_native(str(second))
    original = w.project.result(frames[1]["result_id"])["provenance"]
    other = w.execute(
        "run_recipe",
        {
            "source_id": source["id"],
            "selection": original["selection"],
            "recipe": original["recipe"],
        },
    )["result"]
    request = track(
        [
            frames[0],
            {
                "result_id": other["id"],
                "revision_hash": other["revision_hash"],
                "time_s": 22,
            },
        ]
    )
    with pytest.raises(ValueError, match="single movie"):
        w.execute("tracking_result", request)


def test_native_rpc_reopens_the_bound_study_and_publishes_only_to_the_picked_path(
    scene, tmp_path, monkeypatch
):
    from loci_engine import research_rpc

    w, _, _, track, _ = scene
    request = track()
    w.project.review(request["result_id"], request["revision_hash"], "reviewed")
    project = str(w.project.root)
    monkeypatch.setattr(research_rpc, "_ACTIVE", None)
    monkeypatch.setattr(research_rpc, "_ACTIVE_READONLY", False)
    try:
        view = research_rpc.dispatch_research(
            "research_execute",
            {"project": project, "operation": "tracking_result", "request": request},
        )
        path = tmp_path / "chosen.zip"
        pinned = {**request, "profile_sha256": view["profile_sha256"]}
        params = {"project": project, "destination": str(path), "request": pinned}
        with pytest.raises(ValueError, match="unknown"):
            research_rpc.dispatch_research(
                "research_radial_profile_export",
                {
                    **params,
                    "request": {**pinned, "destination": str(tmp_path / "unpicked.zip")},
                },
            )
        assert not list(tmp_path.glob("*.zip"))
        receipt = research_rpc.dispatch_research("research_radial_profile_export", params)
        assert receipt == {
            "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
            "rows": 20,
            "profile_sha256": view["profile_sha256"],
        }
        with zipfile.ZipFile(path) as archive:
            assert json.loads(archive.read("radial-profile.json")) == view
    finally:
        if research_rpc._ACTIVE is not None:
            research_rpc._ACTIVE.close()
