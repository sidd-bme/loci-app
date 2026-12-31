"""Export a pinned instrument comparison and replay it against the original run."""

from __future__ import annotations

import hashlib
import io
import zipfile
from contextlib import ExitStack
from pathlib import Path

from . import instrument_runs as runs
from .file_fingerprint import open_input, signature
from .instrument_tables import tables
from .json_export import _validated_destination, comparison_zip, publish_bytes
from .models import ENGINE_VERSION
from .research_project import canonical_json, parse_json
from .trace_difference import FILENAME, difference_table, recorded_page

SCHEMA = "loci.instrument-comparison/v1"
MAX_BYTES = 24 * 1024 * 1024
MAX_MANIFEST = 64 * 1024
INVALID = "Select an intact Loci instrument comparison ZIP."
DIFFERENT = "This comparison could not be reproduced. Check the file, source run and Loci version."


def _sha(raw):
    return hashlib.sha256(raw).hexdigest()


def _zip(files):
    return comparison_zip(files, limit=MAX_BYTES)


def _spectra(page):
    files = tables(page, withhold_text=True)
    view = page["view"]
    series, observations = [], []
    for key, index in (("current", view["reading"]), ("comparison", view["compare"])):
        if index is None:
            continue
        entry = page[key]
        series.append((f"Reading {index + 1}", entry["points"]))
        observations.append(
            {
                "reading": index + 1,
                "summary_line": entry["summary_row"],
                "spectrum_start_line": entry["spectrum_row"],
                "basis": entry["basis"],
                "points": entry["length"],
                "missing": sum(p[1] is None for p in entry["points"]),
                # Do not put arbitrary heading text into a shareable report.
                "wavelength_calibration": [
                    {
                        "line": line,
                        "value": value,
                        "field": name
                        if name in {"Shift", "261S", "362S", "484S", "529S", "823S"}
                        else None,
                    }
                    for name, value, line in entry["calibration"]
                ],
            }
        )
    primary = series[0][1]
    if primary:
        from .trace_figure import trace_figure

        lo, hi = view["window"] or (0, len(primary) - 1)
        cursor = None if view["cursor"] is None else primary[view["cursor"]][0]
        images, figure = trace_figure(
            series,
            (primary[lo][0], primary[hi][0]),
            cursor,
            x_title="Wavelength (nm)",
            y_title="Absorbance (10 mm basis)",
        )
        files.update(images)
    else:
        figure = {"omitted": "Summary only. No spectrum was supplied."}
    return files, {
        "observations": observations,
        "figure": figure,
        "method": "Exact exported wavelengths only. "
        "Divide A260 by A280 or A230 only for a positive denominator. "
        "No additional baseline correction.",
        "scope": "All rows of the selected readings. "
        "A zoom limits the figure, not the tables or ratios. "
        "Reading, source line and column numbers start at 1. "
        "Saved view indices start at 0, with both window endpoints included.",
        "omissions": "Raw files, paths, sample names, timestamps, "
        "free-text results and unrecognized calibration headings are excluded. "
        "Omitted columns and missing values remain distinct.",
        "csv_text": "A leading apostrophe is added to spreadsheet-sensitive text. "
        "Remove one such prefix to recover the original.",
    }


def _build(data, view, revision, *, include_trace_difference=True):
    page = data.page(view, index=False)
    if data.fluorescence is not None:
        from .rdes_export import rdes_files

        files, analysis = rdes_files(data.fluorescence, view)
    elif data.plate is not None:
        from .plate_export import plate_files

        files, analysis = plate_files(
            data.plate_for(view),
            view,
            page["plate"].get("groups"),
            page["plate"].get("difference"),
            page["plate"].get("assay"),
        )
    else:
        files, analysis = _spectra(page)
    if (
        include_trace_difference
        and view["compare"] is not None
        and data.plate is None
        and "trace_difference" in recorded_page(data, page)
    ):
        files[FILENAME], analysis["trace_difference"] = difference_table(page)
    manifest = {
        "schema": SCHEMA,
        "engine_version": ENGINE_VERSION,
        "run": data.sha256,
        "reader": page["reader"],
        "revision": revision,
        "members": page["members"],
        "view": view,
        "view_sha256": page["view_sha256"],
        **analysis,
        "files": {name: {"bytes": len(raw), "sha256": _sha(raw)} for name, raw in files.items()},
    }
    encoded = (canonical_json(manifest) + "\n").encode()
    if len(encoded) > MAX_MANIFEST:
        raise ValueError("The comparison metadata is too large to export.")
    archive = _zip({"manifest.json": encoded, **files})
    figure = analysis["figure"]
    trace_missing = figure.get("trace", {}).get("omitted")
    groups_missing = figure.get("group_means", {}).get("omitted")
    omissions = [
        f"{label} {reason}"
        for label, reason in (
            ("No calibration plot.", figure.get("calibration", {}).get("omitted")),
            ("No trace.", trace_missing),
            ("No group plot.", groups_missing),
            ("No difference plot.", figure.get("difference", {}).get("omitted")),
        )
        if reason
    ]
    return archive, {
        "schema": SCHEMA,
        "sha256": data.sha256,
        "revision": revision,
        "view": view,
        "view_sha256": page["view_sha256"],
        "archive_sha256": _sha(archive),
        "bytes": len(archive),
        "files": manifest["files"],
        "figure_omitted": " ".join(omissions) or figure.get("omitted"),
    }


