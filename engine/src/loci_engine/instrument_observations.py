"""A saved view grants numeric measurements for one or two series.

Use only freshly verified Acquisition objects. Never serialize a page, an
arbitrary warning, a measurement name from free text, or a whole plate.
"""

from __future__ import annotations

import math

from . import gen5_reader
from . import instrument_plate as plates
from . import instrument_runs as runs
from . import instrument_spectra as spectra
from . import nanodrop_reader as reader
from .quantitative import integer

SCHEMA = "loci.instrument-observations/v1"
MAX_LIMIT = 100
ASSAY_DEFAULT_PAGE = 12
ASSAY_MAX_LIMIT = 24
ASSAY_MAX_OFFSET = 383
_ND_NUM = frozenset(
    {
        *(f"{p}(ng/{u}L)" for p in ("Nucleic Acid", "Corrected ") for u in "u\u00b5\u03bc"),
        "A260/A280",
        "A260/A230",
        "A260",
        "A280",
        "A230",
        "Nucleic Acid Factor",
        "Baseline Correction (nm)",
        "Baseline Absorbance",
        "Corrected %CV",
        *(f"Impurity {i} {s}" for i in (1, 2, 3) for s in ("A260", "%CV", "mM")),
    }
)
_GEN5_NUM = frozenset({"Conc/Dil", "Mean V", "Concentration"})


def _number(value):
    if type(value) not in (int, float) or not math.isfinite(value):
        raise ValueError("Expected a finite instrument value")
    return value


def _reported(items, roles):
    """Preserve the printed value. A censored result is a bound, never an estimate."""
    out = []
    allow = _GEN5_NUM if "plate" in roles else _ND_NUM
    for item in items:
        name, role, raw = item["name"], item["role"], item["value"]
        if name not in allow or role not in roles:
            continue
        column = item["column"]
        row = dict(name=name, role=role, line=item["row"], column=column, value=None, raw=raw)
        if raw is None:
            row["status"] = "omitted" if column is None else "missing"
        elif column is None or not isinstance(raw, str):
            raise ValueError("Invalid reported instrument value")
        elif name == "Concentration":
            parsed = gen5_reader._parse_concentration(raw)
            if not parsed:
                raise ValueError("Missing concentration")
            if parsed["qualifier"]:
                row.update(status="qualified", qualifier=parsed["qualifier"], bound=parsed["value"])
            else:
                row.update(status="reported", value=parsed["value"])
        else:
            row.update(status="reported", value=reader._parse_finite_float(raw))
        out.append(row)
    return out


def _cell(cell):
    source = dict(role="plate", line=cell.line, column=cell.column)
    if cell.time_ms is not None:
        source["time_ms"] = integer(cell.time_ms, "measurement time", 0, 2**53 - 1)
    if cell.state == "value" and reader._parse_finite_float(cell.token) == _number(cell.value):
        return dict(**source, status="measured", raw=cell.token, value=cell.value)
    if cell.value is None and (
        (cell.state == "missing" and cell.token == "")
        or (cell.state == "overflow" and cell.token in {"OVRFLW", "Overflow", "OVER"})
    ):
        return dict(**source, status=cell.state, raw=None, value=None)
    raise ValueError("Inconsistent plate reading")


