"""Source-bound single-block embryo boundary inference and offline study readback."""

from __future__ import annotations

import time

import numpy as np

from . import cpu_torch
from . import embryo_boundary as model
from .native_image import native_geometry
from .quantitative import integer
from .research_channels import validate_declarations
from .research_project import SHA_PATTERN, canonical_json, checked_id
from .research_result_context import _native_level0

KIND = "embryo-boundary-probability-3d"
PREDICT = "embryo_boundary_predict"
PREVIEW = "embryo_boundary_preview"
REQUEST = {"source_id", "source_sha256", "series", "selection", "embryo_membrane_confirmed"}
SELECTION = {"t", "c", "z", "z_stop", "level", "x", "y", "width", "height"}
# Budget for native image decoding and independently validating the retained arrays.
WORKING_BYTES = 128 * 1024**2
ESTIMATED_BYTES = int(np.prod(model.SHAPE)) * 96
LAYERS = {
    "image": {
        "role": "predicted cell-boundary probability",
        "unit": "probability",
        "measured": False,
    },
    "raw": {
        "role": "original detector values",
        "unit": "as supplied detector values",
        "measured": True,
    },
}


def exact(value, fields, name):
    if not isinstance(value, dict) or set(value) != set(fields):
        raise ValueError(f"Invalid embryo {name} fields")


def digest(value):
    if not isinstance(value, str) or not SHA_PATTERN.fullmatch(value):
        raise ValueError("Invalid embryo SHA-256 identity")


def indices(selection):
    exact(selection, SELECTION, "native selection")
    for name, value in selection.items():
        integer(value, f"embryo {name}", 0, 2**31 - 1)
    shape = (selection["z_stop"] - selection["z"], selection["height"], selection["width"])
    if selection["level"] != 0 or shape != model.SHAPE:
        raise ValueError("Select one native level-zero 32 × 128 × 128 ZYX crop")
    return tuple(selection[key] for key in "zyx")


def grid(source, selection, series):
    origin = indices(selection)
    metadata = source["metadata"]
    axes = metadata.get("axes", "")
    level = _native_level0(next(iter(metadata.get("levels", ())), None))
    if (
        source.get("source_kind") != "native"
        or source.get("derivation") is not None
        or metadata.get("sample_semantics") != "none"
        or metadata.get("palette") is not None
        or "S" in axes
        or not all(key in axes for key in "ZYX")
        or level is None
        or level.dimensions.s != 1
        or type(series) is not int
        or series != metadata.get("selected_series")
    ):
        raise ValueError("Select the original scalar native ZYX embryo series")
    for key in "tc":
        integer(selection[key], key, 0, getattr(level.dimensions, key) - 1)
    dtype = np.dtype(metadata["channel_dtypes"][selection["c"]]).name
    if dtype not in model.DTYPES:
        raise ValueError("Choose a uint8, uint16 or float32 acquisition channel")
    source_shape = [getattr(level.dimensions, axis) for axis in "zyx"]
    crop = [[start, start + n] for start, n in zip(origin, model.SHAPE, strict=True)]
    if any(stop > limit for (_, stop), limit in zip(crop, source_shape, strict=True)):
        raise ValueError("The embryo region extends outside the native source grid")
    source_geometry = native_geometry((level,), {"level": 0}, True)
    return {
        "axes": "ZYX",
        "shape_zyx": list(model.SHAPE),
        "source_shape_zyx": source_shape,
        "crop_zyx_half_open": crop,
        "source_geometry": source_geometry.to_dict(),
        "output_geometry": source_geometry.cropped(origin).to_dict(),
        "raw_dtype": dtype,
        "resampled": False,
    }


def resolve(w, request):
    exact(request, REQUEST, "request")
    digest(request["source_sha256"])
    if request["embryo_membrane_confirmed"] is not True:
        raise ValueError("Confirm the selected channel shows live mouse embryo membranes")
    source = w.project.source(checked_id(request["source_id"]), verify=True)
    if source["sha256"] != request["source_sha256"] or source.get("locator_state"):
        raise ValueError("The registered embryo source fingerprint changed or is unavailable")
    return grid(source, request["selection"], request["series"]), w.channel_metadata(source["id"])


