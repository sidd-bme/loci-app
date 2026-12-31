"""Local conventional FCS analysis. No file registration, writes or remote access."""

from __future__ import annotations

import csv
import hashlib
import io
import math
from collections.abc import Callable
from pathlib import Path

import numpy as np

from .cytometry_gates import (
    CHANNEL_ID,
    GATE_ID,
    SHA256,
    density,
    evaluate,
    validate_request,
)
from .cytometry_reader import MAX_FILE_BYTES, prepare_values, read_fcs
from .models import ENGINE_VERSION

SCHEMA = "loci.cytometry/v1"
__all__ = ["MAX_FILE_BYTES", "SCHEMA", "analyze_fcs", "population_csv", "validate_request"]


def _initial(info):
    channels = info["channels"]
    by_name = {c["name"].upper(): c for c in channels}
    pair = next(
        (
            [by_name[x], by_name[y]]
            for x, y in (("FSC-A", "SSC-A"), ("FSC", "SSC"), ("FSC-H", "SSC-H"))
            if x in by_name and y in by_name
        ),
        channels[:2],
    )
    return {
        "panel_sha256": info["panel_sha256"],
        "compensation": "recorded",
        "population": "all",
        "gates": [],
        "bins": 64,
        "axes": [{"channel": c["id"], "transform": "linear"} for c in pair],
    }


def _populations(info, events, recipe, masks, check):
    parents = {"all": None, **{g["id"]: g["parent"] for g in recipe["gates"]}}
    counts = {key: int(mask.sum()) for key, mask in masks.items()}
    for key, mask in masks.items():
        check()
        parent = parents[key]
        denominator = counts.get(parent)
        count = counts[key]
        statistics = []
        for i, channel in enumerate(info["channels"]):
            check()
            mean = median = None
            if count:
                values = events[:, i] if count == len(events) else events[mask, i]
                mean = float(np.mean(values))
                median = float(np.median(values))
                if not (math.isfinite(mean) and math.isfinite(median)):
                    raise ValueError("Non-finite FCS population statistic.")
            statistics.append({"channel": channel["id"], "mean": mean, "median": median})
        yield {
            "id": key,
            "parent": parent,
            "count": count,
            "percent_total": 100 * count / len(events),
            "percent_parent": 100 * count / denominator if denominator else None,
            "statistics": statistics,
            "membership_sha256": hashlib.sha256(mask).hexdigest(),
        }


def analyze_fcs(
    source: bytes | str | Path,
    request: dict | None = None,
    *,
    expected_sha256: str | None = None,
    check: Callable[[], bool | None] | None = None,
) -> dict:
    """Inspect immutable bytes or a caller-granted local file. Replay the returned request.

    Pass the original digest for a same-sample rerun. Cross-sample replay instead
    verifies the panel and the new source's digest, if provided. Every event counts.
    """

    def checkpoint():
        if check is not None and check() is True:
            raise InterruptedError("FCS analysis cancelled.")

    checkpoint()
    if expected_sha256 is not None and (
        not isinstance(expected_sha256, str) or not SHA256.fullmatch(expected_sha256)
    ):
        raise ValueError("Invalid FCS content identity.")
    recipe = None if request is None or request == {} else validate_request(request)
    try:
        import flowutils
    except ImportError:
        raise ValueError("FCS analysis requires FlowUtils.") from None
    info, events = read_fcs(source, expected_sha256, checkpoint)
    if recipe is None:
        recipe = _initial(info)
    if recipe["panel_sha256"] != info["panel_sha256"]:
        raise ValueError(
            "FCS panel, calibration or spillover changed. Review gates on this sample."
        )
    prepare_values(info, events, recipe["compensation"], checkpoint)
    masks, plot = evaluate(info, events, recipe, checkpoint)
    populations = list(_populations(info, events, recipe, masks, checkpoint))
    result = {
        "schema": SCHEMA,
        "engine_version": ENGINE_VERSION,
        "flowutils_version": flowutils.__version__,
        "numpy_version": np.__version__,
        **info,
        "request": recipe,
        "populations": populations,
        "plot": density(plot, masks[recipe["population"]], recipe["bins"], checkpoint),
    }
    checkpoint()
    return result


def population_csv(result: dict) -> bytes:
    """Encode a fresh analysis as long-form CSV. Save its JSON alongside for replay."""
    stream = io.StringIO(newline="")
    writer = csv.writer(stream, lineterminator="\n")
    writer.writerow(
        [
            "sample_sha256",
            "panel_sha256",
            "compensation",
            "population",
            "parent",
            "count",
            "percent_total",
            "percent_parent",
            "membership_sha256",
            "channel",
            "parameter_number",
            "unit",
            "mean",
            "median",
        ]
    )

    # Restrict output to machine identifiers, known units and numbers. Detector
    # text and arbitrary user strings have no place in spreadsheet expressions.
    def identifier(value, pattern):
        if not isinstance(value, str) or not pattern.fullmatch(value):
            raise ValueError("Invalid FCS export identifier.")
        return value

    def population(value):
        return value if value == "all" else identifier(value, GATE_ID)

    def number(value):
        if value is not None and (type(value) not in (int, float) or not math.isfinite(value)):
            raise ValueError("Invalid FCS export value.")
        return value

    mode = result["request"]["compensation"]
    if result["schema"] != SCHEMA or mode not in ("recorded", "embedded"):
        raise ValueError("Invalid FCS analysis.")
    channels = {c["id"]: c for c in result["channels"]}
    for row in result["populations"]:
        for stat in row["statistics"]:
            channel = channels[identifier(stat["channel"], CHANNEL_ID)]
            unit = channel["unit"]
            if unit not in ("recorded channel", "log channel", "time ticks", "compensated scale"):
                raise ValueError("Invalid FCS channel unit.")
            writer.writerow(
                [
                    identifier(result["sha256"], SHA256),
                    identifier(result["panel_sha256"], SHA256),
                    mode,
                    population(row["id"]),
                    None if row["parent"] is None else population(row["parent"]),
                    number(row["count"]),
                    number(row["percent_total"]),
                    number(row["percent_parent"]),
                    identifier(row["membership_sha256"], SHA256),
                    channel["id"],
                    number(channel["index"]),
                    unit,
                    number(stat["mean"]),
                    number(stat["median"]),
                ]
            )
    return stream.getvalue().encode("utf-8")
