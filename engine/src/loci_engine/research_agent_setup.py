"""Create a private, bounded MCP access bundle from the trusted desktop UI."""

from __future__ import annotations

import hashlib
import json
import os
import re
import shlex
import shutil
import tempfile
import uuid
from contextlib import contextmanager, suppress
from pathlib import Path
from typing import Any

from .agent_plugin import (
    antigravity_documents,
    codex_config,
    codex_documents,
    plugin_documents,
    table_verification_prompt,
)
from .agent_policy import (
    _RUNTIME_KEYS,
    BOUNDARY_ACTION,
    DISCLOSURES,
    INSTRUMENT_ACTION,
    PERMISSION_MODES,
    PLATE_ASSAY_ACTION,
    boundary_grants,
    instrument_grants,
    load_policy,
    plate_assay_grants,
    table_only_grants,
    write_policy,
)
from .agent_sessions import _discard_revoked_policy, register_policy
from .export import _fsync_directory, _rename_noreplace
from .quantitative import exact_keys, finite_number
from .research_process import research_command
from .research_project import checked_text
from .windows_paths import local_io_path, validate_windows_path
from .workbench import Workbench, runtime_record


def _shell_path(path: Path) -> str:
    if os.name == "nt":
        return "'" + re.sub(r"['\u2018-\u201b]", lambda match: "'" + match[0], str(path)) + "'"
    return shlex.quote(str(path))


def _nuclei_model_pins(workbench: Workbench) -> tuple[dict[str, str], dict[str, str]]:
    from .research_models import (
        NUCLEI_MODEL_PACKAGE_ID,
        NUCLEI_MODEL_PACKAGE_SHA256,
        agent_policy_model_grants,
    )

    package = {"id": NUCLEI_MODEL_PACKAGE_ID, "sha256": NUCLEI_MODEL_PACKAGE_SHA256}
    grants = agent_policy_model_grants(workbench)
    if package not in grants["model_packages"] or len(grants["runtimes"]) != 1:
        raise ValueError(
            "Install the verified BioImage.IO nuclei ONNX model in this study "
            "and qualify it on the available CPU runtime before granting model access"
        )
    (runtime,) = grants["runtimes"]
    return package, {key: runtime[key] for key in _RUNTIME_KEYS}


def _puma_pins(
    workbench: Workbench, request: dict[str, Any], validated: dict[str, Any]
) -> tuple[dict[str, str], dict[str, str]]:
    """Check the displayed request against the selected grant, never enlarge its crop."""
    from . import research_tissue_integration as tissue

    value = request["tissue_model"]
    if type(value) is not dict or value.get("source_id") != validated["source_id"]:
        raise ValueError("Choose PUMA for the selected image only.")
    accepted = tissue.preflight(workbench, "tissue_model_status", value)
    if accepted["context_selection"] != validated["selection"]:
        raise ValueError("Select the complete native plane for PUMA normalization.")
    if accepted["working_bytes"] != request["limits"]["memory_bytes"]:
        raise ValueError("Use the displayed agent memory limit for PUMA.")
    if tissue.runtime_metadata_status()["status"] != "metadata-matches-unverified":
        raise ValueError("The required PUMA CPU runtime is unavailable.")
    status = tissue.store.inspect_store(tissue.model_root(), check=lambda: None, verify=True)
    model = tissue.puma_profile()["model"]
    if (
        not status["files_verified"]
        or status["weights_sha256"] != model["sha256"]
        or status["conversion_receipt_sha256"] != model["conversion_receipt_sha256"]
    ):
        raise ValueError("Set up the verified PUMA files in Model Zoo before sharing.")
    return {"id": model["artifact_id"], "sha256": model["sha256"]}, tissue.policy_runtime()


def _whole_source_grants(workbench, scope, selected_source):
    exact_keys(scope, {"mode", "sources"}, "agent source scope")
    bindings = scope.get("sources")
    if (
        scope.get("mode") != "study-sources"
        or not isinstance(bindings, list)
        or not 1 <= len(bindings) <= 1000
    ):
        raise ValueError("Choose an explicit snapshot of 1-1000 study sources")
    grants, seen = [], set()
    for binding in bindings:
        exact_keys(binding, {"id", "sha256"}, "source binding")
        source = workbench.project.source(binding.get("id"), verify=True)
        if source["id"] in seen or source["sha256"] != binding.get("sha256"):
            raise ValueError("The chosen study source identities changed or are duplicated")
        seen.add(source["id"])
        if source.get("source_kind") in {"native", "whole_slide", "ome_zarr"}:
            metadata = workbench.inspect(source["id"])["metadata"]
            dimensions = metadata["dimensions"]
            levels = len(metadata["levels"])
        else:
            shape = source["metadata"]["shape"]
            dimensions = {
                "x": shape[-1],
                "y": shape[-2],
                "z": shape[0] if len(shape) == 3 else 1,
                "t": 1,
                "c": 1,
            }
            levels = 1
        if any(not 1 <= dimensions[axis] <= 4096 for axis in ("c", "z", "t")):
            raise ValueError(
                "Whole-source access supports at most 4096 indices per C/Z/T axis; "
                "choose a bounded source region"
            )
        grants.append(
            {
                "id": source["id"],
                "sha256": source["sha256"],
                "crop": {"x": 0, "y": 0, "width": dimensions["x"], "height": dimensions["y"]},
                "t": list(range(dimensions["t"])),
                "c": list(range(dimensions["c"])),
                "z": list(range(dimensions["z"])),
                "level": list(range(levels)),
                "measurement_channels": list(range(dimensions["c"])),
            }
        )
    if selected_source not in seen:
        raise ValueError("The selected analysis source must belong to the chosen study scope")
    return grants


