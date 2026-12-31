"""Real project, scoped policy, running job and display cache for both volume kernels."""

from __future__ import annotations

import hashlib
import json
import os
from contextlib import nullcontext
from copy import deepcopy
from dataclasses import replace
from types import SimpleNamespace

import numpy as np
import pytest
import test_mindgrab as brain
import test_research_virtual_stain as phase
from test_research_agent_setup import access_request

from loci_engine import agent_volume_models as volumes
from loci_engine import agent_zoo, agent_zoo_native, instanseg_backend, mindgrab, resource_limits
from loci_engine import research_task_preview as previews
from loci_engine import research_virtual_stain as stain
from loci_engine.agent_actions import authorize_action, inspect_action
from loci_engine.agent_policy import DISCLOSURES, load_policy
from loci_engine.agent_sessions import control_agent_session, start_session
from loci_engine.cpu_torch import local_pair
from loci_engine.research_action_registry import action_guide, operation_catalog
from loci_engine.research_agent_setup import create_agent_access
from loci_engine.research_jobs import cancel_job, run_job, submit_job
from loci_engine.research_mcp import PolicyAgent, protocol_image_result
from loci_engine.research_project import canonical_json
from loci_engine.research_task_preview import PREFIX, get_preview
from loci_engine.workbench import Workbench

source_file = phase.source_file
phase_setup = phase.setup
brain_setup = brain.registered
DYN = "dynacell_preview"
MIND = "mindgrab_preview"


def _access(op, task, selection):
    return access_request(
        dict(
            source_id=task["source_id"],
            selection=selection,
            recipe={"measurement_channels": [selection["c"]]},
        ),
        permission_mode="full_access",
        client="codex",
        delegation=dict(
            client_id="codex", expires_at=None, result_scope="granted-sources", allow_review=False
        ),
        disclosures=sorted(DISCLOSURES),
        zoo_models=operation_catalog()[op]["agent_models"],
        limits={"cpu_seconds": 120, "memory_bytes": volumes.MEMORY_BYTES, "concurrency": 1},
    )


def _agent(w, access, path):
    receipt = create_agent_access(w, access, path)
    policy = load_policy(path / "agent-policy.json")
    session = start_session(w.project, policy)
    agent = PolicyAgent(policy, session_id=session["session_id"], approval_wait_seconds=0)
    assert str(path.parent) not in json.dumps(receipt)
    return agent


def _queue(a, w, op, task, key="first"):
    job = submit_job(w, task, key, op, owner=a.job_owner, policy_agent=a)
    guard = agent_zoo.execution_guard(a, w, w.project.job(job["id"]), a._recheck_session)
    return job["id"], guard


@pytest.fixture
def mri(brain_setup, tmp_path, monkeypatch):
    project, source_path, params = brain_setup
    w = Workbench(project)
    task = dict(
        source_id=params["source_id"],
        source_sha256=params["source_sha256"],
        project_id=project.meta["project_id"],
        confirmed_structural_head_mri=True,
    )
    selected = dict(x=0, y=0, z=0, z_stop=4, c=0, t=0, width=6, height=4, level=0)
    monkeypatch.setattr(mindgrab, "_host", mindgrab._default_runtime)
    monkeypatch.setattr(volumes, "_managed", lambda name: nullcontext(tmp_path / "verified"))
    brain._simulate(monkeypatch)
    simulate = mindgrab._predict

    def predict(exe, scratch, image, *, check, limits):
        assert limits == volumes._MindGrabLimits(volumes.MEMORY_BYTES, 120)
        check()
        return simulate(exe, scratch, image)

    monkeypatch.setattr(mindgrab, "_predict", predict)
    yield w, task, _access(MIND, task, selected), source_path
    w.close()


def _view(a, w, job_id):
    output = inspect_action(a, w, "task_preview_get", {"job_id": job_id})
    cached = output["preview"]
    job = w.project.job(job_id)
    assert job["preview_output_sha256"] == cached["output_sha256"]
    assert cached["adopted"] is False and not job["result_ids"]
    assert not w.project.list_results() and len(w.project.list_sources()) == 1
    message = protocol_image_result(output, retained_preview=True)
    assert [part.type for part in message.content] == ["text", "image", "image"]
    assert "data:image" not in message.content[0].text
    assert str(w.project.root.parent) not in message.content[0].text
    assert [
        item["json_pointer"]
        for item in json.loads(message.content[0].text)["image_transport"]["images"]
    ] == ["/preview/output/image", "/preview/output/label_image"]
    return cached


