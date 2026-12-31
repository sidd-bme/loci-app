"""Study-wide result access through explicit source/selection grants.

This authorizes inspection, correction and review of already adopted results.
It grants no model installation or execution authority by itself.
"""

from __future__ import annotations

from typing import Any

from . import agent_zoo_native
from .agent_policy import AgentPolicy
from .research_project import checked_id
from .workbench import Workbench


def _require_private_model(policy, provenance):
    from .training_config import ADAPTER, digest, pretrained_contract
    from .training_cpsam_data import ADAPTER as TRANSFER
    from .training_cpsam_data import ORIGINAL

    binding = provenance["cell_model"]
    model = provenance.get("model")
    if (
        not isinstance(binding, dict)
        or not isinstance(model, dict)
        or model != {"id": binding.get("model_id"), "sha256": binding.get("weights_sha256")}
    ):
        raise PermissionError("Private training model identity changed")
    policy.require_model(model)
    if binding.get("adapter") == TRANSFER:
        if digest(binding.get("pretrained")) != digest(pretrained_contract()):
            raise PermissionError("The original training checkpoint changed")
        policy.require_model({"id": ORIGINAL.artifact_id, "sha256": ORIGINAL.sha256})
    elif binding.get("adapter") != ADAPTER or "pretrained" in binding:
        raise PermissionError("Unsupported private cell model identity")


def authorize_result(
    policy: AgentPolicy,
    workbench: Workbench,
    result_id: str,
    *,
    verify_scientific_arrays=True,
    _verified_graph=None,
) -> dict[str, Any]:
    if policy.table_only:
        raise PermissionError("A Cells table grant cannot authorize a result")
    records = _check_result_graph(policy, workbench, result_id, verify_scientific_arrays)
    # Runtime checks can inspect these exact records after the entire field
    # has passed. No caller-supplied data can seed the authorization walk.
    if _verified_graph is not None and verify_scientific_arrays:
        _verified_graph.update(records)
    return records[result_id]


def verify_table_parent(policy: AgentPolicy, workbench: Workbench, binding: dict) -> None:
    """Check a pinned report input privately. Never issue a source or result grant."""
    if not policy.table_only:
        raise PermissionError("Source-scoped grants require result authorization")
    _check_result_graph(policy, workbench, binding["result_id"], False, table_binding=binding)


