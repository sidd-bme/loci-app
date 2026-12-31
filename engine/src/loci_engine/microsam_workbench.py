"""One manually prompted native µSAM mask with offline verification of its retained study arrays."""

from __future__ import annotations

import base64
import hashlib
import math

import numpy as np

from . import cpu_torch
from . import microsam_prompt as ms
from .indexed_portability import equal_measurements
from .native_image import native_geometry
from .quantitative import Geometry, finite_number, integer, measure_objects
from .research_channels import validate_declarations
from .research_project import SHA_PATTERN, canonical_json, checked_id
from .research_result_context import _native_level0

KIND = "microsam-box-2d"
OPERATION = "microsam_segment"
REQUEST = {"source_id", "source_sha256", "selection", "box_xyxy"}
SELECTION = {"t", "c", "z", "level", "x", "y", "width", "height"}
BUDGET = 1024**3  # Native array loading and measurement budget, independent of the ML process.
BASIS = "raw-selected-channel-values-on-result-grid"


def _exact(value, keys, name):
    if not isinstance(value, dict) or set(value) != keys:
        raise ValueError(f"Invalid µSAM {name}")


def _shape(selection):
    _exact(selection, SELECTION, "selection")
    for axis in ("level", "x", "y"):
        integer(selection[axis], axis, 0, 0)
    for axis in ("t", "c", "z"):
        integer(selection[axis], axis, 0, 2**31 - 1)
    h, w = (integer(selection[k], k, 2, 4096) for k in ("height", "width"))
    if h * w > 4_194_304:
        raise ValueError("µSAM plane exceeds its native pixel limit")
    return h, w


def _box(value, h, w):
    if not isinstance(value, list) or len(value) != 4:
        raise ValueError("µSAM requires one native XYXY box")
    box = [
        float(np.float32(finite_number(v, "µSAM box", 0, bound - 1)))
        for v, bound in zip(value, (w, h, w, h), strict=True)
    ]
    if box[0] >= box[2] or box[1] >= box[3]:
        raise ValueError("µSAM box must have ordered, distinct native pixel centres")
    return box


def _native(source, selection):
    h, w = _shape(selection)
    meta = source["metadata"]
    if (
        source.get("source_kind") != "native"
        or source.get("derivation") is not None
        or meta.get("sample_semantics") != "none"
        or meta.get("palette") is not None
        or "S" in meta["axes"]
    ):
        raise ValueError("µSAM requires an original native scalar series")
    level = _native_level0(meta["levels"][0])
    if (
        level is None
        or level.dimensions.s != 1
        or (level.dimensions.y, level.dimensions.x) != (h, w)
    ):
        raise ValueError("µSAM requires the entire native scalar level-zero plane")
    for axis in ("t", "c", "z"):
        integer(selection[axis], axis, 0, getattr(level.dimensions, axis) - 1)
    dtype = np.dtype(meta["channel_dtypes"][selection["c"]])
    if dtype.name not in {"uint8", "uint16", "float32"}:
        raise ValueError("µSAM supports uint8, uint16 and float32 source channels")
    return meta["selected_series"], native_geometry((level,), selection, False), dtype


def resolve(w, request, *, verify=True, check=None, preview=False):
    keys = REQUEST
    if isinstance(request, dict) and "model_id" in request:
        keys = keys | {"model_id"}
    if isinstance(request, dict) and "expected_mask_sha256" in request:
        expected = request["expected_mask_sha256"]
        if preview or not isinstance(expected, str) or not SHA_PATTERN.fullmatch(expected):
            raise ValueError("Only a saved µSAM run can require an exact preview mask")
        keys = keys | {"expected_mask_sha256"}
    _exact(request, keys, "source request")
    ms.variant(request.get("model_id", ms.MODEL_ID))
    source = w.project.source(checked_id(request["source_id"]), verify=verify, check=check)
    if source["sha256"] != request["source_sha256"]:
        raise ValueError("µSAM registered source fingerprint changed")
    selection = request["selection"]
    native = _native(source, selection)
    box = _box(request["box_xyxy"], selection["height"], selection["width"])
    return (*native, box, w.channel_metadata(source["id"]))


def _digest(a):
    return hashlib.sha256(memoryview(np.ascontiguousarray(a)).cast("B")).hexdigest()


