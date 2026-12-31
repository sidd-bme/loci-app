"""Durable local task execution shared by manual and policy-bound clients."""

from __future__ import annotations

import hashlib
import os
import stat
import sys
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path
from typing import Any

from .models import ENGINE_VERSION
from .quantitative import exact_keys
from .research_operations import PREVIEW_OPERATIONS, TASK_OPERATIONS
from .research_project import ResearchProject, canonical_json, checked_id, timestamp
from .research_recipe_guide import require_reusable_recipe
from .resource_limits import process_alive
from .workbench import Workbench


def public_job(job: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in job.items() if k not in {"pid"}}


def _export_interruption_detail(project: ResearchProject, job: dict[str, Any]) -> str:
    """Inspect only the grant and destination; never infer bundle integrity here."""
    request = job.get("request", {}).get("task_request", {})
    grant_id = request.get("grant_id")
    if not isinstance(grant_id, str):
        return "Export publication status is unknown; inspect the destination before retrying."
    try:
        grant = next(
            (
                doc["data"]
                for doc in project.documents(
                    "wound_closure_export_grant"
                    if job["operation"] == "wound_closure_export"
                    else "spatial_density_export_grant"
                    if job["operation"] == "spatial_density_export"
                    else "intensity_export_grant"
                    if job["operation"] == "intensity_export"
                    else "data_export_grant"
                    if job["operation"] == "scientific_data_export"
                    else "large_export_grant",
                    document_id=grant_id,
                )
            ),
            None,
        )
    except (OSError, ValueError, KeyError, TypeError):
        return "Export publication status is unknown; inspect the destination before retrying."
    if job["operation"] in {"intensity_export", "spatial_density_export", "wound_closure_export"}:
        if not grant or grant.get("plan", {}).get("plan_hash") != request.get("plan_hash"):
            return "Export publication status is unknown; inspect the destination before retrying."
    elif not grant or (
        grant.get("plan_sha256") != request.get("plan_sha256")
        if job["operation"] == "scientific_data_export"
        else (
            grant.get("result_id") != request.get("result_id")
            or grant.get("revision_hash") != request.get("revision_hash")
        )
    ):
        return "Export publication status is unknown; inspect the destination before retrying."
    destination = grant.get("destination")
    if not isinstance(destination, str) or not Path(destination).is_absolute():
        return "Export publication status is unknown; inspect the destination before retrying."
    try:
        mode = Path(destination).lstat().st_mode
    except FileNotFoundError:
        return "Export destination is absent; no bundle is published there."
    except OSError:
        return "Export publication status is unknown; inspect the destination before retrying."
    if stat.S_ISDIR(mode):
        return "Export destination exists; bundle completeness is not verified."
    return "Export publication status is unknown; inspect the destination before retrying."


def reconcile_jobs(project: ResearchProject) -> list[dict[str, Any]]:
    """Mark lost processes interrupted; never restart them or reuse a submission."""
    for job in project.list_jobs():
        if job["state"] != "running":
            continue
        pid = job.get("pid")
        alive = False if not isinstance(pid, int) or pid <= 0 else process_alive(pid)
        if not alive:
            try:
                error = "Execution stopped before publication; submit a new key to retry."
                if job.get("operation") in {
                    "large_result_export",
                    "scientific_data_export",
                    "intensity_export",
                    "spatial_density_export",
                    "wound_closure_export",
                }:
                    error = "Execution stopped. " + _export_interruption_detail(project, job)
                project.update_job(
                    job["id"],
                    expected_state="running",
                    state="cancelled" if job["cancel_requested"] else "interrupted",
                    finished_at=timestamp(),
                    error=error,
                )
            except ValueError:
                # A live executor may have committed completion since this read.
                if project.job(job["id"])["state"] == "running":
                    raise
    return [public_job(job) for job in project.list_jobs()]


