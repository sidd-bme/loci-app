"""Portable, logical object indexes and checked native components revisions."""

import hashlib
import math
from contextlib import closing

import numpy as np

from .large_components import measure_tiled
from .native_image import NativeImageSession, NativeSelection, native_geometry
from .research_large_exchange import validate_producer
from .research_project import canonical_json, checked_id, parse_json
from .research_result_context import _native_level0
from .research_tiled_store import (
    MAX_OBJECT_ROW_BYTES,
    MAX_OBJECT_ROWS,
    ObjectTableWriter,
    iter_object_rows,
    iter_tiles,
    label_value_hash,
    read_region,
    validate_grid,
    validate_object_table,
    validate_object_table_descriptor,
)

SCHEMA = "loci.study-interchange/v4"
MEDIA = "application/x-ndjson"
RESULT = "loci.research-result/v2"
WORKING = 256 << 20
MAX_ENCODED_BYTES = 128 + MAX_OBJECT_ROWS * (MAX_OBJECT_ROW_BYTES + 1)


def descriptors(result):
    for grid in result["arrays"].values():
        for tile in grid["tiles"]:
            yield tile["artifact"]


def validate_record(result):
    if set(result) != {
        "id",
        "schema",
        "kind",
        "parent_id",
        "source_id",
        "source_sha256",
        "created_at",
        "revision_hash",
        "arrays",
        "object_table",
        "object_count",
        "label_sha256",
        "engine_version",
        "provenance",
    }:
        raise ValueError("Unsupported indexed result record")
    if result["kind"] not in {"large-components", "large-corrected-labels"}:
        raise ValueError("Unsupported indexed result kind")
    if set(result["arrays"]) != {"image", "labels"}:
        raise ValueError("Invalid indexed result grids")
    image, labels = (result["arrays"][key] for key in ("image", "labels"))
    for grid in (image, labels):
        validate_grid(None, grid)
    if (
        image["tile_size"] != 512
        or labels["tile_size"] != 512
        or image["shape"] != labels["shape"]
        or image["dtype"] not in {"uint8", "uint16"}
        or labels["dtype"] != "uint32"
    ):
        raise ValueError("Invalid indexed result geometry")
    validate_object_table_descriptor(result["object_table"])
    if (
        type(result["object_count"]) is not int
        or result["object_count"] != result["object_table"]["count"]
    ):
        raise ValueError("Invalid indexed object count")


def indexes(results, disk_budget):
    tables = {}
    work = 0
    for result in results:
        if result["schema"] == RESULT:
            validate_record(result)
            table = result["object_table"]
            if tables.setdefault(table["sha256"], table) != table:
                raise ValueError("Conflicting object indexes")
            work += table["bytes"] + sum(d["bytes"] for d in descriptors(result))
    if work > disk_budget:
        raise ValueError("Expanded indexed revisions exceed portable study budget")
    return tables


def write_rows(project, table, stream=None):
    """A bounded header and one canonical public measurement per line, including empty tables."""
    validate_object_table(project, table)
    with project._artifact_file_path(table["sha256"] + ".sqlite3").open("rb") as src:
        header = src.read(100)
    page = int.from_bytes(header[16:18], "big")
    header = {
        "page_size": 65536 if page == 1 else page,
        "producer": int.from_bytes(header[96:100], "big"),
    }
    digest = hashlib.sha256()
    size = 0

    def emit(value):
        nonlocal size
        line = (canonical_json(value) + "\n").encode()
        digest.update(line)
        size += len(line)
        if stream is not None:
            stream.write(line)

    emit(header)
    for row in iter_object_rows(project, table):
        emit(row)
    return {
        "path": f"indexes/{table['sha256']}.jsonl",
        "sha256": digest.hexdigest(),
        "size_bytes": size,
        "media_type": MEDIA,
    }


