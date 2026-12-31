import ast
import copy
import hashlib
import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path

import numpy as np
import pytest
import tifffile

from loci_engine import spotiflow
from loci_engine import spotiflow_inference as backend
from loci_engine.research_action_registry import ACTION_NAMES, PREVIEW_ACTIONS
from loci_engine.research_interchange import export_project, import_project
from loci_engine.research_jobs import cancel_job, run_job, submit_job
from loci_engine.research_project import ResearchProject, canonical_json, parse_json
from loci_engine.research_rpc import dispatch_research
from loci_engine.research_task_preview import PREFIX, get_preview
from loci_engine.resource_limits import process_alive
from loci_engine.workbench import Workbench


@pytest.fixture
def scene(tmp_path):
    pixels = np.arange(64 * 80, dtype=np.uint16).reshape(64, 80)
    path = tmp_path / "native.tif"
    tifffile.imwrite(path, pixels, photometric="minisblack")
    project = ResearchProject.create(tmp_path / "study", "Native detections")
    w = Workbench(project)
    source = w.import_native(str(path))
    binding = dict(
        source_id=source["id"],
        source_sha256=source["sha256"],
        series=0,
        t=0,
        c=0,
        z=0,
        width=80,
        height=64,
    )
    yield w, binding, path, pixels
    w.close()


@pytest.fixture
def worker(monkeypatch, tmp_path):
    # Keep production input snapshot, serialization, numerical validation, scratch
    # cleanup, source registration, jobs and adoption. Only replace optional assets and inference.
    monkeypatch.setattr(backend, "_registered", lambda: tmp_path)
    monkeypatch.setattr(
        backend,
        "validate_runtime",
        lambda *_: (Path(sys.executable), tmp_path, backend.BASE_SHA256),
    )
    monkeypatch.setattr(backend, "_archive", lambda *_: b"")
    monkeypatch.setattr(backend, "_materialize", lambda *_: None)
    return tmp_path


def install_fixture_prediction(monkeypatch, pixels, *, count=1):
    raw_point = np.array([[3.25, 7.625, 267.625, 0.7132]], dtype="<f8")
    official = backend.CSV_HEADER + b"3.25,7.625,267.62,0.713\n" * count

    def predict(_, __, work, check, model):
        spec = json.loads((work / "input.json").read_text())
        assert spec["model"] == model.identity() | {"prob_thresh": model.probability}
        assert tuple(spec["shape"]) == pixels.shape
        assert np.array_equal(np.fromfile(work / "plane.raw", dtype=spec["dtype"]), pixels.ravel())
        check()
        np.repeat(raw_point, count, axis=0).tofile(work / "points.raw")
        (work / "points.csv").write_bytes(official)

    monkeypatch.setattr(backend, "_execute", predict)
    return official


