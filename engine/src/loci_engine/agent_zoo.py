"""An explicit installed-model grant never permits installing a model or changing the field."""

from __future__ import annotations

import hashlib
from dataclasses import dataclass, field
from functools import cache
from typing import TYPE_CHECKING

from . import agent_volume_models as volumes
from . import agent_zoo_native as native
from .agent_zoo_spec import (
    ACTIONS,
    COMPARE,
    NATIVE_TASKS,
    PAINT,
    PREDICT,
    PREVIEWS,
    PROMPTS,
    SCORE,
    TASKS,
)
from .research_project import canonical_json
from .zoo_specialists import SPECIMENS, profile

if TYPE_CHECKING:
    from .agent_policy import AgentPolicy

TRACKER = "trackastra-general-2d"
MARKER = "nimbus-v1"
PAINTING = "deepprofiler-cell-painting-v1"
PREFIX = "zoo/"
MAX_MODELS = 8
DECLARATIONS = {
    **volumes.DECLARATIONS,
    **SPECIMENS,
    MARKER: "single-field-multiplex",
    PAINTING: "cell-painting",
    "care-planaria-3d": "planaria-nuclear-fluorescence",
    "mouse-embryo-live-3d": "live-mouse-embryo-membrane",
    "stardist-2d-versatile-he": "hematoxylin-eosin",
    "instanseg-brightfield-nuclei": "hematoxylin-eosin",
}


def operations(model_id):
    if model_id in native.ACTIONS:
        actions = native.ACTIONS[model_id]
        return (*actions, PROMPTS) if "microsam_preview" in actions else actions
    if model_id == PAINTING:
        return (PAINT,)
    if model_id == MARKER:
        return (SCORE,)
    if profile(model_id).family == "tracking":
        return (COMPARE,)
    return (PREDICT,)


def identity(model_id, *, installed):
    from .zoo_specialists import status

    if model_id in native.ACTIONS:
        return native.identity(model_id, installed=installed)
    model = profile(model_id)
    if installed and not status(model_id)["ready"]:
        raise ValueError(f"Set up {model.name} in Model Zoo before sharing it.")
    return model.checkpoint.sha256


def catalog_bindings():
    return {name: [m.copy() for m in entries] for name, entries in _catalog().items()}


@cache
def _catalog():
    """Desktop admission choices. No runtime check or weight access while browsing."""
    from .zoo_specialists import registry

    return {
        name: [
            {
                "id": model_id,
                "sha256": identity(model_id, installed=False),
                **({"declaration": DECLARATIONS[model_id]} if model_id in DECLARATIONS else {}),
            }
            for model_id in (*registry(), *native.ACTIONS)
            if name in operations(model_id)
        ]
        for name in sorted(ACTIONS)
    }


def describe_request(operation, request):
    """Only allow a known registry identity into an approval or activity label."""
    options = _catalog().get(operation, ())
    key = request.get("model_id")
    if key is None and len(options) == 1:
        key = options[0]["id"]
    for option in options:
        if option["id"] == key:
            return {"model_id": key, "checkpoint_sha256": option["sha256"]}
    return {}


def runtime():
    """Pin the whole numerical contract under the existing runtime policy grammar."""
    from .agent_policy import _RUNTIME_KEYS
    from .cpu_torch import local_pair
    from .instanseg_spec import EXPECTED_TORCH_GIT_VERSION, REQUIRED_RUNTIME_VERSIONS
    from .workbench import runtime_record

    record = runtime_record()
    contract = [list(local_pair()), EXPECTED_TORCH_GIT_VERSION, dict(REQUIRED_RUNTIME_VERSIONS)]
    record["backend"] = "zoo-cpu:" + hashlib.sha256(canonical_json(contract).encode()).hexdigest()
    return {key: record[key] for key in _RUNTIME_KEYS}


