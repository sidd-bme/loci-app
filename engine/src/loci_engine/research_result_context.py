"""Read-only, bounded desktop projection of immutable producing-analysis records.

Never project arbitrary provenance: each output field has an explicit persisted
source. This service is intentionally absent from the public operation catalog.
It reads no image arrays, executes no analysis and consults no current controls.
"""

from __future__ import annotations

import hashlib
import math
import re
from dataclasses import asdict
from typing import TYPE_CHECKING, Any

import numpy as np

from .native_image import (
    NativeDimensions,
    NativeImageError,
    NativeLevel,
    PhysicalCalibration,
    native_geometry,
)
from .quantitative import (
    MAX_OBJECTS,
    MAX_WORKING_BYTES,
    Geometry,
    apply_marker_gates,
    exact_keys,
    processing_step_provenance,
    segment_scalar,
    validate_processing_steps,
)
from .research_channels import validate_declarations
from .research_project import ResearchProject, canonical_json, checked_id
from .research_recipe_guide import TRANSMITTED_LIGHT_VERSION, transmitted_light_schema

if TYPE_CHECKING:
    from .workbench import Workbench

MAX_ANCESTRY = 32
MAX_FIELDS = 256
MAX_RESPONSE_BYTES = 64 * 1024
CLI_RECIPE_ROUTE = "native-2d-level0-cpu-components-run-recipe"
_COMPONENTS_SEG_KEYS = frozenset(
    {
        "method",
        "dimensions",
        "threshold",
        "threshold_method",
        "polarity",
        "connectivity",
        "min_size",
        "size_unit",
        "split_height",
        "distance_unit",
        "exclude_border",
        "count",
        "scientific_validation",
    }
)
_REQUIRED_CLI_PROVENANCE = frozenset(
    {
        "geometry",
        "selection",
        "recipe",
        "recipe_sha256",
        "channel_metadata",
        "processing",
        "segmentation",
        "measurements",
        "measurement_basis",
        "runtime",
        "estimated_working_bytes",
    }
)
_ALLOWED_CLI_PROVENANCE = _REQUIRED_CLI_PROVENANCE | {"job_id"}
_FORBIDDEN_CLI_PROVENANCE = (
    "legacy_import",
    "tissue_model",
    "external_labels",
    "stain_separation",
    "compartment_measurement",
    "model",
    "model_preview",
    "cellpose_preview",
    "morphometrics",
    "perinuclear",
    "spatial",
    "correction",
    "tracking",
    "registration",
    "field_assay",
    "puncta",
    "annotation_evaluation",
    "annotation_reference",
    "controlled_method",
)
_SELECTION = ("x", "y", "width", "height", "t", "c", "z", "z_stop", "level", "elapsed_time_s")
_SEGMENTATION = (
    "method",
    "dimensions",
    "threshold",
    "threshold_method",
    "polarity",
    "resolved_polarity",
    "connectivity",
    "min_size",
    "size_unit",
    "split_height",
    "distance_unit",
    "exclude_border",
    "probability_channel",
    "count",
    "confluence_percent",
)
_SETTINGS = (
    "image_mode",
    "polarity",
    "expected_diameter_px",
    "min_area_px",
    "sensitivity",
    "smoothing_px",
    "split_touching",
    "exclude_border",
    "max_edge_px",
    "diameter_px",
    "flow_threshold",
    "cellprob_threshold",
    "min_size_px",
    "max_size_fraction",
    "niter",
    "batch_size",
    "resample",
    "augment",
    "tile_overlap",
    "normalize",
    "percentile_low",
    "percentile_high",
    "tile_norm_blocksize",
    "sharpen_radius",
    "smooth_radius",
    "invert",
    "device",
)
_PROCESSING = (
    "id",
    "dtype",
    "eps",
    "resolved_mean",
    "resolved_std",
    "scope",
    "tile_count",
    "record_limit",
    "op",
    "sigma",
    "sigma_voxels",
    "radius",
    "value",
    "clip_negative",
    "unit",
    "boundary",
    "scale",
    "mean",
    "std",
    "min",
    "max",
    "percentiles",
    "axes",
    "mode",
)
_RUNTIME = (
    "engine",
    "numpy",
    "scipy",
    "scikit_image",
    "backend",
    "requested_device",
    "resolved_device",
    "fallback_reason",
    "onnx_version",
    "onnxruntime_version",
    "requested_providers",
    "session_providers",
    "execution_mode",
    "intra_op_threads",
    "inter_op_threads",
    "graph_optimization",
    "python_version",
    "torch_version",
    "cuda_runtime",
    "cudnn_version",
    "cellpose_version",
    "model_sha256",
    "metadata_sha256",
    "package_sha256",
)
_KIND_LABELS = {
    "plantseg-cells-3d": "PlantSeg cells",
    "embryo-boundary-probability-3d": "Mouse embryo cell-boundary probability",
    "care-planaria-restoration-3d": "CARE Planaria restoration",
    "microsam-box-2d": "µSAM box mask",
    "instanseg-nuclei-2d": "InstanSeg nuclei",
    "livecell-cells-2d": "LIVECell phase-contrast cells",
    "instanseg-cells-2d": "InstanSeg cells",
    "external-labels": "Imported labels",
    "corrected-labels": "Corrected segmentation",
    "volume-correction": "3D label correction",
    "large-corrected-labels": "Corrected segmentation",
    "large-segmentation": "Threshold segmentation",
    "large-components": "Threshold segmentation",
    "adaptive-segmentation": "Adaptive watershed segmentation",
    "cellpose-segmentation": "Cellpose segmentation",
    "model-segmentation": "Model segmentation",
    "cell-segmentation": "Cell segmentation",
    "processed": "Image processing",
    "declared-stain-analysis": "Declared stain analysis",
    "tissue-region-mask": "Tissue region mask",
    "tissue-model-regions": "Candidate PUMA tissue regions",
    "annotated-result": "Annotated result",
    "puncta": "Puncta detection",
    "puncta-quantification": "Puncta detection",
    "puncta-centers-3d": "3D spot centers",
    "nucleus-cell-association": "Nucleus-cell association",
    "perinuclear-enrichment": "Perinuclear enrichment",
    "spatial-distance-bands": "Tissue distance bands",
    "morphometrics": "Digital morphometrics",
    "annotation-agreement": "Annotation agreement",
    "annotation-reference": "Frozen annotation reference",
    "controlled-method": "Controlled reusable method",
    "field-assay": "Fluorescence field assay",
    "tracking": "Object tracking",
    "temporal-tracking": "Object tracking",
    "registration": "Image registration",
    "registered-derived": "Registered image",
    "resampled-derived": "Resampled image",
    "colocalisation": "Colocalisation measurement",
}


def method_label(result: dict[str, Any]) -> str:
    """Fixed vocabulary only; never embed source names, settings or identifiers."""
    if result.get("kind", "").startswith("specialist-"):
        from .zoo_specialists import profile

        return profile(result["provenance"]["specialist"]["model"]["id"]).name
    if result.get("kind") == "puncta-centers-3d" and "spotiflow_detections" in result.get(
        "provenance", {}
    ):
        from .spotiflow3d import MODELS

        return MODELS[result["provenance"]["puncta"]["model_id"]].name
    if result.get("kind") == "tapenade-nuclei-3d":
        return "Tapenade StarDist3D nuclei"
    if result.get("kind") == "stardist-nuclei-2d":
        return "StarDist 2D nuclei"
    kind = result.get("kind")
    if kind in _KIND_LABELS:
        if kind == "nucleus-cell-association" and "compartment_measurement" in result.get(
            "provenance", {}
        ):
            return "Compartment measurements"
        return _KIND_LABELS[kind]
    provenance = result.get("provenance", {})
    if "compartment_measurement" in provenance:
        return "Compartment measurements"
    if "model_preview" in provenance:
        return "Model segmentation"
    segmentation = provenance.get("segmentation")
    if isinstance(segmentation, dict):
        method = segmentation.get("method")
        return (
            {
                "components": "Threshold segmentation",
                "watershed": "Watershed segmentation",
                "transmitted_light": "Transmitted-light segmentation",
                "trained_cells": "Loci trained cell model",
                "loci-adaptive-watershed": "Adaptive watershed segmentation",
            }.get(method, "Segmentation")
            if isinstance(method, str)
            else "Segmentation"
        )
    return "Segmentation" if kind == "segmentation" else "Analysis result"


def _verified_source(project: ResearchProject, source_id: str) -> dict[str, Any]:
    try:
        return project.source(source_id, verify=True)
    except (OSError, ValueError):
        # File-system failures may contain canonical paths. Fail without disclosing them.
        raise ValueError("Result description source is unavailable or changed") from None