def _normalize_field(workbench, operation, request):
    if operation in {"workflow_run", "workflow_preview"}:
        from .research_workflow import BINDING_KEYS, preflight, workflow_context

        exact_keys(
            request,
            BINDING_KEYS
            | ({"target_node_id"} if operation == "workflow_preview" else {"channel_roles"}),
            "workflow task",
        )
        resolved = preflight(
            workbench, {key: value for key, value in request.items() if key != "target_node_id"}
        )
        request = {**request, "selection": resolved["selection"]}
        normalized = {
            "source_id": resolved["source_id"],
            "task_request": request,
            "workflow_context": workflow_context(resolved),
        }
    elif operation in {"run_recipe", "preview_recipe"}:
        validated = (
            workbench.validate_preview(request)
            if operation == "preview_recipe"
            else workbench.validate_recipe(request)
        )
        normalized = {k: validated[k] for k in ("source_id", "selection", "recipe")}
        if validated.get("include_overlay"):
            normalized["include_overlay"] = True
    else:
        if not isinstance(request, dict):
            raise ValueError("Task request must be an object")
        workbench.project.source(request.get("source_id"), verify=True)
        normalized = {"source_id": request["source_id"], "task_request": request}
    return normalized


def _field_digest(project, operation, normalized):
    # Include the registered reading context rather than the path, display name
    # or mutable job state. A relink to the exact same image remains valid.
    import numpy
    import scipy
    import tifffile

    source = project.source(normalized["source_id"])
    binding = {
        "schema": "loci.field/v1",
        "operation": operation,
        "request": normalized,
        "study": project.meta["project_id"],
        "source": {
            k: source.get(k) for k in ("id", "sha256", "source_kind", "metadata", "derivation")
        },
        "runtime": {
            "engine": ENGINE_VERSION,
            "python": list(sys.version_info[:3]),
            "numpy": numpy.__version__,
            "scipy": scipy.__version__,
            "tifffile": tifffile.__version__,
        },
    }
    return hashlib.sha256(canonical_json(binding).encode()).hexdigest()


def submit_batch(workbench: Workbench, batch_id, tasks):
    """Manual desktop batches use the same validators as individual tasks."""
    checked_id(batch_id)
    if not isinstance(tasks, list) or not 1 <= len(tasks) <= 10000:
        raise ValueError("A batch requires between 1 and 10,000 fields")
    if len(canonical_json(tasks).encode()) > 32 * 1024 * 1024:
        raise ValueError("The batch is too large")
    fields = []
    seen = set()
    for task in tasks:
        exact_keys(task, {"operation", "source", "request"}, "batch task")
        operation = task.get("operation")
        if operation not in ("workflow_run", "run_recipe", "classical_run", "cellpose_run"):
            raise ValueError("Invalid batch operation")
        source = task.get("source")
        exact_keys(source, {"id", "sha256"}, "batch source")
        source_id = checked_id(source.get("id"))
        if source_id in seen:
            raise ValueError("A plate requires distinct source fields")
        seen.add(source_id)
        if workbench.project.source(source_id)["sha256"] != source.get("sha256"):
            raise ValueError("Batch source fingerprint changed")
        normalized = _normalize_field(workbench, operation, task.get("request"))
        if operation == "run_recipe":
            require_reusable_recipe(normalized["recipe"])
        if source_id != normalized["source_id"]:
            raise ValueError("The batch task does not match its field")
        fields.append(
            (operation, normalized, _field_digest(workbench.project, operation, normalized))
        )
    jobs = workbench.project.submit_fields(batch_id, fields)
    return {"batch_id": batch_id, "jobs": [public_job(job) for job in jobs]}


