import asyncio
from types import SimpleNamespace

import pytest
from mcp.client.session import ClientSession
from mcp.client.stdio import stdio_client
from test_agent_policy import make_study
from test_research_agent_setup import nuclei_access_request
from test_research_mcp import stdio_parameters

from loci_engine import model_guide
from loci_engine.agent_policy import load_policy
from loci_engine.agent_sessions import (
    AgentSessionApprovalError,
    control_agent_session,
    start_session,
)
from loci_engine.research_agent_setup import create_agent_access
from loci_engine.research_mcp import PolicyAgent


@pytest.mark.parametrize("decision", ["approve", "deny"])
def test_pinned_model_request_requires_human_decision_without_granting_inference(
    tmp_path, monkeypatch, decision
):
    workbench, source, request = make_study(tmp_path)
    setup = dict(
        allow_nuclei_model=False,
        client="codex",
        permission_mode="full_access",
    )
    destination = tmp_path / "access"
    create_agent_access(
        workbench,
        nuclei_access_request(request, **setup, allow_cellpose_setup_request=True),
        destination,
    )
    policy = load_policy(destination / "agent-policy.json")
    assert "request_model_setup" in policy.operations
    assert "cellpose_model_status" not in policy.operations
    assert "cellpose_preview" not in policy.operations
    assert not policy.model_packages
    session = start_session(workbench.project, policy)
    agent = PolicyAgent(policy, session_id=session["session_id"], approval_wait_seconds=0)
    tools = {item["name"] for item in agent.catalog()["tools"]}
    assert {"model_setup_offer", "request_model_setup"} <= tools
    status = SimpleNamespace(
        installed_version=model_guide.CELLPOSE_PACKAGE_VERSION, model_verified=False
    )
    monkeypatch.setattr(model_guide, "get_cellpose_status", lambda _: status)

    identity = model_guide.cellpose_setup_identity()
    offer = agent.model_setup_offer(identity["model_id"])
    assert offer["request_available"] is True
    for key, value in identity.items():
        assert offer[key] == value
    assert agent.model_setup_offer("stardist-2d-versatile-fluo")["request_available"] is False
    for src, model, digest in (
        ("0" * 32, identity["model_id"], identity["checkpoint_sha256"]),
        (source["id"], "stardist-2d-versatile-fluo", identity["checkpoint_sha256"]),
        (source["id"], identity["model_id"], "0" * 64),
    ):
        with pytest.raises(PermissionError):
            agent.request_model_setup(src, model, digest)

    args = (source["id"], identity["model_id"], identity["checkpoint_sha256"])
    with pytest.raises(AgentSessionApprovalError, match="requires human approval"):
        agent.request_model_setup(*args)
    approvals = workbench.snapshot()["agent_sessions"]["approvals"]
    assert len(approvals) == 1
    approval = approvals[0]
    assert approval["operation"] == "request_model_setup"
    assert approval["state"] == "pending"
    assert approval["explicit_approval_required"] is True
    assert approval["session_id"] == session["session_id"]
    assert approval["source_sha256"] == source["sha256"]
    for key, value in identity.items():
        assert approval["parameters_summary"][key] == value
    assert not workbench.project.list_jobs()

    control_agent_session(
        workbench, {"action": f"{decision}_request", "approval_id": approval["id"]}
    )
    if decision == "deny":
        with pytest.raises(AgentSessionApprovalError, match="denied"):
            agent.request_model_setup(*args)
        assert len(workbench.snapshot()["agent_sessions"]["approvals"]) == 1
    else:
        answer = agent.request_model_setup(*args)
        assert answer["state"] == "researcher_accepted_setup_request"
        assert answer["approval_id"] == approval["id"]
        consumed = workbench.snapshot()["agent_sessions"]["approvals"][0]
        assert consumed["state"] == "consumed" and consumed["decided_by"] == "human"
        assert agent.model_setup_offer(identity["model_id"])["checkpoint_verified"] is False
        status.model_verified = True
        assert agent.request_model_setup(*args)["state"] == "setup_not_required"
    assert not workbench.project.list_jobs()


def test_setup_request_requires_explicit_source_scoped_opt_in(tmp_path):
    workbench, _, request = make_study(tmp_path)
    destination = tmp_path / "no-setup"
    create_agent_access(
        workbench, nuclei_access_request(request, allow_nuclei_model=False), destination
    )
    agent = PolicyAgent(load_policy(destination / "agent-policy.json"))
    assert not {"model_setup_offer", "request_model_setup"} & {
        item["name"] for item in agent.catalog()["tools"]
    }
    with pytest.raises(ValueError, match="explicit boolean"):
        create_agent_access(
            workbench,
            nuclei_access_request(
                request, allow_nuclei_model=False, allow_cellpose_setup_request=1
            ),
            tmp_path / "invalid",
        )
    with pytest.raises(ValueError, match="source-scoped"):
        create_agent_access(
            workbench,
            nuclei_access_request(
                request,
                allow_nuclei_model=False,
                allow_cellpose_setup_request=True,
                delegation={
                    "client_id": "codex",
                    "expires_at": None,
                    "result_scope": "none",
                    "allow_review": False,
                },
            ),
            tmp_path / "unscoped",
        )


def test_setup_wire_contract_rejects_extra_url_before_approval(tmp_path):
    workbench, source, request = make_study(tmp_path)
    destination = tmp_path / "setup-access"
    create_agent_access(
        workbench,
        nuclei_access_request(request, allow_nuclei_model=False, allow_cellpose_setup_request=True),
        destination,
    )

    async def exercise():
        async with (
            stdio_client(stdio_parameters(destination / "agent-policy.json")) as streams,
            ClientSession(*streams) as session,
        ):
            await session.initialize()
            names = {item.name for item in (await session.list_tools()).tools}
            assert {"model_setup_offer", "request_model_setup"} <= names
            offer = await session.call_tool(
                "model_setup_offer", {"model_id": "stardist-2d-versatile-fluo"}
            )
            assert not offer.is_error and offer.structured_content["request_available"] is False
            identity = model_guide.cellpose_setup_identity()
            result = await session.call_tool(
                "request_model_setup",
                {
                    "source_id": source["id"],
                    "model_id": identity["model_id"],
                    "checkpoint_sha256": identity["checkpoint_sha256"],
                    "url": "https://example.test/weights",
                },
            )
            assert result.is_error
            assert result.content[0].text == "Action arguments must match the declared schema."

    asyncio.run(exercise())
    assert workbench.snapshot()["agent_sessions"]["approvals"] == []
    assert not workbench.project.list_jobs()
