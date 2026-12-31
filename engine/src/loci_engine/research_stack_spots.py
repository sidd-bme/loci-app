"""Interactive 3D spot detection on native, unsmoothed source intensities.

A survey retains a bounded prefix of the ordered local maxima. Moving the
cutoff can only remove a suffix, including all ties at that cutoff. This
allows interactive inspection without repeating the volume convolution.
"""

from __future__ import annotations

import hashlib
import math
import re

import numpy as np
from scipy import ndimage as ndi

from .indexed_portability import equal_measurements
from .native_image import native_geometry
from .quantitative import (
    DEFAULT_WORKING_BYTES,
    Geometry,
    exact_keys,
    finite_number,
    integer,
    validate_array,
)
from .research_channels import validate_declarations
from .research_native_volume import (
    native_scalar_level,
    selection_shape_zyx,
    spacing_zyx_um,
    validate_stage_positions,
)
from .research_project import SHA_PATTERN, canonical_json, checked_id, checked_text
from .research_quantification import (
    _channel_snapshot,
    _guard,
    _physical_nms,
    _plateau_representatives,
    _same_record,
    _sigma_voxels,
)

KIND = "puncta-centers-3d"
MAX_POINTS = 4096
BYTES_PER_VOXEL = 64
BASIS = "Raw intensity at each native voxel center. Zero-based source XYZ indices."
METHOD = {
    "schema": "loci.stack-spots/v1",
    "output": "centers",
    "filter": "negative scale-normalized LoG minus DC gain times Gaussian, reflect, truncate 4",
    "selection_rule": "strict cutoffs, 26-neighbor maxima, first C-order plateau voxel",
    "suppression": "descending response then C-order, exclude distances strictly below minimum",
    "interpretation": "bright intensity maxima, no inference of molecular identity or abundance",
}
PARAMETERS = {"sigma", "raw_threshold", "minimum_distance", "exclude_border", "aperture_radius"}


def _settings(values):
    if not values.keys() >= PARAMETERS or type(values["exclude_border"]) is not bool:
        raise ValueError("Supply the spot scale, raw cutoff, spacing and edge settings")
    return {
        "sigma": finite_number(values["sigma"], "sigma", 1e-9, 1e6),
        "raw_threshold": finite_number(values["raw_threshold"], "raw_threshold", -1e30, 1e30),
        "minimum_distance": finite_number(values["minimum_distance"], "minimum_distance", 0, 1e6),
        "aperture_radius": finite_number(values["aperture_radius"], "aperture_radius", 1e-9, 1e6),
        "exclude_border": values["exclude_border"],
    }


def settings(request, *, preview):
    keys = {"source_id", "selection", "output", "working_bytes"} | PARAMETERS
    if not preview:
        keys |= {"control", "response_threshold", "expected_preview_sha256"}
    exact_keys(request, keys, "3D spot request")
    if request.get("output") != "centers":
        raise ValueError("Choose a 3D spot detection")
    if not preview:
        finite_number(request.get("response_threshold"), "response cutoff", 0, 1e30)
        checked_text(request.get("control"), "Spot control or assumption", 2048)
        if "expected_preview_sha256" in request and (
            not isinstance(request["expected_preview_sha256"], str)
            or not SHA_PATTERN.fullmatch(request["expected_preview_sha256"])
        ):
            raise ValueError("Select a valid 3D preview")
    return _settings(request), integer(
        request.get("working_bytes", DEFAULT_WORKING_BYTES),
        "working_bytes",
        1024,
        DEFAULT_WORKING_BYTES,
    )


