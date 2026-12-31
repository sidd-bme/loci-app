"""Independent readback of group comparisons in the trusted public plate journey."""

import argparse
import csv
import hashlib
import io
import json
from decimal import Decimal, InvalidOperation, localcontext
from pathlib import Path
from zipfile import ZipFile

from scripts.qa.plate_readback import PLATES, reference

SCOPES = {("1", "all"): "A3 B3 C3", ("1", "kept"): "A3 B3", ("2", "all"): "A4 B4"}
FIELDS = "group,elapsed_s,scope,wells,numeric,missing,overflow,mean,sample_sd"
DIFF_FIELDS = "elapsed_s,scope,group,reference_group,difference"


def check(valid, label):
    if not valid:
        raise ValueError(f"Plate readback mismatch in {label}")


def check_groups(raw, readings, times):
    rows = csv.reader(io.StringIO(raw.decode()))
    check(next(rows) == FIELDS.split(","), "group headings")
    expected = {
        (key, scope, "" if t is None else str(t)): (wells, t)
        for (key, scope), wells in SCOPES.items()
        for t in times
    }
    for key, elapsed, scope, names, count, missing, overflow, mean, sd in rows:
        index = (key, scope, elapsed)
        check(index in expected, f"duplicate or unknown row {index}")
        wells, time = expected.pop(index)
        check(wells == names, "ordered physical wells")
        with localcontext() as ctx:
            ctx.prec = 50
            values = [Decimal(readings[well, time][0]) for well in wells.split()]
            n = len(values)
            check((count, missing, overflow) == (str(n), "0", "0"), "completeness")
            center = sum(values) / n
            spread = (sum((v - center) ** 2 for v in values) / (n - 1)).sqrt()
            tolerance = max(Decimal("1e-15"), Decimal("1e-14") * max(map(abs, values)))
            check(abs(Decimal(mean) - center) <= tolerance, "mean")
            check(abs(Decimal(sd) - spread) <= tolerance, "sample SD")
    check(not expected, "missing group row")
    return len(SCOPES) * len(times)


def check_differences(raw, readings, times):
    rows = csv.reader(io.StringIO(raw.decode()))
    check(next(rows, None) == DIFF_FIELDS.split(","), "difference headings")
    expected = {
        ("" if t is None else str(t), s): t for s in ("all", "kept") for t in times
    }
    for row in rows:
        check(len(row) == 5, "difference columns")
        elapsed, scope, group, ref_group, text = row
        check((group, ref_group) == ("1", "2"), "difference groups")
        index = (elapsed, scope)
        check(index in expected, f"duplicate or unknown difference row {index}")
        time = expected.pop(index)
        with localcontext() as ctx:
            ctx.prec = 50
            try:
                actual = Decimal(text)
            except InvalidOperation as error:
                raise ValueError("Expected a numeric difference") from error
            check(actual.is_finite(), "finite difference")
            g1 = [Decimal(readings[w, time][0]) for w in SCOPES["1", scope].split()]
            g2 = [Decimal(readings[w, time][0]) for w in SCOPES["2", "all"].split()]
            exact = sum(g1) / len(g1) - sum(g2) / len(g2)
            if exact == 0:
                check(actual == 0 and not actual.is_signed(), "zero difference")
            else:
                check((actual > 0) == (exact > 0) and actual != 0, "difference sign")
                check(
                    abs(actual - exact) <= Decimal("1e-14") * abs(exact), "difference"
                )
    check(not expected, "missing difference row")
    return 2 * len(times)


def verify_plate(folder, name, differences=False):
    filename, digest, height, width, _, times = PLATES[name]
    source = (folder / filename).read_bytes()
    check(hashlib.sha256(source).hexdigest() == digest, "original digest")
    readings = reference(folder, name)

    def read_archive(suffix):
        raw = (folder / f"{name}-{suffix}.zip").read_bytes()
        check(
            raw == (folder / f"{name}-{suffix}-cli.zip").read_bytes(), "desktop and CLI"
        )
        with ZipFile(io.BytesIO(raw)) as archive:
            manifest = json.loads(archive.read("manifest.json"))
            members = manifest["files"]
            check(
                sorted(archive.namelist()) == sorted(["manifest.json", *members]),
                "archive members",
            )
            files = {}
            for path, metadata in members.items():
                data = archive.read(path)
                check(
                    metadata
                    == {"bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()},
                    path,
                )
                files[path] = data
        member = manifest["members"]["plate"]
        check(
            member["sha256"] == digest and member["bytes"] == len(source),
            "source identity",
        )
        plate = manifest["plate"]
        check(
            (plate["rows"], plate["columns"], plate["rounds"])
            == (height, width, len(times)),
            "dimensions",
        )
        check(
            plate["unit"] is None
            and plate["orientation_warning"] == (name == "fluorescence"),
            "plate metadata",
        )
        check(
            manifest["view"]["groups"]
            == {
                "1": {"wells": [2, width + 2, 2 * width + 2], "omit": [2 * width + 2]},
                "2": {"wells": [3, width + 3], "omit": []},
            },
            "declared membership",
        )
        return raw, manifest, files

    raw, manifest, files = read_archive("groups")
    expected = dict(readings)
    table = csv.reader(io.StringIO(files["measurements.csv"].decode()))
    check(
        next(table)
        == ["well", "elapsed_s", "reading", "status", "source_line", "source_column"],
        "raw headings",
    )
    for well, elapsed, token, status, line, col in table:
        key = well, int(elapsed) if elapsed else None
        check(
            status == "value" and expected.pop(key, None) == (token, line, col),
            f"reading {key}",
        )
    check(
        not expected and len(readings) == height * width * len(times),
        "measurement count",
    )
    count = check_groups(files["groups.csv"], readings, times)
    if name == "kinetic":
        check({"groups.svg", "groups.png"} <= set(files), "group charts")
        check(
            manifest["figure"]["group_means"]["visible_measured_counts"]
            == [len(times)] * 2,
            "plotted means",
        )
    result = {
        "name": name,
        "sha256": hashlib.sha256(raw).hexdigest(),
        "rows": count,
        "readings": len(readings),
    }
    if differences:
        diff_raw, diff_manifest, diff_files = read_archive("difference")
        check(
            diff_manifest["view"] == {**manifest["view"], "reference_group": "2"},
            "comparison view",
        )
        for kept_file, original in files.items():
            check(diff_files.get(kept_file) == original, f"unchanged {kept_file}")
        check("difference.csv" in diff_files, "difference table")
        diff_rows = check_differences(diff_files["difference.csv"], readings, times)
        diff_charts = {"difference.svg", "difference.png"}
        if name == "kinetic":
            check(diff_charts <= set(diff_files), "difference charts")
            check(
                diff_manifest["figure"]["difference"]["visible_measured_counts"]
                == [len(times)] * 2,
                "plotted differences",
            )
        else:
            check(diff_charts.isdisjoint(diff_files), "unexpected difference charts")
        result["difference"] = {
            "sha256": hashlib.sha256(diff_raw).hexdigest(),
            "rows": diff_rows,
        }
    return result


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("folder", type=Path)
    args.add_argument("--differences", action="store_true")
    parsed = args.parse_args()
    print(
        json.dumps(
            [verify_plate(parsed.folder, name, parsed.differences) for name in PLATES],
            indent=2,
        )
    )
