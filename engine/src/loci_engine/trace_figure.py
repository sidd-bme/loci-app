"""Publication figures from exact, explicitly selected measurements.

Draw SVG and PNG from the same geometry. The source tables retain every
original point; no interpolation or display decimation enters the export.
"""

from __future__ import annotations

import hashlib
import io
import math
import xml.etree.ElementTree as ET
from itertools import groupby, pairwise

from PIL import Image, ImageDraw, ImageFont
from PIL import __version__ as pillow_version

_WIDTH, _HEIGHT, _SCALE = 720, 450, 3
_INK, _SECOND = "#202425", "#006d78"


def _axis(low, high, count, *, margin=False):
    if low == high:
        padding = abs(low) * 0.05 or 0.05
        low, high = low - padding, high + padding
    step = (high - low) / count
    if not math.isfinite(step) or step <= 0:
        return None
    unit = 10.0 ** math.floor(math.log10(step))
    by = next((v * unit for v in (1, 2, 2.5, 5, 10) if v * unit >= step), None)
    if not by or not math.isfinite(by) or max(abs(low), abs(high)) / by > 2**52:
        return None
    padding = (high - low) * 0.04 if margin else 0
    first, last = low - padding, high + padding
    if not math.isfinite(last - first):
        return None
    ticks = [n * by for n in range(math.ceil(first / by), math.floor(last / by) + 1)]
    labels = [format(t, ".7g") for t in ticks]
    if len(set(labels)) != len(ticks) or len(ticks) < 2:
        return None
    return first, last, list(zip(ticks, labels, strict=True))


def _dashes(points):
    """Keep dash phase across all edges of one uninterrupted trace."""
    phase = 0.0
    for (x, y), (u, v) in pairwise(points):
        dx, dy = u - x, v - y
        length = math.hypot(dx, dy)
        start = -phase
        while start < length and length:
            if start + 6 > 0:
                a = max(0, start) / length
                b = min(length, start + 6) / length
                yield [(x + a * dx, y + a * dy), (x + b * dx, y + b * dy)]
            start += 10
        phase = (phase + length) % 10


class _Figure:
    def __init__(self):
        self.image = Image.new("RGB", (_WIDTH * _SCALE, _HEIGHT * _SCALE), "white")
        self.draw = ImageDraw.Draw(self.image)
        # All labels are controlled ASCII. Use Pillow's bundled typeface so
        # that the same engine and renderer need no local font installation.
        self.font = ImageFont.load_default(size=14 * _SCALE)
        self.svg = ET.Element(
            "svg",
            xmlns="http://www.w3.org/2000/svg",
            viewBox=f"0 0 {_WIDTH} {_HEIGHT}",
            width="7.2in",
            height="4.5in",
            fill=_INK,
            **{"font-family": "Aileron, Arial, sans-serif", "font-size": "14"},
        )
        ET.SubElement(self.svg, "rect", width="100%", height="100%", fill="white")

    def text(self, x, y, label, align="start"):
        ET.SubElement(self.svg, "text", x=str(x), y=str(y), **{"text-anchor": align}).text = label
        self.draw.text(
            (x * _SCALE, y * _SCALE),
            label,
            font=self.font,
            fill=_INK,
            anchor={"start": "ls", "end": "rs", "middle": "ms"}[align],
        )

    def line(self, points, color=_INK, width=1, dashed=False):
        ET.SubElement(
            self.svg,
            "polyline",
            points=" ".join(f"{x:.4f},{y:.4f}" for x, y in points),
            stroke=color,
            fill="none",
            **{
                "stroke-width": str(width),
                "stroke-linejoin": "round",
                **({"stroke-dasharray": "6 4"} if dashed else {}),
            },
        )
        for part in _dashes(points) if dashed else (points,):
            self.draw.line(
                [(x * _SCALE, y * _SCALE) for x, y in part],
                fill=color,
                width=max(1, round(width * _SCALE)),
                joint="curve",
            )

    def dot(self, x, y, color, radius, *, ring=False):
        fill = "white" if ring else color
        ET.SubElement(
            self.svg,
            "circle",
            cx=str(x),
            cy=str(y),
            r=str(radius),
            stroke=color,
            fill=fill,
            **{"stroke-width": "1.5"},
        )
        self.draw.ellipse(
            tuple(p * _SCALE for p in (x - radius, y - radius, x + radius, y + radius)),
            outline=color,
            fill=fill,
            width=round(1.5 * _SCALE),
        )

    def files(self):
        png = io.BytesIO()
        self.image.save(png, "PNG", dpi=(300, 300))
        return {
            "figure.svg": ET.tostring(self.svg, encoding="utf-8", xml_declaration=True),
            "figure.png": png.getvalue(),
        }


