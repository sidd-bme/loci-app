"""Policy adapters for native CPU models. Keep numerical validation in each workbench."""

from __future__ import annotations

import hashlib

from . import agent_volume_models as volumes
from . import agent_zoo_spec as spec
from .agent_zoo_spec import requests as requests
from .research_project import canonical_json, checked_id, metadata_prefix_bounds

ACTIONS = spec.NATIVE_ACTIONS
_RESULTS = {
    "livecell-cells-2d": "livecell_segment",
    "stardist-nuclei-2d": "stardist2d_segment",
    "instanseg-nuclei-2d": "instanseg_segment",
    "instanseg-cells-2d": "instanseg_segment",
    "plantseg-cells-3d": "plantseg_segment",
    "tapenade-nuclei-3d": "tapenade_segment",
    "embryo-boundary-probability-3d": "embryo_boundary_predict",
    "care-planaria-restoration-3d": "care_planaria_restore",
    "microsam-box-2d": "microsam_segment",
}

_MARKERS = frozenset(
    {
        "livecell",
        "stardist2d",
        "instanseg",
        "plantseg",
        "tapenade",
        "embryo_boundary",
        "care_planaria",
        "microsam",
    }
)


def result_operation(record):
    if "spotiflow_detections" in record["provenance"]:
        return "spotiflow3d_run"
    return _RESULTS.get(record.get("kind"))


def model_result(record):
    return result_operation(record) is not None or not _MARKERS.isdisjoint(record["provenance"])


def _adapter(model_id):
    """Lazy native implementation, package pin, installation check and array allowance."""
    from .quantitative import DEFAULT_WORKING_BYTES

    if model_id == "livecell-phase-contrast":
        from . import livecell_workbench as native

        return native, native.model.WEIGHTS_SHA256, native.model.status, native.BUDGET
    if model_id in spec.STARDIST:
        from . import stardist2d_workbench as native

        pin = native.backend.checkpoint(model_id).sha256
        return native, pin, lambda: native.backend.stardist2d_status(model_id), native.BUDGET
    if model_id == "instanseg-fluorescence":
        from . import instanseg_workbench as native

        return native, native.spec.ARCHIVE_SHA256, native.backend.instanseg_status, native.BUDGET
    if model_id == "plantseg-ovules-ds1x":
        from . import plantseg_assets
        from . import plantseg_workbench as native

        return native, plantseg_assets.WEIGHTS_SHA256, plantseg_assets.status, native.CPU_BUDGET
    if model_id == "stardist-tapenade-3d":
        from . import tapenade_workbench as native

        return native, native.backend.ARCHIVE_SHA256, native.backend.tapenade_status, native.BUDGET
    if model_id == "mouse-embryo-live-3d":
        from . import embryo_workbench as native

        return native, native.model.MODEL.sha256, native.model.status, native.WORKING_BYTES
    if model_id == "care-planaria-3d":
        from . import care_planaria_setup
        from . import care_planaria_workbench as native

        return native, native.spec.ARCHIVE_SHA256, care_planaria_setup.status, native.WORKING_BYTES
    if model_id in spec.MICROSAM:
        from . import microsam_setup
        from . import microsam_workbench as native

        variant = native.ms.variant(model_id)
        budget = max(native.BUDGET, variant.weights_bytes)
        return (
            native,
            variant.weights_sha256,
            lambda: microsam_setup.status(model_id=model_id),
            budget,
        )
    if model_id in spec.SPOTIFLOW3D:
        from . import spotiflow3d_workbench as native

        pin = native.spotiflow3d.MODELS[model_id].sha256
        return native, pin, lambda: native.status(model_id), DEFAULT_WORKING_BYTES
    if model_id in spec.SPOTIFLOW:
        from . import spotiflow_inference_workbench as native

        pin = native.backend.checkpoint(model_id).sha256
        return native, pin, lambda: native.backend.spotiflow_status(model_id), DEFAULT_WORKING_BYTES
    if model_id == "organoidtracker-2":
        from . import organoid_positions_workbench as native

        def status():
            from .organoid_positions_backend import model_status

            state = model_status()
            model = state["model"]
            if (
                model["artifact_id"] != native.model.MODEL_ID
                or model["expected_sha256"] != native.model.CHECKPOINT_SHA256
                or not model["verified"]
            ):
                raise PermissionError("The installed OrganoidTracker checkpoint is unavailable")
            return {"model_id": model_id, "ready": state["ready"]}

        return native, native.model.CHECKPOINT_SHA256, status, DEFAULT_WORKING_BYTES
    raise ValueError("Choose a registered native CPU model")


