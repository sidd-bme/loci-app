"""Independent rational-arithmetic check on a public radial QA study with a simulated review."""

import argparse
import csv
import hashlib
import io
import json
import math
import runpy
import zipfile
from collections import defaultdict
from contextlib import closing
from fractions import Fraction
from itertools import combinations
from pathlib import Path
from xml.etree import ElementTree

import numpy as np
import tifffile
from loci_engine.particle_motion import export_motion
from loci_engine.research_project import ResearchProject
from loci_engine.workbench import Workbench


def centroid(mask):
    y, x = np.nonzero(mask)
    return Fraction(int(x.sum()), x.size), Fraction(int(y.sum()), y.size)


def reference(original, radial):
    """Read original label pixels or threshold the TIFF. Keep exact rational seconds."""
    if radial["schema"] == "loci.radial-beads-qa/v1":
        beads = runpy.run_path(str(Path(__file__).with_name("radial-profile-beads.py")))
        assert hashlib.sha256(original.read_bytes()).hexdigest() == beads["SHA256"]
        with tifffile.TiffFile(original) as movie:
            planes = ElementTree.fromstring(movie.ome_metadata).findall(
                ".//{*}Pixels/{*}Plane"
            )
            for t in range(9):
                stamp = planes[t].attrib
                assert int(stamp["TheT"]) == t and stamp["DeltaTUnit"] == "ms"
                seconds = Fraction(stamp["DeltaT"]) / 1000
                x, y = centroid(movie.pages[t].asarray()[154:186, 216:248] >= 175)
                yield t, seconds, x, y
    else:
        assert radial["schema"] == "loci.radial-yeast-qa/v1"
        yeast = runpy.run_path(str(Path(__file__).with_name("temporal-event-yeast.py")))
        _, labels, times = yeast["load"](original)
        for t in yeast["FRAMES"]:
            seconds = t * Fraction("180.43")
            assert math.isclose(
                float(seconds), float(times[t]["time_seconds"]), rel_tol=1e-15
            )
            if t == yeast["WITHHELD"]:
                yield None, seconds, None, None
            else:
                yield t, seconds, *centroid(labels[t] == 1)


def expected(rows, scale, by):
    groups = defaultdict(list)
    observed = [i for i, row in enumerate(rows) if row[0] is not None]
    for i, j in combinations(observed, 2):
        t0, s0, x0, y0 = rows[i]
        t1, s1, x1, y1 = rows[j]
        dt = s1 - s0
        distance2 = ((x1 - x0) ** 2 + (y1 - y0) ** 2) * scale**2
        gap = any(rows[k][0] is None for k in range(i + 1, j))
        indices = [rows[k][0] for k in observed if i <= k <= j]
        skip = indices != list(range(t0, t1 + 1))
        groups[dt if by == "seconds" else j - i].append((dt, distance2, gap, skip))
    for lag, pairs in sorted(groups.items()):
        times, distances, gaps, skips = zip(*pairs, strict=True)
        yield {
            "lag": float(lag),
            "min_s": float(min(times)),
            "max_s": float(max(times)),
            "msd": float(sum(distances) / len(pairs)),
            "pairs": len(pairs),
            "gap_pairs": sum(gaps),
            "skipped_t_pairs": sum(skips),
            "uncertain_pairs": 0,
        }


def close(actual, precise):
    assert math.isclose(actual, float(precise), rel_tol=2e-12, abs_tol=1e-14), (
        actual,
        precise,
    )


def verify(rows, scale, view, lags):
    previous = None
    for index, (measured, (t, stamp, x, y)) in enumerate(
        zip(view["frames"], rows, strict=True)
    ):
        assert measured["t"] == t and measured["frame"] == index + 1
        close(measured["elapsed_s"], stamp)
        if t is None:
            assert measured["status"] == "missing" and "step" not in measured
            continue
        assert measured["centre_yx"] == [float(y), float(x)] and measured["label"] == 1
        close(measured["from_start"], math.dist((x, y), rows[0][2:]) * scale)
        if previous is None:
            assert measured["step"] is None
        else:
            t0, s0, x0, y0 = rows[previous]
            step = measured["step"]
            assert (
                step["skipped_t"] == t - t0 - 1 and step["from_frame"] == previous + 1
            )
            close(step["dt_s"], stamp - s0)
            close(step["dx"], (x - x0) * scale)
            close(step["dy"], (y - y0) * scale)
            close(step["distance"], math.sqrt((x - x0) ** 2 + (y - y0) ** 2) * scale)
        previous = index
    for measured, target in zip(view["lags"], lags, strict=True):
        for key, value in target.items():
            if isinstance(value, int):
                assert measured[key] == value
            else:
                close(measured[key], value)


