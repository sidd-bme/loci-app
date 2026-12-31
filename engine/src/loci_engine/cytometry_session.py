"""Private desktop grants and explicit local CLI paths for conventional FCS data."""

from __future__ import annotations

import hashlib
import os
from contextlib import ExitStack
from pathlib import Path

from .cytometry import MAX_FILE_BYTES, SCHEMA, analyze_fcs, population_csv, validate_request
from .cytometry_gates import SHA256
from .file_fingerprint import open_input, signature
from .json_export import _validated_destination, publish_bytes
from .research_project import MAX_JSON_BYTES, canonical_json, parse_json
from .windows_paths import validate_windows_path

EXPORT_SCHEMA = "loci.cytometry-export/v1"
MAX_BATCH = 32


def _require(condition, message="Invalid FCS operation."):
    if not condition:
        raise ValueError(message)


def _keys(value, *fields):
    _require(isinstance(value, dict) and set(value) == set(fields))


def _digest(value):
    return hashlib.sha256(canonical_json(value).encode()).hexdigest()


def _result_digest(row):
    # Keep the v1 public aggregate contract closed if the reader gains private fields.
    _keys(
        row,
        "schema",
        "engine_version",
        "flowio_version",
        "flowutils_version",
        "numpy_version",
        "sha256",
        "byte_length",
        "version",
        "datatype",
        "timestep_seconds",
        "event_count",
        "panel_sha256",
        "channels",
        "spillover",
        "request",
        "populations",
        "plot",
        "warnings",
    )
    _require(row["schema"] == SCHEMA)
    _keys(row["plot"], "ranges", "counts", "bins", "count")
    if row["spillover"] is not None:
        _keys(row["spillover"], "channels", "matrix")
    for channel in row["channels"]:
        _keys(
            channel,
            "id",
            "name",
            "index",
            "unit",
            "range",
            "bits",
            "pnr",
            "gain",
            "amplification",
            "logicle",
            "compensated",
        )
        _keys(channel["logicle"], "t", "m", "w", "a")
    for population in row["populations"]:
        _keys(
            population,
            "id",
            "parent",
            "count",
            "percent_total",
            "percent_parent",
            "statistics",
            "membership_sha256",
        )
        for stat in population["statistics"]:
            _keys(stat, "channel", "mean", "median")
    return _digest(row)


def _sha(value):
    _require(isinstance(value, str) and SHA256.fullmatch(value), "Invalid FCS identity.")
    return value


def _local(value, suffix):
    _require(isinstance(value, str) and 0 < len(value) <= 32767)
    path = Path(value)
    _require(
        path.is_absolute()
        and not value.startswith(("//", "\\\\"))
        and not any(ord(c) < 32 for c in value)
        and ".." not in path.parts
        and path.suffix.lower() == suffix,
        f"Choose a local {suffix} file.",
    )
    if os.name == "nt":
        validate_windows_path(path)
    return path


def _read_json(value, limit):
    path = _local(value, ".json")
    with ExitStack() as stack:
        stream, before = open_input(stack, path, limit)
        raw = stream.read(before[2] + 1)
        _require(len(raw) == before[2] and signature(path, limit) == before)
    return parse_json(raw.decode("utf-8"))


def _strategy(value):
    """Only validated settings can enter an analysis. A saved table is never a result source."""
    try:
        doc = _read_json(value, MAX_JSON_BYTES)
        _keys(doc, "schema", "content_sha256", "request", "samples")
        checksum = doc.pop("content_sha256")
        _require(doc["schema"] == EXPORT_SCHEMA and checksum == _digest(doc))
        request = validate_request(doc["request"])
        samples = doc["samples"]
        _require(isinstance(samples, list) and 1 <= len(samples) <= MAX_BATCH)
        expected = {}
        for row in samples:
            _require(
                isinstance(row, dict)
                and row.get("schema") == SCHEMA
                and row.get("panel_sha256") == request["panel_sha256"]
                and canonical_json(row.get("request")) == canonical_json(request)
            )
            sha = _sha(row.get("sha256"))
            _require(sha not in expected)
            expected[sha] = _result_digest(row)
        return request, expected
    except (OSError, ValueError, RuntimeError, OverflowError, TypeError):
        raise ValueError("Choose an intact Loci cytometry JSON export.") from None


