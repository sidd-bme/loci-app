"""Use a real project and policy. Only package status and numerical inference are doubled."""

from copy import deepcopy
from dataclasses import replace

import pytest
from test_histology_specialist import fake as histology_prediction
from test_histology_specialist import study as _histology
from test_research_agent_setup import access_request
from test_specialist_workbench import mock_prediction
from test_specialist_workbench import study as _study
from test_spotiflow3d_workbench import field as _stack

from loci_engine import agent_zoo as zoo
from loci_engine import agent_zoo_native, zoo_specialists
from loci_engine.agent_actions import authorize_action
from loci_engine.agent_policy import DISCLOSURES, load_policy
from loci_engine.agent_sessions import control_agent_session, start_session
from loci_engine.research_action_registry import action_guide, operation_catalog
from loci_engine.research_agent_setup import create_agent_access
from loci_engine.research_jobs import run_job, submit_job
from loci_engine.research_mcp import PolicyAgent

study = _study
histology = _histology
spot_field = _stack
GEL = "gelgenie-universal-v1"


def binding(model_id=GEL):
    return {"id": model_id, "sha256": zoo.identity(model_id, installed=False)}


@pytest.fixture
def example(study, tmp_path, monkeypatch):
    w, task, _ = study
    monkeypatch.setattr(zoo_specialists, "status", lambda model: {"ready": model == GEL})
    monkeypatch.setattr(zoo_specialists, "predict", mock_prediction)
    access = image_access(task, binding())
    return w, task, access, tmp_path / "grant"


def image_access(task, grant):
    return access_request(
        dict(
            source_id=task["source_id"],
            selection=task["selection"],
            recipe={
                "segmentation": {"method": "components", "threshold": 0.5},
                "measurement_channels": [0],
            },
        ),
        permission_mode="full_access",
        client="codex",
        delegation=dict(
            client_id="codex", expires_at=None, result_scope="granted-sources", allow_review=False
        ),
        disclosures=sorted(DISCLOSURES),
        zoo_models=[grant],
    )


def share(example):
    w, task, request, path = example
    receipt = create_agent_access(w, request, path)
    p = load_policy(path / "agent-policy.json")
    session = start_session(w.project, p)
    a = PolicyAgent(p, session_id=session["session_id"], approval_wait_seconds=0)
    return a, w, task, receipt


def queue(a, w, task):
    return submit_job(w, task, "real-bands", zoo.PREDICT, owner=a.job_owner, policy_agent=a)


def test_he_views_keep_rgb_and_labels_separate(histology, tmp_path, monkeypatch):
    w, _, task = histology
    model = task["model_id"]
    monkeypatch.setattr(zoo_specialists, "predict", histology_prediction)
    monkeypatch.setattr(zoo_specialists, "status", lambda _: {"ready": True})
    grant = dict(**binding(model), declaration="hematoxylin-eosin")
    a, _, _, _ = share((w, task, image_access(task, grant), tmp_path / "he"))
    context = a.analysis_context()
    assert context["zoo_requests"] == [task]
    assert "zoo_requests" not in a.analysis_context(offset=1)
    assert a.validate_action(zoo.PREDICT, context["zoo_requests"][0])["authorized"]
    assert not w.project.list_jobs()
    policy = a.policy
    source = task["source_id"]
    granted = context["zoo"]
    for change in (
        dict(t=(0, 1)),
        dict(c=(0, 1)),
        dict(z=(0, 2)),
        dict(z=(0, 1)),
        dict(level=(1,)),
        dict(crop=(0, 0, 24, 24)),
    ):
        ambiguity = replace(policy.sources[source], **change)
        restricted = replace(policy, sources={source: ambiguity})
        assert not zoo.field_requests(restricted, w, granted)
    read_only = replace(policy, operations=policy.operations - {"submit_action"})
    assert not zoo.field_requests(read_only, w, granted)
    missing = dict(task)
    del missing["declared_stain"]
    with pytest.raises(PermissionError):
        queue(a, w, missing)
    job = queue(a, w, task)
    guard = zoo.execution_guard(a, w, w.project.job(job["id"]), a._recheck_session)
    result = run_job(w, job["id"], publication_guard=guard)["result"]
    short = a.result(result["id"], compact=True)
    assert short["result"]["measurement_channels"] == []
    assert short["result"]["views"] == ["image", "rgb", "red", "green", "blue"]
    views = [
        a.result_view(result["id"], field=k, revision_hash=result["revision_hash"])
        for k in short["result"]["views"]
    ]
    assert views[0]["image"] != views[1]["image"]
    small = a.result_view(result["id"], max_size=64)
    assert small["rendered"]["width"] == 64
    assert small["rendered"]["resampling"] == "box"
    assert small["shape"] == views[0]["shape"]
    assert small["geometry"] == views[0]["geometry"]
    assert all("display" not in view and view["unit"] == "uint8 RGB samples" for view in views)
    assert all(row["intensity"] == {} for row in short["measurements"])


