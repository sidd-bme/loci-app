"""Read-only, small XOA 3.0 output bundles. No extraction, plugin or recipe loading."""

import base64
import hashlib
import io
import math
import re
import struct
import xml.etree.ElementTree as ET
import zipfile
from contextlib import ExitStack, contextmanager
from pathlib import Path

import h5py
import numpy as np
import tifffile
from numcodecs import blosc
from PIL import Image
from scipy.ndimage import binary_erosion, find_objects
from scipy.sparse import csc_matrix

from . import cytassist_matrix as h5
from .research_cytassist import open_input, signature
from .research_project import parse_json

MAX_ARCHIVE = 128 << 20
MAX_CELLS = 256
MAX_POINTS = 50_000
MAX_PIXELS = 24_000_000
CROP = 208


class BundleError(ValueError):
    pass


def _require(ok, why="Unsupported XOA 3.0 output structure or size."):
    if not ok:
        raise BundleError(why)


@contextmanager
def _archive(stream, *, transcripts=False, large=False):
    # Bound the directory before zipfile instantiates any members. This profile
    # accepts a single disk with no prepended data or comments. Larger XOA
    # files also use a fixed-size ZIP64 trailer, sometimes even below 4 GiB.
    size = stream.seek(0, 2)
    stream.seek(-22, 2)
    magic, disks, n, total, length, start, comment = struct.unpack("<4sIHHIIH", stream.read(22))
    _require(magic == b"PK\x05\x06" and disks == comment == 0 and n == total)
    end = size - 22
    if size >= 42:
        stream.seek(-42, 2)
        if stream.read(4) == b"PK\x06\x07":
            _require(large and size >= 98)
            end -= 76
            _require(struct.unpack("<IQI", stream.read(16)) == (0, end, 1))
            stream.seek(end)
            record = struct.unpack("<4sQHHII4Q", stream.read(56))
            _require(record[:2] == (b"PK\x06\x06", 44) and record[4:6] == (0, 0))
            _require(record[6] == record[7])
            total, length, start = record[7:]
    cap = 131072 if large and transcripts else 4096
    _require(total <= cap and 46 * total <= length <= cap * 128 and start + length == end)
    with zipfile.ZipFile(stream) as data:
        _require(data.start_dir == start and len(data.filelist) == total)
        # XOA appends a grids summary for each pyramid pass. Ignore all copies,
        # read the original level directly and reject ambiguous data members.
        names = [k for k in data.namelist() if not (transcripts and k == "grids/.zattrs")]
        _require(len(set(names)) == len(names))
        yield data


def _member(z, name, cap):
    info = z.getinfo(name)
    _require(
        info.orig_filename == name and 0 < info.file_size <= cap and info.compress_type in (0, 8)
    )
    value = z.read(info)
    _require(len(value) == info.file_size)
    return value


def _json(z, name, cap=8192):
    return parse_json(_member(z, name, cap).decode())