@pytest.mark.parametrize(
    "model_id,name,threshold",
    [
        (None, "fluo_live", 0.5),
        ("spotiflow-fluo-live", "fluo_live", 0.5),
        ("spotiflow-general", "general", 0.49999999999999994),
        ("spotiflow-hybiss", "hybiss", 0.5319999999999999),
        ("spotiflow-synth-complex", "synth_complex", 0.5239999999999999),
    ],
)
def test_preview_adopt_point_page_portable_and_source_drift(
    scene, worker, monkeypatch, tmp_path, model_id, name, threshold
):
    w, b, path, pixels = scene
    selected = {"model_id": model_id} if model_id else {}
    csv = install_fixture_prediction(monkeypatch, pixels, count=1002)
    project = str(w.project.root)
    submit = dispatch_research(
        "research_submit",
        dict(
            project=project,
            operation="spotiflow_preview",
            request_key="exact-native-spotiflow",
            request=b | selected,
        ),
    )
    out = dispatch_research("research_run", {"project": project, "job_id": submit["id"]})
    assert out["job"]["state"] == "succeeded" and out["adopted"] is False
    receipt = out["native_receipt"]
    assert receipt["model_id"] == (model_id or "spotiflow-fluo-live")
    assert receipt["model_version"] == f"{name} 0.6.0 best"
    assert receipt["parameters"]["prob_thresh"] == threshold
    if model_id is None:
        assert receipt["archive_sha256"] == backend.ARCHIVE_SHA256
        assert receipt["model_version"] == backend.MODEL_VERSION
        assert receipt["model_files_sha256"] == {
            key: digest for key, (_, digest) in backend.MODEL_FILES.items()
        }
    assert out["binding"] == b and out["point_count"] == 1002 and len(out["rows"]) == 1000
    assert out["rows"][0] == {
        "y": 3.25,
        "x": 7.625,
        "intensity": 267.62,
        "probability": 0.713,
        "point_id": 1,
    }
    assert "_native_csv" not in out and "native_csv" not in out
    assert spotiflow.list_tables(w, b) == {"tables": []}
    cache = get_preview(w.project, submit["id"])["preview"]
    assert "native_csv" not in cache and cache["output"] == {
        k: v for k, v in out.items() if k != "job"
    }
    req = dict(
        project=project,
        binding=b,
        preview_id=out["preview_id"],
        preview_sha256=out["preview_sha256"],
        **selected,
    )
    wrong = "spotiflow-general" if name == "fluo_live" else "spotiflow-fluo-live"
    with pytest.raises(ValueError, match="exact Spotiflow preview"):
        dispatch_research("research_spotiflow_adopt", req | {"model_id": wrong})
    if name != "fluo_live":
        with pytest.raises(ValueError, match="exact Spotiflow preview"):
            dispatch_research(
                "research_spotiflow_adopt", {k: v for k, v in req.items() if k != "model_id"}
            )
    with pytest.raises(ValueError):
        dispatch_research("research_spotiflow_adopt", req | {"binding": b | {"model_id": wrong}})
    assert spotiflow.list_tables(w, b) == {"tables": []}
    with pytest.raises(ValueError, match="exact Spotiflow preview"):
        dispatch_research("research_spotiflow_adopt", req | {"preview_sha256": "a" * 64})
    table = dispatch_research("research_spotiflow_adopt", req)
    assert dispatch_research("research_spotiflow_adopt", req) == table
    assert table["native_receipt"] == out["native_receipt"]
    assert table["model"] == receipt["model_version"]
    assert table["file_sha256"] == hashlib.sha256(csv).hexdigest()
    assert (
        table["native_receipt"]["input_plane_sha256"]
        == hashlib.sha256(pixels.tobytes()).hexdigest()
    )
    data = w.project.documents(spotiflow.KIND, document_id=table["id"])[0]["data"]
    assert data["schema"] == spotiflow.NATIVE_SCHEMA
    assert data["csv"].encode() == csv
    assert spotiflow.points(w, b, table["id"], 1001, 1)["rows"][0]["raw_value"] == pixels[3, 8]
    archive = tmp_path / "portable.zip"
    export_project(w.project, archive)
    restored = import_project(archive, tmp_path / "restored")
    restored.relink(b["source_id"], path)
    reopened = Workbench(restored)
    try:
        assert spotiflow.list_tables(reopened, b)["tables"] == [table]
        assert spotiflow.points(reopened, b, table["id"], 999, 3)["rows"][-1]["point_id"] == 1002
    finally:
        reopened.close()
    path.write_bytes(path.read_bytes() + b"changed")
    with pytest.raises(ValueError, match="changed"):
        dispatch_research("research_spotiflow_adopt", req)


def test_real_group_cancel_reaps_worker_and_drops_private_plane(scene, worker, monkeypatch):
    w, b, _, _ = scene
    scratch = worker / "scratch"
    scratch.mkdir()
    monkeypatch.setattr(backend.tempfile, "tempdir", str(scratch))
    monkeypatch.setattr(
        backend,
        "CPU_PROGRAM",
        "import os,sys,time; from pathlib import Path; "
        "Path(sys.argv[2], 'started').write_text(str(os.getpid())); time.sleep(60)",
    )
    job = submit_job(w, b, "cancel-real-subprocess", "spotiflow_preview")
    captured = []

    def cancel():
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            marks = list(scratch.glob("loci-spotiflow-*/started"))
            if marks and marks[0].stat().st_size:
                captured.append(int(marks[0].read_text()))
                cancel_job(w.project, job["id"])
                return
            time.sleep(0.02)

    thread = threading.Thread(target=cancel)
    thread.start()
    try:
        with pytest.raises(InterruptedError):
            run_job(w, job["id"])
    finally:
        thread.join(timeout=10)
    assert len(captured) == 1
    assert not process_alive(captured[0])
    assert not list(scratch.iterdir())
    assert w.project.job(job["id"])["state"] == "cancelled"
    assert spotiflow.list_tables(w, b) == {"tables": []}
    with pytest.raises(ValueError, match="no completed preview"):
        get_preview(w.project, job["id"])


