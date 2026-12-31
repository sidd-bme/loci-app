"""Revision-bound label and ROI editing using the shared scientific kernels."""

from __future__ import annotations

import copy
from collections.abc import Callable
from typing import TYPE_CHECKING, Any

import numpy as np

from .producer_capabilities import (
    can_remeasure_scalar_result,
    channel_entries_by_index,
    is_scoped_channel_metadata,
    measurement_channel_metadata,
    uses_source_channel_key,
    validate_producer_recipe,
)
from .quantitative import (
    MAX_WORKING_BYTES,
    apply_marker_gates,
    exact_keys,
    integer,
    measure_objects,
)
from .research_annotations import (
    correct_labels,
    create_polygon_roi,
    label_array_sha256,
    measure_polygon_roi,
    roi_to_geojson,
)
from .research_project import canonical_json, checked_id

if TYPE_CHECKING:
    from .workbench import Workbench


def _bound_result(workbench: Workbench, request: dict[str, Any]) -> dict[str, Any]:
    result = workbench.project.result(checked_id(request.get("result_id")))
    if result["revision_hash"] != request.get("revision_hash"):
        raise ValueError("Editing requires the exact selected result revision")
    workbench.project.source(result["source_id"], verify=True)
    return result


def _raw_channels(
    workbench: Workbench,
    result: dict[str, Any],
    channels: list[int],
    working_bytes: int,
    *,
    max_channels: int = 16,
) -> dict[str, np.ndarray]:
    from .workbench import geometry_from_dict

    provenance = result["provenance"]
    geometry = geometry_from_dict(provenance["geometry"])
    if (
        not isinstance(channels, list)
        or len(channels) > max_channels
        or len(set(channels)) != len(channels)
    ):
        raise ValueError(f"Choose at most {max_channels} distinct source measurement channels")
    saved_meta = measurement_channel_metadata(provenance)
    if isinstance(saved_meta, dict) and saved_meta.get("scope") == "selected-channels":
        allowed_indices = {
            integer(item.get("index"), "channel index", 0, 255)
            for item in saved_meta.get("channels", [])
            if isinstance(item, dict)
        }
        if any(ch not in allowed_indices for ch in channels):
            raise ValueError("Measurement channel exceeds the retained scoped channel declarations")
    values = {}
    derived = provenance.get("derived_measurement_arrays")
    if derived is not None:
        prefix = _derived_prefix(provenance)
        for channel in channels:
            index = integer(channel, "derived measurement channel", 0, len(derived) - 1)
            name = derived[index]
            values[f"{prefix}:{name}"] = workbench.project.load_array(result["arrays"][name])
        return values
    if provenance.get("stain_separation"):
        from skimage.color import separate_stains

        raw, actual_geometry, _ = workbench.load_scalar(
            result["source_id"],
            provenance["selection"],
            allow_rgb=True,
            working_bytes=working_bytes,
        )
        if canonical_json(actual_geometry.to_dict()) != canonical_json(geometry.to_dict()):
            raise ValueError("Stain ROI measurement grid differs from the selected result")
        record = provenance["stain_separation"]
        stains = separate_stains(raw, np.asarray(record["matrix"], dtype=np.float64))
        stain_names = [
            "hematoxylin-basis",
            "eosin-basis" if record["declared_basis"] == "H&E" else "DAB-basis",
        ]
        for channel in channels:
            index = integer(channel, "declared stain coordinate", 0, 1)
            values[stain_names[index]] = stains[..., index]
        return values
    by_index = channel_entries_by_index(saved_meta)
    fallback_names = (
        []
        if by_index
        else workbench.project.source(result["source_id"])["metadata"].get("channel_names", [])
    )
    use_source_key = uses_source_channel_key(provenance)
    for channel in channels:
        channel = integer(channel, "measurement channel", 0, 65535)
        array, actual_geometry, _ = workbench.load_scalar(
            result["source_id"],
            {**provenance["selection"], "c": channel},
            working_bytes=working_bytes,
        )
        if canonical_json(actual_geometry.to_dict()) != canonical_json(geometry.to_dict()):
            raise ValueError("Source measurement grid differs from the selected result")
        if use_source_key:
            name = f"source_channel_{channel}"
        elif channel in by_index:
            name = f"{channel + 1}: {by_index[channel]['name']}"
        else:
            label = fallback_names[channel] if channel < len(fallback_names) else "Intensity"
            name = f"{channel + 1}: {label}"
        values[name] = array
    return values


