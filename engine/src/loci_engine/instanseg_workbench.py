"""Native fluorescence input, paired publication and offline numerical replay for InstanSeg."""

from __future__ import annotations

import hashlib
import uuid
from pathlib import Path

import numpy as np

from . import instanseg_backend as backend
from . import instanseg_spec as spec
from .indexed_portability import equal_measurements
from .models import ENGINE_VERSION
from .native_image import native_geometry
from .quantitative import Geometry, integer, measure_objects
from .research_channels import validate_declarations
from .research_project import canonical_json, checked_id, parse_json, timestamp
from .research_result_context import _native_level0

KINDS = {"nuclei": "instanseg-nuclei-2d", "cells": "instanseg-cells-2d"}
SELECTION = {"t", "c", "z", "level", "x", "y", "width", "height"}
REQUEST = {"source_id", "source_sha256", "series", "selection", "input_channels"}
BUDGET = 1024**3
BASIS = "raw-selected-channel-values-on-result-grid"


def _exact(value, keys, name):
    if not isinstance(value, dict) or set(value) != keys:
        raise ValueError(f"Invalid InstanSeg {name}")


def _pixel_size_um(geometry):
    if geometry.unit == "pixel":
        return None
    multiplier = {"nm": 0.001, "um": 1.0, "mm": 1000.0, "m": 1_000_000.0}[geometry.unit]
    return [step * multiplier for step in geometry.orthogonal_spacing()]


def _grid(source, series, selection, channels):
    meta = source["metadata"]
    if (
        source.get("source_kind") != "native"
        or source.get("derivation") is not None
        or type(series) is not int
        or series != meta["selected_series"]
        or meta.get("sample_semantics") != "none"
        or meta.get("palette") is not None
        or "S" in meta["axes"]
    ):
        raise ValueError("InstanSeg requires a registered native scalar fluorescence series")
    level = _native_level0(meta["levels"][0])
    if level is None or level.dimensions.s != 1:
        raise ValueError("Invalid native scalar acquisition grid")
    dims = level.dimensions
    _exact(selection, SELECTION, "selection")
    for axis in ("t", "c", "z", "x", "y"):
        integer(selection[axis], axis, 0, getattr(dims, axis) - 1)
    integer(selection["level"], "native level", 0, 0)
    for size, axis in (("height", "y"), ("width", "x")):
        integer(selection[size], size, 1, getattr(dims, axis) - selection[axis])
    if not isinstance(channels, list) or not 1 <= len(channels) <= spec.MAX_CHANNELS:
        raise ValueError("Choose the registered InstanSeg input channels")
    for channel in channels:
        integer(channel, "input channel", 0, dims.c - 1)
    if len(set(channels)) != len(channels) or channels[0] != selection["c"]:
        raise ValueError("Select distinct input channels with the displayed channel first")
    dtypes = {np.dtype(meta["channel_dtypes"][channel]) for channel in channels}
    if len(dtypes) != 1:
        raise ValueError("InstanSeg input channels must share their native scalar type")
    geometry = native_geometry((level,), selection, False)
    grid = spec.validate_instanseg_grid(
        [len(channels), selection["height"], selection["width"]],
        dtypes.pop(),
        acquisition_pixel_size_um=_pixel_size_um(geometry),
    )
    return geometry, grid


def resolve(w, request, *, verify=False, check=None):
    _exact(request, REQUEST, "source request")
    source = w.project.source(checked_id(request["source_id"]), verify=verify, check=check)
    if source["sha256"] != request["source_sha256"]:
        raise ValueError("InstanSeg source fingerprint changed")
    geometry, grid = _grid(
        source, request["series"], request["selection"], request["input_channels"]
    )
    return geometry, grid, w.channel_metadata(source["id"])


