"""Exercise native agent boundaries against real local study, job and preview storage."""

import hashlib
import sys
from copy import deepcopy
from dataclasses import replace
from types import SimpleNamespace

import pytest
import test_care_planaria_workbench as care
import test_embryo_boundary as embryo
import test_instanseg_workbench as instanseg
import test_livecell_native as livecell
import test_microsam_workbench as microsam
import test_organoid_positions_workbench as organoid
import test_plantseg_workbench as plantseg
import test_spotiflow_inference as spotiflow
import test_stardist2d_workbench as stardist
import test_tapenade_workbench as tapenade
from test_agent_policy import source_result_policy

from loci_engine import agent_sessions
from loci_engine import agent_zoo_native as native
from loci_engine.microsam_variants import VARIANTS
from loci_engine.research_jobs import run_job, submit_job
from loci_engine.research_project import canonical_json, timestamp
from loci_engine.research_task_preview import PREFIX, complete_preview, get_preview

# Reuse the native geometry fixtures and replace only the numerical model boundaries.
live_scene = livecell.scene
star_scene = stardist.scene
pair_scene = instanseg.scene
plant_scene = plantseg.scene
volume_scene = tapenade.scene
embryo_scene = embryo.scene
care_scene = care.scene
care_stub = care.stub
box_scene = microsam.scene
spot_scene = spotiflow.scene
spot_worker = spotiflow.worker
movie = organoid.movie


def _agent(tmp_path, w, req, model_id):
    policy = source_result_policy(tmp_path, w.project, req["source_id"])
    policy = replace(
        policy,
        memory_bytes=2 * 1024**3,
        actions=frozenset(native.ACTIONS[model_id]),
        model_packages=(("zoo/" + model_id, native.identity(model_id, installed=False)),),
    )
    session = "1" * 32
    return SimpleNamespace(
        policy=policy,
        session_id=session,
        job_owner={"policy_sha256": policy.content_sha256, "session_id": session},
        _recheck_session=policy.recheck,
    )


def _narrow(agent, **changes):
    source_id, grant = next(iter(agent.policy.sources.items()))
    return SimpleNamespace(
        **{
            **vars(agent),
            "policy": replace(agent.policy, sources={source_id: replace(grant, **changes)}),
        }
    )


def _owned(w, agent, operation, req, monkeypatch):
    """Stand in for the session supervisor, isolating this adapter from MCP dispatch."""
    body = {"source_id": req["source_id"], "task_request": req}
    with monkeypatch.context() as patch:
        patch.setattr(agent_sessions, "require_session_authority", lambda *a, **kw: None)
        job = w.project.submit(operation, body, operation + "-owned", owner=agent.job_owner)
    job = w.project.update_job(
        job["id"], expected_state="queued", state="running", started_at=timestamp()
    )

    def guard():
        agent._recheck_session()

    def require_owned_job(current, supplied):
        if supplied is not guard or canonical_json(current) != canonical_json(job):
            raise PermissionError("Unverified job guard")
        guard()

    monkeypatch.setitem(
        sys.modules, "loci_engine.agent_zoo", SimpleNamespace(require_owned_job=require_owned_job)
    )
    for invalid in (None, lambda: None):
        with pytest.raises(PermissionError):
            w.execute(operation, req, job_id=job["id"], publication_guard=invalid)
    assert w.project.list_results() == []
    return job["id"], guard


def _execute(w, agent, operation, req, monkeypatch):
    jid, guard = _owned(w, agent, operation, req, monkeypatch)
    output = w.execute(operation, req, job_id=jid, publication_guard=guard)
    if operation.endswith("_preview"):
        output.pop("mask_yx_lsb", None)
        complete_preview(w.project, jid, output, check=guard)
        cached = get_preview(w.project, jid)["preview"]
        native.verify_task_preview(agent, w, jid, cached)
        return cached
    job = w.project.job(jid)
    assert job["state"] == "succeeded"
    return [w.project.result(key) for key in job["result_ids"]]


def _rewrite_preview(project, cached):
    cached["output_sha256"] = hashlib.sha256(canonical_json(cached["output"]).encode()).hexdigest()
    with project.connection() as db:
        db.execute(
            "UPDATE metadata SET value=? WHERE key=?",
            (canonical_json(cached), PREFIX + cached["job_id"]),
        )