def _derived_prefix(provenance: dict[str, Any]) -> str:
    prefix = provenance.get("derived_measurement_prefix", "REGISTERED-DERIVED")
    if prefix not in {"REGISTERED-DERIVED", "TISSUE-DERIVED", "LEGACY-DERIVED", "RGB-DERIVED"}:
        raise ValueError("Unknown derived measurement basis")
    if prefix == "TISSUE-DERIVED" and not provenance.get("tissue_mask"):
        raise ValueError("Tissue-derived values require an executed tissue-mask record")
    if prefix == "LEGACY-DERIVED" and not provenance.get("legacy_import"):
        raise ValueError("Legacy-derived values require a verified legacy import record")
    if prefix == "RGB-DERIVED" and (
        provenance.get("recipe", {}).get("input_transform") != "rgb_intensity"
        or provenance.get("input_transform", {}).get("method") != "skimage.color.rgb2gray"
    ):
        raise ValueError("RGB-derived values require an executed intensity conversion record")
    return prefix


def _measurements(
    workbench: Workbench, parent: dict[str, Any], labels: np.ndarray, working_bytes: int
) -> list[dict[str, Any]]:
    from .workbench import geometry_from_dict

    provenance = parent["provenance"]
    geometry = geometry_from_dict(provenance["geometry"])
    if provenance.get("derived_measurement_arrays"):
        channels = _raw_channels(
            workbench,
            parent,
            list(range(len(provenance["derived_measurement_arrays"]))),
            working_bytes,
        )
    elif provenance.get("stain_separation"):
        from skimage.color import separate_stains

        raw, actual_geometry, _ = workbench.load_scalar(
            parent["source_id"],
            provenance["selection"],
            allow_rgb=True,
            working_bytes=working_bytes,
        )
        if canonical_json(actual_geometry.to_dict()) != canonical_json(geometry.to_dict()):
            raise ValueError("Stain measurement grid differs from the selected result")
        record = provenance["stain_separation"]
        stains = separate_stains(raw, np.asarray(record["matrix"], dtype=np.float64))
        names = [
            "hematoxylin-basis",
            "eosin-basis" if record["declared_basis"] == "H&E" else "DAB-basis",
        ]
        channels = {name: stains[..., index] for index, name in enumerate(names)}
    else:
        executed = provenance.get("recipe", provenance.get("cellpose", {}))
        requested_channels = provenance.get(
            "measurement_channels", executed.get("measurement_channels", [])
        )
        is_cellpose = (
            parent.get("kind") == "cellpose-segmentation"
            or "cellpose_preview" in provenance
            or (
                isinstance(provenance.get("segmentation"), dict)
                and provenance["segmentation"].get("method") == "cellpose"
            )
        )
        extended_channels = (
            is_cellpose
            or "instanseg" in provenance
            or "remeasurement" in provenance
            or parent.get("kind") == "remeasured-labels"
        )
        max_channels = 32 if extended_channels else 16
        if extended_channels and isinstance(requested_channels, list):
            aggregate_bytes = sum(int(item["bytes"]) for item in parent["arrays"].values()) + int(
                labels.size
            ) * (96 + 8 * len(requested_channels))
            if aggregate_bytes > working_bytes:
                method = (
                    "Cellpose"
                    if is_cellpose
                    else "InstanSeg"
                    if "instanseg" in provenance
                    else "Remeasured"
                )
                raise ValueError(
                    f"Edited {method} raw measurement channels require {aggregate_bytes} bytes, "
                    f"exceeding the aggregate working-memory budget of {working_bytes} bytes"
                )
        channels = _raw_channels(
            workbench,
            parent,
            requested_channels,
            working_bytes,
            max_channels=max_channels,
        )
    rows = measure_objects(labels, geometry, channels, working_bytes=working_bytes)
    executed = provenance.get("recipe", provenance.get("cellpose", {}))
    return apply_marker_gates(rows, executed.get("gates", []))