def _plate_info(plate):
    """Use the recorded intervals and labelled grid, never the planned sampling grid."""
    source, times = plate.settings, plate.times
    layout = dict(
        rows=plate.rows,
        columns=plate.columns,
        rounds=len(times) or 1,
        orientation_warning=plate.orientation_warning,
    )
    if plate.reader == plates.GEN5:
        settings = {
            key: _number(source[key])
            for key in (
                "wavelength_nm",
                "declared_reads",
                "declared_interval_seconds",
                "declared_runtime_seconds",
            )
        }
        observed = source["actual_interval_seconds"]
        if observed is not None:
            _number(observed)
        if (
            not times
            or plate.orientation_warning
            or type(source["temperature_header_damaged"]) is not bool
        ):
            raise ValueError("Inconsistent kinetic plate")
        settings.update(
            actual_reads=len(times),
            actual_interval_seconds=observed,
            temperature_header_damaged=source["temperature_header_damaged"],
        )
        warnings = plates.gen5_warnings(times, settings)
    elif plate.reader == plates.SPARK:
        from .spark_reader import validate_signals

        validate_signals([source])
        expected = "Absorbance" if "wavelength_nm" in source else "Fluorescence"
        if times or plate.signal != expected or plate.orientation_warning:
            raise ValueError("Inconsistent endpoint signal")
        settings = dict(source)
        warnings = []
    elif plate.reader == plates.KALEIDO:
        layout.update(
            declared_rows=_number(source["declared_rows"]),
            declared_columns=_number(source["declared_columns"]),
        )
        conflict = (plate.rows, plate.columns) != (
            layout["declared_rows"],
            layout["declared_columns"],
        )
        if times or conflict is not plate.orientation_warning:
            raise ValueError("Inconsistent endpoint plate")
        warnings = [plates.ORIENTATION_WARNING] if conflict else []
        if plate.signal == "Absorbance":
            settings = dict(wavelength_nm=_number(source["wavelength_nm"]))
        elif plate.signal == "Fluorescence" and source["direction"] in {"TOP", "BOTTOM"}:
            settings = dict(
                excitation_nm=_number(source["excitation_nm"]),
                emission_nm=_number(source["emission_nm"]),
                direction=source["direction"],
            )
        else:
            raise ValueError("Unrecognized endpoint optics")
    else:
        raise ValueError("Unknown plate reader")
    return dict(
        kind="kinetic-plate" if times else "endpoint-plate",
        signal="Absorbance" if times else plate.signal,
        x_unit="s" if times else None,
        y_unit=None,
        y_basis="unspecified",
        plate=layout,
        settings=settings,
        warnings=warnings,
    )


def _address(plate, index):
    well = plate.wells[index]
    row, column = divmod(index, plate.columns)
    address = f"{chr(65 + row)}{column + 1}"
    if well.name != address or len(well.cells) != (len(plate.times) or 1):
        raise ValueError("Inconsistent plate address")
    return address


def _optics(info):
    return {
        k: v
        for k, v in info["settings"].items()
        if k in {"wavelength_nm", "excitation_nm", "emission_nm", "gain", "direction"}
    }


def assay_page(data: runs.Acquisition, view: dict, *, offset=0, limit=ASSAY_DEFAULT_PAGE) -> dict:
    """Recompute one saved fit. Only mapped wells, never codes, raw tokens or specimen links."""
    from .plate_assay import analyze

    plate = data.plate_for(view)
    if plate is None or plate.times or "assay" not in view:
        raise ValueError("Save an endpoint plate assay first.")
    assay = view["assay"]
    total = len(assay["wells"])
    integer(offset, "offset", 0, total - 1)
    integer(limit, "limit", 1, ASSAY_MAX_LIMIT)
    info = _plate_info(plate)
    result = analyze(plate, assay)
    rows = []
    for row in result["rows"][offset : offset + limit]:
        index = row["index"]
        cell = _cell(plate.wells[index].cells[0])
        # Source state and exclusion are independent. An excluded overflow
        # still has no numeric reading, and a measured zero is still zero.
        rows.append(
            {
                "well": _address(plate, index),
                "role": row["role"],
                "level": float(row["level"]) if row["level"] is not None else None,
                "omitted": row["omit"],
                "line": cell["line"],
                "column": cell["column"],
                "state": cell["status"],
                "value": cell["value"],
                "status": row["status"],
                **{key: row[key] for key in ("response", "predicted", "residual", "estimate")},
            }
        )
    fit = result["fit"]
    end = offset + len(rows)
    return {
        "schema": "loci.plate-assay-results/v1",
        "signal": info["signal"],
        "signal_index": assay["signal"],
        "optics": _optics(info),
        "orientation_warning": plate.orientation_warning,
        "signal_unit": None,
        "level_unit": assay["unit"],
        "background": assay["background"],
        "weighting": assay["weighting"],
        "omitted": sum(w["omit"] for w in assay["wells"]),
        **{key: result[key] for key in ("standards", "levels", "blanks", "blank_mean")},
        "fit_status": "available" if fit is not None else "unavailable",
        "fit": None
        if fit is None
        else {key: fit[key] for key in ("slope", "intercept", "low", "high", "rmse")},
        "sampling_unit": "well",
        "biological_replicates": None,
        "rows": rows,
        "paging": {
            "index_basis": "zero-based-assigned-well-index",
            "offset": offset,
            "limit": limit,
            "total": total,
            "has_more": end < total,
            "next_offset": end if end < total else None,
        },
    }


