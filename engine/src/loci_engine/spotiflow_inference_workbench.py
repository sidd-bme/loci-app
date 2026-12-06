"""Manual Spotiflow preview and adoption of the exact registered detector run."""

import hashlib
import time
from itertools import islice

import numpy as np

from . import spotiflow as tables
from . import spotiflow_inference as backend
from .research_project import checked_id

MAX_PREVIEW_ROWS = 1000


def preflight(w, binding, check=None):
    source = tables._source(w, binding, check=check)
    backend.validate_spotiflow_grid(
        (binding["height"], binding["width"]), source["metadata"]["channel_dtypes"][binding["c"]]
    )
    return source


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


def preview(w, binding, job_id, publication_guard=None):
    if not job_id:
        raise ValueError("Submit a Spotiflow preview job before inference")
    job = w.project.job(job_id)
    if (
        job["operation"] != "spotiflow_preview"
        or job.get("owner") is not None
        or job["request"].get("task_request") != binding
        or job["state"] != "running"
    ):
        raise ValueError("Spotiflow inference requires its exact running manual preview")
    last_poll = 0.0

    def check(*, force=False):
        nonlocal last_poll
        now = time.monotonic()
        if force or now - last_poll >= 0.1:
            last_poll = now
            if publication_guard:
                publication_guard()
            current = w.project.job(job_id)
            if current["state"] != "running" or current["cancel_requested"]:
                raise InterruptedError("Spotiflow preview was cancelled")

    check(force=True)
    preflight(w, binding, check)
    image = _plane(w, binding)
    raw, receipt = backend.run_spotiflow(image, cancel_check=check)
    check(force=True)
    verify_pixels(image, receipt)
    backend.validate_receipt(
        receipt,
        shape_yx=image.shape,
        point_count=receipt["point_count"],
        output_sha256=tables._sha(raw),
    )
    tables._source(w, binding, check=check)
    csv = raw.decode("ascii")
    return _public(binding, csv, receipt, job_id) | {"_native_csv": csv}


def adopt(w, binding, preview_id, preview_sha256):
    from .research_task_preview import get_preview

    checked_id(preview_id)
    source = preflight(w, binding)

    def retained():
        job = w.project.job(preview_id)
        if (
            job["operation"] != "spotiflow_preview"
            or job.get("owner") is not None
            or job["request"].get("task_request") != binding
        ):
            raise ValueError("Choose the exact Spotiflow preview for this native plane")
        cached = get_preview(w.project, preview_id, include_spotiflow_csv=True)
        record = cached["preview"]
        if (
            record["operation"] != "spotiflow_preview"
            or record["source_id"] != binding["source_id"]
            or record["source_sha256"] != binding["source_sha256"]
            or record["output"].get("binding") != binding
            or record["output"].get("preview_id") != preview_id
            or record["output"].get("preview_sha256") != preview_sha256
            or "native_csv" not in cached
        ):
            raise ValueError("Choose the exact Spotiflow preview for this native plane")
        return record["output"], cached["native_csv"]

    public, csv = retained()
    receipt = public["native_receipt"]
    backend.validate_receipt(
        receipt,
        shape_yx=[binding["height"], binding["width"]],
        point_count=public["point_count"],
        output_sha256=tables._sha(csv.encode()),
    )
    if public != _public(binding, csv, receipt, preview_id):
        raise ValueError("Stored Spotiflow preview rows or identity changed")
    verify_pixels(_plane(w, binding), receipt)
    data = dict(
        **binding,
        schema=tables.NATIVE_SCHEMA,
        model=backend.MODEL_VERSION,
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
