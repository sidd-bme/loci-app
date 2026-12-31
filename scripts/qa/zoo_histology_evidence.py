"""Offline model, real-image, geometry and annotation checks. See ZOO_HISTOLOGY.md."""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import math
import resource
import sys
import time
from pathlib import Path
from zipfile import ZipFile

import numpy as np
from loci_engine import zoo_histology as he
from loci_engine.quantitative import Geometry, measure_objects
from scipy import ndimage
from scipy.optimize import linear_sum_assignment
from skimage.draw import polygon
from skimage.segmentation import find_boundaries
from zoo_histology_reference import TIFFS, checked, field

ANNOTATIONS = "eda271225900d6de0759e0281f3731a570e09f2adab58bd36425b9d2dfad91a0"


def write(path, data):
    path.write_text(json.dumps(data, indent=2, allow_nan=False) + "\n")


def write_table(path, summary):
    """Small, diffable companion to the per-field masks, measurements and receipts."""
    rows = []
    for name, field_record in summary["fields"].items():
        for key in he.MODELS:
            result = field_record[key]
            row = {
                "field": name,
                "use": field_record["use"],
                "profile": key,
                "y_um": field_record["spacing_yx_um"][0],
                "x_um": field_record["spacing_yx_um"][1],
                **result["annotation"],
                "publisher_count": result["publisher"]["reference"],
                "publisher_matches": result["publisher"]["matched_iou_gt_half"],
                "publisher_label_diff_px": result["publisher"]["different_label_px"],
                "publisher_foreground_diff_px": result["publisher"][
                    "different_foreground_px"
                ],
                "annotation_overlap_px": field_record["annotation"]["overlap_pixels"],
                "annotation_sha256": field_record["annotation"]["sha256"],
                "labels_sha256": result["labels_sha256"],
                "publisher_labels_sha256": result["publisher"]["reference_sha256"],
            }
            rows.append(row)
    with path.open("w", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=rows[0].keys(), lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)


def annotation(archive, name):
    """All classes. Preserve holes and multi-part nuclei, first feature owns overlaps."""
    member = f"01_training_dataset_geojson_nuclei/training_set_{name}_nuclei.geojson"
    raw = archive.read(member)
    features = json.loads(raw)["features"]
    labels = np.zeros((1024, 1024), np.uint32)
    overlapping = 0
    for i, feature in enumerate(features, 1):
        g = feature["geometry"]
        if g["type"] not in {"Polygon", "MultiPolygon"}:
            raise ValueError("Unsupported annotation geometry")
        parts = [g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]
        pixels = set()
        for rings in parts:
            segment = set()
            for j, ring in enumerate(rings):
                x, y = np.array(ring, dtype=float).T
                yy, xx = polygon(y - 0.5, x - 0.5, shape=labels.shape)
                idx = yy * 1024 + xx
                if j:
                    segment.difference_update(idx)
                else:
                    segment.update(idx)
            pixels.update(segment)
        indices = np.asarray(sorted(pixels), dtype=np.intp)
        taken = labels.ravel()[indices] != 0
        overlapping += int(taken.sum())
        labels.ravel()[indices[~taken]] = i
    return labels, {
        "archive_sha256": ANNOTATIONS,
        "member": member,
        "sha256": hashlib.sha256(raw).hexdigest(),
        "features": len(features),
        "overlap_pixels": overlapping,
        "nonempty_instances": int(np.count_nonzero(np.unique(labels))),
        "labels_sha256": hashlib.sha256(labels).hexdigest(),
    }


