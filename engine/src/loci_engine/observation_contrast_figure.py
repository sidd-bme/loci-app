"""Editable view of a replayed, explicitly paired Cells comparison."""

import textwrap
import xml.etree.ElementTree as ET

from .models import ENGINE_VERSION
from .research_project import canonical_json

# Coordinates in SVG user units. IDs and means occupy the two left columns.
WIDTH = 760
LEFT, RIGHT = 370, 634
ZERO = (LEFT + RIGHT) / 2
SIDES = ("reference", "comparison")


def _text(parent, x, y, label, *, size=13, bold=False, anchor="start"):
    text = ET.SubElement(
        parent,
        "text",
        x=str(x),
        y=str(y),
        **{
            "font-size": str(size),
            "font-weight": "bold" if bold else "normal",
            "text-anchor": anchor,
        },
    )
    text.text = label


def _line(parent, x1, y1, x2, y2, **attrs):
    ET.SubElement(
        parent, "line", x1=str(x1), y1=str(y1), x2=str(x2), y2=str(y2), stroke="#666", **attrs
    )


def _number(value, signed=False):
    if value is None:
        return "Missing"
    label = format(value, "+.5g" if signed and value > 0 else ".5g")
    return ("≈" if float(label) != value else "") + label.replace("-", "−")


def _labels(parent, y, row, key):
    """Grow the row for long names. Never substitute an ambiguous shortened ID."""
    height = 0
    for x, side in zip((20, 186), SIDES, strict=True):
        lines = textwrap.wrap(row[f"{side}_{key}"], width=12)
        for i, label in enumerate(lines):
            _text(parent, x, y + i * 16, label)
        height = max(height, 16 * len(lines))
    return y + height


def render_svg(record):
    design, summary, rows = record["design"], record["summary"], record["pairs"]
    mean = summary["mean_difference"]
    extent = max(
        (abs(row["difference"]) for row in rows if row["difference"] is not None), default=0
    )

    def x(value):
        # Divide before widening the domain to cover both signs.
        return ZERO + (value / extent if extent else 0) * (RIGHT - LEFT) / 2

    root = ET.Element(
        "svg",
        xmlns="http://www.w3.org/2000/svg",
        width="180mm",
        role="img",
        fill="#161616",
        **{"font-family": "Arial, Helvetica, sans-serif"},
    )
    ET.SubElement(root, "title").text = design["name"]
    ET.SubElement(root, "desc").text = (
        "Comparison minus reference. Each dot is one declared pair with both means. "
        "The diamond is the equal-weight mean difference over complete pairs."
    )
    # Preserve original numeric precision and the immutable references. Field
    # locators and the free-text rationale stay out of the standalone artwork.
    ET.SubElement(root, "metadata").text = canonical_json(
        {
            "schema": "loci.paired-replicate-figure/v1",
            "engine_version": ENGINE_VERSION,
            "comparison_schema": record["schema"],
            **{k: record[k] for k in ("table_id", "report_hash", "comparison_sha256", "unit")},
            "conditions": {s: design[f"{s}_condition"] for s in SIDES},
            "axis": {"linear": [-extent, extent], "x": [LEFT, RIGHT], "zero": ZERO},
            "mean_difference": mean,
            "complete_pairs": summary["complete_pairs"],
            "declared_pairs": summary["declared_pairs"],
            "pairs": [
                {
                    k: row[k]
                    for k in (
                        "reference_replicate",
                        "comparison_replicate",
                        "reference_mean",
                        "comparison_mean",
                        "difference",
                    )
                }
                for row in rows
            ],
        }
    )
    ET.SubElement(root, "rect", width="100%", height="100%", fill="white")
    header = ET.SubElement(root, "g", id="heading")
    y = 28
    for line in textwrap.wrap(design["name"], width=40):
        _text(header, 20, y, line, size=17, bold=True)
        y += 22
    complete, declared = summary["complete_pairs"], summary["declared_pairs"]
    _text(header, 20, y, f"{complete} complete of {declared} declared pairs   ·   {record['unit']}")
    y += 28
    _text(header, 20, y, "Reference mean", bold=True)
    _text(header, 186, y, "Comparison mean", bold=True)
    _text(header, LEFT, y, "Comparison − reference", bold=True)
    y = _labels(header, y + 18, design, "condition")
    if mean is not None:
        _text(header, ZERO, y - 16, "0", anchor="middle")
        if extent:
            _text(header, LEFT, y - 16, _number(-extent), anchor="middle")
            _text(header, RIGHT, y - 16, _number(extent, True), anchor="middle")
    # Keep guides behind the points, including ties at zero and at the mean.
    guides = ET.SubElement(root, "g", id="guides")
    _line(guides, 20, y, WIDTH - 20, y)
    y += 23
    top = y - 6
    if mean is None:
        _text(header, 20, y, "No complete pairs. Mean difference unavailable.", bold=True)
    else:
        _text(header, 20, y, "Mean difference (equal weight per pair)", bold=True)
        _text(header, WIDTH - 20, y, _number(mean, True), bold=True, anchor="end")
        ET.SubElement(
            root,
            "path",
            id="mean",
            d="M0,-7 7,0 0,7 -7,0Z",
            transform=f"translate({x(mean)} {top})",
        )
    y += 12
    for i, row in enumerate(rows):
        group = ET.SubElement(root, "g", id=f"pair-{i + 1}")
        _line(guides, 20, y, WIDTH - 20, y, **{"stroke-opacity": "0.24"})
        y = _labels(group, y + 18, row, "replicate")
        _text(group, 20, y, _number(row["reference_mean"]), bold=True)
        _text(group, 186, y, _number(row["comparison_mean"]), bold=True)
        value = row["difference"]
        _text(group, WIDTH - 20, y, _number(value, True), bold=True, anchor="end")
        if value is not None:
            _line(group, ZERO, y - 5, x(value), y - 5, **{"stroke-width": "1.5"})
            ET.SubElement(group, "circle", cx=str(x(value)), cy=str(y - 5), r="4.5")
        y += 11
    if mean is not None:
        _line(guides, ZERO, top, ZERO, y)
        if mean != 0:
            _line(guides, x(mean), top, x(mean), y, **{"stroke-dasharray": "4 3"})
    _line(guides, 20, y, WIDTH - 20, y)
    footer = ET.SubElement(root, "g", id="notes")
    note = "Each contributing field has equal weight within its replicate."
    if complete < declared:
        note += " Missing changes have no dot."
    _text(footer, 20, y + 20, note)
    _text(footer, 186, y + 45, "Unpaired replicates", bold=True)
    _text(footer, LEFT, y + 45, "Fields without a replicate", bold=True)
    for i, side in enumerate(SIDES):
        baseline = y + 63 + i * 17
        _text(footer, 20, baseline, side.title())
        _text(footer, 186, baseline, str(len(summary[f"unpaired_{side}"])))
        _text(footer, LEFT, baseline, str(summary[f"unassigned_{side}_fields"]))
    height = y + 96
    root.set("height", f"{height * 180 / WIDTH:.3f}mm")
    root.set("viewBox", f"0 0 {WIDTH} {height}")
    encoded = ET.tostring(root, encoding="utf-8", xml_declaration=True)
    try:
        ET.fromstring(encoded)
    except ET.ParseError as error:
        raise ValueError("The paired figure contains an invalid XML character") from error
    return encoded