def _load_input(w, request, geometry, grid, check):
    planes = np.empty(grid["native_shape_cyx"], dtype=grid["input_dtype"])
    for index, channel in enumerate(request["input_channels"]):
        check()
        selection = {**request["selection"], "c": channel}
        raw, actual_geometry, actual_selection = w.load_scalar(
            request["source_id"], selection, working_bytes=BUDGET
        )
        if (
            geometry != actual_geometry
            or selection != actual_selection
            or raw.shape != planes.shape[1:]
            or raw.dtype != planes.dtype
        ):
            raise ValueError("Registered fluorescence selection changed during loading")
        planes[index] = raw
    planes.setflags(write=False)
    return planes


def _rows(provenance, labels, planes):
    names = provenance["channel_metadata"]["channels"]
    intensities = {
        f"{channel + 1}: {names[channel]['name']}": plane
        for channel, plane in zip(provenance["measurement_channels"], planes, strict=True)
    }
    return measure_objects(
        labels, Geometry(**provenance["geometry"]), intensities, working_bytes=BUDGET
    )


def _peer(layer):
    return "cells" if layer == "nuclei" else "nuclei"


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
            "runtime",
            "working_bytes",
            "job_id",
            "instanseg",
            "instanseg_layer",
            "instanseg_pair",
            "measurements",
        },
        "provenance",
    )
    layer, pair = p["instanseg_layer"], p["instanseg_pair"]
    _exact(pair, set(KINDS), "paired result IDs")
    if (
        layer not in KINDS
        or record.get("kind") != KINDS[layer]
        or record.get("schema") != "loci.research-result/v1"
        or record.get("parent_id") is not None
        or checked_id(pair[layer]) != record["id"]
        or checked_id(pair[_peer(layer)]) == record["id"]
        or p["working_bytes"] != BUDGET
        or p["measurement_basis"] != BASIS
    ):
        raise ValueError("Invalid paired InstanSeg result identity")
    checked_id(p["job_id"])
    _exact(p["selection"], SELECTION, "selection")
    s = p["selection"]
    r = p["instanseg"]
    arrays = record["arrays"]
    _exact(arrays, {"image", "input_planes", "labels", "paired_labels"}, "artifacts")
    shape = [s["height"], s["width"]]
    cyx = [len(p["measurement_channels"]), *shape]
    spec.validate_receipt_metadata(r, shape_cyx=cyx)
    dtype = np.dtype(arrays["input_planes"]["dtype"])
    grid = spec.validate_instanseg_grid(
        cyx, dtype, acquisition_pixel_size_um=_pixel_size_um(Geometry(**p["geometry"]))
    )
    if (
        r["shape_cyx"] != cyx
        or r["shape_yx"] != shape
        or r["input_dtype"] != dtype.str
        or r["parameters"]["acquisition_pixel_size_um"] != grid["acquisition_pixel_size_um"]
        or arrays["input_planes"]["shape"] != cyx
        or arrays["image"]["shape"] != shape
        or np.dtype(arrays["image"]["dtype"]) != dtype
        or any(
            arrays[name]["dtype"] != "uint32" or arrays[name]["shape"] != shape
            for name in ("labels", "paired_labels")
        )
    ):
        raise ValueError("InstanSeg artifacts or calibration differ from the recorded acquisition")


def validate_source(record, source):
    p = record["provenance"]
    geom, grid = _grid(source, p["series"], p["selection"], p["measurement_channels"])
    meta = p["channel_metadata"]
    names = source["metadata"]["channel_names"]
    if (
        record["source_id"] != source["id"]
        or record["source_sha256"] != source["sha256"]
        or meta["source_id"] != source["id"]
        or meta["source_sha256"] != source["sha256"]
        or meta["original_names"] != names
        or p["instanseg"]["input_dtype"] != grid["input_dtype"]
        or canonical_json(geom.to_dict()) != canonical_json(p["geometry"])
    ):
        raise ValueError("InstanSeg origin differs from the registered native source")
    validate_declarations(meta["channels"], len(names))