def _interactive_grants(
    workbench: Workbench, request: dict[str, Any], validated: dict[str, Any]
) -> dict[str, Any] | None:
    if "interactive" not in request:
        return None
    value = request["interactive"]
    expected = {
        "allow_image",
        "allow_display",
        "allow_handoff",
        "channels",
        "handoff_names",
        "parameters",
    }
    exact_keys(value, expected, "interactive agent access")
    if set(value) != expected:
        raise ValueError("Interactive access requires every explicit permission and range")
    for name in ("allow_image", "allow_display", "allow_handoff"):
        if not isinstance(value[name], bool):
            raise ValueError("Interactive operation grants must be boolean")
    channels = value["channels"]
    if (
        not isinstance(channels, list)
        or len(channels) > 16
        or any(isinstance(c, bool) or not isinstance(c, int) for c in channels)
        or channels != sorted(set(channels))
    ):
        raise ValueError("Interactive channels must be a sorted unique list of at most 16 indices")
    if channels and not any(
        value[name] for name in ("allow_image", "allow_display", "allow_handoff")
    ):
        raise ValueError("Interactive channels require an image, display or handoff grant")
    if not channels and any(
        value[name] for name in ("allow_image", "allow_display", "allow_handoff")
    ):
        raise ValueError("Interactive image or display access requires explicit channels")
    for channel in channels:
        workbench.selection(validated["source_id"], {**validated["selection"], "c": channel})
    names = value["handoff_names"]
    if not isinstance(names, list) or any(
        not isinstance(name, str) or not name.endswith(".loci-vision") for name in names
    ):
        raise ValueError("Vision handoff names must end with .loci-vision")
    if not value["allow_handoff"] and names:
        raise ValueError("Vision handoff names require an explicit handoff grant")
    if value["allow_handoff"] and not names:
        raise ValueError("Vision handoff requires explicit filenames")
    if not isinstance(request["export_names"], list) or any(
        not isinstance(name, str) for name in request["export_names"]
    ):
        raise ValueError("Export names must be an explicit list of filenames")
    combined_names = request["export_names"] + names
    if len(set(combined_names)) != len(combined_names):
        raise ValueError("Export and handoff filenames must be unique")
    parameters = value["parameters"]
    exact_keys(parameters, {"threshold", "min_size"}, "experimental parameters")
    if parameters:
        if not (request["allow_preview"] or request["allow_run"]):
            raise ValueError("Experimental parameters require a preview or run grant")
        segmentation = validated["recipe"].get("segmentation")
        if not isinstance(segmentation, dict):
            raise ValueError("Experimental parameters require a base segmentation recipe")
        for name, bounds in parameters.items():
            exact_keys(bounds, {"min", "max"}, "experimental range")
            if set(bounds) != {"min", "max"}:
                raise ValueError("Experimental ranges require explicit min and max")
            minimum, maximum = (0, 1e20) if name == "min_size" else (-1e30, 1e30)
            try:
                low = finite_number(bounds["min"], "range minimum", minimum, maximum)
                high = finite_number(bounds["max"], "range maximum", minimum, maximum)
                if low > high:
                    raise ValueError("Experimental minimum must not exceed maximum")
                finite_number(segmentation.get(name), "base parameter", low, high)
            except OverflowError as exc:
                raise ValueError("Experimental ranges must be finite bounded numbers") from exc
    disclosures = set(request["disclosures"])
    metadata = {"geometry", "provenance", "agent_metadata"}
    if value["allow_image"] and "previews" not in disclosures:
        raise ValueError("Image access requires explicit previews disclosure")
    if value["allow_display"] and not metadata <= disclosures:
        raise ValueError("Display access requires geometry, provenance and agent_metadata")
    if value["allow_handoff"] and not metadata | {"previews"} <= disclosures:
        raise ValueError(
            "Vision handoff requires previews, geometry, provenance and agent_metadata"
        )
    if parameters and not metadata <= disclosures:
        raise ValueError("Experimental parameters require geometry, provenance and agent_metadata")
    return value


