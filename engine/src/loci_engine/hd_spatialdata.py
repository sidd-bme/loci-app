"""SpatialData exchange of an individual HD region as aligned numeric rasters.

Only the local, single-plane Zarr v3 profile below is opened. Never let an
untrusted store select a codec, URL, path, plugin or allocation size.
"""

from __future__ import annotations

import math
import re
import stat
import tempfile
from contextlib import ExitStack
from pathlib import Path

import numpy as np

from .export import _fsync_directory, _fsync_file, _rename_noreplace
from .hd_region import INVALID, Area, frame, measure
from .json_export import _validated_destination
from .research_cytassist import identity, open_input, signature
from .visium_hd import SCALES, RegionError, decode, require, source_ok

PROFILE = "Choose a SpatialData .zarr region exported from Visium HD in Loci."
CHANNELS = ["raw_umi", "tissue_squares", "clipped_center_in_region"]


def _axes(order, unit=False):
    return [
        dict(
            name=a,
            type="channel" if a == "c" else "space",
            **({"unit": "unit"} if unit and a != "c" else {}),
        )
        for a in order
    ]


def _attributes(crop, k, channels):
    # SpatialData pixel centers start at 0.5. The transform maps array *edges*
    # to section micrometres. X increases rightwards, Y downwards.
    affine = dict(
        type="affine",
        affine=[
            [1.0, 0.0, 0.0, 0.0],
            [0.0, 0.0, 2.0 * k, 2.0 * crop["x"]],
            [0.0, 2.0 * k, 0.0, 2.0 * crop["y"]],
        ],
        input=dict(name="cyx", axes=_axes("cyx", True)),
        output=dict(name="section_um", axes=_axes("cxy", True)),
    )
    ds = dict(
        path="s0",
        coordinateTransformations=[
            dict(type="scale", scale=[1.0, 1.0, 1.0]),
            dict(type="translation", translation=[0.0, 0.0, 0.0]),
        ],
    )
    ms = dict(axes=_axes("cyx"), datasets=[ds], name="image", coordinateTransformations=[affine])
    ome = dict(
        version="0.5-dev-spatialdata",
        multiscales=[ms],
        omero=dict(channels=[dict(label=c) for c in channels]),
    )
    return dict(ome=ome, spatialdata_attrs={"version": "0.3"})


def _images(area):
    yield "microscope", 1, ["grayscale"], area.image[None]
    for grid in area.grids:
        yield (
            f"square_{2 * grid.step:03}um",
            grid.step,
            CHANNELS,
            np.stack([grid.raw, grid.tissue, grid.selected], axis=0).astype("<u4", copy=False),
        )


def _write(stage, area):
    import zarr

    root = zarr.create_group(
        store=stage,
        zarr_format=3,
        attributes={"spatialdata_attrs": {"version": "0.2"}, "loci_hd": area.metadata},
    )
    images = root.create_group("images")
    for name, k, channels, data in _images(area):
        group = images.create_group(
            name, attributes=_attributes(area.metadata["frame"], k, channels)
        )
        group.create_array(
            "s0",
            data=data,
            chunks=data.shape,
            dimension_names=("c", "y", "x"),
            compressors=None,
            config={"write_empty_chunks": True},
        )


def _inventory(root):
    """Bound the complete store before and after the read, including consolidated metadata."""
    entries = {}
    total = 0
    require(root.is_absolute() and root.resolve(strict=True) == root, PROFILE)

    def visit(path, depth):
        nonlocal total
        info = path.lstat()
        require(
            len(entries) < 100
            and depth <= 8
            and not getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT,
            PROFILE,
        )
        if stat.S_ISDIR(info.st_mode):
            entries[path] = identity(info)
            for item in path.iterdir():
                visit(item, depth + 1)
        else:
            require(
                stat.S_ISREG(info.st_mode)
                and info.st_nlink == 1
                and (
                    path.name == ".DS_Store"
                    or path.name == "zarr.json"
                    or re.fullmatch(r"\d+", path.name)
                ),
                PROFILE,
            )
            total += info.st_size
            require(total <= 16 << 20, PROFILE)
            entries[path] = identity(info)

    visit(root, 0)
    return entries


def _unpack(raw, size, codecs):
    if len(codecs) == 2:
        import imagecodecs

        zstd = codecs[1]
        require(
            set(zstd) == {"name", "configuration"}
            and zstd["name"] == "zstd"
            and set(zstd["configuration"]) <= {"level", "checksum"},
            PROFILE,
        )
        raw = imagecodecs.zstd_decode(raw, out=size)
    require(len(raw) == size, INVALID)
    return raw


