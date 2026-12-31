"""Source-, revision- and resource-bound access to shared native actions."""

from __future__ import annotations

import math
import re
from typing import Any

from . import agent_zoo
from .agent_cellpose import CELLPOSE_ACTIONS, authorize_cellpose
from .agent_policy import BOUNDARY_ACTION, DISCLOSURES, TABLE_ACTION, AgentPolicy
from .quantitative import DEFAULT_WORKING_BYTES, exact_keys, integer
from .research_action_registry import READ_ACTIONS, REQUESTS, TASK_ACTIONS
from .research_project import canonical_json, parse_json
from .workbench import Workbench, result_working_bytes, runtime_record

MAX_REQUEST_BYTES = 1024**2


def _schema_check(value, schema, path="action request"):
    """Enforce the advertised structural boundary before native validation."""
    for union in ("oneOf", "anyOf"):
        if union not in schema:
            continue
        matches = 0
        for candidate in schema[union]:
            try:
                _schema_check(value, candidate, path)
            except ValueError:
                continue
            if union == "anyOf":
                return
            matches += 1
        if matches != 1:
            raise ValueError(f"{path} must match one declared request shape")
        return
    if "const" in schema and value != schema["const"]:
        raise ValueError(f"{path} disagrees with its declared constant")
    if "enum" in schema and value not in schema["enum"]:
        raise ValueError(f"{path} must be a declared value")
    kind = schema.get("type")
    if kind == "null" and value is not None:
        raise ValueError(f"{path} must be null")
    types = {"object": dict, "array": list, "string": str, "integer": int, "boolean": bool}
    if kind in types and type(value) is not types[kind]:
        raise ValueError(f"{path} must be {kind}")
    if kind in {"number", "integer"}:
        try:
            finite = type(value) in (int, float) and math.isfinite(value)
        except OverflowError:
            finite = False
        if not finite:
            raise ValueError(f"{path} must be a finite number")
        if (
            "minimum" in schema
            and value < schema["minimum"]
            or "maximum" in schema
            and value > schema["maximum"]
        ):
            raise ValueError(f"{path} exceeds its declared bounds")
        if "exclusiveMinimum" in schema and value <= schema["exclusiveMinimum"]:
            raise ValueError(f"{path} exceeds its declared bounds")
    if kind == "string":
        if (
            not schema.get("minLength", 0)
            <= len(value)
            <= schema.get("maxLength", MAX_REQUEST_BYTES)
        ):
            raise ValueError(f"{path} exceeds its declared text bound")
        if "pattern" in schema and re.fullmatch(schema["pattern"], value) is None:
            raise ValueError(f"{path} has an invalid identity")
    if kind == "array":
        if not schema.get("minItems", 0) <= len(value) <= schema.get("maxItems", 10000):
            raise ValueError(f"{path} exceeds its declared item bound")
        for item in value:
            _schema_check(item, schema.get("items", {}), path)
        if schema.get("uniqueItems") and len({canonical_json(v) for v in value}) != len(value):
            raise ValueError(f"{path} must contain unique items")
    if kind == "object":
        if not set(schema.get("required", [])) <= set(value):
            raise ValueError(f"{path} is missing declared fields")
        if not schema.get("minProperties", 0) <= len(value) <= schema.get("maxProperties", 10000):
            raise ValueError(f"{path} exceeds its declared field bound")
        properties = schema.get("properties", {})
        for name, item in value.items():
            if "propertyNames" in schema:
                _schema_check(name, schema["propertyNames"], path)
            if name in properties:
                _schema_check(item, properties[name], path)
            elif schema.get("additionalProperties") is False:
                raise ValueError(f"{path} contains an undeclared field")
            elif isinstance(schema.get("additionalProperties"), dict):
                _schema_check(item, schema["additionalProperties"], path)


