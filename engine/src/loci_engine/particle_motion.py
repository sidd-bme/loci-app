"""Observed 2D centroid displacements and single-track mean squared displacement."""

import csv
import hashlib
import io
import math

import numpy as np

from .json_export import comparison_zip
from .quantitative import exact_keys
from .research_project import canonical_json
from .research_stack_spots import check_export_notes
from .track_measurements import digest, measure_track, publish_track

# At most 1,000 scheduled frames (499,500 endpoint pairs). Bound also the
# returned table on irregular clocks where almost every lag can be unique.
MAX_LAGS = 4096
TIME_RTOL = 1e-12


def _lags(observed, xy, spacing, by):
    times = np.array([r["elapsed_s"] for r in observed], dtype=np.float64)
    frames = np.array([r["frame"] for r in observed])
    source_t = np.array([r["t"] for r in observed])
    uncertain = np.cumsum([bool(r["uncertain_link"]) for r in observed])
    i, j = np.triu_indices(len(times), k=1)
    dt = times[j] - times[i]
    delta = (xy[j] - xy[i]) * spacing
    squared = np.square(delta).sum(axis=1)
    if not (np.isfinite(squared).all() and np.isfinite(dt).all() and (dt > 0).all()):
        raise ValueError("Check finite particle coordinates and strictly increasing saved times.")

    # A pair spans a break if there are fewer observed steps than scheduled
    # steps or source T steps respectively. Never close a gap by renumbering.
    schedule = frames[j] - frames[i]
    gaps = schedule > j - i
    skips = source_t[j] - source_t[i] > j - i
    ambiguous = uncertain[j] != uncertain[i]
    key = dt if by == "seconds" else schedule
    order = key.argsort(kind="stable")
    keys = key[order]
    rows = []
    start = 0
    while start < len(order):
        if len(rows) == MAX_LAGS:
            raise ValueError(
                "Over 4,096 distinct time lags. Choose scheduled frames to see the time ranges."
            )
        # Anchor at the smallest actual duration, never chain a series of near ties.
        low = keys[start].item()
        upper = low + low * TIME_RTOL if by == "seconds" else low
        stop = int(np.searchsorted(keys, upper, side="right"))
        take = order[start:stop]
        rows.append(
            {
                "lag": low,
                "min_s": float(dt[take].min()),
                "max_s": float(dt[take].max()),
                "pairs": len(take),
                "msd": math.fsum(squared[take]) / len(take),
                "gap_pairs": int(gaps[take].sum()),
                "skipped_t_pairs": int(skips[take].sum()),
                "uncertain_pairs": int(ambiguous[take].sum()),
            }
        )
        start = stop
    return rows


def measure_motion(w, result, request):
    exact_keys(request, {"start_frame_id", "start_label", "unit", "lag_by"}, "particle motion")
    by = request.get("lag_by")
    if by not in ("seconds", "schedule"):
        raise ValueError("Choose elapsed seconds or scheduled frames for the lag.")
    view = measure_track(w, result, request)
    p = result["provenance"]
    settings = p["tracking_settings"]
    observed = [f for f in view["frames"] if f["status"] == "observed"]
    # Match the graph's verified registration. Subtract positions before
    # scaling the two image axes, without adding a large world offset.
    positions = []
    for row in observed:
        binding = p["temporal_inputs"][row["frame"] - 1]
        registration = binding.get("registration")
        shift = registration["moving_to_reference_shift_index"] if registration else [0.0, 0.0]
        row["shift_yx"] = shift
        positions.append(np.asarray(row["centre_yx"], dtype=np.float64) + shift)
    xy = np.asarray(positions)[:, ::-1]
    spacing = view["spacing_yx"][::-1]
    for i, row in enumerate(observed):
        row["from_start"] = math.hypot(*((xy[i] - xy[0]) * spacing))
        row["step"] = None
        if i:
            prev = observed[i - 1]
            dx, dy = (xy[i] - xy[i - 1]) * spacing
            row["step"] = {
                "from_frame": prev["frame"],
                "dt_s": row["elapsed_s"] - prev["elapsed_s"],
                "skipped_t": row["t"] - prev["t"] - 1,
                "dx": float(dx),
                "dy": float(dy),
                "distance": math.hypot(dx, dy),
            }
    view.update(
        schema="loci.particle-motion/v1",
        registration=settings["registration"]["method"],
        time_declaration=settings["time_declaration"],
        lag_relative_tolerance=TIME_RTOL if by == "seconds" else 0,
        msd_unit=request["unit"] + "^2",
        lags=_lags(observed, xy, spacing, by),
    )
    check_export_notes(view["time_declaration"])
    return {**view, "motion_sha256": digest(view)}


