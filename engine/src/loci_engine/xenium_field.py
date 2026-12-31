"""Local XOA 3.0 section navigation and bounded native field extraction.

Open ZIP members in place. Use only the level-zero assignment raster and
transcript grid. Each portable field carries original section coordinates.
"""

import base64
import hashlib
import io
import math
import re
import xml.etree.ElementTree as ET
from collections import Counter
from contextlib import ExitStack, contextmanager
from pathlib import Path
from zipfile import ZIP_STORED

import h5py
import numpy as np
import tifffile

from . import cytassist_matrix as h5
from .research_cytassist import open_input, signature
from .xenium_reader import (
    CROP,
    MAX_POINTS,
    BundleError,
    _archive,
    _array,
    _cell_index,
    _json,
    _member,
    _require,
)

MAX_SECTION = 32 << 30
MAX_LABELS = 200_000
MAX_TILE_POINTS = 1_300_000
CHANNELS = ("DAPI", "ATP1A1/CD45/E-Cadherin", "18S", "alphaSMA/Vimentin")
FOCUS = "morphology_focus/morphology_focus_{:04d}.ome.tif"


def encode(array):
    # URL-safe alphabet prevents a valid raster looking like an absolute
    # path to the study interchange validator.
    return base64.urlsafe_b64encode(array.tobytes(order="C")).decode("ascii")


@contextmanager
def _zarr(bundle, name, *, transcripts=False):
    entry = bundle.getinfo(name)
    _require(
        entry.orig_filename == name
        and entry.compress_type == ZIP_STORED
        and entry.file_size == entry.compress_size
        and 0 < entry.file_size <= (16 << 30 if transcripts else 256 << 20),
        "Choose the original XOA output ZIP with its stored Zarr archives.",
    )
    with bundle.open(entry) as stream, _archive(stream, large=True, transcripts=transcripts) as z:
        yield z


def _index(z, n, scale):
    ids, transform, shape = _cell_index(z, n, scale)
    _require(all(type(i) is int and CROP <= i <= 150_000 for i in shape))
    names = _json(z, "cell_summary/.zattrs")["column_names"]
    _require(names[:3] == ["cell_centroid_x", "cell_centroid_y", "cell_area"] and len(names) <= 16)
    cells = _array(z, "cell_summary", (n, len(names)), "<f8", "C", box=(0, 0, n, 3))
    factor = float(transform[0, 0])
    cells[:, :2] *= factor
    _require(
        np.isfinite(cells).all()
        and np.all(cells[:, :2] >= 0)
        and np.all(cells[:, :2] < shape[::-1])
    )
    # XOA stores the area in square micrometres using a float32 pixel size.
    area = cells[:, 2] / float(np.float32(scale)) ** 2
    _require(
        np.all((area >= 0.5) & (area <= math.prod(shape)))
        and np.allclose(area, np.rint(area), rtol=0, atol=0.05),
        "The cell areas do not correspond to whole mask pixels.",
    )
    return ids, shape, factor, cells[:, :2], np.rint(area).astype("i8")


def _mask(z, index, box):
    ids, shape, _, _, areas = index
    mask = _array(z, "masks/1", shape, "<u4", "C", box=box)
    labels, counts = np.unique(mask[mask != 0], return_counts=True)
    _require(
        0 < len(labels) <= 255 and labels[-1] <= len(ids), "Choose a field containing 1–255 cells."
    )
    edge = set(np.concatenate((mask[0], mask[-1], mask[:, 0], mask[:, -1])))
    cells = []
    for label, size in zip(labels.tolist(), counts.tolist(), strict=True):
        area = int(areas[label - 1])
        _require(size <= area, "A cell mask exceeds the original cell area.")
        cells.append(
            dict(
                id=ids[label - 1],
                label=label,
                area_px=area,
                complete=label not in edge and size == area,
            )
        )
    # Use an explicit, reversible compact index. 0 remains extracellular.
    local = np.searchsorted(labels, mask) + 1
    local[mask == 0] = 0
    return cells, local.astype("u1")


