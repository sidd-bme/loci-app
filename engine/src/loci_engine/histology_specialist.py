"""Registered H&E nuclei. RGB is one sampled image, never a scalar or Z stack."""

from __future__ import annotations

import hashlib
import math

import numpy as np

from . import cpu_torch
from . import zoo_histology as he
from . import zoo_specialists as zoo
from .instanseg_spec import EXPECTED_TORCH_GIT_VERSION, REQUIRED_RUNTIME_VERSIONS
from .quantitative import Geometry, integer, measure_objects
from .research_project import SHA_PATTERN, canonical_json

KIND = "specialist-histology-2d"
STAIN = "hematoxylin-eosin"
BASIS = "native-nuclear-candidate-geometry-only"
SAMPLES = {"RGB": 3, "RGBA": 4}
VIEWS = {
    "image": "Nuclear candidates on RGB",
    "rgb": "Original RGB",
    "red": "Red sample",
    "green": "Green sample",
    "blue": "Blue sample",
}


def check_source(source, level, *, allow_opaque_alpha=True):
    meta = source["metadata"]
    samples = meta.get("sample_semantics")
    if (
        meta.get("sha256") != source["sha256"]
        or meta.get("axes") != "TCZYXS"
        or type(meta.get("selected_series")) is not int
        or meta.get("dimensions") != meta["levels"][0]["dimensions"]
        or meta.get("physical_calibration") != meta["levels"][0]["calibration"]
        or level.dimensions.c != 1
        or not isinstance(samples, str)
        or level.dimensions.s != SAMPLES.get(samples)
        or (not allow_opaque_alpha and samples != "RGB")
        or meta.get("channel_dtypes") != ["uint8"]
    ):
        if not allow_opaque_alpha:
            raise ValueError("Choose an original uint8 RGB plane with three samples.")
        raise ValueError("Choose one original uint8 RGB or opaque RGBA plane for H&E.")


def plan(model, shape, geometry):
    factor = {"nm": 0.001, "um": 1.0, "mm": 1000.0, "m": 1_000_000.0}.get(geometry.unit)
    if factor is None or geometry.axes != "YX" or geometry.frame != "image":
        raise ValueError("H&E requires calibrated native X and Y spacing in physical units.")
    spacing = [step * factor for step in geometry.orthogonal_spacing()]
    return he.plan_grid(model.id, shape, spacing_yx_um=spacing)


def _binding(model, samples, receipt):
    return {
        "schema": "loci.native-histology/v1",
        "model": model.identity(),
        "invert": False,
        "declared_stain": STAIN,
        "source_samples": samples,
        "alpha_policy": "require-opaque-then-drop" if samples == "RGBA" else "absent",
        "prediction": receipt,
    }


def predict(model, raw, geometry, samples, check):
    if raw.ndim != 3 or raw.shape[2] != SAMPLES[samples] or raw.dtype != np.uint8:
        raise ValueError("The registered H&E samples changed.")
    if samples == "RGBA" and not np.all(raw[..., 3] == 255):
        raise ValueError("H&E needs fully opaque pixels. Select a field without transparency.")
    rgb = np.ascontiguousarray(raw[..., :3])
    rgb.setflags(write=False)
    grid = plan(model, rgb.shape[:2], geometry)
    output = zoo.predict(model, rgb, invert=False, check=check, spacing_yx_um=grid["spacing_yx_um"])
    check()
    if (
        set(output) != {"labels", "count", "receipt"}
        or output["count"] != output["receipt"]["count"]
    ):
        raise ValueError("Invalid H&E prediction output.")
    return {"rgb": rgb, "labels": output["labels"]}, _binding(model, samples, output["receipt"])


def _digest(value):
    if not isinstance(value, str) or not SHA_PATTERN.fullmatch(value):
        raise ValueError("Invalid H&E digest.")
    return value