def _value(value: Any) -> Any:
    """A small scalar/vector, with paths and non-finite values never disclosed."""
    if value is None or type(value) in (bool, int):
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError("Persisted result context contains a non-finite value")
        return value
    if isinstance(value, str):
        # Names/versions are untrusted text. Do not turn them into path disclosures.
        if len(value) > 256 or "/" in value or "\\" in value or any(ord(c) < 32 for c in value):
            return None
        return value
    if (
        isinstance(value, list)
        and len(value) <= 32
        and all(item is None or type(item) in (bool, int, float, str) for item in value)
    ):
        values = [_value(item) for item in value]
        return (
            values
            if all(v is not None or old is None for v, old in zip(values, value, strict=True))
            else None
        )
    return None


def _fields(record: Any, keys: tuple[str, ...], path: str, output: list[dict[str, Any]]) -> None:
    if not isinstance(record, dict):
        return
    for key in keys:
        if key in record:
            output.append({"name": key, "value": _value(record[key]), "source": f"{path}.{key}"})
    if len(output) > MAX_FIELDS:
        raise ValueError("Result context exceeds the bounded settings field limit")


def _selection(value: Any) -> dict[str, Any] | None:
    if value is None:
        return None
    if not isinstance(value, dict) or set(value) - set(_SELECTION):
        raise ValueError("Persisted result selection is invalid")
    output = {}
    for key, item in value.items():
        if key == "elapsed_time_s":
            if type(item) not in (int, float) or not math.isfinite(item):
                raise ValueError("Persisted elapsed time is invalid")
        elif type(item) is not int or item < 0:
            raise ValueError("Persisted result selection is invalid")
        elif key in {"width", "height"} and item == 0:
            raise ValueError("Persisted result selection must have positive extent")
        output[key] = item
    if "z_stop" in output and output["z_stop"] <= output.get("z", 0):
        raise ValueError("Persisted Z selection must be a non-empty half-open interval")
    return output


def _processing_fields(records: Any, path: str, output: list[dict[str, Any]]) -> None:
    if not isinstance(records, list):
        return
    if len(records) > 32:
        raise ValueError("Too many producing processing steps")
    for index, record in enumerate(records):
        location = f"{path}[{index}]"
        _fields(record, _PROCESSING, location, output)
        if isinstance(record, dict):
            _fields(
                record.get("kwargs"),
                ("axes", "eps", "mean", "std", "dtype"),
                f"{location}.kwargs",
                output,
            )
            tiles = record.get("recorded_tiles")
            if isinstance(tiles, list):
                if len(tiles) > 16:
                    raise ValueError("Too many recorded model preprocessing tiles")
                for tile_index, tile in enumerate(tiles):
                    tile_location = f"{location}.recorded_tiles[{tile_index}]"
                    _fields(tile, ("tile",), tile_location, output)
                    if isinstance(tile, dict):
                        # One supported recorded tile layer; never recurse arbitrary provenance.
                        operations = tile.get("operations")
                        if not isinstance(operations, list) or len(operations) > 32:
                            raise ValueError("Invalid recorded tile preprocessing operations")
                        for op_index, op in enumerate(operations):
                            _fields(
                                op, _PROCESSING, f"{tile_location}.operations[{op_index}]", output
                            )


def _channels(provenance: dict[str, Any]) -> dict[str, Any]:
    if provenance.get("specialist", {}).get("schema") == "loci.native-histology/v1":
        return {"segmentation": None, "measurement": [], "names": None}
    selection = provenance.get("selection") or {}
    recipe = provenance.get("recipe") or {}
    indices = provenance.get("measurement_channels", recipe.get("measurement_channels"))
    metadata = provenance.get("channel_metadata")
    metadata_path = "provenance.channel_metadata"
    compartment = provenance.get("compartment_measurement")
    if compartment is not None:
        if not isinstance(compartment, dict) or compartment.get("schema_version") != 1:
            raise ValueError("Persisted compartment measurement context is invalid")
        bindings = compartment.get("channels")
        if not isinstance(bindings, list) or not 1 <= len(bindings) <= 32:
            raise ValueError("Persisted compartment measurement channels are invalid")
        if any(not isinstance(item, dict) for item in bindings):
            raise ValueError("Persisted compartment channel binding is invalid")
        indices = [item.get("index") for item in bindings]
        metadata = compartment.get("channel_metadata")
        metadata_path = "provenance.compartment_measurement.channel_metadata"
    if indices is not None and (
        not isinstance(indices, list)
        or len(indices) > 32
        or any(type(i) is not int or i < 0 for i in indices)
        or len(set(indices)) != len(indices)
    ):
        raise ValueError("Persisted measurement channels are invalid")
    names = None
    if isinstance(metadata, dict) and isinstance(metadata.get("channels"), list):
        selected = set(indices or []) | ({selection["c"]} if "c" in selection else set())
        mapping = provenance.get("channel_mapping", [])
        if isinstance(mapping, list) and len(mapping) <= 32:
            selected.update(
                item["source_channel"]
                for item in mapping
                if isinstance(item, dict) and type(item.get("source_channel")) is int
            )
        if len(selected) > 64:
            raise ValueError("Too many context channels")
        if metadata.get("scope") == "selected-channels":
            if len(metadata["channels"]) > 64:
                raise ValueError("Too many context channels")
            by_index: dict[int, tuple[int, dict[str, Any]]] = {}
            for pos, item in enumerate(metadata["channels"]):
                idx = item.get("index") if isinstance(item, dict) else None
                if type(idx) is not int or not 0 <= idx < 256 or idx in by_index:
                    raise ValueError("Persisted selected channel metadata is invalid")
                by_index[idx] = (pos, item)
            names = [
                {
                    "index": index,
                    "name": _value(by_index[index][1].get("name")),
                    "source": f"{metadata_path}.channels[{by_index[index][0]}].name",
                }
                for index in sorted(selected)
                if index in by_index
            ]
        else:
            names = [
                {
                    "index": index,
                    "name": _value(metadata["channels"][index].get("name")),
                    "source": f"{metadata_path}.channels[{index}].name",
                }
                for index in sorted(selected)
                if 0 <= index < len(metadata["channels"])
                and isinstance(metadata["channels"][index], dict)
            ]
        measured = provenance.get("remeasurement", {}).get("channel_metadata")
        if measured is not None and compartment is None:
            # Input-only channels retain their producing declarations after a rename.
            names = [item for item in names if item["index"] not in indices]
            names.extend(
                {
                    "index": item["index"],
                    "name": _value(item["name"]),
                    "source": f"provenance.remeasurement.channel_metadata.channels[{pos}].name",
                }
                for pos, item in enumerate(measured["channels"])
                if item["index"] in indices
            )
            names.sort(key=lambda item: item["index"])
    return {"segmentation": selection.get("c"), "measurement": indices, "names": names}


def _transmitted_light_fields(record, output, *, corrected: bool):
    from .agent_actions import _schema_check

    schema = transmitted_light_schema()
    settings = {key: record[key] for key in schema["required"] if key in record}
    _schema_check(settings, schema, "transmitted-light settings")
    if (
        record.get("algorithm_version") != TRANSMITTED_LIGHT_VERSION
        or type(record.get("count")) is not int
        or not 0 <= record["count"] <= MAX_OBJECTS
    ):
        raise ValueError("Invalid transmitted-light version or object count")
    path = "provenance.segmentation"
    # This exact version token contains a slash. Keep the general path filter intact.
    output.append(
        {
            "name": "algorithm_version",
            "value": TRANSMITTED_LIGHT_VERSION,
            "source": f"{path}.algorithm_version",
        }
    )
    for key in ("add_seeds", "remove_seeds"):
        output.append(
            {
                "name": f"{key}_count",
                "value": len(settings[key]),
                "source": f"{path}.{key}",
            }
        )
    _fields(
        record,
        ("method", "modality", "polarity", "diameter_px", "sensitivity", "exclude_border")
        + (() if corrected else ("count",)),
        path,
        output,
    )


