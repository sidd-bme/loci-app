"""Read the OrganoidTracker v1 D3 graph written by the 2.0 paper's example."""

from __future__ import annotations

import hashlib
import math
from collections import Counter
from pathlib import Path

from .research_large_exchange import _read_bounded_bytes
from .research_project import SHA_PATTERN, canonical_json, checked_id, parse_json

KIND = "organoidtracker_graph"
SOURCE_FIELDS = ("dimensions", "timing", "plane_times", "plane_positions", "format")
UNIFORM_SCHEMA = "loci.organoidtracker-aut-v1/1"
MEASURED_SCHEMA = "loci.organoidtracker-aut-v1/2"
MAX_NODES = 50_000
ORIGINS = ("unspecified", "model-output", "manually-annotated", "synthetic")


def integer(value):
    if type(value) is not int or abs(value) > 2**31 - 1:
        raise ValueError("Invalid OrganoidTracker time point or node index")
    return value


def number(value):
    if type(value) not in (float, int) or not math.isfinite(value):
        raise ValueError("Expected finite numeric OrganoidTracker data")
    return value


def probability(value):
    if value is not None and not 0 <= number(value) <= 1:
        raise ValueError("Link probability must be between zero and one")
    return value


def identity(raw):
    if not isinstance(raw, dict) or set(raw) != {"x", "y", "z", "_time_point_number"}:
        raise ValueError("Expected an upstream XYZ and time point identity")
    return (integer(raw["_time_point_number"]), *(number(raw[a]) for a in "xyz"))


def _calibration(source, timing_source):
    meta = source["metadata"]
    cal = meta.get("physical_calibration") or {}
    timing = meta.get("timing") or {}
    if (
        source.get("source_kind") != "native"
        or meta.get("format") != "OME-TIFF"
        or meta.get("geometry")
        or meta.get("plane_positions")
        or cal.get("axes") != "ZYX"
        or cal.get("unit") != "µm"
        or timing.get("source") != timing_source
        or timing.get("interval_unit") != "s"
    ):
        raise ValueError(
            "Select a calibrated native ZYX OME-TIFF time series with compatible OME timing "
            "and no stage transform"
        )
    spacing = list(reversed(cal["spacing"]))
    if len(spacing) != 3 or min(map(number, spacing)) <= 0 or meta["dimensions"]["t"] < 2:
        raise ValueError("A positive 3D calibration and time series are required")
    return spacing, timing


def grid(source):
    """Uniform grid shared with the position detector, which requires TimeIncrement."""
    spacing, timing = _calibration(source, "ome-time-increment")
    interval = number(timing["uniform_interval"])
    if interval <= 0:
        raise ValueError("A positive 3D calibration and time series are required")
    return spacing, interval


def _measured_clock(meta, nominal):
    timing = meta["timing"]
    times = timing.get("elapsed_times")
    intervals = timing.get("frame_intervals")
    if (
        not isinstance(times, (list, tuple))
        or len(times) != meta["dimensions"]["t"]
        or len(times) < 2
        or not isinstance(intervals, (list, tuple))
        or len(intervals) != len(times) - 1
        or timing.get("timestamps")
    ):
        raise ValueError("Complete, unambiguous OME Plane DeltaT values are required")

    origin = number(times[0])
    if origin < 0 or number(nominal) <= 0:
        raise ValueError("Invalid OME DeltaT origin or nominal .aut interval")
    elapsed = [number(value) - origin for value in times]
    increment = timing.get("uniform_interval")
    if increment is not None and not math.isclose(number(increment), nominal, rel_tol=1e-8):
        raise ValueError("OME TimeIncrement conflicts with the .aut interval")
    for i, interval in enumerate(intervals):
        if number(interval) != times[i + 1] - times[i] or elapsed[i + 1] <= elapsed[i]:
            raise ValueError("OME Plane DeltaT must increase strictly at each frame")
        if increment is not None:
            # Absolute DeltaT values can be days apart from zero. Subtraction
            # inherits the rounding of both endpoints, even for short exposures.
            # Never tolerate more relative error than the nominal clock check.
            rounding = min(math.ulp(times[i]) + math.ulp(times[i + 1]), interval * 1e-8)
            if not math.isclose(increment, interval, rel_tol=1e-12, abs_tol=rounding):
                raise ValueError("OME TimeIncrement conflicts with Plane DeltaT")
    return {"delta_t_origin_s": origin, "elapsed_s": elapsed}


