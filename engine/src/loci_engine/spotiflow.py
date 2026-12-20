"""Register Spotiflow 0.6.5 CLI detections on one declared native scalar image plane."""

from __future__ import annotations

import csv
import hashlib
import io
import math
import re
from array import array
from collections import Counter
from copy import deepcopy
from dataclasses import dataclass
from decimal import ROUND_FLOOR, Decimal
from pathlib import Path

import numpy as np

from .research_large_exchange import _read_bounded_bytes
from .research_project import canonical_json, checked_id, parse_json
from .research_review import review_sha256

KIND = "spotiflow_points"
SCHEMA = "loci.spotiflow-points/v1"
NATIVE_SCHEMA = "loci.spotiflow-points/v2"
VERSION = "0.6.5"
MAX_POINTS = 50_000
MAX_CSV_BYTES = 4 * 1024**2
MAX_PIXELS = 4 * 1024**2
MAX_PAGE = 1_000
BINDING_KEYS = {"source_id", "source_sha256", "series", "t", "c", "z", "width", "height"}
REGISTRATION = "full-native-level-0-YX; nearest pixel centre, ties to increasing index"
DECIMAL_FIELD = re.compile(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]{1,3})?")
MODEL_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9 _+.-]{0,79}")


def _sha(raw):
    return hashlib.sha256(raw).hexdigest()


def _digest(data):
    return _sha(canonical_json(data).encode())


def _check_binding(source, binding):
    if not isinstance(binding, dict) or set(binding) != BINDING_KEYS:
        raise ValueError("Declare an exact source, series, full dimensions and T/C/Z selection")
    meta = source["metadata"]
    dims = meta["dimensions"]
    if (
        source["source_kind"] != "native"
        or dims["s"] != 1
        or meta["sample_semantics"] != "none"
        or meta.get("palette") is not None
        or "S" in meta["axes"]
    ):
        raise ValueError("Choose a native scalar image plane for Spotiflow")
    if (
        binding["source_id"] != source["id"]
        or binding["source_sha256"] != source["sha256"]
        or any(type(binding[k]) is not int for k in ("series", "t", "c", "z", "width", "height"))
        or binding["series"] != meta["selected_series"]
        or binding["width"] != dims["x"]
        or binding["height"] != dims["y"]
        or dims["x"] * dims["y"] > MAX_PIXELS
        or any(not 0 <= binding[k] < dims[k] for k in "tcz")
    ):
        raise ValueError(
            "Spotiflow requires the exact registered source and bounded full native grid"
        )


def _selection(b):
    return {k: b[k] for k in ("t", "c", "z", "width", "height")} | {"x": 0, "y": 0, "level": 0}


def _source(w, binding, *, check=None):
    if not isinstance(binding, dict) or set(binding) != BINDING_KEYS:
        raise ValueError("Declare an exact Spotiflow source and plane binding")
    source = w.project.source(checked_id(binding["source_id"]), verify=True, check=check)
    _check_binding(source, binding)
    session = w._session(source["id"], check=check)
    meta = session.metadata
    if (
        meta.selected_series != binding["series"]
        or meta.dimensions.s != 1
        or meta.sample_semantics != "none"
        or meta.palette is not None
        or "S" in meta.axes
        or (meta.dimensions.x, meta.dimensions.y) != (binding["width"], binding["height"])
        or any(binding[k] >= getattr(meta.dimensions, k) for k in "tcz")
    ):
        raise ValueError("Captured source metadata differs from the native file")
    return source


def _decimal(text):
    if len(text) > 40 or DECIMAL_FIELD.fullmatch(text) is None:
        raise ValueError("Expected a finite decimal value in the Spotiflow CSV")
    value = Decimal(text)
    numeric = float(value)
    if not math.isfinite(numeric) or (numeric == 0 and value != 0):
        raise ValueError("Spotiflow number exceeds the supported numeric range")
    return value


def _pixel(value, size):
    if not -Decimal("0.5") <= value < Decimal(size) - Decimal("0.5"):
        raise ValueError("Spot centre falls outside the full native pixel footprint")
    floor = int(value.to_integral_value(rounding=ROUND_FLOOR))
    return floor + int(value >= Decimal(floor) + Decimal("0.5"))