def _measure(image, labels, p, budget):
    c = p["selection"]["c"]
    name = f"{c + 1}: {p['channel_metadata']['channels'][c]['name']}"
    return measure_objects(labels, Geometry(**p["geometry"]), {name: image}, working_bytes=budget)


def _predict(raw, box, check, *, model_id, session, plane_binding):
    return ms.predict_study_box(
        raw,
        box_xyxy=box,
        model_id=model_id,
        cancel_check=check,
        session=session,
        plane_binding=plane_binding,
    )


def run(w, request, job_id, publication_guard=None, *, preview=False):
    from .segmentation_preview import label_preview
    from .workbench import result_summary, runtime_record

    identity = checked_id(job_id)
    task_json = canonical_json({"source_id": request["source_id"], "task_request": request})

    def check():
        if publication_guard:
            publication_guard()
        job = w.project.job(identity)
        operation = "microsam_preview" if preview else OPERATION
        if job.get("owner") is not None:
            from .agent_zoo_native import require_owned_native_job

            require_owned_native_job(job, publication_guard, operation, request)
        if (
            job["operation"] != operation
            or canonical_json(job["request"]) != task_json
            or canonical_json({"source_id": request["source_id"], "task_request": request})
            != task_json
        ):
            raise PermissionError("µSAM requires the matching manually submitted native box job")
        if job["state"] != "running" or job["cancel_requested"]:
            raise InterruptedError("µSAM job stopped before mask publication")

    check()
    plan = resolve(w, request, check=check, preview=preview)
    series, geometry, dtype, box, channels = plan
    raw, loaded_geometry, selection = w.load_scalar(
        request["source_id"], request["selection"], working_bytes=BUDGET, check=check
    )
    if (
        geometry != loaded_geometry
        or selection != request["selection"]
        or raw.shape != _shape(selection)
        or raw.dtype != dtype
    ):
        raise ValueError("µSAM native source geometry or dtype changed before inference")
    raw.setflags(write=False)
    model_id = ms.variant(request.get("model_id", ms.MODEL_ID)).model_id
    # A frame can have identical values in two studies, channels or timepoints.
    scope = {k: request[k] for k in ("source_id", "source_sha256", "selection")}
    binding = hashlib.sha256(canonical_json(scope).encode()).hexdigest()
    if w.microsam_session is None:
        w.microsam_session = ms.PromptSession()
    output = _predict(
        raw, box, check, model_id=model_id, session=w.microsam_session, plane_binding=binding
    )
    check()
    if (
        not isinstance(output, ms.PromptMask)
        or not isinstance(output.mask_yx, np.ndarray)
        or output.mask_yx.shape != raw.shape
        or output.mask_yx.dtype != np.bool_
    ):
        raise ValueError("µSAM returned an invalid native binary mask")
    labels = output.mask_yx.astype("<u4")
    p = {
        "series": series,
        "selection": selection,
        "geometry": geometry.to_dict(),
        "channel_metadata": channels,
        "measurement_channels": [selection["c"]],
        "measurement_basis": BASIS,
        "box_xyxy": request["box_xyxy"],
        "microsam": output.receipt,
        "working_bytes": BUDGET,
        "estimated_working_bytes": raw.size * 96,
        "runtime": runtime_record(),
        "job_id": identity,
    }
    _receipt(p, raw.dtype)
    if output.receipt["model"] != model_id:
        raise ValueError("µSAM mask does not match the selected checkpoint")
    if (
        _digest(raw) != output.receipt["source_sha256"]
        or _digest(output.mask_yx) != output.receipt["mask_sha256"]
    ):
        raise ValueError("µSAM execution receipt differs from the source or returned mask")

    def guard():
        check()
        if resolve(w, request, verify=False, preview=preview) != plan:
            raise ValueError("µSAM source geometry, channels or prompt changed before publication")

    guard()
    if preview:
        resolve(w, request, verify=True, check=check, preview=True)
        display = label_preview(request, geometry, output.receipt, raw, {"Box mask": labels})
        # Native YX, first pixel in the low bit. At most 512 KiB before transport.
        bits = np.packbits(output.mask_yx, bitorder="little")
        display["mask_yx_lsb"] = base64.b64encode(bits).decode("ascii")
        return display
    expected = request.get("expected_mask_sha256")
    if expected is not None and output.receipt["mask_sha256"] != expected:
        raise ValueError(
            "The µSAM mask changed since preview. Preview the box again before saving."
        )
    p["measurements"] = _measure(raw, labels, p, BUDGET)
    record = w.project.save_result(
        source_id=request["source_id"],
        kind=KIND,
        arrays={"image": raw, "labels": labels},
        provenance=p,
        job_id=identity,
        publication_guard=guard,
    )
    return {"result": result_summary(record), "measurements": p["measurements"]}


