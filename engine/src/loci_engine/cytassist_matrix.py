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
CHUNK_BYTES = 1 << 20
CHUNK_CACHE_BYTES = 256 << 10
METADATA_CACHE_BYTES = 8 << 20
MAX_VECTOR_CHUNKS = 8192
# Two raw vectors (up to uint64), CSC and CSR (uint32 + int32),
# one serialized feature group, pointers, masks and conversion scratch.
STRIPE_BUFFER_BYTES = 32 << 20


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
            if obj.chunks and math.prod(obj.chunks) * obj.dtype.itemsize > CHUNK_BYTES:
                raise ValueError("HDF5 chunk exceeds the working memory budget")
        else:
            raise ValueError("Unsupported HDF5 object")


def vector(group, name, length, kinds, max_itemsize, *, check=lambda: None):
    ds = group[name]
    if (
        not isinstance(ds, h5py.Dataset)
        or ds.shape != (length,)
        or ds.dtype.kind not in kinds
        or not 1 <= ds.dtype.itemsize <= max_itemsize
    ):
        raise ValueError(f"Unsupported matrix {name} vector or orientation")
    if ds.chunks:
        count = ds.id.get_num_chunks()
        # Also bound the stored size. A raw compressed chunk can otherwise be
        # larger than the declared decoded chunk, including in malformed files.
        if count > MAX_VECTOR_CHUNKS:
            raise ValueError("HDF5 stored chunks exceed the supported working budget")
        for i in range(count):
            if i % 128 == 0:
                check()
            if ds.id.get_chunk_info(i).size > 2 * CHUNK_BYTES:
                raise ValueError("HDF5 stored chunks exceed the supported working budget")
    return ds


def labels(group, name, length, max_width=128, *, check):
    values = vector(group, name, length, "S", max_width, check=check)[:]
    result = [value.decode("utf-8") for value in values]
    if any(not text.strip() or not text.isprintable() for text in result):
        raise ValueError(f"Invalid {name} label")
    return result


def _stripe(data, indices, ptr, start, end, nf, stripe_id, save, check, totals):
    sl = slice(ptr[start], ptr[end])
    entries = int(sl.stop - sl.start)
    if end <= start or entries > STRIPE_ENTRIES:
        raise ValueError("CSC stripe exceeds the supported entry budget")
    # Reserve raw values/indices, normalized CSC + CSR, sort/cast scratch,
    # and output bytes with one SQLite bind copy. The full-size pessimistic
    # passes do not actually overlap in the pipeline below.
    if 56 * entries + 16 * (nf + end - start + 2) > STRIPE_BUFFER_BYTES:
        raise ValueError("CSC stripe exceeds the working buffer budget")
    values, rows = data[sl], indices[sl]
    if np.any(values < 0) or np.any(values > 2**32 - 1) or np.any(rows < 0) or np.any(rows >= nf):
        raise ValueError("Invalid UMI count or feature index")
    stripe = csc_matrix(
        (values.astype("<u4"), rows.astype("i4"), (ptr[start : end + 1] - ptr[start]).astype("i4")),
        shape=(nf, end - start),
    )
    del values, rows
    stripe.sort_indices()
    if not stripe.has_canonical_format:
        raise ValueError("Duplicate sparse feature/observation entry")
    # All rows are verified Gene Expression features. Sum original integer columns
    # explicitly so empty columns and uint32 counts near the maximum stay exact.
    for column in range(end - start):
        lo, hi = stripe.indptr[column : column + 2]
        totals[start + column] = stripe.data[lo:hi].sum(dtype=np.uint64)
    csr = stripe.tocsr()
    del stripe
    stripe_hashes = []
    for first in range(0, nf, GROUP):
        check()
        p = csr.indptr[first : first + GROUP + 1]
        part = slice(p[0], p[-1])
        blob = b"".join(
            (
                (p - p[0]).astype("<u4").tobytes(),
                (csr.indices[part] + start).astype("<u4").tobytes(),
                csr.data[part].astype("<u4").tobytes(),
            )
        )
        save(stripe_id, first // GROUP, blob)
        stripe_hashes.append(hashlib.sha256(blob).hexdigest())
    return stripe_hashes


def build(stream, version, library, positions, save, check):
    with h5py.File(stream, "r", rdcc_nbytes=CHUNK_CACHE_BYTES) as file:
        config = file.id.get_mdc_config()
        config.max_size = METADATA_CACHE_BYTES
        config.set_initial_size = 1
        config.initial_size = 2 << 20
        file.id.set_mdc_config(config)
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
        ptr = vector(m, "indptr", ns + 1, "iu", 8)[:].astype(np.int64)
        nnz = int(ptr[-1])
        lengths = np.diff(ptr)
        if (
            not 0 <= nnz <= MAX_ENTRIES
            or ptr[0]
            or np.any(ptr < 0)
            or np.any(ptr > nnz)
            or np.any(lengths < 0)
            or np.any(lengths > min(nf, STRIPE_ENTRIES))
        ):
            raise ValueError("Invalid CSC pointers or matrix exceeds the sparse index budget")
        data = vector(m, "data", nnz, "iu", 8, check=check)
        indices = vector(m, "indices", nnz, "iu", 8, check=check)
        check()
        ids = labels(m["features"], "id", nf, check=check)
        symbols = labels(m["features"], "name", nf, check=check)
        if set(labels(m["features"], "feature_type", nf, check=check)) != {"Gene Expression"}:
            raise ValueError("Only Gene Expression matrices are supported")
        barcodes = labels(m, "barcodes", ns, 64, check=check)
        if len(set(ids)) != nf or len(set(barcodes)) != ns:
            raise ValueError("Duplicate feature ID or matrix barcode")
        if set(barcodes) != {b for b, p in positions.items() if p[0]}:
            raise ValueError("Filtered matrix barcodes must equal all in-tissue barcodes")
        # Transpose small CSC stripes only. Each fetched block contains at most
        # 512k entries; no dense feature-by-spot array is allocated.
        totals = np.zeros(ns, dtype="<u8")
        hashes = []
        start = 0
        while start < ns:
            check()
            end = min(ns, int(np.searchsorted(ptr, ptr[start] + STRIPE_ENTRIES, side="right")) - 1)
            hashes.append(
                _stripe(data, indices, ptr, start, end, nf, len(hashes), save, check, totals)
            )
            start = end
        return list(zip(ids, symbols, strict=True)), barcodes, hashes, totals.tobytes()
