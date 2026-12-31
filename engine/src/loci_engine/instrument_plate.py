"""Reconcile physical plate addresses, exported signals and source coordinates.

Published studies keep only a hash-bound view. Reading a plate rebuilds the
complete measured grid once, then supplies exact source cells for selected
wells. A grid frame is a recorded measurement round, not a resampling.
"""

from __future__ import annotations

from dataclasses import dataclass
from functools import cached_property

from . import gen5_reader, kaleido_reader

GEN5 = "gen5-kinetic/1"
KALEIDO = "kaleido-endpoint/1"
SPARK = "spark-endpoint/1"
SPARK_SOFTWARE = "SparkControl V2.3"
READERS = (GEN5, KALEIDO, SPARK)


def saved_frame(view):
    """The cursor or, with no cursor, the first visible round. Endpoints use frame 0."""
    return view["cursor"] if view["cursor"] is not None else (view["window"] or [0])[0]


@dataclass(frozen=True, slots=True)
class Cell:
    line: int
    column: int
    token: str
    value: float | None
    state: str
    time_ms: int | None = None

    def record(self):
        return {
            "row": self.line,
            "column": self.column,
            "raw": self.token,
            "value": self.value,
            "state": self.state,
            **({"time_ms": self.time_ms} if self.time_ms is not None else {}),
        }


@dataclass(frozen=True)
class Well:
    name: str
    label_id: str | None
    times: tuple[int, ...]
    cells: list[Cell]
    reported: list[dict]

    @property
    def points(self):
        if not self.times:
            return []
        return [(t, c.value, c.line) for t, c in zip(self.times, self.cells, strict=True)]

    def label(self):
        return {
            "sample": self.name,
            "well_id": self.label_id,
            **({} if self.times else {"endpoint": self.cells[0].record()}),
            "timestamp": "",
            "summary_row": None,
            "spectrum_row": None,
            "length": len(self.times),
            "reported_overview": None,
        }

    def endpoint(self):
        return {"well": self.name, **self.cells[0].record()}

    def detail(self):
        return {
            **self.label(),
            "basis": None,
            "calibration": [],
            "points": self.points,
            "cells": [c.record() for c in self.cells],
            "reported": self.reported,
            "calculated": [],
        }


@dataclass(frozen=True)
class Plate:
    reader: str
    rows: int
    columns: int
    wells: list[Well]
    signal: str
    settings: dict
    warnings: list[str]
    orientation_warning: bool = False

    @property
    def times(self):
        return self.wells[0].times

    @cached_property
    def interval_summaries(self):
        from .plate_interval import interval_reader

        return interval_reader(self.wells)

    @cached_property
    def group_summaries(self):
        from .plate_groups import group_reader

        return group_reader(self.wells)

    @cached_property
    def group_difference(self):
        from .plate_difference import difference_reader

        return difference_reader(self.wells)

    @cached_property
    def limits(self):
        low = high = None
        for well in self.wells:
            for cell in well.cells:
                x = cell.value
                if x is not None:
                    low = x if low is None else min(low, x)
                    high = x if high is None else max(high, x)
        return [low, high] if low is not None else None

    def grid(self):
        # Only the first read needs the frame buffer. No private annotations
        # enter the numeric map. JSON null is missing, never overflow or zero.
        return [
            [c.value if c.state != "overflow" else "overflow" for c in frame]
            for frame in zip(*(w.cells for w in self.wells), strict=True)
        ]

    def page(self, *, index: bool):
        return {
            "rows": self.rows,
            "columns": self.columns,
            "signal": self.signal,
            "unit": None,
            "settings": {"software": SPARK_SOFTWARE, **self.settings}
            if self.reader == SPARK
            else self.settings,
            "warnings": self.warnings,
            "orientation_warning": self.orientation_warning,
            "times": list(self.times),
            "limits": self.limits,
            "grid": self.grid() if index else None,
        }


def _names(rows, columns):
    for i in range(rows):
        for j in range(1, columns + 1):
            yield f"{chr(65 + i)}{j}"


def _reported(name, value, row, column):
    return {
        "role": "plate",
        "name": name,
        "value": None if value is None else str(value),
        "row": row,
        "column": column,
    }


ORIENTATION_WARNING = (
    "Check orientation. Both labelled grids show 16 rows × 24 columns. The header reports 24 × 16."
)


def gen5_warnings(times, settings):
    """Only controlled protocol descriptions, shared by the desktop and numeric reads."""
    warnings = []
    count = settings["declared_reads"]
    interval = settings["declared_interval_seconds"]
    runtime = settings["declared_runtime_seconds"]
    observed = settings["actual_interval_seconds"]
    if len(times) != count or (len(times) > 1 and observed != interval):
        cadence = (
            f" every {observed} s"
            if observed
            else (" at uneven intervals" if len(times) > 1 else "")
        )
        warnings.append(
            f"{len(times)} recorded{cadence}. Protocol lists {count} every {interval} s."
        )
    if times[-1] > runtime:
        warnings.append(f"Last reading at {times[-1]} s exceeds the programmed {runtime} s.")
    if settings["temperature_header_damaged"]:
        warnings.append("Damaged temperature heading. All temperature cells are empty.")
    return warnings