def check_transmitted_light_request(request):
    """Check the wire grammar without running preflight or granting source access."""
    _schema_check(request, REQUESTS["run_recipe"])
    recipe = request.get("recipe", {})
    segment = recipe.get("segmentation")
    if not isinstance(segment, dict) or segment.get("method") != "transmitted_light":
        raise ValueError("Expected a transmitted-light recipe")
    selection = request.get("selection", {})
    if (
        selection.get("level", 0) != 0
        or "z_stop" in selection
        or recipe.get("steps")
        or recipe.get("references")
        or recipe.get("gates")
    ):
        raise ValueError("Transmitted light requires an unprocessed level-zero 2D crop")
    if len(recipe.get("measurement_channels", [])) > 16:
        raise ValueError("Transmitted light accepts up to 16 raw measurement channels")
    if set(map(tuple, segment["add_seeds"])).intersection(map(tuple, segment["remove_seeds"])):
        raise ValueError("Duplicate or conflicting seed edits")
    for key in ("add_seeds", "remove_seeds"):
        for x, y in segment[key]:
            if x >= selection.get("width", math.inf) or y >= selection.get("height", math.inf):
                raise ValueError("Seed coordinates must lie inside the selected crop")


def source_scope(policy, workbench, source_id, selection, channels):
    grant = policy.source_grant(workbench.project, source_id)
    resolved = workbench.quantitative_selection(source_id, selection)
    if not isinstance(channels, list) or any(type(value) is not int for value in channels):
        raise ValueError("Action measurement channels must be explicit integer indices")
    if not grant.allows(resolved, channels):
        raise PermissionError("Action source selection or measurement channels exceed the grant")
    return resolved


def recipe_scope(policy: AgentPolicy, workbench: Workbench, request: dict[str, Any]):
    """Authorize every raw/reference input before accepting a normalized recipe."""
    policy.source_grant(workbench.project, request.get("source_id"))
    raw_recipe = request.get("recipe", {})
    if not isinstance(raw_recipe, dict):
        raise ValueError("Action recipe must be an object")
    segment = raw_recipe.get("segmentation")
    if isinstance(segment, dict) and segment.get("method") == "transmitted_light":
        check_transmitted_light_request(request)
    references = raw_recipe.get("references", {})
    if not isinstance(references, dict):
        raise ValueError("Recipe references must be explicit bindings")
    for reference in references.values():
        if not isinstance(reference, dict):
            raise ValueError("Recipe reference is invalid")
        policy.source_grant(workbench.project, reference.get("source_id"))
    normalized = workbench.validate_recipe(request)
    recipe = normalized["recipe"]
    source_scope(
        policy,
        workbench,
        normalized["source_id"],
        normalized["selection"],
        recipe["measurement_channels"],
    )
    for reference in recipe.get("references", {}).values():
        source_scope(policy, workbench, reference["source_id"], reference["selection"], [])
    if recipe["working_bytes"] > policy.memory_bytes:
        raise PermissionError("Action working-memory budget exceeds the policy")
    policy.require_runtime(runtime_record())
    return normalized