def _grid(source, selection, series, budget):
    level = native_scalar_level(source, series, selection, "Stack spots")
    shape = selection_shape_zyx(selection)
    if shape[0] < 2:
        raise ValueError("Choose at least two native Z planes")
    if math.prod(shape) * BYTES_PER_VOXEL > budget:
        raise ValueError("Choose a smaller XY region or fewer Z planes for the spot memory budget")
    geometry = native_geometry((level,), selection, True)
    if geometry.unit != "pixel":
        spacing = spacing_zyx_um(geometry, "Stack spots")
        validate_stage_positions(source["metadata"], selection, spacing, "Stack spots")
    elif source["metadata"].get("plane_positions"):
        raise ValueError("Check the declared plane positions and Z spacing before detecting spots")
    return geometry


def _read_stack(w, source_id, selection, geometry, budget, check):
    shape = selection_shape_zyx(selection)
    # The general reader reserves 96 bytes/voxel. Keep its checks on every
    # slab and reserve the full native destination even for float64 input.
    available = budget - math.prod(shape) * 8
    count = available // (shape[1] * shape[2] * 96)
    if count < 1:
        raise ValueError("A native plane exceeds the stack read budget")
    stack = None
    for start in range(0, shape[0], count):
        stop = min(shape[0], start + count)
        slab = {**selection, "z": selection["z"] + start, "z_stop": selection["z"] + stop}
        image, slab_geometry, actual = w.load_scalar(
            source_id, slab, check=check, working_bytes=available
        )
        if actual != slab or image.shape != (stop - start, *shape[1:]) or image.dtype.itemsize > 8:
            raise ValueError("The selected native stack changed during reading")
        if start == 0:
            if not _same_record(geometry.to_dict(), slab_geometry.to_dict()):
                raise ValueError("The native stack geometry changed")
            if stop == shape[0]:
                return image
            stack = np.empty(shape, dtype=image.dtype)
        if image.dtype != stack.dtype:
            raise ValueError("Native Z planes have different pixel types")
        stack[start:stop] = image
        del image
    return stack


def axial_profile(w, request):
    """Inspect one original XY column on the linked native grid."""
    exact_keys(request, {"source_id", "source_sha256", "series", "selection"}, "axial profile")
    sid = checked_id(request.get("source_id"))
    source = w.project.source(sid)
    if source["sha256"] != request.get("source_sha256"):
        raise ValueError("The axial profile source has changed")
    s = request.get("selection")
    grid = _grid(source, s, request.get("series"), DEFAULT_WORKING_BYTES)
    if s["width"] != 1 or s["height"] != 1 or s["z_stop"] - s["z"] > 512:
        raise ValueError("Select one XY location across at most 512 planes")
    stack, geometry, actual = w.load_scalar(sid, s)
    if (
        actual != s
        or stack.shape != selection_shape_zyx(s)
        or not _same_record(geometry.to_dict(), grid.to_dict())
        or w.project.source(sid, verify=True)["sha256"] != source["sha256"]
    ):
        raise ValueError("The selected axial profile changed during reading")
    validate_array(stack, geometry=grid)
    return {**request, "values": stack[:, 0, 0].tolist()}


def _response(raw, sigmas, check=None):
    # A sampled Gaussian second derivative has a nonzero sum, particularly
    # near half-voxel sigma. Remove its response to a unit constant from
    # each derivative, weighted by the same normalized Gaussian. Centering
    # first makes a constant field exactly zero in floating point.
    values = np.subtract(raw, raw.flat[0], dtype=np.float64)
    response = np.zeros_like(values)
    work = np.empty_like(response)
    unit = np.ones((1, 1, 1), dtype=np.float64)
    dc = 0.0
    for axis, scale in enumerate(sigmas):
        _guard(check)
        order = [0, 0, 0]
        order[axis] = 2
        ndi.gaussian_filter(values, sigmas, order=order, output=work, mode="reflect", truncate=4.0)
        work *= scale**2
        response -= work
        dc -= (
            float(
                ndi.gaussian_filter(unit, sigmas, order=order, mode="reflect", truncate=4.0).item()
            )
            * scale**2
        )
    _guard(check)
    ndi.gaussian_filter(values, sigmas, output=work, mode="reflect", truncate=4.0)
    work *= dc
    response -= work
    if not np.isfinite(response).all():
        raise ValueError("Invalid 3D spot filter response")
    return response


