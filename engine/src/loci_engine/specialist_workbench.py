"""Registered, cancellable inference for bounded native scalar and RGB specialists.

A job produces one immutable result. All labels and statistics refer to the same
level-zero detector grid, even when the model operates on a transformed copy.
"""

from __future__ import annotations

import hashlib
import math
import time

import numpy as np

from . import cpu_torch
from . import histology_specialist as histology
from . import zoo_specialists as zoo
from .instanseg_spec import EXPECTED_TORCH_GIT_VERSION, REQUIRED_RUNTIME_VERSIONS
from .native_image import native_geometry
from .quantitative import Geometry, integer, measure_objects
from .research_channels import validate_declarations
from .research_project import SHA_PATTERN, canonical_json, checked_id
from .research_result_context import _native_level0

OP = "specialist_predict"
REQUEST = {"source_id", "source_sha256", "series", "selection", "model_id", "invert"}
SELECTION = {"t", "z", "c", "x", "y", "width", "height", "level"}
WORKING_BYTES = 1024**3
RAW = {"role": "original detector values", "unit": "as supplied detector values", "measured": True}
ROLES = {
    "tissue": "tissue score before slide masking",
    "collagen": "collagen score before slide masking",
    "axon": "axon projection score",
    "myelin": "myelin sheath score",
    "microtubules": "microtubules estimate",
    "centromeres": "centromeres estimate",
    "golgi": "Golgi estimate",
    "sox2": "SOX2 estimate",
    "gap": "scratch gap score",
    "dendrite": "dendrite score",
    "spine": "dendritic spine score",
    "mitochondria": "mitochondrial foreground score",
    "wall": "cell wall score",
    "nucleus": "nuclear foreground score",
    "boundary": "predicted boundary score",
    "foreground": "foreground score",
    "restored": "restored intensity estimate",
    "center_distance": "normalized distance to cell center",
    "boundary_distance": "normalized distance to cell boundary",
    "synapse_heatmap": "CtBP2 ribbon response",
}


def _exact(v, keys, description):
    if type(v) is not dict or set(v) != set(keys):
        raise ValueError(f"Invalid local model {description}.")


def _digest(array):
    return hashlib.sha256(np.ascontiguousarray(array)).hexdigest()


def _shape(model, s):
    volume = len(model.fixed_shape) == 3
    _exact(s, SELECTION | ({"z_stop"} if volume else set()), "region")
    for key, value in s.items():
        integer(value, key, 0, 2**31 - 1)
    yx = (s["height"], s["width"])
    shape = (s["z_stop"] - s["z"], *yx) if volume else yx
    if s["level"] != 0 or model.family in {"tracking", "marker", "painting"}:
        raise ValueError("Select an original image at native resolution.")
    if model.family == "roots" and (s["x"] or s["y"]):
        raise ValueError("Use the whole rhizotron field.")
    if model.family == "phase" and (s["x"] or s["y"]):
        raise ValueError("Use the full phase contrast field.")
    if model.family == "nafnet":
        from .zoo_nafnet import STEP

        if any(side % STEP for side in yx):
            raise ValueError(f"Use a width and height divisible by {STEP} for NAFNet.")
    if model.family == "scratch" and (s["x"] or s["y"]):
        raise ValueError("Use the entire brightfield field for a scratch assay.")
    if model.fixed_shape:
        if shape != model.fixed_shape:
            dims = " × ".join(map(str, model.fixed_shape))
            raise ValueError(f"{model.name} requires a native {dims} block.")
    elif min(yx) < model.min_side or max(yx) > model.max_side or math.prod(yx) > model.max_pixels:
        raise ValueError(
            f"Choose a region with {model.min_side}–{model.max_side} pixels per side "
            f"and at most {model.max_pixels:,} pixels in total."
        )
    return shape


