"""Manual PlantSeg execution with native-context provenance and immutable crop results."""

from __future__ import annotations

import math
import time
from dataclasses import dataclass

import numpy as np

from .indexed_portability import equal_measurements
from .native_image import native_geometry
from .plantseg_multicut import DECODER_COMMIT, DECODER_PACKAGES, PlantCells
from .plantseg_ovules import (
    DS2_SPACING,
    MODEL_SPACING,
    digest,
    predict_plantseg_boundaries,
    preflight,
    validate_boundary_receipt,
)
from .quantitative import Geometry, measure_objects
from .research_channels import validate_declarations
from .research_native_volume import (
    SELECTION,
    native_scalar_level,
    selection_shape_zyx,
    spacing_zyx_um,
    validate_stage_positions,
)
from .research_project import SHA_PATTERN, canonical_json, checked_id

KIND = "plantseg-cells-3d"
OPERATION = "plantseg_segment"
REQUEST = {"source_id", "source_sha256", "series", "selection"}
HALO = 8
CPU_BUDGET = 2 * 1024**3
MEASUREMENTS_SCOPE = "analysis-crop-only"
MEASUREMENT_BASIS = "raw-selected-channel-values-on-result-grid"
MEASUREMENT_BYTES_PER_VOXEL = 96
DECODER_IDENTITY = {
    "schema": "loci.plantseg-multicut/v1",
    "panseg_commit": DECODER_COMMIT,
    "runtime": DECODER_PACKAGES,
    "watershed": {
        "stacked": True,
        "threshold": 0.5,
        "sigma_seeds": 2.0,
        "sigma_weights": 0.0,
        "min_size": 50,
        "threads": 2,
    },
    "multicut": {"solver": "Kernighan-Lin", "beta": 0.5, "post_minsize": 50},
    "background_policy": "swap largest partition with zero after four-corner exterior check",
    "output_axes": "ZYX",
    "output_kind": "cell-instance-labels",
}


@dataclass(frozen=True)
class NativeContext:
    selection: dict
    geometry: Geometry
    context_selection: dict
    context_geometry: Geometry
    grid: dict

    @property
    def crop_in_context(self):
        bounds, _ = _crop_and_halo(self.selection, self.context_selection)
        return bounds


def _exact(value, keys, name):
    if not isinstance(value, dict) or set(value) != keys:
        raise ValueError(f"Invalid PlantSeg {name}")


def _canonical_spacing(geometry):
    actual = spacing_zyx_um(geometry, "PlantSeg")
    for canonical in (MODEL_SPACING, DS2_SPACING):
        if all(
            math.isclose(value, target, rel_tol=0, abs_tol=1e-9)
            for value, target in zip(actual, canonical, strict=True)
        ):
            return canonical
    raise ValueError("Unsupported PlantSeg calibration; use the ds1x or registered ds2x grid")


def _crop_and_halo(selection, context):
    starts = (selection["z"], selection["y"], selection["x"])
    low = (context["z"], context["y"], context["x"])
    shape = selection_shape_zyx(selection)
    context_shape = selection_shape_zyx(context)
    offsets = [a - b for a, b in zip(starts, low, strict=True)]
    crop = [[offset, offset + size] for offset, size in zip(offsets, shape, strict=True)]
    halo = [[a, size - b] for (a, b), size in zip(crop, context_shape, strict=True)]
    if any(not 0 <= n <= HALO for side in halo for n in side) or min(shape) < 1:
        raise ValueError("PlantSeg crop is outside the retained inference context")
    return crop, halo


def _native_context(source, request):
    selection = request["selection"]
    level = native_scalar_level(source, request["series"], selection, "PlantSeg")
    dims = level.dimensions
    x, y = max(0, selection["x"] - HALO), max(0, selection["y"] - HALO)
    context = {
        **selection,
        "z": max(0, selection["z"] - HALO),
        "z_stop": min(dims.z, selection["z_stop"] + HALO),
        "x": x,
        "y": y,
        "width": min(dims.x, selection["x"] + selection["width"] + HALO) - x,
        "height": min(dims.y, selection["y"] + selection["height"] + HALO) - y,
    }
    context_geometry = native_geometry((level,), context, True)
    metadata = source["metadata"]
    grid = preflight(
        selection_shape_zyx(context),
        metadata["channel_dtypes"][selection["c"]],
        _canonical_spacing(context_geometry),
    )
    validate_stage_positions(
        metadata, context, spacing_zyx_um(context_geometry, "PlantSeg"), "PlantSeg"
    )
    return NativeContext(
        selection,
        native_geometry((level,), selection, True),
        context,
        context_geometry,
        grid,
    )