def _check_result_graph(
    policy, workbench, result_id, verify_scientific_arrays, *, table_binding=None
):
    from .research_interchange import _validate_result_crossrefs

    results: dict[str, dict[str, Any]] = {}
    sources: dict[str, dict[str, Any]] = {}
    visiting: set[str] = set()
    pinned_sources: dict[str, str] = {}
    pinned_results: dict[str, tuple[str, str]] = {}

    def pin_source(item):
        digest = item["source_sha256"]
        if pinned_sources.setdefault(item["source_id"], digest) != digest:
            raise PermissionError("Conflicting saved table source fingerprints")

    if table_binding is not None:
        for item in (table_binding, *table_binding["references"]):
            if "source_id" in item:
                pin_source(item)
            if "result_id" in item:
                dependency = (item["revision_hash"], item["source_sha256"])
                if pinned_results.setdefault(item["result_id"], dependency) != dependency:
                    raise PermissionError("Conflicting saved table revisions")

    def source_scope(source_id, selection, channels):
        if table_binding is not None:
            # Only the pinned report may supply these inputs. Check live bytes and
            # native bounds without making any source available to other actions.
            policy.recheck()
            if source_id not in pinned_sources:
                raise PermissionError("Saved table source is not pinned")
            source = workbench.project.source(source_id, verify=True, check=policy.recheck)
            count = source["metadata"].get("dimensions", {}).get("c", 1)
            if (
                source["sha256"] != pinned_sources[source_id]
                or source["id"] != source_id
                or not isinstance(selection, dict)
                or workbench.selection(source_id, selection) != selection
                or not isinstance(channels, list)
                or any(type(c) is not int or not 0 <= c < count for c in channels)
            ):
                raise PermissionError("Saved table input does not match its source")
            sources[source_id] = source
            return source["sha256"], range(count)
        grant = policy.source_grant(workbench.project, source_id)
        if (
            not isinstance(selection, dict)
            or not isinstance(channels, list)
            or any(type(channel) is not int for channel in channels)
            or not grant.allows(selection, channels)
        ):
            raise PermissionError(
                "Result source selection or measurement channels exceed the grant"
            )
        sources[source_id] = workbench.project.source(source_id)
        return grant.sha256, grant.c

    def visit(identity: str):
        checked_id(identity)
        if identity in visiting:
            raise PermissionError("Result dependencies contain a cycle")
        if identity in results:
            return results[identity]
        if len(results) >= 1024 or len(visiting) >= 64:
            raise PermissionError("Result dependencies exceed the bounded study grant")
        visiting.add(identity)
        record = workbench.project.result(identity, verify_scientific_arrays=False)
        if identity in pinned_results:
            # Parent references may carry only a result ID, revision and source hash.
            # Bind the source ID from that exact verified revision before checking it.
            if (record["revision_hash"], record["source_sha256"]) != pinned_results[identity]:
                raise PermissionError("Saved table result revision changed")
            if identity == result_id and record["source_id"] != table_binding["source_id"]:
                raise PermissionError("Saved table source changed")
            pin_source(record)
        provenance = record["provenance"]
        image_model = "specialist" in provenance or record["kind"].startswith("specialist-")
        if image_model:
            from .agent_zoo import retained

            retained(policy, record)
        if agent_zoo_native.model_result(record):
            from .agent_zoo import require_profile

            operation = agent_zoo_native.result_operation(record)
            if not operation or operation not in policy.actions:
                subject = (
                    "CARE restoration" if operation == "care_planaria_restore" else "This model"
                )
                raise PermissionError(
                    f"{subject} requires native study inspection or an explicit grant"
                )
            model_id = agent_zoo_native.require_retained_scope(policy, workbench, record)
            require_profile(policy, model_id, operation)
        if "channel_roles" in provenance.get("workflow", {}):
            raise PermissionError("Mapped workflow results require native inspection")
        if "cell_model" in provenance:
            _require_private_model(policy, provenance)
        if "tissue_model" in provenance:
            from .research_tissue_integration import authorize_retained

            authorize_retained(policy, workbench, record)
        if "cellpose_preview" in provenance:
            from .agent_cellpose import require_retained_pins

            require_retained_pins(policy, record)
        if record.get("kind") == "model-segmentation" or "model_preview" in provenance:
            from .research_models import authorize_retained_model_result

            authorize_retained_model_result(policy, record)
        recipe = provenance.get("recipe", {})
        if not isinstance(recipe, dict):
            raise PermissionError("Result recipe is invalid")
        channels = provenance.get("measurement_channels", recipe.get("measurement_channels", []))
        if provenance.get("stain_separation") or provenance.get("derived_measurement_arrays"):
            channels = []  # These are declared derived coordinates, not raw source channels.
        if "controlled_method" in provenance:
            raw_channels = (
                provenance["controlled_method"]
                .get("preflight", {})
                .get("input_binding", {})
                .get("raw_channels")
            )
            if not isinstance(raw_channels, list) or any(type(c) is not int for c in raw_channels):
                raise PermissionError("Method raw channel authority is invalid")
            channels = list(dict.fromkeys([*channels, *raw_channels]))
        selection = provenance.get("selection")
        channel_mapping = provenance.get("channel_mapping")
        if (
            isinstance(selection, dict)
            and "c" not in selection
            and isinstance(channel_mapping, list)
            and len(channel_mapping) > 0
            and all(
                isinstance(mapping, dict) and type(mapping.get("source_channel")) is int
                for mapping in channel_mapping
            )
        ):
            grant = None
            for mapping in channel_mapping:
                grant = source_scope(
                    record["source_id"],
                    {**selection, "c": mapping["source_channel"]},
                    channels,
                )
            assert grant is not None
        else:
            # Cellpose's separately granted raw channels were checked with the
            # retained inference plane, before opening any scientific arrays.
            grant = source_scope(
                record["source_id"],
                selection,
                [] if "cellpose_preview" in provenance or image_model else channels,
            )
        fingerprint, input_channels = grant
        if record["source_sha256"] != fingerprint:
            raise PermissionError("Result source fingerprint exceeds the grant")
        if "paired_selection" in provenance:
            source_scope(record["source_id"], provenance["paired_selection"], [])
        for mapping in provenance.get("channel_mapping", []):
            if not isinstance(mapping, dict) or mapping.get("source_channel") not in input_channels:
                raise PermissionError("A model input channel is outside the source grant")
        bindings = [*provenance.get("temporal_inputs", [])]
        bindings.extend(provenance.get("association_inputs", {}).values())
        bindings.extend(provenance.get("spatial", {}).get("inputs", {}).values())
        compartment = provenance.get("compartment_measurement", {})
        bindings.extend(compartment.get("label_inputs", {}).values())
        bindings.extend(
            provenance[key]
            for key in ("parent_result", "reference_result", "fixed_result", "moving_result")
            if key in provenance
        )
        covered_sources = {record["source_id"]}
        for binding in bindings:
            if not isinstance(binding, dict):
                raise PermissionError("Result dependency is invalid")
            if not binding.get("missing_reason"):
                bound = visit(binding.get("result_id"))
                if (
                    binding.get("revision_hash") != bound["revision_hash"]
                    or binding.get("source_id") not in {None, bound["source_id"]}
                    or binding.get("source_sha256") not in {None, bound["source_sha256"]}
                ):
                    raise PermissionError("Result dependency is stale or mismatched")
                covered_sources.add(bound["source_id"])
        for reference in provenance.get("references", {}).values():
            if not isinstance(reference, dict):
                raise PermissionError("Result source reference is invalid")
            source_id = reference.get("source_id")
            if "selection" in reference:
                source_scope(source_id, reference["selection"], [])
            elif source_id not in covered_sources:
                raise PermissionError("Result source reference has no granted input selection")
        for channel in compartment.get("channels", []):
            if not isinstance(channel, dict):
                raise PermissionError("Compartment measurement channel is invalid")
            source_scope(channel.get("source_id"), channel.get("selection"), [channel.get("index")])
        for annotation in provenance.get("annotations", []):
            visit(annotation.get("parent_result_id"))
        if record.get("parent_id") is not None:
            visit(record["parent_id"])
        results[identity] = record
        if "instanseg_pair" in provenance:
            # Paired layers are siblings. Validate both grants, the reciprocal
            # bindings and their arrays, without treating the pair as ancestry.
            for peer in provenance["instanseg_pair"].values():
                if peer not in results:
                    visit(peer)
        _validate_result_crossrefs(record, sources, results)
        visiting.remove(identity)
        return record

    visit(result_id)
    if pinned_results.keys() - results.keys():
        raise PermissionError("Saved table parent revision is absent")
    # Resolve every dependency/source grant before reading any retained pixels.
    # Validate these exact records, without a second record lookup that could
    # replace the already-authorized source/revision between the two phases.
    for record in results.values() if verify_scientific_arrays else ():
        workbench.project.validate_result_arrays(
            record, check=policy.recheck, working_bytes=policy.memory_bytes
        )
    return results