def _psr_grid(model, shape, geometry):
    from .zoo_collagen import plan_grid

    factor = {"nm": 0.001, "um": 1.0, "mm": 1000.0, "m": 1_000_000.0}.get(geometry.unit)
    if factor is None or geometry.axes != "YX" or geometry.frame != "image":
        raise ValueError("PSR scores need a tile with calibrated native Y and X spacing.")
    spacing = [step * factor for step in geometry.orthogonal_spacing()]
    return plan_grid(model.id, shape, spacing_yx_um=spacing)


def _grid(source, series, s, model):
    shape = _shape(model, s)
    meta = source["metadata"]
    dims = len(shape)
    level = _native_level0(next(iter(meta.get("levels", ())), None))
    if (
        source.get("source_kind") != "native"
        or source.get("derivation") is not None
        or meta.get("palette") is not None
        or not set("ZYX"[-dims:]).issubset(meta["axes"])
        or type(series) is not int
        or series != meta["selected_series"]
        or level is None
    ):
        raise ValueError("Select an original image in the native series.")
    if model.family == "histology" or model.rgb_map:
        histology.check_source(source, level, allow_opaque_alpha=not model.rgb_map)
        if model.family == "roots" and (level.dimensions.y, level.dimensions.x) != shape:
            raise ValueError("Use a full native rhizotron image, 256–1024 px per side.")
    elif meta.get("sample_semantics") != "none" or "S" in meta["axes"] or level.dimensions.s != 1:
        raise ValueError("Select an original scalar channel in the native series.")
    if model.family == "phase" and (level.dimensions.y, level.dimensions.x) != model.fixed_shape:
        raise ValueError("Use the full 720 × 576 px phase contrast image, without cropping.")
    if model.family == "scratch" and (level.dimensions.y, level.dimensions.x) != model.fixed_shape:
        raise ValueError(
            "Select a full 2452 × 2056 px brightfield field, without cropping or resizing."
        )
    for k in ("t", "z", "c", "x", "y"):
        integer(s[k], k, 0, getattr(level.dimensions, k) - 1)
    if (
        s["x"] + s["width"] > level.dimensions.x
        or s["y"] + s["height"] > level.dimensions.y
        or s.get("z_stop", s["z"] + 1) > level.dimensions.z
    ):
        raise ValueError("The local model region extends beyond the source.")
    dtype = np.dtype(meta["channel_dtypes"][s["c"]]).name
    if dtype not in model.dtypes:
        raise ValueError(f"{model.name} needs {', '.join(model.dtypes)} data.")
    geometry = native_geometry((level,), s, dims == 3)
    if model.family == "histology":
        histology.plan(model, shape, geometry)
    if model.family == "collagen":
        _psr_grid(model, shape, geometry)
    if model.family == "subcell" and (
        geometry.axes != "ZYX"
        or geometry.unit not in {"nm", "um", "mm", "m"}
        or meta.get("plane_positions")
        or not all(math.isfinite(v) and v > 0 for v in geometry.orthogonal_spacing())
    ):
        raise ValueError("SubCellSeg needs a calibrated, regular ZYX stack.")
    if model.family in {"dendrites", "myelin"} and model.spacing_um:
        multiplier = {"nm": 0.001, "um": 1.0, "mm": 1000.0, "m": 1_000_000.0}.get(geometry.unit)
        if multiplier is None or not all(
            math.isclose(step * multiplier, target, rel_tol=1e-6, abs_tol=1e-10)
            for step, target in zip(geometry.orthogonal_spacing(), model.spacing_um, strict=True)
        ):
            if model.family == "myelin":
                raise ValueError("AxonDeepSeg requires 0.1 µm per pixel on both axes.")
            raise ValueError(
                "This DeepD3 model requires 94 nm per pixel on both axes. "
                "Choose a mixed-scale model for other spacings."
            )
    return geometry, dtype


def _validate_model(model_id, invert):
    model = zoo.profile(model_id)
    if type(invert) is not bool or (invert and model.family != "gel"):
        raise ValueError("Only gel models support dark bands on a light background.")
    return model


