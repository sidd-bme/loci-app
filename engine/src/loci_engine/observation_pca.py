"""Two descriptive principal components of complete, identity-aligned raw cell features."""

import platform
from collections import Counter

import numpy as np

from . import experiment_observations as tables
from . import observation_pair as pairing
from .models import ENGINE_VERSION
from .observation_populations import _name, _sha
from .research_groups import _hash
from .research_project import canonical_json, checked_id

KIND = "observation_pca"
SCHEMA = "loci.cell-pca/v1"
PREFIX = "experiment_observations_pca_"
GAP = 1e-8  # Minimum separation in singular value, relative to the largest.
EPS = np.finfo(np.float64).eps
MAX_SAVED = 64
PAGE = 25


def _inputs(inputs):
    if not isinstance(inputs, list) or not 2 <= len(inputs) <= 8:
        raise ValueError("PCA requires 2–8 ordered saved feature tables")
    seen = set()
    for ref in inputs:
        tables._keyset(ref, {"table_id", "report_hash"}, "PCA input")
        identity = checked_id(ref["table_id"])
        if identity != _sha(ref["report_hash"], "report")[:32] or identity in seen:
            raise ValueError("PCA requires distinct, digest-bound feature tables")
        seen.add(identity)
    return inputs


def _matrix(inputs, read):
    """Keep only one decoded table at a time alongside its compact numeric columns."""
    keys, reference, fields, columns, descriptors, accounting = [], {}, [], [], [], []
    used_features = set()
    for ref in _inputs(inputs):
        report = read(ref["table_id"])
        if report["report_hash"] != ref["report_hash"]:
            raise ValueError("PCA input report digest changed")
        bindings, rows = pairing._index(report)
        scopes = {
            identity: {k: b[k] for k in (*pairing.IDENTITY, "scope", "sample_document")}
            for identity, b in bindings.items()
        }
        if not columns:
            reference = scopes
            keys = sorted(rows)
            universe = set(keys)
            fields = sorted(
                ({k: b[k] for k in pairing.IDENTITY} for b in bindings.values()),
                key=lambda b: b["source_id"],
            )
        elif scopes != reference or rows.keys() != universe:
            raise ValueError(
                "PCA requires identical fields, grids, sample assignments, revisions and labels"
            )
        features = [tables.field_feature(report, bindings[f["result_id"]]) for f in fields]
        ids = {f["id"] for f in features}
        if ids & used_features:
            raise ValueError("PCA columns must measure distinct raw features in each field")
        used_features.update(ids)
        descriptors.append(features)
        counts = Counter(row["status"] for row in rows.values())
        accounting.append(
            {
                "null": counts["null"],
                "missing": counts["missing"],
                "zero": sum(row["value"] == 0 for row in rows.values()),
            }
        )
        columns.append(np.array([rows[k]["value"] for k in keys], dtype=np.float64))
        del report, rows, bindings
    raw = np.column_stack(columns)
    mask = np.isfinite(raw).all(axis=1)
    complete = [k for k, keep in zip(keys, mask, strict=True) if keep]
    metadata = {
        "fields": fields,
        "features": descriptors,
        "counts": accounting,
        "total": len(keys),
        "complete": len(complete),
    }
    return raw[mask], complete, metadata


def _pivot(vector):
    sizes = np.abs(vector)
    return int(np.flatnonzero(sizes >= sizes.max() * (1 - 1e-12))[0])


