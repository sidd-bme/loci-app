"""Static white-background SVG maps for 96-well and 384-well instrument plates."""

from __future__ import annotations

import math
import xml.etree.ElementTree as ET

_SIZES = frozenset({(8, 12), (16, 24)})
_SIGNALS = frozenset({"Absorbance", "Fluorescence", "Luminescence"})
_STATES = frozenset({"value", "missing", "overflow"})

_LOW_RGB = (0xE4, 0xF1, 0xEE)  # #e4f1ee
_HIGH_RGB = (0x00, 0x63, 0x6A)  # #00636a
_MID_HEX = "#72aaac"

_INK, _MUTED, _SECOND = "#202425", "#4f5856", "#006d78"
_BORDER, _RULE, _WELL_EDGE, _MISSING_EDGE = "#cdd4d2", "#e3e7e5", "#b8c4c1", "#8a9492"
_OVERFLOW_BG, _OVERFLOW_INK = "#f9ebe6", "#8f3b22"
_WARN_BG, _WARN_BORDER, _WARN_INK, _WARN_ICON = "#fdf3e1", "#b86b11", "#5c3104", "#8a4b08"
_WARNING_TEXT = "Check orientation. Header and grid disagree."

_WIDTH, _FRAME_X, _FRAME_W = 720, 54, 636
_GRID_X, _GRID_W, _GRID_H, _FRAME_PAD_Y = 60, 624, 416, 6
_FRAME_H = _GRID_H + 2 * _FRAME_PAD_Y


def _el(parent: ET.Element, tag: str, text: str | None = None, **attrs: object) -> ET.Element:
    attrib = {
        k.replace("_", "-"): f"{v:g}" if isinstance(v, float) else str(v)
        for k, v in attrs.items()
        if v is not None
    }
    node = ET.SubElement(parent, tag, attrib)
    if text is not None:
        node.text = text
    return node


