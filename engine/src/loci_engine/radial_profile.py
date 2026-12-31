"""Native, unmasked annular means along a saved 2D trajectory."""

from __future__ import annotations

import csv
import hashlib
import io
import math

import numpy as np

from .quantitative import exact_keys, finite_number, integer, validate_array
from .research_project import canonical_json
from .track_measurements import MAX_SERIES_PIXELS, digest, measure_track, publish_track

MAX_RINGS = 32


def annuli(image, centre_yx, spacing_yx, edges):
    """Classify original pixel centres by [inner, outer), with an independent edge flag."""
    validate_array(image)
    height, width = image.shape
    cy, cx = centre_yx
    sy, sx = spacing_yx
    clearance = min(
        (cx + 0.5) * sx, (width - 0.5 - cx) * sx, (cy + 0.5) * sy, (height - 0.5 - cy) * sy
    )
    # Bound the working rectangle before allocating distances. Sorting the selected
    # sample indices once lets fsum preserve signed cancellation within each band.
    radius = edges[-1]
    y0, y1 = max(0, math.floor(cy - radius / sy)), min(height, math.ceil(cy + radius / sy) + 1)
    x0, x1 = max(0, math.floor(cx - radius / sx)), min(width, math.ceil(cx + radius / sx) + 1)
    distances = np.hypot((np.arange(y0, y1)[:, None] - cy) * sy, (np.arange(x0, x1) - cx) * sx)
    bins = np.searchsorted(edges[1:], distances.ravel(), side="right")
    counts = np.bincount(bins, minlength=len(edges))
    samples = image[y0:y1, x0:x1].ravel()[bins.argsort(kind="stable")]
    result = []
    start = 0
    for index, outer in enumerate(edges[1:]):
        count = int(counts[index])
        total = math.fsum(samples[start : start + count])
        result.append(
            {"count": count, "mean": total / count if count else None, "clipped": outer > clearance}
        )
        start += count
    return result


def measure_profile(w, result, request):
    exact_keys(
        request,
        {"start_frame_id", "start_label", "channel", "width", "rings", "unit"},
        "radial profile",
    )
    width = finite_number(request.get("width"), "ring width", 1e-12, 1e9)
    rings = integer(request.get("rings"), "number of rings", 2, MAX_RINGS)
    edges = [width * i for i in range(rings + 1)]
    view = measure_track(
        w,
        result,
        {**request, "width": width},
        pixel_limit=MAX_SERIES_PIXELS,
        sample=lambda pixels, centre, spacing: annuli(pixels, centre, spacing, edges),
    )
    view.update(schema="loci.radial-profile/v1", edges=edges, signal_unit="source-intensity")
    return {**view, "profile_sha256": digest(view)}


def _csv(view):
    """Only fixed vocabulary, numbers and checked identifiers enter spreadsheet cells."""
    stream = io.StringIO(newline="")
    out = csv.writer(stream, lineterminator="\n")
    out.writerow(
        [
            "frame",
            "elapsed_s",
            "status",
            "source_t",
            "source_z",
            "signal_channel",
            "mask_result_id",
            "mask_revision",
            "label",
            "centre_source_x_px",
            "centre_source_y_px",
            "mask_touches_edge",
            "gap_before",
            "uncertain_link",
            "ring",
            "inner",
            "outer",
            "distance_unit",
            "clipped",
            "pixel_count",
            "raw_mean",
        ]
    )
    region = view["region"]
    for frame in view["frames"]:
        cy, cx = frame.get("centre_yx", (None, None))
        for index, outer in enumerate(view["edges"][1:]):
            ring = frame["rings"][index] if frame["rings"] else {}
            out.writerow(
                [
                    frame["frame"],
                    frame["elapsed_s"],
                    frame["status"],
                    frame["t"],
                    region["z"],
                    region["c"],
                    frame["result_id"],
                    frame["revision_hash"],
                    frame["label"],
                    None if cx is None else cx + region["x"],
                    None if cy is None else cy + region["y"],
                    frame.get("mask_touches_edge"),
                    frame.get("gap_before"),
                    frame.get("uncertain_link"),
                    index + 1,
                    view["edges"][index],
                    outer,
                    view["settings"]["unit"],
                    ring.get("clipped"),
                    ring.get("count"),
                    ring.get("mean"),
                ]
            )
    return stream.getvalue().encode()


def _archive(view, provenance):
    from .json_export import comparison_zip

    files = {
        "radial-profile.csv": _csv(view),
        "radial-profile.json": (canonical_json(view) + "\n").encode(),
        "provenance.json": (canonical_json(provenance) + "\n").encode(),
    }
    manifest = {
        "schema": "loci.radial-profile-archive/v1",
        "profile_sha256": view["profile_sha256"],
        "sha256": {key: hashlib.sha256(data).hexdigest() for key, data in files.items()},
        "coordinates": "Frame and ring numbers start at 1. T, Z, channels and pixel centres "
        "start at 0. JSON centre_yx is crop-local. CSV centre coordinates are source XY.",
        "sampling": "Unmasked original scalar pixel centres at inner <= distance < outer "
        "around each original label centroid. Equal-weight mean in raw source units. "
        "No drift warp, interpolation, background subtraction or optical correction.",
        "coverage": "Clipped rings cross the saved rectangle edge. Only available pixels "
        "contribute. Zero count means empty. Absent observations have no count or mean.",
        "review": "Review applies to the saved tracking graph. These profiles are derived "
        "measurements of one trajectory. Frames are repeated observations.",
    }
    return comparison_zip({"manifest.json": (canonical_json(manifest) + "\n").encode(), **files})


def export_profile(w, request, destination):
    view, sha = publish_track(w, request, destination, "radial_profile", "profile_sha256", _archive)
    return {
        "profile_sha256": view["profile_sha256"],
        "sha256": sha,
        "rows": len(view["frames"]) * view["settings"]["rings"],
    }