def _gen5(data: bytes):
    source = gen5_reader.parse_gen5(data)
    run, protocol = source["kinetic"], source["protocol"]
    positions = {item["well"]: item["column"] for item in run["well_columns"]}
    frames = run["frames"]
    times = tuple(f["elapsed_seconds"] for f in frames)
    wells = []
    for name in _names(8, 12):
        column = positions[name]
        i = column - 3  # time and temperature precede the 96 physical wells
        cells = [
            Cell(f["line"], column, f["tokens"][i], f["values"][i], f["states"][i]) for f in frames
        ]
        layout = source["layout"]["wells"][name]
        result = source["vendor_results"]["wells"][name]
        concentration = result["concentration"]
        fields = [
            _reported("Well ID", layout["well_id"], layout["well_id_line"], layout["column"]),
            _reported(
                "Conc/Dil", layout["conc_dil_raw"], layout["conc_dil_line"], layout["column"]
            ),
            _reported("Mean V", result["mean_v_raw"], result["mean_v_line"], result["column"]),
            _reported(
                "Concentration",
                concentration and concentration["raw"],
                result["concentration_line"],
                result["column"],
            ),
        ]
        wells.append(Well(name, layout["well_id"], times, cells, fields))
    settings = {
        "software": "Gen5 " + source["metadata"]["software_version"],
        "wavelength_nm": run["wavelength_nm"],
        "read_speed": protocol["read_speed"],
        "declared_reads": protocol["declared_reads"],
        "declared_interval_seconds": protocol["declared_interval_seconds"],
        "declared_runtime_seconds": protocol["declared_runtime_seconds"],
        "actual_interval_seconds": run["timing"]["actual_interval_seconds"],
        "temperature_header_damaged": run["temperature_header_damaged"],
        "temperatures": [f["temperature"] for f in frames],
        "curve_reported": source["curve_footnote"]["present"],
    }
    return Plate(GEN5, 8, 12, wells, "Absorbance", settings, gen5_warnings(times, settings))


def _kaleido(data: bytes):
    source = kaleido_reader.parse_kaleido(data)
    rows, columns = source["rows"], source["columns"]
    wells = []
    for index, name in enumerate(_names(rows, columns)):
        r, c = divmod(index, columns)
        state = source["states"][r][c]
        cell = Cell(
            source["source_lines"][r],
            c + 2,
            source["tokens"][r][c],
            source["values"][r][c],
            "value" if state == "measured" else state,
        )
        wells.append(Well(name, None, (), [cell], []))
    settings = {
        "software": source["software_version"],
        "declared_rows": source["declared_rows"],
        "declared_columns": source["declared_columns"],
    }
    if source["signal_kind"] == "absorbance":
        settings["wavelength_nm"] = source["excitation_nm"]
    else:
        settings.update(
            excitation_nm=source["excitation_nm"],
            emission_nm=source["emission_nm"],
            direction=source["direction"],
        )
    conflict = source["dimensions_reversed"]
    warnings = [ORIENTATION_WARNING] if conflict else []
    return Plate(
        KALEIDO,
        rows,
        columns,
        wells,
        source["signal_kind"].capitalize(),
        settings,
        warnings,
        conflict,
    )


def _spark(data: bytes):
    from .spark_reader import parse_spark

    result = []
    for block in parse_spark(data):
        settings = block.settings
        signal = "Absorbance" if "wavelength_nm" in settings else "Fluorescence"
        wells = [
            Well(name, None, (), [Cell(c.line, 2, c.token, c.value, c.state, c.time_ms)], [])
            for name, c in zip(_names(8, 12), block.cells, strict=True)
        ]
        result.append(Plate(SPARK, 8, 12, wells, signal, settings, []))
    return tuple(result)


def recognize(data: bytes) -> tuple[Plate, ...]:
    start = data[:256].removeprefix(b"\xef\xbb\xbf").lstrip(b"\r\n")
    if start.startswith(b"Software Version\t"):
        return (_gen5(data),)
    if start.startswith((b"EnSight Results from", b"Results for ", b"Results for\xc2\xa0")):
        return (_kaleido(data),)
    if start.startswith(b"Method name:"):
        return _spark(data)
    return ()


def validate_shape(reader, lengths):
    if reader == GEN5:
        if (
            len(lengths) != 96
            or not 1 <= lengths[0] <= gen5_reader.MAX_WELL_FRAMES // 96
            or len(set(lengths)) != 1
        ):
            raise ValueError("Invalid kinetic plate dimensions")
    elif reader in (KALEIDO, SPARK):
        sizes = (96,) if reader == SPARK else (96, 384)
        if len(lengths) not in sizes or any(lengths):
            raise ValueError("Invalid endpoint plate dimensions")
    else:
        raise ValueError("Unsupported plate reader")
