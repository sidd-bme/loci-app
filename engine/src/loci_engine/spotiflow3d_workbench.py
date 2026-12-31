"""Manual stack detection and offline replay of the original fractional predictions."""

from __future__ import annotations

import hashlib
import os
import time

import numpy as np

from . import cpu_torch, spotiflow3d
from . import research_stack_spots as spots
from .instanseg_spec import (
    EXPECTED_TORCH_GIT_VERSION,
    REQUIRED_RUNTIME_VERSIONS,
    runtime_metadata_status,
)
from .pinned_checkpoint import PinnedCheckpoint
from .quantitative import DEFAULT_WORKING_BYTES, Geometry, integer, validate_array
from .research_native_volume import selection_shape_zyx
from .research_project import SHA_PATTERN, canonical_json, checked_id, checked_text
from .research_quantification import _same_record

OP = "spotiflow3d_run"
SCHEMA = "loci.stack-spotiflow/v1"
REQUEST = {"source_id", "source_sha256", "series", "selection", "model_id", "working_bytes"}
BASIS = "Fractional source ZYX centers. Raw intensity at the nearest native voxel. Zero-based."
CHECKPOINTS = {
    key: PinnedCheckpoint(key, m.artifact_id + ".zip", m.bytes, m.sha256)
    for key, m in spotiflow3d.MODELS.items()
}


def status(model_id):
    model = spotiflow3d._model(model_id)
    supported = os.name == "nt" or hasattr(os, "O_NOFOLLOW")
    runtime = runtime_metadata_status()["ready"]
    installed = supported and CHECKPOINTS[model_id].ready()
    return {
        "model_id": model_id,
        "sha256": model.sha256,
        "size_bytes": model.bytes,
        "platform_supported": supported,
        "runtime_ready": runtime,
        "model_ready": installed,
        "ready": supported and runtime and installed,
    }


def install(model_id, path):
    model = spotiflow3d._model(model_id)
    if not isinstance(path, str) or not os.path.isabs(path):
        raise ValueError("Missing Spotiflow 3D installation archive.")
    try:
        CHECKPOINTS[model_id].install(path)
    except (ValueError, OSError):
        raise ValueError(f"Unable to verify and install {model.artifact_id}.zip.") from None
    return status(model_id)


def resolve(w, request, *, check=None, verify=False):
    if type(request) is not dict or set(request) != REQUEST:
        raise ValueError("Invalid Spotiflow 3D task.")
    model = spotiflow3d._model(request["model_id"])
    sid = checked_id(request["source_id"])
    source = w.project.source(sid, verify=verify, check=check)
    if source["sha256"] != request["source_sha256"] or source.get("locator_state"):
        raise ValueError("The original Spotiflow stack changed or is offline.")
    selection = request["selection"]
    budget = integer(
        request["working_bytes"], "stack read budget", DEFAULT_WORKING_BYTES, DEFAULT_WORKING_BYTES
    )
    geometry = spots._grid(source, selection, request["series"], budget)
    spotiflow3d.registration(model.profile_id, selection, geometry)
    if np.dtype(source["metadata"]["channel_dtypes"][selection["c"]]).name not in model.dtypes:
        raise ValueError("Select a uint8, uint16 or float32 stack.")
    return model, geometry, w.channel_metadata(sid)


def _sha(value):
    return hashlib.sha256(canonical_json(value).encode()).hexdigest()


def _pixels(image):
    return hashlib.sha256(
        np.ascontiguousarray(image, dtype=image.dtype.newbyteorder("<"))
    ).hexdigest()


def _method(model, selection, geometry, source_id, source_sha, p, pixels):
    # Include the original, crop-local predictions independently of registration.
    # Reopening needs neither model installation nor another inference pass.
    return {
        "schema": SCHEMA,
        "output": "centers",
        "model_id": model.profile_id,
        "version": model.version,
        "archive_sha256": model.sha256,
        "processing": model.processing,
        "registration": spotiflow3d.registration(model.profile_id, selection, geometry),
        "shape_zyx": list(selection_shape_zyx(selection)),
        "response_threshold": model.threshold,
        "control": "Fixed release cutoff. Scores are uncalibrated. Check on this acquisition.",
        "raw_sha256": pixels,
        "detections_sha256": _sha(p["spotiflow_detections"]),
        "binding_sha256": _sha(
            [
                source_id,
                source_sha,
                p["series"],
                selection,
                p["geometry"],
                p["channel_metadata"],
                model.profile_id,
                model.sha256,
                p["runtime"],
                pixels,
                p["spotiflow_detections"],
                p["measurements"],
            ]
        ),
    }