def _source_access(workbench, request, export_root):
    expected = {
        "source_id",
        "selection",
        "recipe",
        "allow_preview",
        "allow_run",
        "allow_export",
        "export_names",
        "disclosures",
        "limits",
    }
    optional = {
        "interactive",
        "delegation",
        "actions",
        "source_scope",
        "export_scope",
        "permission_mode",
        "allow_workflow_graph",
        "allow_task_records",
        "volume_views",
        "client",
        "allow_nuclei_model",
        "tissue_model",
        "zoo_models",
        "allow_cellpose_model",
        "cellpose_profile_id",
        "allow_cellpose_setup_request",
        "cellpose_measurement_channels",
        "saved_table_sha256",
    }
    exact_keys(request, expected | optional, "agent access")
    if set(request) - optional != expected:
        raise ValueError("Agent access requires every explicit permission and limit")
    client = request.get("client")
    if "client" in request and client not in ("codex", "antigravity", "claude", "other"):
        raise ValueError("Choose a supported assistant client")
    allow_nuclei_model = request.get("allow_nuclei_model", False)
    if type(allow_nuclei_model) is not bool:
        raise ValueError("Nuclei model access requires an explicit boolean")
    allow_cellpose_model = request.get("allow_cellpose_model", False)
    if type(allow_cellpose_model) is not bool:
        raise ValueError("Cellpose model access requires an explicit boolean")
    allow_setup = request.get("allow_cellpose_setup_request", False)
    if type(allow_setup) is not bool:
        raise ValueError("Cellpose setup requests require an explicit boolean")
    if "cellpose_measurement_channels" in request and not allow_cellpose_model:
        raise ValueError("Additional measurement channels require explicit Cellpose model access")
    if "cellpose_profile_id" in request and not allow_cellpose_model:
        raise ValueError("A Cellpose checkpoint choice requires explicit model access")
    if "permission_mode" in request and request["permission_mode"] not in PERMISSION_MODES:
        raise ValueError("Choose inspect_only, ask_approval or full_access permission mode")
    for name in ("allow_preview", "allow_run", "allow_export"):
        if not isinstance(request[name], bool):
            raise ValueError("Agent operation grants must be boolean")
    recipe = request["recipe"]
    if isinstance(recipe, dict) and recipe.get("references"):
        raise ValueError("Agent access does not yet support separately scoped reference images")
    validated = workbench.validate_recipe(
        {key: request[key] for key in ("source_id", "selection", "recipe")}
    )
    limits = request["limits"]
    exact_keys(limits, {"cpu_seconds", "memory_bytes", "concurrency"}, "agent limits")
    memory = limits.get("memory_bytes")
    if (
        isinstance(memory, bool)
        or not isinstance(memory, int)
        or validated["recipe"]["working_bytes"] > memory
    ):
        raise ValueError("The recipe working-memory budget exceeds the agent memory limit")
    disclosures = request["disclosures"]
    if not isinstance(disclosures, list) or not all(isinstance(item, str) for item in disclosures):
        raise ValueError("Agent disclosures must be an explicit list")
    if request["allow_preview"] and "previews" not in disclosures:
        raise ValueError("Preview access requires explicit previews disclosure")
    interactive = _interactive_grants(workbench, request, validated)
    delegation = request.get("delegation")
    if "delegation" in request:
        delegation_keys = {"client_id", "expires_at", "result_scope", "allow_review"}
        exact_keys(delegation, delegation_keys, "agent delegation")
        if set(delegation) != delegation_keys or type(delegation["allow_review"]) is not bool:
            raise ValueError(
                "Delegation requires a client, expiry, result scope and explicit review permission"
            )
        if "agent_metadata" not in disclosures:
            raise ValueError("Delegation requires analysis context disclosure")
    if allow_setup and (delegation is None or delegation["result_scope"] != "granted-sources"):
        raise ValueError("Cellpose setup requests require a source-scoped delegation")
    actions = request.get("actions", [])
    allow_graph = request.get("allow_workflow_graph", False)
    allow_tasks = request.get("allow_task_records", False)
    if type(allow_tasks) is not bool:
        raise ValueError("Plan and assessment permission must be boolean")
    if allow_tasks and (
        delegation is None
        or delegation["result_scope"] != "granted-sources"
        or not set(disclosures) >= DISCLOSURES
    ):
        raise ValueError(
            "Plans and assessments require source-scoped delegation and all response disclosures"
        )
    if type(allow_graph) is not bool:
        raise ValueError("Workflow graph permission must be boolean")
    if allow_graph and (
        delegation is None
        or delegation["result_scope"] != "granted-sources"
        or not set(disclosures) >= DISCLOSURES
    ):
        raise ValueError(
            "Workflow graphs require source-scoped delegation and all response disclosures"
        )
    if not isinstance(actions, list) or any(not isinstance(item, str) for item in actions):
        raise ValueError("Research actions must be an explicit list")
    from . import agent_zoo

    zoo_packages, zoo_actions = agent_zoo.validate_grants(
        request.get("zoo_models", []), memory=memory, study="source_scope" in request
    )
    share_puma = "tissue_model" in request
    if actions or allow_nuclei_model or allow_cellpose_model or zoo_packages or share_puma:
        from .agent_cellpose import CELLPOSE_ACTIONS
        from .research_action_registry import ACTION_NAMES, TASK_ACTIONS
        from .research_models import MODEL_OPERATIONS
        from .research_tissue_integration import OPERATIONS as tissue_operations

        if len(set(actions)) != len(actions) or not set(actions) <= ACTION_NAMES:
            raise ValueError("Choose unique supported research actions")
        if share_puma:
            if "source_scope" in request:
                raise ValueError("Confirm H&E for one selected image before sharing PUMA.")
            if len(zoo_packages) >= agent_zoo.MAX_MODELS:
                raise ValueError("Remove another image model before sharing PUMA.")
            required_actions = tissue_operations | {"tissue_model_profiles", "task_preview_get"}
            if (
                not request["allow_preview"]
                or not request["allow_run"]
                or request.get("permission_mode") == "inspect_only"
                or not required_actions <= set(actions)
            ):
                raise ValueError("PUMA requires explicit preview, inspection and run permissions.")
        elif set(actions) & tissue_operations:
            raise ValueError("Select the installed PUMA model before granting tissue actions.")
        if (set(actions) & agent_zoo.ACTIONS) - zoo_actions:
            raise ValueError("Select an installed model before granting that action.")
        actions = sorted(set(actions) | zoo_actions)
        if allow_nuclei_model:
            actions = [*actions, *sorted(MODEL_OPERATIONS - set(actions))]
        elif set(actions) & MODEL_OPERATIONS:
            raise ValueError("Model actions require explicit nuclei model access")
        if allow_cellpose_model:
            actions = [*actions, *sorted((CELLPOSE_ACTIONS | {"task_preview_get"}) - set(actions))]
        elif set(actions) & CELLPOSE_ACTIONS:
            raise ValueError("Cellpose actions require explicit Cellpose model access")
        if (
            delegation is None
            or delegation["result_scope"] != "granted-sources"
            or not set(disclosures) >= DISCLOSURES
        ):
            raise ValueError(
                "Research actions require source-scoped delegation and all response disclosures"
            )
        if set(actions) & TASK_ACTIONS and not request["allow_run"]:
            raise ValueError("Mutating research actions require explicit run permission")
    export_mode = request.get("export_scope", "listed")
    if export_mode not in {"listed", "directory"}:
        raise ValueError("Choose listed names or new names within the selected export directory")
    if export_mode == "directory" and (delegation is None or not request["allow_export"]):
        raise ValueError("New export names require explicit delegated export permission")
    if "source_scope" in request and delegation is None:
        raise ValueError("Study source access requires an explicit delegation")
    allow_handoff = interactive is not None and interactive["allow_handoff"]
    if request["allow_export"]:
        required = {"geometry", "source_names", "previews", "measurements", "provenance"}
        if not required <= set(disclosures) or export_root is None:
            raise ValueError(
                "Export requires all result disclosures and a chosen local export folder"
            )
        if not request["allow_run"] and delegation is None:
            raise ValueError("Export requires the exact recipe run grant to authorize its result")
    elif request["export_names"]:
        raise ValueError("Export destinations require an explicit export grant")
    if allow_handoff and export_root is None:
        raise ValueError("Vision handoff requires a chosen local export folder")
    if not (request["allow_export"] or allow_handoff) and export_root is not None:
        raise ValueError("Export destinations require an explicit export or handoff grant")
    selection = validated["selection"]
    source = workbench.project.source(validated["source_id"], verify=True)
    nuclei_pins = None
    if allow_nuclei_model:
        metadata = source["metadata"]
        if (
            "z_stop" in selection
            or metadata.get("sample_semantics") in {"RGB", "RGBA"}
            or (metadata.get("rgb") is True)
        ):
            raise ValueError("Nuclei model access requires a single Z plane of a scalar source")
        nuclei_pins = _nuclei_model_pins(workbench)
    cellpose_pins = None
    measurement_channels = set(validated["recipe"]["measurement_channels"])
    if allow_cellpose_model:
        from .agent_cellpose import granted_checkpoint, require_scalar_plane
        from .profiles import CELLPOSE_PROFILE_ID
        from .research_cellpose import (
            CELLPOSE_MIN_POLICY_MEMORY_BYTES,
            _measurement_channels,
            installed_cellpose_pins,
        )

        if memory < CELLPOSE_MIN_POLICY_MEMORY_BYTES:
            raise ValueError("Cellpose model access requires at least 512 MiB of policy memory")
        require_scalar_plane(source, selection)
        declared = workbench.channel_metadata(source["id"])
        raw_channels = _measurement_channels(
            request.get("cellpose_measurement_channels", []),
            len(declared["channels"]),
        )
        cellpose_scope = {
            "source_id": source["id"],
            "selection": dict(selection),
            "measurement_channels": raw_channels,
        }
        profile_id = request.get("cellpose_profile_id", CELLPOSE_PROFILE_ID)
        if profile_id != CELLPOSE_PROFILE_ID:
            if allow_setup:
                raise ValueError("Cellpose setup requests are available for v2 only")
            cellpose_scope["profile_id"] = profile_id
        cellpose_pins = installed_cellpose_pins(granted_checkpoint(cellpose_scope).profile_id)
    operations = ["inspect_source", "validate_recipe"]
    if "agent_metadata" in disclosures:
        operations.append("analysis_context")
    if request["allow_preview"]:
        operations.append("preview_recipe")
    if request["allow_run"]:
        operations.extend(["submit_recipe", "job_status", "cancel_job", "result"])
        if "previews" in disclosures:
            operations.append("result_view")
    if request["allow_export"]:
        operations.append("export_result")
    if interactive is not None:
        if interactive["allow_image"]:
            operations.append("source_image")
        if interactive["allow_display"]:
            operations.extend(["source_display", "set_source_display"])
        if allow_handoff:
            operations.append("export_vision_handoff")
    if delegation is not None:
        operations.extend(["review_history", "study_results"])
        operations.extend(["result", *(["result_view"] if "previews" in disclosures else [])])
        if delegation["allow_review"]:
            operations.append("review_result")
    if actions:
        from .research_action_registry import READ_ACTIONS, TASK_ACTIONS

        operations.append("validate_action")
        if set(actions) & READ_ACTIONS:
            operations.append("inspect_action")
        if set(actions) & TASK_ACTIONS:
            operations.extend(["submit_action", "job_status", "cancel_job"])
    if allow_graph:
        operations.append("workflow_graph_inspect")
        if request["allow_run"]:
            operations.append("workflow_graph_control")
    if allow_tasks:
        operations.extend(["agent_task_read", "agent_task_write"])
    if allow_setup:
        operations.append("request_model_setup")
    operations = sorted(set(operations))
    runtime = runtime_record()
    specification = {
        "sources": [
            {
                "id": source["id"],
                "sha256": source["sha256"],
                "crop": {key: selection[key] for key in ("x", "y", "width", "height")},
                "t": [selection["t"]],
                "c": sorted({selection["c"], *(interactive["channels"] if interactive else [])}),
                "z": list(range(selection["z"], selection.get("z_stop", selection["z"] + 1))),
                "level": [selection["level"]],
                "measurement_channels": sorted(measurement_channels),
            }
        ],
        "recipes": [
            {
                "sha256": validated["recipe_sha256"],
                "preview": request["allow_preview"],
                "run": request["allow_run"],
            }
        ],
        "operations": operations,
        "model_packages": [nuclei_pins[0]] if nuclei_pins else [],
        "runtimes": [{key: runtime[key] for key in _RUNTIME_KEYS}],
        "export": {
            "root": str(export_root),
            "filenames": request["export_names"]
            + (interactive["handoff_names"] if interactive else []),
        }
        if request["allow_export"] or allow_handoff
        else None,
        "limits": limits,
        "disclosures": disclosures,
    }
    if "saved_table_sha256" in request:
        specification["saved_table_sha256"] = request["saved_table_sha256"]
    if cellpose_pins:
        specification["cellpose_scope"] = cellpose_scope
        specification["model_packages"].append(cellpose_pins[0])
        specification["runtimes"].append(cellpose_pins[1])
    if nuclei_pins:
        specification["runtimes"].append(nuclei_pins[1])
    if share_puma:
        if specification["sources"][0]["c"] != [0]:
            raise ValueError("Share only the selected RGB plane for PUMA.")
        package, cpu_runtime = _puma_pins(workbench, request, validated)
        specification["model_packages"].append(package)
        specification["runtimes"].append(cpu_runtime)
        specification["tissue_outputs"] = [
            {
                key: request["tissue_model"][key]
                for key in ("source_id", "source_sha256", "output_selection")
            }
        ]
    if zoo_packages:
        from .agent_volume_models import grant_runtimes

        scope = specification["sources"][0]
        for model in request["zoo_models"]:
            if model["id"] == agent_zoo.PAINTING:
                if scope["c"] != list(range(5)):
                    raise ValueError("Share all five channels for Cell Painting.")
                order = agent_zoo.painting_grant(
                    workbench,
                    source,
                    tuple(scope["crop"][k] for k in ("x", "y", "width", "height")),
                    tuple(scope["t"]),
                    tuple(scope["z"]),
                    tuple(scope["level"]),
                )
                if selection["c"] != order[0]:
                    raise ValueError("Select the DNA channel to share a nuclear mask.")
                if order[0] not in scope["measurement_channels"]:
                    raise ValueError(
                        "Include the DNA channel in measurement channels before sharing its masks."
                    )
            elif model.get("declaration") and len(scope["c"]) != 1:
                raise ValueError("Share only the selected channel when confirming a specimen.")
        specification["model_packages"].extend(zoo_packages)
        specification["runtimes"].append(agent_zoo.runtime())
        specification["runtimes"].extend(
            grant_runtimes(workbench.project, validated, request["zoo_models"])
        )
    if interactive is not None:
        specification["remote_grants"] = []
        specification["experimental_recipes"] = (
            [
                {
                    "key": "interactive-recipe",
                    **{key: validated[key] for key in ("source_id", "selection", "recipe")},
                    "parameters": interactive["parameters"],
                    "preview": request["allow_preview"],
                    "run": request["allow_run"],
                }
            ]
            if interactive["parameters"]
            else []
        )
    if delegation is not None:
        specification.setdefault("remote_grants", [])
        specification.setdefault("experimental_recipes", [])
        specification["delegation"] = {
            "id": uuid.uuid4().hex,
            **{key: delegation[key] for key in ("client_id", "expires_at", "result_scope")},
        }
        specification["actions"] = actions
        if specification["export"] is not None:
            specification["export"]["filename_mode"] = export_mode
        if "source_scope" in request:
            specification["sources"] = _whole_source_grants(
                workbench, request["source_scope"], source["id"]
            )
    segment = validated["recipe"].get("segmentation") or {}
    if (
        segment.get("method") == "transmitted_light"
        and (segment["add_seeds"] or segment["remove_seeds"])
        and "run_recipe" not in actions
        and (
            len(specification["sources"]) != 1
            or specification["sources"][0]["c"] != [selection["c"]]
            or "source_scope" in request
        )
    ):
        raise ValueError("For a recipe with seed edits, grant just the selected source and channel")
    if "permission_mode" in request:
        specification["permission_mode"] = request["permission_mode"]
    if "volume_views" in request:
        # This independent grant is never inferred from execute/review/full access.
        from .volume_view_state import PATCH_GROUPS

        volume = request["volume_views"]
        exact_keys(volume, {"read", "write", "image", "fields"}, "volume view grant")
        if set(volume) != {"read", "write", "image", "fields"} or any(
            type(volume[k]) is not bool for k in ("read", "write", "image")
        ):
            raise ValueError("Volume view grants require every explicit permission")
        if (
            not isinstance(volume["fields"], list)
            or any(not isinstance(k, str) for k in volume["fields"])
            or not set(volume["fields"]) <= PATCH_GROUPS
        ):
            raise ValueError("Volume view fields must be explicitly supported")
        required = {"geometry", "provenance", "agent_metadata"} | (
            {"previews"} if volume["image"] else set()
        )
        if any(volume[k] for k in ("read", "write", "image")) and not required <= set(disclosures):
            raise ValueError("Volume view access requires explicit scene disclosures")
        specification["volume_views"] = volume
        if volume["read"]:
            operations.extend(
                ["volume_view", "volume_view_request_status", "cancel_volume_view_request"]
            )
        if volume["write"]:
            operations.append("set_volume_view")
        if volume["image"]:
            operations.append("volume_view_image")
        specification["operations"] = sorted(set(operations))
    include_plugin = interactive is not None or delegation is not None or "volume_views" in request
    return specification, validated, nuclei_pins, cellpose_pins, include_plugin