def execute_edit(
    workbench: Workbench,
    operation: str,
    request: dict[str, Any],
    *,
    job_id: str | None = None,
    publication_guard: Callable[[], None] | None = None,
) -> dict[str, Any]:
    from .workbench import geometry_from_dict, result_summary

    if operation == "select_result":
        exact_keys(request, {"result_id", "revision_hash", "expected_revision"}, operation)
        result = _bound_result(workbench, request)
        cursor = workbench.project.put_document(
            "selection",
            result["source_id"],
            {"result_id": result["id"], "revision_hash": result["revision_hash"]},
            expected_revision=request.get("expected_revision", 0),
        )
        return {
            "selection": cursor,
            "result": result_summary(result, workbench.project.review_state(result["id"])),
        }
    if operation == "correction_info":
        info_keys = {"result_id", "revision_hash"}
        boundary_keys = info_keys | {"label", "plane", "index"}
        request_keys = frozenset(request)
        if request_keys not in {frozenset(info_keys), frozenset(boundary_keys)}:
            raise ValueError(
                "correction_info requires an exact result binding and, when requested, "
                "exactly label, plane, and index"
            )
        result = _bound_result(workbench, request)
        labels = (
            workbench.project.load_array(result["arrays"]["labels"])
            if "labels" in result["arrays"]
            else None
        )
        provenance = result["provenance"]
        if "tissue_model" in provenance or result["kind"] == "specialist-histology-2d":
            channel_entries = []
        elif provenance.get("derived_measurement_arrays"):
            prefix = _derived_prefix(provenance)
            names = [prefix + ":" + name for name in provenance["derived_measurement_arrays"]]
            basis = prefix + " scalar values"
            channel_entries = [
                {"index": index, "name": name, "basis": basis} for index, name in enumerate(names)
            ]
        elif provenance.get("stain_separation"):
            names = [
                "hematoxylin-basis",
                "eosin-basis"
                if provenance["stain_separation"]["declared_basis"] == "H&E"
                else "DAB-basis",
            ]
            basis = "declared-stain-coordinate-values"
            channel_entries = [
                {"index": index, "name": name, "basis": basis} for index, name in enumerate(names)
            ]
        else:
            saved = measurement_channel_metadata(provenance) or workbench.channel_metadata(
                result["source_id"]
            )
            basis = "raw-source-channel-values"
            if isinstance(saved, dict) and saved.get("scope") == "selected-channels":
                channel_entries = [
                    {
                        "index": integer(item.get("index"), "channel index", 0, 255),
                        "name": item["name"],
                        "basis": basis,
                    }
                    for item in saved["channels"]
                ]
            else:
                channel_entries = [
                    {"index": index, "name": item["name"], "basis": basis}
                    for index, item in enumerate(saved["channels"])
                ]
        response = {
            "result_id": result["id"],
            "revision_hash": result["revision_hash"],
            "label_sha256": label_array_sha256(labels) if labels is not None else None,
            "shape": list(labels.shape)
            if labels is not None
            else result["arrays"]["image"]["shape"],
            "label_ids": [int(v) for v in np.unique(labels) if v] if labels is not None else [],
            "measurement_channels": channel_entries,
            "parent_id": result["parent_id"],
            "derived_measurement_arrays": result["provenance"].get("derived_measurement_arrays"),
        }
        if request_keys == boundary_keys:
            if labels is None:
                raise ValueError("Choose a segmented result before editing boundary vertices")
            from .research_boundary_editing import editable_instance_boundary

            response["boundary"] = editable_instance_boundary(
                labels,
                geometry_from_dict(result["provenance"]["geometry"]),
                label=request["label"],
                plane=request["plane"],
                index=request["index"],
            )
        return response
    if operation == "remeasure_labels":
        return _remeasure_labels(
            workbench,
            request,
            job_id=job_id,
            publication_guard=publication_guard,
        )
    exact_keys(
        request,
        {"result_id", "revision_hash", "operations", "working_bytes"}
        if operation == "correct_result"
        else {"result_id", "revision_hash", "roi", "measurement_channels", "working_bytes"},
        operation,
    )
    parent = _bound_result(workbench, request)
    from .research_result_extensions import refuse_edit

    refuse_edit(parent)
    if "morphometrics" in parent["provenance"] or parent.get("kind") == "morphometrics":
        from .research_morphometrics import CORRECTION_REFUSAL

        raise ValueError(CORRECTION_REFUSAL)
    if "spatial" in parent["provenance"]:
        raise ValueError(
            "Correct the underlying object, compartment or boundary masks "
            "and rerun spatial distances"
        )
    if "perinuclear" in parent["provenance"]:
        raise ValueError(
            "Edit or annotate the underlying nucleus result and rerun perinuclear enrichment"
        )
    if operation == "correct_result" and "association" in parent["provenance"]:
        raise ValueError("Correct the underlying cell or nucleus result and rerun the association")
    if "tracking" in parent["provenance"]:
        raise ValueError(
            "Correct the underlying frame labels or the temporal associations explicitly"
        )
    if "working_bytes" in request:
        working_bytes = integer(
            request["working_bytes"], "working-memory budget", 1024**2, MAX_WORKING_BYTES
        )
    else:
        from .workbench import result_working_bytes

        working_bytes = min(result_working_bytes(parent), MAX_WORKING_BYTES)
    if sum(item["bytes"] for item in parent["arrays"].values()) > working_bytes // 2:
        raise ValueError("Result arrays exceed the bounded editing working-memory budget")
    arrays = {key: workbench.project.load_array(value) for key, value in parent["arrays"].items()}
    geometry = geometry_from_dict(parent["provenance"]["geometry"])
    provenance = copy.deepcopy(parent["provenance"])
    provenance.pop("job_id", None)
    if "tissue_model" in provenance and operation != "correct_result":
        raise ValueError(
            "Tissue region annotations are not supported; correct the effective compartment labels"
        )
    if operation == "correct_result":
        if "labels" not in arrays:
            raise ValueError("Choose a segmented result before correcting labels")
        operations = request.get("operations")
        vertex_operations = (
            [
                item
                for item in operations
                if isinstance(item, dict) and item.get("op") == "move_boundary_vertex"
            ]
            if isinstance(operations, list)
            else []
        )
        if vertex_operations:
            if len(operations) != 1:
                raise ValueError(
                    "A boundary vertex move must be committed as one atomic correction"
                )
            from .research_boundary_editing import move_boundary_vertex

            arrays["labels"], audit = move_boundary_vertex(
                arrays["labels"], geometry, vertex_operations[0], working_bytes=working_bytes
            )
        else:
            arrays["labels"], audit = correct_labels(
                arrays["labels"], geometry, operations, working_bytes=working_bytes
            )
        if "tissue_model" in provenance:
            from .research_tissue_models import prepare_correction

            edited = arrays["labels"]
            originals = {
                key: workbench.project.load_array(value) for key, value in parent["arrays"].items()
            }
            arrays, provenance = prepare_correction(
                parent, originals, edited, check=publication_guard or (lambda: None)
            )
        else:
            provenance["measurements"] = _measurements(
                workbench, parent, arrays["labels"], working_bytes
            )
        provenance["correction"] = {
            "parent_id": parent["id"],
            "parent_revision_hash": parent["revision_hash"],
            "working_memory_limit_bytes": working_bytes,
            **audit,
        }
        if "puncta" in provenance:
            provenance["puncta_peak_status"] = "initial-detections-before-manual-label-correction"
        if "microsam" in provenance:
            provenance["microsam_mask_status"] = "original-prediction-before-label-correction"
        if "livecell" in provenance:
            provenance["livecell_mask_status"] = "original-prediction-before-label-correction"
        if "tapenade" in provenance:
            provenance["tapenade_mask_status"] = "original-prediction-before-label-correction"
        if "plantseg" in provenance:
            provenance["plantseg_mask_status"] = "original-prediction-before-label-correction"
        if "tissue_mask" in provenance:
            provenance["tissue_mask_status"] = (
                "initial-mask-statistics-before-manual-label-correction"
            )
        kind = "corrected-labels"
    elif operation == "roi_add":
        spec = request.get("roi")
        exact_keys(
            spec,
            {"annotation_id", "plane", "index", "points", "slab_start", "slab_stop_exclusive"},
            "ROI",
        )
        selection = provenance["selection"]
        roi = create_polygon_roi(
            annotation_id=spec["annotation_id"],
            image_shape=arrays["image"].shape,
            geometry=geometry,
            source_sha256=parent["source_sha256"],
            result_sha256=parent["revision_hash"],
            source_t=selection["t"],
            source_c=selection["c"],
            plane=spec["plane"],
            plane_index=spec["index"],
            points=spec["points"],
            slab_start=spec.get("slab_start"),
            slab_stop_exclusive=spec.get("slab_stop_exclusive"),
        )
        channels = request.get(
            "measurement_channels",
            [0] if provenance.get("derived_measurement_arrays") else [selection["c"]],
        )
        values = _raw_channels(workbench, parent, channels, working_bytes)
        if not values:
            raise ValueError("ROI intensity analysis requires explicit source channels")
        measured = {
            name: measure_polygon_roi(
                image,
                roi,
                source_sha256=parent["source_sha256"],
                result_sha256=parent["revision_hash"],
                working_bytes=working_bytes,
            )
            for name, image in values.items()
        }
        if provenance.get("derived_measurement_arrays") or provenance.get("stain_separation"):
            for measurement in measured.values():
                measurement["derived_intensity"] = measurement.pop("raw_intensity")
        annotations = provenance.setdefault("annotations", [])
        if len(annotations) >= 1000 or any(item["id"] == roi.annotation_id for item in annotations):
            raise ValueError("Choose a unique ROI identifier within the 1000 annotation limit")
        annotations.append(
            {
                "id": roi.annotation_id,
                "geojson": roi_to_geojson(roi),
                "measurements": measured,
                "basis": _derived_prefix(provenance) + " scalar values"
                if provenance.get("derived_measurement_arrays")
                else "declared-stain-coordinate-values"
                if provenance.get("stain_separation")
                else "raw-source-channel-values",
                "parent_result_id": parent["id"],
            }
        )
        kind = "annotated-result"
    else:
        raise ValueError("Unsupported revision editing operation")

    def guard() -> None:
        if publication_guard is not None:
            publication_guard()
        _bound_result(
            workbench, {"result_id": parent["id"], "revision_hash": parent["revision_hash"]}
        )
        for artifact in parent["arrays"].values():
            workbench.project.verify_array(artifact)

    result = workbench.project.save_result(
        source_id=parent["source_id"],
        kind=kind,
        arrays=arrays,
        provenance=provenance,
        parent_id=parent["id"],
        job_id=job_id,
        publication_guard=guard,
    )
    return {
        "result": result_summary(result),
        "measurements": provenance.get("measurements", [])[:1000],
        "annotations": provenance.get("annotations", []),
    }


