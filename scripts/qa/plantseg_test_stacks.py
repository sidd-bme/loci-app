"""Offline, one specimen per run. See docs/PERFORMANCE.md for the frozen protocol."""

import argparse
import hashlib
import json
from pathlib import Path

import h5py
import numpy as np
from scipy.optimize import linear_sum_assignment
from scipy.spatial import cKDTree

# Publisher's ds2 test node 8jz7e, excluding the previous N590 regression.
TEST = {
    "N_511_final_crop_ds2.h5": "24e30ceacbc67b1b5dee8b655a926a3db7054915db30bf3e63e80755296accbb",
    "N_593_final_crop_ds2.h5": "0e165ac0b233ac77a0706431fa08b8e13a2b29a1c4365567a02fd1dde0217ab1",
    "N_522_final_crop_ds2.h5": "f893805605aa3d423d123ea748bbe86f8916efb457f5782a9fb497031c98782b",
    "N_294_final_crop_ds2.h5": "aabc40e4ac7c7bff3b58fe5703ffbbc8f3c970495f7539c19938a04e932c4ed5",
    "N_435_final_crop_ds2.h5": "28950cb0f94c55626cb1f6f48cf5b54e45a54c5388dc813d7b70763d1c748385",
    "N_441_final_crop_ds2.h5": "1f84302263144604cf64ad734164f96fac83ee89a9c9cd555b43b6ecbe247369",
}
SPACING = (0.235, 0.150, 0.150)
CONTEXT = (64, 112, 112)
INNER = ((8, 56), (8, 104), (8, 104))


def interfaces(labels, valid):
    """One physical face centre per valid internal label transition, including background."""
    positions, areas = [], []
    for axis, step in enumerate(SPACING):
        lo = [slice(None)] * 3
        hi = lo.copy()
        lo[axis], hi[axis] = slice(None, -1), slice(1, None)
        a, b = tuple(lo), tuple(hi)
        indices = np.argwhere(valid[a] & valid[b] & (labels[a] != labels[b])).astype(
            float
        )
        indices[:, axis] += 0.5
        positions.append(indices * SPACING)
        areas.append(np.full(len(indices), np.prod(SPACING) / step))
    return np.concatenate(positions), np.concatenate(areas)


def boundary_error(prediction, reference, valid):
    p, weights_p = interfaces(prediction, valid)
    r, weights_r = interfaces(reference, valid)
    if not len(p) or not len(r):
        return None
    distance_p = cKDTree(r).query(p)[0]
    distance_r = cKDTree(p).query(r)[0]
    return float(
        (distance_p @ weights_p + distance_r @ weights_r)
        / (weights_p.sum() + weights_r.sum())
    )


