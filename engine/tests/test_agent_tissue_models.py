"""Exact tissue source/runtime/model scopes and actual network-free MCP stdio."""

import asyncio
import copy
import json
import tempfile
import time
from unittest.mock import Mock

import pytest
from mcp.client.session import ClientSession
from mcp.client.stdio import stdio_client
from test_agent_policy import runtime_identity
from test_research_agent_setup import access_request
from test_research_mcp import stdio_parameters
from test_research_tissue_models import token
from test_tissue_model_integration import produce

from loci_engine import research_tissue_integration as integration
from loci_engine import research_tissue_models as tissue
from loci_engine.agent_actions import authorize_action, inspect_action
from loci_engine.agent_policy import DISCLOSURES, load_policy, write_policy
from loci_engine.agent_sessions import start_session
from loci_engine.agent_study import authorize_result
from loci_engine.research_agent_setup import create_agent_access
from loci_engine.research_jobs import run_job, submit_job
from loci_engine.research_mcp import PolicyAgent

pytest_plugins = ["test_tissue_model_integration"]


@pytest.fixture
def desktop(ready, monkeypatch):
    monkeypatch.setattr(integration, "runtime_metadata_status", tissue.runtime_metadata_status)
    installed = Mock(return_value=integration.store._status("verified"))
    monkeypatch.setattr(integration.store, "inspect_store", installed)
    scope = copy.deepcopy(ready.request)
    request = access_request(
        {
            "source_id": scope["source_id"],
            "selection": dict(scope["context_selection"]),
            "recipe": {"measurement_channels": [0]},
        },
        allow_preview=True,
        client="codex",
        delegation={
            "client_id": "codex",
            "expires_at": None,
            "result_scope": "granted-sources",
            "allow_review": False,
        },
        disclosures=sorted(DISCLOSURES),
        actions=sorted(integration.OPERATIONS | {"tissue_model_profiles", "task_preview_get"}),
        tissue_model=scope,
        limits={"cpu_seconds": 60, "memory_bytes": scope["working_bytes"], "concurrency": 1},
    )
    return request, installed


def test_desktop_grants_exact_puma_context_output_runtime_and_replay(ready, desktop, tmp_path):
    request, installed = desktop
    destination = tmp_path / "bundle"
    receipt = create_agent_access(ready.wb, request, destination)
    assert installed.call_count == 2 and all(c.kwargs["verify"] for c in installed.call_args_list)
    assert receipt["schema"] == "loci.agent-policy/v6"
    assert receipt["tissue_model"] == ready.request and "zoo_models" not in receipt
    assert str(tmp_path) not in json.dumps(receipt)
    config = json.loads((destination / "mcp-config.json").read_text())
    assert config["mcpServers"]["loci-research"]["env"]["LOCI_MODEL_HOME"] == str(
        tmp_path / "models"
    )
    guide = (destination / "README.txt").read_text()
    assert json.dumps(ready.request, sort_keys=True, separators=(",", ":")) in guide
    policy = load_policy(destination / receipt["policy_filename"])
    assert policy.model_packages == (
        (tissue.puma_profile()["model"]["artifact_id"], tissue.PUMA_WEIGHTS_SHA256),
    )
    assert policy.runtimes == (runtime_identity(), integration.policy_runtime())
    assert set(policy.actions) == set(request["actions"])
    assert "review_result" not in policy.operations and "export_result" not in policy.operations
    assert set(policy.sources) == {ready.source["id"]}
    grant = policy.sources[ready.source["id"]]
    assert grant.crop == (0, 0, 10, 8) and grant.t == grant.z == grant.c == grant.level == (0,)
    output = {k: ready.request[k] for k in ("source_id", "source_sha256", "output_selection")}
    assert policy.tissue_outputs == (output,)
    session = start_session(ready.project, policy)
    agent = PolicyAgent(policy, session_id=session["session_id"])
    context = agent.analysis_context()
    assert context["zoo"] == {tissue.PUMA_PROFILE_ID: "tissue_model_preview"}
    assert context["tissue_outputs"] == [output]
    assert context["pagination"]["tissue_outputs_count"] == 1
    assert str(tmp_path) not in json.dumps(context)
    assert agent.analysis_context(offset=1)["tissue_outputs"] == []

    def submit(operation, body, key):
        checked = authorize_action(agent, ready.wb, operation, body, mode="task")
        return submit_job(ready.wb, checked, key, operation, owner=agent.job_owner)["id"]

    preview_id = submit("tissue_model_preview", ready.request, "preview")
    preview = run_job(ready.wb, preview_id)
    retrieved = inspect_action(agent, ready.wb, "task_preview_get", {"job_id": preview_id})
    assert token(retrieved["preview"]["output"]) == token(preview)
    run_id = submit("tissue_model_run", token(preview), "adopt")
    result = run_job(ready.wb, run_id)["result"]
    assert agent.result(result["id"])["result"]["tissue_model"]["preview"] == token(preview)
    assert submit("tissue_model_run", token(preview), "adopt") == run_id
    assert len(ready.project.list_results()) == 1
    assert ready.project.review_state(result["id"]) is None