def test_exact_model_catalog_no_installation_or_implicit_variants(tmp_path, monkeypatch):
    home = tmp_path / "empty-model-home"
    monkeypatch.setenv("LOCI_MODEL_HOME", str(home))
    models, requests = native.ACTIONS, native.requests()
    assert len(models) == 23
    assert len(requests) == 14
    assert set(models["dynacell-ipsc-nucleus"]) == {"dynacell_preview"}
    assert set(models["mindgrab"]) == {"mindgrab_preview"}
    assert {k for k, v in models.items() if "spotiflow3d_run" in v} == {
        "spotiflow-synth-3d",
        "spotiflow-smfish-3d",
    }
    assert set(requests) == {op for actions in models.values() for op in actions}
    assert all(set(schema["required"]) == set(schema["properties"]) for schema in requests.values())
    assert all(schema["additionalProperties"] is False for schema in requests.values())
    assert {name for name in models if "microsam_preview" in models[name]} == set(VARIANTS)
    for name in models:
        digest = native.identity(name, installed=False)
        assert len(bytes.fromhex(digest)) == 32
        with pytest.raises(PermissionError, match="unavailable"):
            native.identity(name, installed=True)
    assert not home.exists()
    for name in ("spotiflow-3d", "cellpose-sam", "unknown"):
        with pytest.raises(ValueError):
            native.identity(name, installed=False)
    with pytest.raises(PermissionError):
        native.authorize(None, None, "specialist_predict", {})
    assert native.retained({"kind": "corrected-labels", "provenance": {"microsam": {}}}) is None
    model = stardist.backend.DSB2018
    status = {"model_id": model.model_id, "ready": True, "archive_sha256": model.sha256}
    monkeypatch.setattr(stardist.backend, "stardist2d_status", lambda name: status)
    assert native.identity(model.model_id, installed=True) == model.sha256
    with pytest.raises(PermissionError):
        native.identity(stardist.backend.MODEL_ID, installed=True)
    status["archive_sha256"] = "a" * 64
    with pytest.raises(PermissionError):
        native.identity(model.model_id, installed=True)


@pytest.mark.parametrize(
    "scene, model_id, operation",
    [
        ("live_scene", "livecell-phase-contrast", "livecell_segment"),
        ("star_scene", "stardist-2d-versatile-fluo", "stardist2d_segment"),
        ("star_scene", "stardist-2d-paper-dsb2018", "stardist2d_segment"),
        ("pair_scene", "instanseg-fluorescence", "instanseg_segment"),
        ("plant_scene", "plantseg-ovules-ds1x", "plantseg_segment"),
        ("volume_scene", "stardist-tapenade-3d", "tapenade_segment"),
        ("embryo_scene", "mouse-embryo-live-3d", "embryo_boundary_predict"),
        ("care_scene", "care-planaria-3d", "care_planaria_restore"),
    ],
)
def test_exact_native_execution_and_retained_scope(
    scene, model_id, operation, request, tmp_path, monkeypatch
):
    w, req, *_ = request.getfixturevalue(scene)
    if scene == "star_scene":
        req["model_id"] = model_id
    if scene == "care_scene":
        request.getfixturevalue("care_stub")
    monkeypatch.setattr(livecell.backend, "predict", livecell.fake_inference)
    monkeypatch.setattr(stardist.backend, "run_stardist2d", stardist.test_double)
    monkeypatch.setattr(instanseg.backend, "run_instanseg", instanseg.synthetic_inference)
    monkeypatch.setattr(plantseg.plantseg, "_predict", plantseg.predict)
    monkeypatch.setattr(plantseg.decoder, "run_plantseg_decoder", plantseg.decode)
    monkeypatch.setattr(tapenade.backend, "run_tapenade", tapenade.test_double)
    monkeypatch.setattr(embryo.model, "predict", embryo.numerical_stub)
    agent = _agent(tmp_path, w, req, model_id)
    policy = agent.policy
    assert native.authorize(agent, w, operation, req) == model_id
    for invalid in (
        {**req, "model_path": "unregistered.pt"},
        {**req, "selection": {**req["selection"], "t": False}},
    ):
        with pytest.raises(ValueError):
            native.authorize(agent, w, operation, invalid)
    for field in ("planaria_nuclear_confirmed", "embryo_membrane_confirmed"):
        if field in req:
            for wrong in (False, 1):
                with pytest.raises(ValueError):
                    native.authorize(agent, w, operation, {**req, field: wrong})
    for changes in ({"memory_bytes": 64 * 1024**2}, {"model_packages": ()}):
        agent.policy = replace(policy, **changes)
        with pytest.raises(PermissionError):
            native.authorize(agent, w, operation, req)
    agent.policy = policy
    with pytest.raises(PermissionError):
        native.authorize(agent, w, operation, {**req, "source_sha256": "f" * 64})
    denied = [{"c": ()}, {"z": ()}, {"t": ()}]
    if operation.endswith("_segment"):
        denied.append({"measurement_channels": ()})
    if scene == "plant_scene":
        # The output crop itself fits both grants. Neither covers the native halo.
        denied.extend([{"crop": (3, 10, 65, 63)}, {"z": tuple(range(4, 34))}])
    if scene == "pair_scene":
        denied.extend([{"c": (2,)}, {"measurement_channels": (2,)}])
    for limits in denied:
        with pytest.raises(PermissionError):
            native.authorize(_narrow(agent, **limits), w, operation, req)
    records = _execute(w, agent, operation, req, monkeypatch)
    assert len(records) == (2 if scene == "pair_scene" else 1)
    for record in records:
        assert native.retained(record) == model_id
        assert native.require_retained_scope(policy, w, record) == model_id
        for limits in denied:
            with pytest.raises(PermissionError):
                native.require_retained_scope(_narrow(agent, **limits).policy, w, record)
        with pytest.raises(PermissionError):
            native.require_retained_scope(replace(policy, model_packages=()), w, record)
        bad = deepcopy(record)
        bad["provenance"]["job_id"] = "malformed"
        with pytest.raises(ValueError):
            native.retained(bad)