def _guard(project, data, saved, revision):
    record = runs._saved(project, data.sha256, revision)["data"]
    if record["view"] != saved or record["private_files"] != data.files:
        raise ValueError("The run changed during export. Reopen it from the study.")
    data.check()


def export(project, run, revision, destination, *, expected_view=None):
    target = _validated_destination(project, destination, ".zip")
    data, saved = runs.load(project, run, revision)
    if (
        expected_view is not None
        and runs._sha(expected_view) != runs._public(data.identity, saved)["view_sha256"]
    ):
        raise ValueError("Save this view before exporting the comparison.")
    archive, receipt = _build(data, saved, revision)
    publish_bytes(target, archive, before_publish=lambda: _guard(project, data, saved, revision))
    return {**receipt, "action": "export"}


def _valid_members(names):
    if FILENAME in names and len(names) > 6:
        return len(names) == 7 and set(names) == {
            "manifest.json",
            "measurements.csv",
            "reported.csv",
            "calculated.csv",
            "figure.svg",
            "figure.png",
            FILENAME,
        }
    # Large grouped kinetic exports add only these exact figure pairs. A plot
    # can be absent if no values are visible. Replay verifies every byte.
    if "assay.json" in names:
        expected = {
            "manifest.json",
            "plate.svg",
            "measurements.csv",
            "assay.json",
            "assay.csv",
            "specimens.csv",
        }
        if "calibration.svg" in names:
            expected.add("calibration.svg")
        if "groups.csv" in names:
            expected.add("groups.csv")
            if "difference.csv" in names:
                expected.add("difference.csv")
        return len(names) == len(expected) and set(names) == expected
    if len(names) <= 6:
        return True
    if len(names) > 11 + ("interval.csv" in names) or len(set(names)) != len(names):
        return False
    expected = {"manifest.json", "plate.svg", "measurements.csv", "groups.csv"}
    if "interval.csv" in names:
        expected.add("interval.csv")
    stems = ["figure", "groups"]
    if "difference.csv" in names:
        expected.add("difference.csv")
        stems.append("difference")
    for stem in stems:
        if stem + ".svg" in names:
            expected.update({stem + ".svg", stem + ".png"})
    return set(names) == expected


def _request(raw):
    """Read only bounded replay parameters. Never extract or trust archive content."""
    # Bound central directory allocation before constructing ZipInfo objects.
    if raw.count(b"PK\x01\x02") > 32:
        raise ValueError(INVALID)
    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as z:
            info = z.getinfo("manifest.json")
            if (
                not _valid_members(z.namelist())
                or info.compress_type != zipfile.ZIP_STORED
                or info.flag_bits
                or not 0 < info.file_size == info.compress_size <= MAX_MANIFEST
            ):
                raise ValueError(INVALID)
            manifest = parse_json(z.read(info).decode("utf-8"))
        if (
            manifest["schema"] != SCHEMA
            or type(manifest["revision"]) is not int
            or not 1 <= manifest["revision"] <= 2**53 - 1
        ):
            raise ValueError(INVALID)
        # Older paired ZIPs lack the derived table. This selects only a replay
        # format. The regenerated archive must still match every original byte.
        return (
            runs._sha(manifest["run"]),
            manifest["view"],
            manifest["revision"],
            "trace_difference" in manifest,
        )
    except (
        ValueError,
        TypeError,
        KeyError,
        RuntimeError,
        OverflowError,
        RecursionError,
        OSError,
        zipfile.BadZipFile,
    ) as e:
        raise ValueError(INVALID) from e


def verify(project, run, revision, source, *, expected_archive=None):
    """Use current linked originals and the archived view, even after a new pin or relink."""
    path = Path(source)
    with ExitStack() as stack:
        stream, before = open_input(stack, path, MAX_BYTES)
        raw = stream.read(before[2] + 1)
        if len(raw) != before[2] or signature(path, MAX_BYTES) != before:
            raise ValueError(INVALID)
    if expected_archive is not None and runs._sha(expected_archive) != _sha(raw):
        raise ValueError("The ZIP does not match the supplied export receipt.")
    identity, view, exported_revision, has_difference = _request(raw)
    if identity != run:
        raise ValueError("This file belongs to a different instrument run.")
    data, saved = runs.load(project, run, revision)
    runs.validate_selection(data.identity, view)
    expected, receipt = _build(
        data, view, exported_revision, include_trace_difference=has_difference
    )
    if raw != expected:
        raise ValueError(DIFFERENT)
    _guard(project, data, saved, revision)
    if signature(path, MAX_BYTES) != before:
        raise ValueError(INVALID)
    return {
        **receipt,
        "action": "verify",
        "current_revision": revision,
        "receipt_matched": expected_archive is not None,
        "matches_saved_view": view == saved,
    }