def test_desktop_other_output_denied_at_preview_adoption_and_inspection(ready, desktop, tmp_path):
    request, _ = desktop
    request["tissue_model"]["output_selection"]["x"] += 1
    destination = tmp_path / "other-output"
    create_agent_access(ready.wb, request, destination)
    agent = PolicyAgent(load_policy(destination / "agent-policy.json"))
    preview, _, saved = produce(ready)
    for operation, body in [
        ("tissue_model_status", ready.request),
        ("tissue_model_preview", ready.request),
        ("tissue_model_run", token(preview)),
    ]:
        with pytest.raises(PermissionError, match="exact tissue output"):
            authorize_action(
                agent,
                ready.wb,
                operation,
                body,
                mode="read" if operation.endswith("status") else "task",
            )
    with pytest.raises(PermissionError, match="exact tissue output"):
        agent.result(saved["id"])


@pytest.mark.parametrize(
    "change",
    [
        "missing-grant",
        "duplicate-grant",
        "source_id",
        "source_sha256",
        "series",
        "declared_stain",
        "profile_contract_sha256",
        "runtime_contract_sha256",
        "weights_sha256",
        "weights_path",
        "source-crop",
        "context",
        "output",
        "study",
        "read-only",
        "allow_run",
        "allow_preview",
        "disclosure",
        "memory",
        "runtime",
        "tissue_model_profiles",
        "tissue_model_status",
        "task_preview_get",
        "tissue_model_preview",
        "tissue_model_run",
    ],
)
def test_desktop_invalid_grants_refused_before_model_access(
    ready, desktop, tmp_path, monkeypatch, change
):
    request, installed = desktop
    scope = request["tissue_model"]
    if change in request["actions"]:
        request["actions"].remove(change)
    elif change == "missing-grant":
        del request["tissue_model"]
    elif change == "duplicate-grant":
        request["zoo_models"] = [
            {
                "id": scope["profile_id"],
                "sha256": scope["weights_sha256"],
                "declaration": scope["declared_stain"],
            }
        ]
    elif change in ("allow_preview", "allow_run"):
        request[change] = False
    elif change == "read-only":
        request["permission_mode"] = "inspect_only"
    elif change == "source-crop":
        request["selection"] = dict(scope["output_selection"])
    elif change == "context":
        scope["context_selection"]["width"] -= 1
    elif change == "output":
        scope["output_selection"]["z"] += 1
    elif change == "study":
        request["source_scope"] = {
            "mode": "study-sources",
            "sources": [{"id": ready.source["id"], "sha256": ready.source["sha256"]}],
        }
    elif change == "disclosure":
        request["disclosures"].remove("measurements")
    elif change == "memory":
        request["limits"]["memory_bytes"] //= 2
    elif change == "runtime":
        monkeypatch.setattr(integration, "runtime_metadata_status", lambda: {"status": "missing"})
    else:
        scope[change] = 1 if change == "series" else "f" * (32 if change == "source_id" else 64)
    destination = tmp_path / "rejected"
    with pytest.raises(ValueError):
        create_agent_access(ready.wb, request, destination)
    installed.assert_not_called()
    assert not destination.exists()
    assert not ready.project.list_jobs()