def resolve(w, request, *, check=None, verify=False):
    if type(request) is not dict:
        raise ValueError("Invalid local model request.")
    model = _validate_model(request.get("model_id"), request.get("invert"))
    rgb = model.family == "histology"
    specimen = zoo.SPECIMENS.get(model.id)
    extra = {"declared_stain"} if rgb else {"declared_specimen"} if specimen else set()
    _exact(request, REQUEST | extra, "request")
    if specimen and request["declared_specimen"] != specimen:
        raise ValueError("Choose the matching specimen and channel for this model.")
    if rgb and request["declared_stain"] != histology.STAIN:
        raise ValueError("Declare H&E from the acquisition records before running this model.")
    source = w.project.source(checked_id(request["source_id"]), verify=verify, check=check)
    if source["sha256"] != request["source_sha256"] or source.get("locator_state"):
        raise ValueError("The native model source changed or is offline.")
    geometry, dtype = _grid(source, request["series"], request["selection"], model)
    return (
        model,
        geometry,
        dtype,
        (
            source["metadata"]["sample_semantics"]
            if rgb or model.rgb_map
            else w.channel_metadata(source["id"])
        ),
    )


def _fields(model):
    """The default view is the detector for labels and the first score otherwise."""
    if "labels" in model.outputs:
        return {key: key for key in model.outputs}
    return {key: ("image" if i == 0 else key) for i, key in enumerate(model.outputs)}


def _layers(model):
    result = {_raw_key(model): RAW}
    if model.rgb_map:
        result["rgb"] = {"role": "original RGB", "unit": "uint8 RGB samples", "measured": False}
    for key, field in _fields(model).items():
        if key == "labels":
            continue
        if model.family == "cochlea" and key == "foreground":
            role = (
                "inner hair cell score"
                if model.id.startswith("cochlea-ihc")
                else "spiral ganglion soma score"
            )
        elif model.family == "myelin" and key == "axon":
            role = "axon cross-section score"
        elif model.family == "phase":
            role = "pancreatic cell foreground score"
        elif model.family == "roots":
            role = "root foreground score"
        elif key == "probability":
            role = "gel band score" if model.family == "gel" else "mitochondrial score"
        else:
            role = ROLES[key]
        unit = "estimated detector values" if key == "restored" else "probability"
        if model.rgb_map or model.family in {
            "mitofluo",
            "dendrites",
            "myelin",
            "scratch",
            "phase",
            "cochlea",
            "em",
            "mgx",
            "trailmap",
            "subcell",
        }:
            unit = "unitless score"
        if model.family == "scsplit":
            unit = "estimated component intensity"
        elif key == "synapse_heatmap":
            unit = "unitless response"
        elif key in {"center_distance", "boundary_distance"}:
            unit = "normalized distance"
        result[field] = {"role": role, "unit": unit, "measured": False}
    return result


def score_area(project, result, *, image=None):
    """Derive descriptive pixel counts on a verified full field before display resampling."""
    if result["kind"] != "specialist-maps-2d":
        return None
    model_id = result["provenance"]["specialist"]["model"]["id"]
    if model_id not in {"phase-pancreatic-unet", "scratch-unet-v3-seed42"}:
        return None
    model = zoo.profile(model_id)
    if image is None:
        image = project.load_array(result["arrays"]["image"])
    if (
        image.dtype != np.float32
        or image.shape != model.fixed_shape
        or not 0 <= image.min() <= image.max() <= 1
        or result["provenance"]["intensity_layers"]["image"] != _layers(model)["image"]
    ):
        raise ValueError("The field score does not match its registered model and native grid.")
    # These counts are descriptive. Keep exact cutoffs out of the display transformation.
    levels = (0.50, 0.65) if model.family == "scratch" else (0.50,)
    return {
        "operator": ">",
        "total_px": image.size,
        "levels": [
            {"score": t, "pixels": int(np.count_nonzero(image > np.float32(t)))} for t in levels
        ],
    }


def _raw_key(model):
    if model.rgb_map:
        return "rgb"
    return "image" if "labels" in model.outputs else "raw"