def resolve(w, request, *, verify=True, check=None):
    _exact(request, REQUEST, "request")
    source = w.project.source(checked_id(request["source_id"]), verify=verify, check=check)
    if request["source_sha256"] != source["sha256"]:
        raise ValueError("PlantSeg source fingerprint changed")
    return _native_context(source, request), w.channel_metadata(source["id"])


def _active_job(job, request, publication_guard=None, *, preview=False):
    operation = "plantseg_preview" if preview else OPERATION
    if job.get("owner") is not None:
        from .agent_zoo_native import require_owned_native_job

        require_owned_native_job(job, publication_guard, operation, request)
    if job["operation"] != operation or job["request"] != {
        "source_id": request["source_id"],
        "task_request": request,
    }:
        raise PermissionError("PlantSeg requires a matching manually selected model job")
    if job["cancel_requested"] or job["state"] != "running":
        raise InterruptedError("PlantSeg job stopped before result publication")


def _name(provenance):
    channel = provenance["selection"]["c"]
    return f"{channel + 1}: {provenance['channel_metadata']['channels'][channel]['name']}"


def _measure(labels, image, p, working_bytes):
    return measure_objects(
        labels, Geometry(**p["geometry"]), {_name(p): image}, working_bytes=working_bytes
    )


def _check_measurements(actual, expected, name):
    if not equal_measurements(actual, expected):
        raise ValueError(f"PlantSeg {name} disagree with immutable raw crop voxels")


def _predict(raw, spacing, check):
    from .plantseg_assets import trusted_checkpoint

    return predict_plantseg_boundaries(
        raw,
        spacing_zyx_um=spacing,
        checkpoint=trusted_checkpoint(cancel_check=check),
        cancel_check=check,
    )


def run(w, request, job_id, publication_guard=None, *, preview=False):
    from .plantseg_decoder_runtime import run_plantseg_decoder
    from .segmentation_preview import label_preview
    from .workbench import result_summary, runtime_record

    if not job_id:
        raise ValueError("Start a durable native PlantSeg job")
    last_poll = -math.inf

    def check(*, force=False):
        nonlocal last_poll
        now = time.monotonic()
        if force or now - last_poll >= 0.1:
            last_poll = now
            if publication_guard:
                publication_guard()
            _active_job(
                w.project.job(checked_id(job_id)), request, publication_guard, preview=preview
            )

    check(force=True)
    plan, channels = resolve(w, request, check=check)
    source_id = request["source_id"]
    raw, geometry, selection = w.load_scalar(
        source_id, plan.context_selection, working_bytes=CPU_BUDGET, check=check
    )
    if (
        geometry != plan.context_geometry
        or selection != plan.context_selection
        or list(raw.shape) != plan.grid["native_shape_zyx"]
        or raw.dtype.str != plan.grid["input_dtype"]
    ):
        raise ValueError("Native context or geometry changed before PlantSeg inference")
    raw.setflags(write=False)
    spacing = plan.grid["spacing_zyx_um"]
    prediction = _predict(raw, spacing, check)
    check(force=True)
    cells = run_plantseg_decoder(
        prediction,
        raw,
        spacing_zyx_um=spacing,
        crop_zyx=plan.crop_in_context,
        cancel_check=check,
    )
    if (
        not isinstance(cells, PlantCells)
        or cells.labels.dtype != np.dtype("<u4")
        or cells.labels.shape != selection_shape_zyx(request["selection"])
        or cells.receipt.get("boundary") != prediction.receipt
        or prediction.receipt["raw_sha256"] != digest(raw)
        or prediction.receipt["boundary_sha256"] != digest(prediction.probabilities)
    ):
        raise ValueError("PlantSeg returned an unbound native cell prediction")
    image = np.array(raw[tuple(slice(a, b) for a, b in plan.crop_in_context)], copy=True, order="C")
    image.setflags(write=False)

    def guard():
        check(force=True)
        # save_result verifies the source bytes on both sides of artifact staging.
        if resolve(w, request, verify=False) != (plan, channels):
            raise ValueError(
                "Native source geometry or channel declarations changed during PlantSeg"
            )

    guard()
    p = {
        "series": request["series"],
        "selection": plan.selection,
        "geometry": plan.geometry.to_dict(),
        "channel_metadata": channels,
        "measurement_channels": [plan.selection["c"]],
        "measurement_basis": MEASUREMENT_BASIS,
        "working_bytes": CPU_BUDGET,
        "estimated_working_bytes": image.size * MEASUREMENT_BYTES_PER_VOXEL,
        "runtime": runtime_record(),
        "job_id": job_id,
        "plantseg": {
            "schema": "loci.plantseg-study/v1",
            "context_selection": plan.context_selection,
            "context_geometry": plan.context_geometry.to_dict(),
            "measurements_scope": MEASUREMENTS_SCOPE,
            "decoder": cells.receipt,
        },
    }
    if preview:
        if resolve(w, request, verify=True, check=check) != (plan, channels):
            raise ValueError("PlantSeg native context changed during preview")
        return label_preview(request, plan.geometry, p["plantseg"], image, {"Cells": cells.labels})
    rows = _measure(cells.labels, image, p, CPU_BUDGET)
    channel = _name(p)
    _check_measurements(
        [
            {
                "label": row["label"],
                "voxel_count": row["voxel_count"],
                "volume_um3": float(row["voxel_count"] * math.prod(spacing)),
                "raw_sum": row["intensity"][channel]["sum"],
                "raw_mean": row["intensity"][channel]["mean"],
            }
            for row in rows
        ],
        cells.measurements,
        "decoder measurements",
    )
    p["measurements"] = rows
    guard()
    record = w.project.save_result(
        source_id=source_id,
        kind=KIND,
        arrays={"image": image, "labels": cells.labels},
        provenance=p,
        job_id=job_id,
        publication_guard=guard,
    )
    return {"result": result_summary(record), "measurements": rows[:1000]}