def rebuild(project, table, stream, member):
    digest = hashlib.sha256()

    def line():
        data = stream.readline(MAX_OBJECT_ROW_BYTES + 2)
        if not data.endswith(b"\n") or len(data) > MAX_OBJECT_ROW_BYTES + 1:
            raise ValueError("Malformed portable object index line")
        digest.update(data)
        value = parse_json(data.decode())
        if (canonical_json(value) + "\n").encode() != data:
            raise ValueError("Noncanonical object index line")
        return value

    header = line()
    if (
        not isinstance(header, dict)
        or set(header) != {"page_size", "producer"}
        or header["page_size"] is None
        or header["producer"] is None
    ):
        raise ValueError("Invalid portable index header")
    with ObjectTableWriter(
        project, page_size=header["page_size"], max_bytes=table["bytes"]
    ) as writer:
        previous = 0
        for _ in range(table["count"]):
            row = line()
            writer.append(row)
            if row["label"] <= previous:
                raise ValueError("Object labels must be unique and ordered")
            previous = row["label"]
        if stream.read(1) or digest.hexdigest() != member["sha256"]:
            raise ValueError("Unexpected portable index contents")
        if writer.finalize(producer_version=header["producer"]) != table:
            raise ValueError("Rebuilt object index differs from its revision fingerprint")


def validate_metadata(result, source, parent):
    """Verify the native CPU producer, registered grid and immediate deletion lineage."""
    validate_record(result)
    p = result["provenance"]
    required = {
        "selection",
        "recipe",
        "recipe_sha256",
        "processing",
        "segmentation",
        "geometry",
        "channel_metadata",
        "measurement_channel_name",
        "measurement_basis",
        "runtime",
        "execution_policy",
    }
    if not required <= set(p) <= required | {"correction", "job_id", "source_derivation"}:
        raise ValueError("Unsupported indexed result provenance or linked derivative")
    spec = p["recipe"]["segmentation"]
    policy = p["execution_policy"]
    if (
        policy["name"] != "loci.large-components/1"
        or policy["core_size"] != 512
        or policy["connectivity"] != 4
        or policy["halo"] != 0
        or spec["method"] != "components"
        or spec["polarity"] not in ("bright", "dark")
        or type(spec["threshold"]) not in (float, int)
        or type(spec["min_size"]) not in (float, int)
        or spec["min_size"] < 0
        or type(spec["exclude_border"]) is not bool
    ):
        raise ValueError("Unsupported indexed components policy or recipe")
    if "job_id" in p:
        checked_id(p["job_id"])
    clean_source = {
        k: v
        for k, v in source.items()
        if not k.startswith("private_")
        and k not in {"relink_hint", "locator_state", "browser_location", "relinked_at"}
    }
    validate_producer(clean_source, result)
    if hashlib.sha256(canonical_json(p["recipe"]).encode()).hexdigest() != p["recipe_sha256"]:
        raise ValueError("Indexed recipe fingerprint changed")
    selection = p["selection"]
    meta = source["metadata"]
    level = _native_level0(meta["levels"][0])
    image, labels = (result["arrays"][k] for k in ("image", "labels"))
    if (
        level is None
        or level.dimensions.s != 1
        or meta["format"] != "OME-TIFF"
        or not meta["capabilities"]["tiled"]
        or selection["x"] + selection["width"] > level.dimensions.x
        or selection["y"] + selection["height"] > level.dimensions.y
        or any(selection[k] >= getattr(level.dimensions, k) for k in ("c", "z", "t"))
        or meta["channel_dtypes"][selection["c"]] != image["dtype"]
        or image["shape"] != [selection["height"], selection["width"]]
    ):
        raise ValueError("Indexed selection disagrees with source geometry")
    geometry = native_geometry((level,), selection, False)
    if canonical_json(geometry.to_dict()) != canonical_json(p["geometry"]) or geometry.unit not in {
        "um",
        "nm",
        "mm",
        "m",
    }:
        raise ValueError("Indexed affine disagrees with registered source geometry")
    if result["kind"] == "large-components":
        if (
            result["parent_id"] is not None
            or "correction" in p
            or result["object_count"] != p["segmentation"]["count"]
        ):
            raise ValueError("Invalid indexed components parent or count")
    else:
        correction = p["correction"]
        label = correction["operations"][0]["label"]
        if (
            not parent
            or parent["schema"] != RESULT
            or parent["source_id"] != result["source_id"]
            or parent["source_sha256"] != result["source_sha256"]
            or parent["id"] != result["parent_id"]
            or type(label) is not int
            or label <= 0
            or parent["arrays"]["image"] != image
            or parent["object_count"] != result["object_count"] + 1
            or {k: v for k, v in parent["provenance"].items() if k not in {"job_id", "correction"}}
            != {k: v for k, v in p.items() if k not in {"job_id", "correction"}}
            or correction
            != {
                "parent_id": parent["id"],
                "parent_revision_hash": parent["revision_hash"],
                "operations": [{"op": "delete", "label": label}],
                "input_label_sha256": parent["label_sha256"],
                "output_label_sha256": result["label_sha256"],
                "working_memory_limit_bytes": p["recipe"]["working_bytes"],
            }
        ):
            raise ValueError("Indexed correction disagrees with parent revision")
    return geometry