def submit_job(
    workbench: Workbench,
    request: dict[str, Any],
    key: str,
    operation: str = "run_recipe",
    *,
    owner: dict[str, Any] | None = None,
    policy_agent=None,
) -> dict[str, Any]:
    if operation not in TASK_OPERATIONS:
        raise ValueError("Unknown local task operation")
    # An owner string alone is not model access. Bind a submitted job to the
    # same normalized request the disposable worker will check again.
    if policy_agent is not None:
        from .agent_actions import authorize_action
        from .agent_zoo import TASKS

        if operation not in TASKS or owner is None or owner != policy_agent.job_owner:
            raise PermissionError("The agent does not own this model job.")
        normalized = authorize_action(policy_agent, workbench, operation, request, mode="task")
        return public_job(
            workbench.project.submit(
                operation,
                {"source_id": normalized["source_id"], "task_request": normalized},
                key,
                owner=owner,
            )
        )
    if operation.startswith("training_"):
        from .training_runs import preflight_job

        if owner is not None:
            raise PermissionError("A researcher must approve each training or model job")
        source_id = preflight_job(workbench, operation, request)
        workbench.project.source(source_id, verify=True)
        return public_job(
            workbench.project.submit(
                operation, {"source_id": source_id, "task_request": request}, key
            )
        )
    if operation in {"mindgrab_preview", "dynacell_preview"}:
        from .native_volume_preview import implementation

        if owner is not None:
            raise PermissionError("Native volume preview requires manual selection of the model")
        implementation(operation).preview_source(workbench.project, request)
        return public_job(
            workbench.project.submit(
                operation, {"source_id": request["source_id"], "task_request": request}, key
            )
        )
    if operation == "organoid_positions_preview":
        from .organoid_positions_workbench import preflight

        if owner is not None:
            raise PermissionError("OrganoidTracker inference requires manual model selection")
        preflight(workbench, request)
        return public_job(
            workbench.project.submit(
                operation, {"source_id": request["source_id"], "task_request": request}, key
            )
        )
    if operation in {"spotiflow_preview", "tapenade_segment", "tapenade_preview"}:
        if operation == "spotiflow_preview":
            from .spotiflow_inference_workbench import preflight

            if owner is not None:
                raise PermissionError(
                    "Spotiflow inference requires an explicit manual model selection"
                )
            preflight(workbench, request)
        else:
            from .tapenade_workbench import resolve

            if operation == "tapenade_preview" and owner is not None:
                raise PermissionError("Tapenade preview requires manual model selection")

            resolve(workbench, request)
        return public_job(
            workbench.project.submit(
                operation,
                {"source_id": request["source_id"], "task_request": request},
                key,
                owner=owner,
            )
        )
    if operation in {"embryo_boundary_preview", "embryo_boundary_predict"}:
        from .embryo_workbench import resolve

        if owner is not None:
            raise PermissionError("Embryo prediction requires manual source confirmation")
        resolve(workbench, request)
        return public_job(
            workbench.project.submit(
                operation, {"source_id": request["source_id"], "task_request": request}, key
            )
        )
    if operation in {"microsam_segment", "microsam_preview"}:
        from .microsam_workbench import resolve

        if owner is not None:
            raise PermissionError("µSAM requires an explicit manual box prompt")
        resolve(workbench, request, preview=operation == "microsam_preview")
        return public_job(
            workbench.project.submit(
                operation, {"source_id": request["source_id"], "task_request": request}, key
            )
        )
    if operation == "spotiflow3d_run":
        from .spotiflow3d_workbench import resolve

        if owner is not None:
            raise PermissionError("Spotiflow 3D requires manual model selection")
        resolve(workbench, request)
        return public_job(
            workbench.project.submit(
                operation, {"source_id": request["source_id"], "task_request": request}, key
            )
        )
    if operation == "specialist_predict":
        from .specialist_workbench import resolve

        if owner is not None:
            raise PermissionError("The assistant needs an exact model and channel grant")
        resolve(workbench, request)
        return public_job(
            workbench.project.submit(
                operation, {"source_id": request["source_id"], "task_request": request}, key
            )
        )
    if operation in {"livecell_preview", "livecell_segment"}:
        from .livecell_workbench import resolve

        if owner is not None:
            raise PermissionError("LIVECell requires manual model selection in the study")
        resolve(workbench, request)
        return public_job(
            workbench.project.submit(
                operation, {"source_id": request["source_id"], "task_request": request}, key
            )
        )
    if operation in {"instanseg_segment", "instanseg_preview"}:
        from .instanseg_workbench import resolve

        if owner is not None:
            raise PermissionError("InstanSeg requires an explicit manual model selection")
        resolve(workbench, request)
        return public_job(
            workbench.project.submit(
                operation, {"source_id": request["source_id"], "task_request": request}, key
            )
        )
    if operation in {"stardist2d_preview", "stardist2d_segment"}:
        from .stardist2d_workbench import resolve

        resolve(workbench, request)
        return public_job(
            workbench.project.submit(
                operation,
                {"source_id": request["source_id"], "task_request": request},
                key,
                owner=owner,
            )
        )
    if operation in {"care_planaria_preview", "care_planaria_restore"}:
        from .care_planaria_workbench import resolve

        if owner is not None:
            raise PermissionError("CARE requires manual confirmation in the native study")
        resolve(workbench, request)
        return public_job(
            workbench.project.submit(
                operation, {"source_id": request["source_id"], "task_request": request}, key
            )
        )
    if operation in {"plantseg_segment", "plantseg_preview"}:
        from .plantseg_workbench import resolve

        if owner is not None:
            raise PermissionError("PlantSeg requires an explicit manual model selection")
        resolve(workbench, request)
        return public_job(
            workbench.project.submit(
                operation, {"source_id": request["source_id"], "task_request": request}, key
            )
        )
    if operation == "labels_import":
        from .research_labels_import import validate_request

        grant = validate_request(workbench, request)
        workbench.project.source(grant["source_id"], verify=True)
        normalized = {"source_id": grant["source_id"], "task_request": request}
    elif operation in {
        "workflow_run",
        "workflow_preview",
        "run_recipe",
        "preview_recipe",
        "classical_run",
        "cellpose_run",
    }:
        normalized = _normalize_field(workbench, operation, request)
    else:
        # Full numerical validation remains in the shared operation; only a
        # registered source can be bound to a durable task before it starts.
        if not isinstance(request, dict):
            raise ValueError("Task request must be an object")
        if operation in {
            "correct_result",
            "remeasure_labels",
            "perinuclear_run",
            "spatial_distance_run",
            "morphometrics_run",
            "annotation_evaluation_run",
            "annotation_reference_run",
            "method_run",
            "roi_add",
            "roi_import",
            "correct_tracks",
            "large_result_delete",
            "large_result_export",
        }:
            parent = workbench.project.result(request.get("result_id"))
            if parent["revision_hash"] != request.get("revision_hash"):
                raise ValueError("Task revision is stale")
            source_id = parent["source_id"]
        elif operation in {"registration_preview", "registration_run", "resample_grid"}:
            if operation == "registration_run":
                from .research_registration import validated_preview_receipt

                binding = validated_preview_receipt(request).get("moving")
            else:
                binding = request.get("moving" if operation == "registration_preview" else "parent")
            if not isinstance(binding, dict):
                raise ValueError("Registration task needs an exact parent binding")
            parent = workbench.project.result(binding.get("result_id"))
            if parent["revision_hash"] != binding.get("revision_hash"):
                raise ValueError("Registration task parent revision is stale")
            source_id = parent["source_id"]
        elif operation == "associate_results":
            binding = request.get("cells")
            if not isinstance(binding, dict):
                raise ValueError("Association requires the exact cell result binding")
            parent = workbench.project.result(binding.get("result_id"))
            if parent["revision_hash"] != binding.get("revision_hash"):
                raise ValueError("Association input revision is stale")
            source_id = parent["source_id"]
        elif operation == "track_results":
            frames = request.get("frames")
            if (
                not isinstance(frames, list)
                or not 2 <= len(frames) <= 1000
                or not all(isinstance(frame, dict) for frame in frames)
            ):
                raise ValueError("Tracking task requires a bounded timed frame list")
            observed = next((frame for frame in frames if frame.get("result_id")), None)
            if observed is None:
                raise ValueError("Tracking requires observed result frames")
            parent = workbench.project.result(observed["result_id"])
            if parent["revision_hash"] != observed.get("revision_hash"):
                raise ValueError("Tracking input revision is stale")
            source_id = parent["source_id"]
        elif operation == "scientific_data_export":
            from .research_data_export import export_task_source

            source_id = export_task_source(workbench.project, request)
        elif operation == "intensity_export":
            from .research_intensity_export import task_source

            source_id = task_source(workbench.project, request)
        elif operation == "wound_closure_export":
            from .research_wound_closure import task_source

            source_id = task_source(workbench.project, request)
        elif operation == "wound_closure_save":
            from .research_wound_closure import save_task_source

            source_id = save_task_source(workbench.project, request)
        elif operation == "spatial_density_export":
            from .research_spatial_density import task_source

            source_id = task_source(workbench.project, request)
        elif operation == "spatial_density_save":
            from .research_spatial_density import save_task_source

            source_id = save_task_source(workbench.project, request)
        elif operation == "exploration_run":
            from .research_exploration import adoption_receipt

            receipt = adoption_receipt(request)
            source_id = receipt["source_id"]
        elif operation == "tissue_model_run":
            from .research_tissue_models import task_source

            source_id = task_source(workbench.project, request)
        elif operation == "tissue_model_preview":
            from .research_tissue_integration import preflight

            source_id = preflight(workbench, operation, request)["source_id"]
        elif operation == "model_run":
            from .research_models import PREVIEW_SCHEMA, _preview_hash
            from .research_project import checked_id

            preview_id = checked_id(request.get("preview_id"))
            matches = workbench.project.documents("model_preview", document_id=preview_id)
            preview = matches[0] if len(matches) == 1 else None
            stored = preview.get("data") if isinstance(preview, dict) else None
            receipt = (
                {k: v for k, v in stored.items() if k != "preview_sha256"}
                if isinstance(stored, dict) and stored.get("schema") == PREVIEW_SCHEMA
                else None
            )
            if (
                receipt is None
                or stored.get("preview_sha256") != _preview_hash(receipt)
                or stored.get("preview_sha256") != request.get("preview_sha256")
            ):
                raise ValueError("Task requires the exact stored model preview")
            source_id = receipt["source"]["id"]
        elif operation == "model_preview":
            from .research_project import checked_id

            source_id = checked_id(request.get("source_id"))
        elif operation == "cellpose_adopt":
            from .quantitative import exact_keys
            from .research_cellpose import cellpose_preview_request

            exact_keys(request, {"preview_id", "preview_sha256"}, "cellpose adopt")
            source_id = cellpose_preview_request(
                workbench,
                request.get("preview_id"),
                request.get("preview_sha256"),
            )["source_id"]
        elif operation == "cellpose_preview":
            from .research_project import checked_id

            source_id = checked_id(request.get("source_id"))
        elif operation == "large_result_adopt":
            source_id = request.get("source_id")
            if not isinstance(source_id, str):
                raise ValueError("Adoption requires an exact source identity")
            grant_id = request.get("grant_id")
            if not isinstance(grant_id, str):
                raise ValueError("Adoption requires an exact grant identity")
        else:
            source_id = request.get("source_id")
        workbench.project.source(source_id, verify=True)
        normalized = {"source_id": source_id, "task_request": request}
    return public_job(workbench.project.submit(operation, normalized, key, owner=owner))


