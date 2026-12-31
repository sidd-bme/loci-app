"""Independent Decimal readback of the documented FlopR Spark journey.

No product imports in the oracle. --source-only creates equivalent ZIPs through
the local source CLI and never launches Electron. Never run with assertions off.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import math
import shutil
import subprocess
import sys
import xml.etree.ElementTree as ET
from collections import Counter
from decimal import Decimal as D
from decimal import getcontext
from pathlib import Path
from zipfile import ZipFile

RAW = "191219_calibration_membrane.csv"
PARSED = "191219_calibration_membrane_parsed.csv"
LAYOUT = "calibration_plate_layout.csv"
HASHES = {
    RAW: "8c512d2b5ad1f4f6bdd7d2d50a0ca4ef55a8d635f7625bff941a57dcb7d0222f",
    PARSED: "f1907e0dc4956acd0693abe7a837002d93b29c63a707025c6e952d0a455900bb",
    LAYOUT: "737a53c80b75f03dac3fc6fdae39217eb8b65970399d5b3c4cb42888c56ffdab",
}
SCENARIOS = ("gain60", "weighted", "gain70")


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def check_files(root):
    for name, fingerprint in HASHES.items():
        path = root / name
        assert (
            path.is_file() and not path.is_symlink() and path.stat().st_size < 100_000
        )
        assert digest(path) == fingerprint


def table(root, file):
    return list(csv.DictReader((root / file).read_text().splitlines()))


def assignments(root, scenario):
    od = scenario == "od600"
    for row in table(root, LAYOUT):
        if row["calibrant"] != ("microspheres" if od else "fluorescein"):
            continue
        well, level = row["well"], row["concentration"]
        role = "control" if row["replicate"] == "4" else "standard"
        code = row["calibrant"].capitalize()
        if level == "0":
            role, code, level = "blank", row["media"], ""
        if scenario != "gain60" and well in ("C4", "D4"):
            role, code, level = "specimen", "Check 4", ""
        excluded = scenario != "gain60" and well == "B1"
        if scenario == "gain70" and well in ("A1", "C1"):
            excluded = True
        yield well, role, code, level, str(int(excluded))


def generate(root, source):
    check_files(source)
    root.mkdir(mode=0o700)
    for name in HASHES:
        shutil.copyfile(source / name, root / name)
    project = root / "Assay.loci-study"
    subprocess.run(
        [
            sys.executable,
            "-c",
            (
                "from loci_engine.research_project import ResearchProject;"
                "import sys;ResearchProject.create(sys.argv[1], 'Assay')"
            ),
            str(project),
        ],
        check=True,
    )

    def cli(*args):
        return json.loads(
            subprocess.check_output(
                [sys.executable, "-m", "loci_engine.cli", "--json", "instrument", *args]
            )
        )

    base = ["--project", str(project)]
    for scenario in (*SCENARIOS, "od600"):
        layout = root / (scenario + ".csv")
        with layout.open("x", newline="") as stream:
            writer = csv.writer(stream)
            writer.writerow(("well", "role", "name", "level", "omit"))
            writer.writerows(assignments(root, scenario))
        flags = [
            "--signal",
            "1" if scenario == "od600" else "6" if scenario == "gain70" else "5",
            "--assay",
            str(layout),
            "--weighting",
            "well" if scenario == "gain60" else "level",
            "--background",
            "mean",
        ]
        action = ["add", str(root / RAW)] if scenario == "gain60" else ["pin"]
        saved = cli(*action, *base, *flags)["runs"][0]
        base = [
            "--project",
            str(project),
            "--run",
            saved["sha256"],
            "--revision",
            str(saved["revision"]),
        ]
        target = root / (scenario + ".zip")
        receipt = cli(
            "export",
            *base,
            "--expect-view",
            saved["view_sha256"],
            "--output",
            str(target),
        )
        verified = cli(
            "verify", *base, "--expect-archive", digest(target), "--input", str(target)
        )
        assert (
            verified["receipt_matched"]
            and verified["archive_sha256"] == receipt["archive_sha256"]
        )
        raw = cli("read", *base, "--background", "none")["plate"]["assay"]
        current = cli("read", *base)["plate"]["assay"]
        assert [r["estimate"] for r in raw["rows"]] == [
            r["estimate"] for r in current["rows"]
        ]
        assert raw["fit"]["slope"] == current["fit"]["slope"]
        near(
            raw["fit"]["intercept"],
            D(str(current["fit"]["intercept"])) + D(str(current["blank_mean"])),
        )
    previous = cli("verify", *base, "--input", str(root / "gain60.zip"))
    assert not previous["matches_saved_view"] and previous["view"]["signal"] == 5


def near(observed, expected):
    if expected is None:
        assert observed in (None, ""), observed
    else:
        assert math.isclose(
            float(observed), float(expected), rel_tol=1e-12, abs_tol=1e-24
        ), (observed, expected)


def regression(points, weighting):
    # Solve the weighted normal equations directly, with each repeated
    # standard weighted by the reciprocal of its multiplicity in level mode.
    counts = Counter(x for x, _ in points)
    w = [(x, y, D(1) / (counts[x] if weighting == "level" else 1)) for x, y in points]
    total = sum(t for x, y, t in w)
    sx = sum(t * x for x, y, t in w)
    sy = sum(t * y for x, y, t in w)
    sxx = sum(t * x * x for x, y, t in w)
    sxy = sum(t * x * y for x, y, t in w)
    det = total * sxx - sx * sx
    slope, intercept = (total * sxy - sx * sy) / det, (sxx * sy - sx * sxy) / det
    return {
        "slope": slope,
        "intercept": intercept,
        "low": min(counts),
        "high": max(counts),
        "low_response": min(counts) * slope + intercept,
        "high_response": max(counts) * slope + intercept,
        "rmse": (
            sum((y - slope * x - intercept) ** 2 for x, y in points) / len(points)
        ).sqrt(),
    }


def readback(root, scenario):
    gain, signal, start = (70, 6, 643) if scenario == "gain70" else (60, 5, 521)
    od = scenario == "od600"
    if od:
        gain, signal, start = None, 1, 92
    weighting = "well" if scenario == "gain60" else "level"
    path = root / (scenario + ".zip")
    assert path.stat().st_size < 2_000_000
    with ZipFile(path) as z:
        assert all(0 < entry.file_size < 1_000_000 for entry in z.infolist())
        manifest = json.loads(z.read("manifest.json"))
        for member, record in manifest["files"].items():
            assert hashlib.sha256(z.read(member)).hexdigest() == record["sha256"]
        assert manifest["members"]["plate"]["sha256"] == HASHES[RAW]
        assert manifest["plate"]["settings"].get("gain") == gain
        if od:
            assert manifest["plate"]["settings"]["wavelength_nm"] == 600
        config = manifest["view"]["assay"]
        assert config["signal"] == manifest["view"]["signal"] == signal
        assert config["background"] == "mean" and config["weighting"] == weighting
        assert config["unit"] == "layout units" and config["version"] == 1
        results = json.loads(z.read("assay.json"))
        rows = list(csv.DictReader(io.StringIO(z.read("assay.csv").decode())))
        specimen = list(csv.DictReader(io.StringIO(z.read("specimens.csv").decode())))
        svg = ET.fromstring(z.read("calibration.svg"))
    layout = list(assignments(root, scenario))
    assert (
        len(layout) == len(rows) == len(results["rows"]) == len(config["wells"]) == 48
    )
    raw = list(csv.reader((root / RAW).read_text().splitlines()))
    author = {row["well"]: row for row in table(root, PARSED)}
    original = table(root, LAYOUT)
    values = {}
    for i, (well, role, name, level, omit) in enumerate(layout):
        r = rows[i]
        assert [r[k] for k in ("well", "role", "name", "level", "omit")] == [
            well,
            role,
            name,
            level,
            omit,
        ]
        assert config["wells"][i] == {
            "index": i + (48 if od else 0),
            "role": role,
            "name": name,
            "level": level or None,
            "omit": omit == "1",
        }
        address, token, ms = raw[start + i - 1][:3]
        assert address == well and token == r["raw"] and ms == r["time_ms"]
        assert r["source_line"] == str(start + i) and r["source_column"] == "2"
        parsed = author[well]
        assert D(parsed["concentration"]) == D(
            original[i + (48 if od else 0)]["concentration"]
        )
        if od:
            assert D(parsed["OD600"]) == D(token)
        else:
            assert parsed[f"GFP {gain}"] == ("NA" if token == "OVER" else token)
        assert r["state"] == ("overflow" if token == "OVER" else "value")
        values[well] = D(token) if token != "OVER" else None
    blanks = [values[w] for w, role, *_ in layout if role == "blank"]
    offset = sum(blanks) / len(blanks)
    near(results["blank_mean"], offset)
    near(
        results["blank_sd"],
        (sum((y - offset) ** 2 for y in blanks) / (len(blanks) - 1)).sqrt(),
    )
    points = [
        (D(level), values[w] - offset)
        for w, role, _, level, omit in layout
        if role == "standard" and omit == "0"
    ]
    assert len(points) == results["standards"]
    fit = regression(points, weighting)
    alternate = regression(points, "level" if weighting == "well" else "well")
    for key in fit:
        near(results["fit"][key], fit[key])
        near(results["alternate"][key], alternate[key])
    if scenario in ("weighted", "gain70"):
        assert fit["slope"] != alternate["slope"]
        if scenario == "gain70":
            assert (
                results["all"]["fit"] is None
                and "overflow" in results["all"]["problem"]
            )
    statuses = Counter()
    checks = []
    marks = []
    for i, (w, role, _, level, omit) in enumerate(layout):
        y = values[w] - offset if values[w] is not None else None
        estimate = other = residual = predicted = None
        if omit == "1":
            status = "excluded"
        elif y is None:
            status = "overflow"
        elif role == "blank":
            status = "blank"
        else:
            x = (y - fit["intercept"]) / fit["slope"]
            alt = (y - alternate["intercept"]) / alternate["slope"]
            status = (
                "below range"
                if x < fit["low"]
                else "above range"
                if x > fit["high"]
                else "in range"
            )
            if status == "in range":
                estimate = x
            if fit["low"] <= alt <= fit["high"]:
                other = alt
            if level and fit["low"] <= D(level) <= fit["high"]:
                predicted = D(level) * fit["slope"] + fit["intercept"]
                residual = y - predicted
            if role == "standard":
                marks.extend([(w, y), (w, residual)])
            if role == "specimen":
                checks.append(estimate)
        for r in (rows[i], results["rows"][i]):
            assert r["status"] == status and r["well"] == w
            for field, expected in (
                ("response", y),
                ("estimate", estimate),
                ("alternative", other),
                ("predicted", predicted),
                ("residual", residual),
            ):
                near(r[field], expected)
        statuses[status] += 1
    for marker, (well, value) in zip(svg.findall(".//{*}circle"), marks, strict=True):
        assert marker.get("data-well") == well
        near(marker.get("data-value"), value)
    if checks:
        assert (
            len(checks) == 2 and len(specimen) == 1 and specimen[0]["wells"] == "C4 D4"
        )
        near(specimen[0]["mean"], sum(checks) / 2)
        near(specimen[0]["sample_sd"], abs(checks[0] - checks[1]) / D(2).sqrt())
    else:
        assert not specimen
    return {
        "archive": digest(path),
        "gain": gain,
        "standards": len(points),
        "weighting": weighting,
        "rows": len(rows),
        "statuses": dict(statuses),
        "blank": float(offset),
        "slope": float(fit["slope"]),
        "other_slope": float(alternate["slope"]),
        "intercept": float(fit["intercept"]),
        "rmse": float(fit["rmse"]),
    }


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Enable assertions.")
    getcontext().prec = 60
    parser = argparse.ArgumentParser()
    parser.add_argument("run", type=Path)
    parser.add_argument("--source-only", type=Path, metavar="SPARK")
    args = parser.parse_args()
    folder = args.run.absolute()
    if args.source_only:
        generate(folder, args.source_only)
    check_files(folder)
    scenarios = (*SCENARIOS, "od600") if args.source_only else SCENARIOS
    print(
        json.dumps(
            {
                "mode": "source" if args.source_only else "export readback",
                "inputs": HASHES,
                "checked": {s: readback(folder, s) for s in scenarios},
            },
            indent=2,
        )
    )