def _verify_planes(meta):
    from .native_image import _time_in_seconds

    # The native reader normalizes units. Require complete coverage and one
    # value per frame, including for a portable study before relink.
    dims = meta["dimensions"]
    times = meta["timing"]["elapsed_times"]
    planes = meta.get("plane_times")
    if (
        not isinstance(planes, (list, tuple))
        or any(integer(dims.get(a)) <= 0 for a in "tczs")
        or len(planes) != math.prod(dims[a] for a in "tczs")
    ):
        raise ValueError("Incomplete OME Plane DeltaT values")
    seen = set()
    for plane in planes:
        if not isinstance(plane, dict):
            raise ValueError("Invalid OME Plane DeltaT record")
        t, c, z = (integer(plane.get(a)) for a in "tcz")
        sample = plane.get("sample")
        key = (t, c, z, sample)
        unit = plane.get("delta_t_unit")
        if not isinstance(unit, str) or _time_in_seconds(
            number(plane.get("delta_t")), unit, context="OME Plane DeltaT"
        ) != plane.get("delta_t_seconds"):
            raise ValueError("Saved native image Plane DeltaT disagrees with normalized seconds")
        if (
            not 0 <= t < dims["t"]
            or not 0 <= c < dims["c"]
            or not 0 <= z < dims["z"]
            or (dims["s"] == 1 and sample is not None)
            or (dims["s"] > 1 and not 0 <= integer(sample) < dims["s"])
            or key in seen
            or number(plane.get("delta_t_seconds")) != times[t]
        ):
            raise ValueError("Ambiguous OME Plane DeltaT values")
        seen.add(key)


def validate(data, source, document_id):
    keys = {
        "schema",
        "source_id",
        "source_sha256",
        "series",
        "file_sha256",
        "origin",
        "first",
        "spacing_xyz_um",
        "interval_s",
        "nodes",
        "edges",
    }
    measured = data.get("schema") == MEASURED_SCHEMA
    if measured:
        keys.update(("elapsed_s", "delta_t_origin_s"))
    if set(data) != keys or data["schema"] not in (UNIFORM_SCHEMA, MEASURED_SCHEMA):
        raise ValueError("Unknown OrganoidTracker study graph")
    meta = source["metadata"]
    dims = meta["dimensions"]
    if measured:
        spacing, _ = _calibration(source, "ome-plane-delta-t")
        clock = _measured_clock(meta, data["interval_s"])
        _verify_planes(meta)
        if not isinstance(data["elapsed_s"], list) or any(
            canonical_json(data[k]) != canonical_json(v) for k, v in clock.items()
        ):
            raise ValueError("OrganoidTracker graph and OME Plane DeltaT disagree")
        time_extent = clock["elapsed_s"][-1]
    else:
        spacing, interval = grid(source)
        if not math.isclose(number(data["interval_s"]), interval, rel_tol=1e-8):
            raise ValueError("OrganoidTracker and source calibration disagree")
        time_extent = (dims["t"] - 1) * interval
    if (
        data["source_id"] != source["id"]
        or data["source_sha256"] != source["sha256"]
        or type(data["series"]) is not int
        or data["series"] != source["metadata"]["selected_series"]
        or data["origin"] not in ORIGINS
        or not SHA_PATTERN.fullmatch(data["file_sha256"])
        or document_id != digest(data)[:32]
    ):
        raise ValueError("OrganoidTracker graph or source identity changed")
    if len(data["spacing_xyz_um"]) != 3 or not all(
        math.isclose(number(a), b, rel_tol=1e-8)
        for a, b in zip(data["spacing_xyz_um"], spacing, strict=True)
    ):
        raise ValueError("OrganoidTracker and source calibration disagree")
    first = integer(data["first"])
    nodes = data["nodes"]
    edges = data["edges"]
    if not 1 <= len(nodes) <= MAX_NODES or not 1 <= len(edges) <= MAX_NODES:
        raise ValueError("Select a linked graph within the 50,000 node and link limits")
    if not math.isfinite(time_extent) or not all(
        math.isfinite((dims[a] - 1) * scale) for a, scale in zip("xyz", spacing, strict=True)
    ):
        raise ValueError("Physical extent of the source is not finite")
    for t, x, y, z in nodes:
        if not (
            0 <= integer(t) - first < dims["t"]
            and all(0 <= number(v) <= dims[a] - 1 for v, a in zip((x, y, z), "xyz", strict=True))
        ):
            raise ValueError("Track position falls outside the bound image or time range")
    if len(set(map(tuple, nodes))) != len(nodes):
        raise ValueError("Duplicate upstream position identity")
    parents = set()
    children = Counter()
    for i, j, p, marginal in edges:
        if not (
            0 <= integer(i) < len(nodes)
            and 0 <= integer(j) < len(nodes)
            and nodes[j][0] == nodes[i][0] + 1
            and j not in parents
            and children[i] < 2
        ):
            raise ValueError(
                "Expected unique consecutive links, one parent and at most two daughters"
            )
        parents.add(j)
        children[i] += 1
        probability(p)
        probability(marginal)


def digest(data):
    return hashlib.sha256(canonical_json(data).encode()).hexdigest()


