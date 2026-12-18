"""Atomic, reviewed research-result interchange with source-grid provenance."""

from __future__ import annotations

import hashlib
import os
import shutil
import tempfile
from pathlib import Path
from typing import Any

import numpy as np
import tifffile

from .export import _fsync_directory, _rename_noreplace, sanitize_basename
from .research_project import ResearchProject, canonical_json
from .study_analysis import measurements_csv
from .workbench import geometry_from_dict
from .working_result import _sha256_file_stable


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


def methods_text(result: dict[str, Any]) -> str:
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
        ("puncta", "puncta-peaks.csv", provenance.get("peaks", [])),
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
) -> dict[str, Any]:
    """Publish one absent directory, only after exact review and full validation."""
    result = project.result(result_id)
    if result["revision_hash"] != revision_hash:
        raise ValueError("Export revision is stale; review the selected result again")
    if result.get("schema") == "loci.research-result/v2":
        from .research_large_export import export_large_result

        return export_large_result(project, result_id, revision_hash, destination)
    review = project.review_state(result_id)
    if review is None or review["disposition"] != "reviewed":
        raise ValueError("Review this exact result revision before exporting it")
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
    image = arrays.get("image")
    labels = arrays.get("labels")
    provenance = result["provenance"]
    intensity_layers = (
        provenance["intensity_layers"]
        if "care_planaria" in provenance or "embryo_boundary" in provenance
        else {}
    )
    geometry = geometry_from_dict(provenance["geometry"])
    if image is None or image.ndim != len(geometry.axes):
        raise ValueError("Exported image and geometry disagree")
    if labels is not None and (labels.shape != image.shape or labels.dtype.kind not in "ui"):
        raise ValueError("Exported labels must be integers on the exact image grid")
    stage = Path(tempfile.mkdtemp(prefix=".loci-export-", dir=parent))
    try:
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
        if geometry.frame in {"LPS", "RAS"} and image.ndim == 3:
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
                if (
                    name not in {"image", "labels", "probabilities"}
                    and name not in intensity_layers
                    and not ("tissue_model" in result["provenance"] and name == "class_labels")
                    and not (
                        "perinuclear" in result["provenance"]
                        and name in {"ring_labels", "ring_ambiguous"}
                    )
                ):
                    continue
                array_metadata = dict(metadata)
                if name in intensity_layers:
                    layer = intensity_layers[name]
                    array_metadata["Name"] = layer["role"]
                    array_metadata["Description"] = canonical_json(
                        {
                            "field": name,
                            **layer,
                            "source_id": result["source_id"],
                            "source_sha256": result["source_sha256"],
                            "result_id": result_id,
                            "revision_hash": revision_hash,
                            "series": provenance["series"],
                            "selection": provenance["selection"],
                            "geometry": provenance["geometry"],
                        }
                    )
                if name == "probabilities":
                    if array.ndim != image.ndim + 1 or array.shape[1:] != image.shape:
                        raise ValueError("Probability channels must share the exact image grid")
                    array_metadata["axes"] = "C" + geometry.axes
                file = stage / (name + ".ome.tif")
                tifffile.imwrite(
                    file,
                    array,
                    ome=True,
                    metadata=array_metadata,
                    photometric="minisblack",
                    compression="deflate",
                    bigtiff=array.nbytes > 2**32 - 2**25,
                )
                roundtrip = tifffile.imread(file)
                # OME readers drop a singleton C from CYX. Restore only
                # that declared axis before verifying the original tensor.
                if (
                    name == "probabilities"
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
        rows = result["provenance"].get("measurements", [])
        (stage / "objects.csv").write_text(
            measurements_csv(flat_measurements(rows)), encoding="utf-8"
        )
        if "workflow" in result["provenance"]:
            from .research_workflow import workflow_export_data

            workflow_receipt, selected_rows = workflow_export_data(result)
            (stage / "workflow.json").write_text(
                canonical_json(workflow_receipt) + "\n", encoding="utf-8"
            )
            (stage / "selected_measurements.csv").write_text(
                measurements_csv(flat_measurements(selected_rows)), encoding="utf-8"
            )
        (stage / "methods.md").write_text(methods_text(result), encoding="utf-8")
        from .research_review import history_document

        (stage / "review-history.json").write_text(
            canonical_json(history_document(project, review)) + "\n",
            encoding="utf-8",
        )
        receipt = {
            "schema": "loci.research-export/v1",
            "result": result,
            "review": review,
            "source": export_source_record(source),
            "geometry_authority": "result.provenance.geometry voxel-center XYZ-to-world affine",
            "raw_source_included": False,
            "artifact_files": artifact_files,
            **({"intensity_layers": intensity_layers} if intensity_layers else {}),
            "annotation_and_temporal_exports": extended_records,
        }
        (stage / "result.json").write_text(canonical_json(receipt) + "\n", encoding="utf-8")
        (stage / "loci-export.json").write_text(
            canonical_json(
                {
                    "schema": "loci.export-marker/v1",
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
            "schema": "loci.export-manifest/v1",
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
        # The selected source and review are rechecked at publication, so a
        # correction or exclusion during a long export cannot publish stale work.
        project.source(result["source_id"], verify=True)
        _verify_references(project, result)
        if project.review_state(result_id) != review:
            raise ValueError("Review changed while export was being prepared")
        current = parent.stat()
        if (current.st_dev, current.st_ino) != (parent_stat.st_dev, parent_stat.st_ino):
            raise ValueError("Export directory changed during publication")
        _rename_noreplace(stage, target)
        _fsync_directory(parent)
        return {
            "export_name": target.name,
            "manifest_sha256": hashlib.sha256(encoded).hexdigest(),
            "files": files,
            "result_id": result_id,
            "revision_hash": revision_hash,
        }
    finally:
        if stage.exists() and not stage.is_symlink():
            shutil.rmtree(stage)
