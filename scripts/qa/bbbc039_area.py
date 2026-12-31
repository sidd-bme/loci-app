"""Private, fixed minimum-area sensitivity for the BBBC039 native pilot.

Freeze the pilot SHA256SUMS digest and selection protocol first. In the pilot
CPU environment (one thread), run once per fit from the repository root

    python -m scripts.qa.bbbc039_area PILOT_DIR SUMS_SHA256 METHOD SEED NEW_JSON

Use absolute paths. No fit, downloads, official validation or test fields.
Replay the original five comparisons separately from additional plates.
Whole-field inclusive matches include annotated fragments and edge objects.
Size is geometric, not a biological class. See doi:10.1002/cyto.a.23863.
"""

import argparse
import csv
import hashlib
import io
import math
import platform
from importlib.metadata import version
from pathlib import Path

import numpy as np
import tifffile
from loci_engine.annotation_evaluation import compare_labels
from loci_engine.training_checkpoint import load_weights
from loci_engine.training_config import digest
from loci_engine.training_files import load_json, save_json, validate_plan
from loci_engine.training_fit import _memory
from loci_engine.training_graph import INPUT_NAME, OUTPUT_NAME, create_session
from loci_engine.training_pixels import decode, normalize, pixel_hash, tiled_logits
from PIL import Image

from scripts.qa import bbbc039_native_pilot as pilot
from scripts.qa.real_fluorescence_evaluate import decode_039_rgb, instance_metrics
from scripts.qa.real_fluorescence_prepare import (
    OFFICIAL_039_PARTITION_SHA256,
    RETAINED_039,
    RETAINED_SELECTION_NAMES,
    reject_symlink_ancestors,
    sha256,
)

AREAS = (40, 20, 10)
# Plates of the previously used bbbc039_training_fields.py examples.
QA_PLATES = {"20639", "20592", "20585", "20608", "20591"}


def additional_selection(metadata):
    """Continue the pilot metadata ranking, never backfill from another partition."""
    training = metadata.read("metadata/training.txt")
    if hashlib.sha256(training).hexdigest() != OFFICIAL_039_PARTITION_SHA256["training"]:
        raise ValueError("Unexpected training partition")
    names = training.decode().splitlines()
    plates = dict(
        csv.reader(metadata.read("metadata/filenames_and_plates.csv").decode().splitlines())
    )
    used = {group for _, group, _ in pilot.selection(metadata)}
    used.update(plates[n] for n in RETAINED_SELECTION_NAMES["train"])
    remaining = {plates[n] for n in names} - used - QA_PLATES

    def rank(value):
        return hashlib.sha256(value.encode()).digest()

    return [
        (min((n for n in names if plates[n] == plate), key=rank), plate)
        for plate in sorted(remaining, key=rank)[:10]
    ]


def check_distinct(rows):
    for key in (
        "name",
        "group",
        "source_sha256",
        "revision_hash",
        "image_sha256",
        "labels_sha256",
        "normalized_sha256",
    ):
        if len({row[key] for row in rows}) != len(rows):
            raise ValueError(f"Duplicate pilot or additional field by {key}")


def fields(inputs):
    with pilot.archive(inputs, "metadata") as metadata:
        selected = additional_selection(metadata)
    split, pairs, members = pilot.load_fields(inputs)
    rows = []
    for row in split["rows"]:
        key = row["id"]
        rows.append(
            dict(
                row,
                name=members[key] + ".png",
                normalized_sha256=pixel_hash(normalize(pairs[key][0], 1)),
            )
        )
    with pilot.archive(inputs, "images") as images, pilot.archive(inputs, "masks") as masks:
        for name, group in selected:
            raw = images.read(f"images/{Path(name).stem}.tif")
            mask = masks.read(f"masks/{name}")
            image = tifffile.imread(io.BytesIO(raw), maxworkers=1)
            with Image.open(io.BytesIO(mask)) as png:
                labels = decode_039_rgb(np.asarray(png))
            if image.shape != (520, 696) or image.dtype != np.uint16 or labels.shape != image.shape:
                raise ValueError("Expected intact BBBC039 YX pair")
            source, revision = (hashlib.sha256(data).hexdigest() for data in (raw, mask))
            key = digest([source, revision])[:32]
            rows.append(
                {
                    "id": key,
                    "name": name,
                    "group": group,
                    "split": "additional",
                    "source_sha256": source,
                    "revision_hash": revision,
                    "image_sha256": pixel_hash(image),
                    "labels_sha256": pixel_hash(labels),
                    "normalized_sha256": pixel_hash(normalize(image, 1)),
                }
            )
            if key in pairs:
                raise ValueError("Repeated field ID")
            pairs[key] = image, labels
    check_distinct(rows)
    return split, members, rows, pairs