def _rows(data, *, first_id=1, row_offsets=None):
    stream = io.StringIO(data["csv"], newline="")
    reader = csv.reader(stream, strict=True)
    try:
        columns = next(reader, [])
        if (
            columns[:2] != ["y", "x"]
            or len(columns) != len(set(columns))
            or set(columns) - {"y", "x", "intensity", "probability"}
        ):
            raise ValueError("Expected Spotiflow columns y,x and optional intensity,probability")
        if row_offsets is not None:
            row_offsets.append(stream.tell())
        for point_id, cells in enumerate(reader, first_id):
            if point_id > MAX_POINTS or len(cells) != len(columns):
                raise ValueError("Spotiflow CSV exceeds its row limit or has a malformed row")
            row = dict(zip(columns, cells, strict=True))
            y, x = _decimal(row["y"]), _decimal(row["x"])
            probability = _decimal(row["probability"]) if row.get("probability") else None
            upstream = _decimal(row["intensity"]) if row.get("intensity") else None
            if probability is not None and not 0 <= probability <= 1:
                raise ValueError("Detector probability must be between zero and one")
            if row_offsets is not None:
                row_offsets.append(stream.tell())
            yield {
                "point_id": point_id,
                "y": float(y),
                "x": float(x),
                "y_text": row["y"],
                "x_text": row["x"],
                "pixel_y": _pixel(y, data["height"]),
                "pixel_x": _pixel(x, data["width"]),
                "detector_probability": float(probability) if probability is not None else None,
                "upstream_intensity": float(upstream) if upstream is not None else None,
            }
    except csv.Error as exc:
        raise ValueError("Malformed Spotiflow CSV") from exc


def native_preview_sha(binding, receipt, job_id):
    return _digest(
        {"binding": binding, "native_receipt": receipt, "preview_id": checked_id(job_id)}
    )


def validate(data, source, document_id, *, row_offsets=None, pixel_indices=None, check=None):
    if not isinstance(data, dict):
        raise ValueError("Invalid Spotiflow study document")
    native = data.get("schema") == NATIVE_SCHEMA
    extra = {"native_receipt", "preview_id", "preview_sha256"} if native else set()
    if set(data) != BINDING_KEYS | extra | {
        "schema",
        "software_version",
        "model",
        "registration",
        "csv",
        "file_sha256",
        "point_count",
    }:
        raise ValueError("Invalid Spotiflow study document")
    _check_binding(source, {k: data[k] for k in BINDING_KEYS})
    if (
        data["schema"] not in (SCHEMA, NATIVE_SCHEMA)
        or data["software_version"] != VERSION
        or data["registration"] != REGISTRATION
        or not isinstance(data["model"], str)
        or not MODEL_NAME.fullmatch(data["model"])
        or not isinstance(data["csv"], str)
        or not data["csv"].isascii()
        or len(data["csv"]) > MAX_CSV_BYTES
        or _sha(data["csv"].encode()) != data["file_sha256"]
        or type(data["point_count"]) is not int
    ):
        raise ValueError("Spotiflow document content, count or identity changed")
    if native:
        from .spotiflow_inference import CSV_HEADER, validate_receipt

        receipt = data["native_receipt"]
        validate_receipt(
            receipt,
            shape_yx=[data["height"], data["width"]],
            point_count=data["point_count"],
            output_sha256=data["file_sha256"],
        )
        binding = {k: data[k] for k in BINDING_KEYS}
        if (
            data["model"] != receipt["model_version"]
            or not data["csv"].startswith(CSV_HEADER.decode())
            or receipt["input_dtype"]
            != np.dtype(source["metadata"]["channel_dtypes"][data["c"]]).str
            or data["preview_sha256"] != native_preview_sha(binding, receipt, data["preview_id"])
        ):
            raise ValueError("Native Spotiflow preview, source or runtime identity changed")
    sha = _digest(data)
    if document_id != sha[:32]:
        raise ValueError("Spotiflow document content, count or identity changed")
    count = 0
    for count, row in enumerate(_rows(data, row_offsets=row_offsets), 1):
        if native and (
            row["upstream_intensity"] is None
            or row["detector_probability"] is None
            or row["detector_probability"] < round(receipt["parameters"]["prob_thresh"], 3)
            or row["x"] < 0
            or row["y"] < 0
        ):
            raise ValueError("Invalid native Spotiflow detector row")
        if pixel_indices is not None:
            pixel_indices.append(row["pixel_y"] * data["width"] + row["pixel_x"])
        if check is not None and count % MAX_PAGE == 0:
            check()
    if count != data["point_count"]:
        raise ValueError("Spotiflow document content, count or identity changed")
    return sha


def _summary(data, sha):
    fields = BINDING_KEYS | {"model", "software_version", "point_count", "file_sha256"}
    if data["schema"] == NATIVE_SCHEMA:
        fields |= {"native_receipt", "preview_id", "preview_sha256"}
    return {k: data[k] for k in fields} | {
        "id": sha[:32],
        "document_sha256": sha,
    }


