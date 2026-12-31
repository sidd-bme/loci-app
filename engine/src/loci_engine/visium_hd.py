"""Read one Visium HD gene and the calibrated array image from a Space Ranger feature slice.

The image and all masks already share the 2 µm capture grid. No interpolation,
barcode guessing or registration against a thumbnail enters a measurement.
"""

from __future__ import annotations

import base64
import hashlib
import io
import json
import re
from contextlib import ExitStack
from dataclasses import dataclass
from pathlib import Path

import h5py
import numpy as np
from PIL import Image

from . import cytassist_matrix as h5
from .research_cytassist import open_input, signature

MAX_FILE = 4 << 30
MAX_SIDE = 4096
MAX_REGION = 512
SCALES = (1, 4, 8)
CHANGED = "The Visium HD source changed. Reopen the original feature slice."
UNSUPPORTED = (
    "Choose a Space Ranger 3.0 Visium HD feature slice with a microscope image "
    "and all three tissue masks."
)


class RegionError(ValueError):
    """A fixed, renderer-safe explanation."""


def require(ok, message=UNSUPPORTED):
    if not ok:
        raise RegionError(message)


def integer(v, low, high):
    return type(v) is int and low <= v <= high


def label(s, limit=128):
    return (
        isinstance(s, str)
        and s.isprintable()
        and not s.startswith(("/", "\\"))
        and not re.match(r"^[a-zA-Z]:[/\\]", s)
        and s.strip() == s
        and 0 < len(s.encode()) <= limit
    )


def _unique(pairs):
    obj = dict(pairs)
    require(len(obj) == len(pairs))
    return obj


def decode(raw):
    return json.loads(raw, object_pairs_hook=_unique, parse_constant=lambda _: require(False))


def _attr(obj, key, limit=4096):
    # Cap the destination even for a variable-length HDF5 string.
    attr = obj.attrs.get_id(key)
    require(attr.shape == () and h5py.check_string_dtype(attr.dtype) is not None)
    dtype = h5py.h5t.C_S1.copy()
    dtype.set_size(limit + 2)
    dtype.set_cset(attr.get_type().get_cset())
    out = np.zeros((), dtype=f"S{limit + 2}")
    attr.read(out, mtype=dtype)
    require(len(out.item()) <= limit)
    return out.item().decode()


def _group(parent, key):
    require(isinstance(parent.get(key, getlink=True), h5py.HardLink))
    child = parent[key]
    require(isinstance(child, h5py.Group))
    return child


def _vector(group, name, limit, *, text=False, size=None):
    require(isinstance(group.get(name, getlink=True), h5py.HardLink))
    v = group[name]
    require(isinstance(v, h5py.Dataset) and v.ndim == 1 and 0 <= len(v) <= limit)
    props = v.id.get_create_plist()
    require(
        not v.is_virtual
        and not v.external
        and all(props.get_filter(i)[0] in (1, 2, 3) for i in range(props.get_nfilters()))
    )
    # The publisher uses a single 8 MiB chunk for the 256-byte feature keys.
    require(not v.chunks or v.chunks[0] * v.dtype.itemsize <= (9 << 20 if text else 1 << 20))
    if text:
        require(
            v.dtype.kind == "S"
            and 1 <= v.dtype.itemsize <= 256
            and (size is None or size == len(v))
        )
        require(
            not v.chunks
            or (
                v.id.get_num_chunks() <= 1024
                and all(
                    v.id.get_chunk_info(i).size <= 10 << 20 for i in range(v.id.get_num_chunks())
                )
            )
        )
        return v
    return h5.vector(group, name, len(v) if size is None else size, "iu", 8)