@pytest.mark.parametrize(
    "state", ["missing", "invalid", "provisioned-unverified", "changed-receipt"]
)
def test_desktop_rechecks_puma_pair_before_publication(ready, desktop, tmp_path, state):
    request, installed = desktop
    verified = integration.store._status("verified")
    actual = (
        {**verified, "conversion_receipt_sha256": "0" * 64}
        if state == "changed-receipt"
        else integration.store._status(state)
    )
    installed.side_effect = [verified, actual]
    destination = tmp_path / "rejected"
    with pytest.raises(ValueError, match="verified PUMA"):
        create_agent_access(ready.wb, request, destination)
    assert not destination.exists()
    assert not ready.project.list_jobs()


def test_puma_does_not_grant_a_table_by_digest_alone(ready, desktop, tmp_path):
    request, _ = desktop
    request["actions"].append("experiment_observations_get")
    request["saved_table_sha256"] = "4" * 64
    with pytest.raises(PermissionError, match="Saved Cells table"):
        create_agent_access(ready.wb, request, tmp_path / "unsupported")
    assert not (tmp_path / "unsupported").exists()


def policy_spec(case, tmp_path):
    export_root = tmp_path / "exports"
    export_root.mkdir(exist_ok=True)
    return {
        "sources": [
            {
                "id": case.source["id"],
                "sha256": case.source["sha256"],
                "crop": {"x": 0, "y": 0, "width": 10, "height": 8},
                "t": [0],
                "c": [0],
                "z": [0],
                "level": [0],
                "measurement_channels": [0],
            }
        ],
        "recipes": [],
        "operations": [
            "validate_action",
            "inspect_action",
            "submit_action",
            "job_status",
            "cancel_job",
            "result",
            "result_view",
            "export_result",
        ],
        "model_packages": [
            {
                "id": tissue.puma_profile()["model"]["artifact_id"],
                "sha256": tissue.PUMA_WEIGHTS_SHA256,
            }
        ],
        "runtimes": [integration.policy_runtime(), runtime_identity()],
        "export": {"root": str(export_root), "filenames": ["tissue"]},
        "limits": {
            "cpu_seconds": 60,
            "memory_bytes": tissue.PUMA_MIN_WORKING_BYTES,
            "concurrency": 1,
        },
        "disclosures": sorted(DISCLOSURES),
        "remote_grants": [],
        "experimental_recipes": [],
        "delegation": {
            "id": "d" * 32,
            "client_id": "tissue-fixture",
            "expires_at": None,
            "result_scope": "granted-sources",
        },
        "actions": [
            "tissue_model_profiles",
            "tissue_model_status",
            "tissue_model_preview",
            "tissue_model_run",
            "task_preview_get",
            "correct_result",
            "correction_info",
        ],
    }


@pytest.mark.parametrize("version", [4, 6, 9])
def test_context_reports_only_explicit_puma_outputs_by_page(ready, tmp_path, version):
    spec = policy_spec(ready, tmp_path)
    spec["operations"].append("analysis_context")
    if version >= 6:
        spec["tissue_outputs"] = [
            {
                "source_id": ready.source["id"],
                "source_sha256": ready.source["sha256"],
                "output_selection": dict(ready.request["output_selection"], x=x),
            }
            for x in (0, 1)
        ]
    if version == 9:
        spec["actions"].append("experiment_observations_get")
        spec["saved_table_sha256"] = "4" * 64
    path = tmp_path / "policy.json"
    write_policy(path, ready.project, spec)
    agent = PolicyAgent(load_policy(path))
    assert agent.policy.schema == f"loci.agent-policy/v{version}"
    page = agent.analysis_context(limit=1)
    if version == 4:
        assert "tissue_outputs" not in page and "tissue_outputs_count" not in page["pagination"]
        return
    assert page["tissue_outputs"] == spec["tissue_outputs"][:1]
    assert page["pagination"]["tissue_outputs_count"] == 2
    assert page["pagination"]["next_offset"] == 1
    page = agent.analysis_context(offset=1, limit=1)
    assert page["tissue_outputs"] == spec["tissue_outputs"][1:]
    assert page["pagination"]["next_offset"] is None