def minimum_memory(model_id):
    if model_id in volumes.DECLARATIONS:
        return volumes.MEMORY_BYTES
    return (
        2
        if model_id
        in {
            "plantseg-ovules-ds1x",
            "scratch-unet-v3-seed42",
            "trailmap-axon-210409",
            "enteric-hu-v4-1",
        }
        or model_id.startswith("micro-sam-vit-l-")
        else 1
    ) * 1024**3


def validate_grants(grants, *, memory, study):
    """Bind exact versions displayed in the desktop, including user declarations."""
    if type(grants) is not list or len(grants) > MAX_MODELS:
        raise ValueError("Choose up to eight installed models.")
    if grants and memory < 1024**3:
        raise ValueError("Give image models at least 1 GiB of memory.")
    packages = []
    actions = set()
    seen = set()
    for grant in grants:
        if type(grant) is not dict or type(grant.get("id")) is not str:
            raise ValueError("Choose a Model Zoo entry.")
        model_id = grant["id"]
        if memory < minimum_memory(model_id):
            minimum = minimum_memory(model_id) // 1024**3
            raise ValueError(f"Give this image model at least {minimum} GiB of memory.")
        if model_id in seen:
            raise ValueError("Select each model once.")
        seen.add(model_id)
        digest = identity(model_id, installed=False)
        exact = {"id": model_id, "sha256": digest}
        if model_id in DECLARATIONS:
            if study:
                raise ValueError("Confirm this specimen for one image at a time.")
            exact["declaration"] = DECLARATIONS[model_id]
        if grant != exact:
            raise ValueError("The chosen model version or specimen declaration changed.")
        if identity(model_id, installed=True) != digest:
            raise ValueError("The installed checkpoint changed.")
        packages.append({"id": PREFIX + model_id, "sha256": digest})
        actions.update(operations(model_id))
    if actions & PREVIEWS:
        actions.add("task_preview_get")
    return packages, actions


def approved_actions(policy):
    """Return capabilities, never filenames, and only for explicitly disclosed metadata."""
    if "agent_metadata" not in policy.disclosures:
        return None
    granted = {}
    for package, digest in policy.model_packages:
        if not package.startswith(PREFIX):
            continue
        model_id = package[len(PREFIX) :]
        if digest != identity(model_id, installed=False):
            continue
        for op in operations(model_id):
            if op in policy.actions:
                granted[model_id] = op
                break
    if "model_preview" in policy.actions:
        from .research_models import NUCLEI_MODEL_PACKAGE_ID, NUCLEI_MODEL_PACKAGE_SHA256

        if (NUCLEI_MODEL_PACKAGE_ID, NUCLEI_MODEL_PACKAGE_SHA256) in policy.model_packages:
            granted["bioimageio-nuclei-boundary-onnx"] = "model_preview"
    if "tissue_model_preview" in policy.actions:
        from .tissue_model_profiles import PUMA_PROFILE_ID, puma_profile

        pin = puma_profile()["model"]
        if (pin["artifact_id"], pin["sha256"]) in policy.model_packages:
            granted[PUMA_PROFILE_ID] = "tissue_model_preview"
    if policy.cellpose_scope and "cellpose_preview" in policy.actions:
        from .agent_cellpose import granted_checkpoint

        granted[granted_checkpoint(policy.cellpose_scope).profile_id] = "cellpose_preview"
    return granted


def require_profile(policy, model_id, operation):
    from .agent_policy import DISCLOSURES

    if (
        not policy.disclosures >= DISCLOSURES
        or not policy.delegation
        or policy.delegation["result_scope"] != "granted-sources"
        or operation not in policy.actions
        or operation not in operations(model_id)
    ):
        raise PermissionError("Use the exact model and action granted for this study.")
    policy.require_model({"id": PREFIX + model_id, "sha256": identity(model_id, installed=False)})
    policy.require_runtime(runtime())
    if model_id == PAINTING:
        if len(policy.sources) != 1 or next(iter(policy.sources.values())).c != tuple(range(5)):
            raise PermissionError("Share all five channels of the Cell Painting field.")
    elif model_id in DECLARATIONS and (
        len(policy.sources) != 1 or len(next(iter(policy.sources.values())).c) != 1
    ):
        raise PermissionError("A specimen declaration requires a single image and channel.")
    if policy.memory_bytes < minimum_memory(model_id):
        raise PermissionError("The model exceeds the granted memory budget.")


