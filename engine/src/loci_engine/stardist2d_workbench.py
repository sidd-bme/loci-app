"""Registered native-grid StarDist 2D execution, preview, and offline study result validation."""

from __future__ import annotations

import hashlib
import math
import time

import numpy as np

from . import runtime_windows
from . import stardist2d_backend as backend
from .native_image import native_geometry
from .quantitative import Geometry, integer, measure_objects
from .render import _display_float, png_data_url, render_overlay_rgb
from .research_channels import validate_declarations
from .research_project import SHA_PATTERN, canonical_json, checked_id
from .research_result_context import _native_level0
from .tapenade_runtime import APPROVED_BASES

KIND = "stardist-nuclei-2d"
SELECTION = {"t", "c", "z", "level", "x", "y", "width", "height"}
REQUEST_KEYS = {"source_id", "source_sha256", "series", "selection", "prob_thresh", "nms_thresh"}
BUDGET = 1024**3


def _exact(value, fields, name):
    if not isinstance(value, dict) or set(value) != fields:
        raise ValueError(f"Incomplete or unsupported StarDist 2D {name}")


def _shape(s):
    return (s["height"], s["width"])


def _grid(source, request):
    metadata = source["metadata"]
    if (
        source.get("source_kind") != "native"
        or source.get("derivation") is not None
        or metadata.get("sample_semantics") != "none"
        or metadata.get("palette") is not None
        or "S" in metadata["axes"]
        or type(request["series"]) is not int
        or request["series"] != metadata["selected_series"]
    ):
        raise ValueError("StarDist 2D requires an original scalar native fluorescence image")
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
    geom = native_geometry((level,), s, False)
    if geom.axes != "YX":
        raise ValueError("StarDist 2D requires a native YX plane")
    backend.validate_stardist2d_grid(_shape(s), metadata["channel_dtypes"][s["c"]])
    return geom


def resolve(w, request):
    if not isinstance(request, dict) or set(request) - {"model_id"} != REQUEST_KEYS:
        raise ValueError("Incomplete or unsupported StarDist 2D source request")
    model = backend.checkpoint(request.get("model_id", backend.MODEL_ID))
    prob, nms = backend.validate_stardist2d_thresholds(
        request["prob_thresh"], request["nms_thresh"]
    )
    source = w.project.source(checked_id(request["source_id"]), verify=True)
    if source["sha256"] != request["source_sha256"]:
        raise ValueError("StarDist 2D source fingerprint changed")
    geometry = _grid(source, request)
    return geometry, w.channel_metadata(source["id"]), (model.model_id, prob, nms)


def _name(provenance):
    c = provenance["selection"]["c"]
    return f"{c + 1}: {provenance['channel_metadata']['channels'][c]['name']}"


def _digest(array):
    return hashlib.sha256(memoryview(np.ascontiguousarray(array)).cast("B")).hexdigest()


def _cancellation_poller(w, job_id, publication_guard, operation, request):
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

                require_owned_native_job(job, publication_guard, operation, request)
            if job["cancel_requested"] or job["state"] != "running":
                raise InterruptedError("StarDist 2D inference was cancelled")

    return cancelled


def _preview_overlay_data_url(image: np.ndarray, labels: np.ndarray, window: list[float]) -> str:
    normalized = _display_float(image, display_bounds=(window[0], window[1]))
    overlay = render_overlay_rgb(normalized, labels, max_edge=1024)
    return png_data_url(overlay)


def _infer(image, settings, cancelled, geometry):
    model_id, prob, nms = settings
    labels, receipt = backend.run_stardist2d(
        image, model_id=model_id, prob_thresh=prob, nms_thresh=nms, cancel_check=cancelled
    )
    cancelled(force=True)
    _check_receipt(receipt, image.dtype, image.shape, geometry)
    params = receipt["parameters"]
    if (receipt["model_id"], params["prob_thresh"], params["nms_thresh"]) != settings:
        raise ValueError("StarDist 2D receipt differs from the requested model or thresholds")
    if (
        labels.dtype != np.uint32
        or labels.shape != image.shape
        or _digest(labels) != receipt["output_sha256"]
    ):
        raise ValueError("StarDist 2D label bytes differ from the executed model receipt")
    if _digest(image) != receipt["input_pixel_sha256"]:
        raise ValueError("StarDist 2D model input differs from the raw measurement plane")
    return labels, receipt


