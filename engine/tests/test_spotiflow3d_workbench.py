"""Stack workflow contracts independent of optional checkpoints and Torch."""

import csv
import io
from copy import deepcopy
from zipfile import ZipFile

import numpy as np
import pytest
import tifffile

from loci_engine import research_jobs as jobs
from loci_engine import research_spot_comparison as comparison
from loci_engine import research_stack_spots as spots
from loci_engine import spotiflow3d as sf
from loci_engine import spotiflow3d_workbench as stack
from loci_engine.research_export import export_research_result
from loci_engine.research_project import ResearchProject
from loci_engine.research_rpc import dispatch_research
from loci_engine.research_spot_counts import export_counts
from loci_engine.workbench import Workbench

SYNTH, FISH = sf.MODELS


@pytest.fixture
def field(tmp_path, monkeypatch):
    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path / "models"))
    volume = np.zeros((9, 64, 67), dtype=np.uint16)
    volume[4, 15, 26] = 2345
    missing = tmp_path / "field.ome.tif"
    tifffile.imwrite(
        missing,
        volume,
        ome=True,
        photometric="minisblack",
        metadata=dict(axes="ZYX", PhysicalSizeZ=0.3, PhysicalSizeY=0.1, PhysicalSizeX=0.1),
    )
    w = Workbench(ResearchProject.create(tmp_path / "stack.loci-study", "3D spots"))
    src = w.import_native(str(missing))
    args = dict(
        source_id=src["id"],
        source_sha256=src["sha256"],
        series=0,
        model_id=SYNTH,
        working_bytes=512 * 1024**2,
        selection=dict(t=0, c=0, level=0, z=2, z_stop=8, y=5, x=6, height=36, width=41),
    )

    def predict(model_id, checkpoint, raw, *, cancel_check):
        assert checkpoint == model_id.encode()
        assert raw.shape == (6, 36, 41) and raw[2, 10, 20] == 2345
        cancel_check()
        z = 1.5 if model_id == SYNTH else 2.25
        return [sf._point(raw, [z, 10.25, 19.75], 0.88, 1)]

    for key, checkpoint in stack.CHECKPOINTS.items():
        monkeypatch.setattr(checkpoint, "read", lambda *, cancel_check, key=key: key.encode())
    monkeypatch.setattr(sf, "predict", predict)
    yield w, args
    w.close()


def run(w, request):
    job = jobs.submit_job(w, request, "manual-" + request["model_id"], stack.OP)
    reply = jobs.run_job(w, job["id"])
    assert reply["job"]["state"] == "succeeded"
    result = reply["result"]
    assert result["spotiflow3d"]["model_id"] == request["model_id"]
    assert result["method_label"] == sf.MODELS[request["model_id"]].name
    return {"result_id": result["id"], "revision_hash": result["revision_hash"]}


def test_status_and_install_only_accept_pins(tmp_path, monkeypatch):
    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path / "models"))
    for key, spec in sf.MODELS.items():
        query = {"model_id": key}
        result = dispatch_research("research_spotiflow3d_status", query)
        assert result["sha256"] == spec.sha256 and result["size_bytes"] == spec.bytes
        assert not result["ready"] and not result["model_ready"]
        assert not (tmp_path / "models").exists()
        with pytest.raises(ValueError):
            dispatch_research("research_spotiflow3d_status", query | {"path": "other"})
    path = tmp_path / "fake.zip"
    path.write_bytes(b"fake")
    with pytest.raises(ValueError, match="verify"):
        dispatch_research(
            "research_spotiflow3d_install", {"model_id": SYNTH, "checkpoint_path": str(path)}
        )
    with pytest.raises(ValueError):
        stack.install("spotiflow-general", str(path))
    assert not stack.status(SYNTH)["ready"]