def test_native_volume_grants_are_preview_only_and_never_probe_on_browse(monkeypatch):
    monkeypatch.setattr(volumes, "_managed", lambda *_: pytest.fail("catalog touched disk"))
    agent_zoo._catalog.cache_clear()
    for op, model in volumes.MODELS.items():
        assert agent_zoo_native.ACTIONS[model] == (op,)
        assert agent_zoo.operations(model) == (op,)
        entry = operation_catalog()[op]
        assert entry["agent_execution"] == "task" and entry["mutates"] is False
        assert entry["agent_models"] == [
            {
                "id": model,
                "sha256": agent_zoo.identity(model, installed=False),
                "declaration": volumes.DECLARATIONS[model],
            }
        ]
        schema = action_guide(op)["actions"][0]["request_schema"]
        assert not schema["additionalProperties"]
        assert not set(schema["properties"]) & {
            "path",
            "filename",
            "checkpoint",
            "archive",
            "destination",
        }


@pytest.mark.parametrize("model", list(volumes.DECLARATIONS))
def test_managed_sibling_checks_same_size_changes_and_links(tmp_path, model, monkeypatch):
    home = tmp_path.resolve() / "profile" / "models"
    monkeypatch.setenv("LOCI_MODEL_HOME", str(home))
    monkeypatch.setattr(volumes, "_host", lambda _: None)
    artifact = volumes._artifact(model)
    folder = home.parent / artifact.namespace
    target = folder / artifact.filename
    data = b"fixture"
    artifact = replace(artifact, size=len(data), sha256=hashlib.sha256(data).hexdigest())
    monkeypatch.setattr(volumes, "_artifact", lambda _: artifact)

    def denied():
        with pytest.raises(PermissionError, match="unavailable") as failure:
            volumes.identity(model, installed=True)
        assert str(tmp_path) not in str(failure.value)

    denied()
    assert not home.parent.exists()
    folder.mkdir(mode=0o700, parents=True)
    target.write_bytes(data)
    assert volumes.identity(model, installed=True) == artifact.sha256
    target.write_bytes(b"changed")
    denied()
    target.write_bytes(data)
    if os.name != "nt":
        folder.chmod(0o755)
        denied()
        folder.chmod(0o700)
        original = folder / "original"
        target.rename(original)
        target.symlink_to(original)
        denied()
        target.unlink()
        target.hardlink_to(original)
        denied()
        target.unlink()
        original.rename(target)
        folder.rename(home.parent / "other")
        folder.symlink_to(home.parent / "other", target_is_directory=True)
        denied()
    monkeypatch.delenv("LOCI_MODEL_HOME")
    denied()


def test_platform_runtime_and_declaration_must_match(mri, tmp_path, monkeypatch):
    w, task, access, _ = mri
    grant = access["zoo_models"][0]
    assert grant["sha256"] == mindgrab._default_runtime().archive_sha256
    other = next(
        spec for spec in mindgrab.RUNTIME_SPECS.values() if spec != mindgrab._default_runtime()
    )
    monkeypatch.setattr(mindgrab, "_host", lambda: other)
    with pytest.raises(PermissionError):
        volumes._host(volumes.MRI)
    monkeypatch.setattr(mindgrab, "_host", mindgrab._default_runtime)
    path = tmp_path / "rejected"
    for changes in [
        {"zoo_models": [{"id": grant["id"], "sha256": grant["sha256"]}]},
        {"zoo_models": [{**grant, "sha256": other.archive_sha256}]},
        {"zoo_models": [{**grant, "declaration": volumes.DECLARATIONS[volumes.PHASE]}]},
        {"zoo_models": [{**grant, "archive": "injected"}]},
        {"zoo_models": [], "actions": [MIND]},
        {
            "source_scope": {
                "mode": "study-sources",
                "sources": [{"id": task["source_id"], "sha256": task["source_sha256"]}],
            }
        },
        {"limits": {**access["limits"], "memory_bytes": volumes.MEMORY_BYTES - 1}},
        *(
            {"selection": {**access["selection"], **partial}}
            for partial in ({"z_stop": 3}, {"width": 5})
        ),
    ]:
        with pytest.raises((ValueError, PermissionError)):
            create_agent_access(w, {**access, **changes}, path)
        assert not path.exists()


