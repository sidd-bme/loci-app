"""Interactive MCP session presence, permission modes, approval lifecycle, and capability map.

Session state, human approval records, and activity events are stored per study in
``study.sqlite3`` (under ``metadata`` keys prefixed with ``agent-policy:``,
``agent-session:``, ``agent-approval:``, and ``agent-event:``). Raw filesystem
paths and OS process IDs remain private to the engine and are never included in
renderer-safe or MCP-visible snapshots.
"""

from __future__ import annotations

import hashlib
import os
import time
import uuid
from contextlib import suppress
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING, Any

from .agent_activity import MAX_TARGETS, collect_targets, response_targets, targets_stale
from .agent_policy import (
    INSTRUMENT_ACTION,
    INSTRUMENT_SCHEMAS,
    MAX_POLICY_BYTES,
    PLATE_ASSAY_ACTION,
    RECORD_SCHEMAS,
    _read_plain_policy,
)
from .quantitative import exact_keys
from .research_action_registry import ACTION_NAMES, ADOPTION_PREVIEWS, READ_ACTIONS, TASK_ACTIONS
from .research_jobs import cancel_job
from .research_operations import OPERATION_CATALOG
from .research_project import (
    SHA_PATTERN,
    ResearchProject,
    canonical_json,
    checked_id,
    checked_text,
    metadata_prefix_bounds,
    parse_json,
    timestamp,
)
from .resource_limits import process_alive

if TYPE_CHECKING:
    from .agent_policy import AgentPolicy
    from .workbench import Workbench

_EVENT_BOUNDS = metadata_prefix_bounds("agent-event:")
_APPROVAL_BOUNDS = metadata_prefix_bounds("agent-approval:")
_POLICY_BOUNDS = metadata_prefix_bounds("agent-policy:")
_SESSION_BOUNDS = metadata_prefix_bounds("agent-session:")
_TASK_PREVIEW_BOUNDS = metadata_prefix_bounds("task-preview:")
_ACCESS_EXPIRED = "Access expired"
_VIEW_CHANGED = "Saved instrument view changed"

SESSION_SNAPSHOT_SCHEMA = "loci.agent-sessions/v1"
CAPABILITY_MAP_SCHEMA = "loci.agent-capability-map/v1"

PERMISSION_MODES = frozenset({"inspect_only", "ask_approval", "full_access"})
SESSION_STATES = frozenset(
    {
        "connected_idle",
        "executing",
        "awaiting_approval",
        "paused",
        "interrupted",
        "disconnected",
        "failed",
    }
)
LIVE_SESSION_STATES = frozenset({"connected_idle", "executing", "awaiting_approval", "paused"})
APPROVAL_STATES = frozenset(
    {"pending", "approved", "consumed", "denied", "cancelled", "expired", "stale"}
)

READ_ONLY_TOOLS = frozenset(
    {
        "catalog",
        "recipe_guide",
        "find_models",
        "action_guide",
        "analysis_context",
        "inspect_source",
        "validate_recipe",
        "job_status",
        "result",
        "result_view",
        "source_image",
        "source_display",
        "volume_view",
        "volume_view_image",
        "volume_view_request_status",
        "cancel_volume_view_request",
        "review_history",
        "study_results",
        "validate_action",
        "inspect_action",
        "workflow_graph_inspect",
        "agent_task_read",
        "remote_status",
    }
)
APPROVAL_GATED_TOOLS = frozenset(
    {
        "preview_recipe",
        "submit_recipe",
        "cancel_job",
        "submit_action",
        "request_model_setup",
        "workflow_graph_control",
        "set_source_display",
        "set_volume_view",
        "export_vision_handoff",
        "review_result",
        "export_result",
        "remote_submit",
        "remote_cancel",
        "remote_retrieve",
        "remote_attach",
    }
)
METADATA_TOOLS = frozenset({"agent_task_write"})

DEFAULT_HEARTBEAT_TTL_SECONDS = 30.0
DEFAULT_APPROVAL_TTL_SECONDS = 900.0
DEFAULT_APPROVAL_WAIT_SECONDS = 30.0
MAX_EVENTS = 120

_DIRECT_MCP_MAPPING: dict[str, tuple[str, str]] = {
    "inspect": ("inspect_source", "Direct source metadata and calibration inspection"),
    "validate_recipe": (
        "validate_recipe",
        "Normalize and preflight a processing/segmentation recipe",
    ),
    "preview_recipe": ("preview_recipe", "Run a bounded non-adopted recipe preview"),
    "run_recipe": ("submit_recipe", "Submit a durable recipe execution job"),
    "result": ("result", "Read quantitative measurements and provenance for a result"),
    "result_view": ("result_view", "Render a 2D plane and label overlay for a result"),
    "review_history": ("review_history", "Inspect revision-bound review decision history"),
    "action_guide": ("action_guide", "Discover shared research action schemas and contracts"),
    "view": ("source_image", "Render a bounded source crop and channel composite image"),
    "channel_metadata": ("inspect_source", "Disclosed when source_names is granted"),
    "recipe_preflight": ("validate_recipe", "Resource estimate returned by validate_recipe"),
}

# These tools are registered only when the policy includes an exact remote grant.
# A run must already have been staged by a human; the tools cannot stage sources
# or administer SSH profiles.
_GRANTED_MCP_MAPPING: dict[str, tuple[str, str]] = {
    f"remote_{operation}": (
        f"remote_{operation}",
        "Requires an exact human-prestaged remote_grants entry with "
        f"'{operation}' in its operations, pinned request/profile/source identities "
        "and resource limits. Does not grant staging or SSH profile administration.",
    )
    for operation in ("submit", "status", "cancel", "retrieve", "attach")
}

for _graph_name in (
    "validate",
    "get",
    "list",
    "preflight",
    "status",
    "save",
    "start",
    "advance",
    "cancel",
    "save_from_run",
    "continuation",
    "continue",
    "prepared_previews",
):
    _GRANTED_MCP_MAPPING[f"workflow_graph_{_graph_name}"] = (
        "workflow_graph_inspect"
        if _graph_name
        in {"validate", "get", "list", "preflight", "status", "continuation", "prepared_previews"}
        else "workflow_graph_control",
        "Requires the explicit graph tool grant and every native node's independent action "
        "and source grants.",
    )

_GUI_ONLY_REASONS: dict[str, str] = {
    "field_assay_preview": (
        "The field-assay preview contract has no registered MCP tool or delegated action. "
        "A recipe preview does not produce its field metrics and effective-mask receipt."
    ),
    "field_assay_run": (
        "Reviewed field-assay adoption has no registered MCP tool or delegated action. "
        "submit_recipe does not adopt the field-assay receipt and signed integral."
    ),
    "scientific_data_export": (
        "Planned scientific CSV package export through a private destination grant has no "
        "registered MCP action. export_result provides a separate result export contract."
    ),
    **{
        name: (
            "Saved source-bound exploration records and exact comparison/adoption receipts "
            "have no registered MCP tool or delegated action. Recipe tools do not expose "
            "the saved exploration contract."
        )
        for name in (
            "exploration_list",
            "exploration_get",
            "exploration_preview",
            "exploration_compare",
            "exploration_run",
        )
    },
    "labels_import": (
        "Requires a human-selected local TIFF path grant via the native OS file picker."
    ),
    "roi_import": ("Requires a human-selected GeoJSON/ImageJ file via the native OS file picker."),
    "cellpose_run": (
        "Provisioned Cellpose runtime execution is configured in the desktop segmentation panel."
    ),
    **{
        "experiment_observations_contrast_" + action: (
            "Paired biological replicate declarations are managed in the native Cells workspace."
        )
        for action in ("list", "get", "preview", "save")
    },
    **{
        "experiment_observations_pca_" + action: (
            "Saved PCA scores and source identities have no registered MCP action."
        )
        for action in ("list", "get", "save")
    },
    "sample_sheet_source_design": (
        "Source-level experimental design declarations are inspected in the desktop study table."
    ),
    "sample_sheet_template": (
        "Study replicate metadata authoring is managed in the desktop study table."
    ),
    "sample_sheet_preview": (
        "Study replicate CSV validation is managed in the desktop study table."
    ),
    "sample_sheet_apply": (
        "Study replicate metadata assignment is human-authored in the desktop workbench."
    ),
    "study_summary": (
        "Cross-replicate statistical summaries are reviewed in the desktop study panel."
    ),
    "study_compare": (
        "Pooled biological-replicate comparisons require human-authored sample declarations."
    ),
    "study_correction_effect": (
        "Paired correction-effect reports are authored in the desktop study panel."
    ),
    "intensity_catalog": (
        "Saved compartment intensity comparisons are authored in the desktop study panel."
    ),
    "intensity_preview": (
        "Saved compartment intensity comparisons are authored in the desktop study panel."
    ),
    "intensity_save": (
        "Saved compartment intensity comparisons are authored in the desktop study panel."
    ),
    "intensity_get": (
        "Saved compartment intensity comparisons are authored in the desktop study panel."
    ),
    "intensity_list": (
        "Saved compartment intensity comparisons are authored in the desktop study panel."
    ),
    "intensity_export": (
        "Requires a human-selected destination folder via the native OS file picker."
    ),
    "remote_analysis_plan": (
        "Direct SSH remote compute staging is human-authorized; "
        "use remote_* tools for prestaged grants."
    ),
    "remote_analysis_start": (
        "Direct SSH remote compute staging is human-authorized; "
        "use remote_* tools for prestaged grants."
    ),
    "remote_analysis_advance": (
        "Direct SSH remote compute staging is human-authorized; "
        "use remote_* tools for prestaged grants."
    ),
    "remote_analysis_cancel": (
        "Direct SSH remote compute staging is human-authorized; "
        "use remote_* tools for prestaged grants."
    ),
    "workflow_validate": "Visual node workflows are authored in the desktop workflow builder.",
    "workflow_save": "Visual node workflows are authored in the desktop workflow builder.",
    "workflow_list": "Visual node workflows are authored in the desktop workflow builder.",
    "workflow_get": "Visual node workflows are authored in the desktop workflow builder.",
    "workflow_preflight": "Visual node workflows are authored in the desktop workflow builder.",
    "workflow_preview": "Visual node workflows are authored in the desktop workflow builder.",
    "workflow_run": "Visual node workflows are authored in the desktop workflow builder.",
    "workflow_status": "Visual node workflows are authored in the desktop workflow builder.",
}


class AgentSessionApprovalError(PermissionError):
    """Permission error with a path-free message safe to disclose to the MCP client."""

    def __init__(self, public_message: str) -> None:
        super().__init__(public_message)
        self.public_message = public_message


def _sha256_text(value: Any, label: str = "SHA-256") -> str:
    if not isinstance(value, str) or not SHA_PATTERN.fullmatch(value):
        raise ValueError(f"Invalid {label}")
    return value


def _policy_key(policy_sha256: str) -> str:
    return f"agent-policy:{_sha256_text(policy_sha256, 'policy_sha256')}"


def _session_key(session_id: str) -> str:
    return f"agent-session:{checked_id(session_id)}"


def _approval_key(approval_id: str) -> str:
    return f"agent-approval:{checked_id(approval_id)}"


def _event_key(event_id: str) -> str:
    return f"agent-event:{event_id}"


def _parse_iso(value: str | None) -> datetime | None:
    if not value or not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value)
        return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=UTC)
    except ValueError:
        return None