def test_granted_stack_detector_keeps_subvoxel_centers(spot_field, tmp_path, monkeypatch):
    from loci_engine import spotiflow3d_workbench as stack

    w, task = spot_field
    grant = binding(task["model_id"])
    monkeypatch.setattr(
        stack, "status", lambda key: dict(model_id=key, ready=True, sha256=grant["sha256"])
    )
    a, _, _, _ = share((w, task, image_access(task, grant), tmp_path / "detector"))
    with pytest.raises(PermissionError):
        authorize_action(a, w, stack.OP, {**task, "model_id": "spotiflow-smfish-3d"}, mode="task")
    with pytest.raises(PermissionError):
        authorize_action(
            a, w, stack.OP, {**task, "selection": {**task["selection"], "z": 1}}, mode="task"
        )
    job = submit_job(w, task, "stack-spots", stack.OP, owner=a.job_owner, policy_agent=a)
    guard = zoo.execution_guard(a, w, w.project.job(job["id"]), a._recheck_session)
    result = run_job(w, job["id"], publication_guard=guard)["result"]
    short = a.result(result["id"], compact=True)
    assert short["result"]["spotiflow3d"]["archive_sha256"] == grant["sha256"]
    assert short["total_rows"] == 1
    assert w.project.result(result["id"])["provenance"]["spotiflow_detections"][0]["z"] == 1.5


def test_rendering_the_model_grant_never_reads_or_installs_weights(monkeypatch):
    def unexpected(*args, **kwargs):
        raise AssertionError("No installation or readiness check on document open")

    monkeypatch.setattr(zoo_specialists, "install", unexpected)
    monkeypatch.setattr(zoo_specialists, "status", unexpected)
    zoo._catalog.cache_clear()
    catalog = operation_catalog()
    assert {
        name: op["agent_models"] for name, op in catalog.items() if "agent_models" in op
    } == zoo.catalog_bindings()
    for name, models in zoo.catalog_bindings().items():
        assert catalog[name]["agent_models"] == models
        assert catalog[name]["agent_execution"] == ("task" if name in zoo.TASKS else "read")
        assert models and all(name in zoo.operations(m["id"]) for m in models)
        assert "pinned-zoo-model-and-runtime" in action_guide(name)["actions"][0]["permissions"]
    catalog[zoo.PREDICT]["agent_models"][0]["sha256"] = "changed by caller"
    assert operation_catalog()[zoo.PREDICT]["agent_models"] == zoo.catalog_bindings()[zoo.PREDICT]
    catalog[zoo.PREDICT]["agent_models"].clear()
    assert binding() in operation_catalog()[zoo.PREDICT]["agent_models"]