def _survey(raw, geometry, config, check=None):
    scales = _sigma_voxels(geometry, config["sigma"])
    response = _response(raw, scales, check)
    maximum = ndi.maximum_filter(response, size=3, mode="constant", cval=-np.inf)
    eligible = (response == maximum) & (response > 0) & (raw > np.float64(config["raw_threshold"]))
    del maximum
    _guard(check)
    floor = 0.0
    if np.count_nonzero(eligible) > MAX_POINTS:
        values = response[eligible]
        values.partition(-MAX_POINTS - 1)
        floor = float(values[-MAX_POINTS - 1])
        del values
        # Exclude the entire tied tier. Never split a plateau at the cap.
        eligible &= response > floor
    peaks = _physical_nms(
        _plateau_representatives(response, raw, eligible),
        geometry,
        raw.shape,
        minimum_distance=config["minimum_distance"],
        aperture_radius=config["aperture_radius"],
        exclude_border=config["exclude_border"],
        grid_distances=True,
    )
    return floor, peaks


def _rows(peaks, selection, cutoff):
    return [
        {
            "label": p["label"],
            "x_px": selection["x"] + p["index"][2],
            "y_px": selection["y"] + p["index"][1],
            "z_index": selection["z"] + p["index"][0],
            "world_xyz": p["world_xyz"],
            "response": p["response"],
            "raw": p["raw"],
        }
        for p in peaks
        if p["response"] > cutoff
    ]


def _survey_digest(binding, geometry, channels, config, image, floor, rows):
    # Include the complete survey, even for a saved cutoff with zero hits.
    # Hash native voxel bytes as well as the aggregate source file, so a
    # mismatched plane or channel cannot reuse an otherwise identical table.
    data = np.ascontiguousarray(image, dtype=image.dtype.newbyteorder("<"))
    pixels = hashlib.sha256(memoryview(data).cast("B")).hexdigest()
    return hashlib.sha256(
        canonical_json(
            [
                METHOD,
                binding,
                geometry.to_dict(),
                channels,
                config,
                data.dtype.str,
                pixels,
                floor,
                rows,
            ]
        ).encode()
    ).hexdigest()


def execute(w, request, *, preview, job_id=None, publication_guard=None):
    from .workbench import result_summary, runtime_record

    config, budget = settings(request, preview=preview)
    sid = checked_id(request.get("source_id"))
    source = w.project.source(sid, verify=True)
    selection = request.get("selection")
    series = source["metadata"].get("selected_series")
    geometry = _grid(source, selection, series, budget)
    scales = _sigma_voxels(geometry, config["sigma"])
    channels = _channel_snapshot(w, sid)
    raw = _read_stack(w, sid, selection, geometry, budget, publication_guard)
    validate_array(raw, geometry=geometry, working_bytes=budget)
    floor, peaks = _survey(raw, geometry, config, publication_guard)
    rows = _rows(peaks, selection, floor)
    binding = dict(
        source_id=sid, source_sha256=source["sha256"], selection=selection, series=series
    )
    digest = _survey_digest(binding, geometry, channels, config, raw, floor, rows)

    def guard():
        _guard(publication_guard)
        if not _same_record(channels, _channel_snapshot(w, sid)):
            raise ValueError("The stack or channel declarations changed. Preview again.")

    if preview:
        guard()
        return {
            **binding,
            "preview": True,
            "adopted": False,
            "preview_sha256": digest,
            "total_peaks": len(rows),
            "peaks": rows,
            "response_floor": floor,
            "sigma_voxels_zyx": list(scales),
            "unit": geometry.unit,
        }
    if request.get("expected_preview_sha256", digest) != digest:
        raise ValueError("This stack or its detection settings changed. Preview again.")
    cutoff = float(request["response_threshold"])
    if cutoff < floor:
        raise ValueError(f"Choose a response cutoff of at least {floor} or a smaller region")
    retained = _rows(peaks, selection, cutoff)
    provenance = {
        "series": series,
        "selection": selection,
        "geometry": geometry.to_dict(),
        "channel_metadata": channels,
        "measurement_channels": [selection["c"]],
        "measurement_basis": BASIS,
        "measurements": retained,
        "working_bytes": budget,
        "puncta": {
            **METHOD,
            **config,
            "response_threshold": cutoff,
            "response_floor": floor,
            "control": checked_text(request["control"], "Spot control or assumption", 2048),
            "sigma_voxels_zyx": list(scales),
            "preview_sha256": digest,
        },
        "runtime": runtime_record(),
    }
    if job_id is not None:
        provenance["job_id"] = job_id
    guard()
    result = w.project.save_result(
        source_id=sid,
        kind=KIND,
        arrays={"image": raw},
        provenance=provenance,
        job_id=job_id,
        publication_guard=guard,
    )
    return {"result": result_summary(result), "adopted": True, "total_peaks": len(retained)}


