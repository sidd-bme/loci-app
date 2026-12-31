"""OrganoidTracker position sets on a calibrated source movie and its original intensities."""

import hashlib
import math
import time

import numpy as np
from PIL import Image, ImageDraw

from . import organoid_positions_spec as model
from .organoidtracker import digest, grid
from .quantitative import integer
from .research_project import SHA_PATTERN, canonical_json, checked_id, parse_json

OPERATION = "organoid_positions_preview"
KIND = "organoidtracker_positions"
SCHEMA = "loci.organoid-position-set/v1"
REQUEST = {"source_id", "source_sha256", "series", "selection"}
SELECTION = {"t", "c", "z", "z_stop", "level", "y", "x", "height", "width"}
SOURCE_FIELDS = (
    "dimensions",
    "timing",
    "plane_positions",
    "format",
    "axes",
    "channel_dtypes",
    "sample_semantics",
    "palette",
    "levels",
    "selected_series",
)
RECORD = REQUEST | {
    "schema",
    "spacing_zyx_um",
    "interval_s",
    "context_frames",
    "raw_dtype",
    "frame_sha256",
    "points",
    "point_count",
    "model_id",
    "checkpoint_sha256",
    "model_receipt",
    "preview_id",
    "preview_sha256",
    "preview_image_sha256",
    "preview_index",
}


def _hash(value):
    return isinstance(value, str) and SHA_PATTERN.fullmatch(value) is not None


def _source(project, binding, check=None, *, verify=True):
    if not isinstance(binding, dict) or set(binding) != {"source_id", "source_sha256"}:
        raise ValueError("Select an exact registered movie")
    source = project.source(
        checked_id(binding["source_id"]),
        verify=verify,
        native_metadata_fields=SOURCE_FIELDS,
        check=check,
    )
    if source["sha256"] != binding["source_sha256"]:
        raise ValueError("The selected movie has changed")
    return source


def _selection(source, request):
    if not isinstance(request, dict) or set(request) != REQUEST:
        raise ValueError("Select a movie time, channel and native volume")
    selection = request["selection"]
    if not isinstance(selection, dict) or set(selection) != SELECTION:
        raise ValueError("Select a bounded native ZYX region for detection")
    meta = source["metadata"]
    dims = meta["dimensions"]
    if (
        source["id"] != request["source_id"]
        or source["sha256"] != request["source_sha256"]
        or type(request["series"]) is not int
        or request["series"] != meta["selected_series"]
        or source.get("derivation") is not None
        or meta.get("sample_semantics") != "none"
        or meta.get("palette") is not None
        or "S" in meta["axes"]
        or dims["s"] != 1
    ):
        raise ValueError("Select the original scalar movie series")
    spacing_xyz, interval = grid(source)
    spacing = list(reversed(spacing_xyz))
    if not all(
        math.isclose(x, y, rel_tol=0.0, abs_tol=1e-6)
        for x, y in zip(spacing, model.MODEL_SPACING_ZYX_UM, strict=True)
    ):
        raise ValueError("Select a movie sampled at 2 × 0.32 × 0.32 µm (Z, Y, X)")
    integer(selection["level"], "native level", 0, 0)
    for axis in "tczyx":
        integer(selection[axis], axis, 0, dims[axis] - 1)
    integer(
        selection["z_stop"],
        "upper Z bound",
        selection["z"] + 2,
        min(dims["z"], selection["z"] + 32),
    )
    for length, axis in (("height", "y"), ("width", "x")):
        integer(selection[length], length, 32, min(256, dims[axis] - selection[axis]))
    dtype = np.dtype(meta["channel_dtypes"][selection["c"]]).name
    if dtype not in {"uint8", "uint16", "float32"}:
        raise ValueError("Choose a uint8, uint16 or float32 source channel")
    t = selection["t"]
    return {
        "spacing_zyx_um": spacing,
        "interval_s": interval,
        "context_frames": [t, min(t + 1, dims["t"] - 1)],
        "raw_dtype": dtype,
    }


def preflight(w, request, check=None):
    if not isinstance(request, dict) or set(request) != REQUEST:
        raise ValueError("Select a registered movie and detection region")
    source = _source(w.project, {k: request[k] for k in ("source_id", "source_sha256")}, check)
    return _selection(source, request)


def _read_frames(w, request, geometry, check=None):
    selection = request["selection"]
    depth = selection["z_stop"] - selection["z"]
    expected = (depth, selection["height"], selection["width"])
    frames = []
    for t in geometry["context_frames"]:
        if frames and t == geometry["context_frames"][0]:
            frames.append(frames[0])
            continue
        chosen = dict(selection, t=t)
        raw, _, actual = w.load_scalar(request["source_id"], chosen, check=check)
        if chosen != actual or raw.shape != expected or raw.dtype.name != geometry["raw_dtype"]:
            raise ValueError("The native detector input grid changed")
        frames.append(np.ascontiguousarray(raw, dtype=raw.dtype.newbyteorder("<")))
    return frames