def pilot_model(root, sums_sha256, method, seed, split, members):
    """Bind the public split, local plan, archived report and safe tensor header."""
    if method not in ("compact", "large") or seed not in (2026, 2027):
        raise ValueError("Unknown pilot fit")
    manifest = root / "SHA256SUMS"
    reject_symlink_ancestors(manifest)
    content = manifest.read_bytes()
    if hashlib.sha256(content).hexdigest() != sums_sha256:
        raise ValueError("Pilot manifest changed")
    pins = {
        name: pin for pin, name in (line.split("  ", 1) for line in content.decode().splitlines())
    }
    folder = f"{method}-{seed}"

    def checked(relative):
        path = root / folder / relative
        reject_symlink_ancestors(path)
        if sha256(path) != pins[f"{folder}/{relative}"]:
            raise ValueError(f"Pilot {relative} changed")
        return path

    plan = load_json(checked("fit/plan.json"))
    report = load_json(checked("report.json"))
    training = report["training"]
    validate_plan(plan, training["plan_sha256"])
    config = {
        "architecture": method,
        "device": "cpu",
        "seed": seed,
        "epochs": 12,
        "batch_size": 2,
        "patch_size": 128,
        "patches_per_field": 4,
        "downsample": 1,
        "diameter_px": 32,
        "min_area_px": 40,
        "learning_rate": 0.001,
        "augment": True,
        "patience": 0,
        "foreground_threshold": 0.5,
        "working_bytes": pilot.WORKING_BYTES,
    }
    train_ids = {r["id"] for r in split["rows"] if r["split"] == "train"}
    weights = checked("worker/weights.safetensors")
    model = training["model"]
    if (
        report["official_partition"] != "training"
        or report["method"] != method
        or digest(report["archives"]) != digest(RETAINED_039)
        or report["pilot_sha256"] != sha256(Path(pilot.__file__))
        or report["split"] != split
        or report["member_stems"] != members
        or set(report["scores"]) != set(members) - train_ids
        or plan["split_digest"] != split["digest"]
        or plan["base"] is not None
        or {(r["id"], r["split"]) for r in plan["fields"]} != {(k, "train") for k in train_ids}
        or plan["config"] != config
        or training["selection"] != "final_epoch"
        or training["steps"] != 120
        or model["epoch"] != 12
        or model["bytes"] != weights.stat().st_size
        or model["sha256"] != pins[f"{folder}/worker/weights.safetensors"]
        or training["runtime_sha256"] != digest(training["runtime"])
        or any(pins[f"inputs/{name}"] != pin for name, _, pin in RETAINED_039.values())
    ):
        raise ValueError("Wrong pilot, split, plan or weights")
    arrays, header = load_weights(weights, model["sha256"], method)
    if (
        header["epoch"] != "12"
        or header["plan_sha256"] != digest(plan)
        or header["runtime_sha256"] != training["runtime_sha256"]
    ):
        raise ValueError("Weights disagree with the original fit")
    session = create_session(method, arrays, patch_size=config["patch_size"])
    return session, config, report


def check_filter(small, prediction, minimum):
    """Require pixel-identical surviving objects, including IDs after compaction."""
    ids, counts = np.unique(small, return_counts=True)
    kept = ids[(ids != 0) & (counts >= minimum)]
    expected = np.where(np.isin(small, kept), np.searchsorted(kept, small) + 1, 0)
    if prediction.dtype != np.uint32 or not np.array_equal(prediction, expected):
        raise ValueError("Changing minimum area did more than filter and relabel")


def checked_instances(reference, prediction, prior=None):
    result = compare_labels(
        reference,
        prediction,
        semantics="instances",
        iou_thresholds=[0.5, 0.75],
        working_bytes=pilot.WORKING_BYTES,
    )
    if prior is not None and (
        prior["prediction_sha256"] != pixel_hash(prediction)
        or any(prior[key] != value for key, value in result.items())
    ):
        raise ValueError("Pilot prediction or agreement did not replay")
    instances = result["instances"]
    dense = instance_metrics(reference, prediction)
    for key in (
        "count_error_signed",
        "split_reference_any_overlap",
        "merge_prediction_any_overlap",
    ):
        if instances[key] != dense[key]:
            raise ValueError("Dense evaluator disagrees on counts or overlaps")
    for score, oracle in zip(instances["scores"], dense["scores"], strict=True):
        if any(
            score[key] != oracle[key]
            for key in ("iou_threshold", "true_positive", "false_positive", "false_negative", "f1")
        ) or not math.isclose(score["matched_iou_sum"], oracle["matched_iou_sum"], rel_tol=1e-12):
            raise ValueError("Dense evaluator disagrees on matching")
    return instances