def _safe_recipe(recipe: Any) -> bool:
    """Whitelist the original request grammar; never copy an arbitrary JSON tree."""
    if not isinstance(recipe, dict) or not {
        "steps",
        "segmentation",
        "measurement_channels",
        "gates",
        "working_bytes",
    } <= set(recipe) <= {
        "steps",
        "segmentation",
        "measurement_channels",
        "gates",
        "working_bytes",
        "references",
        "input_transform",
    }:
        return False
    specs = (
        (recipe["steps"], {"op", "sigma", "radius", "value", "clip_negative"}),
        (recipe["gates"], {"name", "channel", "statistic", "threshold", "control"}),
    )
    for records, keys in specs:
        if not isinstance(records, list) or len(records) > 32:
            return False
        for record in records:
            if not isinstance(record, dict) or set(record) - keys:
                return False
            if any(_value(value) != value for value in record.values()):
                return False
    segment = recipe["segmentation"]
    if segment is not None and (
        not isinstance(segment, dict)
        or set(segment)
        - {"method", "threshold", "polarity", "min_size", "split_height", "exclude_border"}
        or any(_value(value) != value for value in segment.values())
    ):
        return False
    if recipe.get("input_transform") not in (None, "rgb_intensity"):
        return False
    return type(recipe["working_bytes"]) is int and isinstance(recipe["measurement_channels"], list)


def _replay(workbench: Workbench, result: dict[str, Any]) -> dict[str, Any]:
    unsupported = {
        "status": "unsupported",
        "operation": None,
        "request": None,
        "reason": "The complete original execution request is unavailable.",
    }
    provenance = result["provenance"]
    if "microsam" in provenance:
        return {
            **unsupported,
            "reason": "Start a new µSAM box prompt on the original source plane.",
        }
    if "embryo_boundary" in provenance:
        return {**unsupported, "reason": "Confirm the acquisition in the mouse embryo model panel."}
    if "care_planaria" in provenance:
        return {
            **unsupported,
            "reason": "Confirm the acquisition in the CARE model panel before starting a new run.",
        }
    if "livecell" in provenance:
        return {
            **unsupported,
            "reason": "Choose the original region in the LIVECell panel for a new run.",
        }
    if "plantseg" in provenance:
        return {**unsupported, "reason": "Start a new PlantSeg CPU run from its model panel."}
    if "tapenade" in provenance:
        return {**unsupported, "reason": "Start a new Tapenade CPU run from its model panel."}
    if "tissue_model" in provenance:
        return {
            "status": "unsupported",
            "operation": None,
            "request": None,
            "reason": "Tissue inference requires a new explicit declared-H&E preview in an "
            "exclusive durable task; retained reads never rerun the model.",
        }
    if result["kind"] == "morphometrics":
        from .research_morphometrics import _software, validate_request
        from .workbench import runtime_record

        if (
            provenance["morphometrics"]["software"] != _software()
            or provenance.get("runtime") != runtime_record()
        ):
            return {**unsupported, "reason": "The exact morphology method/runtime is unavailable."}
        request = provenance["accepted_request"]
        validate_request(workbench, request)
        return {
            "status": "available",
            "operation": "morphometrics_run",
            "request": request,
            "reason": None,
        }
    if result.get("parent_id") or provenance.get("workflow"):
        return {
            **unsupported,
            "reason": "This revision requires its original correction or workflow context.",
        }
    selection = _selection(provenance.get("selection"))
    runtime = provenance.get("runtime")
    if selection is None or not isinstance(runtime, dict) or not runtime:
        return unsupported
    recipe = provenance.get("recipe")
    segment = recipe.get("segmentation") if isinstance(recipe, dict) else None
    recorded = provenance.get("segmentation")
    if any(
        isinstance(item, dict) and item.get("method") == "transmitted_light"
        for item in (segment, recorded)
    ):
        from .agent_actions import check_transmitted_light_request

        if (
            result["kind"] != "segmentation"
            or not isinstance(recorded, dict)
            or recorded.get("algorithm_version") != TRANSMITTED_LIGHT_VERSION
            or not isinstance(recipe, dict)
            or not {"steps", "gates", "working_bytes", "measurement_channels"} <= recipe.keys()
            or set(selection) != {"x", "y", "width", "height", "c", "t", "z", "level"}
            or provenance.get("remote_attachment") is not None
            or provenance.get("processing")
            or provenance.get("references")
        ):
            return unsupported
        check_transmitted_light_request(
            {"source_id": result["source_id"], "selection": selection, "recipe": recipe}
        )
        if any(recorded.get(key) != value for key, value in segment.items()):
            raise ValueError("Transmitted-light settings disagree with the producing recipe")
    elif result["kind"] not in {"segmentation", "processed"} or not _safe_recipe(recipe):
        recipe = None
    if recipe is not None:
        if hashlib.sha256(canonical_json(recipe).encode()).hexdigest() != provenance.get(
            "recipe_sha256"
        ):
            raise ValueError("Persisted producing recipe hash mismatch")
        references = recipe.get("references", {})
        stored = provenance.get("references", {})
        if not isinstance(references, dict) or set(references) - {"flatfield", "darkfield"}:
            return unsupported
        if set(references) != set(stored):
            return unsupported
        for key, binding in references.items():
            if not isinstance(binding, dict) or set(binding) != {"source_id", "selection"}:
                return unsupported
            _selection(binding["selection"])
            reference = _verified_source(workbench.project, binding["source_id"])
            if reference["sha256"] != stored[key].get("source_sha256") or any(
                stored[key].get(field) != binding[field] for field in ("source_id", "selection")
            ):
                raise ValueError("Persisted producing reference identity mismatch")
        return {
            "status": "available",
            "operation": "run_recipe",
            "request": {"source_id": result["source_id"], "selection": selection, "recipe": recipe},
            "reason": None,
        }
    if result["kind"] == "adaptive-segmentation":
        from .profiles import DEFAULT_PROFILE_ID
        from .working_result import _settings_from_record

        accepted = provenance.get("accepted_request")
        keys = {
            "source_id",
            "selection",
            "profile_id",
            "settings",
            "measurement_channels",
            "working_bytes",
        }
        if not isinstance(accepted, dict) or set(accepted) != keys | {"input_mapping"}:
            return unsupported
        if (
            accepted["source_id"] != result["source_id"]
            or accepted["selection"] != selection
            or accepted["settings"] != provenance.get("settings")
            or accepted["measurement_channels"] != provenance.get("measurement_channels")
        ):
            raise ValueError("Persisted adaptive execution binding mismatch")
        settings = accepted["settings"]
        if not isinstance(settings, dict) or set(settings) != set(_SETTINGS[:8]):
            return unsupported
        if (
            any(_value(v) != v for v in settings.values())
            or accepted["profile_id"] != DEFAULT_PROFILE_ID
            or type(accepted["working_bytes"]) is not int
            or not 1024**2 <= accepted["working_bytes"] <= 8 * 1024**3
        ):
            return unsupported
        _settings_from_record(
            {"kind": "SegmentationSettings", "values": settings}, backend_kind="classical"
        )
        return {
            "status": "available",
            "operation": "classical_run",
            "request": {key: accepted[key] for key in sorted(keys)},
            "reason": None,
        }
    return unsupported


def _native_level0(record: Any) -> NativeLevel | None:
    """Parse level-zero native metadata purely from persisted source JSON."""
    if (
        not isinstance(record, dict)
        or not {"index", "dimensions", "calibration"}
        <= set(record)
        <= {"index", "dimensions", "calibration", "origin_xyz"}
        or type(record.get("index")) is not int
        or record["index"] != 0
    ):
        return None
    dims = record.get("dimensions")
    if (
        not isinstance(dims, dict)
        or set(dims) != {"t", "c", "z", "y", "x", "s"}
        or any(type(dims[key]) is not int or dims[key] < 1 for key in dims)
    ):
        return None
    cal_raw = record.get("calibration")
    calibration: PhysicalCalibration | None = None
    if cal_raw is not None:
        if not isinstance(cal_raw, dict) or set(cal_raw) != {"axes", "spacing", "unit"}:
            return None
        axes = cal_raw.get("axes")
        spacing = cal_raw.get("spacing")
        unit = cal_raw.get("unit")
        if (
            axes not in {"YX", "ZYX"}
            or not isinstance(spacing, (list, tuple))
            or len(spacing) != len(axes)
            or any(
                type(value) not in (int, float) or not math.isfinite(value) or value <= 0
                for value in spacing
            )
            or not isinstance(unit, str)
            or not unit
        ):
            return None
        calibration = PhysicalCalibration(
            axes=axes,
            spacing=tuple(float(value) for value in spacing),
            unit=unit,
        )
    origin_raw = record.get("origin_xyz")
    origin_xyz: tuple[float, float, float] | None = None
    if origin_raw is not None:
        if (
            not isinstance(origin_raw, (list, tuple))
            or len(origin_raw) != 3
            or any(
                type(value) not in (int, float) or not math.isfinite(value) for value in origin_raw
            )
        ):
            return None
        origin_xyz = (float(origin_raw[0]), float(origin_raw[1]), float(origin_raw[2]))
    return NativeLevel(
        index=0,
        dimensions=NativeDimensions(**dims),
        calibration=calibration,
        origin_xyz=origin_xyz,
    )


