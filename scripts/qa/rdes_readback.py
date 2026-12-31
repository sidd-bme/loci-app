"""Read the three local desktop/tests/rdes.qa.mjs exports independently.

Use only with the named public examples and local QA output. The RDML 1.3
example supplies a second representation of the same readings. Preserve both
sets of reported calls. Do not import Loci or fit any curves.
"""

import argparse
import csv
import io
import json
import struct
from decimal import Decimal
from hashlib import sha256
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile

DIGESTS = {
    "amplification": "9a217e9ae1ba58f062b0d37abe85993080a976de7795e65837fbaa722329f791",
    "melting": "84043da977b09535fa973becba2648381ff7eedd1b1d2f917981a2ff1ab13ad4",
    "rdml": "1cd9375b23fbf9e7c9ba4c82654ec06ff1d1ebf5af9aaacfde0f3723b2693d74",
}
CASES = {
    "amplification": ("amplification", "F5", "F6", 9),
    "melting": ("melting", "F5", "F6", 54),
    "failed": ("amplification", "A1", "A11", 37),
}
FILES = {"manifest.json", "calls.csv", "fluorescence.csv", "figure.svg", "figure.png"}


def bounded(path, limit):
    assert path.is_file() and not path.is_symlink() and 0 < path.stat().st_size <= limit
    with path.open("rb") as handle:
        data = handle.read(limit + 1)
    assert len(data) <= limit
    return data


def table(raw):
    return list(csv.reader(io.StringIO(raw.decode()), delimiter=","))


def originals(folder):
    inputs, members = {}, {}
    for role, expected in DIGESTS.items():
        name = "example_1_3.rdml" if role == "rdml" else f"RDES_v1_0_example_{role}.tsv"
        data = bounded(folder / name, 100_000)
        assert sha256(data).hexdigest() == expected
        if role == "rdml":
            with ZipFile(io.BytesIO(data)) as z:
                content = z.read("rdml_data.xml")
                xml = ET.fromstring(content)
                archive = {
                    "sha256": expected,
                    "bytes": len(data),
                    "encoding": "zip-utf8",
                }
            continue
        members[role] = {"sha256": expected, "encoding": "utf-8", "bytes": len(data)}
        header, *rows = list(csv.reader(io.StringIO(data.decode()), delimiter="\t"))
        assert header[-1] == "" and len(rows) == 90
        inputs[role] = header[7:-1], {r[0]: (i, r) for i, r in enumerate(rows, 2)}

    for node in xml.iter():
        node.tag = node.tag.rsplit("}", 1)[-1]
    reactions = xml.findall("experiment/run/react")
    assert len(reactions) == 90 and len({r.get("id") for r in reactions}) == 90
    # The XML order differs from both tables. Check all six fields against definitions,
    # then reconstruct physical addresses and independent per-role coordinates.
    samples = {n.get("id"): n.findtext("type") for n in xml.findall("sample")}
    targets = {
        n.get("id"): (n.findtext("type"), n.find("dyeId").get("id"))
        for n in xml.findall("target")
    }
    grid = xml.find("experiment/run/pcrFormat")
    assert [
        grid.findtext(x) for x in ("rows", "columns", "rowLabel", "columnLabel")
    ] == ["8", "12", "ABC", "123"]
    ordered = {}
    excluded = set()
    for i, react in enumerate(sorted(reactions, key=lambda n: int(n.get("id"))), 1):
        y, x = divmod(int(react.get("id")) - 1, 12)
        address = chr(65 + y) + str(x + 1)
        (block,) = react.findall("data")
        if block.find("excl") is not None:
            excluded.add(address)
        sample = react.find("sample").get("id")
        target = block.find("tar").get("id")
        for _, records in inputs.values():
            assert records[address][1][:6] == [
                address,
                sample,
                samples[sample],
                target,
                *targets[target],
            ]
        ordered[address] = (i, react.get("id"), block)
    assert excluded == {"D1", "F1", "G4", "B6", "D8", "D11", "D12", "H7", "E9"}
    checks = {}
    for role, points, coord in (
        ("amplification", "adp", "cyc"),
        ("melting", "mdp", "tmp"),
    ):
        axis, rows = inputs[role]
        assert len(rows) == 90
        numeric = missing = failed = count = 0
        for reaction in reactions:
            y, x = divmod(int(reaction.get("id")) - 1, 12)
            well = chr(65 + y) + str(x + 1)
            _, row = rows[well]
            block = reaction.find("data")
            assert (
                reaction.find("sample").get("id") == row[1]
                and block.find("tar").get("id") == row[3]
            )
            for observed, token, value in zip(
                block.findall(points), axis, row[7:], strict=True
            ):
                assert Decimal(observed.findtext(coord)) == Decimal(token)
                assert (
                    observed.findtext("fluor") == value and Decimal(value).is_finite()
                )
                count += 1
            if role == "amplification":
                assert Decimal(block.findtext("cq")) != Decimal(row[6])
            else:
                assert block.find("meltTemp") is None
            failed += row[6] == "-1.0"
            missing += not row[6]
            numeric += row[6] not in ("", "-1.0")
        assert (count, numeric, failed, missing) == (
            (3420, 55, 35, 0) if points == "adp" else (7380, 82, 0, 8)
        )
        checks[role] = {
            "points": count,
            "reported": numeric,
            "missing": missing,
            "failed": failed,
        }
    return (
        inputs,
        members,
        checks,
        archive,
        sha256(content).hexdigest(),
        ordered,
        excluded,
    )


