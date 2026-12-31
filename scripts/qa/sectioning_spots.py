"""Offline, paired native LoG comparison on pinned public ZYX fields.

No downloads, model execution or study writes. See docs/design/SECTIONING_SPOTS.md.
"""

import argparse
import csv
import hashlib
import io
import json
import math
import platform
import xml.etree.ElementTree as ET
from collections import Counter
from itertools import combinations
from pathlib import Path

import numpy as np
import scipy
import tifffile
from loci_engine import ENGINE_VERSION, quantitative, spotiflow3d
from loci_engine import research_quantification as quant
from loci_engine import research_spot_comparison as comparison
from loci_engine import research_stack_spots as log
from loci_engine.json_export import publish_bytes, validated_field_destination
from scipy import ndimage as ndi

if __package__:
    from .spotiflow3d_compare import SOURCES
    from .spotiflow3d_reference import PUBLIC
else:
    from spotiflow3d_compare import SOURCES
    from spotiflow3d_reference import PUBLIC


PRIMARY = 250
CUTOFFS = (PRIMARY // 2, PRIMARY, PRIMARY * 2)
RADIUS_UM = 0.25
BACKGROUND_FACTOR = 5
SIGMA_UM = {"mdn1": 0.17, "sut509": 0.12, "a488": 0.20}
INDEX = ("z_index", "y_px", "x_px")
MAX_VOXELS = 1_000_000

# Hashes of the contiguous little-endian uint16 crops, including the two
# previously used for the saved Spotiflow rows. A488 uses the central 192².
RAW_SHA256 = {
    "mdn1": "ba60eeec0e3b36f11054b82ce0620aee425cdc83ebd66c270b043ffc288b432d",
    "sut509": "4ea56054a54eaf19a42fc3d6765d01724cd594030bd0a1e10bc65c64e5e69fae",
    "a488": "0ecadb9ffcd78de2d29902c36cc1c0f21bb531d8cd8e62d1caae26feb980bb4d",
}
PROFILE_REPORT = "4827ace2e6dc35f806b85fd949ebd5af84b20a24cf7d8c0437a444d171fcd253"
A488_REVISION = "07a2dcdfb2f8aaf5fb6bfb9f3ef7fe97abd160ca"
A488_RAW = "A488_raw_1024x1024x21.tif"
A488_PROCESSED = "A488_darksec_1024x1024x21.tif"
A488_CROP_SHA256 = "0c64cd3e94571604450f5a856e02715482e01cdba87170158c58f5ff63a2efcd"
A488_FILES = {
    A488_RAW: "6fdbdf09688f050f5c2f694f423c04d11d466bacbeee7c3963593817b51d9235",
    A488_PROCESSED: "b542f4c08997ffdfde9c8baaccee7127c9640d2441f2590023a4237a536e3eff",
    "A488_calibration.json": "1ccb7ae567cf701080892489dd06de7409253e7334a5e5edcfc4c04a1828d9f3",
}


def verified(path, digest):
    """Only decode the exact pinned bytes, with a bound even before hashing."""
    if path.is_symlink() or not path.is_file():
        raise ValueError(f"Expected a regular fixture file: {path.name}")
    limit = 34_000_000 if path.suffix == ".tif" else 1_000_000
    with path.open("rb") as stream:
        data = stream.read(limit + 1)
    if len(data) > limit or hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(f"Incorrect fixture identity: {path.name}")
    return data


def voxel_hash(values):
    data = np.ascontiguousarray(values, dtype=values.dtype.newbyteorder("<"))
    return hashlib.sha256(memoryview(data).cast("B")).hexdigest()


def check_calibration(metadata, shape, spacing, *, ome):
    if ome:
        pixels = ET.fromstring(metadata).find("./{*}Image/{*}Pixels")
        if pixels is None or any(pixels.get(f"PhysicalSize{a}Unit") != "µm" for a in "ZYX"):
            raise ValueError("Expected explicit OME calibration in µm")
        fields = pixels.attrib
    else:
        fields = dict(csv.reader(io.StringIO(metadata.decode())))
    if (
        int(fields["SizeT"]) != 1
        or tuple(int(fields[f"Size{a}"]) for a in "ZYX") != shape
        or tuple(float(fields[f"PhysicalSize{a}"]) for a in "ZYX") != spacing
    ):
        raise ValueError("Public source dimensions or physical spacing changed")


def crop(data, slices, shape, ome_spacing=None):
    dimensions = [len(range(n)[s]) for n, s in zip(shape, slices, strict=True)]
    if math.prod(dimensions) > MAX_VOXELS:
        raise ValueError("Crop exceeds comparison budget")
    with tifffile.TiffFile(io.BytesIO(data)) as tif:
        series = tif.series[0]
        if (
            len(tif.series) != 1
            or series.axes != "ZYX"
            or series.shape != shape
            or series.dtype != np.uint16
            or len(tif.pages) != shape[0]
            or slices[0] != slice(None)
            or any(s.step not in (None, 1) for s in slices)
        ):
            raise ValueError("Expected one native uint16 ZYX series")
        if ome_spacing:
            check_calibration(tif.ome_metadata, shape, ome_spacing, ome=True)
        # Keep every Z plane, but never materialize the full source stack.
        result = np.stack([p.asarray(maxworkers=1)[slices[1:]].copy() for p in tif.pages])
    result.flags.writeable = False
    return result


def manual_rows(table, mask, raw, origin):
    """Preserve original table IDs and fractional centers in the source frame."""
    rows = []
    for item in csv.DictReader(io.StringIO(table.decode())):
        point = np.array([float(item[a]) for a in "zyx"])
        if int(item["frame_i"]) != 0 or not np.isfinite(point).all():
            raise ValueError("Invalid manual time or coordinate")
        local = point - origin
        if np.any(local < 0) or np.any(local >= raw.shape):
            continue
        nearest = np.floor(point + 0.5).astype(int)
        index = nearest - origin
        cell = int(item["Cell_ID"])
        if np.any(index >= raw.shape) or mask[tuple(nearest[1:])] != cell:
            raise ValueError("Manual coordinate or footprint mismatch")
        rows.append(
            {
                "label": int(item["id"]),
                "cell_id": cell,
                **dict(zip("zyx", point.tolist(), strict=True)),
                **dict(zip(INDEX, nearest.tolist(), strict=True)),
                "raw": int(raw[tuple(index)]),
            }
        )
    if len({p["label"] for p in rows}) != len(rows):
        raise ValueError("Repeated manual ID")
    return rows


def yeast(key, folder, profiles=None):
    spacing, prefix, files = SOURCES[key]
    name, digest, slices = PUBLIC[key]
    hashes = {name: digest, **{prefix + k: v for k, v in files.items()}}
    metadata = prefix + ("metadataXML.txt" if key == "sut509" else "metadata.csv")
    labels = prefix + "segm.npz"
    (table,) = (n for n in hashes if n.endswith("_gt_manual.csv"))
    shape = (25 if key == "mdn1" else 15, 700, 700)
    check_calibration(
        verified(folder / metadata, hashes[metadata]), shape, spacing, ome=key == "sut509"
    )
    raw = crop(verified(folder / name, digest), slices, shape)
    origin = (0, slices[1].start, slices[2].start)
    with np.load(io.BytesIO(verified(folder / labels, hashes[labels])), allow_pickle=False) as npz:
        manual = manual_rows(verified(folder / table, hashes[table]), npz["arr_0"], raw, origin)
    source = {
        "credit": "Padovani et al., SpotMAX, 10.6019/S-BIAD3750, CC0-1.0",
        "directory": f"SpotMAX_gt_dataset/Yeast_smFISH/{key.upper()}_gene/Position_1/Images/",
        "original": name,
        "manual_table": table,
        "sha256": hashes,
    }
    return evaluate(key, raw, origin, spacing, source, manual=manual, profiles=profiles)


def a488(folder):
    spacing = (0.399525, 0.1035540798611111, 0.1035540798611111)
    slices = (slice(None), slice(416, 608), slice(416, 608))

    def read(name):
        return crop(verified(folder / name, A488_FILES[name]), slices, (21, 1024, 1024), spacing)

    calibration = "A488_calibration.json"
    source = {
        "credit": "Hiroaki Ohishi, darksec, 10.5281/zenodo.22782788, CC BY 4.0",
        "directory": f"https://github.com/hirohishi/darksec/tree/{A488_REVISION}/data",
        "original": A488_RAW,
        "manual_table": None,
        "published_input": A488_PROCESSED,
        "calibration": json.loads(verified(folder / calibration, A488_FILES[calibration])),
        "sha256": A488_FILES,
    }
    return evaluate(
        "a488", read(A488_RAW), (0, 416, 416), spacing, source, published=read(A488_PROCESSED)
    )


def residual(raw, sigma_voxels):
    """Linear XY high-pass only. Never clip, rescale, or mix adjacent Z planes."""
    widths = tuple(BACKGROUND_FACTOR * s for s in sigma_voxels[1:])
    low = ndi.gaussian_filter(
        raw, widths, axes=(1, 2), output=np.float64, mode="reflect", truncate=4
    )
    return raw - low


def detect(signal, raw, geometry, selection, settings):
    cutoff = min(CUTOFFS)
    if signal is raw:
        floor, peaks = log._survey(raw, geometry, settings)
        if floor > cutoff:
            raise ValueError("LoG survey cap intersects the requested cutoffs")
    else:
        # The stack survey normally uses a single array for both roles.
        # Change only the response input. Gate and measure on the acquisition.
        if signal.shape != raw.shape:
            raise ValueError("Detection input is on a different grid")
        scales = quant._sigma_voxels(geometry, settings["sigma"])
        candidates = quant._plateau_candidates(
            log._response(signal, scales),
            raw,
            response_threshold=cutoff,
            raw_threshold=settings["raw_threshold"],
        )
        if len(candidates) > log.MAX_POINTS:
            raise ValueError("Too many candidates for the requested cutoffs")
        peaks = quant._physical_nms(
            candidates,
            geometry,
            raw.shape,
            minimum_distance=settings["minimum_distance"],
            aperture_radius=settings["aperture_radius"],
            exclude_border=settings["exclude_border"],
            grid_distances=True,
        )
    return log._rows(peaks, selection, cutoff)


def check_readings(rows, raw, origin):
    for row in rows:
        index = np.array([row[k] for k in INDEX]) - origin
        if np.any(index < 0) or np.any(index >= raw.shape) or raw[tuple(index)] != row["raw"]:
            raise ValueError("Original raw voxel mismatch")
        row["at_uint16_max"] = row["raw"] == 65535


def compare(a, b, spacing, radius=RADIUS_UM, *, details=False):
    rows = comparison._pairs(a, b, spacing, radius)
    counts = Counter()
    for row in rows:
        state = row["state"]
        if state == "crowded":
            state += "_a" if row["a"] is not None else "_b"
        counts[state] += 1
        # Engine pairing returns one-based positions, not source-table IDs.
        for side, table in (("a", a), ("b", b)):
            if row[side] is not None:
                row[side] = table[row[side] - 1]["label"]
    return {
        "a_count": len(a),
        "b_count": len(b),
        "radius_um": radius,
        **{k: counts[k] for k in ("same", "near", "only_a", "only_b", "crowded_a", "crowded_b")},
        **({"rows": rows} if details else {}),
    }


def saved_profiles(result, folder, key, raw, origin, geometry):
    """Read only the pinned historical predictions. Never load a model."""
    receipt = json.loads(verified(folder / "report.json", PROFILE_REPORT))
    result["profiles"] = {
        "report_sha256": PROFILE_REPORT,
        "historical_runtime": receipt["runtime"],
    }
    selection = result["selection"]
    for model_id, model in spotiflow3d.MODELS.items():
        record = receipt["models"][model_id]
        field = record[key]
        registration = spotiflow3d.registration(model_id, selection, geometry)
        if record["sha256"] != model.sha256 or field["registration"] != registration:
            raise ValueError("Historical profile or grid changed")
        digest = field["local_rows_sha256"]
        points = json.loads(verified(folder / key / f"{model_id}.json", digest))
        rows = spotiflow3d.registered_rows(points, raw, selection, geometry)
        check_readings(rows, raw, origin)
        result["points"][model_id] = rows
        result["profiles"][model_id] = {
            "version": model.version,
            "rows_sha256": digest,
            "archive_sha256": model.sha256,
            "registration": registration,
            "manual_vs_profile": compare(
                result["points"]["manual"], rows, geometry.spacing, details=True
            ),
        }


def input_summary(signal, rows, origin, spacing, scales, sigma):
    primary = [p for p in rows if p["response"] > PRIMARY]
    by_z = Counter(p["z_index"] for p in primary)
    # With minimum distance zero, the native border rule just removes
    # centers. It does not alter the response or promote suppressed peaks.
    interior = sum(
        quant._inside_physical_border(
            [p[k] - offset for k, offset in zip(INDEX, origin, strict=True)],
            signal.shape,
            spacing,
            sigma,
        )
        for p in primary
    )
    medians = np.median(signal, axis=(1, 2), keepdims=True)
    return {
        "sha256": voxel_hash(signal),
        "dtype": signal.dtype.name,
        "min": signal.min().item(),
        "max": signal.max().item(),
        "negative": int(np.count_nonzero(signal < 0)),
        "zero": int(np.count_nonzero(signal == 0)),
        "at_uint16_max": int(np.count_nonzero(signal == 65535))
        if signal.dtype == np.uint16
        else None,
        "primary_by_z": [by_z[origin[0] + i] for i in range(signal.shape[0])],
        "primary_exclude_border_count": interior,
        "median_by_z": medians.ravel().tolist(),
        "log_of_plane_medians": log._response(medians, scales).ravel().tolist(),
    }


def evaluate(key, raw, origin, spacing, source, *, manual=None, published=None, profiles=None):
    if raw.dtype != np.uint16 or raw.size > MAX_VOXELS or voxel_hash(raw) != RAW_SHA256[key]:
        raise ValueError("Native voxel identity changed")
    z, y, x = origin
    depth, height, width = raw.shape
    selection = dict(level=0, t=0, c=0, z=z, z_stop=z + depth, y=y, x=x, height=height, width=width)
    geometry = quantitative.Geometry.diagonal(spacing, "um").cropped(origin)
    sigma = SIGMA_UM[key]
    scales = quant._sigma_voxels(geometry, sigma)
    settings = dict(
        sigma=sigma,
        minimum_distance=0,
        raw_threshold=0,
        exclude_border=False,
        aperture_radius=sigma,
    )
    result = {
        "source": source,
        "selection": selection,
        "geometry": geometry.to_dict(),
        "spacing_zyx_um": spacing,
        "shape_zyx": raw.shape,
        "resampled": False,
        "settings": settings,
        "sigma_voxels_zyx": scales,
        "background_sigma_xy_um": sigma * BACKGROUND_FACTOR,
        "sensor_saturation_level": None,
        "inputs": {},
        "points": {},
        "comparisons": {},
    }
    tables = result["points"]
    signals = {"raw": raw, "linear": residual(raw, scales)}
    if published is not None:
        if (
            published.shape != raw.shape
            or published.dtype != np.uint16
            or voxel_hash(published) != A488_CROP_SHA256
        ):
            raise ValueError("Published A488 crop changed")
        signals["published"] = published
    for name, signal in signals.items():
        rows = detect(signal, raw, geometry, selection, settings)
        check_readings(rows, raw, origin)
        tables[name] = rows
        result["inputs"][name] = input_summary(signal, rows, origin, spacing, scales, sigma)
    if manual is not None:
        check_readings(manual, raw, origin)
        tables["manual"] = manual
        if profiles:
            saved_profiles(result, profiles, key, raw, origin, geometry)
    for cutoff in CUTOFFS:
        keep = {k: [p for p in tables[k] if p["response"] > cutoff] for k in signals}
        if manual is not None:
            keep = {"manual": manual, **keep}
        pairs = {}
        for a, b in combinations(keep, 2):
            pair = f"{a}_vs_{b}"
            pairs[pair] = compare(keep[a], keep[b], spacing, details=cutoff == PRIMARY)
            if a == "manual" and cutoff == PRIMARY:
                pairs[pair + "_wider"] = compare(keep[a], keep[b], spacing, 0.5)
        result["comparisons"][str(cutoff)] = pairs
    if voxel_hash(raw) != RAW_SHA256[key]:
        raise ValueError("Original voxels changed during comparison")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("public", type=Path, help="Original Position_1 yeast files")
    parser.add_argument("output", type=Path, help="New JSON file in an existing directory")
    parser.add_argument("--a488", type=Path, help="Ohishi's raw, processed and calibration files")
    parser.add_argument("--profiles", type=Path, help="Pinned Spotiflow 3D acceptance directory")
    args = parser.parse_args()
    target = validated_field_destination(str(args.output.absolute()))
    report = {
        "schema": "loci.qa.sectioning-spots/v1",
        "runtime": {
            "python": platform.python_version(),
            "numpy": np.__version__,
            "scipy": scipy.__version__,
            "tifffile": tifffile.__version__,
            "engine": ENGINE_VERSION,
        },
        "code_sha256": {
            Path(path).name: hashlib.sha256(Path(path).read_bytes()).hexdigest()
            for path in (
                __file__,
                Path(__file__).with_name("spotiflow3d_compare.py"),
                Path(__file__).with_name("spotiflow3d_reference.py"),
                log.__file__,
                quant.__file__,
                comparison.__file__,
                quantitative.__file__,
                spotiflow3d.__file__,
            )
        },
        "method": log.METHOD,
        "linear": "raw minus float64 XY Gaussian per plane, reflect, truncate 4, no clipping",
        "measurements": "Original uint16. Storage ceiling alone cannot certify sensor saturation.",
        "primary_cutoff": PRIMARY,
        "retained_above": min(CUTOFFS),
        "pairing": comparison.RULE.replace("source voxel centers", "source centers"),
        "manual_labels": "Original CSV id. Fractional centers for distance, nearest voxel for raw.",
        "fields": {k: yeast(k, args.public, args.profiles) for k in ("mdn1", "sut509")},
    }
    if args.a488:
        report["fields"]["a488"] = a488(args.a488)
    data = (json.dumps(report, indent=2, allow_nan=False) + "\n").encode()
    print(publish_bytes(target, data))


if __name__ == "__main__":
    main()