def preview(w, request, job_id, publication_guard=None):
    """Run non-adopted StarDist 2D preview/pilot on an exact native 2D region."""
    if not job_id:
        raise ValueError("Start a cancellable native StarDist 2D preview job")
    cancelled = _cancellation_poller(w, job_id, publication_guard, "stardist2d_preview", request)
    cancelled(force=True)
    geometry, _channels, settings = resolve(w, request)
    source_id = request["source_id"]
    image, loaded_geometry, selection = w.load_scalar(
        source_id, request["selection"], working_bytes=BUDGET
    )
    if geometry != loaded_geometry or selection != request["selection"]:
        raise ValueError("Native selection or geometry changed before StarDist 2D preview")
    image.setflags(write=False)
    labels, receipt = _infer(image, settings, cancelled, geometry)
    object_count = int(len(np.unique(labels)) - (1 if np.any(labels == 0) else 0))
    foreground_pixels = int(np.count_nonzero(labels))
    return {
        "source_id": source_id,
        "source_sha256": request["source_sha256"],
        "series": request["series"],
        "preview_overlay": _preview_overlay_data_url(
            image, labels, receipt["parameters"]["percentile_window"]
        ),
        "object_count": object_count,
        "foreground_pixels": foreground_pixels,
        "selection": selection,
        "geometry": geometry.to_dict(),
        "stardist2d": receipt,
    }


def run(w, request, job_id, publication_guard=None):
    from .workbench import result_summary, runtime_record

    if not job_id:
        raise ValueError("Start a durable native StarDist 2D job")
    cancelled = _cancellation_poller(w, job_id, publication_guard, "stardist2d_segment", request)
    cancelled(force=True)
    geometry, channels, settings = resolve(w, request)
    source_id = request["source_id"]
    image, loaded_geometry, selection = w.load_scalar(
        source_id, request["selection"], working_bytes=BUDGET
    )
    if geometry != loaded_geometry or selection != request["selection"]:
        raise ValueError("Native selection or geometry changed before StarDist 2D inference")
    image.setflags(write=False)
    labels, receipt = _infer(image, settings, cancelled, geometry)

    def guard():
        cancelled(force=True)
        current_geometry, current_channels, current_settings = resolve(w, request)
        if (
            current_geometry != geometry
            or current_channels != channels
            or current_settings != settings
        ):
            raise ValueError(
                "Native geometry, settings or channels changed during StarDist 2D inference"
            )

    guard()
    p = {
        "series": request["series"],
        "selection": selection,
        "geometry": geometry.to_dict(),
        "channel_metadata": channels,
        "measurement_channels": [selection["c"]],
        "measurement_basis": "raw-selected-channel-values-on-result-grid",
        "stardist2d": receipt,
        "working_bytes": BUDGET,
        "estimated_working_bytes": image.size * 96,
        "runtime": runtime_record(),
        "job_id": job_id,
    }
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