def _fit(raw, scaling):
    if scaling not in ("none", "sample-sd"):
        raise ValueError("Choose centered raw features or sample-SD scaling")
    if len(raw) < 3:
        raise ValueError("Two principal components require at least three complete objects")
    # Shift before centering to retain differences near large common offsets.
    try:
        with np.errstate(over="raise", invalid="raise", divide="raise"):
            origin = raw[0]
            delta = raw - origin
            offset = delta.mean(axis=0)
            centered = delta - offset
            amplitude = np.max(np.abs(centered), axis=0)
            if np.any(amplitude == 0):
                raise ValueError("A selected feature is constant across the complete objects")
            scales = np.ones(raw.shape[1])
            if scaling == "sample-sd":
                scales = amplitude * np.sqrt(
                    np.sum((centered / amplitude) ** 2, axis=0) / (len(raw) - 1)
                )
            design = centered / scales
            _, singular, loadings = np.linalg.svd(design, full_matrices=False)
            relative = singular / singular[0]
            rank = int(np.sum(relative > EPS * max(design.shape)))
            if rank < 2:
                raise ValueError("The centered matrix has numerical rank below two")
            # At least three complete objects ensure a third singular value
            # exists whenever the second direction has a competing third axis.
            if relative[0] - relative[1] <= GAP or (
                len(relative) > 2 and relative[1] - relative[2] <= GAP
            ):
                raise ValueError(
                    "PC directions are ambiguous: adjacent singular values for PC1 or PC2 differ "
                    "by at most 1e-8 of the largest. A tied subspace can rotate."
                )
            axes = loadings[:2].copy()
            for axis in axes:
                if axis[_pivot(axis)] < 0:
                    axis *= -1
            variance = (singular / np.sqrt(len(raw) - 1)) ** 2
            if np.any(variance[:2] == 0):
                raise ValueError("Component variance is below the float64 reporting range")
            fraction = relative**2 / (relative**2).sum()
            scores = design @ axes.T
            model = {
                "origin": origin.tolist(),
                "mean_offset": offset.tolist(),
                "means": (origin + offset).tolist(),
                "scales": scales.tolist(),
                "rank": rank,
                "singular_values": singular.tolist(),
                "variance": variance.tolist(),
                "fraction": fraction.tolist(),
                "loadings": axes.tolist(),
            }
            if not np.isfinite(scores).all():
                raise ValueError("PCA scores exceed float64 range")
    except (FloatingPointError, np.linalg.LinAlgError) as exc:
        raise ValueError("PCA arithmetic exceeded stable finite float64 bounds") from exc
    return model, scores, design


def _current(project, identity, check):
    report = tables.load(project, identity, check=check)
    if not pairing.current_status(project, report, check=check)["current"]:
        raise ValueError("A PCA input has stale study or source bindings")
    return report


def field_balance_diagnostics(record):
    """Describe per-field complete-object counts and share in pooled cell-level PCA (C-14)."""
    fields = record["metadata"]["fields"]
    rows = record["rows"]
    total = len(rows)
    counts = Counter(row[0] for row in rows)
    per_field = []
    for index, field in enumerate(fields):
        n = int(counts.get(index, 0))
        per_field.append(
            {
                "result_id": field["result_id"],
                "source_id": field["source_id"],
                "complete_objects": n,
                "share": (n / total) if total > 0 else 0.0,
            }
        )
    non_zero = [item["complete_objects"] for item in per_field if item["complete_objects"] > 0]
    min_count = min((item["complete_objects"] for item in per_field), default=0)
    max_count = max((item["complete_objects"] for item in per_field), default=0)
    imbalance_ratio = (
        max(non_zero) / min(non_zero) if len(non_zero) >= 2 and min(non_zero) > 0 else None
    )
    dominant_share = (max_count / total) if total > 0 else 0.0
    return {
        "schema": "loci.cell-pca-field-balance/v1",
        "field_count": len(per_field),
        "complete_objects": total,
        "min_field_complete_objects": min_count,
        "max_field_complete_objects": max_count,
        "field_count_imbalance_ratio": imbalance_ratio,
        "dominant_field_share": dominant_share,
        "fields": per_field,
    }


def _rows(keys, scores, fields):
    indices = {f["result_id"]: i for i, f in enumerate(fields)}
    return [
        [indices[key[2]], key[-1], *point] for key, point in zip(keys, scores.tolist(), strict=True)
    ]


def validate_document(record, identity, revision):
    tables._keyset(
        record,
        {
            "schema",
            "name",
            "inputs",
            "scaling",
            "policy",
            "runtime",
            "metadata",
            "model",
            "rows",
            "analysis_sha256",
        },
        "cell PCA",
    )
    _inputs(record["inputs"])
    if (
        type(revision) is not int
        or revision != 1
        or record["schema"] != SCHEMA
        or record["name"] != _name(record["name"])
        or record["policy"] != _policy()
        or identity != _sha(record["analysis_sha256"], "analysis")[:32]
        or record["analysis_sha256"]
        != _hash({k: v for k, v in record.items() if k != "analysis_sha256"})
    ):
        raise ValueError("Invalid saved cell PCA identity")
    runtime = record["runtime"]
    tables._keyset(runtime, {"engine", "numpy", "python", "machine", "solver"}, "PCA runtime")
    if (
        not all(isinstance(v, str) and 0 < len(v) <= 128 for v in runtime.values())
        or runtime["solver"] != "numpy.linalg.svd"
    ):
        raise ValueError("Invalid PCA runtime identity")