def test_brain_mask_binds_job_geometry_session_and_untouched_input(mri, tmp_path, monkeypatch):
    w, task, access, original = mri
    before = original.read_bytes()
    agent = _agent(w, access, tmp_path / "access")
    assert set(agent.policy.actions) == {MIND, "task_preview_get"}
    assert agent.analysis_context()["zoo"] == {volumes.MRI: MIND}
    for change in (
        dict(project_id="f" * 32),
        dict(source_sha256="1" * 64),
        dict(confirmed_structural_head_mri=False),
        dict(confirmed_structural_head_mri=1),
        dict(archive="/private/file"),
        dict(model_id=volumes.PHASE),
        dict(destination="output"),
    ):
        with pytest.raises((ValueError, PermissionError)):
            authorize_action(agent, w, MIND, {**task, **change}, mode="task")
    original_policy = agent.policy
    sid = task["source_id"]
    for change in [
        dict(runtimes=original_policy.runtimes[:-1]),
        dict(model_packages=()),
        dict(memory_bytes=volumes.MEMORY_BYTES - 1),
        *(
            dict(sources={sid: replace(original_policy.sources[sid], **narrow)})
            for narrow in [
                dict(z=(0, 1, 3)),
                dict(c=(1,)),
                dict(t=(1,)),
                dict(level=(1,)),
                dict(crop=(0, 1, 6, 3)),
            ]
        ),
    ]:
        with monkeypatch.context() as patch:
            patch.setattr(agent, "policy", replace(original_policy, **change))
            with pytest.raises(PermissionError):
                authorize_action(agent, w, MIND, task, mode="task")
    assert not w.project.list_jobs()
    jid, guard = _queue(agent, w, MIND, task)
    with pytest.raises(PermissionError):
        run_job(w, jid, publication_guard=agent._recheck_session)
    job = run_job(w, jid, publication_guard=guard)["job"]
    assert job["state"] == "succeeded"
    monkeypatch.setattr(mindgrab, "preview", lambda *_a, **_kw: pytest.fail("reran preview"))
    cached = _view(agent, w, jid)
    output = cached["output"]
    assert output["plane_roles"]["label_image"] == "brain-mask-overlay"
    assert output["geometry"] == w.project.source(sid)["metadata"]["geometry"]
    assert output["receipt"]["raw_sha256"] == hashlib.sha256(before).hexdigest()
    assert output["receipt"]["brain_voxels"] == 19
    assert original.read_bytes() == before
    plan = volumes.preflight(agent, w, MIND, task)
    assert str(original) not in repr(plan)
    for edited in [
        {**output, "geometry": {}},
        {**output, "receipt": {**output["receipt"], "platform": "other"}},
        {**output, "receipt": {**output["receipt"], "raw_sha256": "0" * 64}},
        {**output, "receipt": {**output["receipt"], "brain_voxels": True}},
        {**output, "source_path": str(original)},
    ]:
        with pytest.raises(ValueError):
            volumes._validate(plan, edited)
    other = _agent(w, access, tmp_path / "other")
    with pytest.raises(PermissionError):
        inspect_action(other, w, "task_preview_get", {"job_id": jid})
    edited = deepcopy(cached)
    edited["output"]["label_image"] = output["image"]
    edited["output_sha256"] = hashlib.sha256(canonical_json(edited["output"]).encode()).hexdigest()
    with w.project.connection() as db:
        db.execute(
            "UPDATE metadata SET value=? WHERE key=?", (canonical_json(edited), PREFIX + jid)
        )
    with pytest.raises(ValueError, match="completed job"):
        inspect_action(agent, w, "task_preview_get", {"job_id": jid})


def test_phase_uses_only_selected_native_series_channel_and_time(
    phase_setup, tmp_path, monkeypatch
):
    w, task, target, weights = phase_setup
    selected = dict(x=0, y=0, width=512, height=512, z=0, z_stop=15, t=1, c=1, level=0)
    monkeypatch.setattr(volumes, "_managed", lambda _: nullcontext(weights))
    monkeypatch.setattr(instanseg_backend, "_import_and_verify_runtime", lambda: (None, {}))
    monkeypatch.setattr(instanseg_backend, "_torch_cpu_execution", lambda _: nullcontext())

    def predict(phase, path, mean, std, *, check):
        assert path == weights and phase.shape == (15, 512, 512)
        assert phase[-1, 0, 0] == 123 * 14 * 2 and not phase.flags.writeable
        check()
        return np.flip(phase, axis=0).copy(), local_pair()[0]

    monkeypatch.setattr(stain, "_predict", predict)
    access = _access(DYN, task, selected)
    a = _agent(w, access, tmp_path / "grant")
    for change in (
        dict(channel=0),
        dict(timepoint=0),
        dict(phase_confirmed=False),
        dict(phase_confirmed=1),
        dict(checkpoint=str(weights)),
        dict(channel=True),
        dict(selection=selected),
    ):
        with pytest.raises((ValueError, PermissionError)):
            authorize_action(a, w, DYN, {**task, **change}, mode="task")
    jid, guard = _queue(a, w, DYN, task)
    run_job(w, jid, publication_guard=guard)
    assert not target.exists()
    view = _view(a, w, jid)["output"]
    assert view["selection"] == selected and view["source_z"] == 7
    assert view["receipt"]["phase_pixels_sha256"] != view["receipt"]["prediction_pixels_sha256"]
    assert view["plane_roles"]["label_image"] == "predicted-nuclear-signal"
    for name in ("runtime", "selection", "receipt", "extra"):
        bad = deepcopy(view)
        bad[name] = {"private_path": str(weights)}
        with pytest.raises(ValueError):
            volumes._validate(volumes.preflight(a, w, DYN, task), bad)


