"""Registered native-grid Tapenade execution and offline study result validation."""

from __future__ import annotations

import hashlib
import math
import time

import numpy as np

from . import runtime_windows
from . import tapenade_backend as backend
from .native_image import native_geometry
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
from .tapenade_runtime import APPROVED_BASES

KIND = "tapenade-nuclei-3d"
BUDGET = 1024**3


def _exact(value, fields, name):
    if not isinstance(value, dict) or set(value) != fields:
        raise ValueError(f"Incomplete or unsupported Tapenade {name}")


def _grid(source, request):
    metadata = source["metadata"]
    selection = request["selection"]
    level = native_scalar_level(source, request["series"], selection, "Tapenade")
    geometry = native_geometry((level,), selection, True)
    spacing = spacing_zyx_um(geometry, "Tapenade")
    backend.validate_tapenade_grid(
        selection_shape_zyx(selection), spacing, metadata["channel_dtypes"][selection["c"]]
    )
    validate_stage_positions(metadata, selection, spacing, "Tapenade")
    return geometry


def resolve(w, request):
    _exact(request, {"source_id", "source_sha256", "series", "selection"}, "source request")
    source = w.project.source(checked_id(request["source_id"]), verify=True)
    if source["sha256"] != request["source_sha256"]:
        raise ValueError("Tapenade source fingerprint changed")
    geometry = _grid(source, request)
    return geometry, w.channel_metadata(source["id"])


def _name(provenance):
    c = provenance["selection"]["c"]
    return f"{c + 1}: {provenance['channel_metadata']['channels'][c]['name']}"


def _digest(array):
    return hashlib.sha256(memoryview(np.ascontiguousarray(array)).cast("B")).hexdigest()


def run(w, request, job_id, publication_guard=None, *, preview=False):
    from .segmentation_preview import label_preview
    from .workbench import result_summary, runtime_record

    if not job_id:
        raise ValueError("Start a durable native Tapenade job")
    if preview:
        job = w.project.job(job_id)
        if (
            job["operation"] != "tapenade_preview"
            or job.get("owner") is not None
            or job["request"] != {"source_id": request["source_id"], "task_request": request}
        ):
            raise PermissionError("Start a matching manual Tapenade preview")
    last_poll = 0.0

    def cancelled(*, force=False):
        nonlocal last_poll
        now = time.monotonic()
        if force or now - last_poll >= 0.1:
            last_poll = now
            if publication_guard:
                publication_guard()
            job = w.project.job(job_id)
            if job.get("owner") is not None:
                from .agent_zoo_native import require_owned_native_job

                operation = "tapenade_preview" if preview else "tapenade_segment"
                require_owned_native_job(job, publication_guard, operation, request)
            if job["cancel_requested"] or job["state"] != "running":
                raise InterruptedError("Tapenade inference was cancelled")

    cancelled(force=True)
    geometry, channels = resolve(w, request)
    source_id = request["source_id"]
    image, loaded_geometry, selection = w.load_scalar(
        source_id, request["selection"], working_bytes=BUDGET
    )
    if geometry != loaded_geometry or selection != request["selection"]:
        raise ValueError("Native selection or geometry changed before Tapenade inference")
    image.setflags(write=False)
    labels, receipt = backend.run_tapenade(
        image, spacing_zyx_um(geometry, "Tapenade"), cancel_check=cancelled
    )

    def guard():
        cancelled(force=True)
        current_geometry, current_channels = resolve(w, request)
        if current_geometry != geometry or current_channels != channels:
            raise ValueError(
                "Native geometry or declared channels changed during Tapenade inference"
            )

    guard()
    p = {
        "series": request["series"],
        "selection": selection,
        "geometry": geometry.to_dict(),
        "channel_metadata": channels,
        "measurement_channels": [selection["c"]],
        "measurement_basis": "raw-selected-channel-values-on-result-grid",
        "tapenade": receipt,
        "working_bytes": BUDGET,
        "estimated_working_bytes": image.size * 96,
        "runtime": runtime_record(),
        "job_id": job_id,
    }
    _check_receipt(p, image.dtype)
    if (
        labels.dtype != np.uint32
        or labels.shape != image.shape
        or _digest(labels) != receipt["output_sha256"]
    ):
        raise ValueError("Tapenade label bytes differ from the executed model receipt")
    if _digest(image) != receipt["input_voxel_sha256"]:
        raise ValueError("Tapenade model input differs from the raw measurement volume")
    if preview:
        return label_preview(request, geometry, receipt, image, {"Nuclei": labels})
    rows = measure_objects(labels, geometry, {_name(p): image}, working_bytes=BUDGET)
    p["measurements"] = rows
    guard()
    record = w.project.save_result(
        source_id=source_id,
        kind=KIND,
        arrays={"image": image, "labels": labels},
        provenance=p,
        job_id=job_id,
        publication_guard=guard,
    )
    return {"result": result_summary(record), "measurements": rows[:1000]}