def _measure(arrays, geometry, s, channels):
    if "labels" not in arrays:
        return []
    c = s["c"]
    name = f"{c + 1}: {channels['channels'][c]['name']}"
    return measure_objects(
        arrays["labels"], geometry, {name: arrays["image"]}, working_bytes=WORKING_BYTES
    )


def _receipt(model, invert, arrays, torch_version):
    return {
        "schema": "loci.native-specialist/v1",
        "model": model.identity(),
        **({"declared_specimen": zoo.SPECIMENS[model.id]} if model.id in zoo.SPECIMENS else {}),
        "invert": invert,
        "torch": torch_version,
        "torch_git": EXPECTED_TORCH_GIT_VERSION,
        "device": "cpu",
        "threads": 1,
        "resampled": model.family == "scratch",
        "pixel_sha256": {key: _digest(data) for key, data in arrays.items()},
    }


def execute(w, request, job_id, publication_guard=None):
    from .workbench import result_summary, runtime_record

    last = None
    target = canonical_json({"source_id": request["source_id"], "task_request": request})

    def check(force=False):
        nonlocal last
        now = time.monotonic()
        if not force and last is not None and now - last < 0.1:
            return
        last = now
        if publication_guard:
            publication_guard()
        job = w.project.job(checked_id(job_id))
        if job.get("owner") is not None:
            from .agent_zoo import require_owned_job

            require_owned_job(job, publication_guard)
        if job["operation"] != OP or canonical_json(job["request"]) != target:
            raise PermissionError("Start the matching authorized local model task.")
        if job["state"] != "running" or job["cancel_requested"]:
            raise InterruptedError("Local model task cancelled.")

    check(True)
    binding = resolve(w, request, check=check, verify=True)
    model, geometry, dtype, channels = binding
    rgb = model.family == "histology"
    raw, actual, s = w.load_scalar(
        request["source_id"],
        request["selection"],
        working_bytes=WORKING_BYTES,
        check=check,
        allow_rgb=rgb or model.rgb_map,
    )
    if actual != geometry or s != request["selection"] or raw.dtype.name != dtype:
        raise ValueError("The selected model input changed.")
    raw.setflags(write=False)
    if rgb:
        arrays, receipt = histology.predict(model, raw, geometry, channels, check)
        rows = measure_objects(arrays["labels"], geometry, working_bytes=WORKING_BYTES)
    else:
        grid = _psr_grid(model, raw.shape[:2], geometry) if model.family == "collagen" else None
        outputs = zoo.predict(
            model,
            raw,
            invert=request["invert"],
            check=check,
            **({"spacing_yx_um": grid["spacing_yx_um"]} if grid else {}),
        )
        _exact(outputs, model.outputs, "output fields")
        arrays = {_raw_key(model): raw}
        arrays.update({dst: outputs[src] for src, dst in _fields(model).items()})
        receipt = _receipt(model, request["invert"], arrays, cpu_torch.local_pair()[0])
        rows = _measure(arrays, geometry, s, channels)
    runtime = runtime_record()
    runtime.update(requested_device="cpu", backend="torch-cpu")
    provenance = {
        "series": request["series"],
        "selection": s,
        "geometry": geometry.to_dict(),
        "channel_metadata": None if rgb or model.rgb_map else channels,
        "measurement_channels": [s["c"]] if "labels" in arrays and not rgb else [],
        "measurement_basis": histology.BASIS
        if rgb
        else "raw-selected-channel-values-on-result-grid"
        if "labels" in arrays
        else None,
        "intensity_layers": {} if rgb else _layers(model),
        "specialist": receipt,
        "working_bytes": WORKING_BYTES,
        "estimated_working_bytes": math.prod(raw.shape[:2]) * 96
        if rgb or model.rgb_map
        else raw.size * 96,
        "runtime": runtime,
        "job_id": job_id,
        "measurements": rows,
    }

    def guard():
        check(True)
        if resolve(w, request, check=check, verify=True) != binding:
            raise ValueError("The model source, calibration or channel assignment changed.")

    guard()
    result = w.project.save_result(
        source_id=request["source_id"],
        kind=model.kind,
        arrays=arrays,
        provenance=provenance,
        job_id=job_id,
        publication_guard=guard,
    )
    return {"result": result_summary(result), "measurements": rows[:1000]}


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
            "intensity_layers",
            "specialist",
            "working_bytes",
            "estimated_working_bytes",
            "runtime",
            "job_id",
            "measurements",
        },
        "result",
    )
    r = p["specialist"]
    if record.get("kind") == histology.KIND:
        checked_id(p["job_id"])
        try:
            model = _validate_model(r["model"]["id"], r["invert"])
            histology.validate_record(record, model, _shape(model, p["selection"]), WORKING_BYTES)
        except (KeyError, TypeError, AttributeError) as exc:
            raise ValueError("Invalid H&E model or prediction receipt.") from exc
        return model
    if type(r) is not dict or type(r.get("model")) is not dict:
        raise ValueError("Invalid model identity.")
    m = _validate_model(r["model"].get("id"), r.get("invert"))
    specimen = zoo.SPECIMENS.get(m.id)
    _exact(
        r,
        {
            "schema",
            "model",
            "invert",
            "torch",
            "torch_git",
            "device",
            "threads",
            "resampled",
            "pixel_sha256",
        }
        | ({"declared_specimen"} if specimen else set()),
        "identity",
    )
    if (
        m.family == "histology"
        or r.get("declared_specimen") != specimen
        or record.get("schema") != "loci.research-result/v1"
        or record.get("kind") != m.kind
        or record.get("parent_id") is not None
        or r["schema"] != "loci.native-specialist/v1"
        or r["resampled"] is not (m.family == "scratch")
        or r["device"] != "cpu"
        or type(r["threads"]) is not int
        or r["threads"] != 1
        or canonical_json(r["model"]) != canonical_json(m.identity())
        or cpu_torch.receipt_pair(r["torch"]) is None
        or r["torch_git"] != EXPECTED_TORCH_GIT_VERSION
        or not isinstance(p["runtime"], dict)
        or p["runtime"].get("numpy") != REQUIRED_RUNTIME_VERSIONS["numpy"]
        or p["runtime"].get("backend") != "torch-cpu"
        or p["runtime"].get("resolved_device") != "cpu"
    ):
        raise ValueError("Invalid local model revision or CPU runtime.")
    checked_id(p["job_id"])
    s = p["selection"]
    shape = _shape(m, s)
    fields = set(_fields(m).values()) | {_raw_key(m)}
    _exact(record["arrays"], fields, "array descriptors")
    _exact(r["pixel_sha256"], fields, "pixel identities")
    for name, a in record["arrays"].items():
        expected = (
            m.dtypes if name == _raw_key(m) else (("uint32",) if name == "labels" else ("float32",))
        )
        digest = r["pixel_sha256"][name]
        if (
            a["dtype"] not in expected
            or a["shape"] != ([*shape, 3] if name == "rgb" else list(shape))
            or not isinstance(digest, str)
            or not SHA_PATTERN.fullmatch(digest)
        ):
            raise ValueError("Invalid local model array descriptor.")
    labels = "labels" in fields
    if (
        canonical_json(p["intensity_layers"]) != canonical_json(_layers(m))
        or (m.rgb_map and p["channel_metadata"] is not None)
        or p["working_bytes"] != WORKING_BYTES
        or p["estimated_working_bytes"] != math.prod(shape) * 96
        or canonical_json(p["measurement_channels"]) != canonical_json([s["c"]] if labels else [])
        or p["measurement_basis"]
        != ("raw-selected-channel-values-on-result-grid" if labels else None)
        or not isinstance(p["measurements"], list)
        or (not labels and p["measurements"])
    ):
        raise ValueError("Invalid local model layers or measurement basis.")
    return m


