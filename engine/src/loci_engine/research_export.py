"""Atomic exports of reviewed results and provisional continuous image layers."""

from __future__ import annotations

import hashlib
import os
import shutil
import tempfile
from contextlib import nullcontext
from pathlib import Path
from typing import Any

import numpy as np
import tifffile

from .export import _fsync_directory, _rename_noreplace, sanitize_basename
from .research_project import ResearchProject, canonical_json
from .study_analysis import measurements_csv
from .workbench import geometry_from_dict
from .working_result import _sha256_file_stable

_WORKING_LAYER_KINDS = frozenset(
    {
        "specialist-maps-2d",
        "specialist-maps-3d",
        "specialist-restoration-2d",
        "care-planaria-restoration-3d",
        "embryo-boundary-probability-3d",
    }
)


def export_source_record(source: dict[str, Any]) -> dict[str, Any]:
    """Keep scientific export receipts independent of source-browser presentation."""
    return {
        key: value
        for key, value in source.items()
        if not key.startswith("private_") and key != "browser_location"
    }


def flat_measurements(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    result = []
    for row in rows:
        flat: dict[str, Any] = {}
        for key, value in row.items():
            if key == "compartments" and isinstance(value, dict):
                for compartment, record in value.items():
                    for field, item in record.items():
                        if field == "intensity":
                            for channel, statistics in item.items():
                                for statistic, number in statistics.items():
                                    flat[
                                        f"compartments:{compartment}:intensity:{channel}:{statistic}"
                                    ] = number
                        else:
                            flat[f"compartments:{compartment}:{field}"] = item
            elif isinstance(value, dict):
                for name, item in value.items():
                    if isinstance(item, dict):
                        for statistic, number in item.items():
                            flat[f"{key}:{name}:{statistic}"] = number
                    else:
                        flat[f"{key}:{name}"] = item
            elif isinstance(value, list):
                for axis, item in enumerate(value):
                    flat[f"{key}:{axis}"] = item
            else:
                flat[key] = value
        result.append(flat)
    return result


def _workflow_guide(provenance: dict[str, Any], receipt: dict[str, Any]) -> list[str]:
    population = receipt["population"]
    if population is None:
        membership = (
            "No population filter was applied. `selected_measurements.csv` contains the same rows."
        )
    else:
        membership = (
            f"The population filter kept {len(receipt['selected_labels']):,} of "
            f"{len(provenance['measurements']):,} objects. "
            "`selected_measurements.csv` contains the matching rows."
        )
    stage = " after preprocessing" if provenance["processing"] else ""
    image = f"`image.npy` contains the segmentation input{stage}."
    if provenance["measurement_basis"] == "raw-selected-channel-values-on-result-grid":
        image += " Intensity measurements use the original channels on the result grid."
    elif provenance["measurement_basis"] == "derived weighted encoded RGB intensity on source grid":
        image += " Intensity measurements use weighted RGB intensity before preprocessing."
    return [
        "## Reading the workflow export",
        "",
        f"`objects.csv` and the label image retain all objects. {membership}",
        "",
        image,
        "",
    ]


def methods_text(result: dict[str, Any], *, workflow_receipt: dict[str, Any] | None = None) -> str:
    provenance = result["provenance"]
    runtime = provenance.get("runtime", {})
    trajectory_summary = None
    if "tracking" in provenance:
        from .research_temporal import metrics_summary, validate_record

        trajectory_summary = metrics_summary(result, validate_record(result))
    lines = [
        "# Executed Loci research methods",
        "",
        f"Result revision: `{result['revision_hash']}`.",
        f"Source identity: `{result['source_sha256']}`.",
        "",
        "These records describe execution. They do not establish biological accuracy.",
        "",
        *(_workflow_guide(provenance, workflow_receipt) if workflow_receipt is not None else []),
        "## Selected data and geometry",
        "",
        "```json",
        canonical_json(
            {"selection": provenance.get("selection"), "geometry": provenance.get("geometry")}
        ),
        "```",
        "",
        "## Executed operations",
        "",
        "```json",
        canonical_json(
            {
                "processing": provenance.get("processing", []),
                "execution_policy": provenance.get("execution_policy"),
                "segmentation": provenance.get("segmentation"),
                "correction": provenance.get("correction"),
                **(
                    {"remeasurement": provenance["remeasurement"]}
                    if "remeasurement" in provenance
                    else {}
                ),
                **(
                    {
                        "microsam_original_prediction": provenance["microsam"],
                        "series": provenance["series"],
                        "box_xyxy": provenance["box_xyxy"],
                    }
                    if "microsam" in provenance
                    else {}
                ),
                "recipe": provenance.get("recipe"),
                "measurement_basis": provenance.get("measurement_basis"),
                "stain_separation": provenance.get("stain_separation"),
                "tissue_mask": provenance.get("tissue_mask"),
                "tissue_mask_status": provenance.get("tissue_mask_status"),
                "tissue_model": provenance.get("tissue_model"),
                **(
                    {"tapenade": provenance["tapenade"], "series": provenance["series"]}
                    if "tapenade" in provenance
                    else {}
                ),
                **(
                    {"plantseg": provenance["plantseg"], "series": provenance["series"]}
                    if "plantseg" in provenance
                    else {}
                ),
                **(
                    {
                        "care_planaria": provenance["care_planaria"],
                        "series": provenance["series"],
                        "planaria_nuclear_confirmed": provenance["planaria_nuclear_confirmed"],
                        "intensity_layers": provenance["intensity_layers"],
                    }
                    if "care_planaria" in provenance
                    else {}
                ),
                **(
                    {
                        key: provenance[key]
                        for key in (
                            "embryo_boundary",
                            "series",
                            "embryo_membrane_confirmed",
                            "intensity_layers",
                        )
                    }
                    if "embryo_boundary" in provenance
                    else {}
                ),
                "host_runtime": provenance.get("host_runtime"),
                **(
                    {
                        key: provenance[key]
                        for key in ("specialist", "series", "measurement_basis", "intensity_layers")
                    }
                    if result.get("kind", "").startswith("specialist-")
                    else {}
                ),
                "references": provenance.get("references"),
                "model": provenance.get("model"),
                "model_preview": provenance.get("model_preview"),
                "channel_mapping": provenance.get("channel_mapping"),
                "channel_metadata": provenance.get("channel_metadata"),
                "source_derivation": provenance.get("source_derivation"),
                "external_labels": provenance.get("external_labels"),
                "puncta": provenance.get("puncta"),
                "puncta_peak_status": provenance.get("puncta_peak_status"),
                "association": provenance.get("association"),
                "association_inputs": provenance.get("association_inputs"),
                "compartment_measurement": provenance.get("compartment_measurement"),
                "perinuclear": provenance.get("perinuclear"),
                "spatial": provenance.get("spatial"),
                "morphometrics": provenance.get("morphometrics"),
                "morphometrics_request": provenance.get("accepted_request")
                if "morphometrics" in provenance
                else None,
                "spatial_request": provenance.get("accepted_request")
                if "spatial" in provenance
                else None,
                "object_analysis": provenance.get("object_analysis"),
                "nucleus_analysis": provenance.get("nucleus_analysis"),
                "parent_result": provenance.get("parent_result"),
                "colocalisation": provenance.get("colocalisation"),
                "transform": provenance.get("transform"),
                "output_grid": provenance.get("output_grid"),
                "interpolation": provenance.get("interpolation"),
                "registration_quality": provenance.get("quality"),
                "registration_preview": provenance.get("registration_preview"),
                "source_scale": provenance.get("source_scale"),
                "annotations": provenance.get("annotations", []),
                "tracking_settings": provenance.get("tracking_settings"),
                "temporal_inputs": provenance.get("temporal_inputs"),
                "trajectory_units": provenance.get("trajectory_units"),
                "trajectory_metrics": trajectory_summary,
                "track_correction": provenance.get("track_correction"),
            }
        ),
        "```",
        "",
        "## Software and citations",
        "",
        "```json",
        canonical_json(runtime),
        "```",
        "",
    ]
    if result.get("kind") == "specialist-histology-2d":
        lines.extend(
            [
                "## Nuclear candidates on declared H&E",
                "",
                "The RGB field retains all three original uint8 samples in YXS order. "
                "Opaque alpha, if present, was checked and omitted. "
                "The uint32 YX mask uses zero for background. Each distinct positive ID "
                "identifies one candidate within this run, including partial objects at the edge. "
                "Measurements describe geometry only. No cell type or diagnosis is assigned.",
                "",
            ]
        )
    elif result.get("kind", "").startswith("specialist-"):
        receipt = provenance["specialist"]
        lines.extend(["## " + receipt["model"]["name"], "", receipt["model"]["processing"], ""])
        if "declared_specimen" in receipt:
            lines.extend(
                [f"The selected input was declared as `{receipt['declared_specimen']}`.", ""]
            )
        for name, layer in provenance["intensity_layers"].items():
            lines.append(f"- `{name}.ome.tif` — {layer['role']} ({layer['unit']})")
        if "labels" in result["arrays"]:
            lines.append(
                "- `labels.ome.tif` — candidate objects. Positive IDs are local to this field."
            )
        lines.append("")
    if "microsam" in provenance:
        lines.extend(
            [
                "## Original µSAM box prediction",
                "",
                "The box records inclusive XYXY pixel centres on the native plane. "
                "The decoder score is the model's own estimate for that original mask.",
                "",
            ]
        )
        if "labels" in result["arrays"]:
            labels_sha = result["arrays"]["labels"]["sha256"]
            lines.extend([f"The label array for this revision has SHA-256 `{labels_sha}`.", ""])
        if provenance.get("correction"):
            lines.extend(
                [
                    "The correction produced a new label revision. Its measurements use the edited "
                    "mask. The prediction digest, foreground count and score refer to the original "
                    "model output.",
                    "",
                ]
            )
    if "care_planaria" in provenance:
        lines.extend(
            [
                "## CARE Planaria intensity layers",
                "",
                "`image` is the predicted Laplace location and `scale` is its predicted scale. "
                "Both use dimensionless normalized model intensity. The scale does not define "
                "a calibrated uncertainty interval.",
                "`raw` retains the detector values from the exact registered crop. "
                "The original acquisition remains the source for quantitative intensity analysis.",
                "",
            ]
        )
    if "plantseg" in provenance:
        lines.extend(
            [
                "## PlantSeg measurement scope",
                "",
                "Volumes and intensity measurements cover only voxels inside the analysis crop.",
                "Rows with `touches_crop_border` set may represent truncated cells.",
                "",
            ]
        )
    if runtime.get("scipy"):
        lines.append(
            "- SciPy operation reference: https://docs.scipy.org/doc/scipy/reference/ndimage.html"
        )
    if runtime.get("scikit_image"):
        lines.append(
            "- scikit-image segmentation reference: https://scikit-image.org/docs/stable/api/skimage.segmentation.html"
        )
    citations = provenance.get("model", {}).get("citations", [])
    if citations:
        lines.extend(
            ["", "Declared model citations:", "", "```json", canonical_json(citations), "```"]
        )
    return "\n".join(lines) + "\n"


def _verify_references(project: ResearchProject, result: dict[str, Any]) -> None:
    from .research_vendor import verify_result_derivation

    provenance = result["provenance"]
    from .research_result_extensions import validate_project as validate_extension

    validate_extension(project, result)
    if "morphometrics" in provenance:
        from .research_morphometrics import project_parents, validate_source

        project_parents(project, result)
        validate_source(result, project.source(result["source_id"]))
    if "perinuclear" in provenance:
        from .research_perinuclear import validate_parent, validate_source

        validate_parent(result, project.result(provenance["parent_result"]["result_id"]))
        validate_source(result, project.source(result["source_id"]))
    verify_result_derivation(project.source(result["source_id"]), provenance)
    for reference in provenance.get("references", {}).values():
        source = project.source(reference["source_id"], verify=True)
        if source["sha256"] != reference["source_sha256"]:
            raise ValueError("An exported reference source changed")
    result_bindings = list(provenance.get("temporal_inputs", []))
    result_bindings.extend(provenance.get("association_inputs", {}).values())
    result_bindings.extend(
        provenance.get("compartment_measurement", {}).get("label_inputs", {}).values()
    )
    result_bindings.extend(
        provenance[key]
        for key in ("parent_result", "reference_result", "fixed_result", "moving_result")
        if key in provenance
    )
    result_bindings.extend(result["provenance"].get("spatial", {}).get("inputs", {}).values())
    for binding in result_bindings:
        if binding.get("missing_reason"):
            continue
        frame = project.result(binding["result_id"])
        if frame["revision_hash"] != binding["revision_hash"]:
            raise ValueError("An exported scientific result reference changed")
        project.source(frame["source_id"], verify=True)
        for descriptor in frame["arrays"].values():
            project.verify_array(descriptor)


def _export_extended_records(
    project: ResearchProject, result: dict[str, Any], stage: Path
) -> dict[str, Any]:
    from .research_annotations import roi_from_geojson, roi_from_imagej, roi_to_imagej

    provenance = result["provenance"]
    summary: dict[str, Any] = {"imagej_roi_files": [], "geojson_only_annotations": []}
    summary["quantification_files"] = []
    for key in ("annotation_evaluation", "annotation_reference", "controlled_method"):
        if key in provenance:
            filename = key.replace("_", "-") + ".json"
            (stage / filename).write_text(canonical_json(provenance[key]) + "\n", encoding="utf-8")
            summary["quantification_files"].append(filename)
    if "morphometrics" in provenance:
        filename = "morphometrics.json"
        (stage / filename).write_text(
            canonical_json(provenance["morphometrics"]) + "\n", encoding="utf-8"
        )
        summary["quantification_files"].append(filename)
    if "spatial" in provenance:
        filename = "spatial-distance-bands.json"
        (stage / filename).write_text(
            canonical_json(provenance["spatial"]) + "\n", encoding="utf-8"
        )
        summary["quantification_files"].append(filename)
    if "perinuclear" in provenance:
        filename = "perinuclear-summary.json"
        (stage / filename).write_text(
            canonical_json(provenance["perinuclear"]) + "\n", encoding="utf-8"
        )
        summary["quantification_files"].append(filename)
    for key, filename, rows in (
        (
            "puncta",
            "puncta-peaks.csv",
            provenance["measurements"]
            if result["kind"] == "puncta-centers-3d"
            else provenance.get("peaks", []),
        ),
        (
            "association",
            "nucleus-cell-associations.csv",
            provenance.get("association", {}).get("rows", []),
        ),
        ("colocalisation", "colocalisation.csv", [provenance.get("colocalisation", {})]),
    ):
        if key in provenance:
            (stage / filename).write_text(
                measurements_csv(flat_measurements(rows)), encoding="utf-8"
            )
            summary["quantification_files"].append(filename)
    features, measurements = [], []
    for annotation in provenance.get("annotations", []):
        roi = roi_from_geojson(annotation["geojson"])
        parent = project.result(annotation["parent_result_id"])
        if (
            parent["revision_hash"] != roi.result_sha256
            or parent["source_sha256"] != roi.source_sha256
            or result["source_sha256"] != roi.source_sha256
            or canonical_json(roi.geometry.to_dict()) != canonical_json(provenance["geometry"])
            or annotation["id"] != roi.annotation_id
        ):
            raise ValueError("An exported ROI lost its source, parent, or geometry binding")
        features.append(annotation["geojson"])
        for channel, row in annotation["measurements"].items():
            measurements.append({"annotation_id": roi.annotation_id, "channel": channel, **row})
        if (
            roi.plane == "XY"
            and roi.slab_start == roi.plane_index
            and roi.slab_stop_exclusive == roi.plane_index + 1
        ):
            encoded = roi_to_imagej(roi)
            restored = roi_from_imagej(encoded)
            if restored != roi:
                raise ValueError("Exported ImageJ ROI failed its coordinate round trip")
            filename = "annotation-" + roi.annotation_id + ".roi"
            (stage / filename).write_bytes(encoded)
            summary["imagej_roi_files"].append(filename)
        else:
            summary["geojson_only_annotations"].append(
                {"id": roi.annotation_id, "reason": "ImageJ ROI supports a single XY plane"}
            )
    if features:
        (stage / "annotations.geojson").write_text(
            canonical_json({"type": "FeatureCollection", "features": features}) + "\n",
            encoding="utf-8",
        )
        (stage / "roi-measurements.csv").write_text(
            measurements_csv(flat_measurements(measurements)), encoding="utf-8"
        )
    if "tracking" in provenance:
        from .research_data_tables import trajectory_csv_rows
        from .research_temporal import validate_record

        metrics = validate_record(result)
        (stage / "tracking.json").write_text(
            canonical_json(
                {
                    "schema": "loci.tracking-export/v1",
                    "result_id": result["id"],
                    "revision_hash": result["revision_hash"],
                    "tracking": provenance["tracking"],
                    "trajectory_metrics": metrics,
                    "inputs": provenance["temporal_inputs"],
                    "units": provenance["trajectory_units"],
                    "settings": provenance["tracking_settings"],
                }
            )
            + "\n",
            encoding="utf-8",
        )
        trajectory_rows = [
            {
                "track_index": index + 1,
                **point,
                **{name + "_unit": unit for name, unit in provenance["trajectory_units"].items()},
            }
            for index, track in enumerate(provenance["tracking"]["trajectories"])
            for point in track
        ]
        (stage / "trajectories.csv").write_text(
            measurements_csv(flat_measurements(trajectory_rows)), encoding="utf-8"
        )
        files = []
        for table, filename in (
            ("tracks", "track-summaries.csv"),
            ("intervals", "track-intervals.csv"),
        ):
            (stage / filename).write_text(
                measurements_csv(trajectory_csv_rows(metrics, table)), encoding="utf-8"
            )
            files.append(filename)
        summary["trajectory_metrics_files"] = files
        summary["tracking_file"] = "tracking.json"
    return summary


def export_research_result(
    project: ResearchProject,
    result_id: str,
    revision_hash: str,
    destination: str | Path,
    *,
    allow_delegated_agent_review: bool = False,
) -> dict[str, Any]:
    """Publish one absent directory, only after exact review and full validation."""
    from .research_review import is_human_reviewed

    result = project.result(result_id)
    if result["revision_hash"] != revision_hash:
        raise ValueError("Export revision is stale; review the selected result again")
    if result.get("schema") == "loci.research-result/v2":
        from .research_large_export import export_large_result

        return export_large_result(
            project,
            result_id,
            revision_hash,
            destination,
            allow_delegated_agent_review=allow_delegated_agent_review,
        )
    review = project.review_state(result_id)
    if review is None or review["disposition"] != "reviewed":
        raise ValueError("Review this exact result revision before exporting it")
    if not allow_delegated_agent_review and not is_human_reviewed(review):
        raise ValueError(
            "This revision was triaged by an agent; human researcher signoff is required "
            "before standard export"
        )
    return _export_result_files(project, result, review, destination, working=None)


def export_working_layers(
    project: ResearchProject,
    result_id: str,
    revision_hash: str,
    destination: str | Path,
) -> dict[str, Any]:
    """Copy one exact native prediction and its input without recording a review."""
    # Check eligibility and the export budget before decoding. The common writer
    # validates every loaded array against the producer's numerical contract.
    result = project.result(result_id, verify_scientific_arrays=False)
    if result["revision_hash"] != revision_hash:
        raise ValueError("Working layer revision is stale. Reopen the selected result.")
    layers = result["provenance"].get("intensity_layers")
    if (
        result["schema"] != "loci.research-result/v1"
        or result["kind"] not in _WORKING_LAYER_KINDS
        or not isinstance(layers, dict)
        or layers.keys() != result["arrays"].keys()
        or "labels" in layers
        or len(layers.keys() & {"raw", "rgb"}) != 1
        or len(layers) < 2
    ):
        raise ValueError("Working layers require a continuous prediction and its original input")
    history = project._bound_review_history(result_id, revision_hash)
    review = history[-1] if history else None
    if review is not None and review["disposition"] == "excluded":
        raise ValueError("Cannot save working layers from an excluded result")
    working = {
        "purpose": "provisional-working-layers",
        "review_status": review["disposition"] if review else "unreviewed",
        "review_actor": review["actor"] if review else None,
    }
    return _export_result_files(project, result, review, destination, working=working)


def _stage_reviewed_files(
    project: ResearchProject, result: dict[str, Any], review: dict[str, Any], stage: Path
) -> dict[str, Any]:
    """Only a reviewed bundle carries NPY artifacts, tables and workflow receipts."""
    from .research_review import is_agent_reviewed

    extended_records = _export_extended_records(project, result, stage)
    artifact_files = {}
    for name, descriptor in result["arrays"].items():
        original = project._artifact_file_path(descriptor["sha256"] + ".npy")
        target_array = stage / (name + ".npy")
        shutil.copyfile(original, target_array, follow_symlinks=False)
        digest, size = _sha256_file_stable(target_array, reject_symlink=True)
        if digest != descriptor["sha256"] or size != descriptor["bytes"]:
            raise ValueError("A derived array changed during export")
        artifact_files[name] = {"file": target_array.name, "sha256": digest, "size_bytes": size}
    rows = result["provenance"].get("measurements", [])
    (stage / "objects.csv").write_text(measurements_csv(flat_measurements(rows)), encoding="utf-8")
    workflow_receipt = None
    if "workflow" in result["provenance"]:
        from .research_workflow import workflow_export_data

        workflow_receipt, selected_rows = workflow_export_data(result)
        (stage / "workflow.json").write_text(
            canonical_json(workflow_receipt) + "\n", encoding="utf-8"
        )
        (stage / "selected_measurements.csv").write_text(
            measurements_csv(flat_measurements(selected_rows)), encoding="utf-8"
        )
    (stage / "methods.md").write_text(
        methods_text(result, workflow_receipt=workflow_receipt), encoding="utf-8"
    )
    return {
        "schema": "loci.research-export/v1",
        **({"review_approval": "delegated-agent-triage"} if is_agent_reviewed(review) else {}),
        "raw_source_included": False,
        "artifact_files": artifact_files,
        "annotation_and_temporal_exports": extended_records,
    }


def _export_result_files(
    project: ResearchProject,
    result: dict[str, Any],
    review: dict[str, Any] | None,
    destination: str | Path,
    *,
    working: dict[str, Any] | None,
) -> dict[str, Any]:
    from .research_review import history_document

    result_id = result["id"]
    revision_hash = result["revision_hash"]
    source = project.source(result["source_id"], verify=True)
    _verify_references(project, result)
    target = Path(destination)
    if not target.is_absolute() or target.is_symlink() or target.exists():
        raise ValueError(
            "Export needs an absent absolute destination; existing work is never overwritten"
        )
    parent = target.parent.resolve(strict=True)
    parent_stat = parent.stat()
    target = parent / sanitize_basename(target.name, fallback="loci-result")
    if target.exists() or target.is_symlink():
        raise ValueError("The export destination already exists")
    if target == project.root or project.root.is_relative_to(target):
        raise ValueError("An export cannot replace its source study")
    if working is not None and target.is_relative_to(project.root):
        raise ValueError("Save working layers outside the source study")
    if sum(descriptor["bytes"] for descriptor in result["arrays"].values()) > 512 * 1024**2:
        raise ValueError("Result export exceeds the 512 MiB decoded artifact budget")
    arrays = {name: project.load_array(descriptor) for name, descriptor in result["arrays"].items()}
    from .research_result_extensions import validate_arrays as validate_extension_arrays

    validate_extension_arrays(result, arrays)
    if "morphometrics" in result["provenance"]:
        from .research_morphometrics import validate_arrays

        validate_arrays(result, arrays)
    if "tissue_model" in result["provenance"]:
        from .research_tissue_models import validate_arrays

        validate_arrays(
            result,
            arrays,
            parent=project.result(result["parent_id"]) if result["parent_id"] else None,
            check=lambda: None,
        )
    if "perinuclear" in result["provenance"]:
        from .research_perinuclear import validate_arrays

        validate_arrays(
            result,
            arrays,
            parent=project.result(result["provenance"]["parent_result"]["result_id"]),
        )
    if "spatial" in result["provenance"]:
        from .research_spatial import validate_arrays, validate_parents

        validate_parents(
            result,
            {
                b["result_id"]: project.result(b["result_id"])
                for b in result["provenance"]["spatial"]["inputs"].values()
            },
        )
        validate_arrays(result, arrays)
    histology = result["kind"] == "specialist-histology-2d"
    image = arrays.get("rgb" if histology else "image")
    labels = arrays.get("labels")
    provenance = result["provenance"]
    intensity_layers = (
        provenance["intensity_layers"]
        if "care_planaria" in provenance
        or "embryo_boundary" in provenance
        or result["kind"].startswith("specialist-")
        else {}
    )
    geometry = geometry_from_dict(provenance["geometry"])
    if working is not None and image is None:
        # The first prediction need not be named "image".
        image = next(array for name, array in arrays.items() if name not in {"raw", "rgb"})
    if image is None or image.ndim != len(geometry.axes) + int(histology):
        raise ValueError("Exported image and geometry disagree")
    spatial_shape = image.shape[:-1] if histology else image.shape
    if labels is not None and (labels.shape != spatial_shape or labels.dtype.kind not in "ui"):
        raise ValueError("Exported labels must be integers on the exact image grid")
    stage = Path(tempfile.mkdtemp(prefix=".loci-export-", dir=parent))
    stage_stat = stage.lstat()
    try:
        if working is None:
            if review is None:
                raise ValueError("A reviewed export requires a review receipt")
            package = _stage_reviewed_files(project, result, review, stage)
        else:
            package = {
                "schema": "loci.working-layers/v1",
                **working,
                "source_file_included": False,
                "layer_files": {name: name + ".ome.tif" for name in intensity_layers},
            }
            status = "This revision is unreviewed."
            if review is not None:
                actor = "an agent" if review["actor"] == "agent" else "a human"
                status = (
                    f"The saved review status is {review['disposition']}. "
                    f"The review record identifies the actor as {actor}."
                )
            (stage / "methods.md").write_text(
                "# Provisional working layers\n\n"
                f"{status} Saving this copy records no review or approval.\n\n"
                "The OME-TIFFs preserve the original input region and each model prediction "
                "without display scaling. Treat predictions as model estimates. "
                "See `result.json` for the layer units and `manifest.json` for file hashes.\n\n"
                + methods_text(result),
                encoding="utf-8",
            )
        if working is None and geometry.frame in {"LPS", "RAS"} and image.ndim == 3:
            from .medical_image import export_medical

            export_medical(stage / "image.nii.gz", image, geometry)
            if labels is not None:
                export_medical(stage / "labels.nii.gz", labels, geometry, labels=True)
        else:
            spacing = geometry.spacing
            unit = {"um": "µm", "mm": "mm", "nm": "nm", "m": "m"}.get(geometry.unit)
            metadata: dict[str, Any] = {"axes": geometry.axes}
            if unit:
                for axis, step in zip(geometry.axes, spacing, strict=True):
                    metadata[f"PhysicalSize{axis}"] = step
                    metadata[f"PhysicalSize{axis}Unit"] = unit
            for name, array in arrays.items():
                rgb = name == "rgb" and (histology or result["kind"] == "specialist-maps-2d")
                if (
                    not rgb
                    and name not in {"image", "labels", "probabilities"}
                    and name not in intensity_layers
                    and not ("tissue_model" in result["provenance"] and name == "class_labels")
                    and not (
                        "perinuclear" in result["provenance"]
                        and name in {"ring_labels", "ring_ambiguous"}
                    )
                ):
                    continue
                array_metadata = dict(metadata)
                if rgb:
                    array_metadata.update(axes="YXS", Name="Original RGB samples")
                elif histology:
                    array_metadata["Name"] = "Candidate nuclei"
                elif name == "labels" and "specialist" in provenance:
                    array_metadata["Name"] = "Candidate objects"
                if name in intensity_layers:
                    layer = intensity_layers[name]
                    array_metadata["Name"] = layer["role"]
                    array_metadata["Description"] = canonical_json(
                        {
                            "field": name,
                            **layer,
                            **(working or {}),
                            "source_id": result["source_id"],
                            "source_sha256": result["source_sha256"],
                            "result_id": result_id,
                            "revision_hash": revision_hash,
                            "series": provenance["series"],
                            "selection": provenance["selection"],
                            "geometry": provenance["geometry"],
                        }
                    )
                if name == "probabilities" and working is None:
                    if array.ndim != image.ndim + 1 or array.shape[1:] != image.shape:
                        raise ValueError("Probability channels must share the exact image grid")
                    array_metadata["axes"] = "C" + geometry.axes
                file = stage / (name + ".ome.tif")
                tifffile.imwrite(
                    file,
                    array,
                    ome=True,
                    metadata=array_metadata,
                    photometric="rgb" if rgb else "minisblack",
                    compression="deflate",
                    bigtiff=array.nbytes > 2**32 - 2**25,
                )
                roundtrip = tifffile.imread(file)
                # OME readers drop a singleton C from CYX. Restore only
                # that declared axis before verifying the original tensor.
                if (
                    working is None
                    and name == "probabilities"
                    and array.shape[0] == 1
                    and roundtrip.shape == array.shape[1:]
                ):
                    from xml.etree import ElementTree

                    with tifffile.TiffFile(file) as reopened:
                        pixels = ElementTree.fromstring(reopened.ome_metadata).find(
                            "./{*}Image/{*}Pixels"
                        )
                        if (
                            reopened.series[0].axes != geometry.axes
                            or pixels is None
                            or pixels.get("SizeC") != "1"
                        ):
                            raise ValueError("Exported probability channel dimension changed")
                    roundtrip = roundtrip[None, ...]
                if (
                    roundtrip.dtype != array.dtype
                    or roundtrip.shape != array.shape
                    or not np.array_equal(roundtrip, array)
                ):
                    raise ValueError("Exported TIFF failed exact numerical round-trip verification")
        if review is not None:
            (stage / "review-history.json").write_text(
                canonical_json(history_document(project, review)) + "\n",
                encoding="utf-8",
            )
        receipt = {
            **package,
            "result": result,
            "review": review,
            "source": export_source_record(source),
            "geometry_authority": "result.provenance.geometry voxel-center XYZ-to-world affine",
            **({"intensity_layers": intensity_layers} if intensity_layers else {}),
        }
        (stage / "result.json").write_text(canonical_json(receipt) + "\n", encoding="utf-8")
        (stage / "loci-export.json").write_text(
            canonical_json(
                {
                    "schema": "loci.working-layers-marker/v1"
                    if working
                    else "loci.export-marker/v1",
                    **(working or {}),
                    "bundle_kind": "loci-export",
                    "result_id": result_id,
                    "revision_hash": revision_hash,
                }
            )
            + "\n",
            encoding="utf-8",
        )
        files = []
        for entry in sorted(stage.iterdir()):
            if not entry.is_file() or entry.is_symlink():
                raise ValueError("Export staging contains an unexpected artifact")
            # Windows rejects fsync on a read-only CRT descriptor.
            with entry.open("rb+") as stream:
                os.fsync(stream.fileno())
            digest, size = _sha256_file_stable(entry, reject_symlink=True)
            files.append({"name": entry.name, "sha256": digest, "size_bytes": size})
        manifest = {
            "schema": "loci.working-layers-manifest/v1" if working else "loci.export-manifest/v1",
            **(working or {}),
            "result_id": result_id,
            "revision_hash": revision_hash,
            "files": files,
        }
        encoded = canonical_json(manifest).encode()
        with (stage / "manifest.json").open("xb") as stream:
            stream.write(encoded)
            stream.flush()
            os.fsync(stream.fileno())
        _fsync_directory(stage)
        manifest_sha256 = hashlib.sha256(encoded).hexdigest()
        # Recheck the inputs and the staged working files before publication.
        project.source(result["source_id"], verify=True)
        _verify_references(project, result)
        if working is not None:
            expected = {item["name"]: (item["sha256"], item["size_bytes"]) for item in files}
            allowed = {
                "methods.md",
                "result.json",
                "loci-export.json",
                *package["layer_files"].values(),
            }
            if review is not None:
                allowed.add("review-history.json")
            if expected.keys() != allowed:
                raise ValueError("Working layer files differ from the declared layers")
            expected["manifest.json"] = (manifest_sha256, len(encoded))
            if {entry.name for entry in stage.iterdir()} != expected.keys() or any(
                _sha256_file_stable(stage / name, reject_symlink=True) != identity
                for name, identity in expected.items()
            ):
                raise ValueError("Working layer files changed during export")
        # An absent review cannot itself bind the selected revision. Reserve the
        # study writer through publication and check both identities together.
        with project.connection() if working is not None else nullcontext() as guard:
            if guard is not None:
                guard.execute("BEGIN IMMEDIATE")
                current_result = project._read_result_envelope(guard, result_id)
                if current_result["revision_hash"] != revision_hash:
                    raise ValueError("Working layer revision changed during export")
                if project.source(result["source_id"]) != source:
                    raise ValueError("Working layer source changed during export")
            if project.review_state(result_id) != review:
                raise ValueError("Review changed while export was being prepared")
            current = parent.stat()
            if not os.path.samestat(current, parent_stat) or not os.path.samestat(
                stage.lstat(), stage_stat
            ):
                raise ValueError("Export directory changed during publication")
            _rename_noreplace(stage, target)
        _fsync_directory(parent)
        return {
            "export_name": target.name,
            "manifest_sha256": manifest_sha256,
            "files": files,
            "result_id": result_id,
            "revision_hash": revision_hash,
        }
    finally:
        if (
            stage.exists()
            and not stage.is_symlink()
            and os.path.samestat(stage.lstat(), stage_stat)
        ):
            shutil.rmtree(stage)