def field_requests(policy, workbench, granted):
    """Offer the exact field already disclosed in this page of analysis_context.

    Never pick among sources, channels, planes or gel polarities, nor crop a
    larger grant to a model shape. Validation and submission still check the
    live session and the full policy. Do not read pixels or weights here.
    """
    from .specialist_workbench import resolve

    if (
        len(policy.sources) != 1
        or PREDICT not in granted.values()
        or not {"validate_action", "submit_action"} <= set(policy.operations)
    ):
        return []
    grant = next(iter(policy.sources.values()))
    if len(grant.t) != 1 or len(grant.c) != 1 or grant.level != (0,) or not grant.z:
        return []
    source = workbench.project.source(grant.source_id)
    x, y, width, height = grant.crop
    selection = dict(
        x=x, y=y, width=width, height=height, level=0, c=grant.c[0], t=grant.t[0], z=grant.z[0]
    )
    if len(grant.z) > 1:
        if grant.z != tuple(range(grant.z[0], grant.z[0] + len(grant.z))):
            return []
        selection["z_stop"] = grant.z[-1] + 1
    if not grant.allows(selection, []):
        return []
    requests = []
    for model_id, operation in granted.items():
        if operation != PREDICT or profile(model_id).family == "gel":
            continue
        request = {
            "source_id": grant.source_id,
            "source_sha256": grant.sha256,
            "series": source["metadata"].get("selected_series"),
            "selection": dict(selection),
            "model_id": model_id,
            "invert": False,
        }
        if model_id in DECLARATIONS:
            key = "declared_specimen" if model_id in SPECIMENS else "declared_stain"
            request[key] = DECLARATIONS[model_id]
        try:
            require_profile(policy, model_id, operation)
            resolve(workbench, request)
        except (ValueError, PermissionError):
            # A grant can include other models or cover more than one tile.
            # A missing draft must not hide the grant or even imply a match.
            continue
        requests.append(request)
    return requests


def authorize(agent, workbench, operation, request):
    policy = agent.policy
    if not agent.session_id:
        raise PermissionError("Connect a local assistant before running an image model.")
    agent._recheck_session()
    if operation in NATIVE_TASKS:
        model_id = native.authorize(agent, workbench, operation, request)
        require_profile(policy, model_id, operation)
        return
    if operation == PROMPTS:
        require_profile(policy, request["model_id"], PROMPTS)
        policy.source_grant(workbench.project, request["source_id"])
        return
    if operation == PAINT:
        from .cell_painting import channel_order

        require_profile(policy, PAINTING, operation)
        grant = next(iter(policy.sources.values()))
        source = workbench.project.source(grant.source_id)
        order = channel_order(request["channel_indices"])
        if order != painting_grant(workbench, source, grant.crop, grant.t, grant.z, grant.level):
            raise PermissionError("Use the declared DNA, RNA, ER, AGP, Mito channel order.")
        return
    if operation == SCORE:
        require_profile(policy, MARKER, operation)
        grant = next(iter(policy.sources.values()))
        source = workbench.project.source(grant.source_id)
        dims = source["metadata"]["dimensions"]
        if (
            request["single_field_dataset"] is not True
            or grant.c != (request["channel"],)
            or grant.crop != (0, 0, dims["x"], dims["y"])
        ):
            raise PermissionError("Use the granted marker on the complete single field.")
        return
    if operation == COMPARE:
        require_profile(policy, TRACKER, operation)
        if request["limit"] > 25:
            raise ValueError("Compare up to 25 links at a time.")
        return
    if operation != PREDICT:
        raise PermissionError("Unknown image model operation.")
    from .specialist_workbench import resolve

    model_id = request["model_id"]
    require_profile(policy, model_id, operation)
    selection = request["selection"]
    grant = policy.source_grant(workbench.project, request["source_id"])
    if request["source_sha256"] != grant.sha256 or not grant.allows(selection, []):
        raise PermissionError("Choose a field and channel inside the granted image.")
    declaration_key = "declared_specimen" if model_id in SPECIMENS else "declared_stain"
    if model_id in DECLARATIONS and (
        len(policy.sources) != 1 or request.get(declaration_key) != DECLARATIONS[model_id]
    ):
        raise PermissionError("Use the specimen declared for this image.")
    resolve(workbench, request)