def small_ids(labels):
    ids, counts = np.unique(labels, return_counts=True)
    return set(ids[(ids != 0) & (counts < 40)])


def breakdown(reference, prediction, score, baseline):
    """Separate new predictions from net match changes when assignments can tie."""
    tiny = small_ids(reference)
    ordinary = set(np.unique(reference)) - tiny - {0}
    edges = pilot.edge_ids(reference)
    missed = set(score["unmatched_reference"])
    prior = set(baseline["unmatched_reference"])
    extra = set(score["unmatched_prediction"])
    added = small_ids(prediction)
    border = pilot.edge_ids(prediction)
    row = {
        "added_matched": len(added - extra),
        "added_unmatched": len(added & extra),
        "added_edge_matched": len((added - extra) & border),
        "added_edge_unmatched": len(added & extra & border),
        "edge_predictions": len(border),
        "edge_unmatched": len(border & extra),
        "at_iou_cut": sum(m["iou"] == score["iou_threshold"] for m in score["matches"]),
    }
    for label, group in (
        ("tiny", tiny),
        ("ordinary", ordinary),
        ("tiny_edge", tiny & edges),
        ("ordinary_edge", ordinary & edges),
    ):
        row[label + "_reference"] = len(group)
        row[label + "_missed"] = len(group & missed)
        row[label + "_recovered"] = len(group & (prior - missed))
        row[label + "_lost"] = len(group & (missed - prior))
    return row


def evaluate(image, reference, config, forward, prior=None):
    plane = normalize(image, config["downsample"])
    logits = tiled_logits(plane, config["patch_size"], forward)
    logit_hash = pixel_hash(logits)
    if logit_hash != pixel_hash(tiled_logits(plane, config["patch_size"], forward)):
        raise ValueError("Repeated CPU logits changed")
    logits.setflags(write=False)
    predictions = {
        area: decode(logits, dict(config, min_area_px=area), image.shape) for area in AREAS
    }
    rows = []
    for area, prediction in predictions.items():
        check_filter(predictions[10], prediction, area)
        result = checked_instances(reference, prediction, prior if area == 40 else None)
        scores = result.pop("scores")
        result["count_undefined_reasons"] = result.pop("undefined_reasons")
        if area == 40:
            baseline = scores
        for score, original in zip(scores, baseline, strict=True):
            metrics = {k: v for k, v in score.items() if not isinstance(v, list)}
            rows.append(
                dict(
                    min_area_px=area,
                    prediction_sha256=pixel_hash(prediction),
                    **result,
                    **metrics,
                    **breakdown(reference, prediction, score, original),
                )
            )
    return {"logits_sha256": logit_hash, "rows": rows}


def run(root, sums_sha256, method, seed, output):
    reject_symlink_ancestors(output)
    if not root.is_absolute() or not output.is_absolute():
        raise ValueError("Use absolute paths")
    if output.exists() or output.resolve().is_relative_to(root.resolve()):
        raise ValueError("Use a new report outside pilot inputs")
    split, members, rows, pairs = fields(root / "inputs")
    session, config, report = pilot_model(root, sums_sha256, method, seed, split, members)

    def forward(batch):
        return session.run([OUTPUT_NAME], {INPUT_NAME: batch})[0]

    scores = {}
    for row in rows:
        if row["split"] == "train":
            continue
        key = row["id"]
        prior = report["scores"][key] if row["split"] == "validation" else None
        scores[key] = evaluate(*pairs[key], config, forward, prior)
    save_json(
        output,
        {
            "schema": "loci.bbbc039-area/v1",
            "official_partition": "training",
            "axes": "YX",
            "pilot_sums_sha256": sums_sha256,
            "script_sha256": sha256(Path(__file__)),
            "split_digest": split["digest"],
            "model": report["training"]["model"],
            "config": config,
            "python": platform.python_version(),
            "versions": {name: version(name) for name in report["versions"] if name != "torch"},
            "fields": rows,
            "scores": scores,
            **_memory("cpu"),
        },
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("sums_sha256")
    parser.add_argument("method", choices=("compact", "large"))
    parser.add_argument("seed", type=int, choices=(2026, 2027))
    parser.add_argument("output", type=Path)
    run(**vars(parser.parse_args()))
