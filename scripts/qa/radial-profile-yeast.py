"""Offline numerical and simulated-export fixture from the Cell-ACDC public example."""

import argparse
import csv
import hashlib
import io
import json
import math
import runpy
import shutil
import zipfile
from contextlib import closing
from pathlib import Path

import numpy as np
from loci_engine.radial_profile import export_profile
from loci_engine.research_project import ResearchProject
from loci_engine.workbench import Workbench

yeast = runpy.run_path(str(Path(__file__).with_name("temporal-event-yeast.py")))


def check(archive, output):
    # The existing fixture pins the original archive, label counts, time and calibration.
    yeast["run"](archive, output)
    raw, labels, reference = yeast["load"](archive)
    panel = json.loads((output / "panel.json").read_text())
    graph = panel["record"]["result"]
    study = output / "event.loci-study"
    simulated = output / "SIMULATED-radial.loci-study"
    shutil.copytree(study, simulated)
    request = {
        "result_id": graph["id"],
        "revision_hash": graph["revision_hash"],
        "radial_profile": {
            "start_frame_id": panel["record"]["inputs"][0]["result_id"],
            "start_label": 1,
            "channel": 0,
            "width": 0.75,
            "rings": 5,
            "unit": "um",
        },
    }
    with closing(Workbench(ResearchProject(simulated))) as w:
        assert w.project.review_state(graph["id"]) is None
        w.project.review(
            graph["id"],
            graph["revision_hash"],
            "reviewed",
            actor_id="SIMULATED-QA",
            reason="Automated export exercise only",
        )
        view = w.execute("tracking_result", request)
        assert view["source_sha256"] == panel["movie_sha256"]
        assert view["graph_sha256"] == panel["graph_sha256"]
        expected = []
        for row, t in zip(view["frames"], yeast["FRAMES"], strict=True):
            assert row["elapsed_s"] == float(reference[t]["time_seconds"])
            if t == yeast["WITHHELD"]:
                assert (
                    row["status"] == "missing"
                    and row["rings"] is None
                    and row["t"] is None
                )
                expected.append(None)
                continue
            assert row["t"] == t and row["label"] == 1
            # Independent whole-plane classification using the deposited mask, integer
            # pixel sums and squared radii. Neither the result arrays nor the measured
            # centres/edges are used to generate expected values.
            pixels = [(x, y) for y, x in np.argwhere(labels[t] == 1).tolist()]
            cx, cy = (sum(axis) / len(pixels) for axis in zip(*pixels, strict=True))
            assert row["centre_yx"] == [cy, cx]
            bands = [[] for _ in range(5)]
            for (y, x), value in np.ndenumerate(raw[t]):
                distance2 = ((x - cx) ** 2 + (y - cy) ** 2) * 0.227**2
                for i in range(5):
                    if (0.75 * i) ** 2 <= distance2 < (0.75 * (i + 1)) ** 2:
                        bands[i].append(int(value))
                        break
            oracle = [
                {"count": len(v), "mean": sum(v) / len(v), "clipped": False}
                for v in bands
            ]
            assert row["rings"] == oracle
            expected.append(oracle)
        path = output / "reference.zip"
        receipt = export_profile(
            w, {**request, "profile_sha256": view["profile_sha256"]}, str(path)
        )
        assert receipt["rows"] == 45
        assert receipt["sha256"] == hashlib.sha256(path.read_bytes()).hexdigest()
        with zipfile.ZipFile(path) as z:
            assert json.loads(z.read("radial-profile.json")) == view
            rows = list(
                csv.DictReader(io.StringIO(z.read("radial-profile.csv").decode()))
            )
            assert len(rows) == 45
            for i, row in enumerate(rows):
                assert (
                    int(row["frame"]) == (i // 5) + 1 and int(row["ring"]) == i % 5 + 1
                )
                if expected[i // 5] is None:
                    assert row["raw_mean"] == row["pixel_count"] == ""
                else:
                    oracle = expected[i // 5][i % 5]
                    assert int(row["pixel_count"]) == oracle["count"]
                    assert math.isclose(
                        float(row["raw_mean"]), oracle["mean"], rel_tol=1e-15
                    )
    with closing(Workbench(ResearchProject(study))) as w:
        assert w.project.review_state(graph["id"]) is None
        preview = w.execute("tracking_result", request)
        assert not preview["reviewed"] and preview["frames"] == view["frames"]
    (output / "profile.json").write_text(json.dumps(preview, allow_nan=False))
    report = {
        "schema": "loci.radial-yeast-qa/v1",
        "archive_sha256": panel["archive_sha256"],
        "movie_sha256": panel["movie_sha256"],
        "graph_sha256": panel["graph_sha256"],
        "track": panel["track"],
        "request": request,
        "expected": expected,
        "receipt": receipt,
        "review": "SIMULATED on a separate study copy. No scientific review.",
    }
    (output / "radial.json").write_text(
        json.dumps(report, indent=2, allow_nan=False) + "\n"
    )
    print(json.dumps(receipt))


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("archive", type=Path)
    cli.add_argument("output", type=Path)
    args = cli.parse_args()
    check(args.archive.resolve(strict=True), args.output.resolve())