def _check_receipt(r, dtype, shape, geometry):
    if not isinstance(r, dict):
        raise ValueError("Invalid StarDist 2D model receipt")
    model = backend.checkpoint(r.get("model_id"))
    identity = {
        **model.identity(),
        "runtime": backend.RUNTIME_VERSIONS,
        **runtime_windows.identity(
            "stardist",
            r.get("base_libraries_sha256"),
            backend.SITE_SHA256,
            backend.PYTHON_SHA256,
        ),
        "shape_yx": list(shape),
        "input_dtype": np.dtype(dtype).str,
        "output_dtype": "uint32",
    }
    _exact(
        r,
        set(identity)
        | {"base_libraries_sha256", "input_pixel_sha256", "output_sha256", "parameters"},
        "model receipt",
    )
    if not runtime_windows.approved("stardist", r["base_libraries_sha256"], APPROVED_BASES) or any(
        r[k] != v for k, v in identity.items()
    ):
        raise ValueError("StarDist 2D model/runtime identity or native dimensions disagree")
    for key in ("input_pixel_sha256", "output_sha256"):
        if not isinstance(r[key], str) or not SHA_PATTERN.fullmatch(r[key]):
            raise ValueError("Invalid StarDist 2D pixel fingerprint")
    if geometry.axes != "YX":
        raise ValueError("StarDist 2D requires a native YX geometry")
    backend.validate_stardist2d_grid(r["shape_yx"], dtype)
    params = r["parameters"]
    expected_param_keys = {
        "axes",
        "normalization",
        "percentile_window",
        "n_tiles",
        "prob_thresh",
        "nms_thresh",
        "seed",
        "device",
    }
    _exact(params, expected_param_keys, "parameters")
    prob, nms = backend.validate_stardist2d_thresholds(params["prob_thresh"], params["nms_thresh"])
    expected_fixed = {
        "axes": "YX",
        "normalization": "global 1st and 99.8th percentiles, linear float32, unclipped",
        "n_tiles": backend.compute_tiles_yx(shape),
        "prob_thresh": prob,
        "nms_thresh": nms,
        "seed": 0,
        "device": "CPU",
    }
    if any(canonical_json(params[k]) != canonical_json(v) for k, v in expected_fixed.items()):
        raise ValueError("StarDist 2D settings disagree with certified CPU execution")
    window = params["percentile_window"]
    if (
        not isinstance(window, list)
        or len(window) != 2
        or not all(type(v) in (int, float) and np.isfinite(v) for v in window)
        or not window[0] < window[1]
    ):
        raise ValueError("Invalid StarDist 2D normalization window")


def validate_record(record):
    p = record["provenance"]
    if (
        record.get("schema") != "loci.research-result/v1"
        or record.get("kind") != KIND
        or record.get("parent_id") is not None
        or set(record["arrays"]) != {"image", "labels"}
        or "stardist2d" not in p
    ):
        raise ValueError("Invalid immutable StarDist 2D result")
    _exact(
        p,
        {
            "series",
            "selection",
            "geometry",
            "channel_metadata",
            "measurement_channels",
            "measurement_basis",
            "stardist2d",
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
        raise ValueError("Invalid StarDist 2D raw measurement grid")
    checked_id(p["job_id"])
    _check_receipt(p["stardist2d"], arrays["image"]["dtype"], shape, Geometry(**p["geometry"]))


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
        raise ValueError("StarDist 2D result differs from its registered source grid or channel")
    validate_declarations(ch["channels"], len(names))


def validate_arrays(record, arrays, *, parents=None, check=None):
    validate_record(record)
    if check:
        check()
    p = record["provenance"]
    r = p["stardist2d"]
    _exact(arrays, {"image", "labels"}, "arrays")
    for name, key in (("image", "input_pixel_sha256"), ("labels", "output_sha256")):
        arr = arrays[name]
        if (
            not isinstance(arr, np.ndarray)
            or list(arr.shape) != r["shape_yx"]
            or arr.dtype != np.dtype(record["arrays"][name]["dtype"])
            or _digest(arr) != r[key]
        ):
            raise ValueError(
                "Retained native pixels disagree with the StarDist 2D execution receipt"
            )
    if (
        np.percentile(arrays["image"].astype(np.float64, copy=False), [1, 99.8]).tolist()
        != r["parameters"]["percentile_window"]
    ):
        raise ValueError("StarDist 2D retained raw plane has a different normalization window")
    rows = measure_objects(
        arrays["labels"],
        Geometry(**p["geometry"]),
        {_name(p): arrays["image"]},
        working_bytes=BUDGET,
    )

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
        raise ValueError("StarDist 2D object measurements disagree with immutable raw pixels")
    if check:
        check()


def validate_project_arrays(project, record, *, arrays=None, check=None, working_bytes=None):
    validate_record(record)
    if (
        working_bytes is not None
        and record["provenance"]["estimated_working_bytes"] > working_bytes
    ):
        raise ValueError("StarDist 2D retained validation exceeds the working-memory budget")
    if arrays is None:
        arrays = {k: project.load_array(d) for k, d in record["arrays"].items()}
    validate_arrays(record, arrays, check=check)


def public_summary(record):
    return {"stardist2d": record["provenance"]["stardist2d"]}