def _policy():
    return {
        "centering": "complete-object feature mean",
        "variance_ddof": 1,
        "missing": "complete rows only",
        "orientation": (
            "first loading within 1e-12 relative of maximum absolute loading is positive"
        ),
        "relative_singular_gap": GAP,
        "rank_tolerance": "float64 eps * max(n,p) * largest singular value",
    }


def _verify(doc, read):
    r = doc["data"]
    validate_document(r, doc["id"], doc["revision"])
    raw, keys, meta = _matrix(r["inputs"], read)
    if canonical_json(meta) != canonical_json(r["metadata"]):
        raise ValueError("Saved PCA disagrees with retained feature descriptors or denominators")
    model, _, design = _fit(raw, r["scaling"])
    stored = r["model"]
    tables._keyset(stored, set(model), "PCA model")
    try:
        for k in ("origin", "mean_offset", "means", "scales", "rank"):
            if canonical_json(stored[k]) != canonical_json(model[k]):
                raise ValueError("Saved PCA preprocessing or rank differs")
        for k in ("singular_values", "variance", "fraction"):
            a, b = np.asarray(stored[k]), np.asarray(model[k])
            if (
                a.dtype.kind not in "fiu"
                or a.shape != b.shape
                or not np.isfinite(a).all()
                or (a < 0).any()
                or not np.allclose(a, b, rtol=1e-12, atol=32 * EPS * max(b))
            ):
                raise ValueError("Saved PCA spectrum differs")
        # Derive reported variances from the retained spectrum as well. In a
        # skewed spectrum an absolute LAPACK tolerance alone can mask changes
        # to a small but identifiable second component.
        singular = np.asarray(stored["singular_values"])
        relative = singular / singular[0]
        if (
            not np.allclose(
                stored["variance"], (singular / np.sqrt(len(keys) - 1)) ** 2, rtol=1e-12, atol=0
            )
            or not np.allclose(
                stored["fraction"], relative**2 / (relative**2).sum(), rtol=1e-12, atol=0
            )
            or np.any(singular[:2] <= 0)
        ):
            raise ValueError("PCA variance disagrees with the stored singular values")
        axes = np.asarray(stored["loadings"])
        fitted = np.asarray(model["loadings"])
        if (
            axes.dtype.kind not in "fiu"
            or axes.shape != fitted.shape
            or not np.isfinite(axes).all()
            or any(axis[_pivot(axis)] <= 0 for axis in axes)
            or not np.allclose(axes @ axes.T, np.eye(2), rtol=0, atol=1e-12)
        ):
            raise ValueError("Invalid PCA axis directions")
        # Compare eigendirections up to their mathematical sign across LAPACK builds.
        for axis, other in zip(axes, fitted, strict=True):
            if min(np.linalg.norm(axis - other), np.linalg.norm(axis + other)) > 1e-7:
                raise ValueError("Saved PCA loading differs from its identifiable direction")
        expected = _rows(keys, design @ axes.T, meta["fields"])
        rows = r["rows"]
        if len(rows) != len(expected) or any(
            type(i) is not list
            or len(i) != 4
            or type(i[0]) is not int
            or type(i[1]) is not int
            or i[:2] != j[:2]
            or any(type(n) not in (int, float) for n in i[2:])
            for i, j in zip(rows, expected, strict=True)
        ):
            raise ValueError("Saved PCA scored object identities differ")
        actual = np.array(rows)[:, 2:]
        tolerance = 32 * EPS * np.max(np.abs(design), axis=1, keepdims=True) * design.shape[1]
        if not np.isfinite(actual).all() or not np.all(
            np.abs(actual - np.array(expected)[:, 2:]) <= tolerance
        ):
            raise ValueError("Saved PCA scores disagree with retained raw measurements")
    except (TypeError, IndexError, OverflowError) as exc:
        raise ValueError("Malformed saved PCA numeric state") from exc