def test_native_job_reopen_compare_and_export(field, tmp_path, monkeypatch):
    w, args = field
    a, b = run(w, args), run(w, args | {"model_id": FISH})
    monkeypatch.setattr(
        sf, "predict", lambda *a, **kw: pytest.fail("offline read invoked inference")
    )
    w.close()
    w = Workbench(ResearchProject(tmp_path / "stack.loci-study"))
    try:
        record = w.project.result(a["result_id"])
        p = record["provenance"]
        assert p["puncta"]["registration"]["spacing_zyx_um"] == pytest.approx([0.3, 0.1, 0.1])
        assert p["puncta"]["shape_zyx"] == [6, 36, 41]
        assert p["puncta"]["response_threshold"] == 0.3
        assert p["spotiflow_detections"][0]["z"] == 1.5
        (row,) = p["measurements"]
        assert (row["z"], row["y"], row["x"]) == (3.5, 15.25, 25.75)
        assert (row["z_index"], row["y_px"], row["x_px"], row["raw"]) == (4, 15, 26, 2345)
        assert row["world_xyz"] == pytest.approx([2.575, 1.525, 1.05])
        assert p["runtime"]["backend"] == "torch-cpu" and p["runtime"]["resolved_device"] == "cpu"
        req = dict(a=a, b=b, unit="um", radius=0)
        # Both read the same voxel, but the two centers are 0.75 Z steps apart.
        assert [r["state"] for r in w.execute("stack_spots_compare", req)["rows"]] == [
            "only_a",
            "only_b",
        ]
        req["radius"] = 0.225
        for key in (a, b):
            w.project.review(key["result_id"], key["revision_hash"], "reviewed")
        view = w.execute("stack_spots_compare", req)
        assert view["rows"] == [dict(a=1, b=1, state="near", candidates=1, distance=0.225)]
        dest = tmp_path / "pair.zip"
        comparison.export_comparison(
            w, req | {"comparison_sha256": view["comparison_sha256"]}, str(dest)
        )
        with ZipFile(dest) as archive:
            (match,) = csv.DictReader(io.StringIO(archive.read("spots.csv").decode()))
            assert match["a_z"] == "3.5" and match["b_z"] == "4.25"
            assert match["a_z_index"] == match["b_z_index"] == "4"
        export_research_result(w.project, a["result_id"], a["revision_hash"], tmp_path / "export")
        with (tmp_path / "export/puncta-peaks.csv").open() as stream:
            (exported,) = csv.DictReader(stream)
            assert exported["x"] == "25.75" and exported["x_px"] == "26"
        labels = np.zeros((6, 36, 41), np.uint32)
        labels[2, 10, 20] = 7
        mask = w.project.save_result(
            source_id=args["source_id"],
            kind="segmentation",
            arrays={"image": np.zeros_like(labels, dtype=np.float32), "labels": labels},
            provenance={k: p[k] for k in ("selection", "geometry", "channel_metadata")}
            | {"measurements": [{"label": 7}]},
        )
        w.project.review(mask["id"], mask["revision_hash"], "reviewed")
        inputs = dict(
            spots=a,
            mode="volume",
            labels={"result_id": mask["id"], "revision_hash": mask["revision_hash"]},
        )
        counted = w.execute("stack_spots_count", inputs)
        assert counted["assignments"] == [7]
        assert "nearest native voxel" in counted["rule"]
        target = tmp_path / "count.zip"
        export_counts(w, inputs | {"counts_sha256": counted["counts_sha256"]}, str(target))
        with ZipFile(target) as archive:
            (peak,) = csv.DictReader(io.StringIO(archive.read("peaks.csv").decode()))
            assert peak["object_id"] == "7" and peak["z"] == "3.5" and peak["z_index"] == "4"
            assert peak["probability"] == "0.88" and peak["raw"] == "2345"
    finally:
        w.close()


def test_invalid_task_scope_and_cancellation(field, monkeypatch):
    w, args = field
    for change in (
        {"model_id": "spotiflow-general"},
        {"series": True},
        {"source_sha256": "d" * 64},
        {"working_bytes": 128},
        {"threshold": 0.2},
        {"checkpoint_path": "/untrusted"},
        *(
            {"selection": args["selection"] | patch}
            for patch in (
                {"level": 1},
                {"z_stop": 10},
                {"width": 31},
                {"height": 257},
                {"c": 1},
                {"t": -1},
                {"z_stop": 3},
            )
        ),
    ):
        with pytest.raises(ValueError):
            jobs.submit_job(w, args | change, "invalid", stack.OP)
    with pytest.raises(PermissionError):
        jobs.submit_job(w, args, "agent", stack.OP, owner={"session_id": "x"})
    with pytest.raises(ValueError):
        w.execute(stack.OP, args)
    queued = jobs.submit_job(w, args, "cancel", stack.OP)

    def cancel(*_, cancel_check):
        jobs.cancel_job(w.project, queued["id"])
        cancel_check()
        return []

    monkeypatch.setattr(sf, "predict", cancel)
    with pytest.raises(InterruptedError):
        jobs.run_job(w, queued["id"])
    job = w.project.job(queued["id"])
    assert job["state"] == "cancelled" and job["result_ids"] == [] and not w.snapshot()["results"]
    queued = jobs.submit_job(w, args, "cancel-rpc", stack.OP)
    reply = dispatch_research(
        "research_run", {"project": str(w.project.root), "job_id": queued["id"]}
    )
    assert set(reply) == {"job"} and reply["job"]["state"] == "cancelled"
    assert reply["job"]["cancel_requested"] and not reply["job"]["result_ids"]
    assert not w.snapshot()["results"]