def _check_decoder(receipt, grid, crop):
    from . import cpu_torch, runtime_windows
    from .plantseg_decoder_runtime import validate_runtime_distribution

    _exact(
        receipt,
        set(DECODER_IDENTITY)
        | {
            "boundary",
            "runtime_distribution",
            "background_component",
            "background_corners_of_eight",
            "crop_in_context_zyx",
            "labels_sha256",
            "raw_crop_sha256",
            "object_count",
        },
        "decoder receipt",
    )
    if any(canonical_json(receipt[k]) != canonical_json(v) for k, v in DECODER_IDENTITY.items()):
        raise ValueError("PlantSeg decoder identity or settings disagree")
    validate_runtime_distribution(receipt["runtime_distribution"])
    validate_boundary_receipt(receipt["boundary"], grid)
    windows = receipt["runtime_distribution"]["platform"] == runtime_windows.PLATFORM
    expected = cpu_torch.WINDOWS if windows else cpu_torch.BASE
    if receipt["boundary"]["runtime"]["torch"] != expected[0]:
        raise ValueError("PlantSeg boundary runtime disagrees with the decoder platform")
    if (
        receipt["crop_in_context_zyx"] != crop
        or type(receipt["object_count"]) is not int
        or receipt["object_count"] < 0
        or type(receipt["background_component"]) is not int
        or not 0 <= receipt["background_component"] <= np.iinfo(np.uint32).max
        or type(receipt["background_corners_of_eight"]) is not int
        or not 4 <= receipt["background_corners_of_eight"] <= 8
    ):
        raise ValueError("PlantSeg decoder crop or background evidence disagrees")
    for key in ("labels_sha256", "raw_crop_sha256"):
        if not isinstance(receipt[key], str) or not SHA_PATTERN.fullmatch(receipt[key]):
            raise ValueError("Invalid PlantSeg crop voxel fingerprint")


def validate_record(record):
    p = record["provenance"]
    arrays = record["arrays"]
    if (
        record.get("schema") != "loci.research-result/v1"
        or record.get("kind") != KIND
        or record.get("parent_id") is not None
        or set(arrays) != {"image", "labels"}
    ):
        raise ValueError("Invalid immutable PlantSeg result")
    _exact(
        p,
        {
            "series",
            "selection",
            "geometry",
            "channel_metadata",
            "measurement_channels",
            "measurement_basis",
            "working_bytes",
            "estimated_working_bytes",
            "runtime",
            "job_id",
            "plantseg",
            "measurements",
        },
        "provenance",
    )
    model = p["plantseg"]
    _exact(
        model,
        {"schema", "context_selection", "context_geometry", "measurements_scope", "decoder"},
        "study binding",
    )
    context = model["context_selection"]
    selection = p["selection"]
    for region in (selection, context):
        _exact(region, SELECTION, "selection")
        if any(type(value) is not int or value < 0 for value in region.values()):
            raise ValueError("Invalid PlantSeg selection")
    shape = selection_shape_zyx(selection)
    if (
        any(context[k] != selection[k] for k in ("t", "c", "level"))
        or selection["level"] != 0
        or any(descriptor["shape"] != list(shape) for descriptor in arrays.values())
        or arrays["labels"]["dtype"] != "uint32"
        or p["measurement_channels"] != [selection["c"]]
        or p["measurement_basis"] != MEASUREMENT_BASIS
        or p["working_bytes"] != CPU_BUDGET
        or p["estimated_working_bytes"] != math.prod(shape) * MEASUREMENT_BYTES_PER_VOXEL
        or model["schema"] != "loci.plantseg-study/v1"
        or model["measurements_scope"] != MEASUREMENTS_SCOPE
    ):
        raise ValueError("Invalid PlantSeg native crop or measurement scope")
    checked_id(p["job_id"])
    crop, _ = _crop_and_halo(selection, context)
    grid = preflight(
        selection_shape_zyx(context),
        arrays["image"]["dtype"],
        _canonical_spacing(Geometry(**model["context_geometry"])),
    )
    receipt = model["decoder"]
    _check_decoder(receipt, grid, crop)
    rows = p["measurements"]
    if (
        not isinstance(rows, list)
        or receipt["object_count"] != len(rows)
        or any(
            not isinstance(row, dict) or type(row.get("touches_crop_border")) is not bool
            for row in rows
        )
    ):
        raise ValueError("PlantSeg object count or crop border flags disagree with measurements")