def capability_map() -> dict[str, Any]:
    """Return the truthful workbench-to-MCP capability map."""
    from . import agent_zoo

    entries: list[dict[str, Any]] = []
    for name in sorted(OPERATION_CATALOG):
        info = OPERATION_CATALOG[name]
        mutates = bool(info["mutates"])
        summary = str(info["summary"])
        if name in _DIRECT_MCP_MAPPING or name in _GRANTED_MCP_MAPPING:
            mapping = _GRANTED_MCP_MAPPING if name in _GRANTED_MCP_MAPPING else _DIRECT_MCP_MAPPING
            mcp_tool, note = mapping[name]
            entries.append(
                {
                    "operation": name,
                    "summary": summary,
                    "mutates": mutates,
                    "status": "supported_with_grant"
                    if name in _GRANTED_MCP_MAPPING
                    else "supported_via_mcp",
                    "mcp_tool": mcp_tool,
                    "grant_requirement": note,
                    "reason": None,
                }
            )
        elif name in ACTION_NAMES:
            is_read = name in READ_ACTIONS
            mcp_tool = "inspect_action" if is_read else "submit_action"
            grant_note = (
                f"Requires delegated study access with '{name}' in policy.actions "
                f"(validate with validate_action, run with {mcp_tool})."
            )
            if name in agent_zoo.ACTIONS:
                grant_note += (
                    " Select this exact installed model in Loci when granting access."
                    " The checkpoint, runtime and source must match. No installation permission."
                )
            if name == "experiment_observations_get":
                grant_note += (
                    " Choose one saved Cells table in Loci. The full report hash and every "
                    "parent result, source, inference and measurement scope must match."
                )
            if name in {"model_preview", "model_run"}:
                grant_note += (
                    " Also requires the verified BioImage.IO nuclei ONNX model in "
                    "policy.model_packages and the pinned ONNX CPU runtime in policy.runtimes."
                )
            if name in {"cellpose_model_status", "cellpose_preview", "cellpose_adopt"}:
                grant_note += (
                    " Requires the granted Cellpose-SAM checkpoint and pinned CPU runtime."
                )
            if name in ADOPTION_PREVIEWS:
                grant_note += (
                    " Always requires a single-use human visual-review approval in Loci, "
                    "even in Full access mode."
                )
            entries.append(
                {
                    "operation": name,
                    "summary": summary,
                    "mutates": mutates,
                    "status": "supported_with_grant",
                    "mcp_tool": mcp_tool,
                    "grant_requirement": grant_note,
                    "reason": None,
                }
            )
        else:
            reason = _GUI_ONLY_REASONS.get(
                name,
                "Interactive desktop viewport or human-authored study administration surface.",
            )
            entries.append(
                {
                    "operation": name,
                    "summary": summary,
                    "mutates": mutates,
                    "status": "gui_only_gap",
                    "mcp_tool": None,
                    "grant_requirement": None,
                    "reason": reason,
                }
            )

    for mcp_only_name, summary, mutates, grant_note in (
        (
            "agent_task_read",
            "Read source-linked agent plans and assessments",
            False,
            "Requires explicit plan permission, exact policy scope and all response disclosures.",
        ),
        (
            "agent_task_write",
            "Publish agent-authored plans and assessments",
            True,
            "Requires explicit plan permission. Does not execute jobs, approve requests, "
            "or create human review.",
        ),
        (
            "source_display",
            "Read granted channel display settings and saved view revision",
            False,
            "Requires source_display operation, a vision-capable policy, and geometry, "
            "provenance and agent_metadata disclosures. Only granted channels are returned.",
        ),
        (
            "set_source_display",
            "Update granted channel display settings at an exact saved revision",
            True,
            "Requires set_source_display operation, a vision-capable policy, and geometry, "
            "provenance and agent_metadata disclosures. Source fingerprint, view revision "
            "and granted channels must match; session permission mode also applies.",
        ),
        (
            "analysis_context",
            "Read bounded pages of permitted source handles, recipe hashes, and limits",
            False,
            "Requires analysis_context operation and agent_metadata disclosure.",
        ),
        (
            "study_results",
            "Discover accessible result revisions across granted study sources",
            False,
            "Requires delegated study access and agent_metadata disclosure.",
        ),
        (
            "review_result",
            "Record an explicitly delegated agent review decision (actor='agent')",
            True,
            "Requires delegated study access with allow_review=True; never creates human review.",
        ),
        (
            "export_result",
            "Atomically export a reviewed result revision to an authorized filename",
            True,
            "Requires export_result operation, all result disclosures, and a pinned export root.",
        ),
        (
            "export_vision_handoff",
            "Write a provisional .loci-vision visualization handoff bundle",
            True,
            "Requires export_vision_handoff operation and an authorized .loci-vision filename.",
        ),
    ):
        entries.append(
            {
                "operation": mcp_only_name,
                "summary": summary,
                "mutates": mutates,
                "status": "supported_with_grant",
                "mcp_tool": mcp_only_name,
                "grant_requirement": grant_note,
                "reason": None,
            }
        )

    entries.sort(key=lambda item: item["operation"])
    counts = {
        "supported_via_mcp": sum(item["status"] == "supported_via_mcp" for item in entries),
        "supported_with_grant": sum(item["status"] == "supported_with_grant" for item in entries),
        "gui_only_gap": sum(item["status"] == "gui_only_gap" for item in entries),
        "total": len(entries),
    }
    return {
        "schema": CAPABILITY_MAP_SCHEMA,
        "counts": counts,
        "entries": entries,
    }


def infer_permission_mode(policy: AgentPolicy) -> str:
    explicit = getattr(policy, "permission_mode", None)
    if explicit in PERMISSION_MODES:
        return str(explicit)
    if policy.operations & APPROVAL_GATED_TOOLS or policy.actions & TASK_ACTIONS:
        return "full_access"
    return "inspect_only"


