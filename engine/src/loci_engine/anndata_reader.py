"""Read one sparse AnnData marker at a time, without assigning units to X or raw."""

import hashlib
from contextlib import ExitStack
from pathlib import Path

import h5py
import numpy as np
from scipy.sparse import csr_matrix

from . import cytassist_matrix as h5
from .quantitative import exact_keys
from .research_cytassist import open_input, signature

MAX_BYTES = 512 << 20
MAX_OBS = 12_000
MAX_VAR = 32_768
MAX_ENTRIES = 32_000_000
MAX_TEXT = 128
MAX_INTEGER = 2**53 - 1


class AnnDataError(ValueError):
    """Only fixed, path-free explanations cross the desktop boundary."""


def _check(ok, message="Unsupported AnnData encoding or dimensions. Check the H5AD format."):
    if not ok:
        raise AnnDataError(message)


def _text(item, length=None):
    # Convert variable strings in HDF5, with an extra byte to detect truncation.
    # Never let h5py materialize arbitrary variable-length Python objects.
    _check(h5py.check_string_dtype(item.dtype) is not None)
    dtype = h5py.h5t.C_S1.copy()
    dtype.set_size(MAX_TEXT + 2)
    dtype.set_cset(item.get_type().get_cset())
    out = np.zeros(() if length is None else length, dtype=f"S{MAX_TEXT + 2}")
    if length is None:
        _check(item.shape == ())
        item.read(out, mtype=dtype)
    else:
        item.read(h5py.h5s.ALL, h5py.h5s.ALL, out, mtype=dtype)
    values = [v.decode("utf-8") for v in out.flat]
    _check(
        all(0 < len(s.encode()) <= MAX_TEXT and s.strip() and s.isprintable() for s in values),
        "AnnData labels must be nonempty printable text of at most 128 bytes.",
    )
    return values


def _attr(obj, name):
    return _text(obj.attrs.get_id(name))[0]


def _encoding(obj, version):
    _check(_attr(obj, "encoding-version") == version)
    return _attr(obj, "encoding-type")


def _column(group, key, size):
    _check(key in group and "/" not in key and key != ".")
    obj = group[key]
    kind = _encoding(obj, "0.2.0")
    if kind == "categorical":
        categories = obj["categories"]
        _check(isinstance(categories, h5py.Dataset) and 0 < len(categories) <= MAX_VAR)
        labels = _column(obj, "categories", len(categories))
        codes = h5.vector(obj, "codes", size, "iu", 8)[:]
        _check(
            np.all(codes >= 0) and np.all(codes < len(labels)),
            "An AnnData identity column has missing or invalid categories.",
        )
        return [labels[c] for c in codes]
    _check(kind == "string-array", "AnnData identifiers must be strings or string categories.")
    ds = h5.vector(group, key, size, "SO", MAX_TEXT + 2)
    return _text(ds.id, size)


def _index(group, limit):
    _check(_encoding(group, "0.2.0") == "dataframe")
    key = _attr(group, "_index")
    _check("/" not in key and key != ".")
    item = group[key]
    size = len(item["codes"] if isinstance(item, h5py.Group) else item)
    _check(0 < size <= limit, "Choose a subset with 1–12,000 observations and 1–32,768 features.")
    return _column(group, key, size)


def _optional(group, keys, default):
    return next((_column(group, k, len(default)) for k in keys if k in group), default)


def _features(group):
    labels = _index(group, MAX_VAR)
    ids = _optional(group, ("gene_ids", "feature_id", "gene_id"), labels)
    symbols = _optional(group, ("gene_symbols", "gene_symbol", "gene_name", "symbol"), labels)
    _check(
        len(set(ids)) == len(ids),
        "Feature IDs must be unique. Supply unique gene_ids for duplicate names.",
    )
    return [dict(id=key, label=label) for key, label in zip(ids, symbols, strict=True)]