@pytest.mark.parametrize(
    "changes",
    [
        {"zoo_models": [], "actions": [zoo.PREDICT]},
        {"zoo_models": [binding(), binding()]},
        {"zoo_models": [{**binding(), "sha256": "3" * 64}]},
        {"zoo_models": [{**binding(), "declaration": "hematoxylin-eosin"}]},
        {"zoo_models": [binding("care-planaria-3d")]},
        {"zoo_models": [binding("n2v-sem-torch")]},
        {
            "zoo_models": [binding("plantseg-ovules-ds1x")],
            "limits": {"memory_bytes": 1024**3, "cpu_seconds": 60, "concurrency": 1},
        },
        {"actions": [zoo.COMPARE]},
        {"allow_run": False},
        {"disclosures": ["agent_metadata", "measurements"]},
    ],
)
def test_grant_is_exact_and_never_writes_on_invalid_setup(example, changes):
    w, _, request, path = example
    with pytest.raises((PermissionError, ValueError)):
        create_agent_access(w, {**request, **changes}, path)
    assert not path.exists()


def test_sharing_an_image_does_not_grant_a_model(example):
    w, _, request, path = example
    request.pop("zoo_models")
    request["actions"] = ["run_recipe"]
    a, _, task, receipt = share(example)
    assert not set(receipt["actions"]) & zoo.ACTIONS
    assert "zoo_models" not in receipt
    assert zoo.approved_actions(a.policy) == {}
    with pytest.raises(PermissionError):
        queue(a, w, task)
    assert not w.project.list_jobs()


def test_single_model_signed_job_controls_layers_and_replay(example):
    a, w, task, receipt = share(example)
    assert receipt["zoo_models"] == [binding()]
    assert zoo.approved_actions(a.policy) == {GEL: zoo.PREDICT}
    assert a.analysis_context()["zoo"] == {GEL: zoo.PREDICT}
    assert "zoo_requests" not in a.analysis_context()  # Gel polarity is a choice.
    for change in (
        dict(model_id="n2v-sem-torch"),
        dict(source_sha256="4" * 64),
        dict(selection={**task["selection"], "x": 6}),
        dict(selection={**task["selection"], "z_stop": 2}),
    ):
        with pytest.raises(PermissionError):
            authorize_action(a, w, zoo.PREDICT, {**task, **change}, mode="task")
    with pytest.raises(PermissionError):
        submit_job(w, task, "owner-only", zoo.PREDICT, owner=a.job_owner)
    job = queue(a, w, task)
    assert queue(a, w, task)["id"] == job["id"]
    saved = w.project.job(job["id"])
    guard = zoo.execution_guard(a, w, saved, a._recheck_session)
    with pytest.raises(PermissionError):
        run_job(w, job["id"], publication_guard=a._recheck_session)
    edited = deepcopy(saved)
    edited["request"]["task_request"]["invert"] = False
    with pytest.raises(PermissionError):
        zoo.require_owned_job(edited, guard)
    result = run_job(w, job["id"], publication_guard=guard)["result"]
    rid = result["id"]
    short = a.result(rid, compact=True)
    full = a.result(rid)
    assert short["measurements"] == full["measurements"]
    assert short["total_rows"] == 1 and short["next_offset"] is None
    assert "provenance" not in short and full["provenance"]["specialist"]["invert"] is True
    assert short["result"]["specialist"]["sha256"] == binding()["sha256"]
    for key, layer in short["result"]["intensity_layers"].items():
        view = a.result_view(rid, field=key, revision_hash=result["revision_hash"])
        assert view["measured"] == layer["measured"] == (key == "image")
        assert view["unit"] == layer["unit"]
        assert view["rendered"] == {
            "width": 70,
            "height": 65,
            "display_only": True,
            "resampling": "none",
        }
        small = a.result_view(rid, field=key, revision_hash=result["revision_hash"], max_size=64)
        assert small["rendered"]["width"] == 64
        assert small["rendered"]["resampling"] == "box"
        assert small["geometry"] == view["geometry"] and small["shape"] == [65, 70]
        assert small["revision_hash"] == view["revision_hash"]
    for invalid_edge in (False, 1024.0, 1, 2049, -1):
        with pytest.raises(ValueError):
            a.result_view(rid, max_size=invalid_edge)
    with pytest.raises(PermissionError):
        a.result_view(rid, field="probability", revision_hash="a" * 64)
    with pytest.raises(ValueError):
        a.result_view(rid, field="labels", revision_hash=result["revision_hash"])
    with pytest.raises(ValueError):
        a.result(rid, compact="yes")