def validate_parents(record, results):
    validate_record(record)
    p = record["provenance"]
    sibling = results.get(p["instanseg_pair"][_peer(p["instanseg_layer"])])
    if sibling is None:
        raise ValueError("InstanSeg companion result is absent")
    validate_record(sibling)
    q = sibling["provenance"]
    if (
        record["source_id"] != sibling["source_id"]
        or record["source_sha256"] != sibling["source_sha256"]
        or any(p[key] != q[key] for key in p if key not in {"measurements", "instanseg_layer"})
        or p["instanseg_layer"] == q["instanseg_layer"]
        or record["arrays"]["paired_labels"] != sibling["arrays"]["labels"]
        or sibling["arrays"]["paired_labels"] != record["arrays"]["labels"]
        or any(record["arrays"][k] != sibling["arrays"][k] for k in ("image", "input_planes"))
    ):
        raise ValueError("InstanSeg companion differs from the common inference and acquisition")


def project_parents(project, record, *, check=None):
    validate_record(record)
    p = record["provenance"]
    identity = p["instanseg_pair"][_peer(p["instanseg_layer"])]
    # A pair is symmetric; read the verified envelope without recursive result traversal.
    validate_parents(record, {identity: project._result_envelope(identity)})


def validate_arrays(record, arrays, *, parents=None, check=None):
    validate_record(record)
    if check:
        check()
    p = record["provenance"]
    planes, layer = arrays["input_planes"], p["instanseg_layer"]
    r = p["instanseg"]
    for name, d in record["arrays"].items():
        if list(arrays[name].shape) != d["shape"] or arrays[name].dtype != np.dtype(d["dtype"]):
            raise ValueError("InstanSeg artifact differs from its declared native grid")
    if hashlib.sha256(memoryview(np.ascontiguousarray(planes)).cast("B")).hexdigest() != r[
        "input_planes_sha256"
    ] or not np.array_equal(arrays["image"], planes[0]):
        raise ValueError("InstanSeg raw measurement planes differ from the inference input")
    labels = {layer: arrays["labels"], _peer(layer): arrays["paired_labels"]}
    spec.validate_receipt(
        r, shape_cyx=planes.shape, nuclei_labels=labels["nuclei"], cells_labels=labels["cells"]
    )
    measured = _rows(p, labels[layer], planes)
    if not equal_measurements(measured, p["measurements"]) or any(
        native["intensity"] != retained["intensity"]
        for native, retained in zip(measured, p["measurements"], strict=True)
    ):
        raise ValueError("InstanSeg object measurements differ from native raw-channel values")
    if check:
        check()


def validate_project_arrays(project, record, *, arrays=None, check=None, working_bytes=None):
    validate_record(record)
    shape = record["arrays"]["input_planes"]["shape"]
    if working_bytes is not None and shape[1] * shape[2] * (128 + 8 * shape[0]) > working_bytes:
        raise ValueError("InstanSeg validation exceeds the requested working-memory budget")
    if arrays is None:
        arrays = {name: project.load_array(d) for name, d in record["arrays"].items()}
    validate_arrays(record, arrays, check=check)


def public_summary(record):
    p = record["provenance"]
    return {
        key: p[key]
        for key in (
            "instanseg",
            "instanseg_layer",
            "instanseg_pair",
            "series",
            "measurement_channels",
        )
    }


def _active_job(job, request, publication_guard=None, *, preview=False):
    operation = "instanseg_preview" if preview else "instanseg_segment"
    if job.get("owner") is not None:
        from .agent_zoo_native import require_owned_native_job

        require_owned_native_job(job, publication_guard, operation, request)
    if job["operation"] != operation or job["request"] != {
        "source_id": request["source_id"],
        "task_request": request,
    }:
        raise PermissionError("InstanSeg requires a matching manually selected model job")
    if job["cancel_requested"] or job["state"] != "running":
        raise InterruptedError("InstanSeg job stopped before pair publication")