def test_job_is_bound_to_native_method_and_source(live_scene, tmp_path, monkeypatch):
    w, req, _ = live_scene
    agent = _agent(tmp_path, w, req, "livecell-phase-contrast")
    operation = "livecell_segment"
    jid, guard = _owned(w, agent, operation, req, monkeypatch)
    for operation, body in (
        ("livecell_preview", req),
        ("tapenade_segment", req),
        ("stardist2d_preview", req),
        ("livecell_segment", {**req, "series": False}),  # False == 0 is not exact JSON.
    ):
        with pytest.raises(PermissionError):
            w.execute(operation, body, job_id=jid, publication_guard=guard)
    assert w.project.list_results() == []


def test_revocation_after_prediction_prevents_publication(live_scene, tmp_path, monkeypatch):
    w, req, _ = live_scene
    agent = _agent(tmp_path, w, req, "livecell-phase-contrast")
    jid, guard = _owned(w, agent, "livecell_segment", req, monkeypatch)

    def revoked():
        raise PermissionError("Study permission revoked")

    def predict(image, *, cancel_check):
        prediction = livecell.fake_inference(image, cancel_check=cancel_check)
        agent._recheck_session = revoked
        return prediction

    monkeypatch.setattr(livecell.backend, "predict", predict)
    with pytest.raises(PermissionError, match="revoked"):
        w.execute("livecell_segment", req, job_id=jid, publication_guard=guard)
    assert w.project.list_results() == []


@pytest.mark.parametrize("model_id", VARIANTS)
def test_box_requires_manual_prompt_and_same_session_digest(
    box_scene, model_id, tmp_path, monkeypatch
):
    w, manual, _ = box_scene
    if model_id != microsam.ms.MODEL_ID:
        manual["model_id"] = model_id
    req = {**manual, "model_id": model_id}
    agent = _agent(tmp_path, w, req, model_id)
    preview = "microsam_preview"
    save = "microsam_segment"

    def predict(raw, box, check, *, model_id, **context):
        result = microsam._double(raw, box, check)
        result.receipt.update(microsam.ms.receipt_identity(VARIANTS[model_id]))
        return result

    monkeypatch.setattr(microsam.study, "_predict", predict)
    fake = submit_job(w, manual, "fake", preview)
    w.project.update_job(fake["id"], expected_state="queued", state="running")
    w.project.update_job(fake["id"], expected_state="running", state="succeeded")
    with pytest.raises(PermissionError, match="manually"):
        native.authorize(agent, w, preview, req)
    job = submit_job(w, manual, "manual", preview)
    result = run_job(w, job["id"])
    assert native.manual_prompts(agent, w, model_id, req["source_id"]) == [req]
    assert native.manual_prompts(_narrow(agent, c=()), w, model_id, req["source_id"]) == []
    with pytest.raises(PermissionError):
        native.authorize(agent, w, preview, {**req, "box_xyxy": [0, 0, 5, 5]})
    with pytest.raises(PermissionError):
        native.authorize(agent, w, preview, {**req, "selection": {**req["selection"], "t": 0}})
    other_id = next(name for name in VARIANTS if name != model_id)
    with pytest.raises(PermissionError):
        native.authorize(agent, w, preview, {**req, "model_id": other_id})
    assert native.authorize(agent, w, preview, req) == model_id
    saved = {**req, "expected_mask_sha256": result["receipt"]["mask_sha256"]}
    with pytest.raises(ValueError):
        native.authorize(agent, w, save, req)
    with pytest.raises(PermissionError):
        native.authorize(agent, w, save, saved)
    cached = _execute(w, agent, preview, req, monkeypatch)
    with pytest.raises(PermissionError):
        native.authorize(agent, w, save, {**saved, "expected_mask_sha256": "e" * 64})
    other = deepcopy(agent)
    other.job_owner["session_id"] = other.session_id = "5" * 32
    with pytest.raises(PermissionError):
        native.authorize(other, w, save, saved)
    with pytest.raises(PermissionError):
        native.verify_task_preview(other, w, cached["job_id"], cached)
    assert native.authorize(agent, w, save, saved) == model_id
    (record,) = _execute(w, agent, save, saved, monkeypatch)
    assert native.require_retained_scope(agent.policy, w, record) == model_id
    assert record["provenance"]["microsam"]["mask_sha256"] == saved["expected_mask_sha256"]
    # Rehashing a swapped prompt does not make it the submitted request.
    cached["output"]["request"]["box_xyxy"][0] = 0
    _rewrite_preview(w.project, cached)
    with pytest.raises(ValueError, match="box"):
        native.authorize(agent, w, save, saved)
    with w.project.connection() as db:
        db.execute("DELETE FROM metadata WHERE key=?", (PREFIX + job["id"],))
    with pytest.raises(PermissionError, match="manually"):
        native.authorize(agent, w, preview, req)