def metrics(reference, predicted, *, full=False):
    """Diagnostic all-instance agreement, ignoring arbitrary label order and gaps."""
    (left, a), (right, b) = (
        np.unique(labels, return_inverse=True) for labels in (reference, predicted)
    )
    if left[0] or right[0]:
        raise ValueError("These fixtures require background")
    hist = np.bincount(
        (a.ravel() * len(right) + b.ravel()), minlength=len(left) * len(right)
    )
    hist = hist.reshape(len(left), len(right))
    true, proposed = hist[1:].sum(1), hist[:, 1:].sum(0)
    intersection = hist[1:, 1:]
    union = true[:, None] + proposed[None, :] - intersection
    iou = intersection / union
    # Strict > 0.5 implies unique matches for disjoint instances.
    matches = iou[iou > 0.5]
    tp = matches.size
    n, k = len(true), len(proposed)
    fg_inter = int(intersection.sum())
    area = int(true.sum() + proposed.sum())
    info = {
        "reference": n,
        "candidates": k,
        "matched_iou_gt_half": tp,
        "missed": n - tp,
        "unmatched_candidates": k - tp,
        "count_error": k - n,
        "instance_f1": 2 * tp / (n + k),
        "foreground_dice": 2 * fg_inter / area,
        "reference_area_px": int(true.sum()),
        "predicted_area_px": int(proposed.sum()),
        "area_error_px": int(proposed.sum() - true.sum()),
        "different_foreground_px": area - 2 * fg_inter,
    }
    if full:
        r, c = linear_sum_assignment(iou, maximize=True)
        shared = int(intersection[r, c].sum())
        edges = [
            find_boundaries(l, mode="inner", connectivity=1)
            for l in (reference, predicted)
        ]
        recall, precision = [
            float(np.mean(ndimage.distance_transform_edt(~y)[x] <= 2))
            for x, y in (edges, edges[::-1])
        ]
        info.update(
            {
                "split_flags": int(
                    ((2 * intersection >= proposed[None, :]).sum(1) >= 2).sum()
                ),
                "merge_flags": int(
                    ((2 * intersection >= true[:, None]).sum(0) >= 2).sum()
                ),
                "aji_plus": shared / (area - shared),
                "segmentation_quality": float(matches.mean()) if tp else None,
                "panoptic_quality": float(2 * matches.sum() / (n + k)),
                "boundary_f1_at_2px": 2 * recall * precision / (recall + precision),
            }
        )
    return info


def reference_differences(reference, result):
    agreement = metrics(reference, result)
    agreement["different_label_px"] = int(np.count_nonzero(reference != result))
    agreement["reference_sha256"] = hashlib.sha256(reference).hexdigest()
    return agreement


def verify_comparison(key, report):
    # Engineering drift checks against the publisher only. Independent tissue
    # annotations are never used to adjust runtime or accept a biological claim.
    observed = report["publisher"]
    if key == he.INSTANSEG:
        if observed["different_label_px"]:
            raise ValueError("InstanSeg native labels differ from the official graph")
    elif (
        abs(observed["count_error"]) > 0.01 * observed["reference"]
        or observed["instance_f1"] < 0.99
        or observed["foreground_dice"] < 0.99
    ):
        raise ValueError("StarDist implementation diverges from publisher instances")
    if "dense" in report and (
        report["dense"]["prob"]["max_abs"] > 1e-5
        or report["dense"]["dist"]["max_abs"] > 1e-3
    ):
        raise ValueError("StarDist dense head drift")


def measure(labels, spacing, origin=(0, 0)):
    rows = measure_objects(
        labels, Geometry.diagonal(tuple(spacing), "um").cropped(origin)
    )
    # Independent centroid, area, distinct IDs and border checks on the native raster.
    y, x = np.nonzero(labels)
    idx = labels[y, x]
    count = np.bincount(idx)
    sy, sx = np.bincount(idx, weights=y), np.bincount(idx, weights=x)
    borders = np.unique(np.r_[labels[0], labels[-1], labels[:, 0], labels[:, -1]])
    if len(rows) != np.count_nonzero(count):
        raise ValueError("Count mismatch")
    for obj in rows:
        i = obj["label"]
        expected = [
            (sx[i] / count[i] + origin[1]) * spacing[1],
            (sy[i] / count[i] + origin[0]) * spacing[0],
            0,
        ]
        if not math.isclose(
            obj["measure"], count[i] * math.prod(spacing), rel_tol=1e-12
        ) or obj["touches_crop_border"] != (i in borders):
            raise ValueError("Native area or border mismatch")
        np.testing.assert_allclose(
            obj["centroid_world_xyz"], expected, atol=1e-10, rtol=0
        )
    return rows


