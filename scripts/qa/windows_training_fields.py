"""Generate a disposable four-field study for train-and-adapt.qa.mjs.

Run with the checkout's engine Python, -I -B and --qa-root <new absolute directory>.
Set LOCI_QA_FIELDS_COPY to fields.loci-study inside it. Keep its sibling TIFFs
in place. This exercises the engineering workflow with unreviewed machine labels.
No downloads, model loading, training or claims of biological accuracy.
"""

import argparse
import json
import os
from contextlib import closing
from pathlib import Path

import numpy as np
import tifffile
from loci_engine.research_project import ResearchProject
from loci_engine.training_dataset import bound_pair, load_dataset
from loci_engine.workbench import Workbench


def make_field(wb, root, index):
    rng = np.random.default_rng(1160 + index)
    y, x = np.ogrid[:512, :512]
    image = rng.integers(27000, 27150, (512, 512), dtype=np.uint16)
    for cy in range(56, 512, 80):
        for cx in range(56, 512, 80):
            dy, dx = rng.integers(-9, 10, 2)
            image[(y - cy - dy) ** 2 + (x - cx - dx) ** 2 < 21**2] -= 16000
    source = root / f"synthetic-{index}.tif"
    with source.open("xb") as stream:
        tifffile.imwrite(stream, image, photometric="minisblack")
    request = {
        "source_id": wb.import_native(str(source))["id"],
        "selection": dict(x=0, y=0, width=512, height=512),
        "recipe": {
            "segmentation": dict(
                method="transmitted_light",
                modality="brightfield",
                polarity="dark",
                diameter_px=42,
                sensitivity=0,
                exclude_border=False,
                add_seeds=[],
                remove_seeds=[],
            ),
            "measurement_channels": [0],
            "working_bytes": 512 * 1024**2,
        },
    }
    result = wb.run_recipe(request)["result"]
    binding = dict(result_id=result["id"], revision_hash=result["revision_hash"])
    preview = wb.execute("training_field", binding)
    if preview["human_reviewed"] is not False or preview["field"]["objects"] != 36:
        raise ValueError("Expected 36 unreviewed synthetic objects")
    return dict(
        **binding,
        review_sha256=preview["field"]["review_sha256"],
        group=f"Generated field {index}",
        reference="teacher",
        split="validation" if index == 4 else "train",
        coverage="complete",
        minutes=None,
    )


def prepare(root):
    if not root.is_absolute() or ".." in root.parts:
        raise ValueError("Use a new absolute QA directory")
    root = root.parent.resolve(strict=True) / root.name
    protected = [Path(__file__).resolve().parents[2]] + [
        (Path(os.environ[key]) / "Loci").resolve()
        for key in ("APPDATA", "LOCALAPPDATA")
        if os.environ.get(key)
    ]
    if any(root.is_relative_to(folder) for folder in protected):
        raise ValueError("Keep disposable data outside the checkout and normal Loci profiles")
    root.mkdir(mode=0o700, exist_ok=False)
    study = root / "fields.loci-study"
    with closing(Workbench(ResearchProject.create(study, "Synthetic training QA"))) as wb:
        dataset = wb.execute(
            "training_freeze",
            dict(
                name="Synthetic machine labels",
                fields=[make_field(wb, root, index) for index in range(1, 5)],
                exploratory=True,
                rights=dict(
                    private_training=True,
                    remote_training=False,
                    export_weights=False,
                    basis="Generated images and recipe masks for local QA",
                ),
            ),
        )["dataset"]
    with closing(Workbench(ResearchProject(study))) as wb:
        frozen = load_dataset(wb.project, dataset["id"], dataset["digest"])
        if frozen["split"]["counts"] != dict(train=3, validation=1, test=0):
            raise ValueError("Unexpected training split")
        for row in frozen["split"]["rows"]:
            image, labels = bound_pair(wb, frozen, row)
            if (
                row["reference"] != "teacher"
                or image.shape != labels.shape
                or image.shape != (512, 512)
            ):
                raise ValueError("Unexpected reference or native grid")
    return dict(dataset_sha256=dataset["digest"], fields=frozen["split"]["rows"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--qa-root", type=Path, required=True)
    print(json.dumps(prepare(parser.parse_args().qa_root), sort_keys=True, allow_nan=False))