def _array(z, path, shape, dtype, order="F", *, box=None, tiled_points=False):
    # Small examples have one Fortran-order chunk per point array. Full
    # sections tile along the detection axis. Never load file-supplied codecs.
    d = _json(z, path + "/.zarray")
    chunks = d["chunks"]
    _require(
        d["zarr_format"] == 2
        and d["filters"] is None
        and d["order"] == order
        and d["compressor"]["id"] == "blosc"
        and d["compressor"]["cname"] in ("zstd", "lz4")
        and d["dtype"] == dtype
        and d["shape"] == list(shape)
        and len(chunks) == 2
        and all(type(i) is int and i > 0 for i in chunks)
    )
    h, w = shape
    a, b = chunks
    _require(
        (order == "C" or list(shape) == chunks or (tiled_points and b == w and a <= 100_000))
        and math.ceil(h / a) * math.ceil(w / b) <= (16384 if box else 1024)
    )
    size = a * b * np.dtype(dtype).itemsize
    _require(size <= 4 << 20)
    top, left, bottom, right = box or (0, 0, h, w)
    _require(0 <= top < bottom <= h and 0 <= left < right <= w)
    result = np.empty((bottom - top, right - left), dtype=dtype)
    for y in range(top // a * a, bottom, a):
        for x in range(left // b * b, right, b):
            block = _member(z, f"{path}/{y // a}.{x // b}", size + 16)
            _require(
                len(block) >= 16
                and int.from_bytes(block[4:8], "little") == size
                and int.from_bytes(block[12:16], "little") == len(block)
            )
            buf = np.empty(size, dtype="u1")
            blosc.decompress(block, buf)
            y0, x0 = max(y, top), max(x, left)
            y1, x1 = min(y + a, bottom), min(x + b, right)
            result[y0 - top : y1 - top, x0 - left : x1 - left] = buf.view(dtype).reshape(
                (a, b), order=order
            )[y0 - y : y1 - y, x0 - x : x1 - x]
    return result


def _cell_index(z, n, scale):
    attrs = _json(z, ".zattrs")
    _require(
        attrs["major_version"] == 6
        and attrs["number_cells"] == n
        and attrs["polygon_set_names"] == ["nucleus", "cell"]
        and attrs["spatial_units"] == "microns"
    )
    words = _array(z, "cell_id", (n, 2), "<u4", "C")
    alphabet = str.maketrans("0123456789abcdef", "abcdefghijklmnop")
    ids = [f"{prefix:08x}".translate(alphabet) + "-" + str(suffix) for prefix, suffix in words]
    transform = _array(z, "masks/homogeneous_transform", (4, 4), "<f4", "C")
    _require(
        transform[0, 0] == transform[1, 1]
        and np.allclose(transform, np.diag([1 / scale, 1 / scale, 1, 1]), rtol=1e-6, atol=0),
        "The cell mask transform does not match the image calibration.",
    )
    h, w = _json(z, "masks/1/.zarray")["shape"]
    _require(len(set(ids)) == n)
    return ids, transform, (h, w)


def _cells(z, n, scale):
    ids, transform, (h, w) = _cell_index(z, n, scale)
    _require(all(type(i) is int and 0 < i <= 12000 for i in (h, w)) and h * w <= MAX_PIXELS)
    mask = _array(z, "masks/1", (h, w), "<u4", "C")
    _require(mask.max() == n)
    return ids, mask, transform


def _points(z, mask, transform):
    attrs = _json(z, ".zattrs", 4 << 20)
    keys = sorted(
        {
            name.split("/")[2]
            for name in z.namelist()
            if name.startswith("grids/0/") and name.count("/") >= 3
        }
    )
    _require(
        attrs["major_version"] == 5
        and attrs["spatial_units"] == "micron"
        and attrs["coordinate_space"] == "refined-final_global_micron"
        and 0 < attrs["number_rnas"] <= MAX_POINTS
        and 0 < len(keys) <= 128
        and len(set(keys)) == len(keys)
    )
    genes = attrs["gene_names"]
    _require(0 < len(genes) <= 32_768 and len(set(genes)) == len(genes))
    records = []
    for key in keys:
        _require(re.fullmatch(r"[0-9]+,[0-9]+", key))
        root = f"grids/0/{key}/"
        n = _json(z, root + "location/.zarray")["shape"][0]
        _require(type(n) is int and 0 < n <= MAX_POINTS - len(records))
        xy = _array(z, root + "location", (n, 3), "<f4")
        qv = _array(z, root + "quality_score", (n, 1), "<f4")[:, 0]
        gi = _array(z, root + "gene_identity", (n, 1), "<u2")[:, 0]
        uid = _array(z, root + "uuid", (n, 2), "<u4")
        _require(
            np.all(_array(z, root + "valid", (n, 1), "|u1") == 1)
            and np.all(_array(z, root + "status", (n, 1), "|u1") == 0)
            and np.isfinite(xy).all()
            and np.all((qv >= 0) & (qv <= 100))
            and gi.max() < len(genes)
        )
        # In pixel-edge coordinates each point belongs to its containing
        # pixel. Keep fractional micron XYZ for display. Never round to nearest.
        px, py = (xy[:, :2].astype("f8") * transform[0, 0]).T
        _require(np.all((px >= 0) & (px < mask.shape[1]) & (py >= 0) & (py < mask.shape[0])))
        indices = mask[py.astype(int), px.astype(int)].astype("i4") - 1
        for i in range(n):
            ident = int(uid[i, 0]) + (int(uid[i, 1]) << 32)
            records.append([str(ident), int(gi[i]), int(indices[i]), *xy[i].tolist(), float(qv[i])])
    _require(len(records) == attrs["number_rnas"] and len({p[0] for p in records}) == len(records))
    return genes, records


def _matrix(stream, ids, genes, records):
    n, m = len(ids), len(genes)
    with h5py.File(stream, "r", rdcc_nbytes=h5.CHUNK_CACHE_BYTES) as data:
        h5.audit(data, set())
        mat = data["matrix"]

        def labels(g, k, count):
            return h5.labels(g, k, count, check=lambda: None)

        var = mat["features"]
        features = labels(var, "id", m)
        types = labels(var, "feature_type", m)
        _require(
            sum(len(s.encode()) for group in [features, genes, types] for s in group) <= 5 << 20
        )
        _require(
            len(set(features)) == m
            and labels(var, "name", m) == genes
            and labels(mat, "barcodes", n) == ids
            and tuple(h5.vector(mat, "shape", 2, "iu", 8)[:]) == (m, n),
            "Cell or feature IDs disagree between the masks, transcripts and count matrix.",
        )
        ptr = h5.vector(mat, "indptr", n + 1, "iu", 8)[:]
        _require(ptr[0] == 0 and np.all(ptr[1:] >= ptr[:-1]) and ptr[-1] <= MAX_POINTS)
        size = int(ptr[-1])
        idx = h5.vector(mat, "indices", size, "iu", 8)[:]
        values = h5.vector(mat, "data", size, "iu", 8)[:]
        _require(np.all((idx >= 0) & (idx < m)) and np.all((values > 0) & (values <= MAX_POINTS)))
        vendor = csc_matrix((values.astype("i8"), idx.astype("i4"), ptr.astype("i4")), shape=(m, n))
        vendor.sort_indices()
        _require(vendor.has_canonical_format)
    counted = [(gi, ci) for _, gi, ci, *_, q in records if ci >= 0 and q >= 20]
    predicted = csc_matrix(
        (np.ones(len(counted), dtype="i8"), ([g for g, c in counted], [c for g, c in counted])),
        shape=vendor.shape,
    )
    _require(
        (predicted != vendor).nnz == 0,
        "The Q20 assignments from the cell mask do not reproduce the supplied matrix.",
    )
    counts = vendor.tocsr()
    return [
        dict(
            id=features[i],
            label=genes[i],
            kind=types[i],
            counts=[
                [int(counts.indices[j]), int(counts.data[j])]
                for j in range(counts.indptr[i], counts.indptr[i + 1])
            ],
        )
        for i in range(m)
    ]


def _focus_plane(desc, shape, scale):
    _require("<!" not in desc)
    root = ET.fromstring(desc)
    (image,) = root.findall("{*}Image")
    (pixels,) = image.findall("{*}Pixels")
    first = pixels.findall("{*}Channel")[0]
    (mapping,) = [v for v in pixels.findall("{*}TiffData") if v.get("FirstC", "0") == "0"]
    (file,) = mapping.findall("{*}UUID")
    _require(
        root.get("UUID")
        and root.get("UUID") == file.text
        and file.get("FileName") == "morphology_focus_0000.ome.tif"
        and all(mapping.get(k, "0") == "0" for k in ("IFD", "FirstT", "FirstZ"))
        and mapping.get("PlaneCount") == "1"
        and first.get("Name") == "DAPI"
        and first.get("SamplesPerPixel") == "1"
        and all(
            int(pixels.get("Size" + k)) == size
            and float(pixels.get("PhysicalSize" + k)) == scale
            and pixels.get("PhysicalSize" + k + "Unit") == "µm"
            for k, size in zip("YX", shape, strict=True)
        ),
        "Cannot verify the DAPI focus plane and cell mask calibration.",
    )


def _portraits(stream, mask, ids, scale):
    # Read only the first focus plane, with OME companion loading disabled.
    with tifffile.TiffFile(stream, is_ome=False) as tif:
        page = tif.pages[0]
        _require(
            page.shape == mask.shape
            and page.dtype == np.dtype("uint16")
            and page.is_tiled
            and page.tilewidth <= 1024
            and page.tilelength <= 1024
            and len(page.dataoffsets) <= 1024
            and len(page.description) <= 128 * 1024
        )
        _require(page.tags.valueof("Orientation", default=1) == 1)
        _focus_plane(page.description, mask.shape, scale)
        image = page.asarray(maxworkers=1)
    cells = []
    encoded_bytes = 0
    h, w = mask.shape
    for i, box in enumerate(find_objects(mask)):
        _require(box is not None)
        sy, sx = box
        x = max(0, (sx.start + sx.stop - CROP) // 2)
        y = max(0, (sy.start + sy.stop - CROP) // 2)
        part = mask[y : y + CROP, x : x + CROP] == i + 1
        plane = image[y : y + CROP, x : x + CROP].astype("f4")
        gray = np.clip(plane * (220 / max(1, float(np.percentile(plane, 99.8)))), 0, 255).astype(
            "u1"
        )
        rgb = np.repeat(gray[:, :, None], 3, axis=2)
        rgb[part & ~binary_erosion(part)] = [83, 201, 188]
        png = io.BytesIO()
        Image.fromarray(rgb).save(png, "PNG", compress_level=1)
        encoded_bytes += png.tell()
        _require(encoded_bytes <= 16 << 20)
        cells.append(
            dict(
                id=ids[i],
                x=x,
                y=y,
                width=part.shape[1],
                height=part.shape[0],
                edge=sx.start == 0 or sy.start == 0 or sx.stop == w or sy.stop == h,
                clipped=sx.start < x or sy.start < y or sx.stop > x + CROP or sy.stop > y + CROP,
                png=base64.b64encode(png.getvalue()).decode("ascii"),
            )
        )
    return cells


def read(path):
    try:
        path = Path(path)
        with ExitStack() as stack:
            stream, sig = open_input(stack, path, MAX_ARCHIVE)
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
            bundle = stack.enter_context(_archive(stream))
            exp = _json(bundle, "experiment.xenium", 65536)
            version = exp["analysis_sw_version"]
            scale, n = exp["pixel_size"], exp["num_cells"]
            _require(
                re.fullmatch(r"xenium-3\.0\.\d+\.\d+", version)
                and type(n) is int
                and 0 < n <= MAX_CELLS
                and type(scale) is float
                and 0.01 <= scale <= 10,
                "Use a small Xenium 3.0 output ZIP with up to 256 cells.",
            )
            with _archive(io.BytesIO(_member(bundle, "cells.zarr.zip", 32 << 20))) as cells:
                ids, mask, transform = _cells(cells, n, scale)
            with _archive(
                io.BytesIO(_member(bundle, "transcripts.zarr.zip", 32 << 20)), transcripts=True
            ) as points:
                genes, records = _points(points, mask, transform)
            features = _matrix(
                io.BytesIO(_member(bundle, "cell_feature_matrix.h5", 16 << 20)), ids, genes, records
            )
            name = "morphology_focus/morphology_focus_0000.ome.tif"
            _require(exp["images"]["morphology_focus_filepath"] == name)
            views = _portraits(io.BytesIO(_member(bundle, name, 32 << 20)), mask, ids, scale)
            _require(signature(path, MAX_ARCHIVE) == sig, "The Xenium bundle changed. Reopen it.")
            return dict(
                sha256=digest,
                version=version,
                pixel_size=scale,
                pixels_per_um=float(transform[0, 0]),
                cells=views,
                features=features,
                molecules=records,
            )
    except BundleError:
        raise
    except Exception:
        raise BundleError(
            "Choose a complete local XOA 3.0 ZIP up to 128 MiB with the original "
            "matrix, masks, transcript grids and DAPI focus image."
        ) from None