def identity(model_id: str, *, installed: bool) -> str:
    """Pin the native managed artifact. Lookup alone never probes the model home."""
    if model_id in volumes.DECLARATIONS:
        return volumes.identity(model_id, installed=installed)
    _, digest, status, _ = _adapter(model_id)
    if installed:
        state = status()
        if (
            state.get("model_id") != model_id
            or state.get("ready") is not True
            or state.get("archive_sha256", state.get("weights_sha256", state.get("sha256", digest)))
            != digest
        ):
            raise PermissionError("The selected native model or its CPU runtime is unavailable")
    return digest


def _require_package(policy, model_id):
    # For embryo and CARE the study grant carries the researcher's explicit
    # biological declaration. The native confirmation flag alone grants nothing.
    policy.require_model({"id": "zoo/" + model_id, "sha256": identity(model_id, installed=False)})


def _grant(policy, workbench, binding, selection, measurements, *, inputs=()):
    grant = policy.source_grant(workbench.project, binding["source_id"])
    if (
        grant.source_id != binding["source_id"]
        or grant.sha256 != binding["source_sha256"]
        or any(type(index) is not int for index in selection.values())
        or any(type(c) is not int for c in measurements)
        or not grant.allows(selection, measurements)
        or any(not grant.allows({**selection, "c": c}, []) for c in inputs)
    ):
        raise PermissionError("Native input or measurement channels exceed the source grant")
    return grant


def authorize(agent, workbench, operation, request) -> str:
    """Preflight the exact native body before any inference or artifact writes."""
    return _preflight(agent, workbench, operation, request)[0]


def _preflight(agent, workbench, operation, request):
    from .agent_actions import _schema_check

    if operation not in spec.MODELS:
        raise PermissionError("Unsupported native model operation")
    _schema_check(request, requests()[operation])
    model_id = request.get("model_id", spec.MODELS[operation][0])
    policy = agent.policy
    _require_package(policy, model_id)
    if operation in volumes.MODELS:
        return model_id, volumes.preflight(agent, workbench, operation, request)
    native, _, _, budget = _adapter(model_id)
    if policy.memory_bytes < budget:
        raise PermissionError("Native inference exceeds the granted working-memory limit")
    selection = (
        native.tables._selection(request)
        if operation == "spotiflow_preview"
        else request["selection"]
    )
    measures = operation.endswith("_segment") or operation in {
        "spotiflow_preview",
        "spotiflow3d_run",
        "organoid_positions_preview",
    }
    inputs = request.get("input_channels", [selection["c"]])
    grant = _grant(policy, workbench, request, selection, inputs if measures else [], inputs=inputs)
    if operation == "spotiflow_preview":
        native.preflight(workbench, request)
    elif operation == "organoid_positions_preview":
        geometry = native.preflight(workbench, request)
        if any(not grant.allows({**selection, "t": t}, []) for t in geometry["context_frames"]):
            raise PermissionError("OrganoidTracker context frames exceed the source grant")
    elif model_id in spec.MICROSAM:
        # source_grant verified the file before resolving this exact native grid.
        native.resolve(workbench, request, preview=operation == "microsam_preview", verify=False)
        return model_id, _require_prompt(agent, workbench, request, grant)
    else:
        plan = native.resolve(workbench, request)
        if operation == "plantseg_segment" and not grant.allows(plan[0].context_selection, []):
            raise PermissionError("PlantSeg inference context exceeds the source grant")
    return model_id, None


def retained(record) -> str | None:
    """Recognize only independently validated native roots, never a child by marker alone."""
    from .research_result_extensions import validator

    operation = result_operation(record)
    if operation is None:
        return None
    validator(record).validate_record(record)
    if operation == "spotiflow3d_run":
        model_id = record["provenance"]["puncta"]["model_id"]
    elif operation == "stardist2d_segment":
        model_id = record["provenance"]["stardist2d"]["model_id"]
    elif operation == "microsam_segment":
        model_id = record["provenance"]["microsam"]["model"]
    else:
        model_id = spec.MODELS[operation][0]
    if model_id not in spec.MODELS[operation]:
        raise PermissionError("Unrecognized retained native model")
    return model_id


def require_retained_scope(policy, workbench, record) -> str:
    """Check native inputs before the caller reads any retained array or measurement."""
    model_id = retained(record)
    if model_id is None:
        raise PermissionError("Select a validated native model result")
    _require_package(policy, model_id)
    p = record["provenance"]
    channels = p["measurement_channels"]
    grant = _grant(policy, workbench, record, p["selection"], channels, inputs=channels)
    native, _, _, _ = _adapter(model_id)
    validator = native.spots if model_id in spec.SPOTIFLOW3D else native
    validator.validate_source(record, workbench.project.source(record["source_id"]))
    if "plantseg" in p and not grant.allows(p["plantseg"]["context_selection"], []):
        raise PermissionError("Retained PlantSeg context exceeds the source grant")
    if p.get("estimated_working_bytes", p["working_bytes"]) > policy.memory_bytes:
        raise PermissionError("Retained native validation exceeds the granted memory limit")
    return model_id