def _comparison_access(request, export_root, *, instrument):
    pin = "instrument_view" if instrument else "boundary_sha256"
    if (
        set(request) != {"preset", "client", pin, "expires_at", "limits"}
        or request["client"] != "other"
        or export_root is not None
    ):
        raise ValueError("Choose one expiring comparison grant without additional access")
    result_scope, grants = {
        "instrument-view-only": ("instrument-view", instrument_grants),
        "plate-groups-only": ("plate-groups", instrument_grants),
        "plate-assay-only": ("plate-assay", plate_assay_grants),
        "boundary-counts-only": ("boundary-counts", boundary_grants),
    }[request["preset"]]
    return {
        **grants(),
        pin: request[pin],
        "limits": request["limits"],
        "delegation": {
            "id": uuid.uuid4().hex,
            "client_id": "other",
            "expires_at": request["expires_at"],
            "result_scope": result_scope,
        },
    }


def _table_access(request, export_root):
    expected = {"preset", "client", "saved_table_sha256", "expires_at", "limits"}
    if (
        set(request) != expected
        or request["preset"] != "saved-table-only"
        or request["client"] not in ("codex", "antigravity", "claude", "other")
        or export_root is not None
    ):
        raise ValueError("Choose one saved Cells table without additional access")
    return {
        **table_only_grants(),
        "saved_table_sha256": request["saved_table_sha256"],
        "limits": request["limits"],
        "delegation": {
            "id": uuid.uuid4().hex,
            "client_id": request["client"],
            "expires_at": request["expires_at"],
            "result_scope": "saved-table",
        },
    }


