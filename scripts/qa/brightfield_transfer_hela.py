"""Offline selective-label audit of doi:10.5281/zenodo.17719468.

Only polygon-side agreement is meaningful. Predictions outside annotations
remain unjudged. No fitting, background targets or dense agreement metrics.
"""

import argparse
import io
import json
from pathlib import Path
from zipfile import ZipFile

import numpy as np
from loci_engine.training_files import save_json
from loci_engine.training_pixels import pixel_hash
from PIL import Image
from scipy.optimize import linear_sum_assignment

from scripts.qa.brightfield_transfer import baselines, diameter, new_run, repeat, sha
from scripts.qa.real_fluorescence_prepare import reject_symlink_ancestors

HELA = "77fcce615c567be317b9a393fae47d612aaffbb76f19f234038917b0be44d08b"
SHAPE = (1024, 1344)


def masks_for_field(rows, shape):
    """Keep each COCO annotation whole, unioning only its own polygon parts."""
    from pycocotools import mask as coco

    if not 1 <= len(rows) <= 256 or len(rows) * shape[0] * shape[1] > 256 << 20:
        raise ValueError("Expected bounded individual annotations, no empty fields")
    masks = {}
    for row in sorted(rows, key=lambda r: r["id"]):
        key, parts = row["id"], row["segmentation"]
        if (
            type(key) is not int
            or key < 0
            or key in masks
            or row["category_id"] != 1
            or row["iscrowd"] != 0
            or not isinstance(parts, list)
            or not parts
        ):
            raise ValueError("Expected unique individual HeLa cell polygons")
        for part in parts:
            xy = np.asarray(part)
            if (
                xy.ndim != 1
                or xy.dtype.kind not in "ifu"
                or not 6 <= xy.size <= 4096
                or xy.size % 2
                or not np.isfinite(xy).all()
                or xy.min() < 0
                or xy[::2].max() > shape[1]
                or xy[1::2].max() > shape[0]
            ):
                raise ValueError("Invalid COCO polygon on this grid")
        encoded = coco.merge(coco.frPyObjects(parts, *shape))
        masks[key] = coco.decode(encoded).astype(bool)
    return masks


def coverage(masks):
    if not masks or len(masks) > 256:
        raise ValueError("Missing annotations cannot establish a blank field")
    shape = next(iter(masks.values())).shape
    if len(shape) != 2 or not all(shape) or len(masks) * np.prod(shape) > 256 << 20:
        raise ValueError("Expected bounded YX masks")
    depth = np.zeros(shape, np.uint16)
    edges, areas = [], []
    for key, m in masks.items():
        if type(m) is not np.ndarray or m.shape != shape or m.dtype != bool or not m.any():
            raise ValueError("Expected nonempty aligned Boolean polygons")
        depth += m
        areas.append(int(m.sum()))
        if m[[0, -1]].any() or m[:, [0, -1]].any():
            edges.append(key)
    shared = depth > 1
    return {
        "annotations": len(masks),
        "annotation_ids": list(masks),
        "areas": areas,
        "border": edges,
        "union_px": int(np.count_nonzero(depth)),
        "multiple_px": int(shared.sum()),
        "max_depth": int(depth.max()),
        "sharing": [k for k, m in masks.items() if np.any(m & shared)],
    }


