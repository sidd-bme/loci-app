"""Private, opt-in CPU development experiment on BBBC039v1 training fields.

From the repo root with the engine training and ONNX extras, set OMP_NUM_THREADS,
VECLIB_MAXIMUM_THREADS, MKL_NUM_THREADS and OPENBLAS_NUM_THREADS to 1. Run
python -m scripts.qa.bbbc039_native_pilot INPUTS NEW_DIRECTORY METHOD [--seed N]
in a fresh process for each of compact, large (same seeds) and otsu (once).
INPUTS contains Broad's original metadata.zip, images.zip and masks.zip.

https://bbbc.broadinstitute.org/BBBC039 (CC0) and doi:10.1002/cyto.a.23863
describe expert-assisted nuclear masks including tiny fragments. Keep all
annotated pixels, including field edges. Use Loci's inclusive IoU thresholds
and any-pixel split/merge diagnostics, not the paper's strict matching rules.
One screen, one field per recorded plate. Seeds and patches are not replicates.
Only report.json indicates a finished comparison. Keep all outputs private.
"""

import argparse
import csv
import hashlib
import io
import time
import zipfile
from importlib.metadata import version
from pathlib import Path

import numpy as np
import tifffile
from loci_engine.annotation_evaluation import compare_labels
from loci_engine.training_checkpoint import load_weights
from loci_engine.training_config import DEFAULTS, digest, settings
from loci_engine.training_files import make_plan, save_json, write_pair
from loci_engine.training_fit import _memory, fit
from loci_engine.training_graph import INPUT_NAME, OUTPUT_NAME, create_session
from loci_engine.training_pixels import infer, normalize, pixel_hash
from loci_engine.training_splits import freeze_split
from PIL import Image
from scipy import ndimage
from skimage.filters import threshold_otsu

from scripts.qa.real_fluorescence_evaluate import decode_039_rgb
from scripts.qa.real_fluorescence_prepare import RETAINED_039, reject_symlink_ancestors

AREA = 40
WORKING_BYTES = 768 << 20
RIGHTS = {
    "basis": "BBBC039v1 CC0 expert nuclear masks for local development",
    "private_training": True,
    "remote_training": False,
    "export_weights": False,
}


def archive(directory, kind):
    name, size, expected = RETAINED_039["039-" + kind]
    path = directory / name
    reject_symlink_ancestors(path)
    if not path.is_file() or path.stat().st_size != size:
        raise ValueError(f"Expected original {name}")
    with path.open("rb") as stream:
        data = stream.read(size + 1)
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError(f"Wrong SHA-256 for {name}")
    return zipfile.ZipFile(io.BytesIO(data))


def selection(metadata):
    """Select by metadata before decoding images. Each recorded plate occurs once."""
    names = metadata.read("metadata/training.txt").decode().splitlines()
    rows = metadata.read("metadata/filenames_and_plates.csv").decode().splitlines()
    plates = dict(csv.reader(rows))

    def rank(key):
        return hashlib.sha256(key.encode()).digest()

    groups = sorted({plates[name] for name in names}, key=rank)
    if len(groups) < 10 or len(set(names)) != len(names):
        raise ValueError("Need ten distinct training plates and unique filenames")
    return [
        (
            min((n for n in names if plates[n] == plate), key=rank),
            plate,
            "train" if i < 5 else "validation",
        )
        for i, plate in enumerate(groups[:10])
    ]


def load_fields(inputs):
    with archive(inputs, "metadata") as metadata:
        selected = selection(metadata)
    rows, pairs, members = [], {}, {}
    with archive(inputs, "images") as images, archive(inputs, "masks") as masks:
        for name, plate, split in selected:
            stem = Path(name).stem
            raw = images.read(f"images/{stem}.tif")
            mask = masks.read(f"masks/{name}")
            image = tifffile.imread(io.BytesIO(raw), maxworkers=1)
            with Image.open(io.BytesIO(mask)) as png:
                labels = decode_039_rgb(np.asarray(png))
            if image.shape != (520, 696) or image.dtype != np.uint16 or labels.shape != image.shape:
                raise ValueError("Expected an intact BBBC039 YX image and mask")
            image_sha = hashlib.sha256(raw).hexdigest()
            mask_sha = hashlib.sha256(mask).hexdigest()
            key = digest([image_sha, mask_sha])[:32]
            count = int(np.count_nonzero(np.unique(labels)))
            rows.append(
                {
                    "id": key,
                    "group": plate,
                    "split": split,
                    # Reviewed by the publisher. No Loci study review is created.
                    "reference": "reviewed",
                    "coverage": "complete" if count else "negative",
                    "objects": count,
                    "height": image.shape[0],
                    "width": image.shape[1],
                    "source_id": image_sha[:32],
                    "source_sha256": image_sha,
                    "revision_hash": mask_sha,
                    "image_sha256": pixel_hash(image),
                    "labels_sha256": pixel_hash(labels),
                }
            )
            pairs[key] = (image, labels)
            members[key] = stem
    split = freeze_split(rows, exploratory=True, rights=RIGHTS)
    prepared = [pixel_hash(normalize(image, 1)) for image, _ in pairs.values()]
    if len(set(prepared)) != len(rows):
        raise ValueError("Duplicate normalized image")
    return split, pairs, members


