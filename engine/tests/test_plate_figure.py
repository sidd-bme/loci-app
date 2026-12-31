"""Synthetic regression tests for static 96-well and 384-well plate SVGs."""

from __future__ import annotations

import math
import re
import xml.etree.ElementTree as ET

import pytest

from loci_engine.plate_figure import plate_color, plate_svg

_SVG_NS = "{http://www.w3.org/2000/svg}"
_HEX_RE = re.compile(r"^#[0-9a-f]{6}$")


def _cells(rows: int, columns: int, fn=None) -> list[dict]:
    total = rows * columns
    if fn is None:
        return [{"value": float(i), "state": "value"} for i in range(total)]
    return [fn(i) for i in range(total)]


def _parse_viewbox(svg: ET.Element) -> tuple[float, float, float, float]:
    x, y, w, h = (float(part) for part in svg.attrib["viewBox"].split())
    return x, y, w, h


def _all_text(svg: ET.Element) -> str:
    return "\n".join(el.text or "" for el in svg.iter(f"{_SVG_NS}text"))


def _well_groups(svg: ET.Element) -> list[ET.Element]:
    wells = svg.find(f"{_SVG_NS}g[@data-role='wells']")
    assert wells is not None
    return list(wells.findall(f"{_SVG_NS}g"))


def test_plate_color_linear_scaling_and_boundaries():
    assert plate_color(0.0, (0.0, 10.0)) == "#e4f1ee"
    assert plate_color(10.0, (0.0, 10.0)) == "#00636a"
    assert plate_color(5.0, (0.0, 10.0)) == "#72aaac"

    # Constant limits map halfway regardless of sign or magnitude.
    for val in (0.0, -0.0, -42.5, 17.25, 1e12):
        assert plate_color(val, (val, val)) == "#72aaac"

    # Negative-only and mixed signed limits.
    assert plate_color(-10.0, (-10.0, -2.0)) == "#e4f1ee"
    assert plate_color(-6.0, (-10.0, -2.0)) == "#72aaac"
    assert plate_color(-2.0, (-10.0, -2.0)) == "#00636a"
    assert plate_color(0.0, (-4.0, 4.0)) == "#72aaac"

    # Overflow-safe extreme float range.
    assert plate_color(-1e308, (-1e308, 1e308)) == "#e4f1ee"
    assert plate_color(0.0, (-1e308, 1e308)) == "#72aaac"
    assert plate_color(1e308, (-1e308, 1e308)) == "#00636a"

    # Monotonic lowercase #rrggbb progression.
    colors = [plate_color(v / 10.0, (0.0, 1.0)) for v in range(11)]
    assert all(_HEX_RE.fullmatch(c) for c in colors)
    for channel in (1, 3, 5):
        vals = [int(c[channel : channel + 2], 16) for c in colors]
        assert vals == sorted(vals, reverse=True)


@pytest.mark.parametrize(
    ("value", "limits"),
    [
        (math.nan, (0.0, 1.0)),
        (math.inf, (0.0, 1.0)),
        (-math.inf, (0.0, 1.0)),
        (True, (0.0, 1.0)),
        ("0.5", (0.0, 1.0)),
        (0.5, (1.0, 0.0)),
        (0.5, (math.nan, 1.0)),
        (0.5, (0.0, math.inf)),
        (0.5, (False, 1.0)),
        (0.5, [0.0, 1.0]),
        (-0.1, (0.0, 1.0)),
        (1.1, (0.0, 1.0)),
    ],
)
def test_plate_color_rejects_invalid_inputs(value, limits):
    with pytest.raises(ValueError):
        plate_color(value, limits)  # type: ignore[arg-type]