def validate_record(record):
    p = record["provenance"]
    if (
        record.get("schema") != "loci.research-result/v1"
        or record.get("kind") != KIND
        or record.get("parent_id") is not None
    ):
        raise ValueError("Invalid 3D spot result")
    if isinstance(p.get("puncta"), dict) and p["puncta"].get("schema") == "loci.stack-spotiflow/v1":
        from .spotiflow3d_workbench import validate_record as validate_spotiflow

        return validate_spotiflow(record)
    if "job_id" in p:
        checked_id(p["job_id"])
    required = {
        "series",
        "selection",
        "geometry",
        "channel_metadata",
        "measurement_channels",
        "measurement_basis",
        "measurements",
        "working_bytes",
        "puncta",
        "runtime",
    }
    if set(p) - {"job_id"} != required or p["measurement_basis"] != BASIS:
        raise ValueError("Incomplete 3D spot record")
    runtime = p["runtime"]
    versions = {"engine", "scipy", "numpy", "scikit_image"}
    if (
        not isinstance(runtime, dict)
        or runtime.get("engine") != record["engine_version"]
        or not versions <= runtime.keys()
        or {k: v for k, v in runtime.items() if k not in versions}
        != {
            "backend": "numpy-scipy-cpu",
            "requested_device": "auto",
            "resolved_device": "cpu",
            "scientific_validation": "unvalidated-research-method",
            "fallback_reason": None,
        }
    ):
        raise ValueError("Invalid 3D spot runtime")
    for key in versions:
        checked_text(runtime[key], "Spot runtime version", 128)
    selection = p["selection"]
    geometry = Geometry(**p["geometry"])
    method = p["puncta"]
    config = _settings(method)
    floor = finite_number(method.get("response_floor"), "survey lower bound", 0, 1e30)
    threshold = finite_number(method.get("response_threshold"), "response cutoff", floor, 1e30)
    control = checked_text(method.get("control"), "Spot control or assumption", 2048)
    preview_digest = method.get("preview_sha256")
    if (
        not isinstance(preview_digest, str)
        or not SHA_PATTERN.fullmatch(preview_digest)
        or not _same_record(
            method,
            {
                **METHOD,
                **config,
                "response_threshold": threshold,
                "response_floor": floor,
                "control": control,
                "sigma_voxels_zyx": list(_sigma_voxels(geometry, config["sigma"])),
                "preview_sha256": preview_digest,
            },
        )
    ):
        raise ValueError("Invalid stack detection settings")
    budget = integer(p["working_bytes"], "spot memory", 1024, DEFAULT_WORKING_BYTES)
    shape = selection_shape_zyx(selection)
    if (
        set(record["arrays"]) != {"image"}
        or record["arrays"]["image"]["shape"] != list(shape)
        or geometry.axes != "ZYX"
        or not _same_record(p["measurement_channels"], [selection["c"]])
        or math.prod(shape) * BYTES_PER_VOXEL > budget
    ):
        raise ValueError("The saved spot image grid differs from the selected stack")
    rows = p["measurements"]
    if not isinstance(rows, list) or len(rows) > MAX_POINTS:
        raise ValueError("Invalid spot count")
    last = math.inf
    for label, row in enumerate(rows, 1):
        if (
            set(row) != {"label", "x_px", "y_px", "z_index", "response", "raw", "world_xyz"}
            or integer(row["label"], "spot number", 1, len(rows)) != label
        ):
            raise ValueError("Invalid spot row")
        value = finite_number(row["response"], "response", 0, 1e32)
        if (
            value > last
            or value <= threshold
            or finite_number(row["raw"], "raw intensity", -1e30, 1e30) <= config["raw_threshold"]
        ):
            raise ValueError("Spot does not pass the recorded cutoffs")
        last = value
        index = [
            integer(row[key], key, selection[axis], selection[axis] + n - 1) - selection[axis]
            for key, axis, n in zip(("z_index", "y_px", "x_px"), "zyx", shape, strict=True)
        ]
        if not equal_measurements(
            row["world_xyz"], geometry.world(np.asarray([index]))[0].tolist()
        ):
            raise ValueError("Spot coordinates differ from the selected grid")