def authorize_action(
    agent, workbench: Workbench, operation: str, request: Any, *, mode: str | None = None
):
    policy = agent.policy
    policy.recheck()
    if policy.instrument_only:
        from .agent_instrument import authorize

        return authorize(agent, operation, request, mode)
    if policy.boundary_only:
        if (
            not agent.session_id
            or mode not in {None, "read"}
            or operation != BOUNDARY_ACTION
            or operation not in policy.actions
            or not policy.boundary_sha256
            or request != {"comparison_id": policy.boundary_sha256[:32]}
        ):
            raise PermissionError("Choose the one saved comparison granted to this session")
        policy.require_disclosure("measurements")
        agent._recheck_session()
        return dict(request)
    if (
        not isinstance(operation, str)
        or operation not in policy.actions
        or operation not in REQUESTS
    ):
        raise PermissionError("The delegated policy does not allow this research action")
    if (
        mode == "read"
        and operation not in READ_ACTIONS
        or mode == "task"
        and operation not in TASK_ACTIONS
    ):
        raise ValueError("Choose the inspection or durable-task tool declared by the action guide")
    if policy.table_only:
        if operation != TABLE_ACTION:
            raise PermissionError("Only the selected saved Cells table is available")
        policy.require_disclosure("measurements")
    else:
        for disclosure in DISCLOSURES:
            policy.require_disclosure(disclosure)
    encoded = canonical_json(request)
    if len(encoded.encode()) > MAX_REQUEST_BYTES:
        raise ValueError("Action request exceeds its bounded payload")
    request = parse_json(encoded)
    contract = REQUESTS[operation]
    exact_keys(request, set(contract["properties"]), operation)
    if not set(contract["required"]) <= set(request):
        raise ValueError("Action request is missing required fields from its schema")
    from .agent_shared_workflows import SHARED_ACTIONS, authorize_shared_action

    if operation == TABLE_ACTION:
        _schema_check(request, contract)
        if not policy.saved_table_sha256 or request["table_id"] != policy.saved_table_sha256[:32]:
            raise PermissionError("Cells table is outside the grant")
        if "find" in request and ("offset" in request or "limit" in request):
            raise ValueError("Choose paging or exact object lookup")
    if operation == "spotiflow_object_counts":
        from .spotiflow_actions import authorized_binding

        _schema_check(request, contract)
        authorized_binding(agent, workbench, request)
    if operation == "organoidtracker_links":
        from .organoidtracker_actions import authorized_graph

        _schema_check(request, contract)
        authorized_graph(policy, workbench.project, request)
    if operation in SHARED_ACTIONS:
        _schema_check(request, contract)
        authorize_shared_action(agent, workbench, operation, request)
    budget = min(DEFAULT_WORKING_BYTES, policy.memory_bytes)
    if "working_bytes" in contract["properties"]:
        budget = integer(
            request.get("working_bytes", budget),
            "action working bytes",
            1024**2,
            policy.memory_bytes,
        )
        request["working_bytes"] = budget
    bound = None

    def result_binding(binding):
        if not isinstance(binding, dict):
            raise ValueError("Action requires an exact result binding")
        if operation in {
            "spotiflow_object_counts",
            "annotation_evaluation_run",
            "annotation_evaluation_get",
            "annotation_reference_run",
            "method_preflight",
            "method_run",
        }:
            result = agent._authorize_result(
                workbench, binding.get("result_id"), verify_scientific_arrays=False
            )
        else:
            result = agent._authorize_result(workbench, binding.get("result_id"))
        if result["revision_hash"] != binding.get("revision_hash"):
            raise PermissionError("Action result revision changed; inspect it again")
        return result

    if "result_id" in request:
        bound = result_binding(request)
    if operation in agent_zoo.ACTIONS:
        _schema_check(request, contract)
        agent_zoo.authorize(agent, workbench, operation, request)
    elif operation in {"tissue_model_status", "tissue_model_preview", "tissue_model_run"}:
        from .research_tissue_integration import preflight

        _schema_check(request, contract)
        preflight(workbench, operation, request, policy=policy)
    elif operation in CELLPOSE_ACTIONS:
        _schema_check(request, contract)
        authorize_cellpose(agent, workbench, operation, request)
    elif operation == "model_list":
        _schema_check(request, contract)
    elif operation in {"model_preview", "model_run"}:
        from .research_models import preflight_agent_model

        _schema_check(request, contract)
        request = preflight_agent_model(workbench, operation, request, policy=policy)
    elif operation == "run_recipe":
        normalized = recipe_scope(policy, workbench, request)
        request = {key: normalized[key] for key in ("source_id", "selection", "recipe")}
    elif operation == "classical_run":
        from .profiles import DEFAULT_PROFILE_ID
        from .research_cellpose import _measurement_channels
        from .working_result import _settings_from_record

        if request["profile_id"] != DEFAULT_PROFILE_ID:
            raise ValueError("Choose the built-in Loci Adaptive Watershed profile")
        # Use the native settings validator; the action adds authorization, not
        # another segmentation implementation or a looser normalization path.
        _settings_from_record(
            {"kind": "SegmentationSettings", "values": request["settings"]},
            backend_kind="classical",
        )
        selection = request["selection"]
        if not isinstance(selection, dict) or set(selection) != {
            "x",
            "y",
            "width",
            "height",
            "t",
            "c",
            "z",
            "level",
        }:
            raise ValueError("Adaptive segmentation requires one fully resolved 2D source plane")
        policy.source_grant(workbench.project, request["source_id"])
        declarations = workbench.channel_metadata(request["source_id"])
        channels = _measurement_channels(
            request["measurement_channels"], len(declarations["channels"])
        )
        request["selection"] = source_scope(
            policy, workbench, request["source_id"], selection, channels
        )
        policy.require_runtime(runtime_record())
    elif operation in {
        "annotation_evaluation_run",
        "annotation_reference_run",
        "annotation_evaluation_get",
    }:
        from .annotation_evaluation import estimated_working_bytes
        from .research_annotation_evaluation import (
            KIND as AGREEMENT_KIND,
        )
        from .research_annotation_evaluation import (
            validate_parents,
            validate_record,
            validate_reference_request,
            validate_request,
        )

        _schema_check(request, contract)
        if operation == "annotation_evaluation_run":
            reference = result_binding(request["reference"])
            retained_bytes = sum(
                item["bytes"] for record in (bound, reference) for item in record["arrays"].values()
            )
            if retained_bytes > budget // 4:
                raise PermissionError(
                    "Comparison inputs exceed the delegated aggregate memory budget"
                )
            validate_request(workbench, request, check=policy.recheck)
        elif operation == "annotation_reference_run":
            validate_reference_request(workbench, request, check=policy.recheck)
        elif operation == "annotation_evaluation_get":
            if bound.get("kind") != AGREEMENT_KIND:
                raise ValueError("Select the exact saved annotation-agreement revision")
            validate_record(bound)
            record = bound["provenance"]["annotation_evaluation"]
            inputs = record["inputs"]
            prediction = result_binding(inputs["prediction"])
            reference = result_binding(inputs["reference"])
            validate_parents(bound, {prediction["id"]: prediction, reference["id"]: reference})
            retained_bytes = sum(item["bytes"] for item in bound["arrays"].values())
            replay_bytes = (
                2 * retained_bytes
                + 16 * len(canonical_json(bound).encode())
                + max(
                    1024**2,
                    estimated_working_bytes(
                        math.prod(bound["arrays"]["labels"]["shape"]),
                        thresholds=len(
                            bound["provenance"]["accepted_request"].get("iou_thresholds", [])
                        ),
                    ),
                )
            )
            if retained_bytes > budget // 4 or replay_bytes > budget:
                raise PermissionError(
                    "Annotation agreement inspection exceeds the delegated aggregate memory budget"
                )
            table = request.get("table", "summary")
            if table == "summary":
                if set(request) - {"result_id", "revision_hash", "table"}:
                    raise ValueError("Summary queries do not accept table pagination")
            elif table == "locate":
                if set(request) - {"result_id", "revision_hash", "table", "role", "label"}:
                    raise ValueError("Object location queries accept only role and label")
                if "role" not in request or "label" not in request:
                    raise ValueError("Object location queries require both role and label")
                if record["metrics"]["instances"] is None:
                    raise ValueError("Object location requires an instance annotation agreement")
            else:
                if set(request) & {"role", "label"}:
                    raise ValueError("Table queries do not accept object location parameters")
                if record["metrics"]["instances"] is None:
                    raise ValueError("Choose an instance agreement match/unmatched table")
        policy.require_runtime(runtime_record())
    elif operation.startswith("method_"):
        from .research_methods import REQUEST_KEYS, validate_request

        _schema_check(request, contract)
        if operation in {"method_preflight", "method_run"}:
            selection = bound["provenance"]["selection"]
            for channel in request["raw_channels"]:
                source_scope(
                    policy, workbench, bound["source_id"], {**selection, "c": channel}, [channel]
                )
            # All source/result/channel grants precede both retained and raw decoding.
            validate_request(workbench, {k: request[k] for k in REQUEST_KEYS}, check=policy.recheck)
        policy.require_runtime(runtime_record())
    elif operation == "morphometrics_run":
        from .research_morphometrics import validate_request

        validate_request(workbench, request, check=policy.recheck)
        policy.require_runtime(runtime_record())
    elif operation == "spatial_distance_run":
        from .research_spatial import validate_request

        result_binding(request["compartment"])
        result_binding(request["boundary"])
        parents, _ = validate_request(workbench, request)
        for parent in parents:
            selection = parent["provenance"]["selection"]
            source_scope(policy, workbench, parent["source_id"], selection, [selection["c"]])
        policy.require_runtime(runtime_record())
    elif operation == "perinuclear_run":
        from .research_perinuclear import validate_request

        accepted = validate_request(workbench, request)
        source_scope(
            policy,
            workbench,
            bound["source_id"],
            accepted["selection"],
            [request["signal_channel"]],
        )
    elif operation in {
        "puncta_run",
        "colocalisation_run",
        "large_components_run",
        "large_components_preflight",
    }:
        source_id = request["source_id"]
        policy.source_grant(workbench.project, source_id)
        selection = workbench.quantitative_selection(source_id, request.get("selection"))
        channels = [selection["c"]]
        if operation == "colocalisation_run":
            channels = [request["first_channel"], request["second_channel"]]
            for channel in channels:
                source_scope(policy, workbench, source_id, {**selection, "c": channel}, [channel])
            selection["c"] = request["first_channel"]
        request["selection"] = source_scope(policy, workbench, source_id, selection, channels)
        if operation == "puncta_run":
            if request.get("output") == "centers":
                from .research_stack_spots import settings

                settings(request, preview=False)
            else:
                from .research_quantification import _puncta_settings

                _puncta_settings(request)
        elif operation.startswith("large_components"):
            from .research_large import preflight

            preflight(workbench, request, check=policy.recheck)
    elif operation == "associate_results":
        result_binding(request["nuclei"])
        cells = result_binding(request["cells"])
        if "measurement_channels" in request:
            source_scope(
                policy,
                workbench,
                cells["source_id"],
                cells["provenance"]["selection"],
                request["measurement_channels"],
            )
    elif operation == "track_results":
        frames = request.get("frames")
        if not isinstance(frames, list) or not 2 <= len(frames) <= 1000:
            raise ValueError("Tracking requires 2-1000 explicit frames")
        observed = 0
        for frame in frames:
            if not isinstance(frame, dict):
                raise ValueError("Tracking frame must be an object")
            if frame.get("result_id") is not None:
                result_binding(frame)
                observed += 1
            else:
                exact_keys(frame, {"frame_id", "time_s", "missing_reason"}, "missing frame")
        if observed < 2:
            raise ValueError("Tracking requires at least two observed result frames")
    if bound is not None:
        provenance = bound["provenance"]
        if operation == "roi_add" and not (
            provenance.get("stain_separation") or provenance.get("derived_measurement_arrays")
        ):
            source_scope(
                policy,
                workbench,
                bound["source_id"],
                provenance["selection"],
                request["measurement_channels"],
            )
        if (
            operation in {"correct_result", "roi_add", "correction_info"}
            and bound.get("schema") == "loci.research-result/v2"
        ):
            raise ValueError("Use large-result actions for a chunked result")
        if operation in {"correct_result", "roi_add"}:
            request["working_bytes"] = min(
                request.get("working_bytes", result_working_bytes(bound)), policy.memory_bytes
            )
        if operation in {"correct_result", "roi_add", "correct_tracks", "correction_info"}:
            total_bytes = sum(item.get("bytes", 0) for item in bound["arrays"].values())
            if total_bytes > budget // 4:
                raise PermissionError(
                    "Result arrays exceed the delegated inspection or editing budget"
                )
        if operation == "large_result_delete" and policy.memory_bytes < 256 * 1024**2:
            raise PermissionError("Large-result editing requires a 256 MiB working allowance")
    if operation in TASK_ACTIONS and operation not in {
        "tissue_model_preview",
        "tissue_model_run",
        "model_preview",
        "model_run",
        "cellpose_preview",
        "cellpose_adopt",
    }:
        policy.require_runtime(runtime_record())
    policy.recheck()
    return request