def import_points(w, binding, path, model):
    source = _source(w, binding)
    file = Path(path)
    if not file.is_absolute() or file.resolve() != file or file.suffix.lower() != ".csv":
        raise ValueError("Select a local Spotiflow CSV file")
    raw = _read_bounded_bytes(file, MAX_CSV_BYTES)
    data = dict(
        **binding,
        schema=SCHEMA,
        model=model,
        software_version=VERSION,
        registration=REGISTRATION,
        file_sha256=_sha(raw),
        csv=raw.decode("ascii"),
    )
    data["point_count"] = sum(1 for _ in _rows(data))
    return _publish_table(w, data, source, lambda: _source(w, binding))


def _publish_table(w, data, source, guard):
    summary = _summary(data, _digest(data))
    validate(data, source, summary["id"])
    try:
        w.project.put_document(
            KIND, summary["id"], data, expected_revision=0, publication_guard=guard
        )
    except ValueError:
        existing = w.project.documents(KIND, document_id=summary["id"])
        if len(existing) != 1 or existing[0]["revision"] != 1 or existing[0]["data"] != data:
            raise
        guard()
    return summary


@dataclass(frozen=True)
class _VerifiedTable:
    record_sha256: str
    summary: dict
    csv: str
    row_offsets: bytes
    pixel_indices: bytes

    def page_rows(self, offset, limit):
        offsets = memoryview(self.row_offsets).cast("I")
        stop = min(offset + limit, self.summary["point_count"])
        if offset >= stop:
            return ()
        # Reuse the original header and the exact CSV byte span of the requested
        # logical records. Decimal parsing and nullable fields are unchanged.
        text = self.csv[: offsets[0]] + self.csv[offsets[offset] : offsets[stop]]
        return _rows(self.summary | {"csv": text}, first_id=offset + 1)


def _load(w, binding, table_id, *, verified_source=None, retain=True, check=None):
    source = verified_source if verified_source is not None else _source(w, binding, check=check)
    with w.project.connection() as db:
        record = db.execute(
            "SELECT revision, record FROM documents WHERE kind=? AND id=?",
            (KIND, checked_id(table_id)),
        ).fetchone()
    if record is None or record[0] != 1:
        raise ValueError("Spotiflow table is unavailable")
    # Read and hash the complete live envelope, including every out-of-page
    # coordinate. The index can be reused only for the exact verified bytes.
    fingerprint = _sha(record[1].encode())
    table = w._spotiflow_index
    if table is None or table.record_sha256 != fingerprint or table.summary["id"] != table_id:
        envelope = parse_json(record[1])
        if (
            not isinstance(envelope, dict)
            or envelope.get("id") != table_id
            or envelope.get("kind") != KIND
            or type(envelope.get("revision")) is not int
            or envelope["revision"] != 1
        ):
            raise ValueError("Spotiflow table identity or revision changed")
        data = envelope.get("data")
        row_offsets = array("I") if retain else None
        pixel_indices = array("I") if retain else None
        sha = validate(
            data,
            source,
            table_id,
            row_offsets=row_offsets,
            pixel_indices=pixel_indices,
            check=check,
        )
        if data["schema"] == NATIVE_SCHEMA:
            from .spotiflow_inference_workbench import verify_pixels

            plane, _, _ = w.load_scalar(data["source_id"], _selection(data))
            verify_pixels(plane, data["native_receipt"])
        table = _VerifiedTable(
            fingerprint,
            _summary(data, sha),
            data["csv"],
            row_offsets.tobytes() if row_offsets is not None else b"",
            pixel_indices.tobytes() if pixel_indices is not None else b"",
        )
    if any(table.summary[k] != binding[k] for k in BINDING_KEYS):
        raise ValueError("Spotiflow table belongs to another source or plane")
    if retain:
        w._spotiflow_index = table
    return table


def list_tables(w, binding):
    source = _source(w, binding)
    with w.project.connection() as db:
        fields = ("source_id", "source_sha256", "series", "t", "c", "z", "width", "height")
        where = " AND ".join(f"json_extract(record, '$.data.{k}')=?" for k in fields)
        rows = db.execute(
            f"SELECT id FROM documents WHERE kind=? AND {where} ORDER BY rowid DESC LIMIT 100",
            (KIND, *(binding[k] for k in fields)),
        ).fetchall()
    return {
        "tables": [
            deepcopy(_load(w, binding, row[0], verified_source=source, retain=index == 0).summary)
            for index, row in enumerate(rows)
        ]
    }


def _page(offset, limit):
    if (
        type(offset) is not int
        or offset < 0
        or type(limit) is not int
        or not 1 <= limit <= MAX_PAGE
    ):
        raise ValueError("Point and object pages require a nonnegative offset and 1–1000 rows")