def _read_region(root):
    """Read only four registered images. Recompute masks, bin sums and membership."""
    inventory = _inventory(root)
    used = set()

    def read(path, limit):
        require(path in inventory, INVALID)
        with ExitStack() as stack:
            stream, sig = open_input(stack, path, limit)
            raw = stream.read(limit + 1)
            require(
                sig == inventory[path] == signature(path, limit) and len(raw) == sig[2], INVALID
            )
        used.add(path)
        return raw

    def meta(rel, kind="group"):
        node = decode(read(root / rel / "zarr.json", 256 << 10))
        require(node["node_type"] == kind and node["zarr_format"] == 3, PROFILE)
        if rel and consolidated is not None:
            twin = dict(consolidated[rel])
            if kind == "group":
                require(not twin.pop("consolidated_metadata", {}).get("metadata"), INVALID)
            require(twin == node, INVALID)
        return node

    consolidated = None
    z = meta("")
    if z.get("consolidated_metadata") is not None:
        require(z["consolidated_metadata"]["kind"] == "inline", PROFILE)
        consolidated = z["consolidated_metadata"]["metadata"]
        require(isinstance(consolidated, dict), PROFILE)
    attrs = z["attributes"]
    require(attrs["spatialdata_attrs"]["version"] == "0.2" and "loci_hd" in attrs, PROFILE)
    doc = attrs["loci_hd"]
    source_ok(doc["source"])
    crop = frame(doc["source"], doc["region"])
    require(doc["frame"] == crop, INVALID)
    meta("images")

    def plane(name, k, channels, dtype):
        base = "images/" + name
        require(meta(base)["attributes"] == _attributes(crop, k, channels), INVALID)
        store = base + "/s0"
        a = meta(store, "array")
        shape = [len(channels), math.ceil(crop["height"] / k), math.ceil(crop["width"] / k)]
        require(
            a["shape"] == shape
            and a["data_type"] == dtype.name
            and a["dimension_names"] == ["c", "y", "x"]
            and a["fill_value"] == 0
            and not a.get("storage_transformers")
            and not a.get("attributes")
            and a["chunk_key_encoding"] == dict(name="default", configuration=dict(separator="/")),
            PROFILE,
        )
        chunks = a["chunk_grid"]
        step = chunks["configuration"]["chunk_shape"][0]
        require(
            chunks == dict(name="regular", configuration=dict(chunk_shape=[step, *shape[1:]]))
            and type(step) is int
            and step in (1, shape[0]),
            PROFILE,
        )
        codecs = a["codecs"]
        require(
            isinstance(codecs, list)
            and len(codecs) in (1, 2)
            and codecs[0]
            == (
                {"name": "bytes"}
                if dtype.itemsize == 1
                else {"name": "bytes", "configuration": {"endian": "little"}}
            ),
            PROFILE,
        )
        array = np.zeros(shape, dtype)
        size = step * math.prod(shape[1:]) * dtype.itemsize
        for i in range(shape[0] // step):
            p = root / store / "c" / str(i) / "0" / "0"
            if p in inventory:
                raw = _unpack(read(p, size + (64 << 10)), size, codecs)
                array[i * step : (i + 1) * step] = np.frombuffer(raw, dtype).reshape(
                    step, *shape[1:]
                )
        return array

    image = plane("microscope", 1, ["grayscale"], np.dtype("u1"))[0]
    layers = [plane(f"square_{2 * k:03}um", k, CHANNELS, np.dtype("<u4")) for k in SCALES]
    raw, support, _ = layers[0]
    require(support.max() <= 1, INVALID)
    area = measure(
        doc["source"],
        doc["feature"],
        doc["region"],
        image,
        support.astype("u1"),
        raw,
        software=doc["software"],
    )
    require(
        area.metadata == doc
        and all(
            np.array_equal(arr, data)
            for arr, (_, _, _, data) in zip(layers, list(_images(area))[1:], strict=True)
        ),
        INVALID,
    )
    require(
        used == {p for p in inventory if p.is_file() and p.name != ".DS_Store"}
        and _inventory(root) == inventory,
        INVALID,
    )
    if consolidated is not None:
        require(
            set(consolidated)
            == {
                p.parent.relative_to(root).as_posix()
                for p in used
                if p.name == "zarr.json" and p.parent != root
            },
            INVALID,
        )
    return area


def read_region(root):
    try:
        require(root.suffix.lower() == ".zarr", PROFILE)
        return _read_region(root)
    except RegionError:
        raise
    except (
        OSError,
        ValueError,
        LookupError,
        TypeError,
        AttributeError,
        ArithmeticError,
        RuntimeError,
    ):
        raise RegionError(PROFILE) from None


def write_region(area: Area, destination, verify):
    try:
        target = _validated_destination(None, destination, ".zarr")
    except ValueError as exc:
        raise RegionError(str(exc)) from None
    require(
        not any(
            p.suffix.lower() in {".loci-study", ".loci-project", ".zarr"} for p in target.parents
        ),
        "Choose a location outside an existing study or Zarr store.",
    )
    parent = target.parent
    sig = identity(parent.stat())[:2]
    # TemporaryDirectory owns a wrapper only. After publication its inner store
    # is no longer at the temporary name.
    with tempfile.TemporaryDirectory(dir=parent, prefix=".loci-hd-") as tmp:
        stage = Path(tmp) / "region.zarr"
        _write(stage, area)
        staged = _inventory(stage)
        require(read_region(stage).metadata == area.metadata, INVALID)
        for path in reversed(staged):
            if path.is_file():
                _fsync_file(path)
            else:
                _fsync_directory(path)
        verify()
        require(
            parent.resolve(strict=True) == parent and identity(parent.lstat())[:2] == sig,
            "The SpatialData destination changed. Choose a new folder.",
        )
        require(_inventory(stage) == staged, INVALID)
        _rename_noreplace(stage, target)
        _fsync_directory(parent)
    return dict(content_sha256=area.metadata["content_sha256"])