def test_phase_score_area_uses_all_native_pixels_without_an_image_call(
    study, tmp_path, monkeypatch
):
    import numpy as np
    import tifffile

    w, task, _ = study
    key = "phase-pancreatic-unet"
    image = np.tile(np.arange(720, dtype=np.uint8), (576, 1))
    path = tmp_path / "phase.tif"
    tifffile.imwrite(path, image)
    source = w.import_native(str(path))
    task.update(
        model_id=key,
        source_id=source["id"],
        source_sha256=source["sha256"],
        selection=w.selection(source["id"], {"c": 0}),
        invert=False,
        declared_specimen=zoo_specialists.SPECIMENS[key],
    )
    pixels = np.full(image.shape, 0.5, dtype=np.float32)
    pixels[0, 0] = np.nextafter(np.float32(0.5), np.float32(1))
    pixels[-1, -2:] = 1
    monkeypatch.setattr(zoo_specialists, "status", lambda model: {"ready": model == key})
    monkeypatch.setattr(zoo_specialists, "predict", lambda *a, **k: {"foreground": pixels})
    grant = {**binding(key), "declaration": task["declared_specimen"]}
    a, w, task, _ = share((w, task, image_access(task, grant), tmp_path / "marker-grant"))
    job = queue(a, w, task)
    guard = zoo.execution_guard(a, w, w.project.job(job["id"]), a._recheck_session)
    r = run_job(w, job["id"], publication_guard=guard)["result"]
    rid = r["id"]
    expected = {"operator": ">", "total_px": image.size, "levels": [{"score": 0.5, "pixels": 3}]}
    compact = a.result(rid, compact=True)
    assert compact["result"]["score_area"] == expected
    assert compact["measurements"] == [] and compact["total_rows"] == 0
    assert "image" not in compact
    assert a.result_view(rid, max_size=80)["score_area"] == expected
    assert "score_area" not in a.result_view(rid, field="raw", revision_hash=r["revision_hash"])
    assert "score_area" not in w.project.result(rid)["provenance"]
    a.close()


def test_revocation_stops_an_already_queued_job(example):
    a, w, task, receipt = share(example)
    job = queue(a, w, task)
    saved = w.project.job(job["id"])
    guard = zoo.execution_guard(a, w, saved, a._recheck_session)
    control_agent_session(w, {"action": "revoke_policy", "policy_sha256": receipt["policy_sha256"]})
    with pytest.raises((PermissionError, ValueError)):
        run_job(w, job["id"], publication_guard=guard)
    assert not w.project.list_results()


def test_each_native_preview_grants_only_the_chosen_variant_and_its_retrieval(example, monkeypatch):
    _, _, req, _ = example
    selected = "micro-sam-vit-t-lm"
    grant = binding(selected)
    req["zoo_models"] = [grant]
    monkeypatch.setattr(agent_zoo_native, "identity", lambda model, *, installed: grant["sha256"])
    a, _, _, receipt = share(example)
    assert set(receipt["actions"]) == {
        zoo.PROMPTS,
        "task_preview_get",
        "microsam_preview",
        "microsam_segment",
    }
    assert zoo.approved_actions(a.policy) == {selected: "microsam_preview"}
    with pytest.raises(PermissionError):
        zoo.require_profile(a.policy, "micro-sam-vit-b-lm", "microsam_preview")
