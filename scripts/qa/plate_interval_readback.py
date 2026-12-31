"""Independent readback of kinetic plate interval exports against the pinned run.
Only use a trusted local QA folder."""

import argparse
import csv
import hashlib
import io
import json
import math
from fractions import Fraction
from pathlib import Path
from zipfile import ZipFile

from scripts.qa.plate_readback import PLATES, reference

INTERVAL = [1, 6]
SAMPLE_WELLS = ("A3", "A4", "H2", "H3")
HEADER = [
    "well",
    "start_s",
    "end_s",
    "rounds",
    "missing",
    "overflow",
    "start_reading",
    "end_reading",
    "change",
    "area_signal_s",
    "time_mean",
    "start_line",
    "end_line",
    "source_column",
]


def _interval_metrics(span, tokens):
    ys = [Fraction(tok) for tok in tokens]
    weights = [
        Fraction(span[1] - span[0], 2),
        *(Fraction(span[i + 1] - span[i - 1], 2) for i in range(1, len(span) - 1)),
        Fraction(span[-1] - span[-2], 2),
    ]
    duration = Fraction(span[-1] - span[0])
    assert sum(weights) == duration
    area = sum((w * y for w, y in zip(weights, ys, strict=True)), Fraction(0))
    return ys[-1] - ys[0], area, area / duration


def _check_float(text, exact):
    assert text and text == text.strip() and "_" not in text
    value = float(text)
    assert math.isfinite(value) and value == float(exact)
    assert not (value == 0.0 and math.copysign(1.0, value) < 0)
    return value


def verify(folder):
    if not __debug__:
        raise AssertionError("Run without -O so assertions are active")
    filename, digest, rows, cols, _, times = PLATES["kinetic"]
    readings = reference(folder, "kinetic")
    raw = (folder / "interval.zip").read_bytes()
    assert raw == (folder / "interval-cli.zip").read_bytes()
    with ZipFile(io.BytesIO(raw)) as z:
        names = z.namelist()
        manifest = json.loads(z.read("manifest.json").decode("utf-8"))
        members = manifest["files"]
        assert len(names) == len(set(names)) and isinstance(members, dict)
        assert set(names) == {"manifest.json", *members}
        files = {path: z.read(path) for path in members}
        for path, meta in members.items():
            data = files[path]
            assert meta == {
                "bytes": len(data),
                "sha256": hashlib.sha256(data).hexdigest(),
            }
    plate = manifest["members"]["plate"]
    assert (
        plate["sha256"] == digest
        and plate["bytes"] == (folder / filename).stat().st_size
    )
    interval = manifest["view"]["interval"]
    assert (
        type(interval) is list
        and interval == INTERVAL
        and all(type(i) is int for i in interval)
    )
    span = times[interval[0] : interval[1] + 1]
    assert span == list(range(150, 901, 150))
    table = list(
        csv.reader(io.StringIO(files["interval.csv"].decode("utf-8"), newline=""))
    )
    wells = [f"{chr(65 + r)}{c + 1}" for r in range(rows) for c in range(cols)]
    assert (
        table
        and table[0] == HEADER
        and len(wells) == 96
        and len(table) - 1 == len(wells)
    )
    samples, meta = {}, (str(span[0]), str(span[-1]), str(len(span)), "0", "0")
    changes, means = {}, {}
    for well, row in zip(wells, table[1:], strict=True):
        assert len(row) == len(HEADER)
        (
            w,
            s_t,
            e_t,
            rnd,
            miss,
            over,
            s_tk,
            e_tk,
            chg,
            area_s,
            mean_s,
            s_ln,
            e_ln,
            col,
        ) = row
        pts = [readings[well, t] for t in span]
        ref_s, ref_e = pts[0], pts[-1]
        assert all(c == ref_s[2] for _, _, c in pts)
        assert (w, s_t, e_t, rnd, miss, over) == (well, *meta)
        assert (s_tk, e_tk, s_ln, e_ln, col) == (
            ref_s[0],
            ref_e[0],
            ref_s[1],
            ref_e[1],
            ref_s[2],
        )
        change, area, mean = _interval_metrics(span, [tok for tok, _, _ in pts])
        vals = (
            _check_float(chg, change),
            _check_float(area_s, area),
            _check_float(mean_s, mean),
        )
        changes[well], means[well] = change, mean
        if well in SAMPLE_WELLS:
            samples[well] = {
                "start_reading": s_tk,
                "end_reading": e_tk,
                "change": vals[0],
                "area_signal_s": vals[1],
                "time_mean": vals[2],
                "start_line": int(s_ln),
                "end_line": int(e_ln),
                "source_column": int(col),
            }
    assert set(samples) == set(SAMPLE_WELLS)
    for values, expected in ((changes, "H3"), (means, "H2")):
        largest = max(values.values())
        assert [w for w in wells if values[w] == largest] == [expected]
    return {
        "archive": "interval.zip",
        "sha256": hashlib.sha256(raw).hexdigest(),
        "source_sha256": digest,
        "wells": len(wells),
        "readings": len(wells) * len(span),
        "interval_s": [span[0], span[-1]],
        "samples": samples,
        "largest_change": "H3",
        "largest_time_mean": "H2",
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    print(json.dumps(verify(parser.parse_args().folder), indent=2))