def test_interruption_cannot_publish_or_route_a_picker_asset(mri, tmp_path, monkeypatch):
    w, task, access, _ = mri
    a = _agent(w, access, tmp_path / "grant")
    for key in ("picker", "revoked"):
        jid, guard = _queue(a, w, MIND, task, key)
        if key == "picker":
            with pytest.raises(PermissionError):
                run_job(w, jid, publication_guard=guard, preview_asset=str(tmp_path / "injected"))
        else:

            def revoke(*args, **kwargs):
                control_agent_session(
                    w, {"action": "revoke_policy", "policy_sha256": a.policy.content_sha256}
                )
                kwargs["check"]()
                pytest.fail("revoked worker continued")

            monkeypatch.setattr(mindgrab, "_predict", revoke)
            with pytest.raises((ValueError, PermissionError, InterruptedError)):
                run_job(w, jid, publication_guard=guard)
        with pytest.raises(ValueError):
            get_preview(w.project, jid)
        assert not w.project.list_results()


@pytest.mark.parametrize("change", ["cancel", "remove-owner", "change-source"])
def test_last_guard_cannot_publish_stale_volume(mri, tmp_path, monkeypatch, change):
    w, task, access, source = mri
    a = _agent(w, access, tmp_path / "grant")
    jid, guard = _queue(a, w, MIND, task)
    complete = previews.complete_preview

    def interrupt(project, job_id, output, *, check):
        assert job_id == jid and output["model_id"] == volumes.MRI
        if change == "cancel":
            cancel_job(project, jid)
        elif change == "change-source":
            with source.open("ab") as fixture:
                fixture.write(b"changed")
        else:
            job = project.job(jid)
            job.pop("owner")
            with project.connection() as db:
                db.execute("UPDATE jobs SET record=? WHERE id=?", (canonical_json(job), jid))
        return complete(project, job_id, output, check=check)

    monkeypatch.setattr(previews, "complete_preview", interrupt)
    with pytest.raises((ValueError, PermissionError, InterruptedError)):
        run_job(w, jid, publication_guard=guard)
    job = w.project.job(jid)
    assert job["state"] == ("cancelled" if change == "cancel" else "failed")
    assert "preview_output_sha256" not in job and str(tmp_path) not in job["error"]
    with w.project.connection() as db:
        assert db.execute("SELECT 1 FROM metadata WHERE key=?", (PREFIX + jid,)).fetchone() is None
    assert not w.project.list_results()


@pytest.mark.skipif(os.name == "nt", reason="Windows verifies the executable through a handle")
def test_mindgrab_rechecks_private_executable_before_spawn(tmp_path, monkeypatch):
    executable = tmp_path / mindgrab.MACOS_RUNTIME.binary_name
    executable.write_bytes(b"changed")
    monkeypatch.setattr(mindgrab.subprocess, "Popen", lambda *a, **k: pytest.fail("spawned"))
    with pytest.raises(ValueError, match="executable changed"):
        mindgrab._predict(
            executable,
            tmp_path,
            tmp_path / "input.nii",
            limits=volumes._MindGrabLimits(volumes.MEMORY_BYTES, 120),
        )


def test_mindgrab_child_counts_against_worker_limit(monkeypatch):
    budget = volumes._MindGrabLimits(4096, 120)
    process = SimpleNamespace(pid=10, poll=lambda: None)
    monkeypatch.setattr(resource_limits, "process_rss_bytes", lambda pid: 2048)
    budget.check_child(process)
    for observed in (None, 2049):
        monkeypatch.setattr(resource_limits, "process_rss_bytes", lambda pid, rss=observed: rss)
        with pytest.raises(PermissionError):
            budget.check_child(process)
