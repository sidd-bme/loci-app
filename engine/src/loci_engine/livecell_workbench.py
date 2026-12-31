"""Native phase-contrast region inference, raw measurements and data-only result readback."""

from __future__ import annotations

import numpy as np

from . import livecell_backend as model
from .native_image import native_geometry
from .quantitative import Geometry, integer, measure_objects
from .render import _display_float, png_data_url, render_overlay_rgb
from .research_channels import validate_declarations
from .research_project import SHA_PATTERN, canonical_json, checked_id
from .research_result_context import _native_level0

KIND = "livecell-cells-2d"
REQUEST = {"source_id", "source_sha256", "series", "selection"}
SELECTION = {"t", "z", "c", "level", "x", "y", "width", "height"}
DTYPES = {"image": "uint8", "labels": "uint32", "foreground": "float32", "boundary": "float32"}
BUDGET = 1024**3
BASIS = "raw-selected-channel-values-on-result-grid"


def _exact(value, keys, name):
    if not isinstance(value, dict) or set(value) != set(keys):
        raise ValueError(f"Invalid LIVECell {name}")


def _grid(source, series, s):
    m = source["metadata"]
    if (
        source.get("source_kind") != "native"
        or source.get("derivation") is not None
        or m.get("sample_semantics") != "none"
        or m.get("palette") is not None
        or "S" in m["axes"]
        or type(series) is not int
        or series != m["selected_series"]
    ):
        raise ValueError("LIVECell requires an original native scalar series")
    level = _native_level0(m["levels"][0])
    if level is None or level.dimensions.s != 1:
        raise ValueError("Invalid LIVECell native level")
    _exact(s, SELECTION, "selection")
    for k in ("t", "z", "c", "x", "y"):
        integer(s[k], k, 0, getattr(level.dimensions, k) - 1)
    integer(s["level"], "level", 0, 0)
    for size, axis in (("width", "x"), ("height", "y")):
        integer(s[size], size, 1, getattr(level.dimensions, axis) - s[axis])
    model.validate_grid([s["height"], s["width"]], m["channel_dtypes"][s["c"]])
    return native_geometry((level,), s, False)


def resolve(w, request, *, verify=False, check=None):
    _exact(request, REQUEST, "request")
    s = w.project.source(checked_id(request["source_id"]), verify=verify, check=check)
    if s["sha256"] != request["source_sha256"]:
        raise ValueError("LIVECell source fingerprint changed")
    return _grid(s, request["series"], request["selection"]), w.channel_metadata(s["id"])


def _measure(arrays, geometry, selection, channels):
    index = selection["c"]
    name = f"{index + 1}: {channels['channels'][index]['name']}"
    return measure_objects(
        arrays["labels"], geometry, {name: arrays["image"]}, working_bytes=BUDGET
    )


def execute(w, operation, request, job_id, publication_guard=None):
    from .workbench import result_summary, runtime_record

    def check():
        if publication_guard:
            publication_guard()
        j = w.project.job(checked_id(job_id))
        if j.get("owner") is not None:
            from .agent_zoo_native import require_owned_native_job

            require_owned_native_job(j, publication_guard, operation, request)
        if (
            operation not in {"livecell_preview", "livecell_segment"}
            or j["operation"] != operation
            or j["request"] != {"source_id": request["source_id"], "task_request": request}
        ):
            raise PermissionError("Start a matching native LIVECell job")
        if j["cancel_requested"] or j["state"] != "running":
            raise InterruptedError("LIVECell job was cancelled")

    check()
    geometry, channels = resolve(w, request, verify=True, check=check)
    raw, actual, s = w.load_scalar(request["source_id"], request["selection"], working_bytes=BUDGET)
    if actual != geometry or s != request["selection"]:
        raise ValueError("LIVECell registered input changed")
    raw.setflags(write=False)
    arrays, receipt = model.predict(raw, cancel_check=check)

    def guard():
        check()
        if resolve(w, request, verify=True, check=check) != (geometry, channels):
            raise ValueError("LIVECell source, calibration or channel declarations changed")

    guard()
    if operation == "livecell_preview":
        labels = arrays["labels"]
        return {
            **request,
            "geometry": geometry.to_dict(),
            "livecell": receipt,
            "object_count": int(np.count_nonzero(np.unique(labels))),
            "foreground_pixels": int(np.count_nonzero(labels)),
            "preview_overlay": png_data_url(render_overlay_rgb(_display_float(raw), labels)),
        }
    rows = _measure(arrays, geometry, s, channels)
    p = {
        "series": request["series"],
        "selection": s,
        "geometry": geometry.to_dict(),
        "channel_metadata": channels,
        "measurement_channels": [s["c"]],
        "measurement_basis": BASIS,
        "livecell": receipt,
        "working_bytes": BUDGET,
        "estimated_working_bytes": raw.size * 96,
        "runtime": runtime_record(),
        "job_id": job_id,
        "measurements": rows,
    }
    record = w.project.save_result(
        source_id=request["source_id"],
        kind=KIND,
        arrays=arrays,
        provenance=p,
        job_id=job_id,
        publication_guard=guard,
    )
    return {"result": result_summary(record), "measurements": rows[:1000]}


