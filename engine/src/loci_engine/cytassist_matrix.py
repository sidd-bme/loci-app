"""Bounded 10x feature-barcode CSC validation and feature-selective sparse indexing."""

import hashlib
import math

import h5py
import numpy as np
from scipy.sparse import csc_matrix

MAX_FEATURES = 32768
MAX_SPOTS = 6000
MAX_ENTRIES = 32_000_000
GROUP = 128
STRIPE_ENTRIES = 512_000


def audit(group, seen):
    """Reject linked, virtual, external and plugin-filtered data before reading arrays."""
    if len(group) > 64 or len(seen) > 128:
        raise ValueError("Unsupported HDF5 hierarchy")
    for key in group:
        if not isinstance(group.get(key, getlink=True), h5py.HardLink):
            raise ValueError("Only local HDF5 hard links are supported")
        obj = group[key]
        address = h5py.h5o.get_info(obj.id).addr
        if address in seen or len(seen) >= 128:
            raise ValueError("Repeated or cyclic HDF5 objects are unsupported")
        seen.add(address)
        if isinstance(obj, h5py.Group):
            audit(obj, seen)
        elif isinstance(obj, h5py.Dataset):
            props = obj.id.get_create_plist()
            if (
                obj.external
                or obj.is_virtual
                or any(props.get_filter(i)[0] not in (1, 2, 3) for i in range(props.get_nfilters()))
            ):
                raise ValueError("Unsupported external, virtual or filtered HDF5 data")
            if obj.chunks and math.prod(obj.chunks) * obj.dtype.itemsize > 2**20:
                raise ValueError("HDF5 chunk exceeds the working memory budget")
        else:
            raise ValueError("Unsupported HDF5 object")


def vector(group, name, length, kinds, max_itemsize):
    ds = group[name]
    if (
        not isinstance(ds, h5py.Dataset)
        or ds.shape != (length,)
        or ds.dtype.kind not in kinds
        or not 1 <= ds.dtype.itemsize <= max_itemsize
    ):
        raise ValueError(f"Unsupported matrix {name} vector or orientation")
    return ds


def labels(group, name, length, max_width=128):
    values = vector(group, name, length, "S", max_width)[:]
    result = [value.decode("utf-8") for value in values]
    if any(not text.strip() or not text.isprintable() for text in result):
        raise ValueError(f"Invalid {name} label")
    return result


def build(stream, version, library, positions, save, check):
    with h5py.File(stream, "r", rdcc_nbytes=256 * 1024) as file:
        audit(file, set())
        for name, allowed in (
            ("software_version", {version, "spaceranger-" + version}),
            ("filetype", {"matrix"}),
            ("chemistry_description", {"Visium V4 Slide"}),
        ):
            if name not in file.attrs:
                raise ValueError("Missing Space Ranger matrix profile attribute")
            aid = file.attrs.get_id(name)
            if aid.shape != () or h5py.check_string_dtype(aid.dtype) is None:
                raise ValueError("Unsupported HDF5 profile attribute")
            # Real v2 files use variable-length attributes. Ask HDF5 to convert
            # into a bounded fixed string rather than materializing a Python vlen.
            text_type = h5py.h5t.C_S1.copy()
            text_type.set_size(256)
            text_type.set_cset(aid.get_type().get_cset())
            raw = np.zeros((), dtype="S256")
            aid.read(raw, mtype=text_type)
            if raw.item().decode() not in allowed:
                raise ValueError("HDF5 profile or Space Ranger version conflicts with selection")
        libraries = file.attrs.get_id("library_ids")
        if (
            libraries.shape != (1,)
            or libraries.dtype.kind != "S"
            or libraries.dtype.itemsize > 128
            or file.attrs["library_ids"][0].decode() != library
        ):
            raise ValueError("Selected library ID must match the single embedded matrix library")
        version_attr = file.attrs.get_id("version")
        if (
            version_attr.shape != ()
            or version_attr.dtype.kind not in "iu"
            or int(file.attrs["version"]) != 2
        ):
            raise ValueError("Unsupported 10x HDF5 matrix format version")
        m = file["matrix"]
        nf, ns = map(int, vector(m, "shape", 2, "iu", 8)[:])
        if not 0 < nf <= MAX_FEATURES or not 0 < ns <= MAX_SPOTS:
            raise ValueError("Matrix dimensions exceed the supported CytAssist profile")
        ids = labels(m["features"], "id", nf)
        symbols = labels(m["features"], "name", nf)
        if set(labels(m["features"], "feature_type", nf)) != {"Gene Expression"}:
            raise ValueError("Only Gene Expression matrices are supported")
        barcodes = labels(m, "barcodes", ns, 64)
        if len(set(ids)) != nf or len(set(barcodes)) != ns:
            raise ValueError("Duplicate feature ID or matrix barcode")
        if set(barcodes) != {b for b, p in positions.items() if p[0]}:
            raise ValueError("Filtered matrix barcodes must equal all in-tissue barcodes")
        ptr = vector(m, "indptr", ns + 1, "iu", 8)[:].astype(np.int64)
        nnz = int(ptr[-1])
        if (
            not 0 <= nnz <= MAX_ENTRIES
            or ptr[0]
            or np.any(np.diff(ptr) < 0)
            or np.any(ptr < 0)
            or np.any(ptr > nnz)
            or np.any(np.diff(ptr) > nf)
        ):
            raise ValueError("Invalid CSC pointers or matrix exceeds the sparse index budget")
        data = vector(m, "data", nnz, "iu", 8)
        indices = vector(m, "indices", nnz, "iu", 8)
        # Transpose small CSC stripes only. Each fetched block contains at most
        # 512k entries; no dense feature-by-spot array is allocated.
        hashes = []
        start = 0
        while start < ns:
            check()
            end = min(ns, int(np.searchsorted(ptr, ptr[start] + STRIPE_ENTRIES, side="right")) - 1)
            sl = slice(ptr[start], ptr[end])
            values, rows = data[sl], indices[sl]
            if (
                np.any(values < 0)
                or np.any(values > 2**32 - 1)
                or np.any(rows < 0)
                or np.any(rows >= nf)
            ):
                raise ValueError("Invalid UMI count or feature index")
            stripe = csc_matrix(
                (values.astype("<u4"), rows.astype("i4"), ptr[start : end + 1] - ptr[start]),
                shape=(nf, end - start),
            )
            stripe.sort_indices()
            if not stripe.has_canonical_format:
                raise ValueError("Duplicate sparse feature/observation entry")
            csr = stripe.tocsr()
            stripe_hashes = []
            for first in range(0, nf, GROUP):
                p = csr.indptr[first : first + GROUP + 1]
                part = slice(p[0], p[-1])
                blob = (p - p[0]).astype("<u4").tobytes()
                blob += (csr.indices[part] + start).astype("<u4").tobytes()
                blob += csr.data[part].astype("<u4").tobytes()
                save(len(hashes), first // GROUP, blob)
                stripe_hashes.append(hashlib.sha256(blob).hexdigest())
            hashes.append(stripe_hashes)
            start = end
        return list(zip(ids, symbols, strict=True)), barcodes, hashes