def test_profile_discovery_needs_action_but_not_execution_grants(ready, tmp_path, monkeypatch):
    spec = policy_spec(ready, tmp_path)
    spec["runtimes"] = []
    spec["model_packages"] = []
    spec["actions"] = ["tissue_model_profiles"]
    path = tmp_path / "discovery-policy.json"
    write_policy(path, ready.project, spec)
    agent = PolicyAgent(load_policy(path))
    monkeypatch.setattr(
        type(agent.policy), "source_grant", lambda *a: pytest.fail("Discovery read a source")
    )
    monkeypatch.setattr(
        integration.store, "_stream", lambda *a, **k: pytest.fail("Discovery hashed model files")
    )
    monkeypatch.setattr(
        integration.store,
        "resolve_approved_weights",
        lambda *a, **k: pytest.fail("Approved weights"),
    )
    output = inspect_action(agent, ready.wb, "tissue_model_profiles", {})
    item = output["profiles"][0]
    assert item["profile"] == tissue.puma_profile()
    assert item["runtime_policy_identity"] == integration.policy_runtime()
    assert item["store"]["state"] == "missing"
    assert str(tmp_path) not in str(output)
    with pytest.raises(ValueError):
        inspect_action(agent, ready.wb, "tissue_model_profiles", {"weights_path": "/native"})
    with pytest.raises(PermissionError):
        inspect_action(agent, ready.wb, "tissue_model_status", ready.request)


@pytest.mark.parametrize(
    "change", ["action", "context", "runtime", "model", "memory", "stain", "hash", "path"]
)
def test_scope_denials_happen_before_decode_weights_or_job(ready, tmp_path, monkeypatch, change):
    case = ready
    spec, request = policy_spec(case, tmp_path), copy.deepcopy(case.request)
    if change == "action":
        spec["actions"].remove("tissue_model_preview")
    elif change == "context":
        # The output ROI fits but normalization needs the whole image.
        spec["sources"][0]["crop"] = {"x": 2, "y": 1, "width": 5, "height": 4}
    elif change == "runtime":
        spec["runtimes"] = [runtime_identity()]
    elif change == "model":
        spec["model_packages"] = []
    elif change == "memory":
        spec["limits"]["memory_bytes"] //= 2
    elif change == "stain":
        request["declared_stain"] = "inferred"
    elif change == "hash":
        request["source_sha256"] = "f" * 64
    else:
        request["weights_path"] = "/untrusted"
    path = tmp_path / "policy.json"
    write_policy(path, case.project, spec)
    monkeypatch.setattr(
        case.wb, "_session", lambda *a: pytest.fail("Denied request opened decoder")
    )
    monkeypatch.setattr(
        integration.store,
        "resolve_approved_weights",
        lambda *a, **k: pytest.fail("Denied request hashed weights"),
    )
    with pytest.raises((PermissionError, ValueError)):
        authorize_action(
            PolicyAgent(load_policy(path)), case.wb, "tissue_model_preview", request, mode="task"
        )
    assert case.project.list_jobs() == []