def _receipt(p, dtype):
    h, w = _shape(p["selection"])
    box = _box(p["box_xyxy"], h, w)
    scale = 1024 / max(h, w)
    r = p["microsam"]
    if not isinstance(r, dict):
        raise ValueError("Invalid µSAM numerical receipt")
    fixed = {
        **ms.receipt_identity(ms.variant(r.get("model"))),
        "axes": "YX",
        "shape_yx": [h, w],
        "source_dtype": dtype.str,
        "normalization": "float32 min-max over YX, epsilon 1e-7, truncate uint8, repeat RGB",
        "resized_yx": [int(h * scale + 0.5), int(w * scale + 0.5)],
        "encoder_canvas_yx": [1024, 1024],
        "resampling": "bilinear, antialias, align_corners=False; pad bottom/right",
        "prompt": {"kind": "box", "frame": "zero-based native pixel centres", "xyxy": box},
        "output": "single prompted binary mask",
        "multimask_output": False,
        "threshold_logits": 0.0,
    }
    digests = {"source_sha256", "uint8_sha256", "mask_sha256"}
    _exact(
        r,
        set(fixed) | digests | {"input_min_max", "foreground_pixels", "predicted_iou", "runtime"},
        "numerical receipt",
    )
    if any(canonical_json(r[k]) != canonical_json(v) for k, v in fixed.items()):
        raise ValueError("µSAM numerical provenance disagrees with the pinned box model or grid")
    if any(not isinstance(r[k], str) or not SHA_PATTERN.fullmatch(r[k]) for k in digests):
        raise ValueError("µSAM numerical receipt needs exact pixel digests")
    rt = r["runtime"]
    runtime = {
        "torch_git": ms.TORCH_GIT,
        "numpy": "2.4.6",
        "device": "cpu",
        "threads": 1,
    }
    _exact(rt, set(runtime) | {"torch", "torchvision", "sam_source_sha256"}, "numerical runtime")
    if (
        (rt["torch"], rt["torchvision"]) not in cpu_torch.PAIRS
        or not isinstance(rt["sam_source_sha256"], str)
        or rt["sam_source_sha256"] not in ms.SAM_SOURCES
        or any(canonical_json(rt[k]) != canonical_json(v) for k, v in runtime.items())
    ):
        raise ValueError("µSAM numerical runtime identity disagrees")
    bounds = r["input_min_max"]
    if (
        not isinstance(bounds, list)
        or len(bounds) != 2
        or not all(type(v) is float and math.isfinite(v) for v in bounds)
        or bounds[0] >= bounds[1]
        or type(r["predicted_iou"]) is not float
        or not math.isfinite(r["predicted_iou"])
    ):
        raise ValueError("Invalid µSAM intensity range or model score")
    integer(r["foreground_pixels"], "µSAM foreground pixels", 0, h * w)