def _fingerprint(operation, body):
    return hashlib.sha256(
        canonical_json({"operation": operation, "request": body}).encode()
    ).hexdigest()


def require_owned_native_job(job, publication_guard, operation, request):
    """An owned job must reach the exact policy-checked native method and body."""
    body = {"source_id": request["source_id"], "task_request": request}
    if (
        operation not in spec.MODELS
        or job["operation"] != operation
        or canonical_json(job["request"]) != canonical_json(body)
        or job.get("request_hash") != _fingerprint(operation, body)
        or publication_guard is None
    ):
        raise PermissionError("Native execution requires the matching authorized model job")
    from .agent_zoo import require_owned_job

    require_owned_job(job, publication_guard)


def _preview(project, job, owner):
    """Require a completed job *and* the native cache entry published alongside it."""
    from .research_task_preview import get_preview

    body = job["request"]
    if (
        job.get("owner") != owner
        or job["state"] != "succeeded"
        or job["cancel_requested"] is not False
        or job["result_ids"] != []
        or not job.get("started_at")
        or not job.get("finished_at")
        or job.get("error") is not None
        or set(body) != {"source_id", "task_request"}
        or body["source_id"] != body["task_request"]["source_id"]
        or job["request_hash"] != _fingerprint(job["operation"], body)
    ):
        raise PermissionError("Select an unchanged completed native preview from this session")
    cached = get_preview(project, job["id"])["preview"]
    if (
        set(cached)
        != {
            "schema",
            "job_id",
            "operation",
            "request_sha256",
            "source_id",
            "source_sha256",
            "created_at",
            "adopted",
            "output_sha256",
            "output",
        }
        or cached["created_at"] != job["finished_at"]
        or cached["source_sha256"] != body["task_request"]["source_sha256"]
        or canonical_json(project.job(job["id"])) != canonical_json(job)
    ):
        raise PermissionError("The native preview no longer matches its completed job")
    return cached


def _check_box(workbench, request, output):
    from . import microsam_workbench as native
    from .agent_vision import validate_png

    _, geometry, dtype, _, _ = native.resolve(workbench, request, preview=True, verify=False)
    receipt = output.get("receipt")
    native._receipt({**request, "microsam": receipt}, dtype)
    layers = output.get("layers")
    if (
        set(output) != {"request", "geometry", "source_z", "layers", "receipt"}
        or canonical_json(output["request"]) != canonical_json(request)
        or receipt["model"] != request.get("model_id", native.ms.MODEL_ID)
        or canonical_json(output["geometry"]) != canonical_json(geometry.to_dict())
        or type(output["source_z"]) is not int
        or output["source_z"] != request["selection"]["z"]
        or not isinstance(layers, list)
        or len(layers) != 1
        or not isinstance(layers[0], dict)
        or set(layers[0]) != {"overlay", "name", "objects_on_plane"}
        or layers[0]["name"] != "Box mask"
        or type(layers[0]["objects_on_plane"]) is not int
        or layers[0]["objects_on_plane"] != int(receipt["foreground_pixels"] > 0)
    ):
        raise ValueError("The µSAM preview differs from its native model, plane or box")
    validate_png(layers[0]["overlay"])
    return receipt


def _boxes(workbench, model_id, grant, *, owner, target=None):
    """Search only the bounded local display cache. A job row by itself proves no prompt."""
    from .microsam_variants import DEFAULT_MODEL_ID
    from .research_task_preview import MAX_PREVIEWS, PREFIX

    project = workbench.project
    source_id = grant.source_id
    with project.connection() as db:
        rows = db.execute(
            "SELECT j.id, j.request_hash FROM metadata AS m "
            "JOIN jobs AS j ON j.id=substr(m.key,?) "
            "WHERE m.key>=? AND m.key<? "
            "AND json_extract(j.record,'$.operation')='microsam_preview' "
            "AND json_extract(j.record,'$.request.source_id')=? "
            "AND coalesce(json_extract(j.record,'$.request.task_request.model_id'),?)=? "
            "ORDER BY j.rowid DESC LIMIT ?",
            (
                len(PREFIX) + 1,
                *metadata_prefix_bounds(PREFIX),
                source_id,
                DEFAULT_MODEL_ID,
                model_id,
                MAX_PREVIEWS,
            ),
        ).fetchall()
    for job_id, fingerprint in rows:
        job = project.job(job_id)
        if job.get("owner") != owner:
            continue
        request = job["request"]["task_request"]
        # The manual desktop omits the model field for the original ViT-B LM model only.
        resolved = {"model_id": DEFAULT_MODEL_ID, **request}
        if target is not None and canonical_json(resolved) != canonical_json(target):
            continue
        if (
            job["id"] != job_id
            or job["operation"] != "microsam_preview"
            or job["request_hash"] != fingerprint
            or resolved["model_id"] != model_id
            or resolved["source_id"] != source_id
            or resolved["source_sha256"] != grant.sha256
            or not grant.allows(resolved["selection"], [])
        ):
            continue
        output = _preview(project, job, owner)["output"]
        yield resolved, _check_box(workbench, request, output), output["layers"]


