"""Registered native-grid Tapenade execution and offline study result validation."""

from __future__ import annotations

import hashlib
import math
import time

import numpy as np

from . import tapenade_backend as backend
from .native_image import native_geometry
from .quantitative import Geometry, integer, measure_objects
from .research_channels import validate_declarations
from .research_project import SHA_PATTERN, canonical_json, checked_id
from .research_result_context import _native_level0
from .tapenade_runtime import APPROVED_BASES

KIND = "tapenade-nuclei-3d"
SELECTION = {"t", "c", "z", "z_stop", "level", "x", "y", "width", "height"}
BUDGET = 1024**3


def _exact(value, fields, name):
    if not isinstance(value, dict) or set(value) != fields:
        raise ValueError(f"Incomplete or unsupported Tapenade {name}")


def _spacing(geometry):
    scale = {"nm": 0.001, "um": 1, "mm": 1000, "m": 1_000_000}.get(geometry.unit)
    if scale is None or geometry.axes != "ZYX":
        raise ValueError("Tapenade requires calibrated native ZYX")
    return tuple(v * scale for v in geometry.orthogonal_spacing())


def _shape(s):
    return (s["z_stop"] - s["z"], s["height"], s["width"])


def _grid(source, request):
    metadata = source["metadata"]
    if (
        source.get("source_kind") != "native"
        or source.get("derivation") is not None
        or metadata.get("sample_semantics") != "none"
        or metadata.get("palette") is not None
        or "S" in metadata["axes"]
        or "Z" not in metadata["axes"]
        or type(request["series"]) is not int
        or request["series"] != metadata["selected_series"]
    ):
        raise ValueError("Tapenade requires an original scalar native series with a Z axis")
    level = _native_level0(metadata["levels"][0])
    if level is None or level.dimensions.s != 1:
        raise ValueError("Invalid scalar acquisition grid")
    s = request["selection"]
    _exact(s, SELECTION, "selection")
    dims = level.dimensions
    for name in ("x", "y", "z", "t", "c"):
        integer(s[name], name, 0, getattr(dims, name) - 1)
    integer(s["level"], "native level", 0, 0)
    for size, axis in (("width", "x"), ("height", "y")):
        integer(s[size], size, 1, getattr(dims, axis) - s[axis])
    integer(s["z_stop"], "z_stop", s["z"] + 1, dims.z)
    geom = native_geometry((level,), s, True)
    spacing = _spacing(geom)
    backend.validate_tapenade_grid(_shape(s), spacing, metadata["channel_dtypes"][s["c"]])
    # OME stage coordinates do not specify a pixel anchor. Differences may
    # corroborate the regular grid or contradict it; they never set its origin.
    stage = {}
    for item in metadata.get("plane_positions", []):
        z = item["z"]
        if item["t"] == s["t"] and item["c"] == s["c"] and s["z"] <= z < s["z_stop"]:
            for axis, (raw, value) in enumerate(
                zip(item["position_xyz"], item["position_micrometres_xyz"], strict=True)
            ):
                if raw is not None and value is None:
                    raise ValueError(
                        "Tapenade requires physical units on declared OME plane positions"
                    )
                if value is not None:
                    stage.setdefault(axis, []).append((z, value))
    for axis, values in stage.items():
        values.sort()
        for (z0, a), (z1, b) in zip(values, values[1:], strict=False):
            expected = 0 if axis < 2 else (z1 - z0) * spacing[0]
            if axis == 2 and b < a:
                raise ValueError("Descending OME Z positions are unsupported by this Tapenade grid")
            if not np.isclose(b - a, expected, atol=1e-6, rtol=0):
                raise ValueError("OME plane positions disagree with the declared native ZYX grid")
    return geom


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


def run(w, request, job_id, publication_guard=None):
    from .workbench import result_summary, runtime_record

    if not job_id:
        raise ValueError("Start a durable native Tapenade job")
    geometry, channels = resolve(w, request)
    source_id = request["source_id"]
    last_poll = 0.0

    def cancelled(*, force=False):
        nonlocal last_poll
        now = time.monotonic()
        if force or now - last_poll >= 0.1:
            last_poll = now
            if publication_guard:
                publication_guard()
            if w.project.job(job_id)["cancel_requested"]:
                raise InterruptedError("Tapenade inference was cancelled")

    cancelled(force=True)
    image, loaded_geometry, selection = w.load_scalar(
        source_id, request["selection"], working_bytes=BUDGET
    )
    if geometry != loaded_geometry or selection != request["selection"]:
        raise ValueError("Native selection or geometry changed before Tapenade inference")
    image.setflags(write=False)
    labels, receipt = backend.run_tapenade(image, _spacing(geometry), cancel_check=cancelled)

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
        "runtime_files_sha256": backend.SITE_SHA256,
        "python_sha256": backend.PYTHON_SHA256,
        "shape_zyx": list(_shape(p["selection"])),
        "input_dtype": np.dtype(dtype).str,
        "output_dtype": "uint32",
    }
    _exact(
        r,
        set(identity)
        | {"base_libraries_sha256", "input_voxel_sha256", "output_sha256", "parameters"},
        "model receipt",
    )
    if r["base_libraries_sha256"] not in APPROVED_BASES or any(
        r[k] != v for k, v in identity.items()
    ):
        raise ValueError("Tapenade model/runtime identity or native dimensions disagree")
    for key in ("input_voxel_sha256", "output_sha256"):
        if not isinstance(r[key], str) or not SHA_PATTERN.fullmatch(r[key]):
            raise ValueError("Invalid Tapenade voxel fingerprint")
    geometry = Geometry(**p["geometry"])
    spacing = _spacing(geometry)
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
    shape = list(_shape(s))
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