@pytest.mark.parametrize(
    ("rows", "columns", "selected", "compare", "signal", "elapsed"),
    [
        (8, 12, 0, 1, "Absorbance", None),
        (16, 24, 0, 1, "Fluorescence", 0),
        (16, 24, 383, 359, "Luminescence", 3665),
    ],
)
def test_plate_svg_both_sizes_structure_legibility_and_determinism(
    rows, columns, selected, compare, signal, elapsed
):
    total = rows * columns
    cells = _cells(
        rows,
        columns,
        lambda i: {
            "value": None if i in (2, 3) else float(i - total // 2) / 10.0,
            "state": "missing" if i == 2 else ("overflow" if i == 3 else "value"),
            "sample_name": "CONFIDENTIAL_PATIENT_XYZ",
            "file_path": "/private/lab/secret.csv",
            "note": "<script>alert(1)</script>",
        },
    )
    finite = [c["value"] for c in cells if c["state"] == "value"]
    limits = (min(finite), max(finite))
    kwargs = dict(
        rows=rows,
        columns=columns,
        cells=cells,
        limits=limits,
        selected=selected,
        compare=compare,
        signal=signal,
        elapsed_seconds=elapsed,
        orientation_warning=False,
    )

    raw = plate_svg(**kwargs)
    assert isinstance(raw, bytes)
    assert raw == plate_svg(**kwargs)

    # No arbitrary cell extras, units, or dot separators.
    for forbidden in (b"CONFIDENTIAL", b"secret.csv", b"<script>", b"\xc2\xb7", b"\xe2\x80\xa2"):
        assert forbidden not in raw

    svg = ET.fromstring(raw)
    assert svg.tag == f"{_SVG_NS}svg"
    vx, vy, vw, vh = _parse_viewbox(svg)
    assert (vx, vy) == (0.0, 0.0) and vw == 720.0 and vh > 500.0

    # White background rect is present at root.
    bg = svg.find(f"{_SVG_NS}rect")
    assert bg is not None and bg.attrib.get("fill") == "#ffffff"
    assert bg.attrib.get("width") == "100%" and bg.attrib.get("height") == "100%"

    # Exact signal and measurement time rendered, no orientation warning.
    text = _all_text(svg)
    assert signal in text
    assert f"{total}-well plate" in text
    if elapsed is None:
        assert "Endpoint" in text
    elif elapsed == 0:
        assert "Elapsed 0 s" in text
    else:
        assert "Elapsed 1:01:05 (3665 s)" in text
    assert "Check orientation" not in text

    # Row and column axis labels complete, ordered, and within viewBox.
    axes = svg.find(f"{_SVG_NS}g[@data-role='axes']")
    assert axes is not None
    axis_texts = list(axes.findall(f"{_SVG_NS}text"))
    col_labels = [el for el in axis_texts if el.attrib["text-anchor"] == "middle"]
    row_labels = [el for el in axis_texts if el.attrib["text-anchor"] == "end"]
    assert [el.text for el in col_labels] == [str(c + 1) for c in range(columns)]
    assert [el.text for el in row_labels] == [chr(65 + r) for r in range(rows)]
    col_xs = [float(el.attrib["x"]) for el in col_labels]
    row_ys = [float(el.attrib["y"]) for el in row_labels]
    assert col_xs == sorted(col_xs) and len(set(col_xs)) == columns
    assert row_ys == sorted(row_ys) and len(set(row_ys)) == rows
    assert min(col_xs) > 0 and max(col_xs) < vw
    assert min(row_ys) > 0 and max(row_ys) < vh

    # Canonical row-major order, machine-readable titles & exact values, non-overlapping geometry.
    well_groups = _well_groups(svg)
    assert len(well_groups) == total
    frame = svg.findall(f"{_SVG_NS}rect")[1]
    fx, fy = float(frame.attrib["x"]), float(frame.attrib["y"])
    fw, fh = float(frame.attrib["width"]), float(frame.attrib["height"])

    centers: list[tuple[float, float, float]] = []
    current_outline = None
    compare_outline = None
    for idx, wg in enumerate(well_groups):
        r, c = divmod(idx, columns)
        expected_coord = f"{chr(65 + r)}{c + 1}"
        assert wg.attrib["data-well"] == expected_coord
        assert wg.attrib["data-index"] == str(idx)
        title = wg.find(f"{_SVG_NS}title")
        assert title is not None and title.text is not None
        assert title.text.startswith(f"{expected_coord}: ")

        circle = wg.find(f"{_SVG_NS}circle")
        assert circle is not None
        cx, cy, rad = (
            float(circle.attrib["cx"]),
            float(circle.attrib["cy"]),
            float(circle.attrib["r"]),
        )
        centers.append((cx, cy, rad))
        assert fx < cx - rad and cx + rad < fx + fw
        assert fy < cy - rad and cy + rad < fy + fh

        if cells[idx]["state"] == "value":
            assert wg.attrib["data-state"] == "value"
            assert float(wg.attrib["data-value"]) == cells[idx]["value"]
            assert circle.attrib["fill"] == plate_color(cells[idx]["value"], limits)
        elif cells[idx]["state"] == "missing":
            assert wg.attrib["data-state"] == "missing"
            assert "data-value" not in wg.attrib
            assert circle.attrib["fill"] == "#ffffff"
            assert "stroke-dasharray" in circle.attrib
        else:
            assert wg.attrib["data-state"] == "overflow"
            assert circle.attrib["fill"] == "url(#plate-overflow)"

        if idx == selected:
            current_outline = wg.find(f"{_SVG_NS}circle[@data-outline='current']")
            assert current_outline is not None
            assert "stroke-dasharray" not in current_outline.attrib
            assert "(current)" in title.text
        if idx == compare:
            compare_outline = wg.find(f"{_SVG_NS}rect[@data-outline='compare']")
            assert compare_outline is not None
            assert "stroke-dasharray" in compare_outline.attrib
            assert "(compare)" in title.text

    # Adjacent wells and their outlines do not overlap.
    assert current_outline is not None and compare_outline is not None
    assert current_outline.tag != compare_outline.tag  # distinguishable without color
    step = centers[1][0] - centers[0][0]
    assert step > 2 * centers[0][2]
    cur_outer = (
        float(current_outline.attrib["r"]) + float(current_outline.attrib["stroke-width"]) / 2
    )
    cmp_outer = (
        float(compare_outline.attrib["width"]) / 2
        + float(compare_outline.attrib["stroke-width"]) / 2
    )
    assert cur_outer + cmp_outer < step

    # Footer lies below the plate frame within viewBox, with scale left of key.
    scale_g = svg.find(f"{_SVG_NS}g[@data-role='scale']")
    key_g = svg.find(f"{_SVG_NS}g[@data-role='key']")
    assert scale_g is not None and key_g is not None
    scale_rect = scale_g.find(f"{_SVG_NS}rect")
    assert scale_rect is not None
    scale_right = float(scale_rect.attrib["x"]) + float(scale_rect.attrib["width"])
    key_heading = key_g.find(f"{_SVG_NS}text")
    assert key_heading is not None
    assert scale_right < float(key_heading.attrib["x"])
    for el in (*scale_g.iter(f"{_SVG_NS}text"), *key_g.iter(f"{_SVG_NS}text")):
        y = float(el.attrib["y"])
        assert fy + fh < y < vh


def test_plate_svg_orientation_warning_and_conditional_keys():
    cells = _cells(8, 12, lambda i: {"value": float(i), "state": "value"})
    no_extras = plate_svg(
        rows=8,
        columns=12,
        cells=cells,
        limits=(0.0, 95.0),
        selected=0,
        compare=None,
        signal="Absorbance",
        elapsed_seconds=45,
        orientation_warning=False,
    )
    svg_plain = ET.fromstring(no_extras)
    plain_text = _all_text(svg_plain)
    assert "Missing" not in plain_text
    assert "Overflow" not in plain_text
    assert "Compare" not in plain_text
    assert "Current A1" in plain_text
    assert "Elapsed 45 s" in plain_text
    assert svg_plain.find(f".//{_SVG_NS}pattern[@id='plate-overflow']") is None

    flagged = plate_svg(
        rows=8,
        columns=12,
        cells=cells,
        limits=(0.0, 95.0),
        selected=0,
        compare=None,
        signal="Absorbance",
        elapsed_seconds=90,
        orientation_warning=True,
    )
    svg_warn = ET.fromstring(flagged)
    warn_g = svg_warn.find(f"{_SVG_NS}g[@data-role='orientation-warning']")
    assert warn_g is not None
    assert "Check orientation. Header and grid disagree." in _all_text(svg_warn)
    assert "Elapsed 1:30 (90 s)" in _all_text(svg_warn)
    # Banner has a single full-width rounded rect (no left stripe rect).
    warn_rects = warn_g.findall(f"{_SVG_NS}rect")
    assert len(warn_rects) == 1
    assert float(warn_rects[0].attrib["width"]) == 636.0
    assert _parse_viewbox(svg_warn)[3] > _parse_viewbox(svg_plain)[3]


def test_plate_svg_constant_negative_no_finite_and_close_limits():
    # All-equal negative constant data uses midpoint fill and solid constant scale.
    const_cells = _cells(8, 12, lambda _: {"value": -3.25, "state": "value"})
    svg_const = ET.fromstring(
        plate_svg(
            rows=8,
            columns=12,
            cells=const_cells,
            limits=(-3.25, -3.25),
            selected=11,
            compare=84,
            signal="Fluorescence",
            elapsed_seconds=None,
        )
    )
    assert all(
        wg.find(f"{_SVG_NS}circle").attrib["fill"] == "#72aaac"  # type: ignore[union-attr]
        for wg in _well_groups(svg_const)
    )
    assert "-3.25 (constant)" in _all_text(svg_const)
    assert svg_const.find(f".//{_SVG_NS}linearGradient") is None

    # No finite values anywhere in run (limits=None).
    empty_cells = _cells(
        8,
        12,
        lambda i: {"value": None, "state": "overflow" if i % 2 else "missing"},
    )
    svg_empty = ET.fromstring(
        plate_svg(
            rows=8,
            columns=12,
            cells=empty_cells,
            limits=None,
            selected=0,
            compare=95,
            signal="Luminescence",
            elapsed_seconds=120,
        )
    )
    empty_text = _all_text(svg_empty)
    assert "No finite values" in empty_text
    assert "Missing" in empty_text and "Overflow" in empty_text

    # Shared run limits still allowed when this timepoint has only missing/overflow wells.
    svg_shared = ET.fromstring(
        plate_svg(
            rows=8,
            columns=12,
            cells=empty_cells,
            limits=(-5.0, 2.5),
            selected=0,
            compare=None,
            signal="Absorbance",
            elapsed_seconds=0,
        )
    )
    shared_text = _all_text(svg_shared)
    assert "-5" in shared_text and "2.5" in shared_text

    # Very close limits keep distinct low and high labels.
    close_cells = _cells(
        8,
        12,
        lambda i: {"value": 1.0000001 if i == 0 else 1.0000002, "state": "value"},
    )
    svg_close = ET.fromstring(
        plate_svg(
            rows=8,
            columns=12,
            cells=close_cells,
            limits=(1.0000001, 1.0000002),
            selected=0,
            compare=1,
            signal="Absorbance",
            elapsed_seconds=None,
        )
    )
    close_text = _all_text(svg_close)
    assert "1.0000001" in close_text and "1.0000002" in close_text

    # Selected missing well, compare overflow well, -0.0 normalization, and exact hour boundary.
    mixed = _cells(
        8,
        12,
        lambda i: (
            {"value": None, "state": "missing"}
            if i == 5
            else (
                {"value": None, "state": "overflow"}
                if i == 6
                else {"value": -0.0 if i == 0 else float(i), "state": "value"}
            )
        ),
    )
    raw_mixed = plate_svg(
        rows=8,
        columns=12,
        cells=mixed,
        limits=(-0.0, 95.0),
        selected=5,
        compare=6,
        signal="Absorbance",
        elapsed_seconds=3600,
    )
    assert b"-0" not in raw_mixed
    svg_mixed = ET.fromstring(raw_mixed)
    assert "Elapsed 1:00:00 (3600 s)" in _all_text(svg_mixed)
    wells_mixed = _well_groups(svg_mixed)
    assert wells_mixed[5].find(f"{_SVG_NS}circle[@data-outline='current']") is not None
    assert wells_mixed[6].find(f"{_SVG_NS}rect[@data-outline='compare']") is not None


@pytest.mark.parametrize(
    "overrides",
    [
        {"rows": 8, "columns": 24},
        {"rows": 12, "columns": 8},
        {"rows": True, "columns": 12},
        {"cells": [{"value": 0.0, "state": "value"}] * 95},
        {"cells": tuple({"value": 0.0, "state": "value"} for _ in range(96))},
        {"cells": [{"state": "value"}] * 96},
        {"cells": [{"value": 0.0, "state": "blank"}] * 96},
        {"cells": [{"value": None, "state": "value"}] + [{"value": 0.0, "state": "value"}] * 95},
        {
            "cells": [{"value": math.nan, "state": "value"}]
            + [{"value": 0.0, "state": "value"}] * 95
        },
        {
            "cells": [{"value": math.inf, "state": "value"}]
            + [{"value": 0.0, "state": "value"}] * 95
        },
        {"cells": [{"value": True, "state": "value"}] + [{"value": 0.0, "state": "value"}] * 95},
        {"cells": [{"value": 1.0, "state": "missing"}] + [{"value": 0.0, "state": "value"}] * 95},
        {"cells": [{"value": 1.0, "state": "overflow"}] + [{"value": 0.0, "state": "value"}] * 95},
        {"limits": None},
        {"limits": (1.0, 0.0)},
        {"limits": (0.0, 50.0)},
        {"limits": [0.0, 95.0]},
        {"selected": -1},
        {"selected": 96},
        {"selected": True},
        {"compare": 0},
        {"compare": -1},
        {"compare": 96},
        {"compare": False},
        {"signal": "absorbance"},
        {"signal": "Absorbance (AU)"},
        {"signal": "Custom"},
        {"elapsed_seconds": -1},
        {"elapsed_seconds": 1.5},
        {"elapsed_seconds": True},
        {"orientation_warning": 1},
        {"orientation_warning": "true"},
    ],
)
def test_plate_svg_rejects_invalid_inputs(overrides):
    base = dict(
        rows=8,
        columns=12,
        cells=_cells(8, 12),
        limits=(0.0, 95.0),
        selected=0,
        compare=1,
        signal="Absorbance",
        elapsed_seconds=None,
        orientation_warning=False,
    )
    base.update(overrides)
    with pytest.raises(ValueError):
        plate_svg(**base)  # type: ignore[arg-type]
