"""Independent readback for the public N590 crop; never writes the archived fixtures.

Use the engine Python with 'preflight' then 'boundaries'. Run 'instances' in the
separately provisioned, trusted CPU ELF decoder runtime. Pass the canonical
PlantSeg evidence directory as --reference and a fresh local directory as
--output. Both interpreters must resolve this checkout's engine/src. No runtime
is launched, downloaded or selected by the script.
"""

import argparse
import hashlib
import json
from pathlib import Path
from xml.etree import ElementTree

import h5py
import numpy as np
import tifffile
from loci_engine.plantseg_ovules import (
    DS2_SPACING,
    WEIGHTS_SHA256,
    BoundaryPrediction,
    preflight,
)

SOURCE = "N_590_final_crop_ds2.h5"
RAW = "N590-raw-crop.ome.tif"
LABELS = "N590-plantseg-ds1x-multicut-labels.ome.tif"
PROBS = "boundary-native-context.npy"
PINS = {
    SOURCE: "81a376786759c3d115ad742b4d52af842f6ae450af9f17be7e09de1c9852754a",
    RAW: "abd5af62f702dcc710edac832a9ac7187621bad7d87a7e41b8a149c0f06a8e21",
    LABELS: "4885493629e480f29e35edaa4121eaba4ee08aadccafda4c5c02d80e6357998e",
    PROBS: "d177961ed5db53ce31ee339de52299a08b4fcf5996175e02209862d2e8a97b5a",
    "ds1x.pytorch": WEIGHTS_SHA256,
    "ds1x-config_train.yml": "86c80af969bbf758f322f1c1d4b444e85c12130169a955c561a987c233c6122a",
}
CONTEXT = (slice(53, 117), slice(221, 333), slice(329, 441))
CROP = (slice(61, 109), slice(229, 325), slice(337, 433))
INNER = ((8, 56), (8, 104), (8, 104))


def read_reference(root):
    for name, digest in PINS.items():
        with (root / name).open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != digest:
                raise ValueError(f"Unexpected archived identity for {name}")
    with h5py.File(root / SOURCE, "r") as f:
        raw = f["raw"][CONTEXT]
        roi = f["raw"][CROP]
        manual = f["label_with_ignore"][CROP]
    for name in (RAW, LABELS):
        with tifffile.TiffFile(root / name) as tif:
            pix = ElementTree.fromstring(tif.ome_metadata).find(".//{*}Pixels")
            assert tif.series[0].axes == "ZYX" and tif.series[0].shape == (48, 96, 96)
            assert tuple(float(pix.get(f"PhysicalSize{a}")) for a in "ZYX") == DS2_SPACING
            assert all(pix.get(f"PhysicalSize{a}Unit") == "µm" for a in "ZYX")
    np.testing.assert_array_equal(tifffile.imread(root / RAW), roi)
    labels = tifffile.imread(root / LABELS)
    assert len(np.unique(labels[labels > 0])) == 38 and len(np.unique(manual[manual > 0])) == 24
    return raw, roi, labels, manual


def annotated_agreement(predicted, manual):
    from scipy.optimize import linear_sum_assignment

    valid = manual >= 0
    truth, i = np.unique(manual[valid], return_inverse=True)
    candidates, j = np.unique(predicted[valid], return_inverse=True)
    counts = np.zeros((len(truth), len(candidates)), np.int64)
    np.add.at(counts, (i, j), 1)
    assert truth[0] == candidates[0] == 0
    overlap = counts[1:, 1:]
    union = counts.sum(axis=1)[1:, None] + counts.sum(axis=0)[None, 1:] - overlap
    iou = overlap / union
    hits = iou >= 0.5
    left, right = linear_sum_assignment((max(iou.shape) + 1) * hits + iou, maximize=True)
    matches = int(hits[left, right].sum())
    assert matches == 18 and np.count_nonzero(~valid) == 158
    return {
        "matches_at_iou_0_50": matches,
        "predicted_ids": len(candidates) - 1,
        "annotated_ids": len(truth) - 1,
        "ignored_voxels": int(np.count_nonzero(~valid)),
        "object_f1": 2 * matches / (len(truth) + len(candidates) - 2),
    }


def save_json(path, data):
    with path.open("x") as stream:
        json.dump(data, stream, indent=2, allow_nan=False)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("phase", choices=["preflight", "boundaries", "instances"])
    parser.add_argument("--reference", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    root, out = args.reference.resolve(strict=True), args.output.resolve()
    if root == out or root in out.parents:
        raise ValueError("Choose a separate new output directory for this replay")
    raw, roi, labels, manual = read_reference(root)
    out.mkdir(parents=True, exist_ok=True)
    if args.phase == "preflight":
        plan = preflight(raw.shape, raw.dtype, DS2_SPACING)
        report = {
            "grid": plan,
            "reference_hashes": PINS,
            "source_context": [[s.start, s.stop] for s in CONTEXT],
            "source_crop": [[s.start, s.stop] for s in CROP],
            "crop_within_context": INNER,
            "published_reference_objects": 24,
            "archived_multicut_objects": 38,
            "calibration_basis": "Figure 3 source CSV and ds2 XY downsampling",
        }
    elif args.phase == "boundaries":
        from loci_engine.plantseg_ovules import predict_plantseg_boundaries

        p = predict_plantseg_boundaries(
            raw,
            spacing_zyx_um=DS2_SPACING,
            checkpoint=(root / "ds1x.pytorch").read_bytes(),
        )
        reference = np.load(root / PROBS, allow_pickle=False)
        assert reference.dtype == np.float32 and reference.shape == raw.shape
        delta = np.abs(p.probabilities - reference)
        report = {
            "receipt": p.receipt,
            "compared_voxels": int(delta.size),
            "max_abs_error": float(delta.max()),
            "mean_abs_error": float(delta.mean()),
            "reference": "independent archived MPS ds1x probabilities",
        }
        # CPU and MPS use different convolution accumulation orders.
        assert report["max_abs_error"] <= 5e-5 and report["mean_abs_error"] <= 1e-6, report
        with (out / "probabilities.npy").open("xb") as stream:
            np.save(stream, p.probabilities, allow_pickle=False)
    else:
        from loci_engine.plantseg_multicut import decode_plantseg_cells

        receipt = json.loads((out / "boundaries.json").read_text())["receipt"]
        p = BoundaryPrediction(np.load(out / "probabilities.npy", allow_pickle=False), receipt)
        result = decode_plantseg_cells(p, raw, spacing_zyx_um=DS2_SPACING, crop_zyx=INNER)
        np.testing.assert_array_equal(result.labels, labels)
        numbers = {row["label"]: row for row in result.measurements}
        assert numbers.keys() == set(np.unique(labels)) - {0}
        for identity, row in numbers.items():
            intensities = roi[labels == identity].astype(np.float64)
            assert row["voxel_count"] == intensities.size
            assert row["raw_sum"] == intensities.sum() and row["raw_mean"] == intensities.mean()
            np.testing.assert_allclose(
                row["volume_um3"], intensities.size * 0.235 * 0.15 * 0.15, rtol=1e-12
            )
        report = {
            "receipt": result.receipt,
            "objects": len(numbers),
            "manual_crop_agreement": annotated_agreement(result.labels, manual),
            "label_voxels": labels.size,
            "label_mismatches": int(np.count_nonzero(labels != result.labels)),
            "original_ids_and_raw_measurements_match": True,
            "label_reference": "archived PanSeg 2.3.0 watershed/Multicut on full N590 context",
        }
    save_json(out / f"{args.phase}.json", report)
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