def test_ungranted_agent_has_no_inference_authority_and_grid_limits(scene):
    w, b, _, _ = scene
    assert "spotiflow_preview" in ACTION_NAMES and "spotiflow_preview" in PREVIEW_ACTIONS
    assert "spotiflow_adopt" not in ACTION_NAMES
    with pytest.raises(PermissionError):
        submit_job(
            w,
            b,
            "agent",
            "spotiflow_preview",
            owner={"session_id": None, "policy_sha256": "a" * 64},
        )
    for shape, dtype in [
        ((64, 1025), "uint16"),
        ((63, 80), "uint16"),
        ((64, 64, 1), "uint8"),
        ((64, 80), "float64"),
        ((64, 80), "int64"),
    ]:
        with pytest.raises(ValueError, match="Spotiflow"):
            backend.validate_spotiflow_grid(shape, dtype)


def test_cache_tampering_and_study_receipt_rejected(scene, worker, monkeypatch):
    w, b, _, pixels = scene
    install_fixture_prediction(monkeypatch, pixels)
    job = submit_job(w, b, "altered", "spotiflow_preview")
    view = run_job(w, job["id"])
    req = dict(
        project=str(w.project.root),
        binding=b,
        preview_sha256=view["preview_sha256"],
        preview_id=job["id"],
    )
    summary = dispatch_research("research_spotiflow_adopt", req)
    data = w.project.documents(spotiflow.KIND, document_id=summary["id"])[0]["data"]
    for path, bad in [
        (("model_license",), "unknown"),
        (("model_id",), "spotiflow-hybiss"),
        (("model_version",), "general 0.6.0 best"),
        (("model_files_sha256", "best.pt"), backend.GENERAL.members["best.pt"][1]),
        (("archive_sha256",), backend.GENERAL.sha256),
        (("parameters", "prob_thresh"), backend.GENERAL.probability),
        (("parameters", "device"), "mps"),
        (("parameters", "exclude_border"), 0),
        (("parameters", "n_tiles"), [2, 2]),
        (("shape_yx",), [80, 64]),
        (("point_count",), False),
    ]:
        modified = copy.deepcopy(data)
        cursor = modified["native_receipt"]
        for part in path[:-1]:
            cursor = cursor[part]
        cursor[path[-1]] = bad
        modified["preview_sha256"] = spotiflow.native_preview_sha(
            b, modified["native_receipt"], modified["preview_id"]
        )
        with pytest.raises(ValueError):
            spotiflow.validate(
                modified, w.project.source(b["source_id"]), spotiflow._digest(modified)[:32]
            )
    with w.project.connection() as db:
        key = PREFIX + job["id"]
        cached = parse_json(
            db.execute("SELECT value FROM metadata WHERE key=?", (key,)).fetchone()[0]
        )
        cached["native_csv"] = cached["native_csv"].replace("3.25", "9.01")
        db.execute("UPDATE metadata SET value=? WHERE key=?", (canonical_json(cached), key))
    with pytest.raises(ValueError, match="preview content changed"):
        dispatch_research("research_spotiflow_adopt", req)


def test_worker_csv_uses_canonical_line_endings_on_windows(tmp_path):
    # Inspect the fixed program without importing the optional pandas runtime.
    (writer,) = [
        node
        for node in ast.walk(ast.parse(backend.CPU_PROGRAM))
        if isinstance(node, ast.Call) and getattr(node.func, "attr", None) == "to_csv"
    ]
    options = {kw.arg: ast.literal_eval(kw.value) for kw in writer.keywords}
    terminator = options.get("lineterminator", "\r\n").encode("ascii")
    header = b"y,x,intensity,probability" + terminator
    (tmp_path / "points.raw").write_bytes(b"")
    (tmp_path / "points.csv").write_bytes(header)
    table, count, _ = backend._outputs(tmp_path, (64, 80), lambda: None)
    assert table == backend.CSV_HEADER and count == 0


