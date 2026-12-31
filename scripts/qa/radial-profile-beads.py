"""Offline check using the public ROCS movie from Zenodo 15407010."""

import argparse
import hashlib
import json
from contextlib import closing
from pathlib import Path
from xml.etree import ElementTree

import numpy as np
import tifffile
from loci_engine.research_project import ResearchProject
from loci_engine.workbench import Workbench

MOVIE = "d1_rocs_beads_no_autofocus.ome.tif"
SHA256 = "51e5d6fa599d4639b3e919bef68d1c816bb3cc3c0c738d979cc5753728bab14d"
CROP = {"x": 216, "y": 154, "width": 32, "height": 32, "c": 0}
CUT = 174.5


def reference(path):
    assert hashlib.sha256(path.read_bytes()).hexdigest() == SHA256
    with tifffile.TiffFile(path) as tif:
        pixels = ElementTree.fromstring(tif.ome_metadata).find(".//{*}Pixels")
        assert (
            "PhysicalSizeX" not in pixels.attrib
            and "PhysicalSizeY" not in pixels.attrib
        )
        planes = pixels.findall("{*}Plane")
        for t in range(9):
            p = planes[t].attrib
            assert (int(p["TheT"]), int(p["TheZ"]), int(p["TheC"])) == (t, 0, 0)
            assert p["DeltaTUnit"] == "ms"
            raw = tif.pages[t].asarray()
            assert raw.shape == (315, 315) and raw.dtype == np.uint16
            # The isolated spot is the only component over the threshold.
            # Use the whole original frame for the ring oracle, independent
            # of both the engine's decoded labels and its cropped region.
            centre = np.argwhere(raw[154:186, 216:248] > CUT).mean(axis=0)
            cy, cx = centre + [154, 216]
            y, x = np.ogrid[:315, :315]
            d2 = (x - cx) ** 2 + (y - cy) ** 2
            rings = []
            for i in range(5):
                values = raw[(d2 >= i**2) & (d2 < (i + 1) ** 2)]
                rings.append(
                    {
                        "count": values.size,
                        "mean": int(values.sum()) / values.size,
                        "clipped": False,
                    }
                )
            yield float(p["DeltaT"]) / 1000, centre.tolist(), rings


def check(folder, output):
    movie = folder / MOVIE
    expected = list(reference(movie))
    output.mkdir(exist_ok=False)
    study = output / "SIMULATED-radial.loci-study"
    with closing(Workbench(ResearchProject.create(study, "Fluorescent bead QA"))) as w:
        source = w.import_native(str(movie))
        frames = []
        for t, (seconds, _, _) in enumerate(expected):
            result = w.execute(
                "run_recipe",
                {
                    "source_id": source["id"],
                    "selection": {**CROP, "t": t},
                    "recipe": {
                        "segmentation": {"method": "components", "threshold": CUT},
                        "measurement_channels": [0],
                    },
                },
            )["result"]
            assert result["object_count"] == 1
            frames.append(
                {
                    "result_id": result["id"],
                    "revision_hash": result["revision_hash"],
                    "time_s": seconds,
                }
            )
        graph = w.execute(
            "track_results",
            {
                "frames": frames,
                "time_declaration": "OME Plane DeltaT from ms to s",
                "max_distance": 3,
            },
        )["result"]
        request = {
            "result_id": graph["id"],
            "revision_hash": graph["revision_hash"],
            "radial_profile": {
                "start_frame_id": frames[0]["result_id"],
                "start_label": 1,
                "channel": 0,
                "width": 1,
                "rings": 5,
                "unit": "pixel",
            },
        }
        preview = w.execute("tracking_result", request)
        assert not preview["reviewed"]
        w.project.review(
            graph["id"],
            graph["revision_hash"],
            "reviewed",
            actor_id="SIMULATED-QA",
            reason="Automated export exercise only",
        )
    with closing(Workbench(ResearchProject(study))) as w:
        view = w.execute("tracking_result", request)
        assert view["frames"] == preview["frames"]
        assert (
            view["source_sha256"]
            == hashlib.sha256(movie.read_bytes()).hexdigest()
            == SHA256
        )
        assert view["spacing_yx"] == [1, 1] and view["geometry"]["unit"] == "pixel"
        for t, (frame, (seconds, centre, rings)) in enumerate(
            zip(view["frames"], expected, strict=True)
        ):
            assert (
                frame["t"] == t
                and frame["label"] == 1
                and frame["elapsed_s"] == seconds
            )
            assert frame["centre_yx"] == centre and frame["rings"] == rings
    receipt = {
        "schema": "loci.radial-beads-qa/v1",
        "movie_sha256": SHA256,
        "graph_sha256": view["graph_sha256"],
        "track": 1,
        "request": request,
        "expected": [row[2] for row in expected],
        "seconds": [row[0] for row in expected],
        "review": "SIMULATED on a QA study. No scientific review.",
    }
    (output / "radial.json").write_text(
        json.dumps(receipt, indent=2, allow_nan=False) + "\n"
    )
    print("Verified 45 rings on nine original frames with OME timestamps")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    check(args.folder.resolve(strict=True), args.output.resolve())