def run(w, request, job_id, publication_guard=None, *, preview=False):
    from .workbench import _png, display_scalar, result_summary

    job_id = checked_id(job_id)
    operation = PREVIEW if preview else PREDICT
    exact(request, REQUEST, "request")
    target = canonical_json({"source_id": request["source_id"], "task_request": request})
    last = float("-inf")

    def check(force=False):
        nonlocal last
        now = time.monotonic()
        if not force and now - last < 0.1:
            return
        last = now
        if publication_guard:
            publication_guard()
        job = w.project.job(job_id)
        if job.get("owner") is not None:
            from .agent_zoo_native import require_owned_native_job

            require_owned_native_job(job, publication_guard, operation, request)
        if job["operation"] != operation or canonical_json(job["request"]) != target:
            raise PermissionError("Embryo inference requires the matching manual native task")
        if job["state"] != "running" or job["cancel_requested"]:
            raise InterruptedError("Embryo boundary inference cancelled")

    check(True)
    sample, channels = resolve(w, request)
    raw, geometry, selection = w.load_scalar(
        request["source_id"], request["selection"], working_bytes=WORKING_BYTES, check=check
    )
    if (
        selection != request["selection"]
        or sample["output_geometry"] != geometry.to_dict()
        or raw.dtype.name != sample["raw_dtype"]
    ):
        raise ValueError("The native embryo source grid or dtype changed")
    image, runtime = model.predict(raw, check)
    arrays = {"raw": raw, "image": image}
    receipt = {
        **model.IDENTITY,
        "runtime_torch": runtime["versions"]["torch"],
        "sample": sample,
        "runtime": runtime,
        "raw_zyx_sha256": model.array_digest(raw),
        "input_bczyx_sha256": model.array_digest(raw.astype("<f4", copy=False)),
        "probability_zyx_sha256": model.array_digest(image),
    }
    provenance = {
        "series": request["series"],
        "selection": selection,
        "geometry": sample["output_geometry"],
        "channel_metadata": channels,
        "embryo_membrane_confirmed": True,
        "intensity_layers": LAYERS,
        "embryo_boundary": receipt,
        "measurements": [],
        "measurement_channels": [],
        "working_bytes": WORKING_BYTES,
        "estimated_working_bytes": ESTIMATED_BYTES,
        "job_id": job_id,
    }

    def guard():
        check(True)
        if resolve(w, request) != (sample, channels):
            raise ValueError(
                "Embryo source geometry or channel declarations changed during inference"
            )

    guard()
    if preview:
        index = model.SHAPE[0] // 2

        def render(array, display=None):
            rgb, _ = display_scalar(array[index], display, working_bytes=WORKING_BYTES)
            return _png(np.round(rgb * 255).astype(np.uint8))

        return {
            "adopted": False,
            "preview": True,
            "image": render(image, {"low": 0, "high": 1}),
            "raw_image": render(raw),
            "index": index,
            "selection": selection,
            "geometry": geometry.to_dict(),
            "source_id": request["source_id"],
            "source_sha256": request["source_sha256"],
            "series": request["series"],
            "model_id": model.MODEL_ID,
            "checkpoint_sha256": model.MODEL.sha256,
            "embryo_boundary": receipt,
            "layers": LAYERS,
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


def validate_record(record):
    from .workbench import geometry_from_dict

    if (
        record.get("kind") != KIND
        or record.get("schema") != "loci.research-result/v1"
        or record.get("parent_id") is not None
    ):
        raise ValueError("Invalid immutable embryo boundary result kind or ancestry")
    checked_id(record["source_id"])
    digest(record["source_sha256"])
    p = record["provenance"]
    exact(
        p,
        {
            "series",
            "selection",
            "geometry",
            "channel_metadata",
            "embryo_membrane_confirmed",
            "intensity_layers",
            "embryo_boundary",
            "measurements",
            "measurement_channels",
            "working_bytes",
            "estimated_working_bytes",
            "job_id",
        },
        "provenance",
    )
    origin = indices(p["selection"])
    checked_id(p["job_id"])
    integer(p["series"], "series", 0, 2**31 - 1)
    if (
        p["embryo_membrane_confirmed"] is not True
        or canonical_json(p["intensity_layers"]) != canonical_json(LAYERS)
        or p["measurements"] != []
        or p["measurement_channels"] != []
        or p["working_bytes"] != WORKING_BYTES
        or p["estimated_working_bytes"] != ESTIMATED_BYTES
    ):
        raise ValueError("Invalid boundary result layer semantics or memory budget")
    receipt = p["embryo_boundary"]
    hashes = {"raw_zyx_sha256", "input_bczyx_sha256", "probability_zyx_sha256"}
    exact(receipt, set(model.IDENTITY) | hashes | {"runtime", "sample"}, "model receipt")
    pair = cpu_torch.receipt_pair(receipt["runtime_torch"])
    if pair is None or canonical_json(
        {key: receipt[key] for key in model.IDENTITY}
    ) != canonical_json({**model.IDENTITY, "runtime_torch": pair[0]}):
        raise ValueError("Invalid retained embryo model identity")
    for key in hashes:
        digest(receipt[key])
    runtime = receipt["runtime"]
    expected = {
        "versions": cpu_torch.versions(model.REQUIRED_RUNTIME_VERSIONS, pair),
        "torch_git_version": model.EXPECTED_TORCH_GIT_VERSION,
        "device": "cpu",
        "intra_op_threads": 1,
        "deterministic_algorithms": True,
        "autocast": False,
    }
    exact(
        runtime,
        set(expected)
        | {"python_version", "platform", "machine", "torch_build_configuration_sha256"},
        "runtime",
    )
    digest(runtime["torch_build_configuration_sha256"])
    if canonical_json({key: runtime[key] for key in expected}) != canonical_json(expected) or any(
        not isinstance(runtime[key], str) or not 0 < len(runtime[key]) <= 256
        for key in ("python_version", "platform", "machine")
    ):
        raise ValueError("Invalid retained embryo CPU runtime identity")
    sample = receipt["sample"]
    exact(
        sample,
        {
            "axes",
            "shape_zyx",
            "source_shape_zyx",
            "crop_zyx_half_open",
            "source_geometry",
            "output_geometry",
            "raw_dtype",
            "resampled",
        },
        "native grid",
    )
    crop = [[start, start + n] for start, n in zip(origin, model.SHAPE, strict=True)]
    source_shape = sample["source_shape_zyx"]
    if (
        sample["axes"] != "ZYX"
        or sample["resampled"] is not False
        or canonical_json(sample["shape_zyx"]) != canonical_json(list(model.SHAPE))
        or canonical_json(sample["crop_zyx_half_open"]) != canonical_json(crop)
        or not isinstance(source_shape, list)
        or len(source_shape) != 3
        or any(
            type(v) is not int or v < stop or v > 2**31 - 1
            for v, (_, stop) in zip(source_shape, crop, strict=True)
        )
        or sample["raw_dtype"] not in model.DTYPES
    ):
        raise ValueError("Invalid retained embryo native grid")
    source_geometry = geometry_from_dict(sample["source_geometry"])
    if (
        source_geometry.axes != "ZYX"
        or canonical_json(source_geometry.cropped(origin).to_dict())
        != canonical_json(p["geometry"])
        or canonical_json(sample["output_geometry"]) != canonical_json(p["geometry"])
    ):
        raise ValueError("Embryo result geometry differs from the original crop")
    exact(record["arrays"], LAYERS, "array manifest")
    for name, dtype in {"image": "float32", "raw": sample["raw_dtype"]}.items():
        desc = record["arrays"][name]
        if desc["dtype"] != dtype or desc["shape"] != list(model.SHAPE):
            raise ValueError("Embryo result layers disagree with their native grid or dtype")


def validate_source(record, source):
    p = record["provenance"]
    sample = grid(source, p["selection"], p["series"])
    ch = p["channel_metadata"]
    names = list(source["metadata"].get("channel_names") or ["Intensity"])
    if (
        record["source_id"] != source["id"]
        or record["source_sha256"] != source["sha256"]
        or ch["source_id"] != source["id"]
        or ch["source_sha256"] != source["sha256"]
        or ch["original_names"] != names
        or canonical_json(sample) != canonical_json(p["embryo_boundary"]["sample"])
    ):
        raise ValueError("Embryo result differs from its registered native source")
    integer(ch["revision"], "channel revision", 0, 2**31 - 1)
    validate_declarations(ch["channels"], len(names))


def validate_arrays(record, arrays, *, parents=None, check=None):
    if check:
        check()
    validate_record(record)
    exact(arrays, LAYERS, "retained layers")
    receipt = record["provenance"]["embryo_boundary"]
    for name, hash_key in (("raw", "raw_zyx_sha256"), ("image", "probability_zyx_sha256")):
        a = arrays[name]
        if (
            not isinstance(a, np.ndarray)
            or a.shape != model.SHAPE
            or a.dtype.name != record["arrays"][name]["dtype"]
            or not np.isfinite(a).all()
            or model.array_digest(a) != receipt[hash_key]
        ):
            raise ValueError("Retained embryo voxels differ from their native numerical receipt")
    if (
        arrays["image"].min() < 0
        or arrays["image"].max() > 1
        or model.array_digest(arrays["raw"].astype("<f4", copy=False))
        != receipt["input_bczyx_sha256"]
    ):
        raise ValueError("Invalid boundary probability range or preprocessed input identity")
    if check:
        check()


def validate_project_arrays(project, record, *, arrays=None, check=None, working_bytes=None):
    if working_bytes is not None and working_bytes < ESTIMATED_BYTES:
        raise ValueError("Embryo validation exceeds the working-memory budget")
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
        "embryo_boundary": {
            **p["embryo_boundary"],
            "layers": p["intensity_layers"],
            "series": p["series"],
        }
    }