def _remeasure_labels(
    workbench: Workbench,
    request: dict[str, Any],
    *,
    job_id: str | None = None,
    publication_guard: Callable[[], None] | None = None,
) -> dict[str, Any]:
    """Measure explicit scalar reporter channels on an exact saved label revision.

    Never mutates the parent result and never reads unselected channels.
    RGB, transformed, stain-separated, and tissue-region results fail closed.
    """
    import hashlib

    from .workbench import geometry_from_dict, result_summary

    exact_keys(
        request,
        {"result_id", "revision_hash", "measurement_channels", "working_bytes"},
        "remeasure_labels",
    )
    parent = _bound_result(workbench, request)
    if not can_remeasure_scalar_result(parent):
        raise ValueError(
            "Channel remeasurement requires an exact v1 scalar object-instance label result"
        )
    validate_producer_recipe(parent["provenance"])
    source = workbench.project.source(parent["source_id"], verify=True)
    metadata = source.get("metadata", {})
    if (
        source.get("source_kind") != "native"
        or metadata.get("sample_semantics", "none") != "none"
        or metadata.get("palette") is not None
        or "S" in str(metadata.get("axes", ""))
    ):
        raise ValueError(
            "Channel remeasurement requires a native scalar source; RGB components are not channels"
        )
    channel_count = int(metadata.get("dimensions", {}).get("c", 1))
    raw_channels = request.get("measurement_channels")
    if (
        not isinstance(raw_channels, list)
        or not 1 <= len(raw_channels) <= 32
        or any(type(ch) is not int for ch in raw_channels)
        or len(set(raw_channels)) != len(raw_channels)
    ):
        raise ValueError("Choose between 1 and 32 distinct scalar measurement channels")
    channels = [integer(ch, "measurement channel", 0, channel_count - 1) for ch in raw_channels]
    if "working_bytes" in request:
        working_bytes = integer(
            request["working_bytes"], "working-memory budget", 1024**2, MAX_WORKING_BYTES
        )
    else:
        from .workbench import result_working_bytes

        working_bytes = min(result_working_bytes(parent), MAX_WORKING_BYTES)

    label_desc = parent["arrays"]["labels"]
    label_voxels = 1
    for dim in label_desc["shape"]:
        label_voxels *= int(dim)
    parent_bytes = sum(int(item["bytes"]) for item in parent["arrays"].values())
    aggregate_bytes = parent_bytes + label_voxels * (96 + 8 * len(channels))
    if aggregate_bytes > working_bytes:
        raise ValueError(
            f"Remeasuring {len(channels)} raw channels requires {aggregate_bytes} bytes, "
            f"exceeding the working-memory budget of {working_bytes} bytes"
        )

    parent_prov = parent["provenance"]
    geometry = geometry_from_dict(parent_prov["geometry"])
    full_declarations = workbench.channel_metadata(parent["source_id"])
    parent_ch_meta = parent_prov.get("channel_metadata")

    # Preserve scoped channel privacy when remeasuring a scoped-channel parent:
    # expose only requested indices + original segmentation index, never unselected names.
    if is_scoped_channel_metadata(parent_ch_meta):
        seg_c = int(parent_prov["selection"]["c"])
        retained_indices = sorted({seg_c, *channels})
        next_ch_meta: dict[str, Any] = {
            "scope": "selected-channels",
            "channel_metadata_sha256": hashlib.sha256(
                canonical_json(full_declarations).encode()
            ).hexdigest(),
            "revision": full_declarations["revision"],
            "channels": [copy.deepcopy(full_declarations["channels"][i]) for i in retained_indices],
            "basis": full_declarations["basis"],
        }
    else:
        next_ch_meta = copy.deepcopy(full_declarations)

    arrays = {key: workbench.project.load_array(value) for key, value in parent["arrays"].items()}
    labels = arrays["labels"]
    use_source_key = uses_source_channel_key(parent_prov)
    by_index = channel_entries_by_index(next_ch_meta)
    measured_arrays: dict[str, np.ndarray] = {}
    for ch in channels:
        if publication_guard is not None:
            publication_guard()
        plane, actual_geometry, _ = workbench.load_scalar(
            parent["source_id"],
            {**parent_prov["selection"], "c": ch},
            working_bytes=working_bytes,
            check=publication_guard,
        )
        if canonical_json(actual_geometry.to_dict()) != canonical_json(geometry.to_dict()):
            raise ValueError("Source measurement grid differs from the saved label grid")
        if plane.shape != labels.shape:
            raise ValueError("Selected scalar channel shape differs from the saved label grid")
        key = (
            f"source_channel_{ch}"
            if use_source_key
            else f"{ch + 1}: {by_index[ch]['name']}"
        )
        measured_arrays[key] = plane

    rows = measure_objects(labels, geometry, measured_arrays, working_bytes=working_bytes)
    executed = parent_prov.get("recipe", parent_prov.get("cellpose", {}))
    rows = apply_marker_gates(rows, executed.get("gates", []))

    provenance = copy.deepcopy(parent_prov)
    provenance.pop("job_id", None)
    # The original segmentation input, preview and recipe bind the producer's epoch.
    # Only the reporter measurements belong to the new declaration snapshot.
    provenance["measurement_channels"] = list(channels)
    provenance["measurement_basis"] = "raw-selected-channel-values-on-result-grid"
    provenance["measurements"] = rows
    provenance["remeasurement"] = {
        "schema": "loci.label-remeasurement/v1",
        "parent_id": parent["id"],
        "parent_revision_hash": parent["revision_hash"],
        "labels_sha256": label_array_sha256(labels),
        "measurement_channels": list(channels),
        "channel_metadata": next_ch_meta,
        "working_memory_limit_bytes": working_bytes,
    }
    if job_id is not None:
        provenance["job_id"] = job_id

    def guard() -> None:
        if publication_guard is not None:
            publication_guard()
        _bound_result(
            workbench, {"result_id": parent["id"], "revision_hash": parent["revision_hash"]}
        )
        for artifact in parent["arrays"].values():
            workbench.project.verify_array(artifact)
        if workbench.channel_metadata(parent["source_id"]) != full_declarations:
            raise ValueError("Channel declarations changed before remeasurement publication")

    guard()
    result = workbench.project.save_result(
        source_id=parent["source_id"],
        kind="remeasured-labels",
        arrays=arrays,
        provenance=provenance,
        parent_id=parent["id"],
        job_id=job_id,
        publication_guard=guard,
    )
    return {
        "result": result_summary(result),
        "measurements": rows[:1000],
        "total_measurements": len(rows),
    }