def _runtime(value, model_id):
    extra = he.DEPENDENCIES[model_id]
    versions = value.get("versions")
    if (
        set(value)
        != {
            "versions",
            "python_version",
            "platform",
            "machine",
            "torch_git_version",
            "torch_build_configuration_sha256",
            "device",
            "intra_op_threads",
            "deterministic_algorithms",
            "autocast",
        }
        or not any(
            versions == {**cpu_torch.versions(REQUIRED_RUNTIME_VERSIONS, pair), **extra}
            for pair in cpu_torch.PAIRS
        )
        or value["torch_git_version"] != EXPECTED_TORCH_GIT_VERSION
        or value["device"] != "cpu"
        or type(value["intra_op_threads"]) is not int
        or value["intra_op_threads"] != 1
        or value["deterministic_algorithms"] is not True
        or value["autocast"] is not False
        or not all(
            isinstance(value[k], str) and 0 < len(value[k]) <= 256
            for k in ("python_version", "platform", "machine")
        )
    ):
        raise ValueError("Invalid H&E CPU runtime.")
    _digest(value["torch_build_configuration_sha256"])
    return value


def _receipt(model, grid, value, count):
    n = value["normalization"]
    lo, hi = n["low"], n["high"]
    width = 1 if model.id == he.STARDIST else 3
    # A bilinear weighted sum can round just above the largest input in float32.
    upper = 255.0 if width == 1 else 255.0 + 4 * float(np.spacing(np.float32(255)))
    if (
        not isinstance(lo, list)
        or not isinstance(hi, list)
        or len(lo) != width
        or len(hi) != width
        or any(
            type(a) not in (int, float) or type(b) not in (int, float) or not 0 <= a < b <= upper
            for a, b in zip(lo, hi, strict=True)
        )
    ):
        raise ValueError("Invalid H&E normalization limits.")
    params = value["parameters"]
    if model.id == he.STARDIST:
        from . import zoo_histology_star as star

        proposals = integer(params["proposals"], "proposals", count, star.MAX_PROPOSALS)
        polygons = integer(
            params["polygons"], "polygons", count, min(proposals, star.MAX_INSTANCES)
        )
        parameters = star.parameters(proposals, polygons)
    else:
        from . import zoo_histology_instanseg as inst

        parameters = inst.parameters(integer(params["seeds"], "seeds", count, inst.MAX_SEEDS))
    pixels = integer(
        value["foreground_pixels"], "pixels", count, math.prod(grid["native_shape_yx"])
    )
    return he.prediction_receipt(
        he.MODELS[model.id],
        _runtime(value["runtime"], model.id),
        _digest(value["input_sha256"]),
        grid,
        he.normalization(model.id, lo, hi),
        parameters,
        _digest(value["labels_sha256"]),
        count,
        pixels,
    )


def validate_record(record, model, shape, budget):
    p = record["provenance"]
    r = p["specialist"]
    runtime = p["runtime"]
    arrays = record["arrays"]
    if (
        model.family != "histology"
        or record["schema"] != "loci.research-result/v1"
        or record["kind"] != model.kind
        or record.get("parent_id") is not None
        or p["selection"]["c"] != 0
        or p["measurement_channels"] != []
        or p["channel_metadata"] is not None
        or p["measurement_basis"] != BASIS
        or p["intensity_layers"] != {}
        or not isinstance(p["measurements"], list)
        or p["working_bytes"] != budget
        or p["estimated_working_bytes"] != math.prod(shape) * 96
        or runtime.get("backend") != "torch-cpu"
        or runtime.get("requested_device") != "cpu"
        or runtime.get("resolved_device") != "cpu"
        or runtime.get("numpy") != REQUIRED_RUNTIME_VERSIONS["numpy"]
        or r.get("source_samples") not in SAMPLES
        or set(arrays) != {"rgb", "labels"}
        or arrays["rgb"]["shape"] != [*shape, 3]
        or arrays["rgb"]["dtype"] != "uint8"
        or arrays["labels"]["shape"] != list(shape)
        or arrays["labels"]["dtype"] != "uint32"
    ):
        raise ValueError("Invalid H&E sample, label or measurement binding.")
    grid = plan(model, shape, Geometry(**p["geometry"]))
    receipt = _receipt(model, grid, r["prediction"], len(p["measurements"]))
    if canonical_json(r) != canonical_json(_binding(model, r["source_samples"], receipt)):
        raise ValueError("H&E model, preparation or transformation changed.")


