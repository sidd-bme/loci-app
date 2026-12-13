"""Restricted, single-session proposals share the human's exact training planner."""

from __future__ import annotations

import asyncio
import json
import tempfile
from dataclasses import replace
from datetime import timedelta

import pytest
from mcp.client.session import ClientSession
from mcp.client.stdio import stdio_client
from test_agent_policy import make_study, specification
from test_research_mcp import stdio_parameters
from test_research_training import examples, training_request

from loci_engine import agent_training
from loci_engine.agent_policy import DISCLOSURES, MissingPolicyFile, load_policy, write_policy
from loci_engine.agent_sessions import control_agent_session, start_session
from loci_engine.agent_tasks import task_read, task_write
from loci_engine.research_mcp import PolicyAgent


@pytest.fixture
def context(tmp_path):
    wb, source, request = make_study(tmp_path)
    request["selection"].pop("z_stop")
    request["selection"]["z"] = 1
    root = tmp_path / "exports"
    root.mkdir()
    spec = specification(wb, source, request, root, disclosures=sorted(DISCLOSURES))
    spec.update(
        remote_grants=[],
        experimental_recipes=[],
        delegation={
            "result_scope": "granted-sources",
            "id": "a" * 32,
            "client_id": "fixture",
            "expires_at": None,
        },
    )
    spec["operations"].extend(
        ["agent_task_read", "agent_task_write", "review_history", "study_results"]
    )
    path = tmp_path / "test-policy.json"
    write_policy(path, wb.project, spec)
    result = wb.run_recipe(request)["result"]
    f = wb.execute(
        "training_field", {"result_id": result["id"], "revision_hash": result["revision_hash"]}
    )["field"]
    row = {
        "result_id": f["id"],
        "review_sha256": f["review_sha256"],
        "revision_hash": f["revision_hash"],
        "split": "train",
        "group": "Opaque private cohort",
        "reference": "teacher",
        "coverage": "complete",
        "minutes": None,
    }
    ds = wb.execute("training_freeze", examples(row))["dataset"]
    seed = training_request(wb, ds, epochs=6)
    human = {k: seed[k] for k in ("spec", "authorization_sha256")}
    try:
        yield wb, path, human, result
    finally:
        wb.close()


def agent_for(ctx):
    wb, path, _, _ = ctx
    policy = load_policy(path)
    session = start_session(wb.project, policy)
    return PolicyAgent(policy, session_id=session["session_id"])


def invite(ctx, agent):
    wb, _, human, _ = ctx
    return wb.execute(
        "training_share",
        {
            **human,
            "policy_sha256": agent.policy.content_sha256,
            "session_id": agent.session_id,
            "confirm": True,
        },
    )["offer"]


def test_no_authority_without_exact_sharing_and_session(context):
    wb, _, human, result = context
    first, second = agent_for(context), agent_for(context)
    assert task_read(first, "training_offer", {}) == {"offer": None}
    with pytest.raises(ValueError):
        wb.execute(
            "training_share",
            {
                **human,
                "policy_sha256": first.policy.content_sha256,
                "session_id": first.session_id,
                "confirm": False,
            },
        )
    item = invite(context, first)
    assert task_read(second, "training_offer", {}) == {"offer": None}
    with pytest.raises(ValueError):
        invite(context, second)
    req = {"offer_sha256": item["digest"], "adjustments": {}}
    with pytest.raises(PermissionError):
        task_read(second, "estimate_training", req)
    with pytest.raises(PermissionError):
        task_read(first, "estimate_training", {**req, "offer_sha256": "0" * 64})
    assert (
        task_read(first, "estimate_training", req)["proposal"]["authorization_sha256"]
        == human["authorization_sha256"]
    )
    origin = first.policy
    for restricted in [
        replace(origin, disclosures=frozenset({"geometry"})),
        replace(origin, operations=origin.operations - {"agent_task_write"}),
        replace(origin, sources={}),
    ]:
        other = PolicyAgent(restricted, session_id=first.session_id)
        with pytest.raises(PermissionError):
            task_read(other, "training_offer", {})
    wb.execute("training_unshare", {"offer_sha256": item["digest"]})
    assert not task_read(first, "training_offer", {})["offer"]
    assert not wb.project.list_jobs()


@pytest.mark.parametrize(
    "adjust",
    [
        {"device": "cuda"},
        {"working_bytes": 2048},
        {"seed": 0},
        {"diameter_px": 12},
        {"epochs": 20},
        {"batch_size": 1},
        {"learning_rate": True},
        {"learning_rate": 1},
        {"patch_size": 96},
        {"target": "host"},
        {"transfer": True},
        {"run_id": "a" * 32},
    ],
)
def test_cannot_change_frozen_identity_or_exceed_budget(context, adjust):
    wb, _, _, _ = context
    agent = agent_for(context)
    item = invite(context, agent)
    with pytest.raises(ValueError):
        task_read(
            agent, "estimate_training", {"offer_sha256": item["digest"], "adjustments": adjust}
        )
    assert wb.project.documents("training_proposal") == []


