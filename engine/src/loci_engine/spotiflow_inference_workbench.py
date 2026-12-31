"""Manual Spotiflow preview and adoption of the exact registered detector run."""

import hashlib
import time
from itertools import islice

import numpy as np

from . import spotiflow as tables
from . import spotiflow_inference as backend
from .research_project import canonical_json, checked_id

MAX_PREVIEW_ROWS = 1000


def _selection(request):
    if not isinstance(request, dict) or set(request) - {"model_id"} != tables.BINDING_KEYS:
        raise ValueError("Choose an exact Spotiflow plane and model")
    binding = dict(request)
    model = backend.checkpoint(binding.pop("model_id", backend.MODEL_ID))
    return binding, model.model_id


def _job_selection(job):
    """Verify cache identity for both owners. Execution and adoption have separate guards."""
    expected = tables._digest({"operation": "spotiflow_preview", "request": job["request"]})
    if job["operation"] != "spotiflow_preview" or job["request_hash"] != expected:
        raise ValueError("Spotiflow preview requires an unchanged job")
    binding, model_id = _selection(job["request"].get("task_request"))
    if job["request"].get("source_id") != binding["source_id"]:
        raise ValueError("Spotiflow preview source changed")
    return binding, model_id


def _source(w, binding, check=None):
    source = tables._source(w, binding, check=check)
    backend.validate_spotiflow_grid(
        (binding["height"], binding["width"]), source["metadata"]["channel_dtypes"][binding["c"]]
    )
    return source


def preflight(w, request, check=None):
    binding, model_id = _selection(request)
    _source(w, binding, check)
    return binding, model_id


def _plane(w, binding):
    image, _, selection = w.load_scalar(binding["source_id"], tables._selection(binding))
    if selection != tables._selection(binding) or image.shape != (
        binding["height"],
        binding["width"],
    ):
        raise ValueError("Native Spotiflow source grid changed")
    return image


def verify_pixels(image, receipt):
    if image.dtype.str != receipt["input_dtype"] or (
        hashlib.sha256(memoryview(np.ascontiguousarray(image)).cast("B")).hexdigest()
        != receipt["input_plane_sha256"]
    ):
        raise ValueError("Spotiflow model input differs from the exact native plane")
    if backend.percentile_window(image) != receipt["parameters"]["percentile_window"]:
        raise ValueError("Spotiflow normalization differs from the exact native plane")


def _public(binding, csv, receipt, job_id):
    rows = []
    for row in islice(tables._rows(binding | {"csv": csv}), MAX_PREVIEW_ROWS):
        rows.append(
            {
                "point_id": row["point_id"],
                "y": row["y"],
                "x": row["x"],
                "intensity": row["upstream_intensity"],
                "probability": row["detector_probability"],
            }
        )
    return {
        "adopted": False,
        "binding": binding,
        "preview_id": job_id,
        "preview_sha256": tables.native_preview_sha(binding, receipt, job_id),
        "point_count": receipt["point_count"],
        "native_receipt": receipt,
        "rows": rows,
    }


def validate_cached_preview(job, public, csv):
    binding, model_id = _job_selection(job)
    receipt = public["native_receipt"]
    backend.validate_receipt(
        receipt,
        shape_yx=[binding["height"], binding["width"]],
        point_count=public.get("point_count"),
        output_sha256=tables._sha(csv.encode()),
    )
    if receipt["model_id"] != model_id or canonical_json(public) != canonical_json(
        _public(binding, csv, receipt, job["id"])
    ):
        raise ValueError("Stored Spotiflow preview rows or identity changed")


def preview(w, request, job_id, publication_guard=None):
    if not job_id:
        raise ValueError("Submit a Spotiflow preview job before inference")
    last_poll = 0.0

    def check(*, force=False):
        nonlocal last_poll
        now = time.monotonic()
        if force or now - last_poll >= 0.1:
            last_poll = now
            if publication_guard:
                publication_guard()
            current = w.project.job(job_id)
            if current.get("owner") is not None:
                from .agent_zoo_native import require_owned_native_job

                require_owned_native_job(current, publication_guard, "spotiflow_preview", request)
            if _job_selection(current) != _selection(request):
                raise ValueError("Spotiflow inference requires its exact running preview")
            if current["state"] != "running" or current["cancel_requested"]:
                raise InterruptedError("Spotiflow preview was cancelled")

    check(force=True)
    binding, model_id = preflight(w, request, check)
    image = _plane(w, binding)
    raw, receipt = backend.run_spotiflow(image, model_id=model_id, cancel_check=check)
    check(force=True)
    backend.validate_receipt(
        receipt,
        shape_yx=image.shape,
        point_count=receipt["point_count"],
        output_sha256=tables._sha(raw),
    )
    if receipt["model_id"] != model_id:
        raise ValueError("Spotiflow detector differs from the requested model")
    verify_pixels(image, receipt)
    tables._source(w, binding, check=check)
    csv = raw.decode("ascii")
    return _public(binding, csv, receipt, job_id) | {"_native_csv": csv}


def adopt(w, binding, preview_id, preview_sha256, *, model_id=backend.MODEL_ID):
    from .research_task_preview import get_preview

    checked_id(preview_id)
    backend.checkpoint(model_id)
    source = _source(w, binding)

    def retained():
        job = w.project.job(preview_id)
        if job.get("owner") is not None or _job_selection(job) != (binding, model_id):
            raise ValueError("Choose the exact Spotiflow preview for this native plane")
        cached = get_preview(w.project, preview_id, include_spotiflow_csv=True)
        record = cached["preview"]
        if (
            record["operation"] != "spotiflow_preview"
            or record["source_id"] != binding["source_id"]
            or record["source_sha256"] != binding["source_sha256"]
            or record["output"].get("binding") != binding
            or record["output"]["native_receipt"]["model_id"] != model_id
            or record["output"].get("preview_id") != preview_id
            or record["output"].get("preview_sha256") != preview_sha256
            or "native_csv" not in cached
        ):
            raise ValueError("Choose the exact Spotiflow preview for this native plane")
        return record["output"], cached["native_csv"]

    public, csv = retained()
    receipt = public["native_receipt"]
    verify_pixels(_plane(w, binding), receipt)
    data = dict(
        **binding,
        schema=tables.NATIVE_SCHEMA,
        model=receipt["model_version"],
        software_version=tables.VERSION,
        registration=tables.REGISTRATION,
        file_sha256=receipt["output_sha256"],
        csv=csv,
        point_count=receipt["point_count"],
        preview_id=preview_id,
        preview_sha256=preview_sha256,
        native_receipt=receipt,
    )

    def guard():
        # get_preview re-verifies the source fingerprint and cached output bytes.
        if retained() != (public, csv):
            raise ValueError("Spotiflow preview changed before adoption")

    return tables._publish_table(w, data, source, guard)