def _write_document(path: Path, text: str) -> None:
    with local_io_path(path).open("xb") as stream:
        if os.name != "nt":
            os.fchmod(stream.fileno(), 0o600)
        stream.write(text.encode("utf-8"))
        stream.flush()
        os.fsync(stream.fileno())


@contextmanager
def _bundle_stage(target: Path):
    if os.name == "nt":
        from .windows_files import check_confidential, flush_tree, staged_tree

        # The stage has a protected, inheritable owner/SYSTEM ACL before any
        # config is written. Policy rechecks traverse the pinned ancestors.
        with staged_tree(target, ".loci-agent-access-", max_depth=8, reopen_parent=True) as (
            location,
            fd,
        ):
            check_confidential(fd)
            yield target.with_name(location.name)
            flush_tree(location, fd, max_depth=8)
        return

    parent = target.parent
    parent_stat = parent.stat()
    stage = Path(tempfile.mkdtemp(prefix=".loci-agent-access-", dir=parent))
    os.chmod(stage, 0o700)
    stage_stat = stage.lstat()
    try:
        yield stage
        current_parent = parent.lstat()
        if parent.is_symlink() or (current_parent.st_dev, current_parent.st_ino) != (
            parent_stat.st_dev,
            parent_stat.st_ino,
        ):
            raise ValueError("Agent access parent directory changed before publication")
        current_stage = stage.lstat()
        if stage.is_symlink() or (current_stage.st_dev, current_stage.st_ino) != (
            stage_stat.st_dev,
            stage_stat.st_ino,
        ):
            raise ValueError("Agent access staging directory changed before publication")
        _rename_noreplace(stage, target)
        _fsync_directory(parent)
    finally:
        if stage.exists() and not stage.is_symlink():
            current_stage = stage.lstat()
            if (current_stage.st_dev, current_stage.st_ino) == (
                stage_stat.st_dev,
                stage_stat.st_ino,
            ):
                shutil.rmtree(stage)