def _finite_number(value: object, label: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError(f"{label} must be a finite number.")
    return 0.0 if value == 0 else float(value)


def _validate_limits(limits: object) -> tuple[float, float]:
    if not isinstance(limits, tuple) or len(limits) != 2:
        raise ValueError("limits must be a (low, high) tuple of finite numbers.")
    low = _finite_number(limits[0], "limits[0]")
    high = _finite_number(limits[1], "limits[1]")
    if low > high:
        raise ValueError("limits low value must not exceed high value.")
    return low, high


def plate_color(value: float, limits: tuple[float, float]) -> str:
    """Map a finite measurement linearly from #e4f1ee to #00636a over limits."""
    val = _finite_number(value, "value")
    low, high = _validate_limits(limits)
    if not low <= val <= high:
        raise ValueError("value must fall within limits.")
    if low == high:
        t = 0.5
    else:
        span = high - low
        raw = (
            (val - low) / span
            if math.isfinite(span)
            else (val * 0.5 - low * 0.5) / (high * 0.5 - low * 0.5)
        )
        t = min(1.0, max(0.0, raw))
    r, g, b = (round(a + (c - a) * t) for a, c in zip(_LOW_RGB, _HIGH_RGB, strict=True))
    return f"#{r:02x}{g:02x}{b:02x}"


def _well_coord(index: int, columns: int) -> str:
    row, col = divmod(index, columns)
    return f"{chr(65 + row)}{col + 1}"


def _format_time(elapsed_seconds: int | None) -> str:
    if elapsed_seconds is None:
        return "Endpoint"
    if elapsed_seconds < 60:
        return f"Elapsed {elapsed_seconds} s"
    minutes, seconds = divmod(elapsed_seconds, 60)
    hours, minutes = divmod(minutes, 60)
    clock = f"{hours}:{minutes:02d}:{seconds:02d}" if hours else f"{minutes}:{seconds:02d}"
    return f"Elapsed {clock} ({elapsed_seconds} s)"


def _format_scale_pair(low: float, high: float) -> tuple[str, str]:
    lo = 0.0 if low == 0 else low
    hi = 0.0 if high == 0 else high
    for digits in (6, 7, 9, 12, 15, 17):
        left, right = format(lo, f".{digits}g"), format(hi, f".{digits}g")
        if left != right:
            return left, right
    return repr(lo), repr(hi)


def _validate_inputs(
    *,
    rows: int,
    columns: int,
    cells: list[dict],
    limits: tuple[float, float] | None,
    selected: int,
    compare: int | None,
    signal: str,
    elapsed_seconds: int | None,
    orientation_warning: bool,
) -> tuple[list[tuple[str, float | None]], tuple[float, float] | None]:
    if type(rows) is not int or type(columns) is not int or (rows, columns) not in _SIZES:
        raise ValueError("Plate dimensions must be 8x12 (96-well) or 16x24 (384-well).")
    total = rows * columns
    if not isinstance(cells, list) or len(cells) != total:
        raise ValueError(f"cells must be a list of length {total}.")
    if type(selected) is not int or not 0 <= selected < total:
        raise ValueError("selected must be a valid zero-based well index.")
    if compare is not None and (type(compare) is not int or not 0 <= compare < total):
        raise ValueError("compare must be None or a valid zero-based well index.")
    if compare == selected:
        raise ValueError("compare must differ from selected.")
    if type(signal) is not str or signal not in _SIGNALS:
        raise ValueError("signal must be Absorbance, Fluorescence or Luminescence.")
    if elapsed_seconds is not None and (type(elapsed_seconds) is not int or elapsed_seconds < 0):
        raise ValueError("elapsed_seconds must be None or a nonnegative integer.")
    if type(orientation_warning) is not bool:
        raise ValueError("orientation_warning must be a boolean.")

    lims = None if limits is None else _validate_limits(limits)
    parsed: list[tuple[str, float | None]] = []
    for i, cell in enumerate(cells):
        if not isinstance(cell, dict) or "state" not in cell or "value" not in cell:
            raise ValueError(f"Cell {i} must be a dict with 'state' and 'value' keys.")
        state = cell["state"]
        if type(state) is not str or state not in _STATES:
            raise ValueError(f"Cell {i} has an unsupported state.")
        raw_val = cell["value"]
        if state == "value":
            if lims is None:
                raise ValueError("limits must be provided when finite well values are present.")
            val = _finite_number(raw_val, f"cells[{i}]['value']")
            if not lims[0] <= val <= lims[1]:
                raise ValueError(f"Cell {i} value lies outside limits.")
            parsed.append((state, val))
        else:
            if raw_val is not None:
                raise ValueError(f"Cell {i} with state {state!r} must have value None.")
            parsed.append((state, None))
    return parsed, lims


def _add_defs(svg: ET.Element, *, need_gradient: bool, need_overflow: bool) -> None:
    if not need_gradient and not need_overflow:
        return
    defs = _el(svg, "defs")
    if need_gradient:
        grad = _el(defs, "linearGradient", id="plate-scale", x1="0%", y1="0%", x2="100%", y2="0%")
        _el(grad, "stop", offset="0%", stop_color="#e4f1ee")
        _el(grad, "stop", offset="100%", stop_color="#00636a")
    if need_overflow:
        pat = _el(
            defs,
            "pattern",
            id="plate-overflow",
            width=6,
            height=6,
            patternUnits="userSpaceOnUse",
            patternTransform="rotate(45)",
        )
        _el(pat, "rect", width=6, height=6, fill=_OVERFLOW_BG)
        _el(pat, "line", x1=3, y1=0, x2=3, y2=6, stroke=_OVERFLOW_INK, stroke_width=1.2)


def _add_warning_banner(svg: ET.Element) -> None:
    banner = _el(svg, "g", data_role="orientation-warning")
    _el(
        banner,
        "rect",
        x=_FRAME_X,
        y=70,
        width=_FRAME_W,
        height=32,
        rx=6,
        fill=_WARN_BG,
        stroke=_WARN_BORDER,
        stroke_width=1,
    )
    _el(
        banner,
        "polygon",
        points="72,78 80,93 64,93",
        fill="none",
        stroke=_WARN_ICON,
        stroke_width=1.5,
        stroke_linejoin="round",
    )
    _el(
        banner,
        "line",
        x1=72,
        y1=83,
        x2=72,
        y2=88,
        stroke=_WARN_ICON,
        stroke_width=1.5,
        stroke_linecap="round",
    )
    _el(banner, "circle", cx=72, cy=90.6, r=0.9, fill=_WARN_ICON)
    _el(banner, "text", _WARNING_TEXT, x=89, y=90, fill=_WARN_INK, font_size=12.5, font_weight=600)


def _well_symbol(parent, x, y, *, size, state, role=None, color="#e4f1ee"):
    """Use the same marks in the grid and key, including print outlines."""
    large = size == 96
    radius, ring = {96: (17.5, 21.5), 384: (8.5, 11), 0: (5.5, 8.5)}[size]
    circle = dict(cx=x, cy=y, r=radius)
    if state == "overflow":
        _el(
            parent,
            "circle",
            **circle,
            fill="url(#plate-overflow)",
            stroke=_OVERFLOW_INK,
            stroke_width=1.1,
        )
    elif state == "missing":
        _el(
            parent,
            "circle",
            **circle,
            fill="#ffffff",
            stroke=_MISSING_EDGE,
            stroke_width=1,
            stroke_dasharray="3.5 2.5" if large else "2.5 2",
        )
    else:
        _el(parent, "circle", **circle, fill=color, stroke=_WELL_EDGE, stroke_width=0.75)
    if role == "current":
        _el(
            parent,
            "circle",
            cx=x,
            cy=y,
            r=ring,
            fill="none",
            stroke=_INK,
            stroke_width=2.4 if large else 2,
            data_outline=role,
        )
    elif role == "compare":
        _el(
            parent,
            "rect",
            x=x - ring,
            y=y - ring,
            width=ring * 2,
            height=ring * 2,
            rx=5 if large else 3,
            fill="none",
            stroke=_SECOND,
            stroke_width=2 if large else 1.6,
            stroke_dasharray="5 3" if large else "3.5 2",
            data_outline=role,
        )


def _add_footer(
    svg: ET.Element,
    *,
    footer_y: int,
    limits: tuple[float, float] | None,
    selected_coord: str,
    compare_coord: str | None,
    has_missing: bool,
    has_overflow: bool,
) -> None:
    scale_g = _el(svg, "g", data_role="scale")
    _el(
        scale_g, "text", "Scale", x=_FRAME_X, y=footer_y, fill=_MUTED, font_size=11, font_weight=600
    )
    bar_w = 216
    if limits is None:
        _el(
            scale_g,
            "text",
            "No finite values",
            x=_FRAME_X,
            y=footer_y + 24,
            fill=_MUTED,
            font_size=11.5,
        )
    else:
        constant = limits[0] == limits[1]
        _el(
            scale_g,
            "rect",
            x=_FRAME_X,
            y=footer_y + 10,
            width=bar_w,
            height=12,
            rx=2,
            fill=_MID_HEX if constant else "url(#plate-scale)",
            stroke=_WELL_EDGE,
            stroke_width=0.8,
        )
        if constant:
            labels = [(f"{limits[0]:.6g} (constant)", _FRAME_X, "start")]
        else:
            lo, hi = _format_scale_pair(*limits)
            labels = [(lo, _FRAME_X, "start"), (hi, _FRAME_X + bar_w, "end")]
        size = 9 if sum(len(label) for label, _, _ in labels) > 26 else 11.5
        for label, x, align in labels:
            _el(
                scale_g,
                "text",
                label,
                x=x,
                y=footer_y + 38,
                fill=_INK,
                font_size=size,
                text_anchor=align,
            )

    key_g = _el(svg, "g", data_role="key")
    _el(key_g, "text", "Key", x=306, y=footer_y, fill=_MUTED, font_size=11, font_weight=600)
    items = [("current", f"Current {selected_coord}")]
    if compare_coord is not None:
        items.append(("compare", f"Compare {compare_coord}"))
    if has_missing:
        items.append(("missing", "Missing"))
    if has_overflow:
        items.append(("overflow", "Overflow"))

    cols, rows = (306, 502), (footer_y + 18, footer_y + 42)
    for idx, (kind, label) in enumerate(items):
        ix, iy = cols[idx % 2], rows[idx // 2]
        cx = ix + 9
        _well_symbol(key_g, cx, iy, size=0, state=kind, role=kind)
        _el(key_g, "text", label, x=ix + 26, y=iy + 4, fill=_INK, font_size=11.5)


def signal_title(signal, wavelengths):
    if (
        not isinstance(wavelengths, tuple)
        or len(wavelengths) > 2
        or any(
            type(w) not in (float, int) or not 0 < w <= 99_999 or len(str(w)) > 12
            for w in wavelengths
        )
    ):
        raise ValueError("Use recorded wavelengths in nm.")
    wavelengths = tuple(int(w) if int(w) == w else w for w in wavelengths)
    if not wavelengths:
        return signal
    if len(wavelengths) == 1 and signal == "Absorbance":
        return f"{signal} at {wavelengths[0]} nm"
    if len(wavelengths) == 2 and signal == "Fluorescence":
        return f"{signal} (Ex {wavelengths[0]} nm, Em {wavelengths[1]} nm)"
    raise ValueError("Wavelengths do not match the signal.")


def plate_svg(
    *,
    rows: int,
    columns: int,
    cells: list[dict],
    limits: tuple[float, float] | None,
    selected: int,
    compare: int | None,
    signal: str,
    elapsed_seconds: int | None,
    orientation_warning: bool = False,
    wavelengths: tuple[float, ...] = (),
    signal_number: int | None = None,
    gain: int | None = None,
) -> bytes:
    """Render a deterministic white-background SVG for a 96-well or 384-well plate."""
    parsed, lims = _validate_inputs(
        rows=rows,
        columns=columns,
        cells=cells,
        limits=limits,
        selected=selected,
        compare=compare,
        signal=signal,
        elapsed_seconds=elapsed_seconds,
        orientation_warning=orientation_warning,
    )
    has_missing = any(state == "missing" for state, _ in parsed)
    has_overflow = any(state == "overflow" for state, _ in parsed)

    col_label_y = 122 if orientation_warning else 82
    frame_y = 132 if orientation_warning else 92
    grid_y = frame_y + _FRAME_PAD_Y
    footer_y = frame_y + _FRAME_H + 24
    height = footer_y + 66

    selected_coord = _well_coord(selected, columns)
    compare_coord = None if compare is None else _well_coord(compare, columns)

    root_attrs = {
        "xmlns": "http://www.w3.org/2000/svg",
        "viewBox": f"0 0 {_WIDTH} {height}",
        "width": f"{_WIDTH / 100:.2f}in",
        "height": f"{height / 100:.2f}in",
        "fill": _INK,
        "font-family": "Aileron, Arial, sans-serif",
        "font-size": "12",
        "role": "img",
        "aria-label": f"{signal} {rows * columns}-well plate",
        "data-rows": str(rows),
        "data-columns": str(columns),
        "data-signal": signal,
        "data-selected": selected_coord,
        "data-elapsed-seconds": "endpoint" if elapsed_seconds is None else str(elapsed_seconds),
        "data-orientation-warning": "true" if orientation_warning else "false",
    }
    if compare_coord is not None:
        root_attrs["data-compare"] = compare_coord

    title = signal_title(signal, wavelengths)
    corner = _format_time(elapsed_seconds)
    if signal_number is not None:
        if (
            type(signal_number) is not int
            or not 1 <= signal_number <= 32
            or elapsed_seconds is not None
        ):
            raise ValueError("Invalid endpoint signal number")
        corner = f"Signal {signal_number}"
        root_attrs["data-signal-number"] = str(signal_number)
    if gain is not None:
        if (
            type(gain) is not int
            or not 0 <= gain <= 65535
            or signal != "Fluorescence"
            or signal_number is None
        ):
            raise ValueError("Invalid endpoint gain")
        title += f", gain {gain}"
        root_attrs["data-gain"] = str(gain)
    if signal_number is not None:
        root_attrs["aria-label"] = f"{corner}, {title}, {rows * columns}-well plate"
    svg = ET.Element("svg", root_attrs)
    _add_defs(svg, need_gradient=lims is not None and lims[0] < lims[1], need_overflow=has_overflow)
    _el(svg, "rect", width="100%", height="100%", fill="#ffffff")

    _el(
        svg,
        "text",
        title,
        x=_FRAME_X,
        y=32,
        font_size=16,
        font_weight=600,
    )
    _el(
        svg,
        "text",
        corner,
        x=_FRAME_X + _FRAME_W,
        y=32,
        font_size=12,
        text_anchor="end",
    )
    _el(
        svg,
        "text",
        f"{rows * columns}-well plate, unit unspecified",
        x=_FRAME_X,
        y=49,
        fill=_MUTED,
        font_size=11.5,
    )
    _el(
        svg, "line", x1=_FRAME_X, y1=60, x2=_FRAME_X + _FRAME_W, y2=60, stroke=_RULE, stroke_width=1
    )

    if orientation_warning:
        _add_warning_banner(svg)

    step = _GRID_W // columns
    is_384 = rows == 16
    labels_g = _el(svg, "g", data_role="axes", fill=_MUTED, font_size=10.5 if is_384 else 12)
    for c in range(columns):
        _el(
            labels_g,
            "text",
            str(c + 1),
            x=_GRID_X + c * step + step // 2,
            y=col_label_y,
            text_anchor="middle",
        )
    row_offset = 3.5 if is_384 else 4.0
    for r in range(rows):
        _el(
            labels_g,
            "text",
            chr(65 + r),
            x=44,
            y=grid_y + r * step + step // 2 + row_offset,
            text_anchor="end",
        )

    _el(
        svg,
        "rect",
        x=_FRAME_X,
        y=frame_y,
        width=_FRAME_W,
        height=_FRAME_H,
        rx=8,
        fill="#ffffff",
        stroke=_BORDER,
        stroke_width=1,
    )

    wells_g = _el(svg, "g", data_role="wells")
    for idx, (state, val) in enumerate(parsed):
        r, c = divmod(idx, columns)
        cx, cy = _GRID_X + c * step + step // 2, grid_y + r * step + step // 2
        coord = f"{chr(65 + r)}{c + 1}"
        exact = repr(val) if state == "value" and val is not None else None
        role = "current" if idx == selected else ("compare" if idx == compare else None)
        summary = f"{coord}: {exact if exact is not None else state}" + (
            f" ({role})" if role else ""
        )

        well_g = _el(
            wells_g,
            "g",
            data_well=coord,
            data_index=idx,
            data_state=state,
            data_value=exact,
            data_role=role,
        )
        _el(well_g, "title", summary)

        color = plate_color(val, lims) if val is not None and lims is not None else None
        _well_symbol(well_g, cx, cy, size=rows * columns, state=state, role=role, color=color)

    _add_footer(
        svg,
        footer_y=footer_y,
        limits=lims,
        selected_coord=selected_coord,
        compare_coord=compare_coord,
        has_missing=has_missing,
        has_overflow=has_overflow,
    )
    return ET.tostring(svg, encoding="utf-8", xml_declaration=True)
