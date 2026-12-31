"""Compare verified segmentation receipts for Study object summaries only."""

from copy import deepcopy

from .model_packages import PACKAGE_SCHEMA
from .research_project import canonical_json


def _omit(record, *fields):
    for field in fields:
        record.pop(field, None)


def _instanseg(receipt, provenance):
    _omit(receipt["parameters"], "channel_percentile_windows", "working_shape_yx")
    for layer in ("nuclei", "cells"):
        summary = receipt["compartments"][layer]
        _omit(summary, "shape_yx", "sha256", "instance_count", "foreground_pixels")
        _omit(summary, "min_instance_id", "max_instance_id")
    # InstanSeg passes all these channels to the model, in the recorded order.
    # The shared input check only sees the displayed (first) channel.
    if "input_channels" in receipt:
        raise ValueError("Ambiguous InstanSeg input channel record")
    meta = provenance["channel_metadata"]
    receipt["input_channels"] = [
        {"index": i, "original_name": meta["original_names"][i], "declaration": meta["channels"][i]}
        for i in provenance["measurement_channels"]
    ]


def _plantseg(decoder):
    _omit(decoder, "background_component", "background_corners_of_eight", "object_count")
    _omit(decoder, "crop_in_context_zyx", "labels_sha256", "raw_crop_sha256")
    boundary = decoder["boundary"]
    _omit(boundary, "raw_sha256", "boundary_sha256")
    _omit(boundary["normalization"], "mean", "std")
    _omit(boundary["grid"], "native_shape_zyx", "model_shape_zyx", "patch_starts")


def _cellpose(runtime):
    memory = runtime.get("memory_preflight", {})
    _omit(memory, "required_bytes")
    for observation in memory.get("observations", []):
        _omit(observation, "available_bytes", "total_bytes", "recommended_bytes")
        _omit(observation, "driver_allocated_bytes", "host_available_bytes")
    cuda = runtime.get("windows_cuda", {})
    _omit(cuda, "available_bytes", "total_bytes", "cuda_tiles")
    _omit(cuda, "peak_allocated_bytes", "peak_reserved_bytes")


def _trained_model(provenance):
    # The short model reference contains only id and weights. Include the
    # adapter, transform, decoder and inference controls from the prediction.
    trained = deepcopy(provenance["cell_model"])
    _omit(trained, "labels_sha256", "measurements_sha256", "prediction_sha256", "preview_sha256")
    if trained.get("schema") in {
        "loci.private-model-prediction/v1",
        "loci.private-model-preview/v1",
    }:
        _omit(trained, "schema")  # Direct save and preview adoption run the same predictor.
    source = trained["input"]
    _omit(source, "source_id", "source_sha256", "channel_sha256", "image_sha256")
    _omit(source, "height", "width", "saturation")
    _omit(source["selection"], "x", "y", "z", "t", "width", "height")
    # Crop translations vary by field. Keep the calibrated spatial basis.
    geometry = source["geometry"]
    geometry["affine"] = [list(row) for row in geometry["affine"]]
    for row in geometry["affine"][:3]:
        row[3] = 0
    if "cell_model" in provenance["model"]:
        raise ValueError("Ambiguous trained model settings")
    return {**provenance["model"], "cell_model": trained}


def _tile_settings(preprocessing):
    groups = deepcopy(preprocessing)
    for group in groups:
        if group.get("scope") != "per-tile":
            continue
        tiles = group["recorded_tiles"]
        for tile in tiles:
            _omit(tile, "tile")
            for op in tile["operations"]:
                if op.get("id") == "zero_mean_unit_variance" and op.get("mode") == "per-sample":
                    _omit(op, "resolved_mean", "resolved_std")
        # A larger field repeats the same operations on more tiles.
        if len({canonical_json(tile) for tile in tiles}) == 1:
            _omit(group, "tile_count")
            del tiles[1:]
    return groups


def study_model_settings(provenance: dict) -> dict:
    """Project only producer-specific field observations before the shared _method filter.

    Copy just the affected receipts, never the potentially large measurement table.
    Unrecognized settings, including nested settings and model hashes, stay bound.
    """
    for name in ("stardist2d", "tapenade", "instanseg", "microsam", "livecell", "plantseg"):
        if not isinstance(provenance.get(name), dict):
            continue
        receipt = deepcopy(provenance[name])
        if name == "stardist2d":
            _omit(receipt, "input_pixel_sha256")
            _omit(receipt["parameters"], "percentile_window")
        elif name == "tapenade":
            _omit(receipt, "shape_zyx")
            _omit(receipt["parameters"], "percentile_window")
        elif name == "instanseg":
            _instanseg(receipt, provenance)
        elif name == "microsam":
            _omit(receipt, "input_min_max", "uint8_sha256", "mask_sha256", "resized_yx")
            _omit(receipt, "foreground_pixels", "predicted_iou")
            _omit(receipt["prompt"], "xyxy")
        elif name == "livecell":
            _omit(receipt, "mean", "standard_deviation", "padded_shape_yx")
        elif name == "plantseg":
            _plantseg(receipt["decoder"])
        return {**provenance, name: receipt}

    method = (provenance.get("segmentation") or {}).get("method")
    if method == "cellpose" and "cellpose" in provenance.get("runtime", {}):
        runtime = deepcopy(provenance["runtime"])
        _cellpose(runtime["cellpose"])
        return {**provenance, "runtime": runtime}
    if method == "trained_cells" and "cell_model" in provenance:
        return {**provenance, "model": _trained_model(provenance)}
    model = provenance.get("model")
    if isinstance(model, dict) and model.get("schema_version") == PACKAGE_SCHEMA:
        # Here source_geometry is the actual calibration, even with an override.
        # Nest it so the shared filter for image locators cannot discard it.
        return {
            **provenance,
            "source_scale": {"calibration": provenance["source_scale"]},
            "preprocessing": _tile_settings(provenance["preprocessing"]),
        }
    return provenance