def create_agent_access(
    workbench: Workbench,
    request: dict[str, Any],
    destination: str | Path,
    export_root: str | Path | None = None,
) -> dict[str, Any]:
    """No network access, model import, human review or execution is performed."""
    preset = request.get("preset") if isinstance(request, dict) else None
    boundary_only = preset == "boundary-counts-only"
    groups_only = preset == "plate-groups-only"
    assay_only = preset == "plate-assay-only"
    instrument_only = groups_only or assay_only or preset == "instrument-view-only"
    table_only = (
        isinstance(request, dict) and "preset" in request and not (boundary_only or instrument_only)
    )
    if boundary_only or instrument_only:
        specification = _comparison_access(request, export_root, instrument=instrument_only)
        validated = nuclei_pins = cellpose_pins = None
        include_plugin = False
    elif table_only:
        specification = _table_access(request, export_root)
        validated = nuclei_pins = cellpose_pins = None
        include_plugin = True
    else:
        specification, validated, nuclei_pins, cellpose_pins, include_plugin = _source_access(
            workbench, request, export_root
        )
    zoo_grants = request.get("zoo_models", [])
    client = request.get("client")
    delegation = request.get("delegation")
    disclosures = specification["disclosures"]
    allow_setup = request.get("allow_cellpose_setup_request", False)
    table_digest = specification["saved_table_sha256"] if table_only else None
    target = Path(destination).expanduser()
    checked_text(target.name, "Bundle name", 128)
    if os.name == "nt":
        validate_windows_path(target)
    if not target.is_absolute() or os.path.lexists(local_io_path(target)):
        raise ValueError("Choose an absent absolute directory for the agent access bundle")
    if os.name != "nt":
        target = target.parent.resolve(strict=True) / target.name
    with _bundle_stage(target) as stage:
        bundle_directories = {stage}
        receipt = write_policy(stage / "agent-policy.json", workbench.project, specification)
        table_workflow = ""
        if "saved_table_sha256" in specification:
            from .agent_cells import authorized_report

            policy = load_policy(stage / "agent-policy.json")
            if not table_only:
                authorized_report(policy, workbench)
            else:
                table_workflow = (
                    f"\nVerify catalog policy.sha256 {policy.content_sha256} and "
                    f"policy.saved_table_sha256 {table_digest} before reading. "
                    "Stop if either is missing or different.\n"
                )
            table_id = policy.saved_table_sha256[:32]
            table_workflow += (
                "\nRead the selected Cells table with inspect_action, "
                "operation experiment_observations_get, "
                f'request {{"table_id":"{table_id}","offset":0,"limit":200}}. '
                "Page until total, or replace offset and limit with find containing "
                "source_id, result_id, "
                "revision_hash and label. Preserve value, null and missing status.\n"
            )
        command = research_command(["mcp", "--policy", str(target / "agent-policy.json")])
        stdio = {"command": command[0], "args": command[1:]}
        # A source checkout needs a deterministic import directory; frozen workers do not.
        if command[1:3] == ["-m", "loci_engine.research_cli"]:
            engine = Path(__file__).resolve().parents[2]
            stdio.update(cwd=str(engine), env={"PYTHONPATH": str(engine / "src")})
        cellpose_workflow = ""
        if zoo_grants:
            cellpose_workflow += (
                "\nModel Zoo: "
                + ", ".join(g["id"] for g in zoo_grants)
                + ". Match the ID in analysis_context.zoo. For a matching zoo_requests draft, "
                "pass that exact request to validate_action then submit_action with operation "
                "specialist_predict to save a new result. Otherwise read action_guide first. "
                "Use only the granted field and the specimen declared in Loci. "
                "Use stable request keys. Inspect saved results and distinguish raw samples "
                "from predictions. No permission to download weights.\n"
            )
        if "tissue_outputs" in specification:
            from .research_tissue_integration import model_root

            stdio.setdefault("env", {})["LOCI_MODEL_HOME"] = str(model_root())
            example = json.dumps(request["tissue_model"], sort_keys=True, separators=(",", ":"))
            cellpose_workflow += (
                "\nPUMA tissue nnU-Net (fold 4)\n\n"
                "Check analysis_context.tissue_outputs and tissue_model_profiles first. "
                "The researcher declared H&E for this plane. Normalization uses the full plane. "
                "Use this exact request with inspect_action for tissue_model_status and "
                f"submit_action for tissue_model_preview.\n{example}\n"
                "Follow job_status, then use inspect_action with task_preview_get and job_id. "
                "Inspect the overlay before submitting tissue_model_run with only preview_id "
                "and preview_hash. Use stable request keys. Saving a prediction leaves review "
                "pending. Do not download or install models.\n"
            )
        elif cellpose_pins or allow_setup or zoo_grants:
            from .cellpose_backend import MODEL_HOME_ENV, _default_model_home

            stdio.setdefault("env", {})[MODEL_HOME_ENV] = str(_default_model_home().resolve())
        if allow_setup:
            cellpose_workflow += (
                "\nCellpose setup requests\n\n"
                "Use model_setup_offer for the exact Cellpose-SAM v2 checkpoint and publisher. "
                "Ask the researcher using request_model_setup with that checkpoint SHA-256 and "
                "the selected source ID. The researcher can approve the request and open "
                "the Model Zoo to install it. After installation connect with a fresh "
                "explicit model grant and separately selected raw measurement channels.\n"
            )
        if cellpose_pins:
            from .agent_cellpose import granted_checkpoint

            checkpoint = granted_checkpoint(specification["cellpose_scope"])
            cellpose_workflow += (
                f"\nCellpose-SAM · {checkpoint.artifact_id}\n\n"
                f"Use only profile_id {checkpoint.profile_id} and checkpoint SHA-256 "
                f"{checkpoint.sha256}. "
                "Call inspect_action with cellpose_model_status to read the installed CPU profile "
                "and settings. From analysis_context choose the granted crop, T, Z and inference "
                "channel. List each raw measurement channel explicitly. Use validate_action and "
                "submit_action with cellpose_preview, then poll the job and inspect its overlay "
                "with task_preview_get. Submit cellpose_adopt with that preview ID and SHA-256. "
                "Ask the researcher to inspect the overlay in Loci and approve that exact request. "
                "Retry with the same submission key in this session. Read the saved revision and "
                "raw measurements after the job succeeds.\n"
            )
        config = {"mcpServers": {"loci-research": stdio}}
        host_documents = (
            plugin_documents(stdio, receipt["policy_sha256"], table_only=table_only)
            if include_plugin
            else {}
        )
        host_receipt = {}
        if client in ("antigravity", "codex"):
            workspace_documents = (
                antigravity_documents if client == "antigravity" else codex_documents
            )
            documents, host_receipt = workspace_documents(
                stdio,
                receipt["policy_sha256"],
                validated["source_id"] if validated else None,
                disclose_metadata="agent_metadata" in disclosures,
                table_digest=table_digest,
            )
            host_documents.update(documents)
        for name, body in host_documents.items():
            if name.endswith(("/AGENTS.md", "/SKILL.md")):
                body += cellpose_workflow + table_workflow
            path = stage / name
            missing = []
            directory = path.parent
            while directory != stage and not local_io_path(directory).exists():
                missing.append(directory)
                directory = directory.parent
            for directory in reversed(missing):
                local_io_path(directory).mkdir(mode=0o700)
                if os.name != "nt":
                    os.chmod(directory, 0o700)
                bundle_directories.add(directory)
            _write_document(path, body)
        if host_receipt:
            workspace_config = stage / host_receipt[f"{client}_config_filename"]
            host_receipt["workspace_config_sha256"] = hashlib.sha256(
                local_io_path(workspace_config).read_bytes()
            ).hexdigest()
        _write_document(stage / "codex-config.toml", codex_config(stdio))
        configurations = {"mcp-config.json": config}
        if validated:
            configurations["approved-request.json"] = {
                key: validated[key] for key in ("source_id", "selection", "recipe")
            }
        for name, document in configurations.items():
            _write_document(stage / name, json.dumps(document, indent=2, allow_nan=False) + "\n")
        instructions = (
            "Claude Desktop: merge the loci-research entry from mcp-config.json into the "
            "mcpServers object in your Developer > Edit Config file; preserve other servers. "
            "Restart Claude Desktop and inspect its connected tools.\n\n"
            "Local Codex host (desktop app, CLI or IDE): configure a STDIO MCP server using "
            "the command, arguments and optional cwd in mcp-config.json, then restart the "
            "server. Alternatively merge codex-config.toml into your Codex config.toml, "
            "preserving existing configuration.\n\n"
            "ChatGPT web and claude.ai do not read this local STDIO configuration. "
            "This bundle does not create a hosted connector or expose a network server.\n\n"
        )
        if instrument_only:
            pin = specification["instrument_view"]
            operation = PLATE_ASSAY_ACTION if assay_only else INSTRUMENT_ACTION
            example = json.dumps(pin, sort_keys=True, separators=(",", ":"))
            prompt = (
                f"Use only loci-research. Check catalog policy.sha256 {receipt['policy_sha256']} "
                f"and policy.instrument_view {example}. Stop if either differs. "
                f"Call validate_action with operation {operation} and request {example}. "
                "Report whether the files match. Do not open local files."
            )
            if assay_only:
                guidance = (
                    "One saved endpoint assay. Use inspect_action with the same operation and "
                    "request. Page assigned wells with offset from zero and limit 1–24 (default "
                    "12). Follow measurements.paging.next_offset until null. Cite well, line, "
                    "column and signal. Distinguish values from responses and estimates. Report "
                    "omissions, missing and overflow separately. Null is never zero. The fit "
                    "uses retained standards across all pages. Do not extrapolate or infer "
                    "specimen identities, independent replicates or a validated range."
                )
            elif groups_only:
                guidance = (
                    "One saved plate comparison at one round or endpoint. Use inspect_action with "
                    "the same operation and exact request. No paging or selection changes. Cite "
                    "each well, including omissions, with line and column. Compare the two means "
                    "in the specified order before and after omissions. Do not subtract rounded "
                    "means. Omission affects only the kept result. Missing and overflow differ "
                    "from zero. Count wells only. Biological replicate counts are unknown. "
                    "State which traces and spectra are unavailable."
                )
            else:
                guidance = (
                    "Read-only access to the saved selection. Use inspect_action with the same "
                    "operation and request. Page with offset from zero and limit from 1 to 100 "
                    "per trace. Zoom and cursor are context. Match recorded coordinates across "
                    "traces. Cite well or reading and source row. For RDML cite react_id, "
                    "data_index and point_index instead. These source positions start at one. "
                    "Include exclusion flags. Distinguish missing, unavailable, failed and "
                    "overflow from zero. Keep reported and recalculated values separate."
                )
            instructions += (
                guidance
                + " Revoke in the original study’s Agent workspace. Keep this bundle private.\n\n"
                + prompt
                + "\n"
            )
            host_receipt["verification_prompt"] = prompt
        elif boundary_only:
            pin = specification["boundary_sha256"]
            prompt = (
                f"Use only loci-research. Check catalog policy.sha256 {receipt['policy_sha256']} "
                f"and policy.boundary_sha256 {pin}. Stop if either differs. "
                f"Call validate_action with operation {BOUNDARY_ACTION} and "
                f'request {{"comparison_id":"{pin[:32]}"}}. '
                "Report whether the saved comparison is available. Do not read local files."
            )
            instructions += (
                "Read-only access to one saved comparison's Q20 field totals and movements. "
                "Use inspect_action with the same request after validation. These are saved "
                "measurements. The original acquisition is not verified by this tool. "
                "Revoke access in Agent workspace. Keep all setup files private.\n\n"
                + prompt
                + "\n"
            )
            host_receipt["verification_prompt"] = prompt
        elif table_only:
            prompt = table_verification_prompt(
                "loci-research", receipt["policy_sha256"], table_digest
            )
            instructions += (
                "Read-only access to one saved Cells table. The connected provider may receive "
                "its measurement rows and identifiers. Keep the setup files private. "
                "Revoke in Agent workspace or remove agent-policy.json and disconnect.\n\n"
                "First prompt for the manual or local plugin connection\n" + prompt + "\n"
            )
            if not host_receipt:
                host_receipt["verification_prompt"] = prompt
        else:
            instructions += (
                "Start by asking the assistant to list Loci's granted operations and inspect "
                "the selected source. For Model Zoo capabilities read loci://guides/models, then "
                "loci://guides/models/{model_id} for one profile. Check the active grant and "
                "runtime readiness before requesting a preview. recipe_guide (or "
                "loci://guides/recipes) explains request "
                "fields and units without reading study data. If agent_metadata was explicitly "
                "selected for this bundle, analysis_context (or loci://context) lists bounded "
                "pages of permitted source handles, recipe hashes and resource limits. Names "
                "and geometry still require their independent disclosures. Follow next_offset "
                "with the analysis_context tool for later pages. Use approved-request.json "
                "as the request argument for validate_recipe, preview_recipe or submit_recipe. "
                "Only enabled operations are permitted. The CPU runtime and source scope are "
                "pinned. Without named action grants, changes require an explicit experimental "
                "recipe range. "
                "For named study actions, consult action_guide and analysis_context; input scopes, "
                "revision checks and resource limits still apply.\n\n"
                "These files are private local configuration. They contain local locations and "
                "selected analysis settings. Connecting a cloud client may disclose the enabled "
                "categories to that provider; processing remains local. Do not upload this folder "
                "as a dataset. Reviewed export requires a revision-bound review receipt. "
                "A permitted vision handoff exports image/context only and does not imply "
                "review.\n\n"
                "To revoke this access, remove agent-policy.json and disconnect the client. "
                "A changed policy or runtime fails closed; create a new bundle to authorize it. "
                "Keep the bundle in this location, or create a new one after moving it.\n"
                "\nOpenAI setup documentation\n"
                "https://learn.chatgpt.com/docs/extend/mcp\n"
                "https://developers.openai.com/plugins/build/plugins\n"
            )
        instructions += cellpose_workflow + table_workflow
        if delegation is not None:
            instructions += (
                "\nDelegated result access\n\n"
                f"Declared client: {delegation['client_id']}. "
                f"Result scope: {delegation['result_scope']}. "
                f"Expiry: {delegation['expires_at'] or 'until revoked'}. "
                + (
                    "This policy explicitly permits agent review. Read the current history, "
                    "inspect the exact result revision, and record your reason and actual "
                    "coverage with its current review digest. Agent decisions remain labelled "
                    "agent decisions; a researcher may supersede them without deleting history.\n"
                    if delegation["allow_review"]
                    else "Review history is readable, but this policy does not permit approval.\n"
                )
            )
        if include_plugin and not table_only:
            instructions += (
                "\nLocal Loci analysis plugin\n\n"
                "plugin/ contains a portable plugin manifest, stdio MCP configuration and "
                "loci-analysis workflow skill. .agents/plugins/marketplace.json makes this "
                "bundle a local marketplace root. Add this folder with `codex plugin "
                "marketplace add /absolute/path/to/this/bundle`, then use the supported "
                "desktop plugin directory or Codex CLI /plugins browser to install Loci "
                "analysis from this local source. Start a new session and inspect its "
                "catalog/context to verify the actual connection. This bundle does not "
                "install or enable a client plugin. Choose either the plugin connection "
                "or the manual MCP configuration to avoid duplicate server sessions.\n\n"
                "The plugin pins this bundle's policy path and worker command. Keep the "
                "policy here even if a client copies plugin/ into its cache. Revocation "
                "still removes the original agent-policy.json. A new bundle has a distinct "
                "marketplace identity; disconnect the old access before replacing it.\n\n"
                "For ChatGPT web, export a permitted .loci-vision handoff locally, then "
                "explicitly upload only chosen image/context artifacts in your browser "
                "and choose your available model. Local stdio is not a hosted connector; "
                "no model availability or subscription-to-API bridge is supplied.\n\n"
                "Exact local installation commands:\n"
                f"codex plugin marketplace add {_shell_path(target)}\n"
                f"codex plugin add loci-analysis@loci-local-{receipt['policy_sha256'][:12]}\n"
            )
        workspace_instructions = ""
        if client in ("codex", "antigravity"):
            workspace = target / host_receipt[f"{client}_workspace"]
            change_directory = "Set-Location -LiteralPath" if os.name == "nt" else "cd"
            if client == "codex":
                workspace_instructions = (
                    "Codex App or CLI\n\n"
                    "Open codex-workspace as a local project in Codex, or run codex from "
                    "that folder. Review the generated .codex/config.toml and trust the "
                    "project when Codex asks. Saving the bundle outside other Git projects "
                    "keeps project trust scoped to this workspace.\n\n"
                    f"{change_directory} {_shell_path(workspace)}\n"
                    "codex\n"
                )
            else:
                workspace_instructions = (
                    "Antigravity App or CLI\n\n"
                    "Open antigravity-workspace as the sole folder in a new Antigravity App "
                    "project, or run agy from that folder. If prompted, review and allow "
                    "this local stdio connection.\n\n"
                    f"{change_directory} {_shell_path(workspace)}\n"
                    "agy\n"
                )
            workspace_instructions += (
                "\nStart a fresh conversation and paste this prompt to verify the selected "
                "study\n\n"
                f"{host_receipt['verification_prompt']}\n\n"
                "Check Loci's Agent sessions for the new connection and successful read. "
            )
            if client == "codex":
                workspace_instructions += (
                    "If the connection is missing, check that Codex opened codex-workspace "
                    "as a trusted project, then start a new conversation.\n\n"
                    "https://learn.chatgpt.com/docs/config-file/config-basic\n\n"
                )
            else:
                workspace_instructions += (
                    "If the connection is missing, check the MCP status in Antigravity. "
                    "CLI users can open /mcp.\n\n"
                    "https://antigravity.google/docs/mcp\n"
                    "https://antigravity.google/docs/customization-discovery/\n\n"
                )
            workspace_instructions += "Other local setup options\n\n"
        _write_document(
            stage / "README.txt",
            "Loci local MCP access\n\n" + workspace_instructions + instructions,
        )
        for grant in specification["sources"]:
            current_source = workbench.project.source(grant["id"], verify=True)
            if current_source["sha256"] != grant["sha256"]:
                raise ValueError("An authorized source changed before grant publication")
        if nuclei_pins and _nuclei_model_pins(workbench) != nuclei_pins:
            raise ValueError("The verified nuclei model or CPU runtime changed before publication")
        if "tissue_outputs" in specification:
            package, cpu_runtime = _puma_pins(workbench, request, validated)
            if (
                package not in specification["model_packages"]
                or cpu_runtime not in specification["runtimes"]
                or str(model_root()) != stdio["env"]["LOCI_MODEL_HOME"]
            ):
                raise ValueError("The PUMA installation or CPU runtime changed before publication.")
        if zoo_grants:
            from .agent_volume_models import grant_runtimes
            from .agent_zoo import validate_grants

            validate_grants(
                zoo_grants,
                memory=specification["limits"]["memory_bytes"],
                study="source_scope" in request,
            )
            if any(
                pin not in specification["runtimes"]
                for pin in grant_runtimes(workbench.project, validated, zoo_grants)
            ):
                raise ValueError("Volume model inputs or runtime changed before publication")
        if cellpose_pins:
            from .research_cellpose import installed_cellpose_pins

            if installed_cellpose_pins(checkpoint.profile_id) != cellpose_pins:
                raise ValueError("Cellpose checkpoint or CPU runtime changed before publication")
        if instrument_only:
            from .agent_instrument import verified

            selection, saved = verified(workbench.project, specification["instrument_view"])
            if groups_only:
                from .instrument_observations import plate_comparison

                plate_comparison(selection, saved)
            if assay_only:
                from .instrument_observations import assay_page

                assay_page(selection, saved)
        if boundary_only:
            from .boundary_study import load as load_comparison

            load_comparison(workbench.project, specification["boundary_sha256"])
        if table_only:
            # The report is the only input grant. Check every field, including
            # off-page parents and live source bytes, before publishing the bundle.
            authorized_report(policy, workbench)
        if os.name != "nt":
            for directory in sorted(
                bundle_directories, key=lambda path: len(path.parts), reverse=True
            ):
                _fsync_directory(directory)
    policy_path = target / "agent-policy.json"
    try:
        published_policy = load_policy(policy_path)
        if published_policy.content_sha256 != receipt["policy_sha256"]:
            raise ValueError("The agent access policy changed during publication")
        register_policy(
            workbench.project,
            published_policy,
            permission_mode=specification.get("permission_mode"),
            bundle_name=target.name,
            **({"verified_files": selection.signatures} if instrument_only else {}),
        )
    except Exception:
        # Remove only our exact grant, never a replacement or an unrelated file.
        with suppress(Exception):
            _discard_revoked_policy(policy_path, receipt["policy_sha256"], workbench.project)
        raise
    return {
        **receipt,
        **({"saved_table_sha256": specification["saved_table_sha256"]} if table_workflow else {}),
        **({"boundary_sha256": specification["boundary_sha256"]} if boundary_only else {}),
        **(
            {
                "instrument_view": specification["instrument_view"],
                "expires_at": specification["delegation"]["expires_at"],
            }
            if instrument_only
            else {}
        ),
        **(
            {key: validated[key] for key in ("recipe_sha256", "source_id", "selection")}
            if validated
            else {}
        ),
        "policy_filename": "agent-policy.json",
        "config_filename": "mcp-config.json",
        "disclosures": sorted(disclosures),
        "operations": sorted(specification["operations"]),
        **(
            {"volume_views": specification["volume_views"]}
            if "volume_views" in specification
            else {}
        ),
        **({"nuclei_model_sha256": nuclei_pins[0]["sha256"]} if nuclei_pins else {}),
        **({"tissue_model": request["tissue_model"]} if "tissue_outputs" in specification else {}),
        **({"zoo_models": zoo_grants} if zoo_grants else {}),
        **(
            {
                "cellpose_model_sha256": cellpose_pins[0]["sha256"],
                "cellpose_scope": specification["cellpose_scope"],
            }
            if cellpose_pins
            else {}
        ),
        **host_receipt,
        **({"plugin_filename": "plugin/plugin.json"} if include_plugin else {}),
        **(
            {"delegation": specification["delegation"], "actions": specification["actions"]}
            if "delegation" in specification
            else {}
        ),
        **(
            {
                "sources": [
                    {"id": grant["id"], "sha256": grant["sha256"]}
                    for grant in specification["sources"]
                ],
                "export_scope": request.get("export_scope", "listed"),
            }
            if delegation is not None
            else {}
        ),
    }