def test_stale_or_paused_session_cannot_save_proposal(context):
    wb, _, human, _ = context
    agent = agent_for(context)
    item = invite(context, agent)
    req = {
        "offer_sha256": item["digest"],
        "adjustments": {},
        "authorization_sha256": human["authorization_sha256"],
    }
    for action in ("pause_session", "resume_session", "revoke_policy"):
        control_agent_session(wb, {"action": action, "policy_sha256": agent.policy.content_sha256})
        if action == "resume_session":
            assert task_read(agent, "training_offer", {})["offer"]
        else:
            with pytest.raises(MissingPolicyFile if action == "revoke_policy" else PermissionError):
                task_write(agent, "propose_training", req)
    assert wb.project.documents("training_proposal") == []


def test_expired_offer_cannot_be_read(context, monkeypatch):
    agent = agent_for(context)
    monkeypatch.setattr(agent_training, "TERM", timedelta(seconds=-1))
    with pytest.raises(PermissionError):
        invite(context, agent)


def test_stale_source_will_not_disclose_training_summary(context, tmp_path):
    agent = agent_for(context)
    invite(context, agent)
    (tmp_path / "synthetic.tif").write_bytes(b"different")
    with pytest.raises((ValueError, PermissionError)):
        task_read(agent, "training_offer", {})


def test_actual_stdio_offers_one_proposal_and_no_launch_authority(context):
    wb, path, human, result = context

    async def exercise(errlog):
        async with (
            stdio_client(stdio_parameters(path), errlog=errlog) as (read, write),
            ClientSession(read, write) as session,
        ):
            await session.initialize()
            tools = {tool.name for tool in (await session.list_tools()).tools}
            assert "agent_task_read" in tools and not any(
                name.startswith("training_") for name in tools
            )

            async def call(operation, request, write=False):
                return await session.call_tool(
                    "agent_task_write" if write else "agent_task_read",
                    {"operation": operation, "request": request},
                )

            empty = await call("training_offer", {})
            assert not empty.is_error and empty.structured_content == {"offer": None}
            (client,) = wb.execute("training_advisors", {})["clients"]
            invitation = wb.execute(
                "training_share",
                {
                    **human,
                    "session_id": client["session_id"],
                    "policy_sha256": client["policy_sha256"],
                    "confirm": True,
                },
            )["offer"]
            reply = await call("training_offer", {})
            assert not reply.is_error, reply
            offer = reply.structured_content["offer"]
            assert offer["authorization_sha256"] == human["authorization_sha256"]
            assert offer["offer_sha256"] == invitation["digest"]
            assert offer["counts"]["train"]["machine_labelled"] == 1
            for value in [
                "Opaque private cohort",
                "test",
                "untrusted source name",
                result["source_id"],
                result["id"],
                "Generated examples",
                human["spec"]["dataset_id"],
                str(wb.project.root),
            ]:
                assert value not in json.dumps(offer)
            req = {
                "offer_sha256": invitation["digest"],
                "adjustments": {"epochs": 4, "learning_rate": 0.0005},
            }
            estimate = await call("estimate_training", req)
            assert not estimate.is_error, estimate
            candidate = estimate.structured_content["proposal"]
            spec = human["spec"]
            desktop = wb.execute(
                "training_plan", {**spec, "config": {**spec["config"], **req["adjustments"]}}
            )
            assert candidate["authorization_sha256"] == desktop["authorization_sha256"]
            assert candidate["estimate"] == desktop["estimate"]
            assert (
                await call(
                    "propose_training",
                    {**req, "authorization_sha256": human["authorization_sha256"]},
                    True,
                )
            ).is_error
            proposal = {**req, "authorization_sha256": candidate["authorization_sha256"]}
            for _ in range(2):
                reply = await call("propose_training", proposal, True)
                assert not reply.is_error, reply
                assert reply.structured_content["state"] == "awaiting_researcher"
            assert (
                await call(
                    "propose_training",
                    {
                        **req,
                        "adjustments": {},
                        "authorization_sha256": human["authorization_sha256"],
                    },
                    True,
                )
            ).is_error
            record = wb.execute("training_advisors", {})["offer"]["proposal"]
            assert record["config"] == candidate["config"]
            assert not wb.project.list_jobs()
            assert len(wb.project.documents("training_proposal")) == 1
            for kind in ("training_model", "training_run", "training_evaluation"):
                assert not wb.project.documents(kind)

    with tempfile.TemporaryFile(mode="w+") as errors:
        asyncio.run(exercise(errors))


def test_save_as_preserves_examples_but_does_not_duplicate_invitation(context, tmp_path):
    from loci_engine.research_session import clone_study

    wb, _, _, _ = context
    agent = agent_for(context)
    invite(context, agent)
    clone = clone_study(wb.project, tmp_path / "private-copy.loci-study")
    assert not clone.documents("training_offer")
    assert clone.documents("training_dataset") == wb.project.documents("training_dataset")
    assert task_read(agent, "training_offer", {})["offer"] is not None