def figure(files, axis, rows, cursor, amp, spec, excluded):
    # Project the original numbers using the published axes. Check every plotted vertex.
    svg = files["figure.svg"]
    assert b"<!" not in svg and b"\x00" not in svg
    root = ET.fromstring(svg)
    text = [e.text for e in root.findall("{*}text")]
    assert ("Cycle" if amp else "Temperature (deg C)") in text
    assert "Fluorescence (unit unspecified)" in text and spec["cursor"] == float(
        axis[cursor]
    )
    x0, x1 = spec["x"]["limits"]
    y0, y1 = spec["y"]["limits"]
    assert (x0, x1) == (float(axis[0]), float(axis[-1]))
    values = [float(value) for _, _, row in rows for value in row[7:]]
    margin = (max(values) - min(values)) * 0.04
    assert (
        abs(y0 - min(values) + margin) < 1e-8 and abs(y1 - max(values) - margin) < 1e-8
    )
    ticks = root.findall("{*}text")[2:-2]
    assert len(ticks) >= 4
    for item in ticks:
        v = float(item.text)
        if item.get("text-anchor") == "end":
            assert abs(float(item.get("y")) - 390 + 332 * (v - y0) / (y1 - y0)) < 0.001
        else:
            assert item.get("text-anchor") == "middle"
            assert abs(float(item.get("x")) - 84 - 594 * (v - x0) / (x1 - x0)) < 0.001
    paths = [
        p
        for p in root.findall("{*}polyline")
        if p.get("stroke-width") == "1.7" and len(p.get("points").split()) == len(axis)
    ]
    assert len(paths) == 2 and len(root.findall("{*}circle")) == 2
    for j, ((ordinal, _, row), line) in enumerate(zip(rows, paths, strict=True)):
        label = (
            f"{row[0]} #{ordinal} excl."
            if row[0] in excluded
            else f"{ordinal} ({row[0]})"
        )
        assert label in text
        assert line.get("stroke-dasharray") == ("6 4" if j else None)
        for x, y, point in zip(axis, row[7:], line.get("points").split(), strict=True):
            u, v = map(float, point.split(","))
            assert abs(u - (84 + 594 * (float(x) - x0) / (x1 - x0))) < 0.00006
            assert abs(v - (386 - 332 * (float(y) - y0) / (y1 - y0))) < 0.00006
    png = files["figure.png"]
    assert png.startswith(b"\x89PNG\r\n\x1a\n") and struct.unpack(
        ">II", png[16:24]
    ) == (2160, 1350)


def rdes_tables(selected, axis, amp):
    calls = [
        [
            "reading",
            "well",
            "reported_cq" if amp else "reported_tm_c",
            "state",
            "source_line",
            "source_column",
        ]
    ]
    points = [
        [
            "reading",
            "well",
            "cycle" if amp else "temperature_c",
            "fluorescence",
            "state",
            "source_line",
            "source_column",
        ]
    ]
    for ordinal, line, row in selected:
        token = row[6]
        state = "missing" if not token else "failed" if token == "-1.0" else "reported"
        calls.append([str(ordinal), row[0], token, state, str(line), "7"])
        for col, (x, y) in enumerate(zip(axis, row[7:], strict=True), 8):
            points.append(
                [
                    str(ordinal),
                    row[0],
                    x,
                    y,
                    "measured" if y else "missing",
                    str(line),
                    str(col),
                ]
            )
    return calls, points


def rdml_tables(selected, ordered, amp):
    location = ["react_id", "data_index", "excluded"]
    calls = [
        [
            "reading",
            "well",
            "reported_cq" if amp else "reported_tm_c",
            "state",
            *location,
        ]
    ]
    if amp:
        calls[0].extend(
            ["rdes_cq", "rdes_state", "rdes_line", "rdes_column", "agreement"]
        )
    points = [
        [
            "reading",
            "well",
            "cycle" if amp else "temperature_c",
            "fluorescence",
            "state",
            *location,
            "point_index",
        ]
    ]
    for ordinal, line, row in selected:
        well = row[0]
        index, identifier, block = ordered[well]
        assert index == ordinal
        coords = [identifier, "1", "1" if block.find("excl") is not None else "0"]
        token = block.findtext("cq") if amp else ""
        call = [str(ordinal), well, token, "reported" if amp else "missing", *coords]
        if amp:
            call += [
                row[6],
                "failed" if row[6] == "-1.0" else "reported",
                str(line),
                "7",
                "different",
            ]
        calls.append(call)
        for j, point in enumerate(block.findall("adp" if amp else "mdp"), 1):
            pos = point.findtext("cyc" if amp else "tmp")
            points.append(
                [
                    str(ordinal),
                    well,
                    pos,
                    point.findtext("fluor"),
                    "measured",
                    *coords,
                    str(j),
                ]
            )
    return calls, points