def _grid(z, box, factor, mask):
    attrs = _json(z, ".zattrs", 4 << 20)
    genes = attrs["gene_names"]
    _require(
        attrs["major_version"] == 5
        and attrs["spatial_units"] == "micron"
        and attrs["coordinate_space"] == "refined-final_global_micron"
        and 0 < len(genes) <= 32768
        and len(set(genes)) == len(genes)
    )
    # Multiple summaries may be present. Use the original level, which must
    # agree with the actual set of tiles and account for every detection.
    index = _json(z, "grids/.zattrs", 8 << 20)
    keys, sizes, step = (index[key][0] for key in ("grid_keys", "grid_number_objects", "grid_size"))
    _require(
        index["grid_key_names"] == ["grid_x_loc", "grid_y_loc"]
        and type(step) in (float, int)
        and 1 <= step <= 1000
        and 0 < len(keys) == len(sizes) <= 4096
        and len(set(keys)) == len(keys)
        and all(type(n) is int and n > 0 for n in sizes)
        and sum(sizes) == attrs["number_rnas"]
        and set(keys)
        == {
            key.split("/")[2]
            for key in z.namelist()
            if key.startswith("grids/0/") and key.count("/") >= 3
        }
    )
    top, left, bottom, right = box
    points = []
    for key, n in zip(keys, sizes, strict=True):
        _require(re.fullmatch(r"[0-9]{1,6},[0-9]{1,6}", key))
        gx, gy = map(int, key.split(","))
        if (
            (gx + 1) * step * factor < left
            or gx * step * factor > right
            or (gy + 1) * step * factor < top
            or gy * step * factor > bottom
        ):
            continue
        _require(n <= MAX_TILE_POINTS, "The transcript tile is too dense to open safely.")
        prefix = f"grids/0/{key}/"

        def tile(name, dtype, columns=1, prefix=prefix, n=n):
            return _array(z, prefix + name, (n, columns), dtype, tiled_points=True)

        xyz = tile("location", "<f4", 3)
        px, py = (xyz[:, :2].astype("f8") * factor).T
        _require(
            np.isfinite(xyz).all()
            and np.all((xyz[:, 0] >= gx * step) & (xyz[:, 0] <= (gx + 1) * step))
            and np.all((xyz[:, 1] >= gy * step) & (xyz[:, 1] <= (gy + 1) * step)),
            "The transcript locations do not match the original grid.",
        )
        take = np.flatnonzero((px >= left) & (px < right) & (py >= top) & (py < bottom))
        if not len(take):
            continue
        _require(
            len(points) + len(take) <= MAX_POINTS,
            "More than 50,000 detections in this field. Choose a less dense area.",
        )
        xyz = xyz[take]
        ci = mask[py[take].astype(int) - top, px[take].astype(int) - left].astype(int) - 1
        q = tile("quality_score", "<f4")[take, 0]
        gi = tile("gene_identity", "<u2")[take, 0]
        uid = tile("uuid", "<u4", 2)[take]
        _require(
            np.all(tile("valid", "|u1")[take] == 1)
            and np.all(tile("status", "|u1")[take] == 0)
            and np.all((q >= 0) & (q <= 100))
            and gi.max() < len(genes)
        )
        points.extend(
            [
                [str(int(a) + (int(b) << 32)), int(g), int(c), *loc.tolist(), float(v)]
                for (a, b), g, c, loc, v in zip(uid, gi, ci, xyz, q, strict=True)
            ]
        )
    _require(
        points and len({p[0] for p in points}) == len(points),
        "This field has no detections or ambiguous molecule IDs.",
    )
    return genes, points


def _features(bundle, ids, genes, cells, records):
    # Read only the selected CSC columns. Validate every measured feature
    # type (including controls), and all implicit zeros, on complete cells.
    buf = _member(bundle, "cell_feature_matrix.h5", 128 << 20)
    n, m = len(ids), len(genes)
    with h5py.File(io.BytesIO(buf), "r", rdcc_nbytes=h5.CHUNK_CACHE_BYTES) as f:
        h5.audit(f, set())
        mat = f["matrix"]

        def labels(k, size):
            return h5.labels(mat, k, size, check=lambda: None)

        features = labels("features/id", m)
        types = labels("features/feature_type", m)
        _require(
            labels("barcodes", n) == ids
            and labels("features/name", m) == genes
            and len(set(features)) == m
            and tuple(h5.vector(mat, "shape", 2, "iu", 8)[:]) == (m, n),
            "The original feature or cell identities do not match the segmentation.",
        )
        ptr = h5.vector(mat, "indptr", n + 1, "iu", 8)[:]
        _require(ptr[0] == 0 and np.all(ptr[1:] >= ptr[:-1]) and ptr[-1] <= 300_000_000)
        idx = h5.vector(mat, "indices", int(ptr[-1]), "iu", 8)
        data = h5.vector(mat, "data", int(ptr[-1]), "iu", 8)
        actual = [Counter() for cell in cells]
        for _, g, c, *_, q in records:
            if c >= 0 and q >= 20:
                actual[c][g] += 1
        for cell, counts in zip(cells, actual, strict=True):
            if not cell["complete"]:
                continue
            i = cell["label"] - 1
            a, b = map(int, ptr[i : i + 2])
            _require(b - a <= m)
            keys = idx[a:b].tolist()
            values = data[a:b].tolist()
            _require(len(set(keys)) == len(keys) and all(v > 0 for v in values))
            _require(
                dict(zip(keys, values, strict=True)) == dict(counts),
                "The Q20 counts disagree with the original matrix for a complete cell.",
            )
            cell["counts"] = sorted([k, v] for k, v in counts.items())
    return [dict(id=i, label=g, kind=t) for i, g, t in zip(features, genes, types, strict=True)]


