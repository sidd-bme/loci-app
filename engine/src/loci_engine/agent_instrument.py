"""Read the granted saved selection. A client cannot pick another reading or file."""

from __future__ import annotations

from pathlib import Path

from . import instrument_runs as runs
from .agent_policy import (
    INSTRUMENT_ACTION,
    PLATE_ASSAY_ACTION,
    PLATE_ASSAY_SCHEMA,
    PLATE_GROUPS_SCHEMA,
    check_instrument_pin,
)
from .file_fingerprint import signature
from .instrument_observations import (
    ASSAY_DEFAULT_PAGE,
    ASSAY_MAX_LIMIT,
    ASSAY_MAX_OFFSET,
    MAX_LIMIT,
    assay_page,
    observations,
    plate_comparison,
)
from .instrument_plate import saved_frame
from .nanodrop_reader import MAX_BYTES, MAX_POINTS_PER_TRACE
from .quantitative import integer

DEFAULT_PAGE = 50


def _bounds(pin):
    if pin.get("scope") == "plate-assay":
        return ASSAY_MAX_OFFSET, ASSAY_MAX_LIMIT, ASSAY_DEFAULT_PAGE
    return MAX_POINTS_PER_TRACE - 1, MAX_LIMIT, DEFAULT_PAGE


def request_schema(pin):
    fields = {k: {"const": v} for k, v in pin.items()}
    if pin.get("scope") != "plate-groups":
        last, maximum, _ = _bounds(pin)
        fields.update(
            offset={"type": "integer", "minimum": 0, "maximum": last},
            limit={"type": "integer", "minimum": 1, "maximum": maximum},
        )
    return {
        "type": "object",
        "properties": fields,
        "required": list(pin),
        "additionalProperties": False,
    }


def authorize(agent, operation, request, mode):
    policy = agent.policy
    pin = policy.instrument_view
    groups = policy.schema == PLATE_GROUPS_SCHEMA
    assay = policy.schema == PLATE_ASSAY_SCHEMA
    optional = set() if groups else {"offset", "limit"}
    if (
        not agent.session_id
        or mode not in (None, "read")
        or operation != (PLATE_ASSAY_ACTION if assay else INSTRUMENT_ACTION)
        or operation not in policy.actions
        or not isinstance(request, dict)
        or not pin
        or not set(pin) <= set(request) <= set(pin) | optional
        or any(request[k] != v for k, v in pin.items())
    ):
        raise PermissionError("Choose the saved instrument comparison granted to this session")
    # Equality alone would also accept true or 1.0 as integer revision 1.
    scope = "plate-assay" if assay else "plate-groups" if groups else None
    check_instrument_pin({k: request[k] for k in pin}, scope=scope)
    policy.require_disclosure("measurements")
    agent._recheck_session()
    if groups:
        return dict(pin)
    last, maximum, default = _bounds(pin)
    return {
        **pin,
        "offset": integer(request.get("offset", 0), "offset", 0, last),
        "limit": integer(request.get("limit", default), "limit", 1, maximum),
    }


def _selection(project, pin):
    scope = pin.get("scope") if isinstance(pin, dict) else None
    check_instrument_pin(pin, scope=scope)
    record = runs._saved(project, pin["sha256"], pin["revision"])["data"]
    if record["view_sha256"] != pin["view_sha256"] or not record["private_files"]:
        raise ValueError("Reopen the original saved instrument view.")
    if scope == "plate-groups" and "reference_group" not in record["view"]:
        raise ValueError("Save a comparison of two well groups first.")
    if scope == "plate-assay" and "assay" not in record["view"]:
        raise ValueError("Save an endpoint plate assay first.")
    return record


def selection_scope(project, pin):
    """For the local operator's connection controls. Never send the run catalog to MCP."""
    record = _selection(project, pin)
    view, identity = record["view"], record["identity"]
    signal = (
        {"signal": view["signal"], "settings": identity["signals"][view["signal"] - 1]}
        if "signals" in identity
        else {}
    )
    if pin.get("scope") == "plate-assay":
        assay = view["assay"]
        return {
            "assay": True,
            "wells": len(assay["wells"]),
            "omitted": sum(w["omit"] for w in assay["wells"]),
            "signal": assay["signal"],
            "unit": assay["unit"],
            "background": assay["background"],
            "weighting": assay["weighting"],
            **signal,
        }
    if pin.get("scope") == "plate-groups":
        return {
            "reference_group": view["reference_group"],
            "round": saved_frame(view) + 1 if identity["lengths"][0] else None,
            "wells": sum(len(g["wells"]) for g in view["groups"].values()),
            "omitted": sum(len(g["omit"]) for g in view["groups"].values()),
            **signal,
        }
    return {
        "reading": view["reading"],
        "compare": view["compare"],
        "plate_size": len(identity["lengths"]) if "plate" in identity["members"] else None,
        **({"trace": view["trace"]} if "trace" in view else {}),
        **signal,
    }


def selection_identity(project, pin):
    """Private guard across the worker and audit. The read worker hashes all original bytes."""
    record = _selection(project, pin)
    return {
        path: signature(path, MAX_BYTES) for path in map(Path, record["private_files"].values())
    }


def verified(project, pin):
    identity = selection_identity(project, pin)
    data, view = runs.load(project, pin["sha256"], pin["revision"])
    if (
        runs._public(data.identity, view)["view_sha256"] != pin["view_sha256"]
        or identity != data.signatures
        or identity != selection_identity(project, pin)
    ):
        raise ValueError("The instrument selection changed.")
    return data, view


def read_page(policy, project, request):
    pin = policy.instrument_view
    data, view = verified(project, pin)
    if policy.schema == PLATE_ASSAY_SCHEMA:
        values = assay_page(data, view, offset=request["offset"], limit=request["limit"])
    elif policy.schema == PLATE_GROUPS_SCHEMA:
        values = plate_comparison(data, view)
    else:
        values = observations(data, view, offset=request["offset"], limit=request["limit"])
    if selection_identity(project, pin) != data.signatures:
        raise ValueError("The instrument selection changed.")
    return {"instrument_view": pin, "measurements": values}