def _append_event(
    connection: Any,
    *,
    kind: str,
    summary: str,
    policy_sha256: str | None = None,
    session_id: str | None = None,
    approval_id: str | None = None,
    operation: str | None = None,
    actor: str = "system",
    targets: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    now = timestamp()
    event_id = f"{int(time.time() * 1_000_000):016d}-{uuid.uuid4().hex[:8]}"
    record = {
        "id": event_id,
        "timestamp": now,
        "kind": kind,
        "summary": checked_text(summary, "Event summary", 512),
        "policy_sha256": policy_sha256,
        "session_id": session_id,
        "approval_id": approval_id,
        "operation": operation,
        "actor": actor,
    }
    if targets:
        record["targets"] = targets
    connection.execute(
        "INSERT OR REPLACE INTO metadata VALUES(?,?)",
        (_event_key(event_id), canonical_json(record)),
    )
    rows = connection.execute(
        "SELECT key FROM metadata WHERE key>=? AND key<? ORDER BY key DESC",
        _EVENT_BOUNDS,
    ).fetchall()
    for (old_key,) in rows[MAX_EVENTS:]:
        connection.execute("DELETE FROM metadata WHERE key=?", (old_key,))
    return record


def is_policy_registered(project: ResearchProject, policy_sha256: str) -> bool:
    with project.connection() as connection:
        row = connection.execute(
            "SELECT 1 FROM metadata WHERE key=?",
            (_policy_key(policy_sha256),),
        ).fetchone()
    return row is not None


def register_policy(
    project: ResearchProject,
    policy: AgentPolicy,
    *,
    permission_mode: str | None = None,
    bundle_name: str | None = None,
    verified_files: dict[Path, tuple] | None = None,
) -> dict[str, Any]:
    mode = permission_mode if permission_mode is not None else infer_permission_mode(policy)
    if policy.record_only and mode != "inspect_only":
        raise ValueError("Saved record access is read-only")
    if mode not in PERMISSION_MODES:
        raise ValueError("Choose inspect_only, ask_approval or full_access permission mode")
    safe_bundle = checked_text(
        bundle_name or policy.path.parent.name or policy.path.name or "agent-access",
        "Bundle name",
        128,
    )
    client_id = (
        policy.delegation["client_id"]
        if isinstance(policy.delegation, dict)
        and isinstance(policy.delegation.get("client_id"), str)
        else "local-mcp-client"
    )
    now = timestamp()
    record = {
        "policy_sha256": policy.content_sha256,
        "project_id": policy.project_id,
        "schema": policy.schema,
        "bundle_name": safe_bundle,
        "private_policy_path": str(policy.path),
        "private_expires_at": (policy.delegation or {}).get("expires_at"),
        "client_id": client_id,
        "identity_assurance": "declared",
        "permission_mode": mode,
        "initial_permission_mode": mode,
        "operations": sorted(policy.operations | policy.remote_tools),
        "actions": sorted(policy.actions),
        "disclosures": sorted(policy.disclosures),
        "source_ids": sorted(policy.sources),
        **({"saved_table_sha256": policy.saved_table_sha256} if policy.table_only else {}),
        **({"boundary_sha256": policy.boundary_sha256} if policy.boundary_only else {}),
        "has_export_grant": policy.export_root is not None,
        "allow_agent_review": "review_result" in policy.operations,
        "paused": False,
        "revoked": False,
        "revoke_reason": None,
        "state": "configuration_ready",
        "created_at": now,
        "updated_at": now,
    }
    with project.connection() as connection:
        connection.execute("BEGIN IMMEDIATE")
        if policy.instrument_only:
            from .agent_instrument import selection_identity, selection_scope

            # Hold off concurrent saves while binding the exact view and the files
            # hashed before publication. No file contents are read under this lock.
            pin = policy.instrument_view
            policy.recheck()
            record.update(instrument_view=pin, instrument_selection=selection_scope(project, pin))
            if not verified_files or selection_identity(project, pin) != verified_files:
                raise ValueError("Instrument files changed before access was created.")
        connection.execute(
            "INSERT OR REPLACE INTO metadata VALUES(?,?)",
            (_policy_key(policy.content_sha256), canonical_json(record)),
        )
        _append_event(
            connection,
            kind="access_bundle_created",
            summary=(
                f"Access bundle '{safe_bundle}' ready ({mode.replace('_', ' ')}); "
                "no client connected."
            ),
            policy_sha256=policy.content_sha256,
            actor="human",
        )
    return _public_policy(record)


def _check_instrument_registration(record: dict, policy: AgentPolicy) -> None:
    if (
        record.get("schema") != policy.schema
        or record.get("project_id") != policy.project_id
        or record.get("policy_sha256") != policy.content_sha256
        or record.get("private_policy_path") != str(policy.path)
        or record.get("permission_mode") != "inspect_only"
        or canonical_json(record.get("instrument_view")) != canonical_json(policy.instrument_view)
    ):
        raise PermissionError("Create access from the saved instrument view in this study.")


def ensure_policy_registered(project: ResearchProject, policy: AgentPolicy) -> dict[str, Any]:
    with project.connection() as connection:
        row = connection.execute(
            "SELECT value FROM metadata WHERE key=?",
            (_policy_key(policy.content_sha256),),
        ).fetchone()
    if row is not None:
        record = parse_json(row[0])
        if policy.instrument_only:
            _check_instrument_registration(record, policy)
        return record
    if policy.instrument_only:
        raise PermissionError("Create access from the saved instrument view in this study.")
    if policy.boundary_only:
        raise PermissionError("Create field access from the saved comparison in this study.")
    register_policy(project, policy)
    with project.connection() as connection:
        row = connection.execute(
            "SELECT value FROM metadata WHERE key=?",
            (_policy_key(policy.content_sha256),),
        ).fetchone()
    return parse_json(row[0])


def effective_permission_mode(project: ResearchProject, policy: AgentPolicy) -> str:
    with project.connection() as connection:
        row = connection.execute(
            "SELECT value FROM metadata WHERE key=?",
            (_policy_key(policy.content_sha256),),
        ).fetchone()
    if row is not None:
        record = parse_json(row[0])
        mode = record.get("permission_mode")
        if mode in PERMISSION_MODES:
            return str(mode)
    return infer_permission_mode(policy)


def start_session(
    project: ResearchProject,
    policy: AgentPolicy,
    *,
    client_id: str | None = None,
    client_version: str | None = None,
    pid: int | None = None,
) -> dict[str, Any]:
    policy.recheck()
    policy_record = ensure_policy_registered(project, policy)
    if policy_record.get("revoked"):
        raise AgentSessionApprovalError("This agent access policy was revoked by the user in Loci.")
    session_id = uuid.uuid4().hex
    now = timestamp()
    declared_client = checked_text(
        client_id
        or (
            policy.delegation["client_id"]
            if isinstance(policy.delegation, dict) and policy.delegation.get("client_id")
            else policy_record.get("client_id") or "mcp-stdio-client"
        ),
        "Client identity",
        128,
    )
    initial_state = "paused" if policy_record.get("paused") else "connected_idle"
    record = {
        "session_id": session_id,
        "project_id": policy.project_id,
        "policy_sha256": policy.content_sha256,
        "bundle_name": policy_record.get("bundle_name", "agent-access"),
        "client_id": declared_client,
        "client_version": checked_text(client_version, "Client version", 64)
        if client_version
        else None,
        "identity_assurance": "declared",
        "permission_mode": policy_record.get("permission_mode", infer_permission_mode(policy)),
        "state": initial_state,
        "private_pid": os.getpid() if pid is None else int(pid),
        "started_at": now,
        "last_heartbeat_at": now,
        "updated_at": now,
        "ended_at": None,
        "current_operation": None,
        "current_target": None,
        "active_job_id": None,
        "active_approval_id": None,
        "tool_calls_count": 0,
        "last_operation": None,
        "last_error": None,
        "disconnect_reason": None,
    }
    with project.connection() as connection:
        connection.execute("BEGIN IMMEDIATE")
        # Older session lists omitted the remote tools for an existing policy.
        # Refresh only the display list, leaving live mode and revocation intact.
        if policy.remote_grants:
            connection.execute(
                "UPDATE metadata SET value=json_set(value, '$.operations', json(?)) WHERE key=?",
                (
                    canonical_json(sorted(policy.operations | policy.remote_tools)),
                    _policy_key(policy.content_sha256),
                ),
            )
        connection.execute(
            "INSERT OR REPLACE INTO metadata VALUES(?,?)",
            (_session_key(session_id), canonical_json(record)),
        )
        _append_event(
            connection,
            kind="session_connected",
            summary=f"MCP client '{declared_client}' connected over stdio.",
            policy_sha256=policy.content_sha256,
            session_id=session_id,
            actor="agent",
        )
    return _public_session(record)


def heartbeat_session(
    project: ResearchProject,
    session_id: str,
    *,
    state: str | None = None,
    current_operation: str | None | object = ...,
    current_target: dict[str, Any] | None | object = ...,
    active_job_id: str | None | object = ...,
    active_approval_id: str | None | object = ...,
    increment_calls: bool = False,
    last_operation: str | None | object = ...,
    last_error: str | None | object = ...,
    write_timeout: float | None = None,
) -> dict[str, Any] | None:
    now = timestamp()
    transaction = (
        project.connection() if write_timeout is None else project.connection(timeout=write_timeout)
    )
    with transaction as connection:
        connection.execute("BEGIN IMMEDIATE")
        row = connection.execute(
            "SELECT value FROM metadata WHERE key=?",
            (_session_key(session_id),),
        ).fetchone()
        if row is None:
            return None
        record = parse_json(row[0])
        if record["state"] in {"disconnected", "interrupted", "failed"}:
            return _public_session(record)
        previous = record.copy()
        policy_row = connection.execute(
            "SELECT value FROM metadata WHERE key=?",
            (_policy_key(record["policy_sha256"]),),
        ).fetchone()
        if policy_row is not None:
            policy_record = parse_json(policy_row[0])
            record["permission_mode"] = policy_record.get(
                "permission_mode", record["permission_mode"]
            )
            if policy_record.get("revoked"):
                record["state"] = "disconnected"
                record["ended_at"] = now
                record["current_operation"] = None
                record["active_approval_id"] = None
                record["disconnect_reason"] = (
                    policy_record.get("revoke_reason") or "Policy revoked by user"
                )
                connection.execute(
                    "INSERT OR REPLACE INTO metadata VALUES(?,?)",
                    (_session_key(session_id), canonical_json(record)),
                )
                return _public_session(record)
            if policy_record.get("paused") and state in {None, "connected_idle"}:
                state = "paused"
            elif not policy_record.get("paused") and record["state"] == "paused" and state is None:
                state = "connected_idle"
        if state is not None:
            if state not in SESSION_STATES:
                raise ValueError("Invalid agent session state")
            record["state"] = state
        if current_operation is not ...:
            record["current_operation"] = current_operation
        if current_target is not ...:
            record["current_target"] = current_target
        if active_job_id is not ...:
            record["active_job_id"] = active_job_id
        if active_approval_id is not ...:
            record["active_approval_id"] = active_approval_id
        if increment_calls:
            record["tool_calls_count"] = int(record.get("tool_calls_count", 0)) + 1
        if last_operation is not ...:
            record["last_operation"] = last_operation
        if last_error is not ...:
            record["last_error"] = last_error
        # Only meaningful transitions should move the activity watermark (and
        # reorder clients). Keep durable liveness even for a quiet MCP client.
        heartbeat_only = record == previous
        record["last_heartbeat_at"] = now
        record["updated_at"] = now
        if heartbeat_only:
            connection.execute(
                "UPDATE metadata SET value=? WHERE key=?",
                (canonical_json(record), _session_key(session_id)),
            )
        else:
            connection.execute(
                "INSERT OR REPLACE INTO metadata VALUES(?,?)",
                (_session_key(session_id), canonical_json(record)),
            )
    return _public_session(record)


def finish_session(
    project: ResearchProject,
    session_id: str,
    *,
    reason: str | None = None,
    failed: bool = False,
) -> dict[str, Any] | None:
    now = timestamp()
    with project.connection() as connection:
        connection.execute("BEGIN IMMEDIATE")
        row = connection.execute(
            "SELECT value FROM metadata WHERE key=?",
            (_session_key(session_id),),
        ).fetchone()
        if row is None:
            return None
        record = parse_json(row[0])
        if record["state"] not in {"disconnected", "interrupted", "failed"}:
            record["state"] = "failed" if failed else "disconnected"
            record["ended_at"] = now
            record["updated_at"] = now
            record["current_operation"] = None
            record["active_approval_id"] = None
            record["disconnect_reason"] = reason or (
                "MCP server exited with an error" if failed else "MCP client disconnected"
            )
            connection.execute(
                "INSERT OR REPLACE INTO metadata VALUES(?,?)",
                (_session_key(session_id), canonical_json(record)),
            )
            _cancel_session_approvals(
                connection, session_id=session_id, reason="Session disconnected before decision"
            )
            _append_event(
                connection,
                kind="session_failed" if failed else "session_disconnected",
                summary=(
                    f"Session '{record['client_id']}' {record['state']}: "
                    f"{record['disconnect_reason']}."
                ),
                policy_sha256=record["policy_sha256"],
                session_id=session_id,
                actor="agent",
            )
    for job in project.list_jobs():
        if job.get("owner") == {
            "policy_sha256": record["policy_sha256"],
            "session_id": session_id,
        } and job.get("state") in {"queued", "running"}:
            cancel_job(project, job["id"])
    return _public_session(record)


def _cancel_session_approvals(
    connection: Any,
    *,
    session_id: str | None = None,
    policy_sha256: str | None = None,
    reason: str,
    new_state: str = "cancelled",
    preserve_explicit: bool = False,
) -> None:
    now = timestamp()
    rows = connection.execute(
        "SELECT key, value FROM metadata WHERE key>=? AND key<?",
        _APPROVAL_BOUNDS,
    ).fetchall()
    for key, raw in rows:
        approval = parse_json(raw)
        if approval.get("state") not in {"pending", "approved"}:
            continue
        if preserve_explicit and approval.get("explicit_approval_required"):
            continue
        if session_id is not None and approval.get("session_id") != session_id:
            continue
        if policy_sha256 is not None and approval.get("policy_sha256") != policy_sha256:
            continue
        approval["state"] = new_state
        approval["updated_at"] = now
        approval["decided_at"] = now
        approval["decision_reason"] = reason
        connection.execute(
            "INSERT OR REPLACE INTO metadata VALUES(?,?)",
            (key, canonical_json(approval)),
        )


def _target_is_stale(
    project: ResearchProject, approval: dict[str, Any], *, verify_sources: bool = False
) -> bool:
    if "targets" in approval and targets_stale(
        project, approval["targets"], verify_sources=verify_sources
    ):
        return True
    source_id = approval.get("source_id")
    expected_source_sha = approval.get("source_sha256")
    if isinstance(source_id, str) and isinstance(expected_source_sha, str):
        try:
            current_source = project.source(source_id)
        except Exception:
            return True
        if current_source.get("sha256") != expected_source_sha:
            return True
    result_id = approval.get("result_id")
    expected_revision = approval.get("revision_hash")
    if isinstance(result_id, str) and isinstance(expected_revision, str):
        try:
            current_result = project.result(result_id, verify_scientific_arrays=False)
        except Exception:
            return True
        if current_result.get("revision_hash") != expected_revision:
            return True
    display_revision = approval.get("display_revision")
    if isinstance(source_id, str) and isinstance(display_revision, int):
        docs = project.documents("display", document_id=source_id)
        current_rev = docs[0]["revision"] if docs else 0
        if current_rev != display_revision:
            return True
    return False


def detach_copied_access(connection: Any) -> None:
    """Keep the audit trail in a saved copy without inheriting live capabilities."""
    now = timestamp()
    reason = "Access stays with the original study. Create a new grant for this copy."
    for bounds in (_POLICY_BOUNDS, _SESSION_BOUNDS):
        rows = connection.execute(
            "SELECT key, value FROM metadata WHERE key>=? AND key<?", bounds
        ).fetchall()
        for key, raw in rows:
            record = parse_json(raw)
            if bounds == _POLICY_BOUNDS:
                record.pop("private_policy_path", None)
                if not record.get("revoked"):
                    record.update(
                        revoked=True,
                        paused=False,
                        revoke_reason=reason,
                        state="disconnected",
                        updated_at=now,
                    )
            elif record.get("state") in LIVE_SESSION_STATES:
                record.update(
                    state="disconnected",
                    ended_at=now,
                    updated_at=now,
                    current_operation=None,
                    active_approval_id=None,
                    disconnect_reason=reason,
                )
                record.pop("private_pid", None)
            else:
                continue
            connection.execute(
                "UPDATE metadata SET value=? WHERE key=?", (canonical_json(record), key)
            )
    _cancel_session_approvals(connection, reason=reason)


def _belongs_to_study(encoded: bytes, project: ResearchProject) -> bool:
    document = parse_json(encoded.decode("utf-8"))
    return isinstance(document, dict) and document.get("project") == {
        "path": str(project.root),
        "id": project.meta["project_id"],
    }


def _discard_revoked_policy(path: Path, expected: str, project: ResearchProject) -> None:
    # Revocation is durable before this best-effort cleanup. Never follow an
    # alias or remove a replacement encountered while checking the digest.
    if os.name == "nt":
        from . import windows_files as files

        with files.directory(path.parent) as parent:
            fd = files.open_regular(parent.fd, path.name, remove=True)
            try:
                files.check_confidential(fd)
                with os.fdopen(fd, "rb", closefd=False) as stream:
                    data = stream.read(MAX_POLICY_BYTES + 1)
                if (
                    len(data) <= MAX_POLICY_BYTES
                    and hashlib.sha256(data).hexdigest() == expected
                    and _belongs_to_study(data, project)
                ):
                    parent.verify()
                    files._delete_on_close(fd)
            finally:
                os.close(fd)
    else:
        encoded, identity = _read_plain_policy(path)
        info = path.lstat()
        if (
            (info.st_dev, info.st_ino) == identity
            and hashlib.sha256(encoded).hexdigest() == expected
            and _belongs_to_study(encoded, project)
        ):
            path.unlink()


def _policy_end_reason(
    record: dict[str, Any], now: datetime, project: ResearchProject
) -> str | None:
    """Check the pinned file and delegation without reopening a study or issuing authority."""
    path = Path(record["private_policy_path"])
    try:
        if os.name == "nt" or (path.is_file() and not path.is_symlink()):
            encoded, _ = _read_plain_policy(path)
            if hashlib.sha256(encoded).hexdigest() == record["policy_sha256"]:
                if not _belongs_to_study(encoded, project):
                    return "Access belongs to another study location."
                if record.get("schema") in INSTRUMENT_SCHEMAS:
                    from .agent_instrument import selection_scope

                    try:
                        scope = selection_scope(project, record.get("instrument_view"))
                    except (ValueError, TypeError, KeyError):
                        return _VIEW_CHANGED
                    if scope != record.get("instrument_selection"):
                        return _VIEW_CHANGED
                if "private_expires_at" in record:
                    expires_at = record["private_expires_at"]
                else:
                    # Older registrations have no deadline. Recover it only
                    # from the verified policy, leaving stored history intact.
                    document = parse_json(encoded.decode("utf-8"))
                    expires_at = (document.get("delegation") or {}).get("expires_at")
                if expires_at is None:
                    return None
                deadline = datetime.fromisoformat(expires_at)
                if deadline.tzinfo is not None:
                    return _ACCESS_EXPIRED if deadline <= now else None
    except (OSError, ValueError, TypeError, AttributeError):
        pass
    return "Policy file was removed or modified on disk"


def reconcile_agent_sessions(
    project: ResearchProject,
    *,
    heartbeat_ttl_seconds: float = DEFAULT_HEARTBEAT_TTL_SECONDS,
) -> None:
    """Reconcile live sessions, policy files, and pending approvals fail-closed."""
    now_dt = datetime.now(UTC)
    now = now_dt.isoformat()
    with project.connection() as connection:
        connection.execute("BEGIN")
        policy_rows = connection.execute(
            "SELECT key, value FROM metadata WHERE key>=? AND key<?",
            _POLICY_BOUNDS,
        ).fetchall()
        session_rows = connection.execute(
            "SELECT key, value FROM metadata WHERE key>=? AND key<?",
            _SESSION_BOUNDS,
        ).fetchall()
        approval_rows = connection.execute(
            "SELECT key, value FROM metadata WHERE key>=? AND key<?",
            _APPROVAL_BOUNDS,
        ).fetchall()

    if not policy_rows and not session_rows and not approval_rows:
        return

    policy_updates: list[tuple[str, dict[str, Any], str | None]] = []
    policies_by_sha: dict[str, dict[str, Any]] = {}
    for key, raw in policy_rows:
        record = parse_json(raw)
        sha = record["policy_sha256"]
        private_path = record.get("private_policy_path")
        if not record.get("revoked") and isinstance(private_path, str):
            reason = _policy_end_reason(record, now_dt, project)
            if reason:
                record["revoked"] = True
                record["paused"] = False
                record["revoke_reason"] = reason
                record["state"] = "disconnected"
                record["updated_at"] = now
                label = record.get("bundle_name", sha[:8])
                policy_updates.append(
                    (
                        key,
                        record,
                        f"Access bundle '{label}' expired."
                        if reason == _ACCESS_EXPIRED
                        else f"Access bundle '{label}' ended because the saved view changed."
                        if reason == _VIEW_CHANGED
                        else f"Policy '{label}' revoked because its file was removed or modified.",
                    )
                )
        policies_by_sha[sha] = record

    session_updates: list[tuple[str, dict[str, Any], str | None]] = []
    for key, raw in session_rows:
        record = parse_json(raw)
        if record.get("state") not in LIVE_SESSION_STATES:
            continue
        policy_rec = policies_by_sha.get(record["policy_sha256"])
        if policy_rec is not None and policy_rec.get("revoked"):
            record["state"] = "disconnected"
            record["ended_at"] = now
            record["updated_at"] = now
            record["current_operation"] = None
            record["active_approval_id"] = None
            record["disconnect_reason"] = policy_rec.get("revoke_reason") or "Policy was revoked"
            session_updates.append(
                (
                    key,
                    record,
                    f"Session '{record['client_id']}' disconnected when access expired."
                    if record["disconnect_reason"] == _ACCESS_EXPIRED
                    else f"Session '{record['client_id']}' disconnected after policy revocation.",
                )
            )
            continue

        pid = record.get("private_pid")
        alive = isinstance(pid, int) and pid > 0 and process_alive(pid)
        last_hb = _parse_iso(record.get("last_heartbeat_at"))
        expired_hb = last_hb is not None and (now_dt - last_hb).total_seconds() > max(
            1.0, float(heartbeat_ttl_seconds)
        )
        if not alive or expired_hb:
            reason = (
                "MCP server process is no longer running"
                if not alive
                else "MCP session heartbeat timed out"
            )
            record["state"] = "interrupted"
            record["ended_at"] = now
            record["updated_at"] = now
            record["current_operation"] = None
            record["active_approval_id"] = None
            record["disconnect_reason"] = reason
            session_updates.append(
                (
                    key,
                    record,
                    f"Session '{record['client_id']}' interrupted ({reason}).",
                )
            )

    approval_updates: list[tuple[str, dict[str, Any], str | None]] = []
    for key, raw in approval_rows:
        approval = parse_json(raw)
        if approval.get("state") not in {"pending", "approved"}:
            continue
        expires_at = _parse_iso(approval.get("expires_at"))
        action_label = approval.get("action_name") or approval.get("operation")
        if expires_at is not None and now_dt >= expires_at:
            approval["state"] = "expired"
            approval["updated_at"] = now
            approval["decided_at"] = now
            approval["decision_reason"] = "Approval request expired before execution"
            approval_updates.append(
                (
                    key,
                    approval,
                    f"Approval for '{action_label}' expired.",
                )
            )
            continue
        if _target_is_stale(project, approval):
            approval["state"] = "stale"
            approval["updated_at"] = now
            approval["decided_at"] = now
            approval["decision_reason"] = "Bound source or result revision changed"
            approval_updates.append(
                (
                    key,
                    approval,
                    f"Approval for '{action_label}' marked stale after target revision change.",
                )
            )

    if not policy_updates and not session_updates and not approval_updates:
        return

    # Filesystem and target checks deliberately run outside the write lock.
    # Never overwrite a concurrent heartbeat, control, or consumed approval
    # with an earlier observation. Cancellations in this transaction also win.
    observed = dict(policy_rows + session_rows + approval_rows)
    with project.connection() as connection:
        connection.execute("BEGIN IMMEDIATE")

        def unchanged(key: str) -> bool:
            return connection.execute(
                "SELECT value FROM metadata WHERE key=?", (key,)
            ).fetchone() == (observed[key],)

        for key, record, summary in policy_updates:
            if not unchanged(key):
                continue
            connection.execute(
                "INSERT OR REPLACE INTO metadata VALUES(?,?)",
                (key, canonical_json(record)),
            )
            expired = record["revoke_reason"] == _ACCESS_EXPIRED
            _cancel_session_approvals(
                connection,
                policy_sha256=record["policy_sha256"],
                reason=_ACCESS_EXPIRED if expired else "Policy was revoked",
                new_state="expired" if expired else "cancelled",
            )
            if summary:
                _append_event(
                    connection,
                    kind="policy_expired" if expired else "policy_revoked",
                    summary=summary,
                    policy_sha256=record["policy_sha256"],
                )
        for key, record, summary in session_updates:
            if not unchanged(key):
                continue
            connection.execute(
                "INSERT OR REPLACE INTO metadata VALUES(?,?)",
                (key, canonical_json(record)),
            )
            _cancel_session_approvals(
                connection,
                session_id=record["session_id"],
                reason=record.get("disconnect_reason") or "Session interrupted",
            )
            if summary:
                _append_event(
                    connection,
                    kind="session_interrupted"
                    if record["state"] == "interrupted"
                    else "session_disconnected",
                    summary=summary,
                    policy_sha256=record["policy_sha256"],
                    session_id=record["session_id"],
                )
        for key, approval, summary in approval_updates:
            if not unchanged(key):
                continue
            connection.execute(
                "INSERT OR REPLACE INTO metadata VALUES(?,?)",
                (key, canonical_json(approval)),
            )
            if summary:
                _append_event(
                    connection,
                    kind=f"approval_{approval['state']}",
                    summary=summary,
                    policy_sha256=approval.get("policy_sha256"),
                    session_id=approval.get("session_id"),
                    approval_id=approval["id"],
                    operation=approval.get("operation"),
                    targets=approval.get("targets"),
                )


def _segmentation_summary(seg: dict[str, Any]) -> dict[str, Any]:
    # Retain the comparison direction, including segment_scalar's bright default.
    summary_seg = {k: seg[k] for k in ("method", "threshold", "min_size") if k in seg}
    if seg.get("method", "components") in ("components", "watershed"):
        summary_seg.setdefault("method", "components")
        summary_seg.setdefault("threshold", "otsu")
        polarity = seg.get("polarity", "bright")
        if polarity in ("bright", "dark"):
            summary_seg["polarity"] = polarity
        if isinstance(seg.get("exclude_border"), bool):
            summary_seg["exclude_border"] = seg["exclude_border"]
    return summary_seg


def _extract_binding(
    workbench: Workbench,
    operation: str,
    request_payload: dict[str, Any],
) -> dict[str, Any]:
    """Extract renderer-safe target bindings and current revisions for an operation."""
    action_name = operation
    inner = request_payload
    if operation in {
        "submit_action",
        "validate_action",
        "inspect_action",
        "workflow_graph_control",
        "workflow_graph_inspect",
        "agent_task_read",
        "agent_task_write",
    } and isinstance(request_payload.get("operation"), str):
        action_name = str(request_payload["operation"])
        if isinstance(request_payload.get("request"), dict):
            inner = request_payload["request"]

    source_id: str | None = None
    source_sha256: str | None = None
    result_id: str | None = None
    revision_hash: str | None = None
    display_revision: int | None = None
    destination_name: str | None = None
    params_summary: dict[str, Any] = {}

    if isinstance(inner.get("source_id"), str):
        source_id = inner["source_id"]
    if isinstance(inner.get("result_id"), str):
        result_id = inner["result_id"]
    if isinstance(inner.get("revision_hash"), str):
        revision_hash = inner["revision_hash"]
    if isinstance(request_payload.get("filename"), str):
        destination_name = Path(request_payload["filename"]).name
    elif isinstance(inner.get("filename"), str):
        destination_name = Path(inner["filename"]).name

    # The remote MCP tools accept only a grant key. The service reconstructs
    # this summary from the immutable staging request after authorization.
    if operation in {"remote_submit", "remote_retrieve", "remote_attach", "remote_cancel"} and (
        isinstance(inner.get("remote"), dict)
    ):
        params_summary["remote"] = inner["remote"]
        params_summary["segmentation"] = _segmentation_summary(inner["segmentation"])

    if operation == "set_source_display":
        if isinstance(inner.get("expected_revision"), int) and not isinstance(
            inner.get("expected_revision"), bool
        ):
            display_revision = int(inner["expected_revision"])
        if isinstance(inner.get("channels"), list):
            params_summary["channels"] = [
                item.get("channel") for item in inner["channels"] if isinstance(item, dict)
            ]
    elif operation == "set_volume_view":
        token = inner.get("expected_live", {})
        display_revision = token.get("display_revision")
        if isinstance(inner.get("patch"), dict):
            params_summary["scene_fields"] = sorted(inner["patch"])

    if result_id is not None:
        try:
            result_rec = workbench.project.result(result_id, verify_scientific_arrays=False)
            if revision_hash is None:
                revision_hash = result_rec["revision_hash"]
            if source_id is None:
                source_id = result_rec["source_id"]
        except Exception:
            pass

    if source_id is not None:
        try:
            source_rec = workbench.project.source(source_id)
            source_sha256 = source_rec["sha256"]
        except Exception:
            pass

    if isinstance(inner.get("selection"), dict):
        sel = inner["selection"]
        params_summary["selection"] = {
            k: sel[k]
            for k in ("x", "y", "width", "height", "c", "z", "z_stop", "t", "level")
            if k in sel
        }
    if isinstance(inner.get("recipe"), dict):
        seg = inner["recipe"].get("segmentation")
        if isinstance(seg, dict) and (
            seg.get("method") == "transmitted_light"
            or {"modality", "diameter_px", "sensitivity", "add_seeds", "remove_seeds"} & seg.keys()
        ):
            from .agent_actions import check_transmitted_light_request

            if action_name not in {
                "run_recipe",
                "preview_recipe",
                "submit_recipe",
                "validate_recipe",
            }:
                raise ValueError("Transmitted light requires a local recipe request")
            check_transmitted_light_request(inner)
            edits = {key: seg[key] for key in ("add_seeds", "remove_seeds")}
            params_summary["segmentation"] = {
                "method": seg["method"],
                "modality": seg["modality"],
                "polarity": seg["polarity"],
                "diameter_px": seg["diameter_px"],
                "sensitivity": seg["sensitivity"],
                "exclude_border": seg["exclude_border"],
                "add_seeds_count": len(edits["add_seeds"]),
                "remove_seeds_count": len(edits["remove_seeds"]),
            }
            if any(edits.values()):
                params_summary["seed_edits_sha256"] = hashlib.sha256(
                    canonical_json(edits).encode()
                ).hexdigest()
            for key in ("measurement_channels", "input_transform", "working_bytes"):
                if key in inner["recipe"]:
                    params_summary[key] = inner["recipe"][key]
        elif isinstance(seg, dict):
            params_summary["segmentation"] = _segmentation_summary(seg)
    from . import agent_zoo

    if action_name in agent_zoo.ACTIONS:
        params_summary.update(agent_zoo.describe_request(action_name, inner))
        for key in (
            "invert",
            "prob_thresh",
            "nms_thresh",
            "box_xyxy",
            "input_channels",
            "planaria_nuclear_confirmed",
            "embryo_membrane_confirmed",
            "declared_stain",
            "declared_specimen",
        ):
            if key in inner:
                params_summary[key] = inner[key]
    if action_name == "cellpose_preview":
        params_summary.update(
            profile_id=inner.get("profile_id"),
            measurement_channels=inner.get("measurement_channels", []),
        )
    if operation == "request_model_setup":
        from .model_guide import cellpose_setup_identity

        params_summary.update(cellpose_setup_identity())
    if action_name == "model_preview":
        if isinstance(inner.get("model_id"), str):
            params_summary["model_id"] = inner["model_id"]
        if isinstance(inner.get("channel_mapping"), list):
            params_summary["channel_mapping"] = [
                {k: item.get(k) for k in ("model_input_index", "model_channel", "source_channel")}
                for item in inner["channel_mapping"][:8]
                if isinstance(item, dict)
            ]
        if isinstance(inner.get("postprocessing"), dict):
            params_summary["postprocessing"] = {
                k: inner["postprocessing"][k]
                for k in (
                    "probability_channel",
                    "threshold",
                    "method",
                    "min_size",
                    "split_height",
                    "exclude_border",
                )
                if k in inner["postprocessing"]
            }
        if isinstance(inner.get("measurement_channels"), list):
            params_summary["measurement_channels"] = list(inner["measurement_channels"][:32])
    elif action_name in ADOPTION_PREVIEWS and isinstance(inner.get("preview_id"), str):
        preview_id = inner["preview_id"]
        params_summary["preview_id"] = preview_id
        if isinstance(inner.get("preview_sha256"), str):
            params_summary["preview_sha256"] = inner["preview_sha256"]
        params_summary["review_requirement"] = "visual-preview-inspection-required"
        with suppress(Exception):
            preview_kind = ADOPTION_PREVIEWS[action_name]
            pdocs = workbench.project.documents("model_preview", document_id=preview_id)
            if pdocs:
                receipt = pdocs[0]["data"]
                psource = receipt.get("source", {})
                if isinstance(psource, dict):
                    if isinstance(psource.get("id"), str) and source_id is None:
                        source_id = psource["id"]
                    if isinstance(psource.get("sha256"), str) and source_sha256 is None:
                        source_sha256 = psource["sha256"]
                    if isinstance(psource.get("selection"), dict):
                        params_summary["selection"] = dict(psource["selection"])
                    if isinstance(psource.get("measurement_channels"), list):
                        params_summary["measurement_channels"] = list(
                            psource["measurement_channels"][:32]
                        )
                    pdisplay = psource.get("display", {})
                    if isinstance(pdisplay, dict) and isinstance(pdisplay.get("png_sha256"), str):
                        params_summary["png_sha256"] = pdisplay["png_sha256"]
                if isinstance(receipt.get("model_id"), str):
                    params_summary["model_id"] = receipt["model_id"]
                pkg = receipt.get("package", {})
                if isinstance(pkg, dict):
                    for key, out_key in (
                        ("id", "package_id"),
                        ("version", "package_version"),
                        ("package_sha256", "package_sha256"),
                    ):
                        if isinstance(pkg.get(key), str):
                            params_summary[out_key] = pkg[key]
                if action_name == "cellpose_adopt":
                    params_summary["profile_id"] = pkg.get("profile_id")
                out = receipt.get("output", {})
                if isinstance(out, dict) and type(out.get("object_count")) is int:
                    params_summary["object_count"] = out["object_count"]
                if isinstance(receipt.get("segmentation_postprocessing"), dict):
                    params_summary["postprocessing"] = dict(receipt["segmentation_postprocessing"])
                # Only the retained cache can provide pixels for native review.
                with workbench.project.connection() as connection:
                    rows = connection.execute(
                        "SELECT json_extract(value, '$.job_id') FROM metadata "
                        "WHERE key>=? AND key<? "
                        "AND json_extract(value, '$.operation')=? "
                        "AND json_extract(value, '$.output.preview.id')=? "
                        "AND json_extract(value, '$.output.preview.preview_sha256')=? "
                        "AND json_extract(value, '$.source_id')=? "
                        "AND json_extract(value, '$.source_sha256')=? LIMIT 2",
                        (
                            *_TASK_PREVIEW_BOUNDS,
                            preview_kind,
                            preview_id,
                            inner.get("preview_sha256"),
                            source_id,
                            source_sha256,
                        ),
                    ).fetchall()
                if len(rows) == 1:
                    params_summary["preview_job_id"] = checked_id(rows[0][0])

    if action_name == "correct_result" and isinstance(inner.get("operations"), list):
        params_summary["edit_count"] = len(inner["operations"])
        params_summary["edit_ops"] = [
            op.get("op") for op in inner["operations"][:5] if isinstance(op, dict)
        ]
    if operation == "review_result":
        req = inner.get("request") if isinstance(inner.get("request"), dict) else inner
        if isinstance(req.get("result_id"), str) and result_id is None:
            result_id = req["result_id"]
            try:
                result_rec = workbench.project.result(result_id, verify_scientific_arrays=False)
                source_id = result_rec["source_id"]
                source_sha256 = result_rec["source_sha256"]
            except Exception:
                pass
        if isinstance(req.get("revision_hash"), str) and revision_hash is None:
            revision_hash = req["revision_hash"]
        if isinstance(req.get("disposition"), str):
            params_summary["disposition"] = req["disposition"]
    if destination_name:
        params_summary["destination_name"] = destination_name

    category = "execution"
    if action_name in {"correct_result", "correct_tracks", "roi_add", "large_result_delete"}:
        category = "correction"
    elif operation in {"set_source_display", "set_volume_view"}:
        category = "display"
    elif operation == "review_result":
        category = "review"
    elif operation in {"export_result", "export_vision_handoff"}:
        category = "export"
    elif operation == "request_model_setup":
        category = "model_setup"

    target_parts = []
    if source_id:
        target_parts.append(f"source {source_id[:8]}")
    if result_id:
        target_parts.append(f"result {result_id[:8]}@{revision_hash[:8] if revision_hash else '?'}")
    if destination_name:
        target_parts.append(f"file '{destination_name}'")
    target_desc = ", ".join(target_parts) if target_parts else "study scope"
    summary = f"{action_name} on {target_desc}"
    if action_name in agent_zoo.ACTIONS and "model_id" in params_summary:
        summary = f"{params_summary['model_id']} on {target_desc}"
    segment = params_summary.get("segmentation", {})
    if segment.get("method") == "transmitted_light":
        summary += (
            f" — transmitted light, {segment['modality'].replace('_', ' ')}, "
            f"{segment['polarity']}, diameter {segment['diameter_px']} px, "
            f"sensitivity {segment['sensitivity']}, "
            f"{'exclude' if segment['exclude_border'] else 'keep'} borders, "
            f"seeds +{segment['add_seeds_count']} / −{segment['remove_seeds_count']}"
        )
    if "remote" in params_summary:
        summary = {
            "remote_submit": "Submit the staged job",
            "remote_retrieve": "Download the remote output",
            "remote_attach": "Attach the unreviewed result",
            "remote_cancel": "Request cancellation",
        }[operation]
    if operation == "request_model_setup":
        summary = "Set up the verified Cellpose-SAM v2 checkpoint"

    return {
        "operation": operation,
        "action_name": action_name,
        "category": category,
        "summary": summary,
        "source_id": source_id,
        "source_sha256": source_sha256,
        "result_id": result_id,
        "revision_hash": revision_hash,
        "display_revision": display_revision,
        "destination_name": destination_name,
        "parameters_summary": params_summary,
        "targets": collect_targets(workbench.project, request_payload),
    }


def require_session_authority(
    project: ResearchProject,
    policy_sha256: str,
    session_id: str | None,
    *,
    connection: Any = None,
    allow_paused: bool = False,
    registered: AgentPolicy | None = None,
) -> None:
    """Check durable authority without consuming another execution approval."""
    if connection is None:
        with project.connection() as conn:
            require_session_authority(
                project,
                policy_sha256,
                session_id,
                connection=conn,
                allow_paused=allow_paused,
                registered=registered,
            )
        return
    row = connection.execute(
        "SELECT value FROM metadata WHERE key=?", (_policy_key(policy_sha256),)
    ).fetchone()
    if registered is not None and row is None:
        raise AgentSessionApprovalError("This access bundle is no longer registered.")
    if row is not None:
        policy = parse_json(row[0])
        if registered is not None:
            _check_instrument_registration(policy, registered)
        if policy.get("revoked") or (policy.get("paused") and not allow_paused):
            raise AgentSessionApprovalError("The agent policy was revoked or paused by the user.")
    if session_id is not None:
        row = connection.execute(
            "SELECT value FROM metadata WHERE key=?", (_session_key(session_id),)
        ).fetchone()
        session = parse_json(row[0]) if row else None
        if (
            session is None
            or session.get("policy_sha256") != policy_sha256
            or session.get("state") not in LIVE_SESSION_STATES
        ):
            raise AgentSessionApprovalError(
                "The agent session is disconnected or interrupted; reconnect."
            )
        if session.get("state") == "paused" and not allow_paused:
            raise AgentSessionApprovalError("The agent session is paused by the user.")


def _expire_approval(connection: Any, key: str, record: dict[str, Any]) -> bool:
    expiry = _parse_iso(record.get("expires_at"))
    if record.get("state") in {"pending", "approved"} and (
        expiry is None or expiry <= datetime.now(UTC)
    ):
        record["state"] = "expired"
        record["updated_at"] = timestamp()
        record["decision_reason"] = "Approval expired before execution"
        connection.execute(
            "INSERT OR REPLACE INTO metadata VALUES(?,?)", (key, canonical_json(record))
        )
        return True
    return False


def check_or_await_approval(
    agent: Any,
    workbench: Workbench,
    operation: str,
    request_payload: dict[str, Any],
    *,
    force_approval: bool = False,
    model_request_key_sha256: str | None = None,
) -> dict[str, Any] | None:
    """Enforce session pause/revocation, permission_mode, and single-use human approvals."""
    project = workbench.project
    policy: AgentPolicy = agent.policy
    session_id: str | None = getattr(agent, "session_id", None)
    wait_seconds = float(getattr(agent, "approval_wait_seconds", DEFAULT_APPROVAL_WAIT_SECONDS))

    tracked = (
        session_id is not None
        or getattr(policy, "permission_mode", None) is not None
        or is_policy_registered(project, policy.content_sha256)
    )
    if (
        force_approval
        and operation == "submit_action"
        and request_payload.get("operation") in ADOPTION_PREVIEWS
        and session_id is None
    ):
        raise AgentSessionApprovalError(
            "Model preview adoption requires a registered session and explicit researcher approval."
        )
    if not tracked:
        if force_approval:
            raise AgentSessionApprovalError("Explicit continuation requires a registered session.")
        return None

    if operation == "job_status":
        # Polling must remain available while scientific publication owns the
        # writer. Authority is freshly read; registration, heartbeat and audit
        # writes belong to lifecycle/execution paths, never a status observation.
        require_session_authority(project, policy.content_sha256, session_id)
        return None

    policy_record = ensure_policy_registered(project, policy)
    require_session_authority(project, policy.content_sha256, session_id)
    if policy_record.get("revoked"):
        raise AgentSessionApprovalError(
            "The active Loci agent policy was revoked by the user; reconnect with a new bundle."
        )
    if policy_record.get("paused"):
        if session_id is not None:
            heartbeat_session(project, session_id, state="paused", current_operation=None)
        raise AgentSessionApprovalError(
            "The Loci agent session is currently paused by the user. "
            "Resume the session in Loci before running operations."
        )

    mode = policy_record.get("permission_mode") or infer_permission_mode(policy)
    binding = _extract_binding(workbench, operation, request_payload)
    if (
        force_approval
        and binding["action_name"] in ADOPTION_PREVIEWS
        and not binding["parameters_summary"].get("preview_job_id")
    ):
        raise AgentSessionApprovalError(
            "Run a fresh model preview with a retained overlay before requesting adoption."
        )
    if force_approval and binding["action_name"] in ADOPTION_PREVIEWS:
        preview_job = project.job(binding["parameters_summary"]["preview_job_id"])
        if (
            preview_job["operation"] != ADOPTION_PREVIEWS[binding["action_name"]]
            or preview_job.get("owner") != agent.job_owner
        ):
            raise AgentSessionApprovalError("The preview belongs to a different policy or session")
    target_info = {
        k: binding[k]
        for k in ("action_name", "source_id", "result_id", "revision_hash", "destination_name")
        if binding.get(k) is not None
    }

    if session_id is not None:
        heartbeat_session(
            project,
            session_id,
            state="executing",
            current_operation=binding["action_name"],
            current_target=target_info,
            active_approval_id=None,
            last_operation=binding["action_name"],
        )

    # A separately granted plan/assessment write only records agent-authored prose.
    # It cannot execute analyses, approve requests, or create scientific reviews.
    if operation in READ_ONLY_TOOLS | METADATA_TOOLS:
        return None

    if mode == "inspect_only":
        with project.connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            require_session_authority(
                project, policy.content_sha256, session_id, connection=connection
            )
            _append_event(
                connection,
                kind="operation_blocked",
                summary=(
                    f"Blocked '{binding['action_name']}' because session is in Inspect-only mode."
                ),
                policy_sha256=policy.content_sha256,
                session_id=session_id,
                operation=operation,
                targets=binding["targets"],
                actor="agent",
            )
        if session_id is not None:
            heartbeat_session(project, session_id, state="connected_idle", current_operation=None)
        raise AgentSessionApprovalError(
            "Operation blocked: the active Loci session is in Inspect-only mode. "
            "Switch the session mode to Ask for approval or Full access in Loci to allow changes."
        )

    if mode == "full_access" and not force_approval:
        with project.connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            require_session_authority(
                project, policy.content_sha256, session_id, connection=connection
            )
            _append_event(
                connection,
                kind="operation_started",
                summary=f"Executing '{binding['summary']}' in Full access mode.",
                policy_sha256=policy.content_sha256,
                session_id=session_id,
                operation=operation,
                targets=binding["targets"],
                actor="agent",
            )
        return None

    # Mode is ask_approval: compute canonical request hash including target revisions.
    request_hash = hashlib.sha256(
        canonical_json(
            {
                "policy_sha256": policy.content_sha256,
                "operation": operation,
                "request": request_payload,
                **(
                    {"request_key_sha256": model_request_key_sha256}
                    if model_request_key_sha256 is not None
                    else {}
                ),
                "targets": sorted(binding["targets"], key=canonical_json),
            }
        ).encode("utf-8")
    ).hexdigest()

    def check_transmitted_light_approval(record):
        if (
            binding["parameters_summary"].get("segmentation", {}).get("method")
            != "transmitted_light"
        ):
            return
        if record.get("request_hash") != request_hash or any(
            canonical_json(record.get(key)) != canonical_json(binding[key])
            for key in ("parameters_summary", "summary", "source_id", "source_sha256")
        ):
            raise AgentSessionApprovalError("Transmitted-light approval parameters changed.")

    approval_id: str | None = None
    now_dt = datetime.now(UTC)
    now = now_dt.isoformat()
    expires_at = (now_dt + timedelta(seconds=DEFAULT_APPROVAL_TTL_SECONDS)).isoformat()
    client_id = policy_record.get("client_id", "local-mcp-client")

    with project.connection() as connection:
        connection.execute("BEGIN IMMEDIATE")
        require_session_authority(project, policy.content_sha256, session_id, connection=connection)
        rows = connection.execute(
            "SELECT key, value FROM metadata WHERE key>=? AND key<? ORDER BY rowid DESC",
            _APPROVAL_BOUNDS,
        ).fetchall()
        for key, raw in rows:
            existing = parse_json(raw)
            if (
                existing.get("policy_sha256") != policy.content_sha256
                or existing.get("operation") != operation
                or existing.get("request_hash") != request_hash
                or existing.get("session_id") != session_id
            ):
                continue
            if (
                model_request_key_sha256 is not None
                and existing.get("state") == "consumed"
                and existing.get("execution_request_key_sha256") == model_request_key_sha256
            ):
                # Recover after approval consumption but before durable job creation.
                return _public_approval(existing)
            if operation == "request_model_setup" and existing.get("state") == "denied":
                raise AgentSessionApprovalError("The researcher denied this model setup request.")
            if _expire_approval(connection, key, existing):
                continue
            if existing.get("state") in {"approved", "pending"}:
                check_transmitted_light_approval(existing)
            if existing.get("state") == "approved":
                if _target_is_stale(project, existing, verify_sources=True):
                    existing["state"] = "stale"
                    existing["updated_at"] = now
                    existing["decision_reason"] = "Target revision changed before consumption"
                    connection.execute(
                        "INSERT OR REPLACE INTO metadata VALUES(?,?)",
                        (key, canonical_json(existing)),
                    )
                    connection.commit()  # Retain the durable refusal when raising below.
                    raise AgentSessionApprovalError(
                        "The approved source or result revision changed before execution; "
                        "request approval again."
                    )
                if _expire_approval(connection, key, existing):
                    continue
                if model_request_key_sha256 is not None:
                    existing["execution_request_key_sha256"] = model_request_key_sha256
                existing["state"] = "consumed"
                existing["consumed_at"] = now
                existing["updated_at"] = now
                connection.execute(
                    "INSERT OR REPLACE INTO metadata VALUES(?,?)",
                    (key, canonical_json(existing)),
                )
                _append_event(
                    connection,
                    kind="approval_consumed",
                    summary=f"Consumed single-use approval for '{binding['summary']}'.",
                    policy_sha256=policy.content_sha256,
                    session_id=session_id,
                    approval_id=existing["id"],
                    operation=operation,
                    targets=binding["targets"],
                    actor="agent",
                )
                return _public_approval(existing)
            if existing.get("state") == "pending":
                if _target_is_stale(project, existing):
                    existing["state"] = "stale"
                    existing["updated_at"] = now
                    existing["decision_reason"] = "Target revision changed while pending"
                    connection.execute(
                        "INSERT OR REPLACE INTO metadata VALUES(?,?)",
                        (key, canonical_json(existing)),
                    )
                    continue
                approval_id = existing["id"]
                if session_id is not None and existing.get("session_id") != session_id:
                    existing["session_id"] = session_id
                    existing["updated_at"] = now
                    connection.execute(
                        "INSERT OR REPLACE INTO metadata VALUES(?,?)",
                        (key, canonical_json(existing)),
                    )
                break

        if approval_id is None:
            approval_id = uuid.uuid4().hex
            approval_record = {
                "id": approval_id,
                "project_id": policy.project_id,
                "policy_sha256": policy.content_sha256,
                "session_id": session_id,
                "client_id": client_id,
                "operation": operation,
                "action_name": binding["action_name"],
                "category": binding["category"],
                "summary": binding["summary"],
                "request_hash": request_hash,
                "source_id": binding["source_id"],
                "source_sha256": binding["source_sha256"],
                "result_id": binding["result_id"],
                "revision_hash": binding["revision_hash"],
                "display_revision": binding["display_revision"],
                "destination_name": binding["destination_name"],
                "parameters_summary": binding["parameters_summary"],
                "targets": binding["targets"],
                "state": "pending",
                "created_at": now,
                "updated_at": now,
                "expires_at": expires_at,
                "decided_at": None,
                "consumed_at": None,
                "decision_reason": None,
                "decided_by": None,
                "explicit_approval_required": force_approval,
            }
            connection.execute(
                "INSERT OR REPLACE INTO metadata VALUES(?,?)",
                (_approval_key(approval_id), canonical_json(approval_record)),
            )
            _append_event(
                connection,
                kind="approval_requested",
                summary=f"Agent requested approval for '{binding['summary']}'.",
                policy_sha256=policy.content_sha256,
                session_id=session_id,
                approval_id=approval_id,
                operation=operation,
                targets=binding["targets"],
                actor="agent",
            )

    if session_id is not None:
        heartbeat_session(
            project,
            session_id,
            state="awaiting_approval",
            current_operation=binding["action_name"],
            current_target=target_info,
            active_approval_id=approval_id,
        )

    deadline = time.monotonic() + max(0.0, wait_seconds)
    while True:
        policy.recheck()
        with project.connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            require_session_authority(
                project, policy.content_sha256, session_id, connection=connection
            )
            pol_row = connection.execute(
                "SELECT value FROM metadata WHERE key=?",
                (_policy_key(policy.content_sha256),),
            ).fetchone()
            app_row = connection.execute(
                "SELECT value FROM metadata WHERE key=?",
                (_approval_key(approval_id),),
            ).fetchone()
            if pol_row is None or app_row is None:
                raise AgentSessionApprovalError("Approval record is no longer available.")
            pol_rec = parse_json(pol_row[0])
            app_rec = parse_json(app_row[0])
            check_transmitted_light_approval(app_rec)
            _expire_approval(connection, _approval_key(approval_id), app_rec)

            if pol_rec.get("revoked"):
                raise AgentSessionApprovalError(
                    "The agent policy was revoked while awaiting approval."
                )
            if pol_rec.get("paused"):
                raise AgentSessionApprovalError(
                    "The agent session was paused while awaiting approval."
                )

            live_mode = pol_rec.get("permission_mode", mode)
            if live_mode == "inspect_only":
                app_rec["state"] = "denied"
                app_rec["updated_at"] = timestamp()
                app_rec["decided_at"] = app_rec["updated_at"]
                app_rec["decision_reason"] = "Session switched to Inspect-only mode"
                connection.execute(
                    "INSERT OR REPLACE INTO metadata VALUES(?,?)",
                    (_approval_key(approval_id), canonical_json(app_rec)),
                )
                raise AgentSessionApprovalError(
                    "Operation blocked: the session was switched to Inspect-only mode."
                )

            if _target_is_stale(
                project,
                app_rec,
                verify_sources=app_rec["state"] == "approved" or live_mode == "full_access",
            ):
                app_rec["state"] = "stale"
                app_rec["updated_at"] = timestamp()
                app_rec["decided_at"] = app_rec["updated_at"]
                app_rec["decision_reason"] = "Bound source or result revision changed while waiting"
                connection.execute(
                    "INSERT OR REPLACE INTO metadata VALUES(?,?)",
                    (_approval_key(approval_id), canonical_json(app_rec)),
                )
                connection.commit()
                raise AgentSessionApprovalError(
                    "The bound source or result revision changed while awaiting approval; "
                    "inspect the updated state and request approval again."
                )

            if (
                live_mode == "full_access"
                and not force_approval
                and (
                    app_rec["state"] == "pending"
                    or (
                        app_rec["state"] == "cancelled"
                        and app_rec.get("decision_reason") == "Policy switched to Full access mode"
                    )
                )
            ):
                app_rec["state"] = "consumed"
                app_rec["updated_at"] = timestamp()
                app_rec["decided_at"] = app_rec["updated_at"]
                app_rec["consumed_at"] = app_rec["updated_at"]
                app_rec["decided_by"] = "human-mode-switch"
                app_rec["decision_reason"] = "Session switched to Full access mode"
                connection.execute(
                    "INSERT OR REPLACE INTO metadata VALUES(?,?)",
                    (_approval_key(approval_id), canonical_json(app_rec)),
                )
                consumed_rec = app_rec
            else:
                consumed_rec = None
                state = app_rec["state"]
                if state == "approved" and _expire_approval(
                    connection, _approval_key(approval_id), app_rec
                ):
                    state = "expired"
                if state == "approved":
                    if model_request_key_sha256 is not None:
                        app_rec["execution_request_key_sha256"] = model_request_key_sha256
                    app_rec["state"] = "consumed"
                    app_rec["consumed_at"] = timestamp()
                    app_rec["updated_at"] = app_rec["consumed_at"]
                    connection.execute(
                        "INSERT OR REPLACE INTO metadata VALUES(?,?)",
                        (_approval_key(approval_id), canonical_json(app_rec)),
                    )
                    _append_event(
                        connection,
                        kind="approval_consumed",
                        summary=f"Approved request '{binding['summary']}' consumed for execution.",
                        policy_sha256=policy.content_sha256,
                        session_id=session_id,
                        approval_id=approval_id,
                        operation=operation,
                        targets=binding["targets"],
                        actor="agent",
                    )
                    consumed_rec = app_rec

        if consumed_rec is not None:
            if session_id is not None:
                heartbeat_session(
                    project,
                    session_id,
                    state="executing",
                    active_approval_id=None,
                )
            return _public_approval(consumed_rec)
        if state == "denied":
            if session_id is not None:
                heartbeat_session(
                    project,
                    session_id,
                    state="connected_idle",
                    current_operation=None,
                    active_approval_id=None,
                )
            raise AgentSessionApprovalError("Operation denied by the user in Loci.")
        if state in {"cancelled", "expired", "stale"}:
            if session_id is not None:
                heartbeat_session(
                    project,
                    session_id,
                    state="connected_idle",
                    current_operation=None,
                    active_approval_id=None,
                )
            raise AgentSessionApprovalError(
                f"Approval request is {state}; inspect current study state before retrying."
            )

        if time.monotonic() >= deadline:
            raise AgentSessionApprovalError(
                "Operation requires human approval in Loci "
                "(request is pending in the Agent Session panel; approve it in Loci and retry)."
            )
        if session_id is not None:
            heartbeat_session(
                project,
                session_id,
                state="awaiting_approval",
                current_operation=binding["action_name"],
                current_target=target_info,
                active_approval_id=approval_id,
            )
        time.sleep(0.05)


def control_agent_session(workbench: Workbench, request: dict[str, Any]) -> dict[str, Any]:
    """Human-only desktop control boundary for agent sessions, modes, and approvals."""
    if not isinstance(request, dict) or "action" not in request:
        raise ValueError("Agent session control requires an action")
    action = request["action"]
    project = workbench.project
    reconcile_agent_sessions(project)
    now = timestamp()

    if action in {"edit_task", "cancel_task"}:
        from .agent_tasks import control_task

        return control_task(workbench, request)

    if action in {"approve_request", "deny_request"}:
        allowed_keys = (
            {"action", "approval_id", "reason", "inspected_preview"}
            if action == "approve_request"
            else {"action", "approval_id", "reason"}
        )
        exact_keys(request, allowed_keys, "agent approval decision")
        approval_id = checked_id(request.get("approval_id"))
        reason = checked_text(
            request.get("reason")
            or (
                "Approved by user in Loci"
                if action == "approve_request"
                else "Denied by user in Loci"
            ),
            "Approval decision reason",
            512,
        )
        with project.connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            row = connection.execute(
                "SELECT value FROM metadata WHERE key=?",
                (_approval_key(approval_id),),
            ).fetchone()
            if row is None:
                raise ValueError("Approval request is not part of this study")
            approval = parse_json(row[0])
            if approval["state"] not in (
                {"pending"} if action == "approve_request" else {"pending", "approved"}
            ):
                raise ValueError(f"Approval request is already {approval['state']}")
            if action == "approve_request" and approval["operation"] == "request_model_setup":
                require_session_authority(
                    project,
                    approval["policy_sha256"],
                    approval["session_id"],
                    connection=connection,
                )
            if action == "approve_request" and approval.get("action_name") in ADOPTION_PREVIEWS:
                import base64

                from .research_task_preview import get_preview

                inspected = request.get("inspected_preview")
                if not isinstance(inspected, dict):
                    raise ValueError(
                        "Approving model preview adoption requires inspected_preview confirmation"
                    )
                exact_keys(
                    inspected,
                    {"preview_id", "preview_sha256", "preview_job_id"},
                    "inspected model preview",
                )
                if set(inspected) != {"preview_id", "preview_sha256", "preview_job_id"}:
                    raise ValueError(
                        "Inspected model preview requires preview_id, preview_sha256, "
                        "and preview_job_id"
                    )
                inspected_pid = checked_id(inspected.get("preview_id"))
                inspected_sha = _sha256_text(inspected.get("preview_sha256"), "preview_sha256")
                inspected_jid = checked_id(inspected.get("preview_job_id"))
                params = approval.get("parameters_summary", {})
                if inspected_pid != params.get("preview_id") or inspected_sha != params.get(
                    "preview_sha256"
                ):
                    raise ValueError(
                        "Inspected preview does not match the pending model adoption request"
                    )
                if inspected_jid != params.get("preview_job_id"):
                    raise ValueError(
                        "Inspected preview job does not match the pending model adoption request"
                    )
                require_session_authority(
                    project,
                    approval["policy_sha256"],
                    checked_id(approval["session_id"]),
                    connection=connection,
                )
                retained = get_preview(project, inspected_jid)["preview"]
                retained_out = retained.get("output", {})
                retained_doc = retained_out.get("preview", {})
                overlay_url = retained_out.get("overlay_png")
                expected_png_sha = (
                    retained_doc.get("source", {}).get("display", {}).get("png_sha256")
                )
                prefix = "data:image/png;base64,"
                if (
                    retained.get("operation") != ADOPTION_PREVIEWS[approval["action_name"]]
                    or project.job(inspected_jid).get("owner")
                    != {
                        "policy_sha256": approval["policy_sha256"],
                        "session_id": approval["session_id"],
                    }
                    or retained.get("adopted") is not False
                    or retained.get("source_id") != approval["source_id"]
                    or retained.get("source_sha256") != approval["source_sha256"]
                    or retained_doc.get("source", {}).get("id") != approval["source_id"]
                    or retained_doc.get("source", {}).get("sha256") != approval["source_sha256"]
                    or expected_png_sha != params.get("png_sha256")
                    or retained_doc.get("id") != inspected_pid
                    or retained_doc.get("preview_sha256") != inspected_sha
                    or not isinstance(overlay_url, str)
                    or not overlay_url.startswith(prefix)
                    or not isinstance(expected_png_sha, str)
                    or not SHA_PATTERN.fullmatch(expected_png_sha)
                ):
                    raise ValueError(
                        "Retained model preview is unavailable or mismatched; "
                        "run and inspect a fresh model preview"
                    )
                png_bytes = base64.b64decode(overlay_url.removeprefix(prefix), validate=True)
                if hashlib.sha256(png_bytes).hexdigest() != expected_png_sha:
                    raise ValueError("Retained model preview overlay PNG failed integrity check")
                if approval["action_name"] == "cellpose_adopt":
                    if (
                        retained_doc.get("preview_job_id") != inspected_jid
                        or inspected_pid != inspected_jid
                    ):
                        raise ValueError("Cellpose receipt belongs to a different preview job")
                    from .research_cellpose import verify_cellpose_review_installation

                    package = retained_doc.get("package")
                    if (
                        not isinstance(package, dict)
                        or retained_doc.get("profile_id") != params.get("profile_id")
                        or package.get("package_sha256") != params.get("package_sha256")
                        or package.get("id") != params.get("package_id")
                    ):
                        raise ValueError("Cellpose checkpoint differs from the requested approval")
                    verify_cellpose_review_installation(
                        workbench, retained_doc, params["profile_id"]
                    )
                else:
                    from .research_models import verify_model_review_installation

                    verify_model_review_installation(workbench, retained_doc)
                approval["inspected_preview"] = {
                    "preview_id": inspected_pid,
                    "preview_sha256": inspected_sha,
                    "preview_job_id": inspected_jid,
                    "png_sha256": expected_png_sha,
                }
            elif action == "approve_request" and "inspected_preview" in request:
                raise ValueError("inspected_preview is only valid for model adoption approvals")
            if action == "approve_request" and _target_is_stale(
                project, approval, verify_sources=True
            ):
                approval["state"] = "stale"
                approval["updated_at"] = now
                approval["decided_at"] = now
                approval["decision_reason"] = (
                    "Bound source or result revision changed before approval"
                )
                connection.execute(
                    "INSERT OR REPLACE INTO metadata VALUES(?,?)",
                    (_approval_key(approval_id), canonical_json(approval)),
                )
                connection.commit()
                raise ValueError(
                    "The target source or result revision changed since this request was created; "
                    "the agent must request approval for the new revision."
                )
            approval["state"] = "approved" if action == "approve_request" else "denied"
            approval["updated_at"] = now
            approval["decided_at"] = now
            approval["decided_by"] = "human"
            approval["decision_reason"] = reason
            connection.execute(
                "INSERT OR REPLACE INTO metadata VALUES(?,?)",
                (_approval_key(approval_id), canonical_json(approval)),
            )
            verb = "approved" if action == "approve_request" else "denied"
            _append_event(
                connection,
                kind="approval_approved" if action == "approve_request" else "approval_denied",
                summary=f"User {verb} '{approval['summary']}'.",
                policy_sha256=approval["policy_sha256"],
                session_id=approval.get("session_id"),
                approval_id=approval_id,
                operation=approval.get("operation"),
                targets=approval.get("targets"),
                actor="human",
            )
        return workbench.snapshot()

    if action == "set_permission_mode":
        exact_keys(
            request, {"action", "policy_sha256", "permission_mode"}, "permission mode update"
        )
        policy_sha = _sha256_text(request.get("policy_sha256"), "policy_sha256")
        mode = request.get("permission_mode")
        if mode not in PERMISSION_MODES:
            raise ValueError("Choose inspect_only, ask_approval or full_access permission mode")
        with project.connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            row = connection.execute(
                "SELECT value FROM metadata WHERE key=?",
                (_policy_key(policy_sha),),
            ).fetchone()
            if row is None:
                raise ValueError("Policy is not registered in this study")
            policy_rec = parse_json(row[0])
            if policy_rec.get("revoked"):
                raise ValueError("Cannot change mode on a revoked policy")
            if policy_rec.get("schema") in RECORD_SCHEMAS and mode != "inspect_only":
                raise ValueError("Saved record access is read-only")
            policy_rec["permission_mode"] = mode
            policy_rec["updated_at"] = now
            connection.execute(
                "INSERT OR REPLACE INTO metadata VALUES(?,?)",
                (_policy_key(policy_sha), canonical_json(policy_rec)),
            )
            session_rows = connection.execute(
                "SELECT key, value FROM metadata WHERE key>=? AND key<?",
                _SESSION_BOUNDS,
            ).fetchall()
            for s_key, s_raw in session_rows:
                s_rec = parse_json(s_raw)
                if s_rec.get("policy_sha256") == policy_sha:
                    s_rec["permission_mode"] = mode
                    s_rec["updated_at"] = now
                    connection.execute(
                        "INSERT OR REPLACE INTO metadata VALUES(?,?)",
                        (s_key, canonical_json(s_rec)),
                    )
            if mode == "full_access":
                _cancel_session_approvals(
                    connection,
                    policy_sha256=policy_sha,
                    reason="Policy switched to Full access mode",
                    preserve_explicit=True,
                )
            if mode == "inspect_only":
                _cancel_session_approvals(
                    connection,
                    policy_sha256=policy_sha,
                    reason="Policy switched to Inspect-only mode",
                    new_state="denied",
                )
            _append_event(
                connection,
                kind="permission_mode_changed",
                summary=f"Changed permission mode to '{mode.replace('_', ' ')}'.",
                policy_sha256=policy_sha,
                actor="human",
            )
        return workbench.snapshot()

    if action in {"pause_session", "resume_session"}:
        exact_keys(request, {"action", "policy_sha256"}, "session pause control")
        policy_sha = _sha256_text(request.get("policy_sha256"), "policy_sha256")
        paused = action == "pause_session"
        with project.connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            row = connection.execute(
                "SELECT value FROM metadata WHERE key=?",
                (_policy_key(policy_sha),),
            ).fetchone()
            if row is None:
                raise ValueError("Policy is not registered in this study")
            policy_rec = parse_json(row[0])
            if policy_rec.get("revoked"):
                raise ValueError("Cannot pause or resume a revoked policy")
            policy_rec["paused"] = paused
            policy_rec["updated_at"] = now
            connection.execute(
                "INSERT OR REPLACE INTO metadata VALUES(?,?)",
                (_policy_key(policy_sha), canonical_json(policy_rec)),
            )
            session_rows = connection.execute(
                "SELECT key, value FROM metadata WHERE key>=? AND key<?",
                _SESSION_BOUNDS,
            ).fetchall()
            for s_key, s_raw in session_rows:
                s_rec = parse_json(s_raw)
                if (
                    s_rec.get("policy_sha256") == policy_sha
                    and s_rec.get("state") in LIVE_SESSION_STATES
                ):
                    s_rec["state"] = "paused" if paused else "connected_idle"
                    s_rec["updated_at"] = now
                    connection.execute(
                        "INSERT OR REPLACE INTO metadata VALUES(?,?)",
                        (s_key, canonical_json(s_rec)),
                    )
            _append_event(
                connection,
                kind="session_paused" if paused else "session_resumed",
                summary=f"User {'paused' if paused else 'resumed'} agent activity.",
                policy_sha256=policy_sha,
                actor="human",
            )
        return workbench.snapshot()

    if action == "stop_job":
        exact_keys(request, {"action", "job_id", "session_id"}, "stop agent job")
        job_id = checked_id(request.get("job_id"))
        session_id = checked_id(request.get("session_id"))
        owner = project.job(job_id).get("owner")
        if not isinstance(owner, dict) or owner.get("session_id") != session_id:
            raise PermissionError("Stop requires a job owned by the selected agent session")
        require_session_authority(project, **owner, allow_paused=True)
        cancel_job(project, job_id)
        with project.connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            _append_event(
                connection,
                kind="job_stopped",
                summary=f"User requested cancellation of job {job_id[:8]}.",
                actor="human",
            )
        return workbench.snapshot()

    if action == "disconnect_session":
        exact_keys(request, {"action", "session_id"}, "disconnect session")
        session_id = checked_id(request.get("session_id"))
        finish_session(project, session_id, reason="Disconnected by user in Loci")
        return workbench.snapshot()

    if action == "revoke_policy":
        exact_keys(request, {"action", "policy_sha256"}, "revoke policy")
        policy_sha = _sha256_text(request.get("policy_sha256"), "policy_sha256")
        private_path: str | None = None
        with project.connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            row = connection.execute(
                "SELECT value FROM metadata WHERE key=?",
                (_policy_key(policy_sha),),
            ).fetchone()
            if row is None:
                raise ValueError("Policy is not registered in this study")
            policy_rec = parse_json(row[0])
            private_path = policy_rec.get("private_policy_path")
            policy_rec["revoked"] = True
            policy_rec["paused"] = False
            policy_rec["revoke_reason"] = "Revoked by user in Loci"
            policy_rec["state"] = "disconnected"
            policy_rec["updated_at"] = now
            connection.execute(
                "INSERT OR REPLACE INTO metadata VALUES(?,?)",
                (_policy_key(policy_sha), canonical_json(policy_rec)),
            )
            session_rows = connection.execute(
                "SELECT key, value FROM metadata WHERE key>=? AND key<?",
                _SESSION_BOUNDS,
            ).fetchall()
            for s_key, s_raw in session_rows:
                s_rec = parse_json(s_raw)
                if (
                    s_rec.get("policy_sha256") == policy_sha
                    and s_rec.get("state") in LIVE_SESSION_STATES
                ):
                    s_rec["state"] = "disconnected"
                    s_rec["ended_at"] = now
                    s_rec["updated_at"] = now
                    s_rec["current_operation"] = None
                    s_rec["active_approval_id"] = None
                    s_rec["disconnect_reason"] = "Policy revoked by user in Loci"
                    connection.execute(
                        "INSERT OR REPLACE INTO metadata VALUES(?,?)",
                        (s_key, canonical_json(s_rec)),
                    )
            _cancel_session_approvals(
                connection,
                policy_sha256=policy_sha,
                reason="Policy revoked by user in Loci",
            )
            bundle_label = policy_rec.get("bundle_name", policy_sha[:8])
            _append_event(
                connection,
                kind="policy_revoked",
                summary=f"User revoked access bundle '{bundle_label}'.",
                policy_sha256=policy_sha,
                actor="human",
            )
        if isinstance(private_path, str):
            with suppress(OSError, ValueError):
                _discard_revoked_policy(Path(private_path), policy_sha, project)
        for job in project.list_jobs():
            if job.get("owner", {}).get("policy_sha256") == policy_sha and job.get("state") in {
                "queued",
                "running",
            }:
                cancel_job(project, job["id"])
        return workbench.snapshot()

    raise ValueError(f"Unsupported agent session control action: {action}")


def record_agent_activity(agent, operation, arguments, response, *, failed=False):
    """Audit MCP outcomes except read-only status polls; never save raw arguments/errors."""
    if agent.session_id is None or operation == "job_status":
        return
    if operation not in READ_ONLY_TOOLS | APPROVAL_GATED_TOOLS | METADATA_TOOLS:
        return
    project = getattr(agent, "_session_project", None) or ResearchProject(agent.policy.project_path)
    action = arguments.get("operation", operation) if isinstance(arguments, dict) else operation
    instrument = (
        action in (INSTRUMENT_ACTION, PLATE_ASSAY_ACTION)
        and agent.policy.instrument_only
        and action in agent.policy.actions
    )
    # Operation names come from the registered tool/action inventory, never free-form prose.
    if not isinstance(action, str) or (
        action not in ACTION_NAMES
        and not instrument
        and action not in READ_ONLY_TOOLS | APPROVAL_GATED_TOOLS | METADATA_TOOLS
    ):
        action = operation
    targets = []
    if not failed:
        targets = collect_targets(project, arguments)
        body = response.get("structuredContent") or response.get("structured_content")
        if not isinstance(body, dict):
            for block in response.get("content", []):
                if isinstance(block, dict) and block.get("type") == "text":
                    try:
                        candidate = parse_json(block.get("text", ""))
                    except (ValueError, TypeError):
                        continue
                    if isinstance(candidate, dict):
                        body = candidate
                        break
        if isinstance(body, dict):
            targets = response_targets(project, body) + targets
        targets = list({canonical_json(target): target for target in targets}.values())[
            :MAX_TARGETS
        ]
    subject = action
    if instrument:
        # Prepared is the last status we can guarantee before the final authority
        # check. A late refusal is a separate event, never a claim of delivery.
        subject = "source check"
        if operation == "inspect_action":
            subject = (
                "saved plate assay page"
                if action == PLATE_ASSAY_ACTION
                else "saved plate comparison"
                if agent.policy.instrument_view.get("scope")
                else "selected measurements"
            )
        kind = "operation_failed" if failed else "operation_inspected"
        verb = "Withheld" if failed else "Prepared"
    elif failed:
        kind, verb = "operation_failed", "Failed"
    elif operation in {"submit_action", "submit_recipe", "remote_submit"}:
        kind, verb = "operation_submitted", "Submitted"
    elif operation in {"validate_action", "validate_recipe"}:
        kind, verb = "operation_proposed", "Validated proposal for"
    elif operation in READ_ONLY_TOOLS:
        kind, verb = "operation_inspected", "Inspected"
    else:
        kind, verb = "operation_completed", "Completed call to"
    with project.connection() as connection:
        connection.execute("BEGIN IMMEDIATE")
        _append_event(
            connection,
            kind=kind,
            summary=f"{verb} {subject}.",
            policy_sha256=agent.policy.content_sha256,
            session_id=agent.session_id,
            operation=action,
            actor="agent",
            targets=targets,
        )


def reconcile_agent_activity(project):
    """Recover terminal outcomes from durable owned jobs, with idempotent event insertion."""
    for job in project.list_jobs():
        owner = job.get("owner")
        if not isinstance(owner, dict) or job["state"] not in {
            "succeeded",
            "failed",
            "cancelled",
            "interrupted",
        }:
            continue
        marker = f"agent-job-outcome:{job['id']}"
        with project.connection() as connection:
            if connection.execute("SELECT 1 FROM metadata WHERE key=?", (marker,)).fetchone():
                continue
        targets = [{"kind": "job", "id": job["id"]}]
        # The durable job remains inspectable after a dependency is removed.
        with suppress(ValueError, OSError, KeyError):
            targets.extend(collect_targets(project, job.get("request", {})))
        if job["state"] == "succeeded":
            for identity in job.get("result_ids", []):
                targets.extend(collect_targets(project, {"result_id": identity}))
            from .research_task_preview import get_preview

            # Cache eviction never implies recomputation or result publication.
            with suppress(ValueError, OSError, KeyError):
                output = get_preview(project, job["id"])["preview"]["output"]
                targets.extend(response_targets(project, output))
        targets = list({canonical_json(target): target for target in targets}.values())[
            :MAX_TARGETS
        ]
        with project.connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            if connection.execute("SELECT 1 FROM metadata WHERE key=?", (marker,)).fetchone():
                continue
            # Succeeded previews have no published result; only their job is a target.
            kind = "operation_completed" if job["state"] == "succeeded" else "operation_failed"
            _append_event(
                connection,
                kind=kind,
                summary=f"Job {job['id'][:8]} {job['state']}.",
                policy_sha256=owner.get("policy_sha256"),
                session_id=owner.get("session_id"),
                operation=job["operation"],
                actor="agent",
                targets=targets,
            )
            connection.execute(
                "INSERT INTO metadata VALUES(?,?)",
                (marker, canonical_json({"job_id": job["id"], "state": job["state"]})),
            )


def _public_policy(record: dict[str, Any]) -> dict[str, Any]:
    public = {key: value for key, value in record.items() if not key.startswith("private_")}
    # Expiry is useful to the operator. Never forward the private document,
    # invalid raw text, or infer an unlimited grant from legacy missing data.
    public.pop("expires_at", None)
    if "private_expires_at" in record:
        value = record["private_expires_at"]
        if value is None:
            public["expires_at"] = None
        elif (deadline := _parse_iso(value)) is not None:
            public["expires_at"] = deadline.isoformat()
    return public


def _public_session(record: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in record.items() if not key.startswith("private_")}


def _public_approval(record: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in record.items() if not key.startswith("private_")}


def agent_sessions_snapshot(project: ResearchProject) -> dict[str, Any]:
    """Return the renderer-safe snapshot of agent policies, live sessions, approvals, and events."""
    reconcile_agent_sessions(project)
    reconcile_agent_activity(project)
    from .agent_tasks import task_snapshot

    with project.connection() as connection:
        # Keep the displayed clients and decisions on the same SQLite read
        # snapshot even when an MCP process submits or consumes an approval.
        connection.execute("BEGIN")
        policies = [
            _public_policy(parse_json(row[0]))
            for row in connection.execute(
                "SELECT value FROM metadata WHERE key>=? AND key<? ORDER BY rowid DESC",
                _POLICY_BOUNDS,
            )
        ]
        sessions = [
            _public_session(parse_json(row[0]))
            for row in connection.execute(
                "SELECT value FROM metadata WHERE key>=? AND key<? ORDER BY rowid DESC",
                _SESSION_BOUNDS,
            )
        ]
        approvals = [
            _public_approval(parse_json(row[0]))
            for row in connection.execute(
                "SELECT value FROM metadata WHERE key>=? AND key<? ORDER BY rowid DESC",
                _APPROVAL_BOUNDS,
            )
        ]
        events = [
            parse_json(row[0])
            for row in connection.execute(
                "SELECT value FROM metadata WHERE key>=? AND key<? ORDER BY key DESC LIMIT 50",
                _EVENT_BOUNDS,
            )
        ]

    jobs = project.list_jobs()
    for session in sessions:
        owned = [
            job
            for job in jobs
            if job.get("owner")
            == {"policy_sha256": session["policy_sha256"], "session_id": session["session_id"]}
        ]
        session["owned_job_ids"] = [job["id"] for job in owned]
        session["recent_result_ids"] = list(
            dict.fromkeys(
                result_id
                for job in sorted(owned, key=lambda item: item.get("finished_at") or "")
                if job["state"] == "succeeded"
                for result_id in job.get("result_ids", [])
            )
        )

    live_sessions = [s for s in sessions if s.get("state") in LIVE_SESSION_STATES]
    pending_approvals = [a for a in approvals if a.get("state") == "pending"]
    active_policies = [p for p in policies if not p.get("revoked")]

    sessions_by_policy: dict[str, list[dict[str, Any]]] = {}
    for session in sessions:
        sessions_by_policy.setdefault(session["policy_sha256"], []).append(session)

    for policy in policies:
        sha = policy["policy_sha256"]
        pol_sessions = sessions_by_policy.get(sha, [])
        pol_live = [s for s in pol_sessions if s.get("state") in LIVE_SESSION_STATES]
        if policy.get("revoked"):
            policy["state"] = "disconnected"
        elif pol_live:
            policy["state"] = pol_live[0]["state"]
        elif pol_sessions:
            policy["state"] = pol_sessions[0]["state"]
        else:
            policy["state"] = "configuration_ready"

    # Determine aggregate status truthfully: configuration_ready is never a connected client.
    if any(s.get("state") == "awaiting_approval" for s in live_sessions) or pending_approvals:
        status = "awaiting_approval"
    elif any(s.get("state") == "executing" for s in live_sessions):
        status = "executing"
    elif any(s.get("state") == "paused" for s in live_sessions) or (
        not live_sessions and any(p.get("paused") for p in active_policies)
    ):
        status = "paused"
    elif any(s.get("state") == "connected_idle" for s in live_sessions):
        status = "connected_idle"
    elif any(p["state"] == "configuration_ready" for p in active_policies):
        status = "configuration_ready"
    elif any(p["state"] == "interrupted" for p in active_policies):
        status = "interrupted"
    elif any(p["state"] == "failed" for p in active_policies):
        status = "failed"
    elif sessions:
        status = "disconnected"
    else:
        status = "none"

    return {
        "schema": SESSION_SNAPSHOT_SCHEMA,
        "status": status,
        "connected_count": len(live_sessions),
        "pending_approval_count": len(pending_approvals),
        "policies": policies,
        "sessions": sessions,
        "approvals": approvals,
        "events": events,
        "capability_map": capability_map(),
        "tasks": task_snapshot(project),
    }
