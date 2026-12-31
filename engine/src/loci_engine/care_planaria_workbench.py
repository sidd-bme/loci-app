"""Source-bound CARE restoration and offline validation of retained intensity layers."""

from __future__ import annotations

import hashlib
import time

import numpy as np

from . import care_planaria_spec as spec
from . import runtime_windows
from .native_image import native_geometry
from .quantitative import integer
from .research_channels import validate_declarations
from .research_project import SHA_PATTERN, canonical_json, checked_id
from .research_result_context import _native_level0
from .tapenade_runtime import APPROVED_BASES, PYTHON_SHA256, RUNTIME_VERSIONS, SITE_SHA256

OPERATION = "care_planaria_restore"
PREVIEW_OPERATION = "care_planaria_preview"
KIND = "care-planaria-restoration-3d"
REQUEST = {"source_id", "source_sha256", "series", "selection", "planaria_nuclear_confirmed"}
SELECTION = {"t", "c", "z", "z_stop", "level", "x", "y", "width", "height"}
# This covers native decoding and retained-array validation in the study worker.
# The separate TensorFlow process uses its model-specific crop and runtime bounds.
WORKING_BYTES = 128 * 1024**2
NORMALIZED_UNIT = "dimensionless normalized model intensity"
RAW_UNIT = "as supplied detector values"
LAYERS = {
    "image": {"role": "predicted Laplace location", "unit": NORMALIZED_UNIT, "measured": False},
    "scale": {"role": "predicted Laplace scale", "unit": NORMALIZED_UNIT, "measured": False},
    "raw": {"role": "original detector values", "unit": RAW_UNIT, "measured": True},
}
_DTYPES = {"image": "<f4", "scale": "<f4", "raw": "<u2"}
_IDENTITY = {
    "schema": "loci.care-planaria-region/v1",
    "model_id": spec.MODEL_ID,
    "model_source": spec.MODEL_SOURCE,
    "model_archive_sha256": spec.ARCHIVE_SHA256,
    "model_members_sha256": {name: digest for name, (_, digest) in spec.MODEL_FILES.items()},
    "model_terms": spec.MODEL_TERMS,
    "model_terms_source": spec.MODEL_TERMS_SOURCE,
    "publication_doi": spec.PUBLICATION_DOI,
}
_RUNTIME = {
    "python": RUNTIME_VERSIONS["python"],
    "tensorflow": RUNTIME_VERSIONS["tensorflow"],
    "runtime_files_sha256": SITE_SHA256,
    "python_sha256": PYTHON_SHA256,
    "device": "CPU",
    "tensorflow_intra_op_threads": 2,
    "tensorflow_inter_op_threads": 1,
    "onednn": False,
}
_PREPROCESSING = {
    "method": "crop-global rounded Fiji percentile ranks; float32 lower clamp only",
    "percentiles": list(spec.NORMALIZATION_PERCENTILES),
    "tiles": 1,
    "padding": "none added; native SavedModel boundary behavior",
}
_RESTORATION = {
    "dtype": "<f4",
    "unit": NORMALIZED_UNIT,
    "scale_unit": NORMALIZED_UNIT,
    "scale_semantics": "Laplace scale, not a calibrated uncertainty interval",
    "boundary_context": "selected crop only; outside voxels excluded",
    "valid_for_measured_intensity": False,
}


def _exact(value, fields, name):
    if not isinstance(value, dict) or set(value) != set(fields):
        raise ValueError(f"Invalid CARE {name} fields")


def _digest(value):
    if not isinstance(value, str) or not SHA_PATTERN.fullmatch(value):
        raise ValueError("CARE provenance requires a SHA-256 digest")


def _array_digest(array):
    return hashlib.sha256(np.ascontiguousarray(array)).hexdigest()


def _match_fields(value, fixed, extra, name):
    _exact(value, set(fixed) | set(extra), name)
    if canonical_json({key: value[key] for key in fixed}) != canonical_json(fixed):
        raise ValueError(f"CARE {name} differs from the retained model contract")


def _indices(selection):
    _exact(selection, SELECTION, "native selection")
    for name in SELECTION:
        integer(selection[name], f"CARE {name}", 0, 2**31 - 1)
    integer(selection["level"], "CARE native level", 0, 0)
    shape = (selection["z_stop"] - selection["z"], selection["height"], selection["width"])
    spec.require_block_shape(shape)
    return shape, tuple(selection[axis] for axis in "zyx")