def _frame_hash(a):
    return hashlib.sha256(memoryview(a).cast("B")).hexdigest()


def _overlay(raw, points, selection):
    from .workbench import _png, display_scalar

    counts = [0] * len(raw)
    for p in points:
        counts[p["z"] - selection["z"]] += 1
    middle = (len(raw) - 1) / 2
    z = max(range(len(raw)), key=lambda i: (counts[i], -abs(i - middle)))
    rgb, _ = display_scalar(raw[z])
    image = Image.fromarray(np.rint(rgb * 255).astype(np.uint8))
    draw = ImageDraw.Draw(image)
    for p in points:
        if p["z"] == z + selection["z"]:
            x, y = p["x"] - selection["x"], p["y"] - selection["y"]
            draw.ellipse((x - 3, y - 3, x + 3, y + 3), outline=(57, 241, 203))
    return z + selection["z"], _png(np.asarray(image))


def _positions(points, target, selection):
    points = np.asarray(points)
    if (
        points.ndim != 2
        or points.shape[1] != 3
        or len(points) > model.MAX_POINTS
        or points.dtype.kind not in "iu"
        or (points < 0).any()
        or (points >= np.asarray(target.shape)).any()
    ):
        raise ValueError("The detector returned invalid native positions")
    records = []
    seen = set()
    for row in points.tolist():
        z, y, x = row
        if (z, y, x) in seen:
            raise ValueError("The detector returned duplicate native positions")
        seen.add((z, y, x))
        records.append(
            {
                "z": z + selection["z"],
                "y": y + selection["y"],
                "x": x + selection["x"],
                "raw_value": target[z, y, x].item(),
            }
        )
    return records


def _preview_digest(data):
    return digest({k: v for k, v in data.items() if k != "preview_sha256"})


def preview(w, request, job_id, publication_guard=None):
    from .organoid_positions_backend import predict_positions

    checked_id(job_id)
    last_check = -math.inf

    def check(force=False):
        nonlocal last_check
        now = time.monotonic()
        if not force and now - last_check < 0.1:
            return
        last_check = now
        if publication_guard:
            publication_guard()
        job = w.project.job(job_id)
        if job.get("owner") is not None:
            from .agent_zoo_native import require_owned_native_job

            require_owned_native_job(job, publication_guard, OPERATION, request)
        if job["state"] != "running" or job["cancel_requested"]:
            raise InterruptedError("Position detection cancelled")
        if job["operation"] != OPERATION or canonical_json(
            job["request"].get("task_request")
        ) != canonical_json(request):
            raise ValueError("Choose the running preview for this exact source region")

    check(True)
    geometry = preflight(w, request, check)
    frames = _read_frames(w, request, geometry, check)
    inferred = predict_positions(np.stack(frames), geometry["spacing_zyx_um"], cancel_check=check)
    model.validate_runtime_receipt(
        inferred.runtime, frames[0].shape, frames[0].dtype, geometry["spacing_zyx_um"]
    )
    check(True)
    points = _positions(inferred.points_zyx, frames[0], request["selection"])
    index, image = _overlay(frames[0], points, request["selection"])
    data = {
        **request,
        **geometry,
        "schema": SCHEMA,
        "model_id": model.MODEL_ID,
        "checkpoint_sha256": model.CHECKPOINT_SHA256,
        "model_receipt": inferred.runtime,
        "frame_sha256": [_frame_hash(a) for a in frames],
        "point_count": len(points),
        "points": points,
        "preview_id": job_id,
        "preview_index": index,
        "preview_image_sha256": hashlib.sha256(image.encode("ascii")).hexdigest(),
    }
    data["preview_sha256"] = _preview_digest(data)
    check(True)
    return {**data, "adopted": False, "image": image, "index": index}


