"""Single-session training suggestions, with no execution or file-transfer authority.

The researcher pins an exact plan and shares a path-free summary for one proposal.
All inputs must already be in the session's scope. No new source permissions are
created. Saving the suggestion and launching the training job are separate actions.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

from . import agent_sessions as sessions
from . import training_dataset as ds
from . import training_runs as runs
from .agent_policy import DISCLOSURES
from .research_project import checked_id, timestamp
from .training_config import exact_keys, settings
from .training_files import identifier
from .training_splits import _validate_group

SHARE = "training_offer"
SHARE_SCHEMA = "loci.training-offer/v1"
PROPOSAL = "training_proposal"
PROPOSAL_SCHEMA = "loci.training-proposal/v1"
ADJUSTABLE = frozenset(
    {
        "epochs",
        "patience",
        "learning_rate",
        "patch_size",
        "patches_per_field",
        "batch_size",
        "augment",
    }
)
TOOLS = {"agent_task_read", "agent_task_write"}
TERM = timedelta(minutes=30)
GUIDANCE = (
    "Propose settings for this frozen plan only. Never infer biological accuracy from a "
    "training loss or agreement with machine labels. The researcher controls training, "
    "transfer, final evaluation and model adoption."
)


def _current(project):
    key = project.meta["project_id"]
    docs = project.documents(SHARE, document_id=key)
    if not docs:
        return None, 0
    doc = docs[0]
    item = ds.checked(doc["data"], SHARE_SCHEMA)
    if item["project_id"] != key:
        raise ValueError("This training plan belongs to a different study")
    return (item if item["active"] else None), doc["revision"]


def _authority(project, item):
    if datetime.fromisoformat(item["expires_at"]) <= datetime.now(UTC):
        raise PermissionError("This planning invitation expired")
    sessions.require_session_authority(project, item["policy_sha256"], item["session_id"])


def _session_list(project):
    # Only the human can select a session. Never open a policy file named by a study.
    state = sessions.agent_sessions_snapshot(project)
    available = {}
    for policy in state["policies"]:
        if (
            policy["revoked"]
            or policy["paused"]
            or not TOOLS.issubset(policy["operations"])
            or not DISCLOSURES.issubset(policy["disclosures"])
        ):
            continue
        expires = policy.get("expires_at")
        if expires and datetime.fromisoformat(expires) <= datetime.now(UTC):
            continue
        available[policy["policy_sha256"]] = set(policy["source_ids"])
    return [
        (
            {
                "session_id": row["session_id"],
                "policy_sha256": row["policy_sha256"],
                "client_id": row["client_id"],
            },
            available[row["policy_sha256"]],
        )
        for row in state["sessions"]
        if row["policy_sha256"] in available
        and row["state"] in sessions.LIVE_SESSION_STATES - {"paused"}
    ]


def _context(wb, item):
    plan = runs.plan_for(wb, item["spec"])
    if plan["authorization_sha256"] != item["authorization_sha256"]:
        raise PermissionError("The plan has changed. Review the target and training settings again")
    spec = plan["spec"]
    dataset = ds.load_dataset(wb.project, spec["dataset_id"], spec["dataset_sha256"])
    rows = [r for r in dataset["split"]["rows"] if r["split"] != "test"]
    return plan, dataset, rows


def _suggestion(project, item):
    docs = project.documents(PROPOSAL, document_id=item["id"])
    if not docs:
        return None
    result = ds.checked(docs[0]["data"], PROPOSAL_SCHEMA)
    if result["offer_sha256"] != item["digest"]:
        raise ValueError("The proposal does not match this plan")
    return result


def _adjustable(plan):
    # The frozen encoder can only consume original 256-pixel patches.
    if "pretrained" in plan["spec"]["config"]:
        return ADJUSTABLE - {"patch_size"}
    return ADJUSTABLE


def _candidate(wb, plan, adjustments):
    if type(adjustments) is not dict or not set(adjustments).issubset(_adjustable(plan)):
        raise ValueError("Change only the listed training options")
    cfg = settings({**plan["spec"]["config"], **adjustments})
    new = runs.plan_for(wb, {**plan["spec"], "config": cfg})
    if (
        cfg["epochs"] > plan["spec"]["config"]["epochs"]
        or new["estimate"]["max_steps"] > plan["estimate"]["max_steps"]
        or new["estimate"]["peak_estimate_bytes"] > plan["spec"]["config"]["working_bytes"]
        or new["target"] != plan["target"]
        or new["base_sha256"] != plan["base_sha256"]
        or new["split_sha256"] != plan["split_sha256"]
    ):
        raise ValueError("The proposed run exceeds or changes the researcher's plan")
    return new


def _new(wb, request, clients):
    exact_keys(
        request,
        {"spec", "authorization_sha256", "session_id", "policy_sha256", "confirm"},
        "Share a training plan",
    )
    if request["confirm"] is not True:
        raise ValueError("Choose a session and confirm sharing")
    sid = checked_id(request["session_id"])
    sha = identifier(request["policy_sha256"], 64)
    found = next(
        (
            scope
            for client, scope in clients
            if client["session_id"] == sid and client["policy_sha256"] == sha
        ),
        None,
    )
    if found is None:
        raise PermissionError("Connect an assistant with permission to propose study plans")
    item = ds.seal(
        {
            "schema": SHARE_SCHEMA,
            "id": uuid.uuid4().hex,
            "active": True,
            "project_id": wb.project.meta["project_id"],
            "session_id": sid,
            "policy_sha256": sha,
            "spec": request["spec"],
            "authorization_sha256": identifier(request["authorization_sha256"], 64),
            "expires_at": (datetime.now(UTC) + TERM).isoformat(),
        }
    )
    _, data, rows = _context(wb, item)
    if any(r["source_id"] not in found for r in rows):
        raise PermissionError("This session does not cover all training and validation sources")
    runs._validate_links(wb, data, lambda: None)
    return item


def human(wb, operation, request):
    project = wb.project
    current, revision = _current(project)
    if operation == "training_unshare":
        exact_keys(request, {"offer_sha256"}, "Stop sharing a training plan")
        if current is None or identifier(request["offer_sha256"], 64) != current["digest"]:
            raise ValueError("The shared plan changed. Refresh before stopping")
        stopped = ds.seal(
            {"schema": SHARE_SCHEMA, "project_id": project.meta["project_id"], "active": False}
        )
        project.put_document(SHARE, project.meta["project_id"], stopped, expected_revision=revision)
        return {"active": False}
    clients = _session_list(project)
    client = next(
        (
            c
            for c, _ in clients
            if current
            and c["session_id"] == current["session_id"]
            and c["policy_sha256"] == current["policy_sha256"]
        ),
        None,
    )
    if operation == "training_share":
        if current and client and datetime.fromisoformat(current["expires_at"]) > datetime.now(UTC):
            raise ValueError("Stop sharing the previous plan before starting another")
        current = _new(wb, request, clients)
        client = next(c for c, _ in clients if c["session_id"] == current["session_id"])
        project.put_document(
            SHARE,
            project.meta["project_id"],
            current,
            expected_revision=revision,
            publication_guard=lambda: _authority(project, current),
        )
    else:
        if operation != "training_advisors":
            raise ValueError("Unknown plan sharing operation")
        exact_keys(request, set(), "Training suggestions")
    offer = None
    if current:
        active = client is not None and datetime.fromisoformat(
            current["expires_at"]
        ) > datetime.now(UTC)
        offer = {
            k: current[k] for k in ("session_id", "authorization_sha256", "digest", "expires_at")
        }
        offer.update(active=active, proposal=None)
        # Only offer a matching, current proposal for the researcher to copy.
        if active and (submission := _suggestion(project, current)):
            try:
                plan, data, _ = _context(wb, current)
                runs._validate_links(wb, data, lambda: None)
                candidate = _candidate(wb, plan, submission["adjustments"])
                if submission["authorization_sha256"] != candidate["authorization_sha256"]:
                    raise PermissionError(
                        "The suggested plan changed. Stop sharing and start again"
                    )
                offer["proposal"] = {
                    "config": candidate["spec"]["config"],
                    "estimate": candidate["estimate"],
                    "authorization_sha256": candidate["authorization_sha256"],
                    "created_at": submission["created_at"],
                }
            except (ValueError, PermissionError, FileNotFoundError):
                # The human must still be able to revoke an invitation after a source change.
                offer["stale"] = True
    return {"clients": [client for client, _ in clients], "offer": offer}


def _view(plan):
    return {
        "config": plan["spec"]["config"],
        "authorization_sha256": plan["authorization_sha256"],
        "estimate": plan["estimate"],
        "location": "remote" if plan["target"] else "local",
        "starting_weights": "parent"
        if plan["base_sha256"]
        else ("cellpose-sam" if "pretrained" in plan["spec"]["config"] else "scratch"),
        "exploratory": plan["exploratory"],
    }


def _allowed(agent, wb, item):
    agent._recheck_session()
    _authority(wb.project, item)
    current, _ = _current(wb.project)
    if (
        not current
        or current["digest"] != item["digest"]
        or (
            current["session_id"] != agent.session_id
            or current["policy_sha256"] != agent.policy.content_sha256
        )
    ):
        raise PermissionError("This session has no current training invitation")


def assist(agent, wb, operation, request):
    """Called only after both task grants and all study disclosures were checked."""
    project = wb.project
    item, _ = _current(project)
    if (
        not item
        or item["session_id"] != agent.session_id
        or item["policy_sha256"] != agent.policy.content_sha256
    ):
        if operation == "training_offer":
            return {"offer": None}
        raise PermissionError("The researcher has not shared this training plan")
    _allowed(agent, wb, item)
    if operation != "training_offer" and identifier(request["offer_sha256"], 64) != item["digest"]:
        raise PermissionError("Read the current training plan")
    plan, data, rows = _context(wb, item)
    # Require each native task result, including inherited model and source constraints.
    # No test field, source name, group name, target identifier or rationale is returned.
    for row in rows:
        result = agent._authorize_result(wb, row["id"], verify_scientific_arrays=False)
        if (
            result["source_id"] != row["source_id"]
            or result["revision_hash"] != row["revision_hash"]
            or result["source_sha256"] != row["source_sha256"]
        ):
            raise PermissionError("A development result is outside this session")
    runs._validate_links(wb, data, lambda: None)
    _allowed(agent, wb, item)
    if operation == "training_offer":
        summary = {}
        for key in ("train", "validation"):
            cohort = [r for r in rows if r["split"] == key]
            summary[key] = {
                "fields": len(cohort),
                "objects": sum(r["objects"] for r in cohort),
                "negative_fields": sum(r["objects"] == 0 for r in cohort),
                "machine_labelled": sum(r["reference"] == "teacher" for r in cohort),
                "groups": len({_validate_group(r["group"])[1] for r in cohort}),
            }
        offer = {
            **_view(plan),
            "offer_sha256": item["digest"],
            "expires_at": item["expires_at"],
            "adjustable": sorted(_adjustable(plan)),
            "counts": summary,
            "guidance": GUIDANCE,
            "already_proposed": _suggestion(project, item) is not None,
        }
        _allowed(agent, wb, item)
        return {"offer": offer}
    candidate = _candidate(wb, plan, request["adjustments"])
    if operation == "estimate_training":
        _allowed(agent, wb, item)
        return {"proposal": _view(candidate)}
    if (
        operation != "propose_training"
        or identifier(request["authorization_sha256"], 64) != candidate["authorization_sha256"]
    ):
        raise ValueError("Review this exact estimate before proposing it")
    sessions.check_or_await_approval(
        agent, wb, "agent_task_write", {"operation": operation, **request}
    )
    record = ds.seal(
        {
            "schema": PROPOSAL_SCHEMA,
            "offer_sha256": item["digest"],
            "authorization_sha256": candidate["authorization_sha256"],
            "adjustments": request["adjustments"],
            "created_at": timestamp(),
        }
    )

    def guard():
        _allowed(agent, wb, item)
        runs._validate_links(wb, data, lambda: None)

    existing = _suggestion(project, item)
    if existing is None:
        project.put_document(
            PROPOSAL, item["id"], record, expected_revision=0, publication_guard=guard
        )
    elif existing["authorization_sha256"] != candidate["authorization_sha256"]:
        raise PermissionError("One proposal is already saved for this invitation")
    _allowed(agent, wb, item)
    return {
        "state": "awaiting_researcher",
        "authorization_sha256": candidate["authorization_sha256"],
    }