def trace_figure(series, bounds, cursor, *, x_title, y_title):
    """Plot one or two ordered series of (x, y or None, source row) tuples."""
    low, high = bounds
    visible = [[p for p in pts if low <= p[0] <= high] for _, pts in series]
    measured = [y for pts in visible for _, y, _ in pts if y is not None]
    if not measured:
        return {}, {"omitted": "No measured values in the saved window."}
    x_axis = _axis(low, high, 7)
    y_axis = _axis(min(measured), max(measured), 7, margin=True)
    if not x_axis or not y_axis:
        return {}, {"omitted": "The scale cannot be labelled faithfully. Use the exact table."}
    x1, x2, x_ticks = x_axis
    y1, y2, y_ticks = y_axis
    fig = _Figure()
    left, right, top, bottom = 84, 678, 54, 386

    def px(x):
        return left + (x - x1) / (x2 - x1) * (right - left)

    def py(y):
        return bottom - (y - y1) / (y2 - y1) * (bottom - top)

    for ticks, limit in ((x_ticks, (right - left) / (len(x_ticks) - 1) - 8), (y_ticks, left - 18)):
        if any(fig.font.getlength(t) > _SCALE * limit for _, t in ticks):
            return {}, {"omitted": "The scale cannot be labelled faithfully. Use the exact table."}
    fig.text(left, 30, y_title)
    fig.text((left + right) / 2, 434, x_title, "middle")
    for val, label in y_ticks:
        y = py(val)
        fig.line([(left, y), (right, y)], "#929997" if val == 0 else "#dce0de", 0.65)
        fig.text(left - 10, y + 4, label, "end")
    fig.line([(left, top), (left, bottom), (right, bottom)], width=0.9)
    for val, label in x_ticks:
        x = px(val)
        fig.line([(x, bottom), (x, bottom + 5)], width=0.9)
        fig.text(x, bottom + 22, label, "middle")
    mark = cursor if cursor is not None and low <= cursor <= high else None
    if mark is not None:
        fig.line([(px(mark), top), (px(mark), bottom)], "#9b9f9d", 0.8)
    markers = []
    counts = []
    for i, ((label, _), pts) in enumerate(zip(series, visible, strict=True)):
        color = _SECOND if i else _INK
        legend_x = right - 148 * (len(series) - i)
        n = sum(p[1] is not None for p in pts)
        counts.append(n)
        if n:
            fig.line([(legend_x, 25), (legend_x + 26, 25)], color, 1.7, bool(i))
        fig.text(legend_x + 34 if n else legend_x, 30, label if n else label + " (no data)")
        for missing, segment in groupby(pts, key=lambda p: p[1] is None):
            if missing:
                continue
            points = [(px(x), py(y)) for x, y, _ in segment]
            if len(points) == 1:
                fig.dot(*points[0], color, 1.8)
            else:
                fig.line(points, color, 1.7, bool(i))
        for x, y, _ in pts:
            if x == mark and y is not None:
                markers.append((px(x), py(y), color, 5.5 if i else 3))
    for dot in reversed(markers):
        fig.dot(*dot, ring=True)
    return fig.files(), {
        "x": {"title": x_title, "limits": [x1, x2]},
        "y": {"title": y_title, "limits": [y1, y2]},
        "cursor": mark,
        "visible_measured_counts": counts,
        "renderer": "loci.trace-figure/v1",
        "png_dpi": 300,
        "pillow": pillow_version,
        "png_font_sha256": hashlib.sha256(fig.font.font_bytes).hexdigest(),
        "drawing": "Saved range. Break at missing values. No resampling.",
    }