def positive_matches(masks, labels):
    """Assign independently at each inclusive threshold. Never call an excess a false positive."""
    if (
        type(labels) is not np.ndarray
        or labels.dtype != np.uint32
        or labels.ndim != 2
        or not masks
        or labels.shape != next(iter(masks.values())).shape
    ):
        raise ValueError("Need original-grid uint32 predictions and supplied annotations")
    keys = sorted(masks)
    if len(keys) > 256 or not labels.size or labels.size > 2048**2:
        raise ValueError("Oversized comparison")
    ids, sizes = np.unique(labels[labels > 0], return_counts=True)
    if ids.size > 10_000 or ids.size * len(keys) > 1_000_000:
        raise ValueError("Oversized assignment")
    intersections = np.zeros((len(keys), len(ids)), np.int64)
    areas = []
    for r, key in enumerate(keys):
        m = masks[key]
        if type(m) is not np.ndarray or m.shape != labels.shape or m.dtype != bool or not m.any():
            raise ValueError("Expected nonempty aligned Boolean polygons")
        values = labels[m]
        areas.append(values.size)
        found, counts = np.unique(values[values > 0], return_counts=True)
        intersections[r, np.searchsorted(ids, found)] = counts
    unions = np.array(areas)[:, None] + sizes - intersections
    iou = intersections / unions
    out = {"prediction_count": len(ids), "matches": {}}
    for threshold in (0.5, 0.75):
        eligible = iou >= threshold
        # Maximize cardinality first. The bonus dominates all possible IoU tie breaks.
        weight = np.where(eligible, min(iou.shape) + 1 + iou, 0)
        rows, cols = linear_sum_assignment(weight, maximize=True)
        out["matches"][str(threshold)] = [
            {
                "annotation_id": keys[r],
                "prediction_id": int(ids[c]),
                "intersection": int(intersections[r, c]),
                "union": int(unions[r, c]),
            }
            for r, c in zip(rows, cols, strict=True)
            if eligible[r, c]
        ]
    return out


def fields(z, group):
    meta = json.loads(z.read(f"labels/{group}.json"))
    if meta["categories"] != [{"id": 1, "name": "Alive cells"}]:
        raise ValueError("Unexpected HeLa annotation target")
    by_image = {im["id"]: [] for im in meta["images"]}
    if len(by_image) != len(meta["images"]):
        raise ValueError("Duplicate image ID")
    for a in meta["annotations"]:
        by_image[a["image_id"]].append(a)
    for im in meta["images"]:
        name = group + "/" + im["file_name"]
        source = z.read(name)
        with Image.open(io.BytesIO(source)) as png:
            rgba = np.asarray(png.convert("RGBA"))
        if (
            (im["height"], im["width"]) != SHAPE
            or rgba.shape != (*SHAPE, 4)
            or not np.all(rgba[..., 3] == 255)
            or not np.all(rgba[..., :3] == rgba[..., :1])
        ):
            raise ValueError("Expected opaque, equivalent greyscale components on the native grid")
        image = rgba[..., 0].copy()
        masks = masks_for_field(by_image[im["id"]], SHAPE)
        row = dict(
            image_id=im["id"],
            name=name,
            source_sha256=sha(source),
            image_sha256=pixel_hash(image),
            **coverage(masks),
        )
        yield image, masks, row


def run(archive, output):
    reject_symlink_ancestors(archive)
    with archive.open("rb") as src:
        data = src.read(94_109_351)
    if len(data) != 94_109_350 or sha(data) != HELA:
        raise ValueError("Expected unmodified hela_cells_coco.zip")
    report = new_run(output, __file__, ["pycocotools"])
    report.update(
        schema="loci.brightfield-positive-only/v1",
        archive_sha256=HELA,
        coverage="selective, outside polygons unknown",
        train=[],
        val=[],
    )
    with ZipFile(io.BytesIO(data)) as z:
        train = report["train"]
        for _, _, row in fields(z, "train"):
            train.append(row)
        d = diameter([area for row in train for area in row["areas"]])
        methods = baselines(d, report)
        for image, masks, row in fields(z, "val"):
            if any(r["image_sha256"] == row["image_sha256"] for r in train):
                raise ValueError("Exact train/validation pixel alias")
            for name, predict in methods.items():
                labels, repeat_info = repeat(predict, image)
                row[name] = repeat_info | positive_matches(masks, labels)
            report["val"].append(row)
    save_json(output / "report.json", report)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("output", type=Path)
    run(**vars(parser.parse_args()))