def _plane(bundle, channel, shape, scale, box):
    name = FOCUS.format(channel)
    info = bundle.getinfo(name)
    _require(
        info.orig_filename == name
        and 0 < info.file_size <= 2 << 30
        and info.compress_type in (0, 8)
    )
    # The focus image is a tiled BigTIFF. Do not resolve any file paths
    # in its OME metadata. Decode only intersecting level-zero tiles.
    with (
        bundle.open(info) as stream,
        tifffile.TiffFile(stream, size=info.file_size, is_ome=False) as tif,
    ):
        page = tif.pages[0]
        _require(
            page.shape == shape
            and page.dtype == np.dtype("uint16")
            and page.is_tiled
            and 0 < page.tilewidth <= 1024
            and 0 < page.tilelength <= 1024
            and page.samplesperpixel == 1
            and page.photometric == 1
            and page.compression in (1, 34712)
            and page.tags.valueof("Orientation", default=1) == 1
            and len(page.dataoffsets) <= 16384
            and 0 < len(page.description) <= 128 * 1024
            and "<!" not in page.description
        )
        root = ET.fromstring(page.description)
        (image,) = root.findall("{*}Image")
        (pixels,) = image.findall("{*}Pixels")
        stain = pixels.findall("{*}Channel")[channel]
        (item,) = [t for t in pixels.findall("{*}TiffData") if int(t.get("FirstC", "0")) == channel]
        (ref,) = item.findall("{*}UUID")
        _require(
            root.get("UUID")
            and root.get("UUID") == ref.text
            and ref.get("FileName") == name.split("/")[-1]
            and all(item.get(k, "0") == "0" for k in ("IFD", "FirstT", "FirstZ"))
            and item.get("PlaneCount") == "1"
            and stain.get("Name") == CHANNELS[channel]
            and stain.get("SamplesPerPixel") == "1"
            and pixels.get("SizeZ") == pixels.get("SizeT") == "1"
            and pixels.get("Type") == "uint16"
            and int(pixels.get("SizeC")) == len(pixels.findall("{*}Channel")) == len(CHANNELS)
            and all(
                int(pixels.get("Size" + k)) == size
                and float(pixels.get("PhysicalSize" + k)) == scale
                and pixels.get("PhysicalSize" + k + "Unit") == "µm"
                for k, size in zip("YX", shape, strict=True)
            ),
            "The stain, dimensions or calibration of a focus image do not match this field.",
        )
        refs = [e.find("{*}UUID").text for e in pixels.findall("{*}TiffData")]
        _require(len(set(refs)) == len(refs) == len(CHANNELS))
        overview = box is None
        if overview:
            # A tissue navigator only. Never use a reduced plane for edits.
            factor = 1
            while max(page.shape) > 1600:
                factor *= 2
                _require(factor <= 256 and tif.pages[0].pages is not None)
                page = tif.pages[0].pages[factor.bit_length() - 2]
                _require(
                    page.shape == tuple(s // factor for s in shape)
                    and page.dtype == np.dtype("uint16")
                    and page.samplesperpixel == 1
                    and page.is_tiled
                    and page.tags.valueof("Orientation", default=1) == 1
                    and page.photometric == 1
                    and page.compression in (1, 34712)
                    and 0 < page.tilewidth <= 1024
                    and 0 < page.tilelength <= 1024
                )
            shape = page.shape
            box = (0, 0, *shape)
        top, left, bottom, right = box
        result = np.empty((bottom - top, right - left), dtype="<u2")
        a, b = page.tilelength, page.tilewidth
        _require(a >= 64 and b >= 64)
        for y in range(top // a * a, bottom, a):
            for x in range(left // b * b, right, b):
                k = (y // a) * math.ceil(shape[1] / b) + x // b
                off, length = page.dataoffsets[k], page.databytecounts[k]
                _require(0 < length <= 8 << 20 and 0 <= off <= info.file_size - length)
                tif.filehandle.seek(off)
                tile = page.decode(tif.filehandle.read(length), k)[0]
                _require(
                    tile is not None
                    and tile.shape == (1, a, b, 1)
                    and tile.dtype == np.dtype("uint16")
                )
                y0, x0 = max(top, y), max(left, x)
                y1, x1 = min(bottom, y + a), min(right, x + b)
                result[y0 - top : y1 - top, x0 - left : x1 - left] = tile[
                    0, y0 - y : y1 - y, x0 - x : x1 - x, 0
                ]
        if overview:
            hi = max(1.0, float(np.percentile(result, 99.9)))
            display = np.minimum(result.astype("f4") * (235 / hi), 255).astype("u1")
            return refs, dict(width=shape[1], height=shape[0], factor=factor, data=encode(display))
        return refs, encode(result)


def _field(bundle, exp, center):
    n = exp["num_cells"]
    version, scale = exp["analysis_sw_version"], exp["pixel_size"]
    _require(
        type(n) is int
        and 0 < n <= MAX_LABELS
        and re.fullmatch(r"xenium-3\.0\.\d+\.\d+", version)
        and type(scale) is float
        and 0.01 <= scale <= 10
        and exp["images"]["morphology_focus_filepath"] == FOCUS.format(0),
        "Choose a complete XOA 3.0 multi-stain output with up to 200,000 cells.",
    )
    with _zarr(bundle, "cells.zarr.zip") as z:
        index = _index(z, n, scale)
        ids, (h, w), factor, xy, _ = index
        meta = dict(version=version, pixel_size=scale, pixels_per_um=factor, width=w, height=h)
        if center is None:
            _, overview = _plane(bundle, 0, (h, w), scale, None)
            return dict(
                **meta,
                kind="section",
                overview=overview,
                centers=[[i, *p.tolist()] for i, p in zip(ids, xy, strict=True)],
            )
        _require(center in ids, "Choose a cell ID in this section.")
        px, py = xy[ids.index(center)]
        x = max(0, min(w - CROP, int(px) - CROP // 2))
        y = max(0, min(h - CROP, int(py) - CROP // 2))
        box = (y, x, y + CROP, x + CROP)
        cells, mask = _mask(z, index, box)
        _require(
            any(c["id"] == center for c in cells), "The selected cell has no mask in this field."
        )
    with _zarr(bundle, "transcripts.zarr.zip", transcripts=True) as z:
        genes, points = _grid(z, box, factor, mask)
    features = _features(bundle, ids, genes, cells, points)
    stains = {}
    identity = None
    for i, name in enumerate(CHANNELS):
        refs, stains[name] = _plane(bundle, i, (h, w), scale, box)
        _require(
            identity is None or refs == identity,
            "The focus images belong to different acquisitions.",
        )
        identity = refs
    return dict(
        **meta,
        kind="field",
        center=center,
        x=x,
        y=y,
        size=CROP,
        stains=stains,
        mask=encode(mask),
        cells=cells,
        features=features,
        molecules=points,
    )


# One in-process entry avoids hashing the entire acquisition for every
# navigation. Source opening, saving and explicit verification always rehash.
_last_identity = None


def section(path, *, center=None, expected=None, fresh=True):
    global _last_identity
    try:
        path = Path(path)
        with ExitStack() as stack:
            stream, sig = open_input(stack, path, MAX_SECTION)
            if not fresh and expected and _last_identity == (path, sig, expected):
                sha = expected
            else:
                sha = hashlib.file_digest(stream, "sha256").hexdigest()
            _require(
                expected is None or expected == sha,
                "The source changed. Reopen the original section.",
            )
            with _archive(stream, large=True) as z:
                data = _field(z, _json(z, "experiment.xenium", 65536), center)
            _require(
                signature(path, MAX_SECTION) == sig,
                "The section changed while reading the field. Reopen it.",
            )
            _last_identity = (path, sig, sha)
            return dict(**data, sha256=sha)
    except BundleError:
        raise
    except Exception:
        raise BundleError(
            "Choose an original XOA 3.0 output ZIP with cell masks, transcript grids, "
            "H5 counts and focus images."
        ) from None


def inspect(path):
    from .xenium_reader import MAX_ARCHIVE, read

    path = Path(path)
    if path.suffix.lower() == ".json":
        from .xenium_review import read_document

        value, sha = read_document(path)
        return dict(kind="comparison", sha256=sha, document=value)
    if path.suffix.lower() != ".zip":
        raise BundleError("Choose a Xenium ZIP or saved comparison JSON.")
    if signature(path, MAX_SECTION)[2] <= MAX_ARCHIVE:
        return read(path)
    return section(path)