def _catalog(root):
    axis = _group(root, "features")
    ids = _vector(axis, "id", h5.MAX_FEATURES, text=True)
    n = len(ids)
    require(n > 0)
    names = _vector(axis, "name", n, text=True, size=n)
    kinds = _vector(axis, "feature_type", n, text=True, size=n)
    require(np.all(kinds[:] == b"Gene Expression"))
    # A reference feature outside the probe set is not a measured zero.
    panels = _group(axis, "target_sets")
    require(len(panels) == 1)
    name = next(iter(panels))
    require(label(name, 256))
    selected = _vector(panels, name, n)[:]
    require(
        0 < len(selected) <= n
        and selected.min() >= 0
        and selected.max() < n
        and len(np.unique(selected)) == len(selected)
    )
    keys = [s.decode() for s in ids[:]]
    symbols = [s.decode() for s in names[:]]
    require(len(set(keys)) == n)
    catalog = {}
    for i in selected:
        key, symbol = keys[i], symbols[i]
        require(label(key) and label(symbol))
        catalog[key] = (int(i), symbol)
    slices = _group(root, "feature_slices")
    require(0 < len(slices) <= n)
    # Space Ranger uses canonical, zero-based decimal names. A malformed
    # index must never turn the corresponding gene into a measured zero.
    for key in slices:
        require(
            isinstance(key, str)
            and re.fullmatch(r"0|[1-9][0-9]{0,4}", key)
            and int(key) < n
            and isinstance(slices.get(key, getlink=True), h5py.HardLink)
        )
    return name, catalog


def _plane(group, shape, kind, scale, domain):
    meta = decode(_attr(group, "metadata_json"))
    require(
        meta["kind"] == kind
        and meta["domain"] == domain
        and integer(meta["binning_scale"], scale, scale)
    )
    h, w = shape
    x = _vector(group, "col", h * w)
    y = _vector(group, "row", h * w, size=len(x))
    vals = _vector(group, "data", h * w, size=len(x))
    gray = kind == "gray_image_u8"
    mask = kind == "binary_mask"
    require(len(x) > 0 or not (gray or mask))
    flat = np.zeros(h * w, dtype=np.uint8 if gray or mask else np.dtype("<u4"))
    for start in range(0, len(x), 240_000):
        part = slice(start, start + 240_000)
        c, r, v = x[part], y[part], vals[part]
        require(0 <= int(c.min()) <= int(c.max()) < w and 0 <= int(r.min()) <= int(r.max()) < h)
        require(int(v.min()) > 0 and int(v.max()) <= (1 if mask else 255 if gray else 2**32 - 1))
        idx = r.astype(np.int64) * w + c.astype(np.int64)
        require(
            not np.any(flat[idx])
            and (np.all(idx[1:] > idx[:-1]) or len(np.unique(idx)) == len(idx)),
            "A Visium HD square occurs more than once in one layer.",
        )
        flat[idx] = v
    return flat.reshape(h, w)


def aggregate(plane, k):
    """Sum on the original grid origin, including clipped last rows and columns."""
    if k == 1:
        return plane
    h, w = plane.shape
    ys, xs = np.arange(0, h, k), np.arange(0, w, k)
    accumulator = np.uint16 if plane.dtype == np.uint8 else np.uint64
    rows = np.add.reduceat(plane, ys, axis=0, dtype=accumulator)
    result = np.add.reduceat(rows, xs, axis=1, dtype=accumulator)
    require(result.max() <= 2**32 - 1, "A Visium HD bin exceeds the supported count range.")
    return result.astype("<u4")


def source_ok(source):
    require(
        isinstance(source, dict)
        and set(source)
        == {"sha256", "width", "height", "pitch_um", "version", "panel", "to_microscope"}
    )
    require(isinstance(source["sha256"], str) and re.fullmatch("[0-9a-f]{64}", source["sha256"]))
    require(
        isinstance(source["version"], str)
        and re.fullmatch(r"spaceranger-3\.0\.\d+", source["version"])
    )
    require(
        label(source["panel"], 256)
        and type(source["pitch_um"]) in (float, int)
        and source["pitch_um"] == 2
        and all(integer(source[t], 8, MAX_SIDE) for t in ("width", "height"))
    )
    m = source["to_microscope"]
    require(
        isinstance(m, list)
        and len(m) == 3
        and all(
            isinstance(row, list)
            and len(row) == 3
            and all(type(v) in (int, float) and abs(v) < 1e9 for v in row)
            for row in m
        )
    )
    require(abs(np.linalg.det(m)) > 1e-12)
    for x in [0, source["width"]]:
        for y in [0, source["height"]]:
            require(m[2][0] * x + m[2][1] * y + m[2][2] > 1e-8)