def decode(raw, source, first, origin):
    checked_id(source["id"])
    doc = parse_json(raw.decode("utf-8"))
    supported = {
        "version",
        "positions",
        "links",
        "image_resolution",
        "image_offsets",
        "name",
        "name_is_automatic",
        "warning_limits",
        "color",
        "image_channel_descriptions",
    }
    if not isinstance(doc, dict) or doc.get("version") != "v1" or set(doc) - supported:
        raise ValueError(
            "Choose a v1 .aut graph without additional transforms, timings or annotations"
        )
    if doc.get("image_offsets", []) != []:
        raise ValueError("OrganoidTracker image offsets are unsupported")
    graph = doc.get("links")
    if (
        not isinstance(graph, dict)
        or graph.get("directed") is not False
        or graph.get("multigraph") is not False
    ):
        raise ValueError("Expected the v1 undirected D3 node-link encoding")
    if (
        not isinstance(graph.get("nodes"), list)
        or len(graph["nodes"]) > MAX_NODES
        or not isinstance(graph.get("links"), list)
        or len(graph["links"]) > MAX_NODES
    ):
        raise ValueError("OrganoidTracker node or link limit exceeded")
    nodes = [identity(n["id"]) for n in graph["nodes"]]
    indices = {node: i for i, node in enumerate(nodes)}
    if "positions" in doc:
        declared = []
        for t, positions in doc["positions"].items():
            for xyz in positions:
                if len(xyz) != 3:
                    raise ValueError("Unsupported upstream position shape")
                if len(declared) >= len(nodes):
                    raise ValueError("Position list exceeds the graph node count")
                declared.append((integer(int(t)), *map(number, xyz)))
        if len(declared) != len(nodes) or set(declared) != set(indices):
            raise ValueError("Position and link node identities disagree")
    edges = []
    for edge in graph["links"]:
        a, b = sorted((identity(edge["source"]), identity(edge["target"])))
        if a not in indices or b not in indices:
            raise ValueError("OrganoidTracker link endpoint is missing")
        edges.append(
            [
                indices[a],
                indices[b],
                probability(edge.get("link_probability")),
                probability(edge.get("marginal_probability")),
            ]
        )
    resolution = doc.get("image_resolution") or {}
    if set(resolution) != {"x_um", "y_um", "z_um", "t_m"}:
        raise ValueError("An explicit XYZ and time calibration is required in the .aut")
    data = dict(
        schema=UNIFORM_SCHEMA,
        source_id=source["id"],
        source_sha256=source["sha256"],
        series=source["metadata"]["selected_series"],
        file_sha256=hashlib.sha256(raw).hexdigest(),
        origin=origin,
        first=first,
        spacing_xyz_um=[number(resolution[a + "_um"]) for a in "xyz"],
        interval_s=number(resolution["t_m"]) * 60,
        nodes=[list(n) for n in nodes],
        edges=edges,
    )
    if (source["metadata"].get("timing") or {}).get("source") == "ome-plane-delta-t":
        data.update(
            schema=MEASURED_SCHEMA, **_measured_clock(source["metadata"], data["interval_s"])
        )
    validate(data, source, digest(data)[:32])
    return data


def bound_source(project, binding):
    if set(binding) != {"source_id", "source_sha256"}:
        raise ValueError("Expected an exact study source binding")
    source = project.source(
        binding["source_id"],
        verify=True,
        native_metadata_fields=SOURCE_FIELDS,
    )
    if source["sha256"] != binding["source_sha256"]:
        raise ValueError("Selected source fingerprint changed")
    return source


def import_graph(project, path, binding, first, origin):
    source = bound_source(project, binding)
    path = Path(path)
    if not path.is_absolute() or path.suffix.lower() != ".aut":
        raise ValueError("Choose a local OrganoidTracker .aut file")
    raw = _read_bounded_bytes(path, 16 * 1024**2)
    try:
        data = decode(raw, source, first, origin)
    except (KeyError, TypeError, IndexError, AttributeError, OverflowError, RecursionError) as exc:
        raise ValueError("Invalid or unsupported OrganoidTracker graph structure") from exc
    graph_id = digest(data)[:32]
    records = project.documents(KIND, document_id=graph_id)
    if records:
        if records[0]["revision"] != 1 or digest(records[0]["data"]) != digest(data):
            raise ValueError("Existing OrganoidTracker record disagrees with the selected graph")
    else:
        project.put_document(KIND, graph_id, data, expected_revision=0)
    return {"id": graph_id, "graph_sha256": digest(data), **data}


def load(project, binding, graph_id):
    source = bound_source(project, binding)
    records = project.documents(KIND, document_id=checked_id(graph_id))
    if len(records) != 1 or records[0]["revision"] != 1:
        raise ValueError("The selected immutable graph is unavailable")
    data = records[0]["data"]
    validate(data, source, graph_id)
    return {"id": graph_id, "graph_sha256": digest(data), **data}


def list_graphs(project, binding):
    source = project.source(binding["source_id"])
    if source["sha256"] != binding["source_sha256"]:
        raise ValueError("Source identity changed")
    with project.connection() as db:
        ids = db.execute(
            "SELECT id FROM documents WHERE kind=? AND json_extract(record, '$.data.source_id')=? "
            "ORDER BY rowid DESC LIMIT 100",
            (KIND, source["id"]),
        ).fetchall()
    return [checked_id(row[0]) for row in ids]