def validate_record(record):
    p = record["provenance"]
    if (
        record.get("schema") != "loci.research-result/v1"
        or record.get("kind") != KIND
        or record.get("parent_id") is not None
    ):
        raise ValueError("Invalid immutable LIVECell result")
    _exact(
        p,
        {
            "series",
            "selection",
            "geometry",
            "channel_metadata",
            "measurement_channels",
            "measurement_basis",
            "livecell",
            "working_bytes",
            "estimated_working_bytes",
            "runtime",
            "job_id",
            "measurements",
        },
        "provenance",
    )
    checked_id(p["job_id"])
    s = p["selection"]
    _exact(s, SELECTION, "selection")
    shape = [s["height"], s["width"]]
    model.validate_grid(shape, "uint8")
    _exact(record["arrays"], DTYPES, "array descriptors")
    if (
        any(d["shape"] != shape or d["dtype"] != DTYPES[k] for k, d in record["arrays"].items())
        or p["measurement_channels"] != [s["c"]]
        or p["working_bytes"] != BUDGET
        or p["estimated_working_bytes"] != shape[0] * shape[1] * 96
        or p["measurement_basis"] != BASIS
    ):
        raise ValueError("Invalid LIVECell measurement grid")
    from . import cpu_torch

    r = p["livecell"]
    if type(r) is not dict or not any(
        r.get("runtime") == cpu_torch.versions(model.VERSIONS, pair) for pair in cpu_torch.PAIRS
    ):
        raise ValueError("Invalid LIVECell CPU runtime")
    fixed = {
        **model.IDENTITY,
        "schema": "loci.livecell-phase-contrast/v1",
        "parameters": model.PARAMETERS,
        "runtime": r["runtime"],
        "torch_git_version": model.TORCH_COMMIT,
        "shape_yx": shape,
        "padded_shape_yx": [((n + 15) // 16) * 16 for n in shape],
    }
    _exact(r, set(fixed) | {"mean", "standard_deviation", "pixel_sha256"}, "receipt")
    _exact(r["pixel_sha256"], DTYPES, "array fingerprints")
    if (
        any(canonical_json(r[k]) != canonical_json(v) for k, v in fixed.items())
        or any(
            not isinstance(v, str) or not SHA_PATTERN.fullmatch(v)
            for v in r["pixel_sha256"].values()
        )
        or any(
            type(r[k]) not in (int, float) or not 0 <= r[k] <= 255
            for k in ("mean", "standard_deviation")
        )
    ):
        raise ValueError("Invalid LIVECell model, runtime, normalization or pixel fingerprint")


def validate_source(record, source):
    p = record["provenance"]
    geometry = _grid(source, p["series"], p["selection"])
    ch = p["channel_metadata"]
    names = source["metadata"]["channel_names"]
    if (
        record["source_id"] != source["id"]
        or record["source_sha256"] != source["sha256"]
        or ch["source_id"] != source["id"]
        or ch["source_sha256"] != source["sha256"]
        or ch["original_names"] != names
        or canonical_json(p["geometry"]) != canonical_json(geometry.to_dict())
    ):
        raise ValueError("LIVECell result differs from its registered native grid")
    validate_declarations(ch["channels"], len(names))


def validate_parents(record, results):
    validate_record(record)


def project_parents(project, record, *, check=None):
    validate_record(record)


def validate_arrays(record, arrays, *, parents=None, check=None):
    validate_record(record)
    _exact(arrays, DTYPES, "arrays")
    p = record["provenance"]
    r = p["livecell"]
    for k, data in arrays.items():
        if check:
            check()
        if (
            not isinstance(data, np.ndarray)
            or list(data.shape) != r["shape_yx"]
            or data.dtype != np.dtype(DTYPES[k])
            or model.digest(data) != r["pixel_sha256"][k]
        ):
            raise ValueError("LIVECell retained pixels disagree with model receipt")
        if k in {"foreground", "boundary"} and (
            not np.isfinite(data).all() or data.min() < 0 or data.max() > 1
        ):
            raise ValueError("Invalid retained LIVECell probabilities")
    padded = np.pad(
        arrays["image"], [(0, (-n) % 16) for n in r["shape_yx"]], mode="reflect"
    ).astype(np.float32)
    if float(padded.mean()) != r["mean"] or float(padded.std()) != r["standard_deviation"]:
        raise ValueError("LIVECell retained raw normalization disagrees with model receipt")
    measured = _measure(arrays, Geometry(**p["geometry"]), p["selection"], p["channel_metadata"])
    if canonical_json(measured) != canonical_json(p["measurements"]):
        raise ValueError("LIVECell raw measurements differ from immutable pixels")


def validate_project_arrays(project, record, *, arrays=None, check=None, working_bytes=None):
    validate_record(record)
    if (
        working_bytes is not None
        and working_bytes < record["provenance"]["estimated_working_bytes"]
    ):
        raise ValueError("LIVECell result exceeds validation memory budget")
    if arrays is None:
        arrays = {k: project.load_array(v) for k, v in record["arrays"].items()}
    validate_arrays(record, arrays, check=check)


def public_summary(record):
    return {k: record["provenance"][k] for k in ("livecell", "series", "measurement_channels")}