def validate_retained(project, doc):
    _verify(doc, lambda i: tables.stored_report(project, i))


def validate_portable_references(doc, documents):
    reports = {d["id"]: d["data"]["report"] for d in documents if d["kind"] == tables.KIND}

    def read(i):
        if i not in reports:
            raise ValueError("Missing saved PCA input table")
        return reports[i]

    _verify(doc, read)


def _choices(project, anchor):
    with project.connection() as db:
        rows = db.execute(
            """SELECT id,json_extract(record,'$.data.name') FROM documents WHERE kind=?
        AND json_extract(record,'$.data.inputs[0].report_hash')=? ORDER BY rowid DESC LIMIT ?""",
            (KIND, anchor, MAX_SAVED + 1),
        ).fetchall()
    if len(rows) > MAX_SAVED:
        raise ValueError("Too many PCA analyses for this first feature")
    return [{"analysis_id": checked_id(i), "name": _name(n)} for i, n in rows]


def _page(r, offset):
    rows = r["rows"]

    def point(row):
        i, label, x, y = row
        return {"target": {**r["metadata"]["fields"][i], "label": label}, "pc1": x, "pc2": y}

    return {
        **{k: v for k, v in r.items() if k != "rows"},
        "offset": offset,
        "domain": [[min(row[i] for row in rows), max(row[i] for row in rows)] for i in (2, 3)],
        "field_balance": field_balance_diagnostics(r),
        "points": [
            point(rows[i]) for i in tables._sample_indices(len(rows), pairing.VALID_DISPLAY)
        ],
        "rows": [point(row) for row in rows[offset : offset + PAGE]],
    }


def execute(project, operation, request, check=None):
    action = operation.removeprefix(PREFIX)
    if action == "list":
        tables._keyset(request, {"anchor_hash"}, "PCA listing")
        return {"analyses": _choices(project, _sha(request["anchor_hash"], "anchor table"))}
    if action == "get":
        tables._keyset(request, {"analysis_id", "anchor_hash", "offset"}, "saved PCA request")
        docs = project.documents(KIND, document_id=checked_id(request["analysis_id"]))
        if (
            len(docs) != 1
            or docs[0]["kind"] != KIND
            or docs[0]["id"] != request["analysis_id"]
            or docs[0]["data"]["inputs"][0]["report_hash"] != request["anchor_hash"]
        ):
            raise ValueError("Choose an exact saved PCA for the open first feature")
        _verify(docs[0], lambda i: _current(project, i, check))
        offset, _ = tables._paging(request)
        return _page(docs[0]["data"], offset)
    if action != "save":
        raise ValueError("Unknown cell PCA operation")
    tables._keyset(request, {"name", "inputs", "scaling"}, "cell PCA fit")
    name = _name(request["name"])
    inputs = _inputs(request["inputs"])
    raw, keys, metadata = _matrix(inputs, lambda i: _current(project, i, check))
    try:
        model, scores, _ = _fit(raw, request["scaling"])
    except ValueError as exc:
        raise ValueError(f"{exc} ({len(keys)} of {metadata['total']} complete objects)") from exc
    record = {
        "schema": SCHEMA,
        "policy": _policy(),
        "inputs": inputs,
        "name": name,
        "scaling": request["scaling"],
        "model": model,
        "metadata": metadata,
        "rows": _rows(keys, scores, metadata["fields"]),
        "runtime": {
            "engine": ENGINE_VERSION,
            "numpy": np.__version__,
            "python": platform.python_version(),
            "solver": "numpy.linalg.svd",
            "machine": platform.machine(),
        },
    }
    record["analysis_sha256"] = _hash(record)
    identity = record["analysis_sha256"][:32]

    def guard():
        if len(_choices(project, inputs[0]["report_hash"])) >= MAX_SAVED:
            raise ValueError("The first feature already has 64 saved PCA analyses")
        for ref in inputs:
            if _current(project, ref["table_id"], check)["report_hash"] != ref["report_hash"]:
                raise ValueError("PCA input changed before publication")

    existing = project.documents(KIND, document_id=identity)
    if existing:
        if canonical_json(existing[0]["data"]) != canonical_json(record):
            raise ValueError("PCA identity collision")
    else:
        project.put_document(KIND, identity, record, expected_revision=0, publication_guard=guard)
    return _page(record, 0)