def inspect_action(agent, workbench, operation, request):
    """Run only in the disposable read worker, after independent authorization."""
    request = authorize_action(agent, workbench, operation, request, mode="read")
    if agent.policy.instrument_only:
        from .agent_instrument import read_page as instrument_page

        output = instrument_page(agent.policy, workbench.project, request)
    elif operation == BOUNDARY_ACTION:
        from .boundary_study import load, q20_summary

        output = q20_summary(load(workbench.project, agent.policy.boundary_sha256))
    elif operation == TABLE_ACTION:
        from .agent_cells import read_page

        output = read_page(agent.policy, workbench, request)
    elif operation == agent_zoo.PROMPTS:
        from .agent_zoo_native import manual_prompts

        output = {
            "prompts": manual_prompts(agent, workbench, request["model_id"], request["source_id"])
        }
    elif operation == agent_zoo.PAINT:
        output = agent_zoo.neighbors(agent, workbench, request)
    elif operation == agent_zoo.SCORE:
        output = agent_zoo.scores(agent, workbench, request)
    elif operation == agent_zoo.COMPARE:
        output = agent_zoo.compare(agent, workbench, request)
    elif operation == "cellpose_model_status":
        from .agent_cellpose import granted_checkpoint
        from .research_cellpose import inspect_cellpose_model_status

        spec = granted_checkpoint(agent.policy.cellpose_scope)
        output = inspect_cellpose_model_status(spec.profile_id)
    elif operation == "model_list":
        from .research_models import inspect_agent_models

        output = inspect_agent_models(workbench, policy=agent.policy)
    elif operation == "spotiflow_object_counts":
        from .spotiflow_actions import count_page

        output = count_page(agent, workbench, request)
    elif operation == "organoidtracker_links":
        from .organoidtracker_actions import inspect_links

        output = inspect_links(agent.policy, workbench.project, request)
    elif operation == "annotation_evaluation_get":
        from .research_annotation_evaluation import report_get

        output = report_get(
            workbench,
            request,
            check=agent.policy.recheck,
            working_bytes=min(DEFAULT_WORKING_BYTES, agent.policy.memory_bytes),
        )
    else:
        from .agent_shared_workflows import inspect_shared_action

        output = inspect_shared_action(agent, workbench, operation, request)
    if operation == "task_preview_get" and output["preview"]["operation"] in agent_zoo.PREVIEWS:
        from .agent_zoo_native import verify_task_preview

        verify_task_preview(agent, workbench, request["job_id"], output["preview"])
    if operation == "task_preview_get" and output["preview"]["operation"] == "cellpose_preview":
        from .agent_cellpose import verify_task_preview

        verify_task_preview(workbench, request["job_id"], output["preview"], agent.policy)
    if operation == "cellpose_model_status" and output["ready"]:
        # The native read can inform a previously granted host that installation is
        # unavailable. An available runtime must match the originally verified pin.
        agent.policy.require_runtime(output["runtime"])
        agent.policy.require_model(output["model"])
    if operation == "correction_info":
        result = agent._authorize_result(workbench, request["result_id"])
        if not result["provenance"].get("derived_measurement_arrays") and not result[
            "provenance"
        ].get("stain_separation"):
            grant = agent.policy.sources[result["source_id"]]
            allowed = set(grant.c) | set(grant.measurement_channels)
            if "cellpose_preview" in result["provenance"] and agent.policy.cellpose_scope:
                allowed.update(agent.policy.cellpose_scope["measurement_channels"])
            output["measurement_channels"] = [
                item for item in output["measurement_channels"] if item["index"] in allowed
            ]
    authorize_action(agent, workbench, operation, request, mode="read")
    return output