def validate_record(record):
    p = record["provenance"]
    _exact(
        p,
        {
            "series",
            "selection",
            "geometry",
            "channel_metadata",
            "measurement_channels",
            "measurement_basis",
            "box_xyxy",
            "microsam",
            "working_bytes",
            "estimated_working_bytes",
            "runtime",
            "job_id",
            "measurements",
        },
        "result provenance",
    )
    _exact(record["arrays"], {"image", "labels"}, "retained arrays")
    if (
        record.get("schema") != "loci.research-result/v1"
        or record.get("kind") != KIND
        or record.get("parent_id") is not None
    ):
        raise ValueError("Invalid immutable µSAM study result")
    checked_id(p["job_id"])
    integer(p["series"], "µSAM series", 0, 2**31 - 1)
    s = p["selection"]
    h, w = _shape(s)
    a = record["arrays"]
    dtype = np.dtype(a["image"]["dtype"])
    if (
        dtype.name not in {"uint8", "uint16", "float32"}
        or a["labels"]["dtype"] != "uint32"
        or any(v["shape"] != [h, w] for v in a.values())
        or canonical_json(p["measurement_channels"]) != canonical_json([s["c"]])
        or p["working_bytes"] != BUDGET
        or p["estimated_working_bytes"] != h * w * 96
        or p["measurement_basis"] != BASIS
        or Geometry(**p["geometry"]).axes != "YX"
    ):
        raise ValueError("µSAM native measurement or retained grid disagrees")
    _receipt(p, dtype)
    rows = p["measurements"]
    count = p["microsam"]["foreground_pixels"]
    if (
        not isinstance(rows, list)
        or len(rows) != int(count > 0)
        or (count and (rows[0]["label"] != 1 or rows[0]["voxel_count"] != count))
    ):
        raise ValueError("µSAM binary mask and measured foreground disagree")


def validate_source(record, source):
    p = record["provenance"]
    series, geometry, dtype = _native(source, p["selection"])
    channel = p["channel_metadata"]
    names = source["metadata"]["channel_names"]
    _exact(
        channel,
        {"source_id", "source_sha256", "original_names", "channels", "revision", "basis"},
        "channel metadata",
    )
    integer(channel["revision"], "channel revision", 0, 2**31 - 1)
    if (
        record["source_id"] != source["id"]
        or record["source_sha256"] != source["sha256"]
        or channel["source_id"] != source["id"]
        or channel["source_sha256"] != source["sha256"]
        or channel["original_names"] != names
        or p["series"] != series
        or canonical_json(p["geometry"]) != canonical_json(geometry.to_dict())
        or dtype != np.dtype(record["arrays"]["image"]["dtype"])
    ):
        raise ValueError("µSAM result differs from its registered source, series or channel")
    if canonical_json(validate_declarations(channel["channels"], len(names))) != canonical_json(
        channel["channels"]
    ):
        raise ValueError("µSAM channel declarations are not canonical")


def validate_parents(record, _results):
    validate_record(record)


def project_parents(_project, record, *, check=None):
    validate_record(record)
    if check:
        check()


def validate_arrays(record, arrays, *, parents=None, check=None, working_bytes=BUDGET):
    validate_record(record)
    if check:
        check()
    _exact(arrays, {"image", "labels"}, "retained arrays")
    p = record["provenance"]
    r = p["microsam"]
    for key, value in arrays.items():
        d = record["arrays"][key]
        if (
            not isinstance(value, np.ndarray)
            or value.dtype != np.dtype(d["dtype"])
            or list(value.shape) != d["shape"]
        ):
            raise ValueError("Invalid µSAM retained array descriptor")
    image, labels = arrays["image"], arrays["labels"]
    if labels.max() > 1:
        raise ValueError("µSAM foreground labels must use binary ID 1")
    mask = labels != 0
    _, encoded, _, bounds = ms._prepare(image, p["box_xyxy"])
    if (
        _digest(image) != r["source_sha256"]
        or _digest(mask) != r["mask_sha256"]
        or _digest(encoded) != r["uint8_sha256"]
        or list(bounds) != r["input_min_max"]
        or int(np.count_nonzero(mask)) != r["foreground_pixels"]
    ):
        raise ValueError("Retained µSAM source or binary mask differs from its execution receipt")
    if not equal_measurements(_measure(image, labels, p, working_bytes), p["measurements"]):
        raise ValueError("Retained µSAM raw measurements disagree with original pixels")
    if check:
        check()


def validate_project_arrays(project, record, *, arrays=None, check=None, working_bytes=None):
    validate_record(record)
    budget = BUDGET if working_bytes is None else min(working_bytes, BUDGET)
    if budget < record["provenance"]["estimated_working_bytes"]:
        raise ValueError("µSAM retained validation exceeds the working-memory budget")
    if arrays is None:
        arrays = {k: project.load_array(d) for k, d in record["arrays"].items()}
    validate_arrays(record, arrays, check=check, working_bytes=budget)


def public_summary(record):
    return {"microsam": record["provenance"]["microsam"]}