def _grid(source, selection, series):
    shape, origin = _indices(selection)
    metadata = source["metadata"]
    axes = metadata.get("axes", "")
    if (
        source.get("source_kind") != "native"
        or source.get("derivation") is not None
        or metadata.get("sample_semantics") != "none"
        or metadata.get("palette") is not None
        or "S" in axes
        or not all(axis in axes for axis in "ZYX")
        or type(series) is not int
        or series != metadata.get("selected_series")
    ):
        raise ValueError("CARE requires the exact original scalar native Planaria Z series")
    level = _native_level0(next(iter(metadata.get("levels", ())), None))
    if level is None or level.dimensions.s != 1:
        raise ValueError("Invalid CARE level-zero source grid")
    dimensions = level.dimensions
    for axis in ("t", "c"):
        integer(selection[axis], f"CARE {axis}", 0, getattr(dimensions, axis) - 1)
    if np.dtype(metadata["channel_dtypes"][selection["c"]]).name != "uint16":
        raise ValueError("CARE requires a native uint16 acquisition channel")
    source_shape = tuple(getattr(dimensions, axis) for axis in "zyx")
    source_geometry = native_geometry((level,), {"level": 0}, True)
    return spec.region_grid(shape, source_shape, origin, source_geometry), source_geometry


def resolve(w, request):
    """Validate the exact manual target before submitting or executing a job."""
    _exact(request, REQUEST, "source request")
    if request["planaria_nuclear_confirmed"] is not True:
        raise ValueError("Confirm low-light Planaria nuclear fluorescence on the selected channel")
    _digest(request["source_sha256"])
    source = w.project.source(checked_id(request["source_id"]), verify=True)
    if source["sha256"] != request["source_sha256"] or source.get("locator_state"):
        raise ValueError(
            "CARE requires the original registered source with the matching fingerprint"
        )
    grid, source_geometry = _grid(source, request["selection"], request["series"])
    return grid, source_geometry, w.channel_metadata(source["id"])


def run(w, request, job_id, publication_guard=None, *, preview=False):
    from .care_planaria_backend import run_care_planaria_region
    from .care_planaria_setup import installed_inputs
    from .workbench import _png, display_scalar, result_summary

    job_id = checked_id(job_id)
    _exact(request, REQUEST, "source request")
    _indices(request["selection"])
    request = dict(request, selection=dict(request["selection"]))
    target = canonical_json({"source_id": request["source_id"], "task_request": request})
    last_poll = float("-inf")

    def check(*, force=False):
        nonlocal last_poll
        now = time.monotonic()
        if not force and now - last_poll < 0.1:
            return
        last_poll = now
        if publication_guard is not None:
            publication_guard()
        job = w.project.job(job_id)
        operation = PREVIEW_OPERATION if preview else OPERATION
        if job.get("owner") is not None:
            from .agent_zoo_native import require_owned_native_job

            require_owned_native_job(job, publication_guard, operation, request)
        if job["operation"] != operation or canonical_json(job["request"]) != target:
            raise PermissionError("CARE requires the matching manual native restoration job")
        if job["state"] != "running" or job["cancel_requested"]:
            raise InterruptedError("CARE restoration cancelled")

    check(force=True)
    sample, source_geometry, channels = resolve(w, request)
    selection = request["selection"]
    image, loaded_geometry, loaded_selection = w.load_scalar(
        request["source_id"],
        selection,
        working_bytes=WORKING_BYTES,
    )
    if (
        canonical_json(loaded_geometry.to_dict()) != canonical_json(sample["output_geometry"])
        or loaded_selection != selection
    ):
        raise ValueError("CARE source geometry or selection changed before inference")
    raw = spec.require_volume(image)
    _, origin = _indices(selection)
    check(force=True)
    with installed_inputs(cancel_check=check) as (archive, runtime):
        output = run_care_planaria_region(
            raw,
            archive,
            runtime,
            source_shape_zyx=sample["source_shape_zyx"],
            origin_zyx=origin,
            source_geometry=source_geometry,
            cancel_check=check,
        )
    arrays = {"image": output.location, "scale": output.scale, "raw": raw}
    for key, value in arrays.items():
        if (
            not isinstance(value, np.ndarray)
            or value.shape != raw.shape
            or value.dtype.str != _DTYPES[key]
        ):
            raise ValueError("CARE returned an intensity layer on an invalid grid or dtype")
        if value.flags.writeable or not value.flags.c_contiguous:
            arrays[key] = np.frombuffer(value.tobytes(order="C"), dtype=value.dtype).reshape(
                value.shape
            )
    provenance = {
        "series": request["series"],
        "selection": selection,
        "geometry": sample["output_geometry"],
        "channel_metadata": channels,
        "planaria_nuclear_confirmed": True,
        "intensity_layers": {name: dict(layer) for name, layer in LAYERS.items()},
        "care_planaria": output.receipt,
        "measurement_channels": [],
        "measurements": [],
        "working_bytes": WORKING_BYTES,
        "estimated_working_bytes": int(raw.size) * 96,
        "job_id": job_id,
    }
    _validate_receipt(output.receipt, sample)
    _validate_data(provenance, arrays, raw.shape)

    def guard():
        check(force=True)
        current_sample, current_geometry, current_channels = resolve(w, request)
        if (current_sample, current_geometry, current_channels) != (
            sample,
            source_geometry,
            channels,
        ):
            raise ValueError(
                "CARE source geometry or channel declarations changed during restoration"
            )

    guard()
    if preview:
        index = raw.shape[0] // 2
        planes = {}
        for name in ("raw", "image"):
            rgb, display = display_scalar(arrays[name][index], working_bytes=WORKING_BYTES)
            planes[name] = {
                "png": _png(np.round(np.clip(rgb, 0, 1) * 255).astype(np.uint8)),
                "display": display,
            }
        return {
            "adopted": False,
            "source_id": request["source_id"],
            "source_sha256": request["source_sha256"],
            "series": request["series"],
            "selection": selection,
            "native_z_index": selection["z"] + index,
            "planes": planes,
            "care_planaria": output.receipt,
        }
    record = w.project.save_result(
        source_id=request["source_id"],
        kind=KIND,
        arrays=arrays,
        provenance=provenance,
        job_id=job_id,
        publication_guard=guard,
    )
    return {"result": result_summary(record), "measurements": []}


