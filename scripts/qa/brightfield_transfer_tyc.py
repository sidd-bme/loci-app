"""Offline, fixed one-CPU TYC transfer study. Run in a fresh interpreter.

Use the original labelled ZIP or the verified range subset described in
docs/design/BRIGHTFIELD_TRANSFER.md. Only report.json marks a completed run.
"""

import argparse
import io
import json
import time
from pathlib import Path
from zipfile import ZipFile

import numpy as np
import tifffile
from loci_engine.annotation_evaluation import compare_labels
from loci_engine.training_checkpoint import load_weights
from loci_engine.training_config import digest, settings
from loci_engine.training_files import make_plan, save_json, write_pair
from loci_engine.training_fit import _memory, fit
from loci_engine.training_graph import INPUT_NAME, OUTPUT_NAME, create_session
from loci_engine.training_pixels import infer, normalize, pixel_hash
from loci_engine.training_splits import freeze_split
from PIL import Image

from scripts.qa.brightfield_transfer import (
    WORKING_BYTES,
    baselines,
    diameter,
    new_run,
    repeat,
    sha,
)
from scripts.qa.real_fluorescence_evaluate import instance_metrics
from scripts.qa.real_fluorescence_prepare import reject_symlink_ancestors

DATASET = "https://doi.org/10.48328/tudatalib-1213"
SOURCE_SIZE = 632_684_521
TAIL_SHA = "941a4e3be4893507b5d9328845814de651a966e811b66d429bc3dedee0312fc8"
MEMBERS_SHA = "7041b235a944ea2a75a92100d119ac9005d99030811d854290838fd6a64eb662"
TRAIN = {
    "14072021HK13062_": "HK",
    "60x_10BF_200GFP_200RFP20_3Z_10min_3_": "60x",
    "2017-03-07 rfp fluoro medium_tpah_": "20170307",
}
OOD = {"20211104_": "20211104", "test_be_online019_": "online019"}
RIGHTS = {
    "basis": "TYC CC BY 4.0, Reich et al., published dense cell instances",
    "private_training": True,
    "remote_training": False,
    "export_weights": False,
}


def selection(names):
    """Select by member name only. All positions under a prefix stay together."""
    selected = {}
    for split, groups in (("train", TRAIN), ("test_ood", OOD)):
        folder = f"labeled_set/{split}/images/"
        for prefix, group in groups.items():
            matches = [n for n in names if n.startswith(folder + prefix) and n.endswith(".tif")]
            if split == "train":
                matches = sorted(matches, key=lambda n: sha(n.encode()))[:2]
            if len(matches) != (2 if split == "train" else 4):
                raise ValueError("Incorrect field count in a fixed TYC group")
            for member in sorted(matches):
                selected[member] = (group, "train" if split == "train" else "test")
    if len(selected) != 14 or len(set(names)) != len(names):
        raise ValueError("Expected 14 unique TYC fields and unique archive members")
    return selected


def triplet(member):
    stem = member.removesuffix(".tif")
    return (
        member,
        stem.replace("/images/", "/labels/masks/") + ".png",
        stem.replace("/images/", "/labels/classes/") + ".json",
    )


def read_members(archive):
    """Pin the directory and all 42 complete entries. Leave other experiments unopened."""
    reject_symlink_ancestors(archive)
    with archive.open("rb") as stream:
        if stream.seek(0, 2) != SOURCE_SIZE:
            raise ValueError("Unexpected TYC file size")
        stream.seek(-65536, 2)
        if sha(stream.read(65536)) != TAIL_SHA:
            raise ValueError("Unexpected TYC directory digest")
        with ZipFile(stream) as z:
            selected = selection(z.namelist())
            data = {k: z.read(k) for member in selected for k in triplet(member)}
    hashes = {k: sha(v) for k, v in data.items()}
    if digest(hashes) != MEMBERS_SHA:
        raise ValueError("Unexpected TYC member digest")
    return selected, data, hashes