def test_retained_context_authority_is_checked_before_any_prediction_pixels(
    ready, tmp_path, monkeypatch
):
    case = ready
    _, _, result = produce(case)
    spec = policy_spec(case, tmp_path)
    spec["sources"][0]["crop"] = {"x": 2, "y": 1, "width": 5, "height": 4}
    path = tmp_path / "policy.json"
    write_policy(path, case.project, spec)
    monkeypatch.setattr(case.project, "load_array", lambda *a: pytest.fail("Denied pixels decoded"))
    with pytest.raises(PermissionError, match="normalization context"):
        authorize_result(load_policy(path), case.wb, result["id"])


def test_full_scope_retained_view_has_authentic_class_metadata(ready, tmp_path):
    case = ready
    _, _, result = produce(case)
    spec = policy_spec(case, tmp_path)
    path = tmp_path / "policy.json"
    write_policy(path, case.project, spec)
    agent = PolicyAgent(load_policy(path))
    viewed = agent.result_view(result["id"], label_field="tissue_classes")
    assert viewed["label_field"] == viewed["field"] == "tissue_classes"
    assert "original" in viewed["basis"]
    retained = agent.result(result["id"])
    assert (
        retained["result"]["tissue_model"]["preview"]
        == result["provenance"]["tissue_model"]["preview"]
    )
    assert retained["provenance"]["runtime"] == result["provenance"]["runtime"]


def test_actual_stdio_status_guide_and_missing_store_task_refusal(ready, tmp_path, monkeypatch):
    case = ready
    spec = policy_spec(case, tmp_path)
    path = tmp_path / "policy.json"
    write_policy(path, case.project, spec)
    # In-process fake inference is intentionally not exported into the child.
    # The child must fail on its missing store before importing Torch/inference.
    model_home = tmp_path / "missing-models"
    monkeypatch.setenv("LOCI_MODEL_HOME", str(model_home))
    parameters = stdio_parameters(path)
    parameters.env = {**(parameters.env or {}), "LOCI_MODEL_HOME": str(model_home)}

    async def exercise(errlog):
        async with (
            stdio_client(parameters, errlog=errlog) as (read, write),
            ClientSession(read, write) as session,
        ):
            await session.initialize()

            async def call(name, args):
                output = await session.call_tool(name, args)
                assert not output.is_error, output
                return output.structured_content

            guide = await call("action_guide", {"operation": "tissue_model_preview"})
            assert guide["actions"][0]["execution"] == "durable-task"
            assert "declared_stain" in guide["actions"][0]["request_schema"]["required"]
            catalogue = await call(
                "inspect_action", {"operation": "tissue_model_profiles", "request": {}}
            )
            profile = catalogue["profiles"][0]
            assert profile["profile"]["contract_sha256"] == case.request["profile_contract_sha256"]
            assert profile["runtime_policy_identity"] == integration.policy_runtime()
            assert profile["store"]["state"] == "missing"
            denied = await session.call_tool(
                "submit_action",
                {
                    "operation": "tissue_model_preview",
                    "request": {**case.request, "weights_path": "/untrusted"},
                    "request_key": "stdio-denied-path",
                },
            )
            assert denied.is_error
            assert case.project.list_jobs() == []
            status = await call(
                "inspect_action", {"operation": "tissue_model_status", "request": case.request}
            )
            assert status["source_verification"] == "registered-metadata-only"
            assert status["status"]["model_execution_performed"] is False
            arguments = {
                "operation": "tissue_model_preview",
                "request": case.request,
                "request_key": "stdio-no-store",
            }
            submitted = (await call("submit_action", arguments))["job"]
            deadline = time.monotonic() + 25
            while time.monotonic() < deadline:
                job = (await call("job_status", {"job_id": submitted["id"]}))["job"]
                if job["state"] not in {"queued", "running"} and not job["owned_worker_active"]:
                    break
                await asyncio.sleep(0.05)
            assert job["state"] == "failed" and not job["owned_worker_active"]
            assert job["result_ids"] == []
            assert (await call("submit_action", arguments))["job"]["id"] == submitted["id"]

    with tempfile.TemporaryFile(mode="w+") as errlog:
        asyncio.run(exercise(errlog))
    assert case.project.list_results() == []
