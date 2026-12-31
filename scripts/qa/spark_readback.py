"""Independently check two Loci exports from a public FlopR calibration plate.

Run only with the local output from desktop/tests/spark-signals.qa.mjs.
"""

import argparse
import csv
import io
import json
from decimal import Decimal
from hashlib import sha256
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile


def digest(b):
    return sha256(b).hexdigest()


def check(folder):
    fixture = folder / "191219_calibration_membrane.csv"
    parsed = folder / "191219_calibration_membrane_parsed.csv"
    layout = folder / "calibration_plate_layout.csv"
    assert (
        digest(fixture.read_bytes())
        == "8c512d2b5ad1f4f6bdd7d2d50a0ca4ef55a8d635f7625bff941a57dcb7d0222f"
    )
    assert (
        digest(parsed.read_bytes())
        == "f1907e0dc4956acd0693abe7a837002d93b29c63a707025c6e952d0a455900bb"
    )
    assert (
        digest(layout.read_bytes())
        == "737a53c80b75f03dac3fc6fdae39217eb8b65970399d5b3c4cb42888c56ffdab"
    )
    with fixture.open(encoding="utf-8-sig", newline="") as f:
        raw = list(csv.reader(f))
    expected = {}
    with layout.open() as f:
        assignments = {row["well"]: row for row in csv.DictReader(f)}
    with parsed.open() as f:
        for row in csv.DictReader(f):
            well = row["well"]
            assert well not in expected
            for field in ("calibrant", "media", "fluorophore", "replicate", "well"):
                assert assignments[well][field] == row[field]
            assert Decimal(row["concentration"]) == Decimal(
                assignments[well]["concentration"]
            )
            expected[well] = row
    assert len(expected) == len(assignments) == 96
    report = []
    for signal, gain, start in ((5, 60, 521), (6, 70, 643)):
        archive = folder / f"gain{gain}.zip"
        assert archive.read_bytes() == (folder / f"gain{gain}-cli.zip").read_bytes()
        with ZipFile(archive) as z:
            assert len(z.namelist()) == len(set(z.namelist())) == 5
            assert set(z.namelist()) == {
                "manifest.json",
                "measurements.csv",
                "groups.csv",
                "plate.svg",
                "difference.csv",
            }
            manifest = json.loads(z.read("manifest.json"))
            assert set(manifest["files"]) == set(z.namelist()) - {"manifest.json"}
            for name, item in manifest["files"].items():
                body = z.read(name)
                assert digest(body) == item["sha256"] and len(body) == item["bytes"]
            assert (
                manifest["view"]["signal"] == signal
                and manifest["plate"]["settings"]["gain"] == gain
            )
            assert manifest["plate"]["settings"]["integration_us"] == 40
            assert (
                manifest["plate"]["rounds"] == 1
                and "selected signal" in manifest["method"]
            )
            assert manifest["members"]["plate"]["sha256"] == digest(
                fixture.read_bytes()
            )
            svg = ET.fromstring(z.read("plate.svg"))
            assert svg.attrib["data-signal-number"] == str(signal) and svg.attrib[
                "data-gain"
            ] == str(gain)
            assert f"gain {gain}" in "".join(svg.itertext())

            def records(name):
                return list(csv.DictReader(io.StringIO(z.read(name + ".csv").decode())))

            entries = records("measurements")
            assert len(entries) == 96
            numeric = {}
            for i, entry in enumerate(entries):
                address, token, ms = raw[start + i - 1][:3]
                assert entry["well"] == address and entry["reading"] == token
                assert entry["signal"] == str(signal) and entry["gain"] == str(gain)
                assert entry["time_ms"] == ms and entry["elapsed_s"] == ""
                assert (
                    entry["source_line"] == str(start + i)
                    and entry["source_column"] == "2"
                    and entry["time_source_column"] == "3"
                )
                assert entry["excitation_nm"] == "488" and entry["emission_nm"] == "530"
                reference = expected[address][f"GFP {gain}"]
                if token == "OVER":
                    assert reference == "NA" and entry["status"] == "overflow"
                    numeric[address] = None
                else:
                    assert entry["status"] == "value" and Decimal(reference) == Decimal(
                        token
                    )
                    numeric[address] = Decimal(token)
            assert len(numeric) == 96
            limits = [
                min(x for x in numeric.values() if x is not None),
                max(x for x in numeric.values() if x is not None),
            ]
            assert list(map(float, limits)) == manifest["figure"]["scale"]
            means = []
            grouped = records("groups")
            assert len(grouped) == 2
            for r, col in zip(grouped, (1, 12)):
                wells = [f"{row}{col}" for row in "ABCD"]
                assert all(assignments[w]["calibrant"] == "fluorescein" for w in wells)
                assert r["wells"].split() == wells
                values = [numeric[w] for w in wells]
                assert int(r["overflow"]) == values.count(None)
                mean = None if None in values else sum(values) / len(values)
                assert r["mean"] == "" if mean is None else Decimal(r["mean"]) == mean
                means.append(mean)
            answer = None if None in means else means[0] - means[1]
            assert answer == (Decimal("37420.25") if gain == 60 else None)
            assert records("difference") == [
                {
                    "elapsed_s": "",
                    "scope": "all",
                    "group": "1",
                    "reference_group": "2",
                    "difference": str(answer) if answer is not None else "",
                }
            ]
            report.append(
                {
                    "signal": signal,
                    "gain": gain,
                    "readings": len(numeric),
                    "limits": list(map(float, limits)),
                    "overflow": list(numeric.values()).count(None),
                    "difference": None if answer is None else float(answer),
                    "sha256": digest(archive.read_bytes()),
                }
            )
    return report


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Run with assertions enabled")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    print(json.dumps(check(parser.parse_args().folder), indent=2))