def validate_payload(project, result, source, parents):
    p = result["provenance"]
    parent = parents.get(result["parent_id"])
    geometry = validate_metadata(result, source, parent)
    selection = p["selection"]
    image, labels = (result["arrays"][k] for k in ("image", "labels"))
    if "private_path" in source and result["parent_id"] is None:
        with NativeImageSession(
            source["private_path"],
            series=source["metadata"]["selected_series"],
            expected_sha256=result["source_sha256"],
        ) as session:
            for y, x, tile in iter_tiles(project, image):
                selected = NativeSelection(
                    **{
                        **selection,
                        "y": selection["y"] + y,
                        "x": selection["x"] + x,
                        "width": tile.shape[1],
                        "height": tile.shape[0],
                    },
                    series=source["metadata"]["selected_series"],
                    budget_bytes=64 << 20,
                )
                if not np.array_equal(session.read_region(selected).pixels, tile):
                    raise ValueError("Indexed crop differs from registered raw source pixels")
    if label_value_hash(project, labels) != result["label_sha256"]:
        raise ValueError("Indexed label fingerprint disagrees with tile values")
    if parent is not None:
        label = p["correction"]["operations"][0]["label"]
        for y, x, child in iter_tiles(project, labels):
            original = read_region(project, parent["arrays"]["labels"], y, x, *child.shape)
            if not np.array_equal(child, np.where(original == label, 0, original)):
                raise ValueError("Indexed correction altered other label values")

    with closing(iter_object_rows(project, result["object_table"])) as rows:

        def compare(row):
            original = next(rows, None)
            if not equal_measurements(row, original):
                raise ValueError("Indexed measurements disagree with the saved raw crop and labels")

        count = measure_tiled(
            lambda *args: read_region(project, labels, *args),
            lambda *args: read_region(project, image, *args),
            labels["shape"],
            geometry,
            p["measurement_channel_name"],
            compare,
            working_bytes=WORKING,
        )
        if next(rows, None) is not None or count != result["object_count"]:
            raise ValueError("Indexed row count disagrees with measurements")


def equal_measurements(a, b):
    if isinstance(a, dict):
        return (
            isinstance(b, dict)
            and a.keys() == b.keys()
            and all(
                (type(v) is type(b[k]) and v == b[k])
                if k in {"sum", "min", "max"}
                else equal_measurements(v, b[k])
                for k, v in a.items()
            )
        )
    if isinstance(a, list):
        return (
            isinstance(b, list)
            and len(a) == len(b)
            and all(equal_measurements(v, w) for v, w in zip(a, b, strict=True))
        )
    if type(a) is float and type(b) is float:
        return math.isclose(a, b, rel_tol=1e-12, abs_tol=1e-12)
    return type(a) is type(b) and a == b