def test_empty_valid_result_and_malformed_rows(worker, monkeypatch):
    pixels = np.zeros((64, 80), dtype=np.uint16)
    expected = install_fixture_prediction(monkeypatch, pixels, count=0)
    csv, receipt = backend.run_spotiflow(pixels)
    assert csv == expected and receipt["point_count"] == 0
    assert receipt["parameters"]["percentile_window"] == [0, 0]
    for text in ("3,5,,0.75", "3,5,10,0.76", "3,5.00001,10,0.75", "3,5,10.001,0.75"):
        (worker / "points.csv").write_bytes(backend.CSV_HEADER + text.encode() + b"\n")
        np.array([[3, 5, 10, 0.75]], dtype="<f8").tofile(worker / "points.raw")
        with pytest.raises(ValueError, match="disagree"):
            backend._outputs(worker, (64, 80), lambda: None)


def test_local_registration_round_trip_binds_selected_platform(tmp_path, monkeypatch):
    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path / "models"))
    monkeypatch.setattr(backend, "supported", lambda: True)
    env = tmp_path.resolve()
    seen = []
    monkeypatch.setattr(backend, "validate_runtime", seen.append)
    windows = backend.runtime_windows
    monkeypatch.setattr(windows, "present", lambda path: path == env)
    monkeypatch.setattr(windows, "local_site", lambda name, mac: windows.SITE_DIGESTS[name])
    status = backend.register_spotiflow_runtime(env)
    assert seen == [env]
    assert status["runtime_ready"] and not status["ready"]
    assert backend._registered() == env
    record = json.loads((backend._store() / "runtime.json").read_bytes())
    assert record == {"directory": str(env), "runtime": windows.SITE_DIGESTS["spotiflow"]}
    monkeypatch.setattr(windows, "local_site", lambda name, mac: mac)
    assert not backend.spotiflow_status()["runtime_ready"]


def test_setup_rejects_unpinned_files_without_execution(tmp_path, monkeypatch):
    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path / "models"))
    assert backend.spotiflow_status()["ready"] is False
    bogus = tmp_path / "fake.zip"
    bogus.write_bytes(b"fake")
    with pytest.raises(ValueError):
        backend.install_spotiflow_model(bogus)
    with pytest.raises(ValueError):
        backend.register_spotiflow_runtime(tmp_path)
    assert not (tmp_path / "models").exists()
    assert str(tmp_path) not in json.dumps(backend.spotiflow_status())


@pytest.mark.parametrize("bad", [None, [], 0, "", "spotiflow-unknown", "../general"])
def test_unrecognized_detector_rejected_before_setup_or_execution(
    scene, bad, monkeypatch, tmp_path
):
    w, binding, _, _ = scene
    home = tmp_path / "models"
    monkeypatch.setenv("LOCI_MODEL_HOME", str(home))
    for method, params in [("status", {}), ("install", {"path": str(tmp_path)})]:
        with pytest.raises(ValueError, match="model identity"):
            dispatch_research("research_spotiflow_" + method, params | {"model_id": bad})
    with pytest.raises(ValueError, match="model identity"):
        submit_job(w, binding | {"model_id": bad}, "invalid-model", "spotiflow_preview")
    assert not home.exists()


