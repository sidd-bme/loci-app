"""Prepare five CC0 BBBC039 development fields on different plates.

Use the unmodified images and metadata folders from https://bbbc.broadinstitute.org/BBBC039
and an unused absolute output directory outside the checkout. All five images come from
the public training split. Machine masks exercise transport and training only.
"""

import argparse
import csv
import hashlib
import json
from contextlib import closing
from pathlib import Path

import numpy as np
import tifffile
from loci_engine.research_project import ResearchProject
from loci_engine.training_dataset import bound_pair, load_dataset
from loci_engine.workbench import Workbench

# Public training.txt in the metadata archive. 3 local fit, 1 comparison, 1 prediction only.
FIELDS = [
    (
        "A20_s4",
        "20639",
        "588808cacb2985263edd7afff831e1391b37b83f796a496d124b1cc3ebde59e6",
    ),
    (
        "A21_s1",
        "20592",
        "5029f62a7cd06ad30d528ac22fa83a94ac0f2aef9d01f041ff96e80ea621ae9d",
    ),
    (
        "A24_s9",
        "20585",
        "be0de5924e22ab3f7ff7e39cc041b8f3c71d4f0ee2f3deff9a29f7ce102133e1",
    ),
    (
        "B12_s9",
        "20608",
        "6d9c79e14473510fce59f9634e25eca437dff8893de5143f8d27c3a9ece321fc",
    ),
    (
        "A18_s1",
        "20591",
        "c118bfba48188ad76d17c36135384f7658bf98c4399d97a037b3cd0623ce78ff",
    ),
]


def prepare(images, metadata, output):
    if not __debug__ or not all(p.is_absolute() for p in (images, metadata, output)):
        raise ValueError("Use absolute paths with assertions enabled")
    parent = output.parent.resolve(strict=True)
    if any(
        parent.is_relative_to(root.resolve())
        for root in (Path(__file__).parents[2], images, metadata)
    ):
        raise ValueError(
            "Use a disposable output directory outside the checkout and sources"
        )
    plates = dict(
        csv.reader((metadata / "filenames_and_plates.csv").read_text().splitlines())
    )
    allowed = (metadata / "training.txt").read_text().splitlines()
    inputs = []
    for name, plate, digest in FIELDS:
        (filename,) = [s for s in allowed if s.startswith("IXMtest_" + name + "_")]
        if Path(filename).name != filename or "\\" in filename:
            raise ValueError("Expected a local image filename")
        path = images / Path(filename).with_suffix(".tif")
        if (
            path.is_symlink()
            or plates[filename] != plate
            or hashlib.sha256(path.read_bytes()).hexdigest() != digest
        ):
            raise ValueError(
                "Expected the matching original Broad Image Benchmark Collection field and plate"
            )
        inputs.append(path)
    output.mkdir(mode=0o700, exist_ok=False)
    study = output / "Training.loci-study"
    examples, report, raw = [], [], {}
    with closing(
        Workbench(ResearchProject.create(study, "BBBC039 exploratory training"))
    ) as wb:
        for i, path in enumerate(inputs):
            name, plate, digest = FIELDS[i]
            image = tifffile.imread(path)
            assert image.shape == (520, 696) and image.dtype == np.uint16
            src = wb.import_native(str(path))
            assert src["sha256"] == digest
            report.append(
                {
                    "field": name,
                    "source_id": src["id"],
                    "source_sha256": digest,
                    "plate": plate,
                }
            )
            if i == 4:
                report[-1]["split"] = "prediction"
                continue
            result = wb.run_recipe(
                {
                    "source_id": src["id"],
                    "selection": {"x": 0, "y": 0, "width": 696, "height": 520},
                    "recipe": {
                        "segmentation": {
                            "method": "components",
                            "threshold": 350,
                            "min_size": 160,
                            "exclude_border": False,
                        },
                        "measurement_channels": [0],
                        "working_bytes": 512 * 1024**2,
                    },
                }
            )["result"]
            binding = {
                "result_id": result["id"],
                "revision_hash": result["revision_hash"],
            }
            raw[result["id"]] = image
            info = wb.execute("training_field", binding)
            count = info["field"]["objects"]
            assert info["human_reviewed"] is False and count > 0
            split = "validation" if i == 3 else "train"
            examples.append(
                dict(
                    **binding,
                    review_sha256=info["field"]["review_sha256"],
                    group="Plate " + plate,
                    reference="teacher",
                    split=split,
                    coverage="complete",
                    minutes=None,
                )
            )
            report[-1].update(**binding, split=split, objects=count)
        frozen = wb.execute(
            "training_freeze",
            {
                "name": "BBBC039 machine masks",
                "fields": examples,
                "exploratory": True,
                "rights": {
                    "private_training": True,
                    "remote_training": False,
                    "export_weights": False,
                    "basis": "BBBC039 CC0 training images with local recipe labels",
                },
            },
        )["dataset"]
    with closing(Workbench(ResearchProject(study))) as wb:
        d = load_dataset(wb.project, frozen["id"], frozen["digest"])
        assert d["split"]["counts"] == {"train": 3, "validation": 1, "test": 0}
        for item in d["split"]["rows"]:
            image, labels = bound_pair(wb, d, item)
            assert (
                image.shape == labels.shape == (520, 696)
                and item["reference"] == "teacher"
            )
            assert np.array_equal(image, raw[item["id"]])
            assert np.all(image[labels > 0] > 350)
    return {"digest": frozen["digest"], "fields": report}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ["images", "metadata", "output"]:
        parser.add_argument("--" + key, type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(prepare(**vars(args))))