def execute(w, request, job_id, publication_guard=None):
    from .workbench import result_summary, runtime_record

    target = canonical_json({"source_id": request.get("source_id"), "task_request": request})
    last = None

    def check(force=False):
        nonlocal last
        now = time.monotonic()
        if not force and last is not None and now - last < 0.1:
            return
        last = now
        if publication_guard and publication_guard():
            raise InterruptedError("Spotiflow 3D cancelled.")
        job = w.project.job(checked_id(job_id))
        if job.get("owner") is not None:
            from .agent_zoo_native import require_owned_native_job

            require_owned_native_job(job, publication_guard, OP, request)
        if job["operation"] != OP or canonical_json(job["request"]) != target:
            raise PermissionError("Start the matching Spotiflow 3D task.")
        if job["state"] != "running" or job["cancel_requested"]:
            raise InterruptedError("Spotiflow 3D cancelled.")

    check(True)
    binding = resolve(w, request, check=check, verify=True)
    model, geometry, channels = binding
    sid, selection, budget = request["source_id"], request["selection"], request["working_bytes"]
    raw = spots._read_stack(w, sid, selection, geometry, budget, check)
    validate_array(raw, geometry=geometry, working_bytes=budget)
    raw.setflags(write=False)
    content = CHECKPOINTS[model.profile_id].read(cancel_check=check)
    points = spotiflow3d.predict(model.profile_id, content, raw, cancel_check=check)
    del content
    rows = spotiflow3d.registered_rows(points, raw, selection, geometry)
    runtime = runtime_record()
    runtime.update(
        requested_device="cpu",
        backend="torch-cpu",
        torch=cpu_torch.local_pair()[0],
        torchvision=cpu_torch.local_pair()[1],
        torch_git=EXPECTED_TORCH_GIT_VERSION,
        intra_op_threads=1,
        deterministic_algorithms=True,
    )
    p = {
        "series": request["series"],
        "selection": selection,
        "geometry": geometry.to_dict(),
        "channel_metadata": channels,
        "measurement_channels": [selection["c"]],
        "measurement_basis": BASIS,
        "measurements": rows,
        "spotiflow_detections": points,
        "working_bytes": budget,
        "runtime": runtime,
        "job_id": job_id,
    }
    p["puncta"] = _method(
        model, selection, geometry, sid, request["source_sha256"], p, _pixels(raw)
    )

    def guard():
        check(True)
        if resolve(w, request, check=check, verify=True) != binding:
            raise ValueError("The Spotiflow source, calibration or channel assignment changed.")

    guard()
    result = w.project.save_result(
        source_id=sid,
        kind=spots.KIND,
        arrays={"image": raw},
        provenance=p,
        job_id=job_id,
        publication_guard=guard,
    )
    return {"result": result_summary(result)}


def validate_record(record):
    p = record["provenance"]
    method = p["puncta"]
    model = spotiflow3d._model(method.get("model_id"))
    if (
        set(p)
        != {
            "series",
            "selection",
            "geometry",
            "channel_metadata",
            "measurement_channels",
            "measurement_basis",
            "measurements",
            "spotiflow_detections",
            "puncta",
            "working_bytes",
            "runtime",
            "job_id",
        }
        or p["measurement_basis"] != BASIS
    ):
        raise ValueError("Incomplete Spotiflow 3D record.")
    checked_id(p["job_id"])
    integer(p["series"], "series", 0, 2**31 - 1)
    integer(p["working_bytes"], "stack read budget", DEFAULT_WORKING_BYTES, DEFAULT_WORKING_BYTES)
    runtime = p["runtime"]
    pair = cpu_torch.receipt_pair(runtime.get("torch")) if isinstance(runtime, dict) else None
    if not pair or not _same_record(
        runtime,
        {
            "engine": record["engine_version"],
            "scipy": checked_text(runtime.get("scipy"), "SciPy version", 128),
            "scikit_image": checked_text(runtime.get("scikit_image"), "scikit-image version", 128),
            **cpu_torch.versions(REQUIRED_RUNTIME_VERSIONS, pair),
            "torch_git": EXPECTED_TORCH_GIT_VERSION,
            "intra_op_threads": 1,
            "deterministic_algorithms": True,
            "backend": "torch-cpu",
            "requested_device": "cpu",
            "resolved_device": "cpu",
            "scientific_validation": "unvalidated-research-method",
            "fallback_reason": None,
        },
    ):
        raise ValueError("Invalid Spotiflow 3D runtime.")
    selection = p["selection"]
    geometry = Geometry(**p["geometry"])
    points = p["spotiflow_detections"]
    pixels = method.get("raw_sha256")
    if (
        set(record["arrays"]) != {"image"}
        or record["arrays"]["image"]["shape"] != list(selection_shape_zyx(selection))
        or np.dtype(record["arrays"]["image"]["dtype"]).name not in model.dtypes
        or not _same_record(p["measurement_channels"], [selection["c"]])
        or type(points) is not list
        or len(points) > spotiflow3d.MAX_POINTS
        or type(p["measurements"]) is not list
        or len(p["measurements"]) != len(points)
        or any(
            not isinstance(row, dict)
            or type(row.get("probability")) is not float
            or not model.threshold < row["probability"] <= 1
            for row in points
        )
        or not isinstance(pixels, str)
        or not SHA_PATTERN.fullmatch(pixels)
        or not _same_record(
            method,
            _method(
                model, selection, geometry, record["source_id"], record["source_sha256"], p, pixels
            ),
        )
    ):
        raise ValueError("Spotiflow 3D settings, grid or detections changed.")


def validate_registered(p, image, geometry):
    rows = spotiflow3d.registered_rows(p["spotiflow_detections"], image, p["selection"], geometry)
    if p["puncta"]["raw_sha256"] != _pixels(image) or not _same_record(rows, p["measurements"]):
        raise ValueError("Spotiflow 3D rows differ from the original detections or raw stack.")