def compare_heads(rgb, spacing, checkpoint, reference_dir, name):
    from loci_engine import instanseg_backend as runtime
    from loci_engine import zoo_histology_star as star

    torch, _ = runtime._import_and_verify_runtime()
    grid = he.validate_grid(he.STARDIST, rgb, spacing_yx_um=spacing)
    with runtime._torch_cpu_execution(torch), torch.device("cpu"):
        x, _ = he._prepare(torch, rgb, grid, he.STARDIST)
        net, _, _ = star.build(torch, he._weights(he.MODELS[he.STARDIST], checkpoint))
        output = he._dense(torch, x, net, star.STRIDE, lambda: None).numpy()
    diffs = {}
    for kind, prediction in (
        ("prob", output[0]),
        ("dist", output[1:].transpose(1, 2, 0)),
    ):
        ref = np.load(reference_dir / f"{name}.{kind}.npy", allow_pickle=False)
        diff = np.abs(ref - prediction[: ref.shape[0], : ref.shape[1]])
        diffs[kind] = {
            "max_abs": float(diff.max()),
            "mean_abs": float(diff.mean()),
            "n": diff.size,
        }
    return diffs


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("assets", type=Path)
    p.add_argument("oracles", type=Path)
    p.add_argument("output", type=Path)
    args = p.parse_args()
    root = args.output
    root.mkdir()
    annotations = checked(args.assets / "puma-nuclei.zip", 15_975_301, ANNOTATIONS)
    summary = {"fields": {}, "oracles": {}, "engine_source_sha256": {}}
    for path in sorted(Path(he.__file__).parent.glob("zoo_histology*.py")):
        summary["engine_source_sha256"][path.name] = hashlib.sha256(
            path.read_bytes()
        ).hexdigest()
    with ZipFile(annotations) as archive:
        for name, sha in TIFFS.items():
            folder = root / name
            folder.mkdir()
            rgb, spacing = field(args.assets, name)
            truth, reference = annotation(archive, name)
            np.save(folder / "rgb.npy", rgb)
            np.save(folder / "annotations.npy", truth)
            report = {
                "source_sha256": sha,
                "rgb_sha256": hashlib.sha256(rgb).hexdigest(),
                "use": "reserved"
                if name.endswith(("003", "004", "005"))
                else "development",
                "spacing_yx_um": spacing,
                "annotation": reference,
            }
            for key, profile in he.MODELS.items():
                oracle = "instanseg" if key == he.INSTANSEG else "stardist"
                source = args.oracles / oracle
                summary["oracles"][oracle] = json.loads(
                    (source / "runtime.json").read_text()
                )
                expected = np.load(source / f"{name}.npy", allow_pickle=False)
                checkpoint = checked(
                    args.assets / profile.filename, profile.bytes, profile.sha256
                ).getvalue()
                start = time.monotonic()
                result = he.predict(key, checkpoint, rgb, spacing_yx_um=spacing)
                elapsed = time.monotonic() - start
                labels = result["labels"]
                if hashlib.sha256(rgb).hexdigest() != result["receipt"]["input_sha256"]:
                    raise ValueError("Source changed")
                np.save(folder / f"{key}.labels.npy", labels)
                write(folder / f"{key}.receipt.json", result["receipt"])
                rows = measure(labels, spacing)
                write(folder / f"{key}.objects.json", rows)
                model = {
                    "prediction_seconds": elapsed,
                    "count": result["count"],
                    "labels_sha256": result["receipt"]["labels_sha256"],
                    "publisher": reference_differences(expected, labels),
                    "annotation": metrics(truth, labels, full=True),
                }
                if name == "primary_roi_042":
                    if key == he.STARDIST:
                        model["dense"] = compare_heads(
                            rgb, spacing, checkpoint, source, name
                        )
                    again = he.predict(key, checkpoint, rgb, spacing_yx_um=spacing)
                    np.testing.assert_array_equal(again["labels"], labels)
                    if again["receipt"] != result["receipt"]:
                        raise ValueError("Replay receipt mismatch")
                    region = np.s_[256:768, 256:768]
                    crop = he.predict(
                        key, checkpoint, rgb[region], spacing_yx_um=spacing
                    )
                    model["centre_512_alone_vs_full_context"] = metrics(
                        labels[region], crop["labels"]
                    )
                    measure(crop["labels"], spacing, origin=(256, 256))
                    np.save(folder / f"{key}.centre.labels.npy", crop["labels"])
                    write(folder / f"{key}.centre.receipt.json", crop["receipt"])
                if model["count"] != len(rows):
                    raise ValueError("Measurement count differs from model count")
                report[key] = model
                print(name, oracle, len(rows), model["publisher"], flush=True)
            summary["fields"][name] = report
    summary["max_rss_bytes_macos"] = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    if sys.platform != "darwin":
        del summary["max_rss_bytes_macos"]
    write(root / "summary.json", summary)
    for report in summary["fields"].values():
        for key in he.MODELS:
            verify_comparison(key, report[key])
    write_table(root / "results.csv", summary)


if __name__ == "__main__":
    main()