def check_differences(files, manifest, selected, axis, amp, cursor):
    (a, line_a, left), (b, line_b, right) = selected
    rows = table(files["trace_difference.csv"])
    assert rows[0] == [
        "reading", "comparison", "cycle" if amp else "temperature_c",
        "selected_value", "comparison_value", "selected_minus_comparison",
        "selected_state", "comparison_state", "selected_line", "comparison_line",
        "source_column", "in_view", "at_cursor",
    ]
    values = []
    for i, (x, y, z, row) in enumerate(zip(axis, left[7:], right[7:], rows[1:], strict=True)):
        delta = Decimal(y) - Decimal(z)
        assert Decimal(row[5]) == delta
        values.append(delta)
        assert row[:5] == [str(a), str(b), x, y, z]
        assert row[6:] == [
            "measured", "measured", str(line_a), str(line_b), str(i + 8), "1", str(int(i == cursor))
        ]
    summary = manifest["trace_difference"]["in_view"]
    assert summary["paired"] == len(axis) and summary["absent"] == summary["missing"] == 0
    assert Decimal(summary["minimum"]) == min(values) and Decimal(summary["maximum"]) == max(values)


def check(folder, output, rdml=False):
    inputs, tables, counts, archive, xml_sha, ordered, excluded = originals(folder)
    members = (
        {"rdml": archive, "amplification": tables["amplification"]} if rdml else tables
    )
    result, run = {}, None
    expected = FILES if rdml else FILES | {"trace_difference.csv"}
    for revision, (case, (role, a, b, cursor)) in enumerate(CASES.items(), 1):
        if rdml and b == "F6":
            b = "B6"
        amp = role == "amplification"
        raw = bounded(output / f"{case}.zip", 2_000_000)
        assert raw == bounded(output / f"{case}-cli.zip", 2_000_000)
        with ZipFile(io.BytesIO(raw)) as z:
            assert len(z.namelist()) == len(expected) and set(z.namelist()) == expected
            assert all(info.file_size <= 2_000_000 for info in z.infolist())
            files = {name: z.read(name) for name in expected}
        text = b"".join(files[n] for n in expected if n != "figure.png")
        for token in (
            b"RDES_v1_0_example",
            b"example_1_3.rdml",
            b"gDNA",
            b"Exon ",
            b"SYBRGreen",
            b"NTC",
            bytes(folder),
            bytes(output),
        ):
            assert token not in text
        manifest = json.loads(files.pop("manifest.json"))
        assert (
            manifest["reader"] == ("rdml-v1.3/1" if rdml else "rdes-v1/1")
            and manifest["revision"] == revision
        )
        assert manifest["members"] == members and manifest["trace"] == role
        assert manifest["files"] == {
            n: {"bytes": len(d), "sha256": sha256(d).hexdigest()}
            for n, d in files.items()
        }
        run = run or manifest["run"]
        assert run == manifest["run"] and len(bytes.fromhex(run)) == 32
        axis, rows = inputs[role]
        if rdml:
            assert manifest["layout"] == [8, 12] and manifest["xml_sha256"] == xml_sha
            assert bool(manifest["pairing"]) == amp
            selected = [(ordered[w][0], *rows[w]) for w in (a, b)]
        else:
            selected = [
                (inputs["amplification"][1][w][0] - 1, *rows[w]) for w in (a, b)
            ]
            check_differences(files, manifest, selected, axis, amp, cursor)
        assert manifest["view"] == {
            "reading": selected[0][0] - 1,
            "compare": selected[1][0] - 1,
            "trace": role,
            "cursor": cursor,
            "window": None,
        }
        calls, points = (
            rdml_tables(selected, ordered, amp)
            if rdml
            else rdes_tables(selected, axis, amp)
        )
        assert (
            table(files["calls.csv"]) == calls
            and table(files["fluorescence.csv"]) == points
        )
        figure(
            files,
            axis,
            selected,
            cursor,
            amp,
            manifest["figure"],
            excluded if rdml else set(),
        )
        result[case] = {
            "sha256": sha256(raw).hexdigest(),
            "view": manifest["view"],
            "points": len(points) - 1,
        }
    return {
        "sources": DIGESTS,
        "counts": counts,
        "run": run,
        "archives": result,
        "rdml_cq_disagreements": 90,
        **({"excluded": sorted(excluded), "xml_sha256": xml_sha} if rdml else {}),
    }


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Run without -O to check the exports.")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("originals", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument(
        "--rdml", action="store_true", help="Check the RDML and RDES comparison"
    )
    args = parser.parse_args()
    print(json.dumps(check(args.originals, args.output, args.rdml), indent=2))