def _steps_csv(view):
    # No free-form notes enter spreadsheet cells. Keep the notes in JSON.
    stream = io.StringIO(newline="")
    out = csv.writer(stream, lineterminator="\n")
    out.writerow(
        [
            "frame",
            "elapsed_s",
            "status",
            "source_t",
            "source_z",
            "mask_channel",
            "mask_result_id",
            "mask_revision",
            "label",
            "centre_source_x_px",
            "centre_source_y_px",
            "mask_touches_edge",
            "shift_x_px",
            "shift_y_px",
            "from_frame",
            "dt_s",
            "gap_before",
            "skipped_t",
            "uncertain_link",
            "association",
            "dx",
            "dy",
            "step_distance",
            "distance_from_start",
            "distance_unit",
            "motion_sha256",
        ]
    )
    region = view["region"]
    for frame in view["frames"]:
        cy, cx = frame.get("centre_yx", (None, None))
        sy, sx = frame.get("shift_yx", (None, None))
        step = frame.get("step") or {}
        out.writerow(
            [
                frame["frame"],
                frame["elapsed_s"],
                frame["status"],
                frame["t"],
                region["z"],
                frame.get("mask_channel"),
                frame["result_id"],
                frame["revision_hash"],
                frame["label"],
                None if cx is None else cx + region["x"],
                None if cy is None else cy + region["y"],
                frame.get("mask_touches_edge"),
                sx,
                sy,
                step.get("from_frame"),
                step.get("dt_s"),
                frame.get("gap_before"),
                step.get("skipped_t"),
                frame.get("uncertain_link"),
                frame.get("association"),
                step.get("dx"),
                step.get("dy"),
                step.get("distance"),
                frame.get("from_start"),
                view["settings"]["unit"],
                view["motion_sha256"],
            ]
        )
    return stream.getvalue().encode()


def _lags_csv(view):
    stream = io.StringIO(newline="")
    columns = [
        "lag_by",
        "lag",
        "min_s",
        "max_s",
        "pairs",
        "msd",
        "msd_unit",
        "gap_pairs",
        "skipped_t_pairs",
        "uncertain_pairs",
        "motion_sha256",
    ]
    out = csv.DictWriter(stream, fieldnames=columns, lineterminator="\n")
    out.writeheader()
    for row in view["lags"]:
        out.writerow(
            {
                **row,
                "lag_by": view["settings"]["lag_by"],
                "msd_unit": view["msd_unit"],
                "motion_sha256": view["motion_sha256"],
            }
        )
    return stream.getvalue().encode()


def _archive(view, provenance):
    files = {
        "displacements.csv": _steps_csv(view),
        "msd.csv": _lags_csv(view),
        "particle-motion.json": (canonical_json(view) + "\n").encode(),
        "provenance.json": (canonical_json(provenance) + "\n").encode(),
    }
    manifest = {
        "schema": "loci.particle-motion-archive/v1",
        "motion_sha256": view["motion_sha256"],
        "sha256": {key: hashlib.sha256(data).hexdigest() for key, data in files.items()},
        "coordinates": "Scheduled frames start at 1. T, Z, channels and pixel centres start at 0. "
        "JSON centre_yx is crop-local. CSV centres use source XY. Apply the saved translation "
        "if present, then X and Y spacing along increasing columns and rows.",
        "steps": "Each step connects consecutive observations. Distance from start is a straight "
        "line. Blanks are unavailable. Gaps are never interpolated.",
        "lags": "All observed endpoint pairs, grouped by saved seconds (relative tolerance 1e-12 "
        "from each group minimum) or scheduled frame difference. Only populated lags are listed. "
        "min_s and max_s are actual elapsed durations. MSD is the mean of squared 2D distances.",
        "flags": "Counts include pairs spanning skipped schedule slots, skipped source T indices "
        "or uncertain links. These counts can overlap.",
        "review": "Review covers the saved graph only. Pairs share one track and can overlap. "
        "These descriptive measurements do not estimate a diffusion coefficient.",
    }
    return comparison_zip({"manifest.json": (canonical_json(manifest) + "\n").encode(), **files})


def export_motion(w, request, destination):
    view, sha = publish_track(w, request, destination, "particle_motion", "motion_sha256", _archive)
    return {
        "motion_sha256": view["motion_sha256"],
        "sha256": sha,
        "frames": len(view["frames"]),
        "lags": len(view["lags"]),
    }