def _check_receipt(p, dtype):
    r = p["tapenade"]
    identity = {
        "model_id": backend.MODEL_ID,
        "model_version": "Zenodo 14748083",
        "model_source": "https://doi.org/10.5281/zenodo.14748083",
        "model_license": "CC-BY-4.0",
        "weights_sha256": backend.MODEL_FILES["weights_best.h5"][1],
        "archive_sha256": backend.ARCHIVE_SHA256,
        "runtime": backend.RUNTIME_VERSIONS,
        **runtime_windows.identity(
            "stardist",
            r.get("base_libraries_sha256") if isinstance(r, dict) else None,
            backend.SITE_SHA256,
            backend.PYTHON_SHA256,
        ),
        "shape_zyx": list(selection_shape_zyx(p["selection"])),
        "input_dtype": np.dtype(dtype).str,
        "output_dtype": "uint32",
    }
    _exact(
        r,
        set(identity)
        | {"base_libraries_sha256", "input_voxel_sha256", "output_sha256", "parameters"},
        "model receipt",
    )
    if not runtime_windows.approved("stardist", r["base_libraries_sha256"], APPROVED_BASES) or any(
        r[k] != v for k, v in identity.items()
    ):
        raise ValueError("Tapenade model/runtime identity or native dimensions disagree")
    for key in ("input_voxel_sha256", "output_sha256"):
        if not isinstance(r[key], str) or not SHA_PATTERN.fullmatch(r[key]):
            raise ValueError("Invalid Tapenade voxel fingerprint")
    geometry = Geometry(**p["geometry"])
    spacing = spacing_zyx_um(geometry, "Tapenade")
    shape = r["shape_zyx"]
    backend.validate_tapenade_grid(shape, spacing, dtype)
    parameters = {
        "axes": "ZYX",
        "spacing_um_zyx": list(spacing),
        "normalization": "global 1st and 99.8th percentiles, linear float32, clipped [0,1]",
        "prob_thresh": 0.465262536359377,
        "nms_thresh": 0.30000000000000004,
        "n_tiles": [1, *[max(1, min(4, n // 64)) for n in shape[1:]]],
        "seed": 0,
        "device": "CPU",
    }
    _exact(r["parameters"], set(parameters) | {"percentile_window"}, "parameters")
    if any(canonical_json(r["parameters"][k]) != canonical_json(v) for k, v in parameters.items()):
        raise ValueError("Tapenade settings disagree with certified CPU execution")
    window = r["parameters"]["percentile_window"]
    if (
        not isinstance(window, list)
        or len(window) != 2
        or not all(type(v) in (int, float) and np.isfinite(v) for v in window)
        or not window[0] < window[1]
    ):
        raise ValueError("Invalid Tapenade normalization window")


def validate_record(record):
    p = record["provenance"]
    if (
        record.get("schema") != "loci.research-result/v1"
        or record.get("kind") != KIND
        or record.get("parent_id") is not None
        or set(record["arrays"]) != {"image", "labels"}
        or "tapenade" not in p
    ):
        raise ValueError("Invalid immutable Tapenade result")
    _exact(
        p,
        {
            "series",
            "selection",
            "geometry",
            "channel_metadata",
            "measurement_channels",
            "measurement_basis",
            "tapenade",
            "working_bytes",
            "estimated_working_bytes",
            "runtime",
            "job_id",
            "measurements",
        },
        "provenance",
    )
    s = p["selection"]
    _exact(s, SELECTION, "selection")
    shape = list(selection_shape_zyx(s))
    arrays = record["arrays"]
    if (
        any(d["shape"] != shape for d in arrays.values())
        or arrays["labels"]["dtype"] != "uint32"
        or p["measurement_channels"] != [s["c"]]
        or p["working_bytes"] != BUDGET
        or p["estimated_working_bytes"] != int(np.prod(shape)) * 96
        or p["measurement_basis"] != "raw-selected-channel-values-on-result-grid"
    ):
        raise ValueError("Invalid Tapenade raw measurement grid")
    checked_id(p["job_id"])
    _check_receipt(p, arrays["image"]["dtype"])


def validate_parents(record, results):
    validate_record(record)


def project_parents(project, record, *, check=None):
    validate_record(record)


def validate_source(record, source):
    p = record["provenance"]
    geom = _grid(source, p)
    ch = p["channel_metadata"]
    names = source["metadata"]["channel_names"]
    if (
        record["source_id"] != source["id"]
        or record["source_sha256"] != source["sha256"]
        or ch["source_id"] != source["id"]
        or ch["source_sha256"] != source["sha256"]
        or ch["original_names"] != names
        or canonical_json(geom.to_dict()) != canonical_json(p["geometry"])
        or np.dtype(record["arrays"]["image"]["dtype"])
        != np.dtype(source["metadata"]["channel_dtypes"][p["selection"]["c"]])
    ):
        raise ValueError("Tapenade result differs from its registered source grid or channel")
    validate_declarations(ch["channels"], len(names))


def validate_arrays(record, arrays, *, parents=None, check=None):
    validate_record(record)
    if check:
        check()
    p = record["provenance"]
    r = p["tapenade"]
    _exact(arrays, {"image", "labels"}, "arrays")
    for name, key in (("image", "input_voxel_sha256"), ("labels", "output_sha256")):
        arr = arrays[name]
        if (
            not isinstance(arr, np.ndarray)
            or list(arr.shape) != r["shape_zyx"]
            or arr.dtype != np.dtype(record["arrays"][name]["dtype"])
            or _digest(arr) != r[key]
        ):
            raise ValueError("Retained native voxels disagree with the Tapenade execution receipt")
    if (
        np.percentile(arrays["image"].astype(np.float64, copy=False), [1, 99.8]).tolist()
        != r["parameters"]["percentile_window"]
    ):
        raise ValueError("Tapenade retained raw volume has a different normalization window")
    rows = measure_objects(
        arrays["labels"],
        Geometry(**p["geometry"]),
        {_name(p): arrays["image"]},
        working_bytes=BUDGET,
    )

    # The serialized project retains every raw source value and integer label.
    # Permit platform roundoff in linear algebra (principal radii, world geometry).
    def equal(a, b):
        if isinstance(a, dict):
            return (
                isinstance(b, dict) and a.keys() == b.keys() and all(equal(a[k], b[k]) for k in a)
            )
        if isinstance(a, list):
            return (
                isinstance(b, list)
                and len(a) == len(b)
                and all(equal(x, y) for x, y in zip(a, b, strict=True))
            )
        if isinstance(a, float):
            return type(b) in (int, float) and math.isclose(a, b, rel_tol=1e-12, abs_tol=1e-12)
        return type(a) is type(b) and a == b

    if not equal(rows, p["measurements"]) or any(
        row["intensity"] != saved["intensity"]
        for row, saved in zip(rows, p["measurements"], strict=True)
    ):
        raise ValueError("Tapenade object measurements disagree with immutable raw voxels")
    if check:
        check()


def validate_project_arrays(project, record, *, arrays=None, check=None, working_bytes=None):
    validate_record(record)
    if (
        working_bytes is not None
        and record["provenance"]["estimated_working_bytes"] > working_bytes
    ):
        raise ValueError("Tapenade retained validation exceeds the working-memory budget")
    if arrays is None:
        arrays = {k: project.load_array(d) for k, d in record["arrays"].items()}
    validate_arrays(record, arrays, check=check)


def public_summary(record):
    return {"tapenade": record["provenance"]["tapenade"]}