def _section(file, sha):
    require(_attr(file, "filetype") == "feature_slice" and _attr(file, "version") == "0.1.0")
    metadata = decode(_attr(file, "metadata_json", 65536))
    w, h = metadata["ncols"], metadata["nrows"]
    panel, catalog = _catalog(file)
    source = dict(
        sha256=sha,
        width=w,
        height=h,
        pitch_um=metadata["spot_pitch"],
        version=_attr(file, "software_version"),
        panel=panel,
        to_microscope=metadata["transform_matrices"]["spot_colrow_to_microscope_colrow"],
    )
    source_ok(source)
    masks = _group(file, "masks")
    tissue = _plane(_group(masks, "filtered"), (h, w), "binary_mask", 1, "filtered_spots")
    for k in SCALES[1:]:
        expected = aggregate(tissue, k) > 0
        level = _group(masks, f"square_{k * 2:03}um")
        observed = _plane(level, expected.shape, "binary_mask", k, "filtered_spots")
        require(
            np.array_equal(observed, expected),
            "The tissue masks disagree across scales. Choose a section with consistent binning.",
        )
    image = _plane(
        _group(_group(file, "images"), "microscope"), (h, w), "gray_image_u8", 1, "all_spots"
    )
    return source, catalog, tissue, image


def encode(arr):
    return base64.urlsafe_b64encode(arr.tobytes()).decode("ascii")


@dataclass
class Section:
    path: Path
    identity: tuple
    source: dict
    catalog: dict
    tissue: np.ndarray
    image: np.ndarray
    key: str | None = None
    counts: np.ndarray | None = None

    def describe(self):
        preview = Image.fromarray(self.image)
        preview.thumbnail((1024, 1024), Image.Resampling.BOX)
        buffer = io.BytesIO()
        preview.save(buffer, format="PNG", compress_level=1)
        markers = [dict(id=k, label=v[1]) for k, v in self.catalog.items()]
        return dict(
            kind="visium",
            source=self.source,
            features=markers,
            overview=base64.b64encode(buffer.getvalue()).decode(),
        )

    def valid(self):
        require(signature(self.path, MAX_FILE) == self.identity, CHANGED)

    def marker(self, key):
        require(
            isinstance(key, str) and key in self.catalog,
            "Select an exact feature from this probe set.",
        )
        self.valid()
        if self.key == key and self.counts is not None:
            return self.counts
        index = str(self.catalog[key][0])
        with ExitStack() as stack:
            stream, sig = open_input(stack, self.path, MAX_FILE)
            require(sig == self.identity, CHANGED)
            with h5py.File(stream, "r", rdcc_nbytes=h5.CHUNK_CACHE_BYTES) as file:
                slices = _group(file, "feature_slices")
                if slices.get(index, getlink=True) is not None:
                    plane = _plane(
                        _group(slices, index), self.tissue.shape, "raw_counts", 1, "all_spots"
                    )
                else:
                    # Space Ranger omits a targeted gene slice with no counts.
                    plane = np.zeros(self.tissue.shape, dtype="<u4")
            self.valid()
        self.key, self.counts = key, plane
        return plane

    def verify(self):
        with ExitStack() as stack:
            stream, identity = open_input(stack, self.path, MAX_FILE)
            require(
                identity == self.identity
                and hashlib.file_digest(stream, "sha256").hexdigest() == self.source["sha256"],
                CHANGED,
            )
            self.valid()


def open_section(path):
    require(path.suffix.lower() == ".h5")
    with ExitStack() as stack:
        stream, sig = open_input(stack, path, MAX_FILE)
        sha = hashlib.file_digest(stream, "sha256").hexdigest()
        stream.seek(0)
        with h5py.File(stream, "r", rdcc_nbytes=h5.CHUNK_CACHE_BYTES) as file:
            source, catalog, tissue, image = _section(file, sha)
        result = Section(path, sig, source, catalog, tissue, image)
        result.valid()
        return result