def plate_comparison(data: runs.Acquisition, view: dict) -> dict:
    """One saved round only. Never include a grid, free text or whole-run results."""
    from .plate_difference import direction

    plate = data.plate_for(view)
    if plate is None or "reference_group" not in view:
        raise ValueError("Save a comparison of two well groups first.")
    frame = plates.saved_frame(view)
    groups = view["groups"]
    first, reference = direction(view["reference_group"])
    info = _plate_info(plate)
    series = plate.group_summaries(groups)
    difference = plate.group_difference(groups, reference)
    selected = {}
    for key in ("1", "2"):
        omitted = set(groups[key]["omit"])
        selected[key] = {
            "wells": [
                dict(
                    well=_address(plate, i),
                    omitted=i in omitted,
                    **_cell(plate.wells[i].cells[frame]),
                )
                for i in groups[key]["wells"]
            ],
            **{scope: values[frame] for scope, values in series[key].items()},
        }
    return {
        "schema": "loci.plate-comparison/v1",
        "reader": data.identity["reader"],
        "signal": info["signal"],
        "signal_index": view.get("signal"),
        "optics": _optics(info),
        "unit": None,
        "orientation_warning": plate.orientation_warning,
        "elapsed_s": plate.times[frame] if plate.times else None,
        "round": frame + 1 if plate.times else None,
        "groups": selected,
        "group": first,
        "reference_group": reference,
        "difference": {scope: values[frame] for scope, values in difference.items()},
        "sampling_unit": "well",
        "biological_replicates": None,
        "evidence": {
            "traces": "withheld" if plate.times else "not_recorded",
            "spectrum": "not_linked",
        },
    }


def _well(plate, index, page):
    well = plate.wells[index]
    address = _address(plate, index)
    points = []
    for position in page:
        point = _cell(well.cells[position])
        point.update(index=position, x=_number(plate.times[position]), y=point.pop("value"))
        points.append(point)
    return dict(
        well=address,
        endpoint=None if plate.times else _cell(well.cells[0]),
        reported=_reported(well.reported, {"plate"}),
        calculated=[],
    ), points


def _reading(reading, index, page):
    detail = reading.detail()
    points = []
    for position in page:
        wavelength, value, line = detail["points"][position]
        points.append(
            dict(
                index=position,
                role="spectra",
                line=line,
                column=2,
                x=_number(wavelength),
                y=_number(value) if value is not None else None,
                raw=None,
                status="missing" if value is None else "measured",
            )
        )
    calculated = [
        dict(
            label=item["label"],
            state=item["state"],
            value=item["value"],
            role="spectra",
            numerator_line=item["rows"][0],
            denominator_line=item["rows"][1],
        )
        for item in detail["calculated"]
    ]
    return dict(
        reading=index + 1,
        endpoint=None,
        calculated=calculated,
        reported=_reported(detail["reported"], {"summary", "spectra"}),
    ), points


