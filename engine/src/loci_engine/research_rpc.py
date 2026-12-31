"""Trusted desktop process boundary; never expose these path grants through MCP."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from .quantitative import exact_keys
from .research_jobs import (
    TASK_OPERATIONS,
    cancel_job,
    public_job,
    reconcile_jobs,
    run_job,
    submit_batch,
    submit_job,
)
from .research_project import ResearchProject, parse_json
from .workbench import Workbench

_ACTIVE: Workbench | None = None
_ACTIVE_READONLY: bool = False

# Strictly read-only viewer operations that may open an identity-checked
# query_only handle without re-validating every saved report on the viewer
# worker. Mutations, adoption, snapshots, and report reads always use `_open`.
_READONLY_VIEWER_OPERATIONS = frozenset(
    {
        "viewer_defaults",
        "viewer_tile",
        "viewer_histogram",
        "viewer_volume",
        "result_view",
        "source_annotations",
        "source_view",
    }
)


def _research_export_basename(filename: str) -> str:
    """Return the exact portable directory name used for one result bundle."""
    from .export import sanitize_basename

    name = Path(filename).name
    stem = name[:-7] if name.casefold().endswith(".nii.gz") else Path(name).stem
    normalized = sanitize_basename(stem, fallback="source")
    return sanitize_basename(f"{normalized[:75]}_loci", fallback="source_loci")


def _open(path: str) -> Workbench:
    global _ACTIVE, _ACTIVE_READONLY
    requested = Path(path).expanduser()
    if _ACTIVE is not None and not _ACTIVE_READONLY and requested == _ACTIVE.project.root:
        project = _ACTIVE.project
        if requested.resolve(strict=True) != requested:
            raise ValueError("Active study location became linked")
        # A warm RPC is not a native reopen. Reuse the already-open project so
        # cancellation is not queued behind revalidation of every saved report.
        # Connections retain directory/layout/schema guards; report read/save/
        # export operations still validate their exact snapshots and references.
        with project.connection() as connection:
            row = connection.execute("SELECT value FROM metadata WHERE key='project'").fetchone()
            if row is None or parse_json(row[0]).get("project_id") != project.meta["project_id"]:
                raise ValueError("Active study project identity changed")
        return _ACTIVE
    project = ResearchProject(path)
    if _ACTIVE is not None:
        _ACTIVE.close()
        _ACTIVE = None
    _ACTIVE = Workbench(project)
    _ACTIVE_READONLY = False
    return _ACTIVE


def _open_viewer(path: str) -> Workbench:
    """Reuse an active handle or open a strictly read-only viewer handle."""
    global _ACTIVE, _ACTIVE_READONLY
    requested = Path(path).expanduser()
    if _ACTIVE is not None and requested == _ACTIVE.project.root:
        project = _ACTIVE.project
        if requested.resolve(strict=True) != requested:
            raise ValueError("Active study location became linked")
        with project.connection() as connection:
            row = connection.execute("SELECT value FROM metadata WHERE key='project'").fetchone()
            if row is None or parse_json(row[0]).get("project_id") != project.meta["project_id"]:
                raise ValueError("Active study project identity changed")
        return _ACTIVE
    project = ResearchProject.open_readonly_viewer(path)
    if _ACTIVE is not None:
        _ACTIVE.close()
        _ACTIVE = None
    _ACTIVE = Workbench(project)
    _ACTIVE_READONLY = True
    return _ACTIVE


def _verify_view_target(workbench: Workbench, target: Any) -> None:
    """Authoritatively verify detached image-view target source/result on the viewer worker."""
    from .research_project import SHA_PATTERN, checked_id

    if not isinstance(target, dict):
        raise ValueError("Invalid image view target verification payload")
    exact_keys(
        target,
        {"source_id", "source_sha256", "result_id", "result_revision_hash"},
        "verify_view_target",
    )
    source_id = checked_id(target.get("source_id"))
    source_sha = target.get("source_sha256")
    if not isinstance(source_sha, str) or not SHA_PATTERN.fullmatch(source_sha):
        raise ValueError("Image view source is stale or no longer belongs to the current study.")
    try:
        source = workbench.project.source(source_id)
    except ValueError as exc:
        raise ValueError(
            "Image view source is stale or no longer belongs to the current study."
        ) from exc
    if source["sha256"] != source_sha or source.get("locator_state") == "relink-required":
        raise ValueError("Image view source is stale or no longer belongs to the current study.")
    result_id = target.get("result_id")
    if result_id is None:
        if target.get("result_revision_hash") is not None:
            raise ValueError(
                "Image view result is stale or no longer belongs to the captured source."
            )
        return
    result_rev = target.get("result_revision_hash")
    if not isinstance(result_rev, str) or not SHA_PATTERN.fullmatch(result_rev):
        raise ValueError("Image view result is stale or no longer belongs to the captured source.")
    try:
        result = workbench.project.result(checked_id(result_id))
    except ValueError as exc:
        raise ValueError(
            "Image view result is stale or no longer belongs to the captured source."
        ) from exc
    if (
        result["source_id"] != source_id
        or result["revision_hash"] != result_rev
        or (result.get("source_sha256") is not None and result["source_sha256"] != source_sha)
    ):
        raise ValueError("Image view result is stale or no longer belongs to the captured source.")


def dispatch_research(method: str, params: dict[str, Any]) -> dict[str, Any]:
    if method.startswith("research_cytometry_"):
        from .cytometry_session import dispatch as cytometry_dispatch

        return cytometry_dispatch(method.removeprefix("research_cytometry_"), params)
    if method.startswith("research_instrument_"):
        from .instrument_runs import dispatch as instrument_dispatch

        action = method.removeprefix("research_instrument_")
        request = dict(params)
        workbench = None if action in ("preview", "create") else _open(request.pop("project"))
        return instrument_dispatch(workbench, action, request)
    if method.startswith("research_visium_"):
        from .hd_session import dispatch as visium_action

        return visium_action(method.removeprefix("research_visium_"), params)
    if method == "research_xenium_inspect":
        from .xenium_field import inspect

        exact_keys(params, {"path"}, method)
        return inspect(params["path"])
    if method == "research_boundary_list":
        from .boundary_study import catalog

        exact_keys(params, {"project"}, method)
        return catalog(_open(params["project"]).project)
    if method in {"research_boundary_get", "research_boundary_export", "research_boundary_save"}:
        from . import boundary_study

        args = dict(params)
        project = _open(args.pop("project")).project
        if method == "research_boundary_save":
            from .xenium_review import dispatch

            if args.get("action") != "save":
                raise ValueError("Choose Save in study.")
            return dispatch(args, study=project)
        expected = {"project_id", "content_sha256"}
        write = method == "research_boundary_export"
        exact_keys(args, expected | ({"destination"} if write else set()), method)
        if args["project_id"] != project.meta["project_id"]:
            raise ValueError("Reopen the intended study.")
        if write:
            return boundary_study.export(project, args["content_sha256"], args["destination"])
        return boundary_study.read(project, args["content_sha256"])
    if method in {"research_xenium_field", "research_xenium_save"}:
        from .xenium_review import dispatch as field_action

        if (method == "research_xenium_save") != (params.get("action") == "save"):
            raise ValueError("Choose the matching boundary comparison operation.")
        return field_action(params)
    if method in {"research_anndata_inspect", "research_anndata_marker"}:
        from .anndata_reader import read

        return read(params, marker=method == "research_anndata_marker")
    if method in {
        "research_training_inspect",
        "research_training_export",
        "research_training_import",
    }:
        from .training_exchange import dispatch

        return dispatch(_open(params["project"]), method, params)
    if method == "research_cuda_status":
        from .cuda_runtime import status

        exact_keys(params, set(), method)
        return status()
    if method.startswith(
        (
            "research_cuda_provision",
            "research_spotiflow_provision",
            "research_stardist_provision",
            "research_plantseg_provision",
        )
    ):
        if method.startswith("research_cuda_provision"):
            from . import cuda_runtime

            installer = cuda_runtime.installer()
        elif method.startswith("research_spotiflow_provision"):
            from .spotiflow_provision import installer
        elif method.startswith("research_plantseg_provision"):
            from .plantseg_provision import installer
        else:
            from .stardist_provision import installer
        prefix = f"research_{installer.name}_provision"
        if method == prefix + "_plan" and not params:
            return installer.plan()
        operations = {
            prefix: installer.provision,
            prefix + "_progress": installer.progress,
            prefix + "_cancel": installer.cancel,
        }
        if method not in operations or set(params) != {"install_id"}:
            raise ValueError("Choose an exact runtime installation operation")
        result = operations[method](params["install_id"])
        if method == "research_plantseg_provision":
            from .plantseg_assets import status

            return status()
        return result
    if method in {
        "research_plantseg_status",
        "research_plantseg_install",
        "research_plantseg_register",
    }:
        from . import plantseg_assets, plantseg_decoder_runtime

        if method == "research_plantseg_status":
            exact_keys(params, set(), method)
            return plantseg_assets.status()
        exact_keys(params, {"path"}, method)
        if not isinstance(params["path"], str):
            raise ValueError("Choose a local PlantSeg setup item.")
        if method == "research_plantseg_install":
            return plantseg_assets.install_checkpoint(params["path"])
        plantseg_decoder_runtime.register_runtime(params["path"])
        return plantseg_assets.status()
    if method in {
        "research_spotiflow_status",
        "research_spotiflow_register",
        "research_spotiflow_install",
    }:
        from . import spotiflow_inference

        if method == "research_spotiflow_status":
            exact_keys(params, {"model_id"}, method)
            return spotiflow_inference.spotiflow_status(**params)
        exact_keys(
            params,
            {"path", "model_id"} if method == "research_spotiflow_install" else {"path"},
            method,
        )
        if not isinstance(params.get("path"), str):
            raise ValueError("Select the local Spotiflow setup item")
        if method == "research_spotiflow_register":
            return spotiflow_inference.register_spotiflow_runtime(params["path"])
        return spotiflow_inference.install_spotiflow_model(
            params["path"], model_id=params.get("model_id", spotiflow_inference.MODEL_ID)
        )
    if method in {
        "research_tapenade_status",
        "research_tapenade_register",
        "research_tapenade_install",
    }:
        from . import tapenade_backend

        if method == "research_tapenade_status":
            exact_keys(params, set(), method)
            return tapenade_backend.tapenade_status()
        if set(params) != {"path"} or not isinstance(params["path"], str):
            raise ValueError("Select the local Tapenade setup item")
        if method == "research_tapenade_register":
            return tapenade_backend.register_tapenade_runtime(params["path"])
        return tapenade_backend.install_tapenade_model(params["path"])
    if method in {
        "research_stardist2d_status",
        "research_stardist2d_register",
        "research_stardist2d_install",
    }:
        from . import stardist2d_backend

        if method == "research_stardist2d_status":
            exact_keys(params, {"model_id"}, method)
            return stardist2d_backend.stardist2d_status(**params)
        if not isinstance(params.get("path"), str):
            raise ValueError("Select the local StarDist 2D setup item")
        if method == "research_stardist2d_register":
            exact_keys(params, {"path"}, method)
            return stardist2d_backend.register_stardist2d_runtime(params["path"])
        exact_keys(params, {"path", "model_id"}, method)
        return stardist2d_backend.install_stardist2d_model(
            params["path"], model_id=params.get("model_id", stardist2d_backend.MODEL_ID)
        )
    if method in {"research_care_planaria_status", "research_care_planaria_install"}:
        from . import care_planaria_setup

        if method == "research_care_planaria_status":
            exact_keys(params, set(), method)
            return care_planaria_setup.status()
        exact_keys(params, {"archive_path"}, method)
        if not isinstance(params.get("archive_path"), str):
            raise ValueError("Choose the local CARE Planaria model archive.")
        return care_planaria_setup.install_model(params["archive_path"])
    if method in {"research_spotiflow3d_status", "research_spotiflow3d_install"}:
        from . import spotiflow3d_workbench

        if method == "research_spotiflow3d_status":
            exact_keys(params, {"model_id"}, method)
            return spotiflow3d_workbench.status(params.get("model_id"))
        exact_keys(params, {"model_id", "checkpoint_path"}, method)
        return spotiflow3d_workbench.install(params.get("model_id"), params.get("checkpoint_path"))
    if method in {"research_specialist_status", "research_specialist_install"}:
        from . import zoo_specialists

        if method == "research_specialist_status":
            exact_keys(params, {"model_id"}, method)
            return zoo_specialists.status(params.get("model_id"))
        exact_keys(params, {"model_id", "checkpoint_path"}, method)
        return zoo_specialists.install(params.get("model_id"), params.get("checkpoint_path"))
    if method in {"research_embryo_status", "research_embryo_install"}:
        from . import embryo_boundary

        if method == "research_embryo_status":
            exact_keys(params, set(), method)
            return embryo_boundary.status()
        exact_keys(params, {"checkpoint_path"}, method)
        if not isinstance(params.get("checkpoint_path"), str):
            raise ValueError("Choose the local mouse embryo checkpoint")
        return embryo_boundary.install_checkpoint(params["checkpoint_path"])
    if method in {"research_microsam_status", "research_microsam_install"}:
        from . import microsam_setup
        from .microsam_variants import variant

        if method == "research_microsam_status":
            exact_keys(params, {"model_id"}, method)
            if "model_id" not in params:
                return microsam_setup.status()
            return microsam_setup.status(model_id=variant(params["model_id"]).model_id)
        exact_keys(params, {"checkpoint_path", "model_id"}, method)
        if "checkpoint_path" not in params or not isinstance(params["checkpoint_path"], str):
            raise ValueError("Choose a local µSAM checkpoint file.")
        if "model_id" not in params:
            return microsam_setup.install_checkpoint(params["checkpoint_path"])
        return microsam_setup.install_checkpoint(
            params["checkpoint_path"], model_id=variant(params["model_id"]).model_id
        )
    if method in {"research_livecell_status", "research_livecell_install"}:
        from . import livecell_backend

        if method == "research_livecell_status":
            exact_keys(params, set(), method)
            return livecell_backend.status()
        exact_keys(params, {"path"}, method)
        if not isinstance(params["path"], str):
            raise ValueError("Choose a local LIVECell checkpoint")
        return livecell_backend.install_model(params["path"])
    if method in {"research_instanseg_status", "research_instanseg_install"}:
        from . import instanseg_backend

        if method == "research_instanseg_status" and not params:
            return instanseg_backend.instanseg_status()
        if (
            method == "research_instanseg_install"
            and set(params) == {"path"}
            and isinstance(params["path"], str)
        ):
            return instanseg_backend.install_instanseg_model(params["path"])
        raise ValueError("Choose an exact InstanSeg setup operation")
    if method == "research_volume_model_preview":
        exact_keys(params, {"project", "job_id", "asset"}, method)
        w = _open(params["project"])
        job = w.project.job(params["job_id"])
        if (
            job["operation"] not in {"dynacell_preview", "mindgrab_preview"}
            or job.get("owner") is not None
        ):
            raise PermissionError("Select a matching manual native volume preview")
        return run_job(w, params["job_id"], preview_asset=params["asset"])
    if method == "research_mindgrab_extract":
        from .mindgrab import extract

        exact_keys(
            params,
            {"project", "source_id", "source_sha256", "runtime_archive", "destination"},
            method,
        )
        return extract(
            _open(params["project"]).project,
            params["source_id"],
            params["source_sha256"],
            params["runtime_archive"],
            params["destination"],
        )
    if method == "research_study_storage":
        from .research_project import checked_id
        from .study_storage import inventory

        exact_keys(params, {"project", "project_id"}, method)
        return inventory(params["project"], project_id=checked_id(params["project_id"]))
    if method == "research_observation_contrast_export":
        from .observation_contrast import export_comparison

        exact_keys(params, {"project", "request", "destination"}, method)
        return export_comparison(
            _open(params["project"]).project, params["request"], params["destination"]
        )
    if method == "research_observation_population_export":
        if "y_table_id" in params.get("request", {}):
            from .observation_polygon import export_membership
        else:
            from .observation_populations import export_membership

        exact_keys(params, {"project", "request", "destination"}, method)
        return export_membership(
            _open(params["project"]).project, params["request"], params["destination"]
        )
    if method.startswith("research_cytassist_"):
        from .research_cytassist import cancellation_check
        from .research_cytassist import dispatch as spatial_dispatch

        action = method.removeprefix("research_cytassist_")
        request = {key: value for key, value in params.items() if key != "project"}
        options = {}
        if "_cancel_marker" in request and action in {
            "import",
            "gene",
            "search",
            "lookup",
            "measured_regions",
        }:
            check = cancellation_check(request.pop("_cancel_marker"))
            check()
            options["check"] = check
        try:
            project = _open(params["project"]).project
        except (OSError, RuntimeError):
            raise ValueError("The active spatial study is unavailable") from None
        return spatial_dispatch(project, action, request, **options)
    if method == "research_wound_closure_export_plan":
        from .research_wound_closure import plan

        exact_keys(params, {"project", "report_id"}, method)
        return plan(_open(params["project"]).project, params["report_id"])
    if method == "research_wound_closure_export_grant":
        from .research_wound_closure import grant

        exact_keys(params, {"project", "report_id", "plan_hash", "destination"}, method)
        return grant(
            _open(params["project"]).project,
            params["report_id"],
            params["plan_hash"],
            params["destination"],
        )
    if method == "research_spatial_density_export_plan":
        from .research_spatial_density import plan

        exact_keys(params, {"project", "report_id"}, method)
        return plan(_open(params["project"]).project, params["report_id"])
    if method == "research_spatial_density_export_grant":
        from .research_spatial_density import grant

        exact_keys(params, {"project", "report_id", "plan_hash", "destination"}, method)
        return grant(
            _open(params["project"]).project,
            params["report_id"],
            params["plan_hash"],
            params["destination"],
        )
    if method == "research_intensity_export_plan":
        from .research_intensity_export import plan

        exact_keys(params, {"project", "report_id", "input_kind"}, method)
        return plan(
            _open(params["project"]).project,
            params["report_id"],
            input_kind=params.get("input_kind", "intensity_report"),
        )
    if method == "research_intensity_export_grant":
        from .research_intensity_export import grant

        exact_keys(
            params, {"project", "report_id", "plan_hash", "destination", "input_kind"}, method
        )
        return grant(
            _open(params["project"]).project,
            params["report_id"],
            params["plan_hash"],
            params["destination"],
            input_kind=params.get("input_kind", "intensity_report"),
        )
    if method == "research_data_export_plan":
        from .research_data_export import plan_export

        exact_keys(params, {"project", "request"}, method)
        return plan_export(_open(params["project"]).project, params["request"])
    if method == "research_data_export_grant":
        from .research_data_export import create_export_grant

        exact_keys(params, {"project", "plan_json", "destination"}, method)
        return create_export_grant(
            _open(params["project"]).project, params["plan_json"], params["destination"]
        )
    if method == "research_review_package_export":
        from .research_review_package import export_review_package

        exact_keys(params, {"project", "request", "destination"}, method)
        return export_review_package(
            _open(params["project"]), params["request"], params["destination"]
        )
    if method == "research_compute_targets":
        from .compute_targets import dispatch

        if set(params) != {"directory", "operation", "request", "project"}:
            raise ValueError("Compute settings parameters are incomplete")
        return dispatch(
            params["directory"],
            params["operation"],
            params["request"],
            ResearchProject(params["project"]) if params["project"] else None,
        )
    if method == "research_statistics_figure_export":
        from .research_statistics_figure import export_statistics_figure

        exact_keys(params, {"project", "request", "destination", "application_version"}, method)
        if set(params) != {"project", "request", "destination", "application_version"}:
            raise ValueError("Statistics figure export parameters are incomplete")
        return export_statistics_figure(
            _open(params["project"]).project,
            params["request"],
            params["destination"],
            params["application_version"],
        )
    if method == "research_zarr_display_tiles":
        from .research_project import checked_id
        from .viewer_image import zarr_display_tiles

        allowed_keys = {"project", "request", "verify_view_target"}
        if not ({"project", "request"} <= set(params) <= allowed_keys) or not isinstance(
            params["request"], dict
        ):
            raise ValueError("Choose a study and exact tile request")
        request = params["request"]
        source_id = checked_id(request.get("source_id"))
        workbench = _open_viewer(params["project"])
        if "verify_view_target" in params and params["verify_view_target"] is not None:
            _verify_view_target(workbench, params["verify_view_target"])
        source = workbench.project.source(source_id)
        if source.get("source_kind") != "ome_zarr" or source["sha256"] != request.get(
            "source_sha256"
        ):
            raise ValueError("The displayed OME-Zarr source has changed")
        return {"tiles": zarr_display_tiles(workbench._session(source_id), request)}
    if method == "research_result_search":
        from .research_result_search import cancellation_check

        exact_keys(params, {"project", "request", "_cancel_marker"}, method)
        check = cancellation_check(params["_cancel_marker"]) if "_cancel_marker" in params else None
        if check:
            check()
        return ResearchProject.search_saved_results(
            params["project"], params["request"], check=check
        )
    if method == "research_result_metadata_page":
        if set(params) != {"project", "request"} or not isinstance(params["request"], dict):
            raise ValueError("Result metadata page requires a project and request")
        request = params["request"]
        exact_keys(request, {"limit", "source_id", "cursor"}, method)
        return _open(params["project"]).project.result_metadata_page(**request)
    if method == "research_workspace_visibility":
        from .research_workspace_records import update_visibility

        exact_keys(params, {"project", "request"}, method)
        workbench = _open(params["project"])
        update_visibility(workbench.project, params["request"])
        return workbench.navigation_snapshot()
    if method == "research_source_order":
        from .research_workspace_records import reorder_sources

        exact_keys(params, {"project", "request"}, method)
        workbench = _open(params["project"])
        reorder_sources(workbench.project, params["request"])
        return workbench.navigation_snapshot()
    if method in {
        "research_method_import",
        "research_method_rights_review",
        "research_method_output_grant",
        "research_method_input_export",
    }:
        from .research_methods import (
            NATIVE_AUTHORITY,
            create_output_grant,
            export_input,
            import_package,
            review_rights,
        )

        fields = (
            {"project", "path"}
            if method == "research_method_import"
            else (
                {"project", "request"}
                if method == "research_method_rights_review"
                else {"project", "request", "destination"}
                if method == "research_method_input_export"
                else {"project", "request", "path"}
            )
        )
        exact_keys(params, fields, method)
        if set(params) != fields:
            raise ValueError("Native controlled-method request is incomplete")
        workbench = _open(params["project"])
        if method == "research_method_import":
            return import_package(workbench, params["path"], authority=NATIVE_AUTHORITY)
        if method == "research_method_rights_review":
            return review_rights(workbench, params["request"], authority=NATIVE_AUTHORITY)
        if method == "research_method_input_export":
            return export_input(
                workbench, params["destination"], params["request"], authority=NATIVE_AUTHORITY
            )
        return create_output_grant(
            workbench, params["path"], params["request"], authority=NATIVE_AUTHORITY
        )
    if method == "research_labels_import_grant":
        from .research_labels_import import create_import_grant

        exact_keys(
            params,
            {
                "project",
                "path",
                "source_id",
                "source_sha256",
                "selection",
                "working_bytes",
                "handoff_id",
                "handoff_manifest_path",
            },
            method,
        )
        return create_import_grant(
            _open(params["project"]),
            params["path"],
            params["source_id"],
            params["source_sha256"],
            params["selection"],
            params.get("working_bytes", 512 * 1024**2),
            handoff_id=params.get("handoff_id"),
            handoff_manifest_path=params.get("handoff_manifest_path"),
        )
    if method == "research_image_conversion_plan":
        from .image_conversion import plan_image_conversion

        exact_keys(params, {"project", "source_id", "source_sha256", "format"}, method)
        return plan_image_conversion(
            _open(params["project"]), params["source_id"], params["source_sha256"], params["format"]
        )
    if method == "research_image_convert":
        from .image_conversion import convert_image

        exact_keys(
            params,
            {"project", "source_id", "source_sha256", "format", "destination", "compression"},
            method,
        )
        return convert_image(
            _open(params["project"]),
            params["source_id"],
            params["source_sha256"],
            params["format"],
            params["destination"],
            compression=params.get("compression"),
        )
    if method == "research_usam_handoff_export":
        from .research_usam_handoff import export_usam_handoff

        exact_keys(
            params,
            {"project", "destination", "source_id", "source_sha256", "selection", "working_bytes"},
            method,
        )
        return export_usam_handoff(
            _open(params["project"]),
            params["source_id"],
            params["source_sha256"],
            params["selection"],
            params["destination"],
            params.get("working_bytes", 512 * 1024**2),
        )
    if method == "research_spotiflow_adopt":
        from .spotiflow_inference import MODEL_ID
        from .spotiflow_inference_workbench import adopt

        if set(params) - {"model_id"} != {"project", "binding", "preview_id", "preview_sha256"}:
            raise ValueError("Choose an exact Spotiflow preview and source plane")
        return adopt(
            _open(params["project"]),
            params["binding"],
            params["preview_id"],
            params["preview_sha256"],
            model_id=params.get("model_id", MODEL_ID),
        )
    if method.startswith("research_spotiflow_"):
        from . import spotiflow

        action = method.removeprefix("research_spotiflow_")
        functions = {
            "import": (spotiflow.import_points, {"path", "model"}),
            "list": (spotiflow.list_tables, set()),
            "points": (spotiflow.points, {"id", "offset", "limit"}),
            "counts": (spotiflow.counts, {"id", "result_id", "revision_hash", "offset", "limit"}),
        }
        if action not in functions:
            raise ValueError("Unknown Spotiflow operation")
        fn, fields = functions[action]
        required = fields | {"project", "binding"}
        if set(params) != required:
            raise ValueError("Spotiflow operation requires the exact project, binding and inputs")
        return fn(_open(params["project"]), params["binding"], **{k: params[k] for k in fields})
    if method == "research_organoid_positions_status":
        from .organoid_positions_backend import model_status

        exact_keys(params, set(), method)
        return model_status()
    if method == "research_organoid_positions_install":
        from .organoid_positions_backend import install_organoid_positions_model

        exact_keys(params, {"path"}, method)
        return install_organoid_positions_model(params["path"])
    if method == "research_organoid_positions_adopt":
        from .organoid_positions_workbench import adopt

        exact_keys(params, {"project", "request", "preview_id", "preview_sha256"}, method)
        return adopt(
            _open(params["project"]),
            params["request"],
            params["preview_id"],
            params["preview_sha256"],
        )
    if method == "research_organoid_positions_list":
        from .organoid_positions_workbench import list_sets

        exact_keys(params, {"project", "binding"}, method)
        return list_sets(_open(params["project"]).project, params["binding"])
    if method == "research_organoid_positions_load":
        from .organoid_positions_workbench import load

        exact_keys(params, {"project", "binding", "id"}, method)
        return load(_open(params["project"]).project, params["binding"], params["id"])
    if method == "research_lineage_review":
        from .lineage_review import current

        exact_keys(params, {"project", "binding"}, method)
        return current(_open(params["project"]).project, params["binding"])
    if method == "research_lineage_append":
        from .lineage_review import append

        exact_keys(params, {"project", "binding", "expected", "action"}, method)
        return append(
            _open(params["project"]).project,
            params["binding"],
            params["expected"],
            params["action"],
        )
    if method == "research_lineage_export":
        from .lineage_review import export_audit

        exact_keys(params, {"project", "binding", "expected", "destination"}, method)
        return export_audit(
            _open(params["project"]).project,
            params["binding"],
            params["expected"],
            params["destination"],
        )
    if method == "research_organoidtracker_import":
        from .organoidtracker import import_graph

        exact_keys(params, {"project", "path", "binding", "first", "origin"}, method)
        return import_graph(
            _open(params["project"]).project,
            params["path"],
            params["binding"],
            params["first"],
            params["origin"],
        )
    if method == "research_organoidtracker_load":
        from .organoidtracker import load

        exact_keys(params, {"project", "binding", "id"}, method)
        return load(_open(params["project"]).project, params["binding"], params["id"])
    if method == "research_organoidtracker_list":
        from .organoidtracker import list_graphs

        exact_keys(params, {"project", "binding"}, method)
        return list_graphs(_open(params["project"]).project, params["binding"])
    if method == "research_usam_handoffs":
        from .research_usam_handoff import list_usam_handoffs

        exact_keys(params, {"project"}, method)
        return {"handoffs": list_usam_handoffs(_open(params["project"]))}
    if method == "research_large_exchange_grant":
        from .research_large_exchange import create_exchange_grant

        exact_keys(params, {"project", "source_id", "directory"}, method)
        return create_exchange_grant(
            _open(params["project"]).project, params["source_id"], params["directory"]
        )
    if method == "research_large_export_grant":
        from .research_large_export import create_export_grant

        exact_keys(params, {"project", "result_id", "revision_hash", "destination"}, method)
        return create_export_grant(
            _open(params["project"]).project,
            params["result_id"],
            params["revision_hash"],
            params["destination"],
        )
    if method == "research_particle_motion_export":
        from .particle_motion import export_motion

        exact_keys(params, {"project", "request", "destination"}, method)
        return export_motion(_open(params["project"]), params["request"], params["destination"])
    if method == "research_radial_profile_export":
        from .radial_profile import export_profile

        exact_keys(params, {"project", "request", "destination"}, method)
        return export_profile(_open(params["project"]), params["request"], params["destination"])
    if method == "research_volume_contacts_export":
        from .volume_contacts import export_contacts

        exact_keys(params, {"project", "request", "destination"}, method)
        return export_contacts(_open(params["project"]), params["request"], params["destination"])
    if method == "research_stack_spots_counts_export":
        from .research_spot_counts import export_counts

        exact_keys(params, {"project", "request", "destination"}, method)
        return export_counts(_open(params["project"]), params["request"], params["destination"])
    if method == "research_stack_spots_export":
        from .research_spot_comparison import export_comparison

        exact_keys(params, {"project", "request", "destination"}, method)
        return export_comparison(_open(params["project"]), params["request"], params["destination"])
    if method == "research_volume_region_export":
        from .volume_region_export import export_membership

        exact_keys(params, {"project", "request", "destination"}, method)
        return export_membership(_open(params["project"]), params["request"], params["destination"])
    if method == "research_source_rendered_export":
        from .source_rendered_export import export_rendered_source

        exact_keys(params, {"project", "request", "destination"}, method)
        return export_rendered_source(
            _open(params["project"]), params["request"], params["destination"]
        )
    if method == "research_source_annotations_export":
        from .source_annotation_interchange import export_source_annotations

        exact_keys(
            params,
            {"project", "source_id", "source_sha256", "expected_revision", "destination"},
            method,
        )
        return export_source_annotations(
            _open(params["project"]),
            params["source_id"],
            params["source_sha256"],
            params["expected_revision"],
            params["destination"],
        )
    if method == "research_source_annotations_import":
        from .source_annotation_interchange import import_source_annotations

        exact_keys(
            params,
            {"project", "source_id", "source_sha256", "expected_revision", "path"},
            method,
        )
        return import_source_annotations(
            _open(params["project"]),
            params["source_id"],
            params["source_sha256"],
            params["expected_revision"],
            params["path"],
        )
    if method == "research_import_legacy_project":
        from .research_legacy_import import import_legacy_project

        exact_keys(params, {"project", "legacy_project", "items"}, method)
        return import_legacy_project(
            _open(params["project"]), params["legacy_project"], params["items"]
        )
    if method == "research_project_upgrade_copy":
        from .research_session import clone_study

        exact_keys(params, {"project", "destination"}, method)
        copy = clone_study(_open(params["project"]).project, params["destination"], upgrade_v1=True)
        return {"schema": copy.meta["schema"], "project_id": copy.meta["project_id"]}
    if method == "research_project_clone":
        from .research_session import clone_study

        exact_keys(params, {"project", "destination"}, method)
        project = clone_study(_open(params["project"]).project, params["destination"])
        return _open(str(project.root)).snapshot()
    if method == "research_virtual_stain":
        from .research_virtual_stain import run

        if set(params) != {"project", "request", "destination", "checkpoint"}:
            raise ValueError("Incomplete or unknown desktop virtual stain parameters")
        return run(
            _open(params["project"]), params["request"], params["destination"], params["checkpoint"]
        )
    if method == "research_acquisition":
        from .native_acquisition import browse

        exact_keys(params, {"source"}, method)
        return browse(params["source"])
    if method == "research_acquisition_preview":
        from .native_acquisition import preview

        fields = {"source", "identity", "series", "c", "z", "t", "thumbnail"}
        if "detail" in params and params["detail"] is not None:
            fields.add("detail")
        exact_keys(params, fields, method)
        return preview(**params)
    if method == "research_lif_spectrum":
        from .vendor_conversion import inspect_lif

        if set(params) != {"source", "roi", "expected_sha256"}:
            raise ValueError("Incomplete or unknown Leica spectrum request")
        return {"scan": inspect_lif(**params)}
    if method in {"research_lif_unmix", "research_lif_unmix_export"}:
        from .lif_unmix import unmix

        keys = {"source", "expected_sha256", "areas"}
        if method == "research_lif_unmix_export":
            keys.update(("destination", "result_sha256"))
            if not params.get("destination"):
                raise ValueError("Choose a destination for the spectral maps.")
        if set(params) != keys:
            raise ValueError("Incomplete or unknown reference map request")
        return unmix(**params)
    if method == "research_vendor_inspect":
        from .vendor_conversion import inspect_vendor

        exact_keys(params, {"source", "jar", "java"}, method)
        return inspect_vendor(params["source"], params["jar"], params["java"])
    if method == "research_vendor_convert":
        from .research_vendor import convert_and_import

        values = dict(params)
        workbench = _open(values.pop("project"))
        return convert_and_import(workbench, values)
    if method == "research_project_export":
        from .research_interchange import export_project

        fields = dict(params)
        indexed = fields.pop("include_indexed", False)
        boundary_fields = fields.pop("include_boundary_fields", False)
        include = fields.pop("include_cytassist", False)
        exact_keys(fields, {"project", "destination"}, method)
        return export_project(
            _open(fields["project"]).project,
            fields["destination"],
            include_cytassist=include,
            include_indexed=indexed,
            include_boundary_fields=boundary_fields,
        )
    if method == "research_project_import":
        from .research_interchange import import_project

        exact_keys(params, {"archive", "destination"}, method)
        project = import_project(params["archive"], params["destination"])
        return _open(str(project.root)).snapshot()
    if method == "research_recipe_export":
        from .research_interchange import export_recipe

        exact_keys(params, {"project", "recipe_id", "source_id", "destination"}, method)
        return export_recipe(
            _open(params["project"]),
            params["recipe_id"],
            params["source_id"],
            params["destination"],
        )
    if method == "research_recipe_import":
        from .research_interchange import import_recipe

        exact_keys(
            params,
            {
                "project",
                "path",
                "bindings",
                "recipe_id",
                "expected_revision",
                "require_exact_sources",
            },
            method,
        )
        return import_recipe(
            _open(params["project"]),
            params["path"],
            params["bindings"],
            recipe_id=params.get("recipe_id"),
            expected_revision=params.get("expected_revision", 0),
            require_exact_sources=params.get("require_exact_sources", False),
        )
    if method == "research_vision_handoff":
        from .vision_handoff import create_vision_handoff

        exact_keys(params, {"project", "request", "destination", "source_sha256"}, method)
        workbench = _open(params["project"])
        source = workbench.project.source(params["request"]["source_id"], verify=True)
        if source["sha256"] != params["source_sha256"]:
            raise ValueError("Vision handoff source identity changed")
        return create_vision_handoff(workbench, params["request"], params["destination"])
    if method in (
        "research_boundary_access",
        "research_share_instrument",
        "research_share_plate_groups",
        "research_share_plate_assay",
    ):
        from .research_agent_setup import create_agent_access

        instrument = method != "research_boundary_access"
        preset = {
            "research_boundary_access": "boundary-counts-only",
            "research_share_instrument": "instrument-view-only",
            "research_share_plate_groups": "plate-groups-only",
            "research_share_plate_assay": "plate-assay-only",
        }[method]
        key = "instrument_view" if instrument else "content_sha256"
        exact_keys(params, {"project", "project_id", key, "expires_at", "destination"}, method)
        workbench = _open(params["project"])
        if workbench.project.meta["project_id"] != params["project_id"]:
            raise ValueError("Reopen the intended study.")
        return create_agent_access(
            workbench,
            {
                "preset": preset,
                "client": "other",
                ("instrument_view" if instrument else "boundary_sha256"): params[key],
                "expires_at": params["expires_at"],
                "limits": {"cpu_seconds": 60, "memory_bytes": 4 * 1024**3, "concurrency": 1},
            },
            params["destination"],
        )
    if method == "research_agent_access":
        from .research_agent_setup import create_agent_access

        exact_keys(params, {"project", "request", "destination", "export_root"}, method)
        if not isinstance(params["request"], dict):
            raise ValueError("Choose an agent access request.")
        if params["request"].get("preset") in (
            "instrument-view-only",
            "plate-groups-only",
            "plate-assay-only",
        ):
            raise ValueError("Open the saved comparison in Data Analysis to share it.")
        if params["request"].get("preset") == "boundary-counts-only":
            raise ValueError("Open the saved comparison and grant field counts there.")
        return create_agent_access(
            _open(params["project"]),
            params["request"],
            params["destination"],
            params.get("export_root"),
        )
    if method == "research_agent_session_control":
        from .agent_sessions import control_agent_session

        exact_keys(params, {"project", "request"}, method)
        return control_agent_session(_open(params["project"]), params["request"])
    if method == "research_import_model":
        from .research_models import import_model

        exact_keys(
            params,
            {"project", "path", "working_bytes", "recovery_model_id", "expected_package_sha256"},
            method,
        )
        return import_model(
            _open(params["project"]),
            params["path"],
            params["working_bytes"],
            params.get("recovery_model_id"),
            params.get("expected_package_sha256"),
        )
    if method == "research_create_example":
        exact_keys(params, {"path"}, method)
        from .research_example import create_example_study

        project = create_example_study(params["path"])
        return _open(str(project.root)).snapshot()
    if method == "research_create":
        exact_keys(params, {"path", "title"}, method)
        project = ResearchProject.create(params["path"], params["title"])
        return _open(str(project.root)).snapshot()
    if method == "research_activity":
        from .research_activity import activity_update

        exact_keys(params, {"project", "project_id", "cursor"}, method)
        return activity_update(_open(params["project"]), params["project_id"], params["cursor"])
    if method in {"research_snapshot", "research_navigation_snapshot"}:
        exact_keys(params, {"project"}, method)
        workbench = _open(params["project"])
        reconcile_jobs(workbench.project)
        if method == "research_navigation_snapshot":
            return workbench.navigation_snapshot()
        return workbench.snapshot()
    if method == "research_import":
        if set(params) - {"include_import_receipt", "acquisition"} not in (
            {"project", "paths", "kind"},
            {"project", "paths", "kind", "relative_paths"},
            {"project", "paths", "kind", "relative_paths", "import_root"},
        ):
            raise ValueError("research_import contains invalid fields")
        include_receipt = params.get("include_import_receipt", False)
        if not isinstance(include_receipt, bool):
            raise ValueError("include_import_receipt must be a boolean")
        workbench = _open(params["project"])
        paths = params["paths"]
        acquisition = {}
        if "acquisition" in params:
            selection = params["acquisition"]
            exact_keys(selection, {"series", "identity"}, "acquisition selection")
            if (
                params["kind"] != "files"
                or "import_root" in params
                or not isinstance(paths, list)
                or len(paths) != 1
                or not isinstance(paths[0], str)
                or Path(paths[0]).suffix.lower() not in {".lif", ".czi"}
                or type(selection["series"]) is not int
                or not 0 <= selection["series"] < 4096
                or not isinstance(selection["identity"], str)
                or len(selection["identity"]) != 64
            ):
                raise ValueError("Choose one series from an inspected acquisition.")
            acquisition = {
                "series": selection["series"],
                "acquisition_identity": selection["identity"],
            }
        relative_paths = params.get("relative_paths")
        if relative_paths is None and isinstance(paths, list):
            relative_paths = [Path(item).name if isinstance(item, str) else "" for item in paths]
        if not isinstance(paths, list) or not 1 <= len(paths) <= 10000:
            raise ValueError("Select 1-10000 source paths")
        if (
            not isinstance(relative_paths, list)
            or len(relative_paths) != len(paths)
            or any(
                not isinstance(item, str)
                or not item
                or len(item.encode("utf-8")) > 4096
                or Path(item).is_absolute()
                or ".." in Path(item).parts
                for item in relative_paths
            )
        ):
            raise ValueError("Source relative paths are invalid")
        from .source_browser_location import associate_import_root, prepare_import_root

        if params.get("import_root") is not None and params.get("kind", "files") != "files":
            raise ValueError("Only an explicit image-folder selection can declare an import root")
        root_plan = prepare_import_root(params.get("import_root"), paths, relative_paths)
        imported = []
        if params.get("kind") == "dicom":
            imported.append(workbench.project.register_medical_source(paths))
        elif params.get("kind", "files") in {"files", "ome_zarr"}:
            for source, relative_path in zip(paths, relative_paths, strict=True):
                if not isinstance(source, str) or not Path(source).is_absolute():
                    raise ValueError("Source picker must provide absolute file paths")
                if source.lower().endswith((".nii", ".nii.gz", ".nrrd", ".nhdr")):
                    imported.append(workbench.project.register_medical_source(source))
                else:
                    if Path(source).suffix.lower() in {".lif", ".czi"} and not acquisition:
                        raise ValueError("Open a microscope acquisition and choose a series.")
                    imported.append(
                        workbench.import_native(source, relative_path=relative_path, **acquisition)
                    )
        else:
            raise ValueError("Unknown import kind")
        associate_import_root(workbench.project, imported, root_plan)
        from .research_workspace_records import read_visibility, update_visibility

        visibility = read_visibility(workbench.project)
        reopened = {
            item["id"]: item for item in imported if item["id"] in visibility["data"]["sources"]
        }
        if reopened:
            update_visibility(
                workbench.project,
                {
                    "expected_revision": visibility["revision"],
                    "sources": [
                        {"id": item["id"], "sha256": item["sha256"], "visible": True}
                        for item in reopened.values()
                    ],
                    "results": [],
                },
            )
        snapshot = workbench.navigation_snapshot()
        if include_receipt:
            return {
                "snapshot": snapshot,
                "imported_sources": [
                    {"id": source["id"], "sha256": source["sha256"]} for source in imported
                ],
            }
        return snapshot
    if method == "research_batch_export_plan":
        exact_keys(params, {"project", "bindings"}, method)
        workbench = _open(params["project"])
        bindings = params["bindings"]
        if not isinstance(bindings, list) or not 1 <= len(bindings) <= 10000:
            raise ValueError("Choose 1-10000 reviewed result revisions")
        items = []
        seen_results: set[str] = set()
        seen_paths: set[str] = set()
        seen_export_targets: set[tuple[str, str]] = set()
        for binding in bindings:
            exact_keys(
                binding,
                {"source_id", "source_sha256", "result_id", "revision_hash"},
                "batch export binding",
            )
            result = workbench.project.result(binding["result_id"])
            source = workbench.project.source(binding["source_id"], verify=True)
            if result["id"] in seen_results:
                raise ValueError("Choose each reviewed result revision once")
            if (
                result["source_id"] != source["id"]
                or result["revision_hash"] != binding["revision_hash"]
                or source["sha256"] != binding["source_sha256"]
            ):
                raise ValueError("A selected result no longer matches its exact source revision")
            from .research_review import is_human_reviewed

            review = workbench.project.review_state(result["id"])
            if not is_human_reviewed(review):
                raise ValueError(
                    "Every batch export result must be explicitly reviewed by a human researcher"
                )
            relative_path = source.get("private_relative_path") or source["name"]
            relative = Path(relative_path)
            if relative.is_absolute() or ".." in relative.parts or not relative.name:
                raise ValueError("A source has an invalid mirrored export path")
            portable = relative.as_posix()
            folded = portable.casefold()
            if folded in seen_paths:
                raise ValueError("Selected sources have conflicting mirrored export paths")
            export_basename = _research_export_basename(relative.name)
            export_target = (relative.parent.as_posix().casefold(), export_basename.casefold())
            if export_target in seen_export_targets:
                raise ValueError("Selected sources have conflicting mirrored export targets")
            seen_paths.add(folded)
            seen_export_targets.add(export_target)
            seen_results.add(result["id"])
            measurements = result.get("provenance", {}).get("measurements", [])
            items.append(
                {
                    "source_id": source["id"],
                    "result_id": result["id"],
                    "revision_hash": result["revision_hash"],
                    "source_relative_path": portable,
                    "export_basename": export_basename,
                    "object_count": len(measurements) if isinstance(measurements, list) else 0,
                }
            )
        return {"items": items}
    fields = {
        "research_execute": {"project", "operation", "request", "verify_view_target"},
        "research_submit_batch": {"project", "batch_id", "tasks"},
        "research_submit": {"project", "request", "request_key", "operation"},
        "research_run": {"project", "job_id"},
        "research_cancel": {"project", "job_id"},
        "research_review": {"project", "result_id", "revision_hash", "disposition"},
        "research_export_working_layers": {"project", "result_id", "revision_hash", "destination"},
        "research_export": {"project", "result_id", "revision_hash", "destination"},
        "research_export_correction_effect": {"project", "receipt_sha256", "destination"},
        "research_workflow_export": {
            "project",
            "run_id",
            "result_id",
            "revision_hash",
            "destination",
        },
        "research_relink": {"project", "source_id", "candidate"},
    }
    if method not in fields:
        raise ValueError("Unknown research desktop method")
    exact_keys(params, fields[method], method)
    if method == "research_execute" and params.get("operation") in _READONLY_VIEWER_OPERATIONS:
        workbench = _open_viewer(params["project"])
    else:
        workbench = _open(params["project"])
    if method == "research_execute":
        if params.get("verify_view_target") is not None:
            _verify_view_target(workbench, params["verify_view_target"])
        if params["operation"] == "tissue_model_import":
            from .research_tissue_integration import native_import

            return native_import(params["request"])
        if params["operation"] in TASK_OPERATIONS:
            raise ValueError("Submit a durable task before execution")
        return workbench.execute(params["operation"], params["request"])
    if method == "research_submit_batch":
        return submit_batch(workbench, params["batch_id"], params["tasks"])
    if method == "research_submit":
        return submit_job(
            workbench,
            params["request"],
            params["request_key"],
            params.get("operation", "run_recipe"),
        )
    if method == "research_run":
        if workbench.project.job(params["job_id"])["operation"] in {
            "tissue_model_preview",
            "tissue_model_run",
        }:
            from .research_tissue_integration import run_disposable

            return run_disposable(workbench.project, params["job_id"])
        try:
            return run_job(workbench, params["job_id"])
        except InterruptedError:
            # A running stack detector raises at a cancellation checkpoint.
            # Give the desktop the same receipt as a cancellation before start.
            job = workbench.project.job(params["job_id"])
            if (
                job["operation"] == "spotiflow3d_run"
                and job["state"] == "cancelled"
                and job["cancel_requested"]
                and not job["result_ids"]
            ):
                return {"job": public_job(job)}
            raise
    if method == "research_cancel":
        return cancel_job(workbench.project, params["job_id"])
    if method == "research_review":
        return workbench.project.review(
            params["result_id"], params["revision_hash"], params["disposition"]
        )
    if method == "research_workflow_export":
        from .research_workflow import export_run

        return export_run(
            workbench, {key: value for key, value in params.items() if key != "project"}
        )
    if method == "research_export_correction_effect":
        from .research_correction_effect import export_effect

        return export_effect(workbench.project, params["receipt_sha256"], params["destination"])
    if method == "research_relink":
        if workbench.project.source(params["source_id"]).get("locator_state") == "relink-required":
            from .research_interchange import relink_interchanged_source

            return relink_interchanged_source(
                workbench.project, params["source_id"], params["candidate"]
            )
        return workbench.project.relink(params["source_id"], params["candidate"])
    from .research_export import export_research_result, export_working_layers

    writer = (
        export_working_layers
        if method == "research_export_working_layers"
        else export_research_result
    )
    return writer(
        workbench.project, params["result_id"], params["revision_hash"], params["destination"]
    )