def painting_grant(workbench, source, crop, t, z, level):
    """Agents may reorder explicitly named channels but must never guess unidentified stains."""
    from .cell_painting import field_roles
    from .zoo_painting import MODEL

    meta = source["metadata"]
    dims = meta["dimensions"]
    names = [n.strip().casefold() for n in meta["channel_names"]]
    roles = [role.casefold() for role in MODEL.channels]
    if (
        source.get("source_kind") != "native"
        or source.get("derivation") is not None
        or tuple(dims[k] for k in ("t", "z", "s", "c")) != (1, 1, 1, 5)
        or any(not 128 <= dims[k] <= 2048 for k in ("x", "y"))
        or (crop, t, z, level) != ((0, 0, dims["x"], dims["y"]), (0,), (0,), (0,))
        or sorted(names) != sorted(roles)
    ):
        raise ValueError(
            "Share the complete original field with channels named DNA, RNA, ER, AGP and Mito."
        )
    field_roles(source, workbench.channel_metadata(source["id"]))
    return tuple(names.index(role) for role in roles)


def neighbors(agent, workbench, request):
    """Return only a bounded set of within-field similarities. Vectors stay in the worker."""
    from .cell_painting import profile_cells, ranked_neighbors

    records = {}
    result = agent._authorize_result(workbench, request["result_id"], _verified_graph=records)
    grant = agent.policy.source_grant(workbench.project, result["source_id"])
    if (
        not records
        or grant.c != tuple(range(5))
        or result["revision_hash"] != request["revision_hash"]
        or grant.sha256 != result["source_sha256"]
        or result["provenance"]["selection"]["c"] != request["channel_indices"][0]
    ):
        raise PermissionError("Check the saved nuclear mask and granted channels.")
    reference = request["reference_label"]
    if not any(row["label"] == reference for row in result["provenance"].get("measurements", [])):
        raise ValueError("Choose a reference nucleus from this saved mask.")
    output = profile_cells(
        workbench,
        {k: request[k] for k in ("result_id", "revision_hash", "channel_indices")},
        authorized_revisions={k: r["revision_hash"] for k, r in records.items()},
        check=agent._recheck_session,
    )
    agent._recheck_session()
    return ranked_neighbors(output, reference, request.get("limit", 10))


def _marker_inputs(agent, workbench, request):
    records = {}
    result = agent._authorize_result(workbench, request["result_id"], _verified_graph=records)
    grant = agent.policy.source_grant(workbench.project, result["source_id"])
    if (
        result["revision_hash"] != request["revision_hash"]
        or grant.sha256 != result["source_sha256"]
        or grant.c != (request["channel"],)
        or not records
    ):
        raise PermissionError("Check the saved mask and granted marker.")
    return result, {key: item["revision_hash"] for key, item in records.items()}


def scores(agent, workbench, request):
    """The isolated worker returns one bounded table to the local paging layer."""
    from .nimbus_score import score_marker

    _, revisions = _marker_inputs(agent, workbench, request)
    return score_marker(
        workbench,
        {k: v for k, v in request.items() if k not in {"offset", "limit"}},
        authorized_revisions=revisions,
        check=agent._recheck_session,
    )