def _matches_processing_record(actual: Any, expected: dict[str, Any]) -> bool:
    if not isinstance(actual, dict) or set(actual) != set(expected):
        return False
    for key, exp_val in expected.items():
        act_val = actual[key]
        if isinstance(exp_val, bool):
            if type(act_val) is not bool or act_val is not exp_val:
                return False
        elif isinstance(exp_val, float):
            if (
                type(act_val) not in (int, float)
                or not math.isfinite(act_val)
                or float(act_val) != exp_val
            ):
                return False
        elif isinstance(exp_val, (list, tuple)):
            if (
                not isinstance(act_val, list)
                or len(act_val) != len(exp_val)
                or any(
                    type(a) not in (int, float) or not math.isfinite(a) or float(a) != float(e)
                    for a, e in zip(act_val, exp_val, strict=True)
                )
            ):
                return False
        elif type(act_val) is not str or act_val != exp_val:
            return False
    return True


def _cli_recipe(
    workbench: Workbench,
    result: dict[str, Any],
    source: dict[str, Any],
    selection: dict[str, Any] | None,
    geometry: dict[str, Any] | None,
    replay: dict[str, Any],
) -> dict[str, Any]:
    """Gate CLI-ready recipe copy to verified 2D level-zero CPU Components runs."""
    from .workbench import geometry_from_dict, runtime_record

    def deny(reason: str) -> dict[str, Any]:
        return {
            "status": "unsupported",
            "route": None,
            "operation": None,
            "recipe_sha256": None,
            "reason": reason,
        }

    if (
        result.get("schema") != "loci.research-result/v1"
        or result.get("parent_id") is not None
        or result.get("kind") != "segmentation"
    ):
        return deny(
            "CLI recipe copy supports only original 2D Threshold segmentation results "
            "without parents or corrections."
        )
    provenance = result["provenance"]
    if provenance.get("workflow"):
        return deny("Workflow-generated results require their saved workflow context.")
    if provenance.get("exploration") is not None:
        return deny("Exploration-adopted results are outside the direct CLI recipe route.")
    if provenance.get("remote_attachment") is not None:
        return deny("Remote-attached results are outside the local CLI recipe route.")
    if provenance.get("source_derivation") is not None or source.get("derivation") is not None:
        return deny("Results on derived or converted sources are outside the CLI recipe route.")
    if any(key in provenance for key in _FORBIDDEN_CLI_PROVENANCE):
        return deny(
            "Only direct run_recipe Threshold segmentation results support CLI recipe copy."
        )
    if (
        replay.get("status") != "available"
        or replay.get("operation") != "run_recipe"
        or not isinstance(replay.get("request"), dict)
    ):
        return deny("This result does not have a verified run_recipe request.")
    recipe = provenance.get("recipe")
    recipe_sha256 = provenance.get("recipe_sha256")
    if (
        not isinstance(recipe, dict)
        or not isinstance(recipe_sha256, str)
        or not re.fullmatch(r"[0-9a-f]{64}", recipe_sha256)
        or hashlib.sha256(canonical_json(recipe).encode()).hexdigest() != recipe_sha256
    ):
        return deny("Persisted recipe provenance or hash is incomplete.")
    if "references" in recipe or "references" in provenance:
        return deny("Recipes with reference-image dependencies are outside this CLI route.")
    if any(
        isinstance(step, dict) and step.get("op") == "flatfield" for step in recipe.get("steps", [])
    ):
        return deny("Flat-field recipes require reference-image bindings.")
    if "input_transform" in recipe or "input_transform" in provenance:
        return deny("Derived RGB input transforms are outside the scalar CLI recipe route.")
    if "derived_measurement_arrays" in provenance or "derived_measurement_prefix" in provenance:
        return deny("Results with derived channel prefixes are outside this CLI recipe route.")
    if provenance.get("measurement_basis") != "raw-selected-channel-values-on-result-grid":
        return deny("CLI recipe copy requires raw selected-channel pixel basis.")
    if not (_REQUIRED_CLI_PROVENANCE <= set(provenance) <= _ALLOWED_CLI_PROVENANCE):
        return deny(
            "Result provenance is incomplete or includes unsupported context for CLI recipe copy."
        )
    if set(recipe) != {
        "steps",
        "segmentation",
        "measurement_channels",
        "gates",
        "working_bytes",
    }:
        return deny("Persisted recipe contains unsupported fields for this CLI route.")
    if (
        set(replay["request"]) != {"source_id", "selection", "recipe"}
        or replay["request"]["source_id"] != result["source_id"]
        or replay["request"]["selection"] != selection
        or replay["request"]["recipe"] != recipe
    ):
        return deny("Persisted replay request disagrees with recorded recipe provenance.")
    if "job_id" in provenance:
        try:
            job_id = checked_id(provenance["job_id"])
            job = workbench.project.job(job_id)
        except ValueError:
            return deny("The producing job record is missing or invalid.")
        if (
            job.get("operation") != "run_recipe"
            or job.get("state") != "succeeded"
            or str(job.get("request_key", "")).startswith("graph-v2:")
            or result["id"] not in (job.get("result_ids") or [])
            or job.get("request") != replay["request"]
        ):
            return deny("The producing job does not match a standalone run_recipe execution.")
    if source.get("source_kind") != "native" or source.get("locator_state") == "relink-required":
        return deny("CLI recipe copy requires a local native scalar source.")
    metadata = source.get("metadata")
    if not isinstance(metadata, dict):
        return deny("Registered source metadata is incomplete.")
    if type(metadata.get("selected_series")) is not int or metadata["selected_series"] < 0:
        return deny("Registered source series metadata is incomplete.")
    dimensions = metadata.get("dimensions")
    if (
        not isinstance(dimensions, dict)
        or type(dimensions.get("s")) is not int
        or dimensions.get("s") != 1
        or metadata.get("sample_semantics") != "none"
        or metadata.get("palette") is not None
        or "S" in str(metadata.get("axes", ""))
        or bool(metadata.get("rgb_samples"))
        or bool(metadata.get("is_rgb"))
    ):
        return deny(
            "CLI recipe copy requires a native scalar image without RGB or palette samples."
        )
    levels = metadata.get("levels")
    level0 = _native_level0(levels[0]) if isinstance(levels, list) and levels else None
    if level0 is None or level0.dimensions.s != 1 or dimensions != asdict(level0.dimensions):
        return deny("Level-zero native source dimensions or calibration are invalid.")
    if selection is None or "z_stop" in selection:
        return deny("CLI recipe copy supports only single-plane 2D analyses.")
    if set(selection) != {"x", "y", "width", "height", "t", "c", "z", "level"}:
        return deny("Result selection is missing required 2D coordinates.")
    if selection["level"] != 0:
        return deny("CLI recipe copy supports only full-resolution level-zero analyses.")
    if (
        selection["x"] + selection["width"] > level0.dimensions.x
        or selection["y"] + selection["height"] > level0.dimensions.y
        or selection["t"] >= level0.dimensions.t
        or selection["c"] >= level0.dimensions.c
        or selection["z"] >= level0.dimensions.z
    ):
        return deny("Result selection exceeds the registered level-zero source bounds.")
    arrays = result.get("arrays")
    expected_shape = [selection["height"], selection["width"]]
    if (
        not isinstance(arrays, dict)
        or set(arrays) != {"image", "labels"}
        or not isinstance(arrays["labels"], dict)
        or not isinstance(arrays["image"], dict)
        or arrays["labels"].get("shape") != expected_shape
        or arrays["labels"].get("dtype") != "uint32"
        or arrays["image"].get("shape") != expected_shape
        or arrays["image"].get("dtype") != "float64"
    ):
        return deny("Result array metadata does not match a 2D single-plane segmentation.")
    if (
        not isinstance(geometry, dict)
        or set(geometry) != {"axes", "affine", "unit", "frame"}
        or geometry.get("axes") != "YX"
        or geometry.get("frame") != "image"
        or not isinstance(geometry.get("affine"), list)
        or len(geometry["affine"]) != 4
        or any(
            not isinstance(row, list)
            or len(row) != 4
            or any(type(val) not in (int, float) or not math.isfinite(val) for val in row)
            for row in geometry["affine"]
        )
    ):
        return deny("Result calibration must declare complete 2D YX image geometry.")
    try:
        saved_geometry = geometry_from_dict(geometry)
        saved_geometry.orthogonal_spacing()
        expected_geometry = native_geometry((level0,), selection, False)
    except (ValueError, NativeImageError):
        return deny("Result calibration disagrees with level-zero source geometry.")
    if saved_geometry != expected_geometry:
        return deny("Result calibration disagrees with level-zero source geometry.")
    seg_req = recipe.get("segmentation")
    seg_prov = provenance.get("segmentation")
    if not isinstance(seg_req, dict) or not isinstance(seg_prov, dict):
        return deny("CLI recipe copy requires Components threshold segmentation.")
    if (
        seg_req.get("method", "components") != "components"
        or seg_prov.get("method") != "components"
    ):
        return deny("CLI recipe copy supports only Components threshold segmentation.")
    if (
        set(seg_prov) != _COMPONENTS_SEG_KEYS
        or type(seg_prov["dimensions"]) is not int
        or seg_prov["dimensions"] != 2
        or type(seg_prov["connectivity"]) is not int
        or seg_prov["connectivity"] != 1
        or seg_prov["split_height"] is not None
        or seg_prov["polarity"] not in {"bright", "dark"}
        or seg_prov["threshold_method"] not in {"user-defined", "otsu-on-selected-scalar-array"}
        or type(seg_prov["threshold"]) not in (int, float)
        or not math.isfinite(seg_prov["threshold"])
        or type(seg_prov["min_size"]) not in (int, float)
        or not math.isfinite(seg_prov["min_size"])
        or type(seg_prov["exclude_border"]) is not bool
        or seg_prov["size_unit"] != f"{saved_geometry.unit}^2"
        or seg_prov["distance_unit"] != saved_geometry.unit
        or seg_prov["scientific_validation"] != "unvalidated-research-method"
        or type(seg_prov["count"]) is not int
        or not 0 <= seg_prov["count"] <= MAX_OBJECTS
    ):
        return deny("Persisted segmentation provenance is incomplete or incompatible.")
    req_min_size = seg_req.get("min_size", 0)
    if (
        seg_req.get("polarity", "bright") != seg_prov["polarity"]
        or seg_req.get("exclude_border", False) is not seg_prov["exclude_border"]
        or type(req_min_size) not in (int, float)
        or not math.isfinite(req_min_size)
        or float(req_min_size) != float(seg_prov["min_size"])
    ):
        return deny(
            "Persisted segmentation settings disagree with recorded segmentation provenance."
        )
    req_threshold = seg_req.get("threshold", "otsu")
    if req_threshold == "otsu":
        if seg_prov["threshold_method"] != "otsu-on-selected-scalar-array":
            return deny(
                "Persisted threshold method disagrees with recorded segmentation provenance."
            )
    elif (
        type(req_threshold) not in (int, float)
        or not math.isfinite(req_threshold)
        or seg_prov["threshold_method"] != "user-defined"
        or float(req_threshold) != float(seg_prov["threshold"])
    ):
        return deny("Persisted threshold disagrees with recorded segmentation provenance.")
    try:
        segment_scalar(np.ones((3, 3), dtype=np.float64), Geometry.diagonal((1.0, 1.0)), seg_req)
        validate_processing_steps(recipe["steps"], geometry=saved_geometry)
    except ValueError:
        return deny("Persisted recipe processing or segmentation settings are invalid.")
    processing_prov = provenance.get("processing")
    if not isinstance(processing_prov, list) or len(processing_prov) != len(recipe["steps"]):
        return deny("Persisted processing steps disagree with the recorded recipe.")
    for step, record in zip(recipe["steps"], processing_prov, strict=True):
        try:
            expected_step = processing_step_provenance(step, saved_geometry)
        except ValueError:
            return deny("Persisted processing step parameters are invalid.")
        if not _matches_processing_record(record, expected_step):
            return deny("Persisted processing parameter evidence disagrees with the recipe.")
    channels = recipe["measurement_channels"]
    if (
        not isinstance(channels, list)
        or not 1 <= len(channels) <= 32
        or len(set(channels)) != len(channels)
        or any(type(ch) is not int or not 0 <= ch < level0.dimensions.c for ch in channels)
    ):
        return deny("Persisted channel selection is invalid for this source.")
    gates = recipe["gates"]
    try:
        apply_marker_gates([], gates)
        current_cm = workbench.channel_metadata(source["id"])
    except ValueError:
        return deny("Persisted marker gates or study channel metadata are invalid.")
    recorded_cm = provenance.get("channel_metadata")
    if (
        not isinstance(recorded_cm, dict)
        or set(recorded_cm)
        != {"source_id", "source_sha256", "original_names", "revision", "channels", "basis"}
        or recorded_cm["source_id"] != source["id"]
        or recorded_cm["source_sha256"] != source["sha256"]
        or recorded_cm["original_names"] != current_cm["original_names"]
        or recorded_cm["basis"] != current_cm["basis"]
        or type(recorded_cm["revision"]) is not int
        or recorded_cm["revision"] < 0
        or len(current_cm["channels"]) != level0.dimensions.c
    ):
        return deny("Recorded channel metadata is incomplete or incompatible with this source.")
    try:
        recorded_channels = validate_declarations(recorded_cm["channels"], level0.dimensions.c)
    except ValueError:
        return deny("Recorded channel declarations are incomplete or invalid.")
    if recorded_cm["channels"] != recorded_channels:
        return deny("Recorded channel declarations are incomplete or invalid.")
    checked_channels = set(channels) | {selection["c"]}
    if any(recorded_channels[ch] != current_cm["channels"][ch] for ch in checked_channels):
        return deny("Recorded channel declarations no longer match the study channel metadata.")
    expected_channel_labels = {f"{ch + 1}: {recorded_channels[ch]['name']}" for ch in channels}
    if gates and any(gate.get("channel") not in expected_channel_labels for gate in gates):
        return deny("Marker gate channel labels no longer match the study channel metadata.")
    measurements = provenance.get("measurements")
    expected_gate_names = {gate["name"] for gate in gates}
    if (
        not isinstance(measurements, list)
        or len(measurements) != seg_prov["count"]
        or any(
            not isinstance(row, dict)
            or not isinstance(row.get("intensity"), dict)
            or set(row["intensity"]) != expected_channel_labels
            or not isinstance(row.get("marker_gates"), dict)
            or set(row["marker_gates"]) != expected_gate_names
            or row.get("index_axes") != "YX"
            or row.get("distance_unit") != saved_geometry.unit
            or row.get("measure_kind") != "area"
            or row.get("measure_unit") != f"{saved_geometry.unit}^2"
            or row.get("world_frame") != saved_geometry.frame
            for row in measurements
        )
    ):
        return deny(
            "Recorded measurement metadata disagrees with the verified recipe and channels."
        )
    working_bytes = recipe["working_bytes"]
    estimated_bytes = selection["width"] * selection["height"] * (96 + 8 * len(channels))
    if (
        type(working_bytes) is not int
        or not 1024 <= working_bytes <= MAX_WORKING_BYTES
        or estimated_bytes > working_bytes
        or type(provenance.get("estimated_working_bytes")) is not int
        or provenance["estimated_working_bytes"] != estimated_bytes
    ):
        return deny("Persisted working-memory budget is insufficient or inconsistent.")
    current_runtime = runtime_record()
    runtime = provenance.get("runtime")
    if (
        not isinstance(runtime, dict)
        or runtime != current_runtime
        or any(
            not isinstance(runtime[key], str)
            or not runtime[key]
            or _value(runtime[key]) != runtime[key]
            for key in ("engine", "numpy", "scipy", "scikit_image")
        )
        or runtime["engine"] != result.get("engine_version")
        or runtime["resolved_device"] != "cpu"
        or runtime["backend"] != "numpy-scipy-cpu"
        or runtime["fallback_reason"] is not None
    ):
        return deny("Result runtime is incomplete or incompatible with this local CPU engine.")
    return {
        "status": "available",
        "route": CLI_RECIPE_ROUTE,
        "operation": "run_recipe",
        "recipe_sha256": recipe_sha256,
        "reason": None,
    }