def manual_prompts(agent, workbench, model_id, source_id):
    """Disclose only the reusable native requests for this exact granted source and model."""
    if model_id not in spec.MICROSAM or "microsam_preview" not in agent.policy.actions:
        raise PermissionError("Select a granted µSAM preview model")
    agent._recheck_session()
    _require_package(agent.policy, model_id)
    for disclosure in ("geometry", "previews", "provenance"):
        agent.policy.require_disclosure(disclosure)
    grant = agent.policy.source_grant(workbench.project, source_id)
    boxes = _boxes(workbench, model_id, grant, owner=None)
    return [request for request, _, _ in boxes]


def _require_prompt(agent, workbench, request, grant):
    if not agent.session_id or agent.job_owner.get("session_id") != agent.session_id:
        raise PermissionError("µSAM requires a connected assistant session")
    target = dict(request)
    expected = target.pop("expected_mask_sha256", None)
    args = (workbench, target["model_id"], grant)
    manual = next(_boxes(*args, owner=None, target=target), None)
    if manual is None:
        raise PermissionError("Preview this exact µSAM box and checkpoint manually in the study")
    if expected is not None:
        owned = next(_boxes(*args, owner=agent.job_owner, target=target), None)
        if owned is None or owned[1]["mask_sha256"] != expected or owned != manual:
            raise PermissionError(
                "Saving µSAM requires the matching preview mask from this session"
            )
    return manual


def verify_task_preview(agent, workbench, job_id, retained):
    """Recheck display receipts before serving task_preview_get for a native model."""
    from .agent_vision import validate_png

    job = workbench.project.job(checked_id(job_id))
    operation = job["operation"]
    if (
        operation
        not in {
            "microsam_preview",
            "spotiflow_preview",
            "organoid_positions_preview",
            *volumes.MODELS,
        }
        or not agent.session_id
        or job.get("owner") != agent.job_owner
        or job["id"] != job_id
    ):
        raise PermissionError("Select a native model preview from this session")
    request = job["request"]["task_request"]
    model_id, context = _preflight(agent, workbench, operation, request)
    cached = _preview(workbench.project, job, agent.job_owner)
    if canonical_json(cached) != canonical_json(retained):
        raise ValueError("Native preview changed during retrieval")
    output = cached["output"]
    if operation in volumes.MODELS:
        volumes.verify_preview(job, cached, context)
        agent._recheck_session()
        return
    native, _, _, _ = _adapter(model_id)
    if operation == "microsam_preview":
        receipt = _check_box(workbench, request, output)
        if context != (request, receipt, output["layers"]):
            raise ValueError("The µSAM mask differs from the manual preview")
        raw, _, _ = workbench.load_scalar(
            request["source_id"], request["selection"], working_bytes=native.BUDGET
        )
        _, encoded, _, bounds = native.ms._prepare(raw, request["box_xyxy"])
        if (
            native._digest(raw) != receipt["source_sha256"]
            or native._digest(encoded) != receipt["uint8_sha256"]
            or list(bounds) != receipt["input_min_max"]
        ):
            raise ValueError("The µSAM preview differs from the native source pixels")
    elif operation == "spotiflow_preview":
        # get_preview already revalidates every displayed row against the private CSV.
        native.verify_pixels(native._plane(workbench, output["binding"]), output["native_receipt"])
    else:
        data = {key: output[key] for key in native.RECORD}
        if (
            set(output) != native.RECORD | {"adopted", "image", "index"}
            or output["adopted"] is not False
            or data["preview_id"] != job_id
            or output["index"] != data["preview_index"]
            or canonical_json({k: data[k] for k in native.REQUEST}) != canonical_json(request)
            or hashlib.sha256(output["image"].encode("ascii")).hexdigest()
            != data["preview_image_sha256"]
        ):
            raise ValueError("OrganoidTracker positions differ from the requested preview")
        validate_png(output["image"])
        source = workbench.project.source(request["source_id"])
        native.validate(data, source, native.digest(data)[:32])
        frames = native._read_frames(workbench, request, data)
        selection = request["selection"]
        if (
            [native._frame_hash(frame) for frame in frames] != data["frame_sha256"]
            or any(
                frames[0][tuple(point[k] - selection[k] for k in "zyx")].item()
                != point["raw_value"]
                for point in data["points"]
            )
            or native._overlay(frames[0], data["points"], selection)
            != (output["index"], output["image"])
        ):
            raise ValueError("OrganoidTracker preview differs from the granted movie frames")
