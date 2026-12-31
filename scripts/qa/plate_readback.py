"""Check the public plate-reader journey directly against the pinned exports.

Use Python's CSV reader, source coordinates and the SVG DOM independently
of the product. Only use a trusted local QA output directory.
"""

import argparse
import csv
import hashlib
import io
import json
from decimal import Decimal
from pathlib import Path
from xml.etree import ElementTree
from zipfile import ZipFile

# filename, digest, well grid dimensions, first source row, recorded times
PLATES = {
    "kinetic": (
        "moved.txt",
        "b5e3adb257dedf382ac81db0977f9edc63255f4a712c51519a420518b85e171b",
        8,
        12,
        49,
        list(range(0, 1801, 150)),
    ),
    "absorbance": (
        "absorbance.csv",
        "5ccb543b44f6d3d702843ea81132d6289121124b984191cba1dc57d4e85691ee",
        8,
        12,
        7,
        [None],
    ),
    "fluorescence": (
        "fluorescence.csv",
        "4ed461b1a2686128dd27716f5f0abc15a5816cdd8b54c791a0b66bb99f91d2e5",
        16,
        24,
        11,
        [None],
    ),
}


def reference(folder, name):
    file, digest, rows, cols, start, times = PLATES[name]
    data = (folder / file).read_bytes()
    assert hashlib.sha256(data).hexdigest() == digest
    kinetic = name == "kinetic"
    source = list(
        csv.reader(
            io.StringIO(data.decode("utf-8-sig")), delimiter="\t" if kinetic else ","
        )
    )
    readings = {}
    for t, elapsed in enumerate(times):
        if kinetic:
            h, m, s = map(int, source[start - 1 + t][0].split(":"))
            assert h * 3600 + m * 60 + s == elapsed
        for r in range(rows):
            for c in range(cols):
                well = chr(65 + r) + str(c + 1)
                line = start + (t if kinetic else r)
                col = source[start - 2].index(well) + 1 if kinetic else c + 2
                if not kinetic:
                    assert source[start - 2][col - 1] == str(c + 1) and source[
                        line - 1
                    ][0] == chr(65 + r)
                readings[(well, elapsed)] = (
                    source[line - 1][col - 1],
                    str(line),
                    str(col),
                )
    return readings


def verify(folder, record, display, via_cli):
    name = record["name"]
    expected = reference(folder, name)
    archive = folder / (name + ("-cli.zip" if via_cli else ".zip"))
    sha = hashlib.sha256(archive.read_bytes()).hexdigest()
    assert sha == record["exported" if via_cli else "receipt"]["archive_sha256"]
    with ZipFile(archive) as z:
        header = json.loads(z.read("manifest.json"))
        table = list(csv.DictReader(io.StringIO(z.read("measurements.csv").decode())))
        svg = ElementTree.fromstring(z.read("plate.svg"))
        for file, meta in header["files"].items():
            assert hashlib.sha256(z.read(file)).hexdigest() == meta["sha256"]
    assert header["members"]["plate"]["sha256"] == PLATES[name][1]
    assert header["plate"]["orientation_warning"] == (name == "fluorescence")
    assert header["plate"]["unit"] is None
    assert len(table) == len(expected)
    actual = {}
    for row in table:
        elapsed = int(row["elapsed_s"]) if row["elapsed_s"] else None
        assert row["status"] == "value"
        actual[(row["well"], elapsed)] = (
            row["reading"],
            row["source_line"],
            row["source_column"],
        )
    assert actual == expected
    lo, hi = (fn(float(x[0]) for x in expected.values()) for fn in (min, max))
    assert header["figure"]["scale"] == [lo, hi]
    instant = 150 if name == "kinetic" else None
    assert header["figure"]["elapsed_s"] == instant
    cells = [node for node in svg.iter() if "data-well" in node.attrib]
    shown = {
        well: float(Decimal(x[0])) for (well, t), x in expected.items() if t == instant
    }
    assert len(cells) == len(shown)
    for i, (well, value) in enumerate(shown.items()):
        node = cells[i]
        assert (
            node.get("data-well") == well and float(node.attrib["data-value"]) == value
        )
        assert int(node.attrib["data-index"]) == i
        pos = (value - lo) / (hi - lo)
        color = tuple(
            round(a * (1 - pos) + b * pos) for a, b in ((228, 0), (241, 99), (238, 106))
        )
        circle = node.find("{http://www.w3.org/2000/svg}circle")
        assert circle.get("fill") == "#" + bytes(color).hex()
        if name == "fluorescence":
            assert display[i][1] == str(well in ("P24", "A1")).lower()
            assert display[i][2] == f"rgb{color}"
    return {
        "archive": archive.name,
        "sha256": sha,
        "readings": len(actual),
        "map_wells": len(shown),
        "elapsed": instant,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    folder = parser.parse_args().folder
    receipt = json.loads((folder / "receipt.json").read_bytes())
    assert __debug__ and receipt["status"] == "passed"
    assert [record["name"] for record in receipt["verified"]] == list(PLATES)
    checks = [
        verify(folder, record, receipt["display"], via_cli)
        for record in receipt["verified"]
        for via_cli in (False, True)
    ]
    print(json.dumps(checks, indent=2))