def validate_parents(record, _results):
    validate_record(record)


def project_parents(_project, record, *, check=None):
    validate_record(record)
    if check:
        check()


def validate_source(record, source):
    p = record["provenance"]
    plan = _native_context(source, p)
    ch = p["channel_metadata"]
    names = source["metadata"]["channel_names"]
    if (
        record["source_id"] != source["id"]
        or record["source_sha256"] != source["sha256"]
        or ch["source_id"] != source["id"]
        or ch["source_sha256"] != source["sha256"]
        or ch["original_names"] != names
        or canonical_json(plan.geometry.to_dict()) != canonical_json(p["geometry"])
        or plan.context_selection != p["plantseg"]["context_selection"]
        or canonical_json(plan.context_geometry.to_dict())
        != canonical_json(p["plantseg"]["context_geometry"])
        or plan.grid["input_dtype"] != np.dtype(record["arrays"]["image"]["dtype"]).str
    ):
        raise ValueError("PlantSeg study result differs from its registered source and halo")
    validate_declarations(ch["channels"], len(names))


def validate_arrays(record, arrays, *, parents=None, check=None, working_bytes=CPU_BUDGET):
    validate_record(record)
    if check:
        check()
    p = record["provenance"]
    receipt = p["plantseg"]["decoder"]
    _exact(arrays, {"image", "labels"}, "arrays")
    for name, sha in (("image", "raw_crop_sha256"), ("labels", "labels_sha256")):
        array = arrays[name]
        descriptor = record["arrays"][name]
        if (
            not isinstance(array, np.ndarray)
            or list(array.shape) != descriptor["shape"]
            or array.dtype != np.dtype(descriptor["dtype"])
            or digest(array) != receipt[sha]
        ):
            raise ValueError("Retained PlantSeg crop voxels disagree with the execution receipt")
    rows = _measure(arrays["labels"], arrays["image"], p, working_bytes)
    _check_measurements(rows, p["measurements"], "saved measurements")
    if check:
        check()


def validate_project_arrays(project, record, *, arrays=None, check=None, working_bytes=None):
    required = record["provenance"]["estimated_working_bytes"]
    budget = CPU_BUDGET if working_bytes is None else min(working_bytes, CPU_BUDGET)
    if budget < required:
        raise ValueError("PlantSeg retained validation exceeds the working-memory budget")
    if arrays is None:
        arrays = {name: project.load_array(d) for name, d in record["arrays"].items()}
    validate_arrays(record, arrays, check=check, working_bytes=budget)


def public_summary(record):
    from .plantseg_decoder_runtime import MODEL_ID

    p = record["provenance"]
    model = p["plantseg"]
    decoder = model["decoder"]
    boundary = decoder["boundary"]
    _, halo = _crop_and_halo(p["selection"], model["context_selection"])
    return {
        "plantseg": {
            "model_id": MODEL_ID,
            "weights_sha256": boundary["weights_sha256"],
            "series": p["series"],
            "context_selection": model["context_selection"],
            "crop_in_context_zyx": decoder["crop_in_context_zyx"],
            "halo_zyx": halo,
            "spacing_zyx_um": boundary["grid"]["spacing_zyx_um"],
            "model_spacing_zyx_um": boundary["grid"]["model_spacing_zyx_um"],
            "boundary_sha256": boundary["boundary_sha256"],
            "decoder_commit": decoder["panseg_commit"],
            "measurements_scope": model["measurements_scope"],
            "crop_boundary_object_count": sum(
                row["touches_crop_border"] for row in p["measurements"]
            ),
        }
    }