def score_page(agent, workbench, request):
    """Reuse only the last calculation in this session, never authority or raw pixels."""
    from .mask_field import recheck_scores

    key = (agent.session_id, request["result_id"], request["revision_hash"], request["channel"])
    cached = agent._last_marker_scores
    if cached and cached[0] == key:
        result, revisions = _marker_inputs(agent, workbench, request)
        recheck_scores(workbench, result, revisions, agent._recheck_session)
        output = cached[1]
        if (
            output["source_sha256"] != result["source_sha256"]
            or output["source_id"] != result["source_id"]
            or output["model_sha256"] != identity(MARKER, installed=True)
        ):
            raise PermissionError("The marker image or model has changed.")
    else:
        output = agent.supervisor.vision(
            workbench, {"operation": SCORE, "request": request}, "inspect_action"
        )
        if (
            output["result_id"] != request["result_id"]
            or output["revision_hash"] != request["revision_hash"]
            or output["channel"] != request["channel"]
            or output["model_id"] != MARKER
            or output["model_sha256"] != identity(MARKER, installed=False)
            or not 1 <= len(output["rows"]) == output["total"] <= 1024
        ):
            raise ValueError("Nimbus did not return the complete field for this mask.")
        agent._recheck_session()
        agent._last_marker_scores = key, output
    offset, limit = request.get("offset", 0), request.get("limit", 25)
    rows = output["rows"]
    values = [row["score"] for row in rows]
    return {
        **output,
        "rows": [row.copy() for row in rows[offset : offset + limit]],
        "score_range": [min(values), max(values)],
        "offset": offset,
        "limit": limit,
        "next_offset": offset + limit if offset + limit < len(rows) else None,
    }


def compare(agent, workbench, request):
    """Require the entire dependency graph, not just the selected tracking result."""
    from .specialist_workbench import compare_links

    records = {}
    graph = agent._authorize_result(workbench, request["result_id"], _verified_graph=records)
    if graph["revision_hash"] != request["revision_hash"] or not records:
        raise PermissionError("Check the tracking and frame revisions.")
    page = compare_links(
        workbench,
        request,
        authorized_revisions={key: item["revision_hash"] for key, item in records.items()},
        check=agent._recheck_session,
    )
    # Send only the requested links and the identities that bind the next page.
    return {
        key: page[key]
        for key in (
            "schema",
            "result_id",
            "revision_hash",
            "source_id",
            "source_sha256",
            "summary",
            "offset",
            "limit",
            "next_offset",
            "total",
            "preview_sha256",
            "rows",
        )
    }


def retained(policy, record):
    from .specialist_workbench import validate_record

    model = validate_record(record)
    require_profile(policy, model.id, PREDICT)
    return model.id


def _binding(job):
    return canonical_json(
        {key: job[key] for key in ("operation", "id", "owner", "request", "request_key")}
    )


@dataclass(frozen=True)
class ExecutionGuard:
    """Carry the worker's verified job binding across the session and cancellation guards."""

    binding: str
    recheck: object
    volume_policy: AgentPolicy | None = field(default=None, repr=False)

    def __call__(self):
        self.recheck()


def execution_guard(agent, workbench, job, recheck):
    validated = agent._authorize_job(workbench, job["id"])
    if (
        job["operation"] not in TASKS
        or not agent.session_id
        or validated["owner"] != agent.job_owner
        or _binding(validated) != _binding(job)
    ):
        raise PermissionError("The approved image job changed before execution.")
    volume_policy = agent.policy if job["operation"] in volumes.MODELS else None
    return ExecutionGuard(_binding(job), recheck, volume_policy)


def require_owned_job(job, publication_guard):
    if job.get("owner") is None:
        return
    if type(publication_guard) is not ExecutionGuard or publication_guard.binding != _binding(job):
        raise PermissionError("Image jobs require the exact authorized assistant worker.")
    publication_guard()