def _observations(group):
    ids = _index(group, MAX_OBS)
    _check(
        len(set(ids)) == len(ids),
        "Observation IDs must be unique. Keep reused spot barcodes in obs.barcode.",
    )
    empty = [None] * len(ids)
    samples = _optional(group, ("sample_id", "sample"), empty)
    libraries = _optional(group, ("library_id",), empty)
    sections = _optional(group, ("section_id",), empty)
    barcodes = _optional(group, ("barcode",), ids)
    return [
        dict(id=i, sample=s, library=lib, section=section, barcode=b)
        for i, s, lib, section, b in zip(ids, samples, libraries, sections, barcodes, strict=True)
    ]


def _embedding(dataset, n):
    _check(isinstance(dataset, h5py.Dataset) and _encoding(dataset, "0.2.0") == "array")
    _check(
        dataset.ndim == 2
        and dataset.shape[0] == n
        and 2 <= dataset.shape[1] <= 256
        and dataset.dtype.kind in "fiu"
        and dataset.dtype.itemsize <= 8
    )
    if dataset.chunks:
        _check(dataset.id.get_num_chunks() <= h5.MAX_VECTOR_CHUNKS)
        for i in range(dataset.id.get_num_chunks()):
            _check(dataset.id.get_chunk_info(i).size <= 2 * h5.CHUNK_BYTES)
    xy = dataset[:, :2]
    _check(
        np.all(np.isfinite(xy)) and np.max(np.abs(xy.astype("f8"))) <= MAX_INTEGER,
        "Embedding coordinates must be finite and within range.",
    )
    return xy.tolist()


def _sparse(group, n, m):
    kind = _encoding(group, "0.1.0")
    _check(kind in ("csr_matrix", "csc_matrix"))
    shape = group.attrs.get_id("shape")
    _check(shape.shape == (2,) and shape.dtype.kind in "iu" and shape.dtype.itemsize <= 8)
    _check(
        tuple(group.attrs["shape"]) == (n, m),
        "The sparse matrix must have observations in rows and features in columns.",
    )
    rows, cols = (n, m) if kind == "csr_matrix" else (m, n)
    ptr = h5.vector(group, "indptr", rows + 1, "iu", 8)[:]
    _check(
        ptr[0] == 0 and np.all(ptr <= MAX_ENTRIES) and np.all(ptr[1:] >= ptr[:-1]),
        "Invalid sparse pointers or more than 32 million entries.",
    )
    ptr = ptr.astype("i8")
    _check(np.all(np.diff(ptr) <= cols), "Invalid sparse row length.")
    size = int(ptr[-1])
    return (
        kind,
        ptr,
        h5.vector(group, "indices", size, "iu", 8),
        h5.vector(group, "data", size, "fiu", 8),
    )


def _marker(group, n, m, column):
    kind, ptr, indices, data = _sparse(group, n, m)
    csr = kind == "csr_matrix"
    cols = m if csr else n
    output = np.zeros(n, dtype=data.dtype)
    # Treat CSC as CSR of the transpose. Never construct a dense obs × var matrix.
    lo = 0
    stop = n if csr else m
    while lo < stop:
        hi = min(stop, int(np.searchsorted(ptr, ptr[lo] + h5.STRIPE_ENTRIES, side="right")) - 1)
        part = slice(ptr[lo], ptr[hi])
        idx, val = indices[part], data[part]
        _check(np.all(idx >= 0) and np.all(idx < cols), "Sparse AnnData index outside the matrix.")
        _check(
            np.all(np.isfinite(val)) and np.all(val >= -MAX_INTEGER) and np.all(val <= MAX_INTEGER),
            "AnnData values must be finite and within the exact display range.",
        )
        stripe = csr_matrix(
            (val, idx.astype("i4"), (ptr[lo : hi + 1] - ptr[lo]).astype("i4")),
            shape=(hi - lo, cols),
        )
        stripe.sort_indices()
        _check(stripe.has_canonical_format, "A sparse matrix entry occurs more than once.")
        if csr:
            selected = np.flatnonzero(stripe.indices == column)
            output[lo + np.searchsorted(stripe.indptr, selected, side="right") - 1] = stripe.data[
                selected
            ]
        elif lo <= column < hi:
            start, end = stripe.indptr[column - lo : column - lo + 2]
            output[stripe.indices[start:end]] = stripe.data[start:end]
        lo = hi
    return output.tolist()


