"""Offline differential test against spotiflow3d_reference.py and the two yeast fields."""

import argparse
import csv
import hashlib
import json
from collections import Counter
from pathlib import Path
from time import perf_counter

import numpy as np
import tifffile
from scipy.spatial.distance import cdist

from loci_engine import research_stack_spots as log
from loci_engine import spotiflow3d as detector
from loci_engine.instanseg_backend import _import_and_verify_runtime
from loci_engine.quantitative import Geometry

if __package__:
    from .spotiflow3d_reference import PUBLIC, checked, fields
else:
    from spotiflow3d_reference import PUBLIC, checked, fields


# Original S-BIAD3750 Position_1 files, beside the TIFFs. Keep manual IDs
# and footprint labels separate from the model's row numbering.
SOURCES = {
    "sut509": (
        (0.24, 0.07206349206349205, 0.07206349206349205),
        "Y7092_WT_SUT509_q570_1xprobe_SCD_08022022-10_s10_",
        {
            "metadataXML.txt": "cf3500932389ba84161ee5fec0940fe1e9d51d5ef8c57332df022eb56589fc7d",
            "segm.npz": "b3ac0349c8031253f5573a966132c35eba6742b7a5f2af2119ba28bbaa964423",
            "yagya_gt_manual.csv": (
                "0275ec4c3ede24d8696320d4af9b91e4e8866958569a8026782b525b56d7c063"
            ),
        },
    ),
    "mdn1": (
        (0.29, 0.0720635, 0.0720635),
        "MMY116_2c_ACT1_MDN1_7_s10_",
        {
            "metadata.csv": "90465fd4dfd3d809e4465fc5ccca1409c67eb371c09198eef61965fe81ea397f",
            "segm.npz": "acbbb7ad99e0b1f0130ea915468bf5695153d572209e5c2583c69aa7d0814527",
            "dimitra_MDN1_gt_manual.csv": (
                "390f51762af7fa3c96b4e5174e2f6d1ca370a69bb6ceb2c404d9d5b9f5651a78"
            ),
        },
    ),
}


def dump(path, data):
    path.write_text(json.dumps(data, allow_nan=False, indent=2) + "\n", encoding="utf-8")


def sha(path):
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def prepare_grid(key, public, image, target):
    spacing, prefix, files = SOURCES[key]
    original, digest, (_, y, x) = PUBLIC[key]
    sources = {prefix + k: v for k, v in files.items()}
    for name, expected in sources.items():
        checked(public / name, expected)
    with np.load(public / (prefix + "segm.npz"), allow_pickle=False) as data:
        mask = data["arr_0"][y, x].copy()
    table = next(name for name in sources if name.endswith("_gt_manual.csv"))
    manual = []
    with (public / table).open() as csv_file:
        for row in csv.DictReader(csv_file):
            pos = np.array([float(row[k]) for k in "zyx"]) - [0, y.start, x.start]
            if np.all((pos >= 0) & (pos < image.shape)):
                cell = int(row["Cell_ID"])
                if mask[tuple(np.floor(pos[1:] + 0.5).astype(int))] != cell:
                    raise ValueError("Manual cell ID and independent label mask differ")
                manual.append({"id": int(row["id"]), "cell_id": cell, "zyx": pos.tolist()})
    target.mkdir()
    raw, labels = target / "raw.ome.tif", target / "footprints.tif"
    metadata = {"axes": "ZYX", "Channel": {"Name": ["Cy3" if key == "sut509" else "MDN1"]}}
    for axis, step in zip("ZYX", spacing, strict=True):
        metadata[f"PhysicalSize{axis}"] = step
        metadata[f"PhysicalSize{axis}Unit"] = "µm"
    tifffile.imwrite(raw, image, photometric="minisblack", ome=True, metadata=metadata)
    tifffile.imwrite(labels, mask, photometric="minisblack", metadata={"axes": "YX"})
    for path, values, axes in ((raw, image, "ZYX"), (labels, mask, "YX")):
        with tifffile.TiffFile(path) as tif:
            if tif.series[0].axes != axes or tif.series[0].dtype != values.dtype:
                raise ValueError("Exported grid changed")
            np.testing.assert_array_equal(tif.asarray(), values)
            if path == raw:
                for axis, step in zip("ZYX", spacing, strict=True):
                    for tag in (f'PhysicalSize{axis}="{step}"', f'PhysicalSize{axis}Unit="µm"'):
                        if tag not in tif.ome_metadata:
                            raise ValueError("Exported calibration changed")
    source = {
        "doi": "10.6019/S-BIAD3750",
        "authors": "Padovani et al., SpotMAX",
        "license": "CC0-1.0",
        "directory": f"SpotMAX_gt_dataset/Yeast_smFISH/{key.upper()}_gene/Position_1/Images/",
        "original": original,
        "shape_zyx": image.shape,
        "start_zyx": (0, y.start, x.start),
        "sha256": {original: digest, **sources, raw.name: sha(raw), labels.name: sha(labels)},
        "spacing_zyx_um": spacing,
        "resampled": False,
        "manual_local": manual,
    }
    dump(target / "source.json", source)
    return source, mask