def compare(prediction, reference):
    if (
        reference.shape != prediction.shape
        or reference.ndim != 3
        or reference.dtype.kind not in "iu"
        or prediction.dtype.kind != "u"
        or reference.size > 48 * 96 * 96
        or not reference.size
        or reference.min() < -1
    ):
        raise ValueError(
            "Expected matching bounded integer ZYX grids and -1 as the only ignore ID"
        )
    valid = reference >= 0
    if not valid.any():
        raise ValueError("No annotated voxels")
    refs, i = np.unique(reference[valid], return_inverse=True)
    preds, j = np.unique(prediction[valid], return_inverse=True)
    # Reserve row and column zero even in crops with no visible background.
    n, m = int((refs > 0).sum()), int((preds > 0).sum())
    if max(n, m) > 1024:
        raise ValueError("Too many crop IDs for this bounded assignment")
    table = np.zeros((n + 1, m + 1), dtype=np.int64)
    np.add.at(table, (i + int(refs[0] != 0), j + int(preds[0] != 0)), 1)
    overlap = table[1:, 1:]
    union = table.sum(axis=1)[1:, None] + table.sum(axis=0)[None, 1:] - overlap
    iou = overlap / union
    eligible = iou >= 0.5
    # Lexicographic maximum cardinality, then maximum total IoU.
    x, y = linear_sum_assignment((min(n, m) + 1) * eligible + iou, maximize=True)
    matched = eligible[x, y]
    tp = int(matched.sum())
    agree = int(table[0, 0] + overlap[x[matched], y[matched]].sum())
    edge = np.zeros_like(valid)
    for axis in range(3):
        np.moveaxis(edge, axis, 0)[[0, -1]] = True
    return {
        "reference_ids": n,
        "predicted_ids": m,
        "matched": tp,
        "unmatched_reference": n - tp,
        "unmatched_prediction": m - tp,
        "reference_on_crop_face": int((np.unique(reference[edge & valid]) > 0).sum()),
        "predicted_on_crop_face": int((np.unique(prediction[edge & valid]) > 0).sum()),
        "object_f1": 2 * tp / (n + m) if n + m else None,
        "ignored_voxels": int((~valid).sum()),
        "disagreeing_voxels_after_matching": int(valid.sum()) - agree,
        "symmetric_area_weighted_face_distance_um": boundary_error(
            prediction, reference, valid
        ),
        "human_corrections": None,
    }


def evaluate(stack, checkpoint):
    from loci_engine.plantseg_decoder_runtime import run_plantseg_decoder
    from loci_engine.plantseg_ovules import predict_plantseg_boundaries

    with stack.open("rb") as stream:
        if (
            stack.name not in TEST
            or hashlib.file_digest(stream, "sha256").hexdigest() != TEST[stack.name]
        ):
            raise ValueError("Unknown or changed test stack")
        stream.seek(0)
        with h5py.File(stream, "r") as h5:
            shape = h5["raw"].shape
            if h5["label_with_ignore"].shape != shape or len(shape) != 3:
                raise ValueError("Mismatched native grids")
            start = [(n - size) // 2 for n, size in zip(shape, CONTEXT, strict=True)]
            if min(start) < 0:
                raise ValueError("Stack smaller than the prescribed context")
            context = tuple(
                slice(a, a + n) for a, n in zip(start, CONTEXT, strict=True)
            )
            crop = tuple(
                slice(a + lo, a + hi) for a, (lo, hi) in zip(start, INNER, strict=True)
            )
            raw = h5["raw"][context]
            report = {
                "schema": "loci.plantseg-test-crop/v1",
                "file": stack.name,
                "sha256": TEST[stack.name],
                "shape_zyx": shape,
                "spacing_zyx_um": SPACING,
                "context_zyx": [[s.start, s.stop] for s in context],
                "crop_zyx": [[s.start, s.stop] for s in crop],
            }
            prediction = predict_plantseg_boundaries(
                raw, spacing_zyx_um=SPACING, checkpoint=checkpoint
            )
            try:
                result = run_plantseg_decoder(
                    prediction, raw, spacing_zyx_um=SPACING, crop_zyx=INNER
                )
            except ValueError as exc:
                if (
                    str(exc)
                    != "PlantSeg cannot identify exterior background from this context"
                ):
                    raise
                return {
                    **report,
                    "status": "refused-background",
                    "boundary": prediction.receipt,
                }
            reference = h5["label_with_ignore"][crop]
            return {
                **report,
                "status": "evaluated",
                "metrics": compare(result.labels, reference),
                "model": result.receipt,
            }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--stack", required=True, type=Path)
    parser.add_argument("--weights", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    if args.output.exists() or args.weights.stat().st_size != 16345313:
        raise ValueError("Select the original ds1x checkpoint and a new report path")
    report = evaluate(args.stack, args.weights.read_bytes())
    text = json.dumps(report, indent=2, allow_nan=False)
    with args.output.open("x") as stream:
        stream.write(text + "\n")
    print(report["file"], report["status"], report.get("metrics"))


if __name__ == "__main__":
    main()