def _reaction(table, index, page, *, rdml=False):
    row = table.rows[index]
    source = dict(react_id=row.react_id, data_index=row.data_index) if rdml else dict(line=row.row)
    points = [
        dict(
            index=i,
            role=table.role,
            **source,
            **(dict(point_index=i + 1) if rdml else dict(column=i + 8)),
            x=_number(table.axis[i]),
            raw_x=table.raw_axis[i],
            y=None if row.values[i] is None else _number(row.values[i]),
            raw=row.raw_values[i],
            status="missing" if row.values[i] is None else "measured",
        )
        for i in page
    ]
    call = dict(
        name="Cq" if table.role == "amplification" else "Tm (°C)",
        role=table.role,
        **source,
        **(dict(excluded=row.excluded) if rdml else dict(column=7)),
        status=row.state,
        raw=row.raw_call,
        values=[_number(v) for v in row.calls],
    )
    return dict(
        reading=index + 1,
        well=row.well,
        endpoint=None,
        reported=[call],
        calculated=[],
        **(dict(excluded=row.excluded) if rdml else {}),
    ), points


def observations(data: runs.Acquisition, view: dict, *, offset: int, limit: int) -> dict:
    """Page each selected series independently. Cursor and zoom use the primary axis."""
    if not isinstance(data, runs.Acquisition):
        raise ValueError("Expected a verified instrument run")
    integer(offset, "offset", 0, reader.MAX_POINTS_PER_TRACE - 1)
    integer(limit, "limit", 1, MAX_LIMIT)
    lengths = data.identity["lengths"]
    plate = data.plate_for(view)
    table = data.fluorescence.tables[view["trace"]] if data.fluorescence else None
    if table:
        instrument = dict(
            kind="rdml" if data.fluorescence.document else "rdes",
            signal="Fluorescence",
            trace=table.role,
            x_unit="cycle" if table.role == "amplification" else "°C",
            y_unit=None,
            y_basis="as reported",
            plate=None,
            settings={},
            warnings=[],
        )
        if data.fluorescence.document:
            instrument["source_positions"] = {
                "react_id": "recorded-well-id",
                "data_index": "one-based-within-react",
                "point_index": "one-based-within-trace",
            }
        key = "reading"
    elif plate:
        instrument = _plate_info(plate)
        if "signal" in view:
            instrument["signal_number"] = view["signal"]
        key = "well"
    else:
        trace = "spectra" in data.identity["members"]
        instrument = dict(
            kind="spectra" if trace else "summary",
            signal="Absorbance" if trace else None,
            x_unit="nm" if trace else None,
            y_unit=None,
            y_basis=spectra.BASIS if trace else None,
            plate=None,
            settings={},
            warnings=[],
        )
        key = "reading"

    series = []
    for label, index in (("selected", view["reading"]), ("comparison", view["compare"])):
        if index is None:
            continue
        total = len(table.axis) if table else lengths[index]
        page = range(offset, min(offset + limit, total))
        if table:
            item, points = _reaction(table, index, page, rdml=bool(data.fluorescence.document))
        elif plate:
            item, points = _well(plate, index, page)
        else:
            item, points = _reading(data.readings[index], index, page)
        more = page.stop < total
        item.update(
            selection=label,
            trace=dict(
                total=total, points=points, has_more=more, next_offset=page.stop if more else None
            ),
        )
        series.append(item)

    def x(i):
        if table:
            return _number(table.axis[i])
        return _number(plate.times[i] if plate else data.readings[view["reading"]].points[i][0])

    cursor, zoom, unit = view["cursor"], view["window"], instrument["x_unit"]
    more = any(item["trace"]["has_more"] for item in series)
    return dict(
        schema=SCHEMA,
        reader=data.identity["reader"],
        instrument=instrument,
        series=series,
        selection=dict(
            primary=series[0][key],
            comparison=series[1][key] if len(series) == 2 else None,
            cursor=None
            if cursor is None
            else dict(
                index=cursor,
                x=x(cursor),
                unit=unit,
                **({"raw_x": table.raw_axis[cursor]} if table else {}),
            ),
            zoom=None
            if zoom is None
            else dict(
                indices=zoom,
                x=[x(i) for i in zoom],
                unit=unit,
                **({"raw_x": [table.raw_axis[i] for i in zoom]} if table else {}),
            ),
        ),
        paging=dict(
            index_basis="zero-based-point-index",
            offset=offset,
            limit=limit,
            has_more=more,
            next_offset=offset + limit if more else None,
        ),
    )