def _read(file, sha, req):
    h5.audit(file, set())
    _check(_encoding(file, "0.1.0") == "anndata")
    obs = _observations(file["obs"])
    features = _features(file["var"])
    raw = []
    n = len(obs)
    matrices = {}
    if "X" in file:
        matrices["X"] = file["X"]
    if "layers" in file:
        _check(_encoding(file["layers"], "0.1.0") == "dict")
        for key, value in file["layers"].items():
            _check(key.isprintable() and 0 < len(key.encode()) <= MAX_TEXT)
            matrices["layers/" + key] = value
    if "raw" in file and isinstance(file["raw"], h5py.Group):
        _check(_encoding(file["raw"], "0.1.0") == "raw")
        matrices["raw/X"] = file["raw/X"]
        if isinstance(matrices["raw/X"], h5py.Group):
            raw = _features(file["raw/var"])
    sparse = {k: v for k, v in matrices.items() if isinstance(v, h5py.Group)}
    _check(
        0 < len(sparse) <= 16,
        "Choose a file with 1–16 sparse CSR or CSC matrices in X, layers or raw/X.",
    )
    if req is not None:
        matrix = req["matrix"]
        _check(isinstance(matrix, str) and matrix in sparse, "Choose a listed sparse matrix.")
        axis = raw if matrix == "raw/X" else features
        column = next((i for i, f in enumerate(axis) if f["id"] == req["feature"]), None)
        _check(column is not None, "This feature ID is absent from the selected matrix.")
        return dict(
            sha256=sha,
            matrix=matrix,
            feature=req["feature"],
            values=_marker(sparse[matrix], n, len(axis), column),
        )
    for key, group in sparse.items():
        _sparse(group, n, len(raw if key == "raw/X" else features))
    embeddings = {}
    if "obsm" in file:
        _check(_encoding(file["obsm"], "0.1.0") == "dict")
        for name in ("X_umap", "X_pca", "X_tsne", "X_diffmap"):
            if name in file["obsm"]:
                embeddings[name] = _embedding(file["obsm"][name], n)
    # Worker JSON escapes non-ASCII. Even four embeddings and all keys must
    # fit comfortably inside the native 64 MiB line limit.
    text_bytes = sum(
        len(s.encode())
        for row in (obs, features, raw)
        for entry in row
        for s in entry.values()
        if s is not None
    )
    _check(text_bytes <= 10 << 20, "AnnData labels exceed the display budget. Open a subset.")
    return dict(
        sha256=sha,
        observations=obs,
        features=features,
        raw_features=raw,
        matrices=list(sparse),
        embeddings=embeddings,
    )


def read(params, *, marker):
    exact_keys(params, {"path", "matrix", "feature", "sha256"} if marker else {"path"}, "AnnData")
    try:
        path = Path(params["path"])
        _check(path.suffix.lower() == ".h5ad", "Choose an AnnData .h5ad file.")
        with ExitStack() as stack:
            stream, sig = open_input(stack, path, MAX_BYTES)
            sha = hashlib.file_digest(stream, "sha256").hexdigest()
            if marker:
                _check(
                    sha == params["sha256"],
                    "The AnnData file changed. Reopen it before reading another feature.",
                )
            stream.seek(0)
            with h5py.File(stream, "r", rdcc_nbytes=h5.CHUNK_CACHE_BYTES) as file:
                result = _read(file, sha, params if marker else None)
            _check(signature(path, MAX_BYTES) == sig, "The AnnData file changed. Reopen it.")
            return result
    except AnnDataError:
        raise
    except (
        KeyError,
        IndexError,
        TypeError,
        AttributeError,
        ValueError,
        OSError,
        RuntimeError,
        OverflowError,
    ):
        raise AnnDataError(
            "Cannot read AnnData. Choose a local, self-contained sparse H5AD up to 512 MiB."
        ) from None