def validate_source(record, source):
    p = record["provenance"]
    grid = _grid(source, p["selection"], p["series"], p["working_bytes"])
    ch = p["channel_metadata"]
    names = source["metadata"]["channel_names"]
    if (
        record["source_id"] != source["id"]
        or record["source_sha256"] != source["sha256"]
        or ch["source_id"] != source["id"]
        or ch["source_sha256"] != source["sha256"]
        or ch["original_names"] != names
        or not _same_record(grid.to_dict(), p["geometry"])
        or np.dtype(record["arrays"]["image"]["dtype"]).newbyteorder("=")
        != np.dtype(source["metadata"]["channel_dtypes"][p["selection"]["c"]]).newbyteorder("=")
    ):
        raise ValueError("Spot stack differs from the bound source")
    validate_declarations(ch["channels"], len(names))


def validate_parents(record, results):
    validate_record(record)


def project_parents(project, record, *, check=None):
    validate_record(record)


def validate_arrays(record, arrays, *, parents=None, check=None):
    validate_record(record)
    p = record["provenance"]
    config = p["puncta"]
    geometry = Geometry(**p["geometry"])
    if (
        set(arrays) != {"image"}
        or arrays["image"].shape != selection_shape_zyx(p["selection"])
        or arrays["image"].dtype != np.dtype(record["arrays"]["image"]["dtype"])
    ):
        raise ValueError("Incorrect native spot image")
    validate_array(arrays["image"], geometry=geometry, working_bytes=p["working_bytes"])
    if "spotiflow_detections" in p:
        from .spotiflow3d_workbench import validate_registered

        _guard(check)
        return validate_registered(p, arrays["image"], geometry)
    floor, peaks = _survey(arrays["image"], geometry, config, check)
    if not _same_record(config["response_floor"], floor) or not _same_record(
        p["measurements"], _rows(peaks, p["selection"], config["response_threshold"])
    ):
        raise ValueError("Saved spot measurements differ from the original voxels")
    binding = dict(
        source_id=record["source_id"],
        source_sha256=record["source_sha256"],
        selection=p["selection"],
        series=p["series"],
    )
    if config["preview_sha256"] != _survey_digest(
        binding,
        geometry,
        p["channel_metadata"],
        _settings(config),
        arrays["image"],
        floor,
        _rows(peaks, p["selection"], floor),
    ):
        raise ValueError("The spot preview does not match this source, stack or survey")


