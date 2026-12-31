"""Deterministic assay tables and a vector plot tied to one plate signal."""

from __future__ import annotations

import csv
import io
import xml.etree.ElementTree as ET


def _csv(rows, fields):
    stream = io.StringIO(newline="")
    writer = csv.DictWriter(stream, fieldnames=fields, lineterminator="\n", extrasaction="ignore")
    writer.writeheader()
    writer.writerows(rows)
    return stream.getvalue().encode()


def _plot(plate, config, assay):
    from .plate_figure import signal_title

    fit = assay["fit"]
    points = [r for r in assay["rows"] if r["role"] == "standard" and not r["omit"]]
    low, high = fit["low"], fit["high"]
    bottom = min(fit["low_response"], *(r["response"] for r in points))
    top = max(fit["high_response"], *(r["response"] for r in points))
    extent = max(abs(r["residual"]) for r in points)
    root = ET.Element(
        "svg",
        xmlns="http://www.w3.org/2000/svg",
        width="780",
        height="516",
        viewBox="0 0 780 516",
        fill="#202425",
        **{"font-family": "sans-serif", "font-size": "14"},
    )
    ET.SubElement(root, "rect", width="780", height="516", fill="white")

    def label(x, y, text, anchor="start"):
        ET.SubElement(root, "text", x=str(x), y=str(y), **{"text-anchor": anchor}).text = text

    def line(x1, y1, x2, y2, color="#b8c4c1"):
        ET.SubElement(
            root,
            "line",
            x1=str(x1),
            y1=str(y1),
            x2=str(x2),
            y2=str(y2),
            stroke=color,
            **{"stroke-width": "1.5"},
        )

    nm = tuple(
        plate.settings[k]
        for k in ("wavelength_nm", "excitation_nm", "emission_nm")
        if k in plate.settings
    )
    title = signal_title(plate.signal, nm)
    if "gain" in plate.settings:
        title += f", gain {plate.settings['gain']}"
    label(20, 24, f"Signal {config['signal']} · {title} (unit unspecified)")
    blank = "Original signal" if config["background"] == "none" else "Blank mean subtracted"
    label(20, 47, f"{blank} · {len(points)} standards · equal weight per {config['weighting']}")
    label(20, 332, "Residual (observed − fitted)")
    line(130, 70, 130, 298)
    line(130, 298, 732, 298)
    line(130, 350, 130, 450)
    line(130, 400, 732, 400)
    for i in range(5):
        t = i / 4
        y = 298 - 228 * t
        line(130, y, 732, y, "#e3e7e5")
        label(120, y + 5, f"{bottom + (top - bottom) * t:.5g}", "end")
        label(130 + t * 602, 472, f"{low + (high - low) * t:.5g}", "middle")
    label(120, 404, "0", "end")
    if extent:
        label(120, 355, f"{extent:.5g}", "end")
        label(120, 450, f"{-extent:.5g}", "end")
    label(431, 500, f"Assigned level ({config['unit']})", "middle")

    def ordinate(value):
        return 298 - 228 * (value - bottom) / (top - bottom)

    line(130, ordinate(fit["low_response"]), 732, ordinate(fit["high_response"]), "#00636a")
    for r in points:
        x = 130 + 602 * (float(r["level"]) - low) / (high - low)
        for key, y in (
            ("response", ordinate(r["response"])),
            ("residual", 400 - (50 * r["residual"] / extent if extent else 0)),
        ):
            dot = ET.SubElement(
                root,
                "circle",
                cx=str(x),
                cy=str(y),
                r="3.6",
                fill="none",
                stroke="#202425",
                **{"data-well": r["well"], "data-value": str(r[key])},
            )
            ET.SubElement(dot, "title").text = f"{r['well']} {key} {r[key]}"
    return ET.tostring(root, encoding="utf-8", xml_declaration=True)


def assay_files(plate, config, result):
    from .research_project import canonical_json

    files = {
        "assay.csv": _csv(
            [{**r, "unit": config["unit"], "omit": int(r["omit"])} for r in result["rows"]],
            (
                "well",
                "role",
                "name",
                "level",
                "omit",
                "unit",
                "raw",
                "state",
                "response",
                "predicted",
                "residual",
                "estimate",
                "status",
                "alternative",
                "source_line",
                "source_column",
                "time_ms",
            ),
        ),
        "specimens.csv": _csv(
            [
                {**r, "wells": " ".join(r["wells"]), "unit": config["unit"]}
                for r in result["specimens"]
            ],
            (
                "name",
                "wells",
                "kept",
                "in_range",
                "mean_response",
                "sd_response",
                "mean",
                "sample_sd",
                "unit",
            ),
        ),
        "assay.json": (canonical_json(result) + "\n").encode(),
    }
    if result["fit"]:
        files["calibration.svg"] = _plot(plate, config, result)
    return files