def points(w, binding, id, offset, limit):
    _page(offset, limit)
    table = _load(w, binding, id)
    plane, _, _ = w.load_scalar(binding["source_id"], _selection(binding))
    rows = []
    for row in table.page_rows(offset, limit):
        sample = plane[row["pixel_y"], row["pixel_x"]].item()
        if isinstance(sample, int) and abs(sample) > 2**53 - 1:
            raise ValueError("Native integer sample exceeds the exact portable numeric range")
        rows.append({**row, "raw_value": sample if math.isfinite(sample) else None})
    return {
        "table": deepcopy(table.summary),
        "offset": offset,
        "total": table.summary["point_count"],
        "rows": rows,
    }


def label_grid(w, binding, result, revision_hash):
    prov = result["provenance"]
    selection = prov.get("selection") or {}
    label_c = selection.get("c")
    session = w._session(binding["source_id"])
    native = _selection(binding)
    label = result.get("arrays", {}).get("labels", {})
    if (
        result["revision_hash"] != revision_hash
        or result["schema"] != "loci.research-result/v1"
        or result["source_id"] != binding["source_id"]
        or result["source_sha256"] != binding["source_sha256"]
        or type(label_c) is not int
        or not 0 <= label_c < session.metadata.dimensions.c
        or selection != (native | {"c": label_c})
        or prov.get("channel_mapping")
        or result["kind"] in {"registered-derived", "resampled-derived"}
        or "transform" in prov
        or "registration" in prov
        or label.get("shape") != [binding["height"], binding["width"]]
    ):
        raise ValueError(
            "Select a reviewed dense 2D label revision on this exact full source plane"
        )
    geometry = w._native_geometry(session, native, False)
    if canonical_json(prov.get("geometry")) != canonical_json(geometry.to_dict()) or canonical_json(
        w._native_geometry(session, selection, False).to_dict()
    ) != canonical_json(geometry.to_dict()):
        raise ValueError("Spot and label native pixel geometries differ")
    if label_c != binding["c"]:
        times = {
            p.c: p.delta_t_seconds
            for p in session.metadata.plane_times
            if (p.t, p.z) == (binding["t"], binding["z"]) and p.c in {label_c, binding["c"]}
        }
        if times and (len(times) != 2 or times[label_c] != times[binding["c"]]):
            raise ValueError("Channel acquisition times differ or one plane time is unknown")
        positions = {
            p.c: p
            for p in session.metadata.plane_positions
            if (p.t, p.z) == (binding["t"], binding["z"]) and p.c in {label_c, binding["c"]}
        }
        if positions:
            first = positions.get(binding["c"])
            second = positions.get(label_c)
            if (
                not first
                or not second
                or first.position_micrometres_xyz != second.position_micrometres_xyz
                or all(v is None for v in first.position_micrometres_xyz)
                or any(
                    v is not None and um is None
                    for pos in (first, second)
                    for v, um in zip(pos.position_xyz, pos.position_micrometres_xyz, strict=True)
                )
            ):
                raise ValueError(
                    "Channel stage positions differ or their relative placement is unknown"
                )
    return label, label_c


def counts(
    w, binding, id, result_id, revision_hash, offset, limit, *, working_bytes=None, check=None
):
    _page(offset, limit)
    if check is not None:
        check()
    table = _load(w, binding, id, check=check)
    project = w.project
    result = project.result(result_id, verify_scientific_arrays=False)
    label, label_channel = label_grid(w, binding, result, revision_hash)
    history = project._bound_review_history(result_id, revision_hash)
    if not history or history[-1]["disposition"] != "reviewed":
        raise ValueError("Review the selected immutable label revision before counting spots")
    project.validate_result_arrays(result, working_bytes=working_bytes, check=check)
    labels = project.load_array(label)
    if labels.dtype.kind not in "ui" or (labels.dtype.kind == "i" and labels.min() < 0):
        raise ValueError("Expected nonnegative integer object labels")
    object_ids = np.unique(labels)
    object_ids = object_ids[object_ids > 0]
    indices = np.frombuffer(table.pixel_indices, dtype=np.uint32)
    totals = Counter(map(int, labels.flat[indices]))
    if check is not None:
        check()
    if project._bound_review_history(result_id, revision_hash) != history:
        raise ValueError("The selected label review changed while counting")
    return {
        "table": deepcopy(table.summary),
        "result_id": result_id,
        "revision_hash": revision_hash,
        "point_channel": binding["c"],
        "label_channel": label_channel,
        "review_revision": len(history),
        "review_sha256": review_sha256(history[-1]),
        "offset": offset,
        "total": len(object_ids),
        "point_count": table.summary["point_count"],
        "background_count": totals[0],
        "rows": [
            {"object_id": int(i), "spot_count": totals[int(i)]}
            for i in object_ids[offset : offset + limit]
        ],
    }