def _validate_receipt(receipt, sample):
    _match_fields(
        receipt,
        _IDENTITY,
        {"runtime", "sample", "measured", "preprocessing", "restoration"},
        "region receipt",
    )
    runtime = receipt["runtime"]
    base_sha = runtime.get("base_libraries_sha256") if isinstance(runtime, dict) else None
    expected = {
        **_RUNTIME,
        **runtime_windows.identity("stardist", base_sha, SITE_SHA256, PYTHON_SHA256),
    }
    _match_fields(runtime, expected, {"base_libraries_sha256"}, "runtime identity")
    if not runtime_windows.approved("stardist", base_sha, APPROVED_BASES):
        raise ValueError("CARE result has an unapproved CPU runtime identity")
    if canonical_json(receipt["sample"]) != canonical_json(sample):
        raise ValueError("CARE receipt differs from its registered native crop")
    measured = receipt["measured"]
    _match_fields(measured, {"dtype": "<u2", "unit": RAW_UNIT}, {"voxels_sha256"}, "detector input")
    pre = receipt["preprocessing"]
    _match_fields(
        pre, _PREPROCESSING, {"window_detector_values", "normalized_zyx_sha256"}, "preprocessing"
    )
    window = pre["window_detector_values"]
    if (
        not isinstance(window, list)
        or len(window) != 2
        or not all(
            type(value) in {float, int} and 0 <= value <= 65535 and int(value) == value
            for value in window
        )
        or window[0] > window[1]
    ):
        raise ValueError("Invalid CARE detector percentile window")
    restoration = receipt["restoration"]
    _match_fields(
        restoration,
        _RESTORATION,
        {"location_zyx_sha256", "scale_zyx_sha256", "output_bzyxc_sha256"},
        "normalized output",
    )
    for value in (
        measured["voxels_sha256"],
        pre["normalized_zyx_sha256"],
        restoration["location_zyx_sha256"],
        restoration["scale_zyx_sha256"],
        restoration["output_bzyxc_sha256"],
    ):
        _digest(value)


def validate_record(record):
    from .workbench import geometry_from_dict

    if (
        record.get("kind") != KIND
        or record.get("schema") != "loci.research-result/v1"
        or record.get("parent_id") is not None
    ):
        raise ValueError("Invalid immutable CARE restoration result kind or ancestry")
    checked_id(record["source_id"])
    _digest(record["source_sha256"])
    p = record["provenance"]
    _exact(
        p,
        {
            "series",
            "selection",
            "geometry",
            "channel_metadata",
            "planaria_nuclear_confirmed",
            "intensity_layers",
            "care_planaria",
            "measurement_channels",
            "measurements",
            "working_bytes",
            "estimated_working_bytes",
            "job_id",
        },
        "provenance",
    )
    shape, origin = _indices(p["selection"])
    integer(p["series"], "CARE source series", 0, 2**31 - 1)
    checked_id(p["job_id"])
    if (
        p["planaria_nuclear_confirmed"] is not True
        or p["intensity_layers"] != LAYERS
        or p["measurement_channels"] != []
        or p["measurements"] != []
        or p["working_bytes"] != WORKING_BYTES
        or p["estimated_working_bytes"] != int(np.prod(shape)) * 96
    ):
        raise ValueError("CARE derived intensities cannot declare raw measurements")
    receipt = p["care_planaria"]
    sample = receipt["sample"]
    sample = spec.region_grid(
        shape, sample["source_shape_zyx"], origin, geometry_from_dict(sample["source_geometry"])
    )
    if canonical_json(sample["output_geometry"]) != canonical_json(p["geometry"]):
        raise ValueError("CARE result geometry differs from the native crop")
    _validate_receipt(receipt, sample)
    _exact(record["arrays"], _DTYPES, "array manifest")
    for name, dtype in _DTYPES.items():
        array = record["arrays"][name]
        if array["shape"] != list(shape) or np.dtype(array["dtype"]).str != dtype:
            raise ValueError(
                "CARE intensity layers must have their original native ZYX grid and dtype"
            )