def otsu(image):
    """No fitted parameters, hole filling, declumping or border exclusion."""
    x = normalize(image, 1)
    labels, _ = ndimage.label(x > threshold_otsu(x))
    keep = np.bincount(labels.ravel()) >= AREA
    keep[0] = False
    return np.where(keep[labels], labels, 0).astype(np.uint32)


def training_plan(root, method, seed, split, pairs):
    config = settings(
        dict(
            DEFAULTS,
            architecture=method,
            device="cpu",
            seed=seed,
            epochs=12,
            patience=0,
            patch_size=128,
            patches_per_field=4,
            batch_size=2,
            downsample=1,
            diameter_px=32,
            min_area_px=AREA,
            foreground_threshold=0.5,
            working_bytes=WORKING_BYTES,
        )
    )
    # Omit comparison fields from the worker entirely. Select the final epoch.
    fields = [
        write_pair(root, row, config, *pairs[row["id"]])
        for row in split["rows"]
        if row["split"] == "train"
    ]
    return make_plan(config, split["digest"], fields)


def native_predictor(output, method, seed, split, pairs, report):
    import torch

    torch.set_num_interop_threads(1)
    root, run = output / "fit", output / "worker"
    root.mkdir(mode=0o700)
    run.mkdir(mode=0o700)
    plan = training_plan(root, method, seed, split, pairs)
    save_json(root / "plan.json", plan)
    start = time.perf_counter()
    result = fit(root, run, digest(plan))
    report["fit_seconds"] = time.perf_counter() - start
    report["fit_peak_rss_bytes"] = _memory("cpu")["peak_rss_bytes"]
    report["training"] = result
    config = plan["config"]
    weights, _ = load_weights(run / "weights.safetensors", result["model"]["sha256"], method)
    report["parameters"] = sum(t.size for t in weights.values())
    session = create_session(method, weights, patch_size=config["patch_size"])

    def forward(x):
        return session.run([OUTPUT_NAME], {INPUT_NAME: x})[0]

    return lambda image: infer(image, config, forward)


def edge_ids(labels):
    return set(np.concatenate((labels[0], labels[-1], labels[:, 0], labels[:, -1]))) - {0}


def evaluate(predict, image, labels):
    first = predict(image)
    start = time.perf_counter()
    prediction = predict(image)
    seconds = time.perf_counter() - start
    if pixel_hash(first) != pixel_hash(prediction):
        raise ValueError("Repeat CPU labels changed")
    result = compare_labels(
        labels,
        prediction,
        semantics="instances",
        iou_thresholds=[0.5, 0.75],
        working_bytes=WORKING_BYTES,
    )
    score = result["instances"]["scores"][0]
    ref, pred = edge_ids(labels), edge_ids(prediction)
    result["edge_50"] = {
        "reference": len(ref),
        "prediction": len(pred),
        "unmatched_reference": len(ref.intersection(score["unmatched_reference"])),
        "unmatched_prediction": len(pred.intersection(score["unmatched_prediction"])),
    }
    result.update(repeat_seconds=seconds, prediction_sha256=pixel_hash(prediction))
    return prediction, result


def run(inputs, output, method, seed):
    reject_symlink_ancestors(output)
    split, pairs, members = load_fields(inputs)
    output.mkdir(mode=0o700)
    packages = ["numpy", "scipy", "scikit-image", "pillow", "tifffile"]
    report = {
        "schema": "loci.bbbc039-development/v1",
        "dataset": "https://bbbc.broadinstitute.org/BBBC039",
        "archives": RETAINED_039,
        "official_partition": "training",
        "axes": "YX",
        "split": split,
        "member_stems": members,
        "method": method,
        "pilot_sha256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        "scores": {},
    }
    if method == "otsu":
        predict = otsu
        report["baseline"] = {
            "threshold": "p1-p99 normalized > Otsu",
            "connectivity": 4,
            "min_area_px": AREA,
        }
    else:
        packages.extend(["torch", "onnx", "onnxruntime"])
        predict = native_predictor(output, method, seed, split, pairs, report)
    for row in split["rows"]:
        if row["split"] == "validation":
            key = row["id"]
            prediction, report["scores"][key] = evaluate(predict, *pairs[key])
            with (output / f"{key}.npy").open("xb") as stream:
                np.save(stream, prediction, allow_pickle=False)
    report["versions"] = {p: version(p) for p in packages}
    report.update(_memory("cpu"))
    save_json(output / "report.json", report)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inputs", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("method", choices=("compact", "large", "otsu"))
    parser.add_argument("--seed", type=int, default=2026)
    run(**vars(parser.parse_args()))