def _read(path, sha=None, request=None, strategy=None):
    expected = {}
    if strategy is not None:
        request, expected = _strategy(strategy)
    result = analyze_fcs(_local(path, ".fcs"), request, expected_sha256=sha)
    digest = _result_digest(result)
    if result["sha256"] in expected:
        _require(
            expected[result["sha256"]] == digest,
            "The saved result no longer matches this run. Review the source and software versions.",
        )
    return {**result, "result_sha256": digest}


def _encode(results, fmt):
    if fmt == "json":
        doc = {"schema": EXPORT_SCHEMA, "request": results[0]["request"], "samples": results}
        return canonical_json({**doc, "content_sha256": _digest(doc)}).encode()
    parts = []
    for result in results:
        table = population_csv(result)
        parts.append(table.partition(b"\n")[2] if parts else table)
    return b"".join(parts)


def _export(params):
    _keys(params, "samples", "request", "format", "destination")
    rows, fmt, destination = params["samples"], params["format"], params["destination"]
    _require(fmt in ("csv", "json") and isinstance(rows, list) and 1 <= len(rows) <= MAX_BATCH)
    request = validate_request(params["request"])
    _local(destination, "." + fmt)
    target = _validated_destination(None, destination, "." + fmt)
    _require(
        not any(
            p.suffix.lower() in {".loci-study", ".loci-project", ".zarr"} for p in target.parents
        ),
        "Save the export outside studies and Zarr stores.",
    )
    parent = target.parent.stat()
    sources = {}
    seen = set()
    for row in rows:
        _keys(row, "path", "sha256", "result_sha256")
        path = _local(row["path"], ".fcs")
        sha = _sha(row["sha256"])
        _require(path not in sources and sha not in seen, "Choose distinct FCS samples.")
        seen.add(sha)
        sources[path] = (signature(path, MAX_FILE_BYTES), sha, _sha(row["result_sha256"]))

    def unchanged():
        _require(
            os.path.samestat(parent, target.parent.stat()),
            "The export folder changed. Choose it again.",
        )
        _require(
            all(signature(p, MAX_FILE_BYTES) == sig for p, (sig, _, _) in sources.items()),
            "An FCS source changed before export. Reopen the original samples.",
        )

    results = []
    for path, (_, sha, digest) in sources.items():
        result = analyze_fcs(path, request, expected_sha256=sha)
        _require(_result_digest(result) == digest, "The FCS analysis changed. Reapply the gates.")
        results.append(result)
    encoded = _encode(results, fmt)
    _require(len(encoded) <= MAX_JSON_BYTES, "Export fewer samples at a time.")
    written = publish_bytes(target, encoded, before_publish=unchanged)
    return {
        "format": fmt,
        "sha256": written,
        "byte_length": len(encoded),
        "results": [r["result_sha256"] for r in rows],
    }


def dispatch(action, params):
    """Path-bearing calls are private worker RPCs, outside the generic execute interface."""
    try:
        if action == "inspect":
            _keys(params, "path")
            return _read(params["path"])
        if action == "analyze":
            _keys(params, "path", "sha256", "request")
            return _read(
                params["path"], _sha(params["sha256"]), validate_request(params["request"])
            )
        if action == "strategy":
            _keys(params, "path", "sha256", "strategy")
            _require(isinstance(params["strategy"], str))
            return _read(params["path"], _sha(params["sha256"]), strategy=params["strategy"])
        if action == "export":
            return _export(params)
        raise ValueError("Unknown cytometry operation.")
    except (OSError, RuntimeError):
        raise ValueError("Check the selected local files and choose a new export name.") from None


def inspect_cli(args):
    """One explicit local input with optional settings and one no-replace destination."""
    path = str(Path(args.file).absolute())
    request = strategy = None
    if args.request is not None:
        try:
            request = validate_request(_read_json(str(Path(args.request).absolute()), 128 * 1024))
        except (ValueError, RuntimeError, OSError, OverflowError, TypeError):
            raise ValueError("Choose a complete FCS request JSON of at most 128 KiB.") from None
    if args.strategy is not None:
        strategy = str(Path(args.strategy).absolute())
    result = _read(path, args.sha256, request, strategy)
    if args.output is not None:
        target = Path(args.output).absolute()
        result["export"] = dispatch(
            "export",
            {
                "destination": str(target),
                "format": target.suffix.lower()[1:],
                "request": result["request"],
                "samples": [
                    {
                        "path": path,
                        "sha256": result["sha256"],
                        "result_sha256": result["result_sha256"],
                    }
                ],
            },
        )
    return result