def cancel_job(project: ResearchProject, job_id: str) -> dict[str, Any]:
    job = project.job(job_id)
    if job["state"] not in {"running", "queued"}:
        return public_job(job)
    try:
        return public_job(
            project.update_job(
                job_id,
                expected_state=job["state"],
                cancel_requested=True,
                state="cancelled" if job["state"] == "queued" else "running",
            )
        )
    except ValueError:
        current = project.job(job_id)
        if job["state"] == "queued" and current["state"] == "running":
            # A worker claimed the job; the state machine cannot return to queued.
            return cancel_job(project, job_id)
        if current["state"] not in {"queued", "running"}:
            # Publication/completion won the race; never rewrite a terminal job.
            return public_job(current)
        raise


def run_job(
    workbench: Workbench,
    job_id: str,
    *,
    publication_guard: Callable[[], None] | None = None,
    max_concurrency: int | None = None,
    preview_asset: str | None = None,
) -> dict[str, Any]:
    project = workbench.project
    job = project.job(job_id)
    from .research_workflow_graph import KEY_PREFIX, node_job_inner_guard

    if job.get("request_key", "").startswith(KEY_PREFIX):
        outer_guard = publication_guard
        if outer_guard is not None:
            outer_guard()
        graph_check = node_job_inner_guard(workbench, job)

        def guard_graph_job() -> None:
            if outer_guard is not None:
                outer_guard()
            graph_check()

        publication_guard = guard_graph_job
        publication_guard()
    if job.get("owner") is not None:
        from .agent_sessions import require_session_authority

        prior_guard = publication_guard

        def guard_owned_job() -> None:
            if prior_guard is not None:
                prior_guard()
            require_session_authority(project, **job["owner"])

        from .agent_zoo import TASKS, require_owned_job

        if job["operation"] in TASKS:
            require_owned_job(job, prior_guard)
            publication_guard = replace(prior_guard, recheck=guard_owned_job)
        else:
            publication_guard = guard_owned_job
        publication_guard()
    if job["state"] != "queued":
        if job["state"] == "succeeded" and job["operation"] == "workflow_run":
            from .research_workflow import _recover_run
            from .workbench import result_summary

            run = _recover_run(workbench, job_id)
            result = project.result(run["data"]["result_id"])
            return {
                "job": public_job(job),
                "run": run,
                "result": result_summary(result),
                "measurements": result["provenance"]["measurements"][:1000],
            }
        return {"job": public_job(job)}
    if job["operation"] not in TASK_OPERATIONS:
        raise ValueError("Unknown local task operation")
    try:
        project.update_job(
            job_id,
            expected_state="queued",
            state="running",
            pid=os.getpid(),
            started_at=timestamp(),
            max_running=max_concurrency,
        )
    except PermissionError:
        project.update_job(
            job_id,
            expected_state="queued",
            state="failed",
            error="The authorized concurrent execution limit was reached before execution.",
        )
        return {"job": public_job(project.job(job_id))}
    except ValueError:
        # Another caller claimed or cancelled this exact submission.
        return {"job": public_job(project.job(job_id))}
    try:
        if "batch_field" in job and job["batch_field"]["field_sha256"] != _field_digest(
            project, job["operation"], job["request"]
        ):
            raise ValueError("The field source, method or runtime changed. Plan the batch again.")
        preview = job["operation"] in PREVIEW_OPERATIONS
        if job["operation"] in {"run_recipe", "preview_recipe"}:
            output = workbench.run_recipe(
                job["request"], job_id=job_id, preview=preview, publication_guard=publication_guard
            )
        elif job["operation"] in {"mindgrab_preview", "dynacell_preview"}:
            from .native_volume_preview import run

            output = run(workbench, job, preview_asset, publication_guard)
        else:
            output = workbench.execute(
                job["operation"],
                job["request"]["task_request"],
                job_id=job_id,
                publication_guard=publication_guard,
            )
        if preview:
            from .research_task_preview import complete_preview

            # Send native µSAM bits only to the caller that ran the manual job.
            # Keep them out of the shared thumbnail cache and subsequent reads.
            mask = output.pop("mask_yx_lsb") if job["operation"] == "microsam_preview" else None
            completed = complete_preview(project, job_id, output, check=publication_guard)
            output = completed["output"]
            if mask is not None and job.get("owner") is None:
                output = {**output, "mask_yx_lsb": mask}
        return {**output, "job": public_job(project.job(job_id))}
    except BaseException as exc:
        current = project.job(job_id)
        if current["state"] == "running":
            err_msg = f"{type(exc).__name__}: execution stopped before publication."
            if job["operation"] in {
                "large_result_export",
                "scientific_data_export",
                "intensity_export",
                "spatial_density_export",
                "wound_closure_export",
            }:
                err_msg = f"{type(exc).__name__}: " + _export_interruption_detail(project, job)
            project.update_job(
                job_id,
                expected_state="running",
                finished_at=timestamp(),
                state="cancelled" if current["cancel_requested"] else "failed",
                # Source paths and untrusted metadata never enter job diagnostics.
                error=err_msg,
            )
        raise