def validate_source(record, source):
    model = validate_record(record)
    p = record["provenance"]
    geometry, dtype = _grid(source, p["series"], p["selection"], model)
    if model.family == "histology":
        if (
            record["source_id"] != source["id"]
            or record["source_sha256"] != source["sha256"]
            or p["specialist"]["source_samples"] != source["metadata"]["sample_semantics"]
            or canonical_json(p["geometry"]) != canonical_json(geometry.to_dict())
        ):
            raise ValueError("H&E result differs from its registered source or calibration.")
        return
    if (
        record["source_id"] != source["id"]
        or record["source_sha256"] != source["sha256"]
        or record["arrays"][_raw_key(model)]["dtype"] != dtype
        or canonical_json(p["geometry"]) != canonical_json(geometry.to_dict())
    ):
        raise ValueError("Local model result differs from its registered native source.")
    if model.rgb_map:
        return
    ch = p["channel_metadata"]
    names = source["metadata"]["channel_names"]
    if (
        ch["source_id"] != source["id"]
        or ch["source_sha256"] != source["sha256"]
        or ch["original_names"] != names
    ):
        raise ValueError("Local model result differs from its registered native source.")
    validate_declarations(ch["channels"], len(names))


def validate_parents(record, results):
    validate_record(record)


def project_parents(project, record, *, check=None):
    validate_record(record)