def test_record_rejects_relabelled_detectors_and_replays_nearest_voxels(field):
    w, args = field
    key = run(w, args)
    record = w.project.result(key["result_id"])
    raw = w.project.load_array(record["arrays"]["image"])
    for path, value in [
        (("runtime", "torch"), "0.0"),
        (("puncta", "model_id"), FISH),
        (("puncta", "response_threshold"), 0.5),
        (("puncta", "schema"), "loci.stack-spots/v1"),
        (("puncta", "registration", "best_sha256"), "0" * 64),
        (("puncta", "registration", "spacing_zyx_um"), [1, 1, 1]),
        (("measurements", 0, "z"), 4.0),
        (("spotiflow_detections", 0, "x"), 19.76),
    ]:
        changed = deepcopy(record)
        root = changed["provenance"]
        for part in path[:-1]:
            root = root[part]
        root[path[-1]] = value
        with pytest.raises(ValueError):
            spots.validate_arrays(changed, {"image": raw})
    damaged = raw.copy()
    damaged[0, 0, 0] += 1
    with pytest.raises(ValueError, match="raw stack"):
        spots.validate_arrays(record, {"image": damaged})
    p = record["provenance"]
    p["measurements"][0]["x"] += 0.1
    # Even a recomputed receipt cannot move a row away from its local prediction.
    p["puncta"] = stack._method(
        sf.MODELS[SYNTH],
        p["selection"],
        stack.Geometry(**p["geometry"]),
        args["source_id"],
        args["source_sha256"],
        p,
        stack._pixels(raw),
    )
    with pytest.raises(ValueError, match="original detections"):
        spots.validate_arrays(record, {"image": raw})


def test_comparison_inclusive_decimal_radius_at_fractional_offset():
    def row(x):
        return dict(z_index=3, y_px=5, x_px=10000, z=3.0, y=5.0, x=x)

    a, b = [row(10000.1)], [row(10000.2)]
    (pair,) = comparison._pairs(a, b, [0.25, 0.1, 0.1], 0.01)
    assert pair["state"] == "near" and pair["distance"] == 0.01
    unmatched = comparison._pairs(a, b, [0.25, 0.1, 0.1], 0.009999999999999998)
    assert [r["state"] for r in unmatched] == ["only_a", "only_b"]


def test_comparing_integer_log_to_spotiflow_preserves_subpixel_separation(field):
    from loci_engine.research_quantification import execute_quantification

    w, args = field
    a = run(w, args)
    log = dict(
        source_id=args["source_id"],
        selection=args["selection"],
        output="centers",
        sigma=0.15,
        raw_threshold=0,
        minimum_distance=0,
        aperture_radius=0.15,
        exclude_border=False,
        working_bytes=args["working_bytes"],
    )
    preview = execute_quantification(w, "puncta_preview", log)
    saved = execute_quantification(
        w,
        "puncta_run",
        log
        | dict(
            control="Single bright voxel",
            response_threshold=0,
            expected_preview_sha256=preview["preview_sha256"],
        ),
    )["result"]
    b = {"result_id": saved["id"], "revision_hash": saved["revision_hash"]}
    view = w.execute("stack_spots_compare", dict(a=a, b=b, unit="um", radius=0.2))
    assert "model_id" not in view["b"]["settings"]
    (row,) = view["rows"]
    assert row["state"] == "near" and row["distance"] == pytest.approx(
        np.linalg.norm([0.15, 0.025, 0.025])
    )