def cell_masks(rgba, classes):
    """TYC stores sparse instance IDs as R + 256 G. Join to JSON by ID, never row order."""
    if (
        rgba.ndim != 3
        or rgba.shape[-1] != 4
        or rgba.dtype != np.uint8
        or np.any(rgba[..., 2])
        or not np.all(rgba[..., 3] == 255)
    ):
        raise ValueError("Expected TYC opaque low and high bytes in red and green")
    ids = rgba[..., 0].astype(np.uint32) + 256 * rgba[..., 1].astype(np.uint32)
    categories = {}
    for row in classes["annotations"]:
        key, kind = row["id"], row["category_id"]
        if (
            type(key) is not int
            or not 1 <= key <= 65535
            or key in categories
            or type(kind) is not int
            or kind not in (0, 1)
        ):
            raise ValueError("Unexpected or repeated TYC ID or class")
        categories[key] = kind
    if set(np.unique(ids)) != {0, *categories} or set(categories.values()) != {0, 1}:
        raise ValueError("Expected matching cell and trap labels with background")
    # Raw category zero is cell. The authors' visualization adds one to
    # class indices for background. The unshifted loader comment reverses them.
    cells = [key for key, kind in categories.items() if kind == 0]
    foreground = np.isin(ids, cells)
    return np.where(foreground, ids, 0), (ids > 0) & ~foreground


def decode(data, name):
    raw, png, classes = (data[key] for key in triplet(name))
    with tifffile.TiffFile(io.BytesIO(raw)) as tiff:
        p = tiff.pages[0]
        if (
            len(tiff.pages) != 1
            or p.axes != "YX"
            or p.dtype != np.uint16
            or p.photometric != 1
            or p.tags.valueof("Orientation", 1) != 1
            or p.shape not in ((2048, 2048), (2304, 2304))
        ):
            raise ValueError("Expected a native scalar TYC field")
        image = p.asarray(maxworkers=1)
    with Image.open(io.BytesIO(png)) as mask:
        if mask.mode != "RGBA" or mask.size != image.shape[::-1]:
            raise ValueError("TYC mask must share the raw YX grid")
        labels, traps = cell_masks(np.asarray(mask), json.loads(classes))
    return image, labels, traps


def prepare(selected, data, hashes):
    rows, fields, thumbs, areas = [], {}, {}, []
    for name, (group, split) in selected.items():
        image, labels, traps = decode(data, name)
        raw, mask, classes = (hashes[k] for k in triplet(name))
        key = digest([raw, mask, classes])[:32]
        # 'reviewed' denotes publisher annotation only. Never a Loci adjudication.
        _, counts = np.unique(labels[labels > 0], return_counts=True)
        rows.append(
            {
                "id": key,
                "group": group,
                "split": split,
                "reference": "reviewed",
                "coverage": "complete",
                "objects": len(counts),
                "height": image.shape[0],
                "width": image.shape[1],
                "source_id": raw[:32],
                "source_sha256": raw,
                "revision_hash": digest([mask, classes]),
                "image_sha256": pixel_hash(image),
                "labels_sha256": pixel_hash(labels),
            }
        )
        norm = normalize(image, 1)
        step = image.shape[0] // 128
        thumb = norm.reshape(128, step, 128, step).mean(axis=(1, 3)).ravel()
        thumbs[key] = thumb
        fields[key] = {
            "name": name,
            "normalized_sha256": pixel_hash(norm),
            "cell_px": int(counts.sum()),
            "trap_px": int(traps.sum()),
            "traps": len(json.loads(data[triplet(name)[2]])["annotations"]) - len(counts),
        }
        if split == "train":
            areas.extend(counts)
    frozen = freeze_split(rows, exploratory=True, rights=RIGHTS)
    validate_counts(rows, fields)
    if len({f["normalized_sha256"] for f in fields.values()}) != len(rows):
        raise ValueError("Repeated normalized TYC field")
    correlations = [
        abs(float(np.corrcoef(thumbs[a["id"]], thumbs[b["id"]])[0, 1]))
        for a in rows
        if a["split"] == "train"
        for b in rows
        if b["split"] == "test"
    ]
    if not np.isfinite(correlations).all() or max(correlations) >= 0.98:
        raise ValueError("Review possible TYC aliases before fitting")
    return frozen, fields, diameter(areas), max(correlations)


def validate_counts(rows, fields):
    test = [r for r in rows if r["split"] == "test"]
    if (sum(r["objects"] for r in test), sum(fields[r["id"]]["traps"] for r in test)) != (542, 301):
        raise ValueError("Cell and trap counts disagree with TYC Table 2, OOD test")