def describe_result(workbench: Workbench, request: dict[str, Any]) -> dict[str, Any]:
    exact_keys(request, {"result_id", "revision_hash"}, "result description")
    result_id = checked_id(request.get("result_id"))
    revision = request.get("revision_hash")
    if not isinstance(revision, str) or not re.fullmatch("[0-9a-f]{64}", revision):
        raise ValueError("Result description requires an exact revision hash")
    result = workbench.project.result(result_id)
    if result["revision_hash"] != revision:
        raise ValueError("Result description revision mismatch")
    source = _verified_source(workbench.project, result["source_id"])
    if source["sha256"] != result["source_sha256"]:
        raise ValueError("Result description source identity mismatch")
    lineage = []
    seen = {result_id}
    current = result
    producing = result
    while current.get("parent_id"):
        if len(lineage) >= MAX_ANCESTRY or current["parent_id"] in seen:
            raise ValueError("Result ancestry is cyclic or exceeds the bounded limit")
        parent = workbench.project.result(current["parent_id"])
        seen.add(parent["id"])
        if (
            parent["source_id"] != result["source_id"]
            or parent["source_sha256"] != result["source_sha256"]
        ):
            raise ValueError("Result ancestry source identity mismatch")
        correction = current["provenance"].get("correction")
        bound = False
        if current["kind"] == "corrected-labels":
            if not isinstance(correction, dict) or correction.get("parent_id") != parent["id"]:
                raise ValueError("Correction parent binding is missing or mismatched")
            if correction.get("parent_revision_hash") != parent["revision_hash"]:
                raise ValueError("Correction parent revision mismatch")
            bound = True
        elif current["kind"] == "remeasured-labels":
            # project.result verifies the receipt and the exact parent label artifact.
            bound = True
        elif current["kind"] == "volume-correction":
            binding = current["provenance"].get("parent_result")
            if binding != {
                "result_id": parent["id"],
                "revision_hash": parent["revision_hash"],
                "source_id": parent["source_id"],
                "source_sha256": parent["source_sha256"],
            }:
                raise ValueError("Volume correction parent revision mismatch")
            bound = True
        elif current["kind"] == "nucleus-cell-association":
            binding = current["provenance"].get("association_inputs", {}).get("cells", {})
            if (
                binding.get("result_id") != parent["id"]
                or binding.get("revision_hash") != parent["revision_hash"]
            ):
                raise ValueError("Association parent revision binding is missing or mismatched")
            bound = True
        elif current["kind"] in {
            "controlled-method",
            "annotation-reference",
            "annotation-agreement",
        }:
            from .research_result_extensions import validate_project

            validate_project(workbench.project, current)
            bound = True
        elif current["kind"] == "morphometrics":
            from .research_morphometrics import project_parents

            project_parents(workbench.project, current)
            bound = True
        elif current["kind"] == "perinuclear-enrichment":
            from .research_perinuclear import validate_parent

            validate_parent(current, parent)
            bound = True
        if producing["id"] == current["id"] and current["kind"] in {
            "corrected-labels",
            "remeasured-labels",
            "volume-correction",
        }:
            producing = parent
        lineage.append(
            {
                "result_id": parent["id"],
                "revision_hash": parent["revision_hash"],
                "kind": parent["kind"],
                "method_label": method_label(parent),
                "revision_bound": bound,
            }
        )
        current = parent
    provenance = result["provenance"]
    settings: list[dict[str, Any]] = []
    if "tissue_model" in provenance:
        _fields(
            provenance["tissue_model"]["receipt"]["request"],
            (
                "profile_id",
                "profile_contract_sha256",
                "runtime_contract_sha256",
                "weights_sha256",
                "rgb_policy",
                "declared_stain",
                "working_bytes",
            ),
            "provenance.tissue_model.receipt.request",
            settings,
        )
        _fields(
            provenance["tissue_model"],
            ("label_semantics", "initial_statistics_apply_to_effective_labels"),
            "provenance.tissue_model",
            settings,
        )
    compartment = provenance.get("compartment_measurement")
    compartment_inputs = []
    if compartment is not None:
        if not isinstance(compartment, dict) or compartment.get("schema_version") != 1:
            raise ValueError("Persisted compartment measurement context is invalid")
        bindings = compartment.get("label_inputs")
        if not isinstance(bindings, dict) or set(bindings) != {"nuclei", "cells"}:
            raise ValueError("Compartment context requires exact label input bindings")
        for role, binding in bindings.items():
            if not isinstance(binding, dict):
                raise ValueError("Compartment context label binding is invalid")
            parent = workbench.project.result(checked_id(binding.get("result_id")))
            if (
                parent["revision_hash"] != binding.get("revision_hash")
                or parent["source_id"] != result["source_id"]
                or parent["source_sha256"] != result["source_sha256"]
                or binding.get("source_sha256") != result["source_sha256"]
            ):
                raise ValueError("Compartment context label input identity mismatch")
            compartment_inputs.append(parent)
            _fields(
                binding,
                ("result_id", "revision_hash"),
                f"provenance.compartment_measurement.label_inputs.{role}",
                settings,
            )
        _fields(
            compartment,
            ("basis", "empty_policy", "association_independent"),
            "provenance.compartment_measurement",
            settings,
        )
        _fields(
            compartment.get("partition"),
            ("cell", "nuclear", "cytoplasm"),
            "provenance.compartment_measurement.partition",
            settings,
        )
    _fields(provenance.get("settings"), _SETTINGS, "provenance.settings", settings)
    morphology = provenance.get("morphometrics")
    _fields(
        morphology,
        ("schema", "kernel_schema", "calibration_status"),
        "provenance.morphometrics",
        settings,
    )
    if morphology is not None:
        # The project loader verifies this code-owned contract. Preserve its
        # exact formula text, including division, without allowing generic paths.
        for section in ("rules", "units", "input", "software"):
            for key, value in morphology[section].items():
                settings.append(
                    {
                        "name": key,
                        "value": value,
                        "source": f"provenance.morphometrics.{section}.{key}",
                    }
                )
        if len(settings) > MAX_FIELDS:
            raise ValueError("Result context exceeds the bounded settings field limit")
    _fields(
        provenance.get("perinuclear"),
        (
            "radius_px",
            "signal_channel",
            "control",
            "distance_basis",
            "overlap_policy",
            "nucleus_policy",
            "boundary_policy",
            "empty_policy",
            "zero_policy",
            "signal_policy",
            "interpretation",
            "endpoint",
        ),
        "provenance.perinuclear",
        settings,
    )
    segment = provenance.get("segmentation")
    if isinstance(segment, dict) and segment.get("method") == "transmitted_light":
        _transmitted_light_fields(segment, settings, corrected=bool(result.get("parent_id")))
    else:
        _fields(segment, _SEGMENTATION, "provenance.segmentation", settings)
    _fields(provenance, ("working_bytes", "estimated_working_bytes"), "provenance", settings)
    _fields(
        provenance.get("recipe"),
        ("working_bytes", "input_transform"),
        "provenance.recipe",
        settings,
    )
    for key in ("processing", "preprocessing", "package_postprocessing"):
        _processing_fields(provenance.get(key), f"provenance.{key}", settings)
    _fields(
        provenance.get("tiling"),
        ("input_yx", "halo_yx", "core_yx", "padding", "tile_count", "stitching"),
        "provenance.tiling",
        settings,
    )
    _fields(
        provenance.get("source_scale"),
        ("mode", "resampled", "override_scope", "scientific_output_geometry"),
        "provenance.source_scale",
        settings,
    )
    scale = provenance.get("source_scale")
    if isinstance(scale, dict):
        _fields(
            scale.get("model_input"),
            ("scale_yx", "scale_unit"),
            "provenance.source_scale.model_input",
            settings,
        )
    recipe = provenance.get("recipe")
    if isinstance(recipe, dict) and isinstance(recipe.get("gates"), list):
        if len(recipe["gates"]) > 64:
            raise ValueError("Too many producing marker gates")
        for index, gate in enumerate(recipe["gates"]):
            _fields(
                gate,
                ("name", "channel", "statistic", "threshold", "control"),
                f"provenance.recipe.gates[{index}]",
                settings,
            )
    mapping = provenance.get("channel_mapping")
    if isinstance(mapping, list):
        if len(mapping) > 32:
            raise ValueError("Too many model channel mappings")
        for index, record in enumerate(mapping):
            _fields(
                record,
                ("model_input_index", "model_channel", "source_channel"),
                f"provenance.channel_mapping[{index}]",
                settings,
            )
    runtime: list[dict[str, Any]] = []
    _fields(result, ("engine_version",), "result", runtime)
    runtime_record = provenance.get("runtime")
    runtime_keys = (
        tuple(key for key in _RUNTIME if key != "engine")
        if (isinstance(runtime_record, dict) and isinstance(runtime_record.get("engine"), dict))
        else _RUNTIME
    )
    _fields(runtime_record, runtime_keys, "provenance.runtime", runtime)
    for key in ("engine", "cellpose"):
        record = provenance.get("runtime", {})
        if isinstance(record, dict):
            _fields(record.get(key), _RUNTIME, f"provenance.runtime.{key}", runtime)
            nested = record.get(key)
            if isinstance(nested, dict):
                _fields(
                    nested.get("package"),
                    ("name", "version"),
                    f"provenance.runtime.{key}.package",
                    runtime,
                )
                _fields(
                    nested.get("model"),
                    ("artifact_id", "sha256"),
                    f"provenance.runtime.{key}.model",
                    runtime,
                )
    model: list[dict[str, Any]] = []
    if result["kind"] == "specialist-histology-2d":
        specialist = provenance["specialist"]
        prediction = specialist["prediction"]
        path = "provenance.specialist.prediction"
        _fields(
            specialist,
            ("declared_stain", "source_samples", "alpha_policy"),
            "provenance.specialist",
            settings,
        )
        _fields(
            prediction,
            ("profile_id", "artifact_id", "version", "archive_sha256", "weights_sha256"),
            path,
            model,
        )
        _fields(
            prediction, ("input_axes", "samples", "input_sha256", "labels_sha256"), path, settings
        )
        for group in ("grid", "normalization", "parameters"):
            # The saved record has already been checked against the pinned numerical profile.
            _fields(prediction[group], tuple(prediction[group]), f"{path}.{group}", settings)
        cpu = prediction["runtime"]
        _fields(
            cpu,
            (
                "torch_git_version",
                "torch_build_configuration_sha256",
                "device",
                "intra_op_threads",
                "deterministic_algorithms",
                "autocast",
            ),
            f"{path}.runtime",
            runtime,
        )
        _fields(cpu["versions"], tuple(cpu["versions"]), f"{path}.runtime.versions", runtime)
    elif result["kind"].startswith("specialist-"):
        specialist = provenance["specialist"]
        _fields(
            specialist["model"],
            ("id", "artifact_id", "version", "sha256"),
            "provenance.specialist.model",
            model,
        )
        _fields(
            specialist,
            ("invert", "declared_specimen", "resampled"),
            "provenance.specialist",
            settings,
        )
        _fields(specialist, ("device", "torch", "threads"), "provenance.specialist", runtime)
    tapenade = provenance.get("tapenade")
    if isinstance(tapenade, dict):
        _fields(
            tapenade,
            ("model_id", "model_version", "archive_sha256", "weights_sha256"),
            "provenance.tapenade",
            model,
        )
        _fields(
            tapenade,
            ("input_dtype", "shape_zyx", "input_voxel_sha256", "output_sha256"),
            "provenance.tapenade",
            settings,
        )
        _fields(
            tapenade["parameters"],
            (
                "axes",
                "spacing_um_zyx",
                "normalization",
                "percentile_window",
                "n_tiles",
                "prob_thresh",
                "nms_thresh",
                "seed",
                "device",
            ),
            "provenance.tapenade.parameters",
            settings,
        )
        _fields(
            tapenade["runtime"],
            (
                "python",
                "stardist",
                "csbdeep",
                "tensorflow",
                "keras",
                "numpy",
                "h5py",
                "scipy",
                "scikit-image",
                "tifffile",
            ),
            "provenance.tapenade.runtime",
            runtime,
        )
        _fields(
            tapenade,
            ("runtime_files_sha256", "python_sha256", "base_libraries_sha256"),
            "provenance.tapenade",
            runtime,
        )
    microsam = provenance.get("microsam")
    if isinstance(microsam, dict):
        _fields(
            microsam,
            ("model", "bioimageio_artifact", "weights_sha256", "weights_license", "method_doi"),
            "provenance.microsam",
            model,
        )
        _fields(microsam.get("prompt"), ("frame", "xyxy"), "provenance.microsam.prompt", settings)
        _fields(
            microsam,
            ("shape_yx", "normalization"),
            "provenance.microsam",
            settings,
        )
        for key, original_name in (
            ("mask_sha256", "original_prediction_mask_sha256"),
            ("predicted_iou", "original_model_iou_estimate"),
        ):
            settings.append(
                {
                    "name": original_name if provenance.get("correction") else key,
                    "value": _value(microsam[key]),
                    "source": f"provenance.microsam.{key}",
                }
            )
        _fields(
            microsam.get("runtime"),
            ("device", "threads", "torch", "torchvision", "numpy", "sam_source_sha256"),
            "provenance.microsam.runtime",
            runtime,
        )
    embryo = provenance.get("embryo_boundary")
    if isinstance(embryo, dict):
        base = "provenance.embryo_boundary"
        _fields(
            embryo, ("model_id", "model_source", "checkpoint_sha256", "model_license"), base, model
        )
        _fields(
            embryo,
            (
                "model_spacing_um_zyx",
                "preprocessing",
                "boundary_context",
                "raw_zyx_sha256",
                "probability_zyx_sha256",
            ),
            base,
            settings,
        )
        _fields(embryo, ("device", "threads", "runtime_torch", "runtime_torch_git"), base, runtime)
    care = provenance.get("care_planaria")
    if isinstance(care, dict):
        base = "provenance.care_planaria"
        _fields(care, ("model_id", "model_archive_sha256", "model_terms"), base, model)
        _fields(provenance, ("series", "planaria_nuclear_confirmed"), "provenance", settings)
        for section, keys, destination in (
            ("sample", ("source_shape_zyx", "shape_zyx"), settings),
            ("measured", ("unit", "voxels_sha256"), settings),
            (
                "preprocessing",
                (
                    "method",
                    "percentiles",
                    "window_detector_values",
                    "tiles",
                    "padding",
                    "normalized_zyx_sha256",
                ),
                settings,
            ),
            (
                "restoration",
                (
                    "dtype",
                    "boundary_context",
                    "scale_semantics",
                    "valid_for_measured_intensity",
                    "location_zyx_sha256",
                    "scale_zyx_sha256",
                    "output_bzyxc_sha256",
                ),
                settings,
            ),
            (
                "runtime",
                (
                    "python",
                    "tensorflow",
                    "python_sha256",
                    "base_libraries_sha256",
                    "runtime_files_sha256",
                    "device",
                    "tensorflow_intra_op_threads",
                    "tensorflow_inter_op_threads",
                    "onednn",
                ),
                runtime,
            ),
        ):
            _fields(care[section], keys, f"{base}.{section}", destination)
        for name, layer in provenance["intensity_layers"].items():
            _fields(
                layer, ("role", "unit", "measured"), f"provenance.intensity_layers.{name}", settings
            )
    plantseg = provenance.get("plantseg")
    if isinstance(plantseg, dict):
        decoder = plantseg["decoder"]
        boundary = decoder["boundary"]
        _fields(
            boundary,
            ("model", "weights_doi", "weights_license", "weights_sha256", "method_doi"),
            "provenance.plantseg.decoder.boundary",
            model,
        )
        _fields(
            plantseg,
            ("measurements_scope",),
            "provenance.plantseg",
            settings,
        )
        _fields(
            boundary["grid"],
            ("native_shape_zyx", "spacing_zyx_um", "model_shape_zyx", "model_spacing_zyx_um"),
            "provenance.plantseg.decoder.boundary.grid",
            settings,
        )
        _fields(
            boundary,
            ("raw_sha256", "boundary_sha256"),
            "provenance.plantseg.decoder.boundary",
            settings,
        )
        _fields(
            decoder,
            ("panseg_commit", "labels_sha256", "raw_crop_sha256", "background_corners_of_eight"),
            "provenance.plantseg.decoder",
            settings,
        )
        _fields(
            decoder["runtime_distribution"],
            (
                "python",
                "platform",
                "python_sha256",
                "runtime_files_sha256",
                "wheel_lock_sha256",
                "worker_sha256",
            ),
            "provenance.plantseg.decoder.runtime_distribution",
            runtime,
        )
    livecell = provenance.get("livecell")
    if isinstance(livecell, dict):
        _fields(
            livecell,
            ("model_id", "model_version", "model_license", "weights_sha256"),
            "provenance.livecell",
            model,
        )
        _fields(
            livecell["parameters"],
            ("axes", "scale_policy", "probability_threshold", "minimum_size_pixels"),
            "provenance.livecell.parameters",
            settings,
        )
        _fields(
            livecell["runtime"],
            ("torch", "bioimage-cpp", "numpy"),
            "provenance.livecell.runtime",
            runtime,
        )
    instanseg = provenance.get("instanseg")
    if isinstance(instanseg, dict):
        _fields(
            instanseg,
            ("model_id", "model_version", "model_license", "weights_sha256", "archive_sha256"),
            "provenance.instanseg",
            model,
        )
        _fields(provenance, ("instanseg_layer", "measurement_channels"), "provenance", settings)
        _fields(
            instanseg,
            ("input_dtype", "shape_cyx", "input_planes_sha256", "cross_layer_id_equivalence"),
            "provenance.instanseg",
            settings,
        )
        _fields(
            instanseg.get("parameters"),
            (
                "scale_policy",
                "acquisition_pixel_size_um",
                "model_reference_pixel_size_um",
                "working_shape_yx",
            ),
            "provenance.instanseg.parameters",
            settings,
        )
        execution = instanseg.get("runtime", {})
        _fields(
            execution,
            ("python_version", "torch_git_version", "torch_build_configuration_sha256", "device"),
            "provenance.instanseg.runtime",
            runtime,
        )
        _fields(
            execution.get("versions"),
            ("torch", "torchvision", "numpy"),
            "provenance.instanseg.runtime.versions",
            runtime,
        )
    stardist2d = provenance.get("stardist2d")
    if isinstance(stardist2d, dict):
        _fields(
            stardist2d,
            ("model_id", "model_version", "archive_sha256", "weights_sha256"),
            "provenance.stardist2d",
            model,
        )
        _fields(
            stardist2d,
            ("input_dtype", "shape_yx", "input_pixel_sha256", "output_sha256"),
            "provenance.stardist2d",
            settings,
        )
        _fields(
            stardist2d.get("parameters"),
            (
                "axes",
                "normalization",
                "percentile_window",
                "n_tiles",
                "prob_thresh",
                "nms_thresh",
                "seed",
                "device",
            ),
            "provenance.stardist2d.parameters",
            settings,
        )
        _fields(
            stardist2d.get("runtime"),
            (
                "python",
                "stardist",
                "csbdeep",
                "tensorflow",
                "keras",
                "numpy",
                "h5py",
                "scipy",
                "scikit-image",
                "tifffile",
            ),
            "provenance.stardist2d.runtime",
            runtime,
        )
        _fields(
            stardist2d,
            ("runtime_files_sha256", "python_sha256", "base_libraries_sha256"),
            "provenance.stardist2d",
            runtime,
        )
    if "tissue_model" in provenance:
        _fields(
            provenance["tissue_model"]["receipt"]["inference"]["profile"]["model"],
            (
                "artifact_id",
                "sha256",
                "bytes",
                "original_checkpoint_sha256",
                "conversion_receipt_sha256",
            ),
            "provenance.tissue_model.receipt.inference.profile.model",
            model,
        )
    _fields(
        provenance.get("model"),
        ("id", "version", "task", "model_sha256", "metadata_sha256", "package_sha256"),
        "provenance.model",
        model,
    )
    if isinstance(provenance.get("model"), dict):
        _processing_fields(
            provenance["model"].get("preprocessing"), "provenance.model.preprocessing", settings
        )
        _fields(
            provenance["model"].get("model"),
            ("sha256", "opset_version"),
            "provenance.model.model",
            model,
        )
        _fields(
            provenance["model"].get("profile"),
            ("id", "name", "version", "backend_kind"),
            "provenance.model.profile",
            model,
        )
    importer: list[dict[str, Any]] = []
    external = provenance.get("external_labels")
    if isinstance(external, dict):
        _fields(
            external.get("producer"),
            ("name", "version", "model", "mode", "checkpoint", "checkpoint_digest"),
            "provenance.external_labels.producer",
            importer,
        )
        _fields(
            external.get("handoff"),
            (
                "handoff_id",
                "manifest_sha256",
                "exported_input_file_sha256",
                "export_identity_basis",
            ),
            "provenance.external_labels.handoff",
            importer,
        )
        _fields(
            external,
            (
                "producer_identity_basis",
                "original_dtype",
                "shape",
                "alignment",
                "upstream_settings",
                "upstream_model",
                "upstream_runtime",
            ),
            "provenance.external_labels",
            importer,
        )
    correction_fields: list[dict[str, Any]] = []
    if result["kind"] == "volume-correction":
        _fields(
            provenance.get("volume_edit"),
            (
                "operation",
                "from_label",
                "to_label",
                "start_xyz",
                "stop_xyz",
                "center_source_xyz",
                "radius",
                "unit",
                "edit_sha256",
                "changed_voxels",
                "input_sha256",
                "output_sha256",
            ),
            "provenance.volume_edit",
            correction_fields,
        )
        # The retained edit hash binds the exact path, including point order.
        # Show its size without sending the potentially 2,048 source locations.
        volume_edit = provenance.get("volume_edit")
        if isinstance(volume_edit, dict) and "points_source_xyz" in volume_edit:
            from .volume_brush import MAX_BRUSH_POINTS

            points = volume_edit["points_source_xyz"]
            if (
                volume_edit.get("operation") != "replace-id-in-physical-brush"
                or not isinstance(points, list)
                or not 1 <= len(points) <= MAX_BRUSH_POINTS
                or not all(
                    isinstance(point, list)
                    and len(point) == 3
                    and all(type(n) is int and n >= 0 for n in point)
                    for point in points
                )
            ):
                raise ValueError("Invalid saved 3D brush stroke")
            correction_fields.append(
                {
                    "name": "point_count",
                    "value": len(points),
                    "source": "provenance.volume_edit.points_source_xyz",
                }
            )
    _fields(
        provenance.get("correction"),
        (
            "working_memory_limit_bytes",
            "input_sha256",
            "output_sha256",
            "changed_voxels",
            "input_labels_sha256",
            "output_labels_sha256",
        ),
        "provenance.correction",
        correction_fields,
    )
    correction = provenance.get("correction")
    if isinstance(correction, dict) and isinstance(correction.get("operations"), list):
        if len(correction["operations"]) > 64:
            raise ValueError("Too many correction operations for the bounded description")
        for index, record in enumerate(correction["operations"]):
            _fields(
                record,
                ("op", "changed_voxels", "input_labels_sha256", "output_labels_sha256"),
                f"provenance.correction.operations[{index}]",
                correction_fields,
            )
    geometry = provenance.get("geometry")
    if geometry is not None:
        from .workbench import geometry_from_dict

        geometry_from_dict(
            geometry
        )  # Validate explicit axes, affine, units and frame; no resampling.
        geometry = {
            key: geometry[key] for key in ("axes", "affine", "unit", "frame") if key in geometry
        }
    selection = _selection(provenance.get("selection"))
    basis = _value(
        compartment.get("basis") if compartment is not None else provenance.get("measurement_basis")
    )
    channels = _channels(provenance)
    unavailable = [
        name
        for name, value in (
            ("settings", settings),
            ("runtime", provenance.get("runtime")),
            ("selection", selection),
            ("calibration", geometry),
            ("measurement_basis", basis),
        )
        if not value
    ]
    if channels["measurement"] is None:
        unavailable.append("measurement_channels")
    for group in (settings, runtime, model, importer, correction_fields):
        unavailable.extend(field["source"] for field in group if field["value"] is None)
    unavailable.extend(
        f"parents[{index}].revision_binding"
        for index, parent in enumerate(lineage)
        if not parent["revision_bound"]
    )
    replay = _replay(workbench, result)
    cli_recipe = _cli_recipe(workbench, result, source, selection, geometry, replay)
    output = {
        "schema": "loci.result-context/v1",
        "result_id": result_id,
        "revision_hash": revision,
        "source_id": result["source_id"],
        "source_sha256": result["source_sha256"],
        "kind": result["kind"],
        "method_label": method_label(result),
        "producing_method_label": method_label(producing),
        "engine_version": _value(result.get("engine_version")),
        "settings": settings,
        "runtime": runtime,
        "model": model,
        "importer": importer,
        "selection": selection,
        "calibration": geometry,
        "channels": channels,
        "measurement_basis": basis,
        "parents": lineage,
        "correction": correction_fields,
        "unavailable": unavailable,
        "replay": replay,
        "cli_recipe": cli_recipe,
    }
    if len(canonical_json(output).encode()) > MAX_RESPONSE_BYTES:
        raise ValueError("Result context exceeds its bounded response limit")
    # Do not return a description after a concurrent source/result identity change.
    if (
        workbench.project.result(result_id)["revision_hash"] != revision
        or _verified_source(workbench.project, result["source_id"])["sha256"]
        != result["source_sha256"]
    ):
        raise ValueError("Result description identity changed during inspection")
    for parent in compartment_inputs:
        if workbench.project.result(parent["id"])["revision_hash"] != parent["revision_hash"]:
            raise ValueError("Compartment description label input changed during inspection")
    for parent in lineage:
        if (
            workbench.project.result(parent["result_id"])["revision_hash"]
            != parent["revision_hash"]
        ):
            raise ValueError("Result description parent identity changed during inspection")
    return output