def positions(rows):
    return np.array([[row[axis] for axis in "zyx"] for row in rows]).reshape(-1, 3)


def compare_footprints(coords, source, mask):
    # Same mutual-single-neighbor criterion as the stack comparison, here
    # directly on fractional ZYX. Do not force a match in a crowded field.
    spacing = source["spacing_zyx_um"]
    manual = source["manual_local"]
    truth = np.asarray([m["zyx"] for m in manual])
    distances = cdist(coords * spacing, truth * spacing)
    near = distances <= 0.25
    pairs = near & (near.sum(axis=0) == 1) & (near.sum(axis=1)[:, None] == 1)
    labels = mask[tuple(np.floor(coords[:, 1:] + 0.5).astype(int).T)]
    found, expected = Counter(labels.tolist()), Counter(m["cell_id"] for m in manual)
    return {
        "candidates": len(coords),
        "manual": len(manual),
        "radius_um": 0.25,
        "unique_pairs": int(pairs.sum()),
        "distances_um": distances[pairs].tolist(),
        "ambiguous_candidates": int((near.any(axis=1) & ~pairs.any(axis=1)).sum()),
        "no_manual_neighbor": int((~near.any(axis=1)).sum()),
        "no_model_neighbor": int((~near.any(axis=0)).sum()),
        "outside_footprints": found[0],
        "xy_footprints": {
            int(i): {"found": found[i], "manual": expected[i], "delta": found[i] - expected[i]}
            for i in np.unique(mask)
            if i
        },
    }


def baseline(key, image, source, mask, target):
    sigma = 0.12 if key == "sut509" else 0.17
    config = dict(
        sigma=sigma,
        minimum_distance=0,
        raw_threshold=0,
        exclude_border=False,
        aperture_radius=sigma,
    )
    geometry = Geometry.diagonal(source["spacing_zyx_um"], "um")
    floor, peaks = log._survey(image, geometry, config)
    if floor > 250:
        raise ValueError("LoG survey cap reached")
    rows = log._rows(peaks, dict(x=0, y=0, z=0), 250)
    dump(target / "log.json", rows)
    coords = np.asarray([[r["z_index"], r["y_px"], r["x_px"]] for r in rows]).reshape(-1, 3)
    return {"settings": config, "response_cutoff": 250, **compare_footprints(coords, source, mask)}