def run(w, request, job_id, publication_guard=None, *, preview=False):
    from .segmentation_preview import label_preview
    from .workbench import result_summary, runtime_record

    def check():
        if publication_guard:
            publication_guard()
        _active_job(w.project.job(checked_id(job_id)), request, publication_guard, preview=preview)

    check()
    bound = resolve(w, request, verify=True, check=check)
    geometry, grid, channels = bound
    planes = _load_input(w, request, geometry, grid, check)
    inference = backend.run_instanseg(
        planes, acquisition_pixel_size_um=grid["acquisition_pixel_size_um"], cancel_check=check
    )
    check()
    labels = {name: getattr(inference, name).labels for name in KINDS}
    if preview:
        if resolve(w, request, verify=True, check=check) != bound:
            raise ValueError("InstanSeg native inputs changed during preview")
        return label_preview(
            request,
            geometry,
            dict(inference.receipt),
            planes[0],
            {"Nuclei": labels["nuclei"], "Cells": labels["cells"]},
        )
    pair = {name: uuid.uuid4().hex for name in KINDS}
    common = {
        "series": request["series"],
        "selection": request["selection"],
        "geometry": geometry.to_dict(),
        "measurement_channels": request["input_channels"],
        "channel_metadata": channels,
        "measurement_basis": BASIS,
        "working_bytes": BUDGET,
        "runtime": runtime_record(),
        "job_id": job_id,
        "instanseg": dict(inference.receipt),
        "instanseg_pair": pair,
    }
    # Shared input and complementary label descriptors are content-addressed once.
    artifacts = {}
    for name, array in {"image": planes[0], "input_planes": planes, **labels}.items():
        check()
        artifacts[name] = w.project.store_array(array)
    records = {}
    created = timestamp()
    for layer, identity in pair.items():
        p = {
            **common,
            "instanseg_layer": layer,
            "measurements": _rows(common, labels[layer], planes),
        }
        keys = {
            "image": "image",
            "input_planes": "input_planes",
            "labels": layer,
            "paired_labels": _peer(layer),
        }
        record = {
            "id": identity,
            "schema": "loci.research-result/v1",
            "source_id": request["source_id"],
            "source_sha256": request["source_sha256"],
            "kind": KINDS[layer],
            "parent_id": None,
            "created_at": created,
            "engine_version": ENGINE_VERSION,
            "provenance": p,
            "arrays": {name: artifacts[key] for name, key in keys.items()},
        }
        validate_arrays(
            record,
            {
                "image": planes[0],
                "input_planes": planes,
                "labels": labels[layer],
                "paired_labels": labels[_peer(layer)],
            },
            check=check,
        )
        record["revision_hash"] = hashlib.sha256(canonical_json(record).encode()).hexdigest()
        records[identity] = record
    # Hash while competing cancellation requests can still take the DB write lock.
    # Carry the verified file identity across the short final publication transaction.
    source = w.project.source(request["source_id"])
    source_path = Path(source["private_path"])
    file_identity = backend._file_identity(source_path.lstat())
    verified = w.project.source(request["source_id"], verify=True, check=check)
    for record in records.values():
        validate_source(record, verified)
        validate_parents(record, records)
    summaries = [result_summary(record) for record in records.values()]
    with w.project.connection() as connection:
        connection.execute("BEGIN IMMEDIATE")
        check()
        if (
            resolve(w, request) != bound
            or w.project.source(request["source_id"])["private_path"] != str(source_path)
            or backend._file_identity(source_path.lstat()) != file_identity
        ):
            raise ValueError("InstanSeg source or channel declarations changed before publication")
        job = parse_json(
            connection.execute("SELECT record FROM jobs WHERE id=?", (job_id,)).fetchone()[0]
        )
        _active_job(job, request, publication_guard)
        for identity, record in records.items():
            connection.execute(
                "INSERT INTO results VALUES(?,?)", (identity, canonical_json(record))
            )
        finished = timestamp()
        job.update(
            state="succeeded",
            progress=1.0,
            result_ids=list(records),
            updated_at=finished,
            finished_at=finished,
        )
        connection.execute("UPDATE jobs SET record=? WHERE id=?", (canonical_json(job), job_id))
    return {
        "result": summaries[0],
        "results": summaries,
        "measurements": records[pair["nuclei"]]["provenance"]["measurements"][:1000],
    }