def validate_arrays(record, arrays, *, parents=None, check=None):
    model = validate_record(record)
    _exact(arrays, record["arrays"], "arrays")
    p = record["provenance"]
    if model.family == "histology":
        histology.validate_arrays(p, arrays, check=check)
        return
    pixels = p["specialist"]["pixel_sha256"]
    for name, a in arrays.items():
        if check:
            check()
        descriptor = record["arrays"][name]
        if (
            not isinstance(a, np.ndarray)
            or np.ma.isMaskedArray(a)
            or list(a.shape) != descriptor["shape"]
            or str(a.dtype) != descriptor["dtype"]
            or not np.isfinite(a).all()
            or _digest(a) != pixels[name]
        ):
            raise ValueError("Retained pixels differ from the local prediction.")
        if (
            name not in {"labels", _raw_key(model)}
            and model.kind != "specialist-restoration-2d"
            # The ribbon head is a signed regression, unlike the sigmoid cell heads.
            and not (model.id == "cochlea-ribbon" and name == "image")
            and (a.min() < 0 or a.max() > 1)
        ):
            raise ValueError("Invalid retained model scores.")
    measured = _measure(arrays, Geometry(**p["geometry"]), p["selection"], p["channel_metadata"])
    if canonical_json(measured) != canonical_json(p["measurements"]):
        raise ValueError("Local model measurements differ from the retained raw pixels.")


def validate_project_arrays(project, record, *, arrays=None, check=None, working_bytes=None):
    validate_record(record)
    if (
        working_bytes is not None
        and working_bytes < record["provenance"]["estimated_working_bytes"]
    ):
        raise ValueError("Model result exceeds the validation memory budget.")
    if arrays is None:
        arrays = {key: project.load_array(a) for key, a in record["arrays"].items()}
    validate_arrays(record, arrays, check=check)


def public_summary(record):
    p = record["provenance"]
    model = validate_record(record)
    if model.family == "histology":
        return histology.public_summary(p)
    return {
        "specialist": {
            "model_id": model.id,
            "sha256": model.checkpoint.sha256,
            "invert": p["specialist"]["invert"],
            **(
                {"declared_specimen": p["specialist"]["declared_specimen"]}
                if model.id in zoo.SPECIMENS
                else {}
            ),
        },
        "intensity_layers": p["intensity_layers"],
        "series": p["series"],
        "measurement_channels": p["measurement_channels"],
    }


def compare_links(w, request, *, authorized_revisions=None, check=None):
    from .trackastra import compare_trackastra

    _exact(request, {"result_id", "revision_hash", "offset", "limit"}, "track selection")
    model = zoo.profile("trackastra-general-2d")
    archive = model.checkpoint.read(cancel_check=check)
    return compare_trackastra(
        w,
        request["result_id"],
        request["revision_hash"],
        archive,
        offset=request["offset"],
        limit=request["limit"],
        authorized_revisions=authorized_revisions,
        check=check,
    )