def compare(spec, archive, image, ref):
    start = perf_counter()
    raw = image.copy()
    heat, flow = detector._fields(spec, archive, image, None)
    rows = detector._decode(spec, image, heat, flow)
    seconds = perf_counter() - start
    # Analytic phase for stride 2 and center padding at axes 2 or 3 mod 4.
    shift = [int(n % 4 >= 2) for n in image.shape]
    with np.load(ref, allow_pickle=False) as arrays:
        coords = arrays["points"] + shift
        order = sorted(range(len(coords)), key=lambda i: (-arrays["score"][i], *coords[i]))
        errors = {}
        for name, actual, expected in (
            ("heatmap", heat, arrays["heatmap"]),
            ("flow", flow, arrays["flow"]),
            ("points", positions(rows), coords[order]),
            ("scores", np.asarray([r["probability"] for r in rows]), arrays["score"][order]),
        ):
            np.testing.assert_allclose(actual, expected, rtol=0, atol=2e-5)
            errors[name] = float(np.max(np.abs(actual - expected), initial=0))
    np.testing.assert_array_equal(image, raw)
    return rows, {
        "count": len(rows),
        "shift_zyx": shift,
        "max_abs_error": errors,
        "seconds": seconds,
        "grid": detector.grid(image.shape),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archives", type=Path)
    parser.add_argument("public", type=Path)
    parser.add_argument("reference", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.mkdir(mode=0o700)
    manifest = args.reference / "reference.json"
    identity = json.loads(manifest.read_text())
    if identity["spotiflow"] != "0.6.5":
        raise ValueError("Unrecognized reference")

    def reference(name):
        return checked(args.reference / name, identity["sha256"][name])

    report = {"reference_sha256": sha(manifest), "models": {}, "baseline": {}}
    images = dict(fields(args.public))
    images["publisher"] = np.load(reference("publisher.npy"), allow_pickle=False)
    samples = {}
    for key, image in images.items():
        np.testing.assert_array_equal(image, np.load(reference(key + ".npy"), allow_pickle=False))
        if key in PUBLIC:
            samples[key] = prepare_grid(key, args.public, image, args.output / key)
            report["baseline"][key] = baseline(key, image, *samples[key], args.output / key)
    for model_id, spec in detector.MODELS.items():
        if identity["archives"][spec.artifact_id] != [spec.sha256, spec.threshold]:
            raise ValueError("Unexpected reference identity")
        archive = checked(args.archives / f"{spec.artifact_id}.zip", spec.sha256).read_bytes()
        results = {"sha256": spec.sha256, "best_sha256": spec.best_sha256}
        for key, image in images.items():
            rows, stats = compare(spec, archive, image, reference(f"{spec.artifact_id}-{key}.npz"))
            if key in samples:
                source, mask = samples[key]
                depth, height, width = image.shape
                origin = source["start_zyx"]
                selection = dict(
                    z=0,
                    z_stop=depth,
                    y=origin[1],
                    x=origin[2],
                    level=0,
                    t=0,
                    c=0,
                    width=width,
                    height=height,
                )
                geometry = Geometry.diagonal(source["spacing_zyx_um"], "um").cropped(origin)
                stats["registration"] = detector.registration(model_id, selection, geometry)
                repeat = detector.predict(model_id, archive, image)
                if repeat != rows:
                    raise ValueError("Repeat prediction differs")
                mapped = detector.registered_rows(rows, image, selection, geometry)
                for row, point in zip(mapped, positions(rows), strict=True):
                    world = ((point + origin) * source["spacing_zyx_um"])[::-1]
                    np.testing.assert_allclose(row["world_xyz"], world, atol=1e-12, rtol=0)
                    if image[tuple(np.floor(point + 0.5).astype(int))] != row["raw"]:
                        raise ValueError("Raw voxel mismatch")
                stats["comparison"] = compare_footprints(positions(rows), source, mask)
                path = args.output / key / f"{model_id}.json"
                dump(path, rows)
                stats["local_rows_sha256"] = sha(path)
            elif key in ("aligned", "shifted"):
                truth = np.array([[6.25, 16.75, 23.25], [9.5, 42.75, 66.5]])
                predicted = positions(rows)
                for name, coords in (
                    ("registered", predicted),
                    ("upstream", predicted - stats["shift_zyx"]),
                ):
                    stats[name + "_error_voxels"] = cdist(coords, truth).min(axis=0).tolist()
            elif key in ("zero", "flat", "noise") and rows:
                raise ValueError("Unexpected blank detections")
            print(model_id, key, stats["count"], stats["max_abs_error"], flush=True)
            results[key] = stats
        report["models"][model_id] = results
        del archive
    _, report["runtime"] = _import_and_verify_runtime()
    dump(args.output / "report.json", report)


if __name__ == "__main__":
    main()