def validate_arrays(p, arrays, *, check):
    value = p["specialist"]["prediction"]
    shape = value["grid"]["native_shape_yx"]
    for key, dtype, size, digest in (
        ("rgb", np.uint8, [*shape, 3], value["input_sha256"]),
        ("labels", np.uint32, shape, value["labels_sha256"]),
    ):
        if check:
            check()
        a = arrays[key]
        if (
            not isinstance(a, np.ndarray)
            or np.ma.isMaskedArray(a)
            or a.dtype != dtype
            or list(a.shape) != size
            or hashlib.sha256(np.ascontiguousarray(a)).hexdigest() != digest
        ):
            raise ValueError("Retained H&E pixels differ from the prediction.")
    labels = arrays["labels"]
    if int(np.count_nonzero(labels)) != value["foreground_pixels"]:
        raise ValueError("H&E foreground differs from the saved result.")
    rows = measure_objects(labels, Geometry(**p["geometry"]), working_bytes=p["working_bytes"])
    if canonical_json(rows) != canonical_json(p["measurements"]):
        raise ValueError("Nuclear measurements differ from the saved labels.")


def public_summary(p):
    r = p["specialist"]
    grid = r["prediction"]["grid"]
    return {
        "specialist": {
            "model_id": r["model"]["id"],
            "sha256": r["model"]["sha256"],
            "invert": False,
            "declared_stain": r["declared_stain"],
            "source_samples": r["source_samples"],
            "spacing_yx_um": grid["spacing_yx_um"],
            "working_shape_yx": grid["working_shape_yx"],
        },
        "series": p["series"],
        "measurement_channels": [],
    }


def result_view(project, result, request, *, preview_edge=None):
    """Return an exact RGB field and a separate registered, transparent mask."""
    from .workbench import _png, _result_image

    if ("field" in request or "revision_hash" in request) and request.get(
        "revision_hash"
    ) != result["revision_hash"]:
        raise ValueError("The selected H&E revision changed.")
    integer(request.get("index", 0), "H&E plane", 0, 0)
    visible = request.get("labels", True)
    field = request.get("field", "image" if visible else "rgb")
    if (
        type(visible) is not bool
        or request.get("axis", "z") != "z"
        or "label_field" in request
        or "display" in request
        or not isinstance(field, str)
        or field not in VIEWS
        or ("labels" in request and visible != (field == "image"))
    ):
        raise ValueError("Choose the original RGB field, a sample or its candidate nuclei.")
    rgb = project.load_array(result["arrays"]["rgb"])
    p = result["provenance"]
    s = p["selection"]
    overlay = None
    if field == "image":
        labels = project.load_array(result["arrays"]["labels"])
        # Keep morphology visible inside the outlines. Include the crop edge.
        pad = np.pad(labels, 1)
        interior = (
            (labels == pad[1:-1, :-2])
            & (labels == pad[1:-1, 2:])
            & (labels == pad[:-2, 1:-1])
            & (labels == pad[2:, 1:-1])
        )
        alpha = np.where(labels == 0, 0, np.where(interior, 32, 240)).astype(np.uint8)
        rgba = np.empty((*labels.shape, 4), np.uint8)
        rgba[..., :3] = (0, 255, 204)
        rgba[..., 3] = alpha
        if preview_edge is None:
            overlay = _png(rgba)
        a = alpha[..., None].astype(np.uint16)
        rgb = ((rgb * (255 - a) + rgba[..., :3] * a + 127) // 255).astype(np.uint8)
    elif field != "rgb":
        rgb = rgb[..., ("red", "green", "blue").index(field)]
    return {
        **_result_image(rgb, preview_edge),
        "label_image": overlay,
        "result_id": result["id"],
        "revision_hash": result["revision_hash"],
        "axis": "z",
        "index": 0,
        "source_id": result["source_id"],
        "source_sha256": result["source_sha256"],
        "selection": s,
        "series": p["series"],
        "geometry": p["geometry"],
        "shape": [s["height"], s["width"]],
        "origin_zyx": [s["z"], s["y"], s["x"]],
        "native_z_index": s["z"],
        "field": field,
        "basis": VIEWS[field],
        "unit": "uint8 RGB samples",
        "measured": False,
    }