def validate_source(record, source):
    p = record["provenance"]
    sample, _ = _grid(source, p["selection"], p["series"])
    ch = p["channel_metadata"]
    names = list(source["metadata"].get("channel_names") or ["Intensity"])
    if (
        record["source_id"] != source["id"]
        or record["source_sha256"] != source["sha256"]
        or ch["source_id"] != source["id"]
        or ch["source_sha256"] != source["sha256"]
        or ch["original_names"] != names
        or canonical_json(p["care_planaria"]["sample"]) != canonical_json(sample)
    ):
        raise ValueError("CARE result differs from the registered source, series or native crop")
    integer(ch["revision"], "CARE channel declaration revision", 0, 2**31 - 1)
    validate_declarations(ch["channels"], len(names))


def _validate_data(provenance, arrays, shape):
    _exact(arrays, _DTYPES, "retained layers")
    for name, dtype in _DTYPES.items():
        array = arrays[name]
        if (
            not isinstance(array, np.ndarray)
            or array.shape != shape
            or array.dtype.str != dtype
            or not np.isfinite(array).all()
        ):
            raise ValueError(
                "CARE retained intensities disagree with their declared native grid and dtype"
            )
    if not (arrays["scale"] > 0).all():
        raise ValueError("CARE Laplace scale must be strictly positive")
    receipt = provenance["care_planaria"]
    normalized, window = spec.normalize_region(arrays["raw"])
    pre = receipt["preprocessing"]
    restoration = receipt["restoration"]
    interleaved = np.stack((arrays["image"], arrays["scale"]), axis=-1).astype("<f4", copy=False)
    if (
        receipt["measured"]["voxels_sha256"] != _array_digest(arrays["raw"])
        or pre["window_detector_values"] != list(window)
        or pre["normalized_zyx_sha256"] != _array_digest(normalized)
        or restoration["location_zyx_sha256"] != _array_digest(arrays["image"])
        or restoration["scale_zyx_sha256"] != _array_digest(arrays["scale"])
        or restoration["output_bzyxc_sha256"] != _array_digest(interleaved)
    ):
        raise ValueError("CARE retained intensities disagree with their numerical receipt")


def validate_arrays(record, arrays, *, parents=None, check=None):
    if check is not None:
        check()
    validate_record(record)
    p = record["provenance"]
    _validate_data(p, arrays, _indices(p["selection"])[0])
    if check is not None:
        check()


def validate_project_arrays(project, record, *, arrays=None, check=None, working_bytes=None):
    if (
        working_bytes is not None
        and record["provenance"]["estimated_working_bytes"] > working_bytes
    ):
        raise ValueError("CARE retained validation exceeds the working-memory budget")
    validate_record(record)
    if arrays is None:
        arrays = {
            key: project.load_array(descriptor) for key, descriptor in record["arrays"].items()
        }
    validate_arrays(record, arrays, check=check)


def validate_parents(record, results):
    validate_record(record)


def project_parents(project, record, *, check=None):
    validate_record(record)


def public_summary(record):
    p = record["provenance"]
    return {
        "care_planaria": {
            **p["care_planaria"],
            "layers": p["intensity_layers"],
            "series": p["series"],
        }
    }


def load_intensity_layer(project, result_id, revision_hash, field):
    """Read an exact retained layer for source-aligned review without inference."""
    if not isinstance(field, str) or field not in LAYERS:
        raise ValueError("Choose a registered CARE intensity layer")
    record = project.result(result_id, verify_scientific_arrays=False)
    if record["revision_hash"] != revision_hash:
        raise ValueError("The selected CARE result revision changed")
    validate_record(record)
    validate_source(record, project.source(record["source_id"]))
    arrays = {key: project.load_array(descriptor) for key, descriptor in record["arrays"].items()}
    validate_arrays(record, arrays)
    return arrays[field], record["provenance"]["geometry"], dict(LAYERS[field])