def validate(data, source, document_id):
    if (
        not isinstance(data, dict)
        or set(data) != RECORD
        or data["schema"] != SCHEMA
        or data["model_id"] != model.MODEL_ID
        or data["checkpoint_sha256"] != model.CHECKPOINT_SHA256
        or not _hash(data["checkpoint_sha256"])
        or not _hash(data["preview_sha256"])
        or not _hash(data["preview_image_sha256"])
        or checked_id(data["preview_id"]) != data["preview_id"]
    ):
        raise ValueError("The saved position set has an invalid identity")
    request = {k: data[k] for k in REQUEST}
    geometry = _selection(source, request)
    if (
        any(canonical_json(data[k]) != canonical_json(v) for k, v in geometry.items())
        or not isinstance(data["frame_sha256"], list)
        or len(data["frame_sha256"]) != 2
        or not all(_hash(h) for h in data["frame_sha256"])
        or (
            geometry["context_frames"][0] == geometry["context_frames"][1]
            and data["frame_sha256"][0] != data["frame_sha256"][1]
        )
    ):
        raise ValueError("The position set and registered movie geometry differ")
    s = data["selection"]
    model.validate_runtime_receipt(
        data["model_receipt"],
        (s["z_stop"] - s["z"], s["height"], s["width"]),
        data["raw_dtype"],
        data["spacing_zyx_um"],
    )
    integer(data["preview_index"], "preview Z section", s["z"], s["z_stop"] - 1)
    points = data["points"]
    if (
        not isinstance(points, list)
        or len(points) > model.MAX_POINTS
        or type(data["point_count"]) is not int
        or len(points) != data["point_count"]
    ):
        raise ValueError("The detected position count changed")
    dtype = np.dtype(geometry["raw_dtype"])
    seen = set()
    for point in points:
        if not isinstance(point, dict) or set(point) != {"z", "y", "x", "raw_value"}:
            raise ValueError("Invalid position or detector value")
        z = integer(point["z"], "Z", s["z"], s["z_stop"] - 1)
        y = integer(point["y"], "Y", s["y"], s["y"] + s["height"] - 1)
        x = integer(point["x"], "X", s["x"], s["x"] + s["width"] - 1)
        if (z, y, x) in seen:
            raise ValueError("Duplicate saved position")
        seen.add((z, y, x))
        value = point["raw_value"]
        if dtype.kind == "u":
            integer(value, "raw detector value", 0, int(np.iinfo(dtype).max))
        elif (
            type(value) is not float
            or not math.isfinite(value)
            or abs(value) > 1e30
            or float(np.float32(value)) != value
        ):
            raise ValueError("Invalid raw float32 detector value")
    if _preview_digest(data) != data["preview_sha256"] or digest(data)[:32] != document_id:
        raise ValueError("The recorded position set differs from the reviewed preview")


def _payload(data):
    sha = digest(data)
    return {"id": sha[:32], "positions_sha256": sha, **data}


def adopt(w, request, preview_id, preview_sha256):
    from .research_task_preview import get_preview

    checked_id(preview_id)
    if not _hash(preview_sha256):
        raise ValueError("Select a completed position preview")

    def retained():
        job = w.project.job(preview_id)
        if (
            job["operation"] != OPERATION
            or job.get("owner") is not None
            or canonical_json(job["request"].get("task_request")) != canonical_json(request)
        ):
            raise ValueError("Select the position preview for this exact source region")
        public = get_preview(w.project, preview_id)["preview"]["output"]
        if (
            public.get("preview_sha256") != preview_sha256
            or public.get("preview_id") != preview_id
            or any(canonical_json(public.get(k)) != canonical_json(request[k]) for k in REQUEST)
            or public["preview_image_sha256"]
            != hashlib.sha256(public["image"].encode("ascii")).hexdigest()
            or public["index"] != public["preview_index"]
            or public.get("adopted") is not False
        ):
            raise ValueError("The displayed preview differs from the selected position set")
        return {k: public[k] for k in RECORD}

    data = retained()
    payload = _payload(data)
    document_id = payload["id"]
    validate(data, w.project.source(request["source_id"]), document_id)

    def guard():
        if digest(retained()) != payload["positions_sha256"]:
            raise ValueError("The position preview changed before saving")

    def existing():
        rows = w.project.documents(KIND, document_id=document_id)
        if rows and (
            rows[0]["revision"] != 1 or digest(rows[0]["data"]) != payload["positions_sha256"]
        ):
            raise ValueError("The saved position set changed")
        return bool(rows)

    if not existing():
        try:
            w.project.put_document(
                KIND, document_id, data, expected_revision=0, publication_guard=guard
            )
        except ValueError:
            if not existing():
                raise
            guard()
    return {"positions": payload}


def load(project, binding, document_id):
    source = _source(project, binding)
    docs = project.documents(KIND, document_id=checked_id(document_id))
    if len(docs) != 1 or docs[0]["revision"] != 1:
        raise ValueError("The selected position set is unavailable")
    data = docs[0]["data"]
    validate(data, source, document_id)
    return {"positions": _payload(data)}


def list_sets(project, binding):
    # The picker reads saved summaries. Opening a set verifies the original movie.
    source = _source(project, binding, verify=False)
    sets = []
    with project.connection() as db:
        rows = db.execute(
            "SELECT id, revision, record FROM documents WHERE kind=? "
            "AND json_extract(record, '$.data.source_id')=? ORDER BY rowid DESC",
            (KIND, source["id"]),
        )

        for identifier, revision, record in rows:
            data = parse_json(record)["data"]
            if revision != 1:
                raise ValueError("A saved position set has an invalid revision")
            validate(data, source, identifier)
            sets.append(
                {
                    "id": identifier,
                    "positions_sha256": digest(data),
                    "selection": data["selection"],
                    "point_count": data["point_count"],
                }
            )
    return {"sets": sets}