def plan_for(root, split, fields, data, d):
    config = settings(
        {
            "architecture": "compact",
            "device": "cpu",
            "seed": 2026,
            "epochs": 12,
            "patience": 0,
            "patch_size": 128,
            "patches_per_field": 12,
            "batch_size": 2,
            "learning_rate": 0.001,
            "augment": True,
            "downsample": 1,
            "diameter_px": d,
            "min_area_px": 40,
            "foreground_threshold": 0.5,
            "working_bytes": WORKING_BYTES,
        }
    )
    pairs = []
    for row in split["rows"]:
        if row["split"] == "train":
            image, labels, _ = decode(data, fields[row["id"]]["name"])
            pairs.append(write_pair(root, row, config, image, labels))
    return make_plan(config, split["digest"], pairs)


def specialize(output, plan, report):
    import torch

    torch.set_num_interop_threads(1)
    run = output / "worker"
    run.mkdir(mode=0o700)
    start = time.perf_counter()
    result = fit(output / "fit", run, digest(plan))
    report["fit_seconds"] = time.perf_counter() - start
    report["training"] = result
    config = plan["config"]
    if result["selection"] != "final_epoch" or result["steps"] != 432:
        raise ValueError("Unexpected fit budget or model selection")
    weights, _ = load_weights(run / "weights.safetensors", result["model"]["sha256"], "compact")
    session = create_session("compact", weights, patch_size=config["patch_size"])

    def forward(x):
        return session.run([OUTPUT_NAME], {INPUT_NAME: x})[0]

    return lambda image: infer(image, config, forward)


def edges(a):
    return set(np.concatenate((a[0], a[-1], a[:, 0], a[:, -1]))) - {0}


def score(labels, traps, prediction):
    result = compare_labels(
        labels,
        prediction,
        semantics="instances",
        iou_thresholds=[0.5, 0.75],
        working_bytes=WORKING_BYTES,
    )
    instances = result["instances"]
    # Cross-check the sparse engine against the independent dense QA scorer.
    oracle = instance_metrics(labels, prediction)
    for sparse, dense in zip(instances["scores"], oracle["scores"], strict=True):
        if any(sparse[k] != dense[k] for k in ("iou_threshold", "true_positive", "f1")):
            raise ValueError("Dense and sparse scoring disagree")
    half = instances["scores"][0]
    disjoint = set(half["unmatched_prediction"]) - set(np.unique(prediction[labels > 0]))
    small, areas = np.unique(labels[labels > 0], return_counts=True)
    tiny = set(small[areas < 40])
    result.update(
        border_reference=len(edges(labels)),
        border_prediction=len(edges(prediction)),
        missed_border_50=len(edges(labels).intersection(half["unmatched_reference"])),
        unmatched_border_50=len(edges(prediction).intersection(half["unmatched_prediction"])),
        disjoint=len(disjoint),
        disjoint_touching_trap=len(disjoint.intersection(np.unique(prediction[traps]))),
        below_40=len(tiny),
        missed_below_40_50=len(tiny.intersection(half["unmatched_reference"])),
    )
    return result


def run(archive, output):
    selected, data, hashes = read_members(archive)
    split, fields, d, max_correlation = prepare(selected, data, hashes)
    report = new_run(output, __file__, ["tifffile", "torch", "onnx", "onnxruntime"])
    report.update(
        schema="loci.brightfield-tyc/v1",
        dataset=DATASET,
        members=hashes,
        split=split,
        fields=fields,
        max_abs_thumbnail_correlation=max_correlation,
    )
    methods = baselines(d, report)
    root = output / "fit"
    root.mkdir(mode=0o700)
    plan = plan_for(root, split, fields, data, d)
    save_json(root / "plan.json", plan)
    save_json(output / "frozen.json", report | {"plan_sha256": digest(plan)})
    methods["compact"] = specialize(output, plan, report)
    for row in split["rows"]:
        if row["split"] != "test":
            continue
        field = fields[row["id"]]
        image, labels, traps = decode(data, field["name"])
        if pixel_hash(image) != row["image_sha256"] or pixel_hash(labels) != row["labels_sha256"]:
            raise ValueError("Field changed after freezing")
        for name, predict in methods.items():
            prediction, info = repeat(predict, image)
            field[name] = info | score(labels, traps, prediction)
        save_json(output / (row["id"] + ".json"), field)
    report.update(_memory("cpu"))
    save_json(output / "report.json", report)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("output", type=Path)
    run(**vars(parser.parse_args()))