def check(original, folder):
    for name in ("motion-qa.json", "motion-panel.json", "motion-reference.zip"):
        if (folder / name).exists() or (folder / name).is_symlink():
            raise FileExistsError("Choose a fresh radial QA fixture for motion.")
    radial = json.loads((folder / "radial.json").read_text())
    rows = list(reference(original, radial))
    beads = radial["schema"] == "loci.radial-beads-qa/v1"
    scale = Fraction(1) if beads else Fraction("0.227")
    study = folder / "SIMULATED-radial.loci-study"
    report = {"schema": "loci.particle-motion-qa/v1", "review": radial["review"]}
    with closing(Workbench(ResearchProject(study))) as w:
        binding = {k: radial["request"][k] for k in ("result_id", "revision_hash")}
        record = w.execute("tracking_result", binding)
        assert record["result"]["review"]["actor_id"] == "SIMULATED-QA"
        assert record["result"]["source_sha256"] == radial["movie_sha256"]
        for by in ("schedule", "seconds"):
            settings = {
                "start_frame_id": record["inputs"][0]["result_id"],
                "start_label": 1,
                "unit": "pixel" if beads else "um",
                "lag_by": by,
            }
            request = {**binding, "particle_motion": settings}
            view = w.execute("tracking_result", request)
            assert view["reviewed"] and view["graph_sha256"] == radial["graph_sha256"]
            assert view["registration"] == "none"
            lags = list(expected(rows, scale, by))
            verify(rows, scale, view, lags)
            report[by] = {"request": request, "lags": lags}
            print(
                by, len(lags), "lags,", sum(r["pairs"] for r in lags), "pairs,", lags[0]
            )
        path = folder / "motion-reference.zip"
        report["receipt"] = export_motion(
            w, {**request, "motion_sha256": view["motion_sha256"]}, str(path)
        )
        assert (
            report["receipt"]["sha256"] == hashlib.sha256(path.read_bytes()).hexdigest()
        )
        with zipfile.ZipFile(path) as archive:
            assert json.loads(archive.read("particle-motion.json")) == view
            steps = csv.DictReader(
                io.StringIO(archive.read("displacements.csv").decode())
            )
            for actual, target in zip(steps, view["frames"], strict=True):
                assert actual["motion_sha256"] == view["motion_sha256"]
                if target.get("step"):
                    close(float(actual["step_distance"]), target["step"]["distance"])
                else:
                    assert actual["step_distance"] == ""
            table = csv.DictReader(io.StringIO(archive.read("msd.csv").decode()))
            for actual, target in zip(table, lags, strict=True):
                assert actual["motion_sha256"] == view["motion_sha256"]
                close(float(actual["msd"]), target["msd"])
                assert int(actual["pairs"]) == target["pairs"]
        snapshot = w.navigation_snapshot()
        renderer = {
            "record": record,
            "view": view,
            "track": radial["track"],
            "results": snapshot["results"],
            "sources": snapshot["sources"],
            "page": w.execute(
                "tracking_result",
                {**binding, "table": "tracks", "offset": 0, "limit": 12},
            ),
        }
        assert radial["track"] <= len(renderer["page"]["rows"])
    (folder / "motion-panel.json").write_text(json.dumps(renderer, allow_nan=False))
    (folder / "motion-qa.json").write_text(
        json.dumps(report, allow_nan=False, indent=2) + "\n"
    )


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("original", type=Path, help="Original bead TIFF or Cell-ACDC ZIP")
    cli.add_argument("folder", type=Path, help="New radial QA fixture directory")
    args = cli.parse_args()
    check(args.original.resolve(strict=True), args.folder.resolve(strict=True))