@pytest.mark.parametrize("model_id", spotiflow.backend.CHECKPOINTS)
def test_spotiflow_full_plane_cache_and_no_adoption(
    spot_scene, spot_worker, model_id, tmp_path, monkeypatch
):
    from loci_engine import spotiflow_inference_workbench as study

    w, binding, _, pixels = spot_scene
    req = {**binding, "model_id": model_id}
    agent = _agent(tmp_path, w, req, model_id)
    spotiflow.install_fixture_prediction(monkeypatch, pixels)
    op = "spotiflow_preview"
    assert native.authorize(agent, w, op, req) == model_id
    for limits in ({"crop": (1, 0, 79, 64)}, {"measurement_channels": ()}):
        with pytest.raises(PermissionError):
            native.authorize(_narrow(agent, **limits), w, op, req)
    with pytest.raises(ValueError):
        native.authorize(agent, w, op, {**req, "z_stop": 2})
    cached = _execute(w, agent, op, req, monkeypatch)
    assert "native_csv" not in cached and cached["output"]["point_count"] == 1
    with pytest.raises(ValueError, match="exact Spotiflow"):
        study.adopt(
            w, binding, cached["job_id"], cached["output"]["preview_sha256"], model_id=model_id
        )
    cached["output"]["rows"][0]["x"] = 99
    with pytest.raises(ValueError):
        native.verify_task_preview(agent, w, cached["job_id"], cached)


def test_organoid_context_frames_and_manual_only_adoption(movie, tmp_path, monkeypatch):
    w, req, _, path = movie
    model_id = "organoidtracker-2"
    agent = _agent(tmp_path, w, req, model_id)
    op = "organoid_positions_preview"
    assert native.authorize(agent, w, op, req) == model_id
    with pytest.raises(PermissionError, match="frames"):
        native.authorize(_narrow(agent, t=(1,)), w, op, req)
    with pytest.raises(PermissionError):
        native.authorize(_narrow(agent, measurement_channels=()), w, op, req)
    last = {**req, "selection": {**req["selection"], "t": 2}}
    assert native.authorize(_narrow(agent, t=(2,)), w, op, last) == model_id

    def predict(frames, spacing, *, cancel_check):
        cancel_check()
        return organoid.response(frames, spacing, [(1, 21, 16)])

    organoid.detector(monkeypatch, predict)
    cached = _execute(w, agent, op, req, monkeypatch)
    assert cached["output"]["context_frames"] == [1, 2]
    with pytest.raises(ValueError, match="exact source"):
        organoid.positions.adopt(w, req, cached["job_id"], cached["output"]["preview_sha256"])
    output = cached["output"]
    output["points"][0]["raw_value"] += 1
    output["preview_sha256"] = organoid.positions._preview_digest(
        {k: output[k] for k in organoid.positions.RECORD}
    )
    _rewrite_preview(w.project, cached)
    with pytest.raises(ValueError, match="granted movie"):
        native.verify_task_preview(agent, w, cached["job_id"], cached)
    path.write_bytes(b"changed synthetic movie")
    with pytest.raises(ValueError):
        native.authorize(agent, w, op, req)