def validate_project_arrays(project, record, *, arrays=None, check=None, working_bytes=None):
    validate_record(record)
    size = math.prod(selection_shape_zyx(record["provenance"]["selection"])) * BYTES_PER_VOXEL
    if working_bytes is not None and size > working_bytes:
        raise ValueError("Spot replay exceeds the working-memory budget")
    # Always replay caller-supplied arrays, including before publication.
    # Only an authenticated read can populate this project's bounded cache.
    if arrays is not None:
        validate_arrays(record, arrays, check=check)
        return
    _guard(check)
    key = hashlib.sha256(canonical_json(record).encode()).hexdigest()
    cache = project._spot_validation_cache
    descriptor = record["arrays"]["image"]
    if key in cache:
        project.verify_array(descriptor)
    else:
        validate_arrays(record, {"image": project.load_array(descriptor)}, check=check)
        _guard(check)
        project.verify_array(descriptor)
        if len(cache) >= 64:
            del cache[next(iter(cache))]
        cache[key] = None
    _guard(check)


def check_export_notes(value):
    """Keep control notes and review history verbatim, or decline the entire ZIP."""
    if isinstance(value, dict):
        for item in value.values():
            check_export_notes(item)
    elif isinstance(value, list):
        for item in value:
            check_export_notes(item)
    elif isinstance(value, str) and re.search(
        r"""(?i)\bfile:[\\/]|(?:^|[\s(=:'"\[,{;])(?:[a-z]:[\\/]|\\\\|~?/(?!/)\S)""", value
    ):
        raise ValueError(
            "A control or review note contains a local path. Keep this result private."
        )


def bound_detection(project, binding):
    exact_keys(binding, {"result_id", "revision_hash"}, "spot detection")
    record = project.result(checked_id(binding.get("result_id")), verify_scientific_arrays=False)
    if record["kind"] != KIND or record["revision_hash"] != binding.get("revision_hash"):
        raise ValueError("Choose an exact saved 3D spot detection")
    return record


def detection_view(project, record):
    from .research_review import review_sha256

    p = record["provenance"]
    review = project.review_state(record["id"])
    return {
        "result_id": record["id"],
        "revision_hash": record["revision_hash"],
        "review": review["disposition"] if review else "pending",
        "review_sha256": review_sha256(review),
        "settings": {k: v for k, v in p["puncta"].items() if k != "control"},
        "points": p["measurements"],
    }


def verify_saved_stack(w, records, check=None):
    """Replay detections already bound to one common grid and retained image."""
    project = w.project
    a = records[0]
    pa = a["provenance"]
    geometry = Geometry(**pa["geometry"])
    source = project.source(a["source_id"], verify=True)
    for record in records:
        validate_source(record, source)
        project.validate_result_arrays(record, check=check, working_bytes=DEFAULT_WORKING_BYTES)
    # A retained image can replay consistently and still differ from the acquisition.
    raw = _read_stack(w, a["source_id"], pa["selection"], geometry, DEFAULT_WORKING_BYTES, check)
    saved = project.load_array(a["arrays"]["image"])
    if raw.dtype != saved.dtype or not np.array_equal(
        np.ascontiguousarray(raw).view(np.uint8), np.ascontiguousarray(saved).view(np.uint8)
    ):
        raise ValueError("The retained measurements differ from the original stack")
    maximum = (
        int(np.iinfo(raw.dtype).max) if raw.dtype.kind in "iu" and raw.dtype.itemsize <= 4 else None
    )
    return maximum


def public_summary(record):
    p = record["provenance"]
    summary = {"series": p["series"], "measurement_channels": p["measurement_channels"]}
    if "spotiflow_detections" in p:
        method = p["puncta"]
        summary["spotiflow3d"] = {
            key: method[key] for key in ("model_id", "archive_sha256", "binding_sha256")
        }
    return summary
