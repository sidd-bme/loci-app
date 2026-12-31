"""Offline renderer fixture from Padovani et al., doi:10.5281/zenodo.6795124 (CC BY 4.0)."""

import argparse
import csv
import hashlib
import io
import json
import math
import zipfile
from contextlib import closing
from pathlib import Path

import numpy as np
import tifffile
from loci_engine.research_labels_import import (
    ALIGNMENT,
    create_import_grant,
    import_labels,
)
from loci_engine.research_project import ResearchProject
from loci_engine.workbench import Workbench

PREFIX = (
    "test_data_budding_yeast/TimeLapse_2D/MIA_KC_htb1_mCitrine_flu_control_labeled/"
    "Position_1/Images/KC_2021-03-19-ASY020-1_00nM_SCGE-Subset_s1_"
)
SHA256 = "391b774888946ccd201be2ad0719a9ddd966b2d2215712ea3f4df9e52fbf9cc6"
# Zero-based source indices. The withheld observation and event are QA choices.
FRAMES = (225, 226, 228, 230, 231, 232, 234, 237, 239)
WITHHELD, EVENT = 230, 232


def load(archive):
    with archive.open("rb") as stream:
        if (
            archive.stat().st_size != 557080062
            or hashlib.file_digest(stream, "sha256").hexdigest() != SHA256
        ):
            raise ValueError("Expected the original Cell-ACDC test_data_budding_yeast.zip")
        with zipfile.ZipFile(stream) as z:

            def rows(name):
                return io.StringIO(z.read(PREFIX + name + ".csv").decode())

            def array(name):
                with np.load(io.BytesIO(z.read(PREFIX + name + ".npz")), allow_pickle=False) as d:
                    return d["arr_0"]

            meta = dict(csv.reader(rows("metadata")))
            assert float(meta["TimeIncrement"]) == 180.43
            assert float(meta["PhysicalSizeX"]) == float(meta["PhysicalSizeY"]) == 0.227
            reference = {
                int(row["frame_i"]): row
                for row in csv.DictReader(rows("acdc_output"))
                if row["Cell_ID"] == "1"
            }
            return array("phase_contr_aligned"), array("segm"), reference


def run(archive, output):
    image, masks, reference = load(archive)
    assert image.shape == masks.shape == (241, 211, 240)
    output.mkdir(parents=True, exist_ok=False)
    movie = output / "position-1.ome.tif"
    tifffile.imwrite(
        movie,
        image,
        ome=True,
        photometric="minisblack",
        metadata={
            "axes": "TYX",
            "TimeIncrement": 180.43,
            "TimeIncrementUnit": "s",
            "PhysicalSizeX": 0.227,
            "PhysicalSizeY": 0.227,
            "PhysicalSizeXUnit": "µm",
            "PhysicalSizeYUnit": "µm",
        },
    )
    study = output / "event.loci-study"
    frames, expected = [], []
    with closing(Workbench(ResearchProject.create(study, "Event time QA"))) as w:
        source = w.import_native(str(movie))
        for t in FRAMES:
            row = reference[t]
            seconds = float(row["time_seconds"])
            assert seconds == t * 180.43
            if t == WITHHELD:
                frames.append(
                    {
                        "frame_id": "withheld",
                        "time_s": seconds,
                        "missing_reason": "Mask withheld for QA",
                    }
                )
                continue
            pixels = int(np.count_nonzero(masks[t] == 1))
            assert pixels == float(row["cell_area_pxl"])
            area = float(row["cell_area_um2"])
            assert math.isclose(pixels * 0.227**2, area, rel_tol=1e-12)
            path = output / f"mask-{t}.tif"
            tifffile.imwrite(path, masks[t].astype(np.uint32), metadata={"axes": "YX"})
            grant = create_import_grant(
                w,
                str(path),
                source["id"],
                source["sha256"],
                {"t": t, "c": 0, "z": 0, "level": 0},
            )
            result = import_labels(
                w,
                {
                    "source_id": source["id"],
                    "source_sha256": source["sha256"],
                    "grant_id": grant["grant_id"],
                    "alignment": ALIGNMENT,
                },
            )["result"]
            frames.append(
                {
                    "result_id": result["id"],
                    "revision_hash": result["revision_hash"],
                    "time_s": seconds,
                }
            )
            expected.append({"frame": len(frames), "t": t, "time": seconds, "area": area})
        saved = w.execute(
            "track_results",
            {
                "frames": frames,
                "time_declaration": "Cell-ACDC time_seconds, selected frames",
                "max_distance": 3.0,
                "max_gap_frames": 1,
            },
        )["result"]
    with closing(Workbench(ResearchProject(study))) as w:
        binding = {"result_id": saved["id"], "revision_hash": saved["revision_hash"]}
        record = w.execute("tracking_result", binding)
        tracks = record["tracking"]["trajectories"]
        (index,) = [
            i
            for i, track in enumerate(tracks)
            if track[0]["frame_id"] == frames[0]["result_id"] and track[0]["label"] == "1"
        ]
        for point, ref in zip(tracks[index], expected, strict=True):
            assert point["frame_id"] == frames[ref["frame"] - 1]["result_id"]
            assert point["time_s"] == ref["time"] and point["label"] == "1"
            assert math.isclose(point["measure"], ref["area"], rel_tol=1e-12)
        pages = []
        offset = 0
        while offset is not None and offset <= index:
            page = w.execute(
                "tracking_result",
                {**binding, "table": "tracks", "offset": offset, "limit": 12},
            )
            pages.append(page)
            offset = page["next_offset"]
        snapshot = w.navigation_snapshot()
    evidence = {
        "archive_sha256": SHA256,
        "movie_sha256": saved["source_sha256"],
        "graph_sha256": record["trajectory_metrics"]["graph_sha256"],
        "event_basis": "Chosen manually for QA only",
        "track": index + 1,
        "event": FRAMES.index(EVENT) + 1,
        "expected": expected,
        "event_source_t": EVENT,
        "withheld_source_t": WITHHELD,
    }
    payload = {
        **evidence,
        "record": record,
        "pages": pages,
        "results": snapshot["results"],
        "sources": snapshot["sources"],
    }
    (output / "panel.json").write_text(json.dumps(payload, allow_nan=False))
    print(json.dumps({**evidence, **binding}, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    run(args.archive, args.output)