def test_setup_selects_separate_archives_in_shared_store(scene, monkeypatch, tmp_path):
    w, binding, _, _ = scene
    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path / "models"))
    monkeypatch.setattr(backend, "supported", lambda: True)
    path = str(tmp_path / "selected.zip")
    for method, params in [
        ("status", {"path": path}),
        ("install", {"path": path, "threshold": 0.3}),
        ("register", {"path": path, "model_id": backend.MODEL_ID}),
    ]:
        with pytest.raises(ValueError):
            dispatch_research("research_spotiflow_" + method, params)
    with pytest.raises(ValueError):
        submit_job(w, binding | {"threshold": 0.3}, "invalid-field", "spotiflow_preview")

    def read(file, limit, *, exact):
        assert exact
        model = next(m for m in backend.CHECKPOINTS.values() if m.size == limit)
        return model.archive.encode() if str(file) == path else file.read_bytes()

    monkeypatch.setattr(backend, "_read", read)
    digests = {m.archive.encode(): m.sha256 for m in backend.CHECKPOINTS.values()}
    monkeypatch.setattr(backend, "_sha", digests.__getitem__)
    monkeypatch.setattr(backend, "_registered", lambda: tmp_path)
    for model in backend.CHECKPOINTS.values():
        params = {"model_id": model.model_id}
        assert not dispatch_research("research_spotiflow_status", params)["model_ready"]
        status = dispatch_research("research_spotiflow_install", params | {"path": path})
        assert status["model_ready"] and status["model_id"] == model.model_id
        assert status["archive_sha256"] == model.sha256 and status["archive_bytes"] == model.size
        assert status["model_version"] == model.version
        assert str(tmp_path) not in canonical_json(status)
    assert {p.name for p in backend._store().iterdir()} == {
        "general.zip",
        "hybiss.zip",
        "synth_complex.zip",
        "fluo_live.zip",
    }
    (backend._store() / "general.zip").write_bytes(b"hybiss.zip")
    assert not backend.spotiflow_status("spotiflow-general")["model_ready"]
    assert backend.spotiflow_status()["model_ready"]


def test_rehashed_cache_cannot_switch_checkpoint(scene, worker, monkeypatch):
    w, binding, _, pixels = scene
    install_fixture_prediction(monkeypatch, pixels)
    job = submit_job(w, binding, "substitution", "spotiflow_preview")
    run_job(w, job["id"])
    key = PREFIX + job["id"]
    with w.project.connection() as db:
        cached = parse_json(
            db.execute("SELECT value FROM metadata WHERE key=?", (key,)).fetchone()[0]
        )
        output = cached["output"]
        receipt = output["native_receipt"]
        receipt.update(backend.GENERAL.identity())
        receipt["parameters"]["prob_thresh"] = backend.GENERAL.probability
        output["preview_sha256"] = spotiflow.native_preview_sha(binding, receipt, job["id"])
        cached["output_sha256"] = spotiflow._digest(output)
        db.execute("UPDATE metadata SET value=? WHERE key=?", (canonical_json(cached), key))
    with pytest.raises(ValueError, match="identity changed"):
        get_preview(w.project, job["id"])


@pytest.mark.parametrize("field", ["model_version", "archive_sha256", "prob_thresh", "file"])
def test_isolated_worker_rejects_drift_before_runtime_import(tmp_path, field):
    spec = backend.HYBISS.worker_spec()
    altered = copy.deepcopy(spec)
    if field != "file":
        altered[field] = backend.GENERAL.worker_spec()[field]
    folder = tmp_path / "model"
    folder.mkdir()
    for member in backend.HYBISS.members:
        (folder / member).write_bytes(b"unverified")
    (tmp_path / "input.json").write_text(canonical_json({"model": altered}))
    result = subprocess.run(
        [
            sys.executable,
            "-I",
            "-B",
            "-S",
            "-c",
            backend.CPU_PROGRAM,
            str(tmp_path),
            str(tmp_path),
            str(os.getpid()),
            canonical_json(spec),
        ],
        env={**os.environ, "TORCH_FORCE_WEIGHTS_ONLY_LOAD": "1"},
        capture_output=True,
        timeout=10,
    )
    assert result.returncode != 0
    message = b"file digest" if field == "file" else b"identity or load policy"
    assert message in result.stderr


def test_detector_threshold_applies_before_csv_rounding(tmp_path):
    np.array([[3, 5, 10, 0.53199]], dtype="<f8").tofile(tmp_path / "points.raw")
    (tmp_path / "points.csv").write_bytes(backend.CSV_HEADER + b"3,5,10,0.532\n")
    with pytest.raises(ValueError, match="invalid native point"):
        backend._outputs(tmp_path, (64, 80), lambda: None, backend.HYBISS)
    assert backend._outputs(tmp_path, (64, 80), lambda: None, backend.GENERAL)[1] == 1
