"""Prepare exact fixtures and independently verify the packaged 3D workspace.

Preparation never starts Loci, creates a result, downloads data or grants an
agent access. The separate Playwright journey is lead-run. Public biological
inputs remain technical annotation/display evidence, not biological validation.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sqlite3
from pathlib import Path
from xml.etree import ElementTree

import numpy as np
import tifffile

REPO = Path(__file__).resolve().parents[1]
PUBLIC = REPO / ".loci/evidence/2026-10-30/research-program/public-data"
KIDNEY = REPO / ".loci/archive/qualification/2026-09-08/image-first/public-fixtures"
PINS = {
    "c5image.tif": "7aadf9c004aa4c89573bfe1d9d4e5d3d5bd0f8f50c5ddffc3ed4c22b1c0a1cff",
    "c5labels_new_label.tif": "61c2fd06391622264e48bb8c1cc796ccce88e7929d17e1b5fb98a44c9e003e18",
    "Kidney fluorescence.ome.tiff": (
        "83f9df040b58d0d4ee175730e3087216bb313cb4d450c59ac5d612525c6c9564"
    ),
}


def sha(path):
    digest = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for block in iter(lambda: stream.read(1024**2), b""):
            digest.update(block)
    return digest.hexdigest()


def require(condition, message):
    if not condition:
        raise AssertionError(message)


def write(path, value):
    Path(path).write_text(json.dumps(value, indent=2, sort_keys=True, allow_nan=False) + "\n")


def numerical_hash(labels):
    metadata = json.dumps(
        {"dtype": "<u4", "shape": list(labels.shape)}, sort_keys=True, separators=(",", ":")
    )
    return hashlib.sha256(
        b"loci-label-array-v1\0"
        + metadata.encode()
        + b"\0"
        + labels.astype("<u4").tobytes(order="C")
    ).hexdigest()


def synthetic_arrays():
    t, c, z, y, x = np.indices((2, 2, 16, 48, 64))
    raw = (10000 * t + 4000 * c + 200 * z + 3 * y + x).astype(np.uint16)
    labels = np.zeros((12, 48, 64), np.uint32)
    labels[0:4, 3:9, 6:12] = 17
    labels[-1, -2, -3] = 17  # disconnected ID remains one volumetric object
    labels[4:8, 17:23, 23:29] = 65536
    labels[3:10, 30:39, 42:51] = 2**32 - 1
    return raw, labels


def synthetic_large_arrays():
    # 34 * 512 * 512 * 4 = 35,651,584 bytes (34.0 MiB > 32 MiB full-grid display cap).
    raw = np.zeros((2, 2, 38, 512, 512), np.uint16)
    y = (np.arange(512, dtype=np.uint16) // 16)[:, None]
    x = (np.arange(512, dtype=np.uint16) // 16)[None, :]
    for t in range(2):
        for c in range(2):
            for z in range(38):
                raw[t, c, z] = 10000 * t + 4000 * c + 100 * z + 3 * y + x
    labels = np.zeros((34, 512, 512), np.uint32)
    labels[2:6, 40:46, 50:56] = 17
    labels[33, 500, 500] = 17  # disconnected voxel far outside detail crop & regions
    labels[4:8, 60:66, 70:76] = 65536  # fully enclosed in both box and sphere
    # Exact box boundary (start inclusive, stop-1 inclusive, stop exclusive) and
    # exact sphere boundary around local [72, 62, 6] at radius 25.0 um (dx=+50 inside, +51 outside).
    labels[2, 38, 48] = 70001
    labels[9, 69, 79] = 70001
    labels[2, 38, 80] = 70001
    labels[6, 62, 122] = 70001
    labels[6, 62, 123] = 70001
    labels[12:15, 220:226, 240:246] = 2**32 - 1  # outside both box and sphere
    return raw, labels


def box_reference(labels, selection, case):
    # Independent coordinate predicate per raw ID; never invoke the region operation.
    offset = np.array([selection[k] for k in "xyz"])
    start = offset.copy()
    stop = start + labels.shape[::-1]
    if case == "synthetic":
        start += [4, 2, 0]
        stop = offset + [32, 24, 10]
    elif case == "synthetic-large":
        start += [48, 38, 2]
        stop = offset + [80, 70, 10]
    else:
        stop[0] = start[0] + (22 if case == "kidney" else labels.shape[-1] // 2)
    rows = []
    for value in np.unique(labels):
        if value:
            xyz = np.argwhere(labels == value)[:, ::-1] + offset
            inside = int(np.all((start <= xyz) & (xyz < stop), axis=1).sum())
            rows.append([int(value), inside, len(xyz)])
    return {"start_xyz": start.tolist(), "stop_xyz": stop.tolist(), "rows": rows}


def sphere_reference(labels, selection, affine, unit, case):
    if unit == "pixel":
        return None
    # Direct physical world-coordinate Euclidean distance per object, independent of
    # the worker's flat-block affine displacements and sparse histogram.
    if case == "synthetic":
        local_center, radius = ([22, 16, 4], 20.5)
    elif case == "synthetic-large":
        local_center, radius = ([72, 62, 6], 25.0)
    else:
        local_center, radius = ([12, 10, 2], 1.245)
    center = (affine @ [*local_center, 1])[:3]
    rows = []
    for label in np.unique(labels):
        if label:
            xyz = np.argwhere(labels == label)[:, ::-1]
            world = xyz @ affine[:3, :3].T + affine[:3, 3]
            inside = int(np.count_nonzero(np.linalg.norm(world - center, axis=1) <= radius))
            rows.append([int(label), inside, len(xyz)])
    return {
        "center_source_xyz": (
            np.array(local_center) + [selection[k] for k in "xyz"]
        ).tolist(),
        "radius": radius,
        "unit": unit,
        "rows": rows,
    }


def expected_rows(labels, raw, affine, unit):
    rows = []
    for label in np.unique(labels):
        if label == 0:
            continue
        mask = labels == label
        coordinates = np.argwhere(mask)
        center = coordinates.mean(axis=0)
        values = raw[mask].astype(np.float64)
        rows.append(
            {
                "label": int(label),
                "voxel_count": len(coordinates),
                "measure": len(coordinates) * abs(float(np.linalg.det(affine[:3, :3]))),
                "measure_kind": "volume",
                "measure_unit": unit + "^3",
                "index_axes": "ZYX",
                "centroid_index": center.tolist(),
                "centroid_world_xyz": (affine @ [*center[::-1], 1])[:3].tolist(),
                "bbox_start": coordinates.min(axis=0).tolist(),
                "bbox_stop_exclusive": (coordinates.max(axis=0) + 1).tolist(),
                "intensity": {
                    "sum": float(values.sum()),
                    "mean": float(values.mean()),
                    "min": float(values.min()),
                    "max": float(values.max()),
                    "std_population": float(values.std(ddof=0)),
                },
            }
        )
    return rows


def pinned(path):
    path = Path(path).resolve(strict=True)
    require(sha(path) == PINS[path.name], "Public fixture fingerprint changed: " + path.name)
    return {"path": str(path), "sha256": PINS[path.name]}


def public_arrays(case, public=PUBLIC, kidney=KIDNEY):
    """Read only existing pinned public inputs and retained rights evidence."""
    if case == "cellseg3d":
        rights_path = public / "source-rights-and-gaps.json"
        rights = json.loads(rights_path.read_text())["cellseg3d"]
        require(rights["api_license"]["id"] == "cc-by-4.0", "CellSeg3D rights evidence changed")
        require("MIT" in rights["paper_license_statement"], "Retain the published licence conflict")
        originals = [
            pinned(public / "cellseg3d/extracted/DATASET_WITH_GT" / "c5image.tif"),
            pinned(
                public / "cellseg3d/extracted/DATASET_WITH_GT/labels" / "c5labels_new_label.tif"
            ),
        ]
        arrays = [tifffile.imread(item["path"]) for item in originals]
        require(all(a.shape == (249, 86, 94) for a in arrays), "CellSeg3D shape drift")
        require(
            arrays[0].dtype == np.uint16 and arrays[1].dtype == np.int64, "CellSeg3D dtype drift"
        )
        require(
            arrays[1].min() >= 0 and arrays[1].max() <= 2**32 - 1,
            "Labels cannot be converted exactly",
        )
        provenance = {
            "originals": originals,
            "rights_evidence": {"path": str(rights_path), "sha256": sha(rights_path)},
            "rights": rights,
            "transformation": (
                "Stored QYX explicitly declared ZYX from publisher volumetric description; "
                "no transpose/resample; int64 IDs exactly converted to uint32"
            ),
            "physical_calibration": None,
            "interpretation": (
                "Public supplied 3D annotations, not independent animal samples "
                "or validated biological truth"
            ),
        }
        return arrays[0][None, None], arrays[1].astype(np.uint32), (1, 1, 1), "pixel", provenance
    rights_path = kidney / "provenance.json"
    notices = json.loads(rights_path.read_text())
    notice = next(row for row in notices if row["file"] == "Kidney fluorescence.ome.tiff")
    require(
        notice["licence"] == "CC0-1.0" and notice["sha256"] == PINS[notice["file"]],
        "Kidney rights evidence changed",
    )
    original = pinned(kidney / "Kidney fluorescence.ome.tiff")
    with tifffile.TiffFile(original["path"]) as tif:
        pixels = ElementTree.fromstring(tif.ome_metadata).find(".//{*}Pixels")
        require(pixels is not None, "Kidney OME pixel metadata is missing")
        spacing = tuple(float(pixels.attrib["PhysicalSize" + axis]) for axis in "XYZ")
        require(
            spacing == (1.24, 1.24, 1.25)
            and all(pixels.attrib["PhysicalSize" + axis + "Unit"] == "µm" for axis in "XYZ"),
            "Pinned kidney XYZ calibration changed",
        )
        require(
            tif.series[0].axes == "CZYX" and tif.series[0].shape == (3, 16, 512, 512),
            "Kidney grid drift",
        )
        raw = np.stack(
            [
                np.stack([tif.pages[c * 16 + z].asarray()[208:304, 208:304] for z in range(4, 12)])
                for c in range(3)
            ]
        )[None]
    z, y, x = np.indices(raw.shape[-3:])
    # Inert engineering masks on real pixels, explicitly not biological reference labels.
    labels = np.zeros(z.shape, np.uint32)
    labels[(z >= 1) & (z < 4) & (y >= 10) & (y < 24) & (x >= 12) & (x < 29)] = 17
    labels[(z >= 3) & (z < 7) & (y >= 50) & (y < 67) & (x >= 55) & (x < 72)] = 2**32 - 1
    provenance = {
        "originals": [original],
        "rights_evidence": {"path": str(rights_path), "sha256": sha(rights_path)},
        "rights": notices,
        "transformation": (
            "Exact raw crop C0:3 Z4:12 Y208:304 X208:304 re-encoded TCZYX; "
            "local origin reset explicitly, original native offset retained here"
        ),
        "original_offset_xyz": [208, 208, 4],
        "physical_calibration": "Existing registered OME spacing preserved: XYZ1.24,1.24,1.25um",
        "label_basis": (
            "Authored geometric masks for engineering acceptance on public biological raw pixels; "
            "not cell annotations"
        ),
        "interpretation": (
            "Public kidney raw fluorescence with inert technical labels; "
            "no biological segmentation accuracy claim"
        ),
    }
    return raw, labels, spacing, "um", provenance


def prepare(
    output,
    case="synthetic",
    *,
    allow_test_output=False,
    evidence_root=None,
    public=PUBLIC,
    kidney=KIDNEY,
):
    requested = Path(output)
    require(not requested.is_symlink(), "Fixture output already names a symlink")
    output = requested.resolve()
    if not allow_test_output:
        root = Path(evidence_root or REPO / ".loci/evidence").resolve()
        require(
            output != root and output.is_relative_to(root),
            "Preparation must remain in ignored local evidence",
        )
    output.mkdir(parents=True, exist_ok=False)
    extra_manifest = {}
    if case == "synthetic":
        raw, labels = synthetic_arrays()
        selection = {
            "x": 0,
            "y": 0,
            "width": 64,
            "height": 48,
            "z": 2,
            "z_stop": 14,
            "t": 1,
            "c": 1,
            "level": 0,
        }
        spacing, unit = (0.5, 1.5, 2.5), "um"
        provenance = {
            "origin": "Authored asymmetric technical fixture",
            "biological_validation": False,
        }
    elif case == "synthetic-large":
        raw, labels = synthetic_large_arrays()
        selection = {
            "x": 0,
            "y": 0,
            "width": 512,
            "height": 512,
            "z": 2,
            "z_stop": 36,
            "t": 1,
            "c": 1,
            "level": 0,
        }
        spacing, unit = (0.5, 1.5, 2.5), "um"
        provenance = {
            "origin": "Authored >32 MiB asymmetric technical fixture (34 MiB uint32 labels)",
            "biological_validation": False,
        }
        extra_manifest["working_bytes"] = 2 * 1024**3
    else:
        raw, labels, spacing, unit, provenance = public_arrays(case, public, kidney)
        selection = {
            "x": 0,
            "y": 0,
            "width": labels.shape[2],
            "height": labels.shape[1],
            "z": 0,
            "z_stop": labels.shape[0],
            "t": 0,
            "c": 0,
            "level": 0,
        }
    source, label_file = output / "source.ome.tif", output / "labels.tif"
    metadata = {
        "axes": "TCZYX",
        "Channel": {"Name": ["QA channel " + str(i + 1) for i in range(raw.shape[1])]},
    }
    if unit != "pixel":
        metadata.update(
            {"PhysicalSize" + axis: value for axis, value in zip("XYZ", spacing, strict=True)}
        )
    tifffile.imwrite(
        source, raw, ome=True, photometric="minisblack", metadata=metadata, compression="deflate"
    )
    tifffile.imwrite(
        label_file,
        labels,
        photometric="minisblack",
        metadata={"axes": "ZYX"},
        compression="deflate",
    )
    selected = raw[selection["t"], selection["c"], selection["z"] : selection["z_stop"]]
    affine = np.diag([*spacing, 1.0])
    affine[2, 3] = selection["z"] * spacing[2]
    rows = expected_rows(labels, selected, affine, unit)
    # Prefer an object away from volume borders; ensure all three MPR probes are real label voxels.
    candidates = [
        r
        for r in rows
        if all(a > 0 for a in r["bbox_start"])
        and all(b < s for b, s in zip(r["bbox_stop_exclusive"], labels.shape, strict=True))
    ]
    target = max(candidates or rows, key=lambda r: r["voxel_count"])
    coords = np.argwhere(labels == target["label"])
    point = coords[np.argmin(np.linalg.norm(coords - np.array(target["centroid_index"]), axis=1))]
    np.save(output / "expected-labels.npy", labels, allow_pickle=False)
    np.save(output / "expected-image.npy", selected, allow_pickle=False)
    manifest = {
        "schema": "loci.volume-workspace-fixture/v1",
        "phase": "prepared-not-executed",
        "case": case,
        "output": str(output),
        "source": {"path": str(source), "sha256": sha(source)},
        "labels": {"path": str(label_file), "sha256": sha(label_file)},
        "selection": selection,
        "shape_zyx": list(labels.shape),
        "source_dimensions_xyz": [raw.shape[-1], raw.shape[-2], raw.shape[-3]],
        "affine": affine.tolist(),
        "unit": unit,
        "rows": rows,
        "target_label": target["label"],
        "sphere_reference": sphere_reference(labels, selection, affine, unit, case),
        "box_reference": box_reference(labels, selection, case),
        "probe_source_xyz": [int(point[2]), int(point[1]), int(point[0] + selection["z"])],
        "numerical_label_sha256": numerical_hash(labels),
        "data_sha256": hashlib.sha256(labels.astype("<u4").tobytes()).hexdigest(),
        "oracle_files": {
            name: sha(output / name) for name in ["expected-labels.npy", "expected-image.npy"]
        },
        "provenance": provenance,
        **extra_manifest,
        "limits": [
            "Engineering acceptance only; no biological validation or human scientific review",
            "Prepared files do not establish app, picker, packaged or actual-host acceptance",
        ],
    }
    write(output / "fixture.json", manifest)
    return manifest


def identity(manifest_path):
    manifest_path = Path(manifest_path)
    fixture = json.loads(manifest_path.read_text())
    require(fixture["schema"] == "loci.volume-workspace-fixture/v1", "Unsupported fixture")
    root = manifest_path.parent
    require(root == Path(fixture["output"]), "Fixture root changed")
    for key in ["source", "labels"]:
        require(Path(fixture[key]["path"]).parent == root, "Fixture path escaped its root")
        require(
            sha(fixture[key]["path"]) == fixture[key]["sha256"], "Fixture input changed: " + key
        )
    for name, digest in fixture["oracle_files"].items():
        require(
            name in {"expected-image.npy", "expected-labels.npy"} and sha(root / name) == digest,
            "Expected-array oracle changed",
        )
    labels = np.load(root / "expected-labels.npy", allow_pickle=False)
    require(
        numerical_hash(labels) == fixture["numerical_label_sha256"],
        "Numerical label identity changed",
    )
    if "sphere_reference" in fixture:
        require(
            fixture["sphere_reference"]
            == sphere_reference(
                labels,
                fixture["selection"],
                np.asarray(fixture["affine"]),
                fixture["unit"],
                fixture["case"],
            ),
            "Physical sphere reference differs from its retained labels and affine",
        )
    for item in fixture["provenance"].get("originals", []):
        require(sha(item["path"]) == item["sha256"], "Original public source changed")
    notice = fixture["provenance"].get("rights_evidence")
    if notice:
        require(sha(notice["path"]) == notice["sha256"], "Public rights evidence changed")
    return fixture


def compare_rows(actual, expected):
    require(
        [row["label"] for row in actual] == [row["label"] for row in expected],
        "Measured object IDs changed",
    )
    for row, oracle in zip(actual, expected, strict=True):
        for key in [
            "measure_kind",
            "measure_unit",
            "index_axes",
            "voxel_count",
            "bbox_start",
            "bbox_stop_exclusive",
        ]:
            require(row[key] == oracle[key], "Measured " + key + " differs")
        for key in ["measure", "centroid_index", "centroid_world_xyz"]:
            np.testing.assert_allclose(row[key], oracle[key], rtol=1e-12, atol=1e-9)
        channels = list(row["intensity"].values())
        require(len(channels) == 1, "Exactly one imported raw measurement channel required")
        for key, value in oracle["intensity"].items():
            np.testing.assert_allclose(channels[0][key], value, rtol=1e-12, atol=1e-9)


def verify(manifest_path, study, parent_id, child_id=None):
    """Verify NPY bytes and numerical rows directly; imports no engine measurement code."""
    fixture = identity(manifest_path)
    root = Path(manifest_path).parent
    expected_labels = np.load(root / "expected-labels.npy", allow_pickle=False)
    expected_image = np.load(root / "expected-image.npy", allow_pickle=False)
    with sqlite3.connect(Path(study) / "study.sqlite3") as connection:
        parent = json.loads(
            connection.execute("SELECT record FROM results WHERE id=?", (parent_id,)).fetchone()[0]
        )
        records = [(parent, expected_labels)]
        if child_id:
            child = json.loads(
                connection.execute("SELECT record FROM results WHERE id=?", (child_id,)).fetchone()[
                    0
                ]
            )
            require(child["parent_id"] == parent_id, "Correction parent identity changed")
            corrected = expected_labels.copy()
            corrected[corrected == fixture["target_label"]] = 0
            records.append((child, corrected))
    for record, expected in records:
        unhashed = {k: v for k, v in record.items() if k != "revision_hash"}
        digest = hashlib.sha256(
            json.dumps(unhashed, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
        ).hexdigest()
        require(digest == record["revision_hash"], "Result revision integrity changed")
        for name, oracle in [("image", expected_image), ("labels", expected)]:
            descriptor = record["arrays"][name]
            file = Path(study) / "artifacts" / (descriptor["sha256"] + ".npy")
            require(sha(file) == descriptor["sha256"], "Retained artifact hash changed")
            actual = np.load(file, allow_pickle=False)
            require(actual.dtype == oracle.dtype, "Retained dtype changed")
            np.testing.assert_array_equal(actual, oracle)
        require(
            record["source_sha256"] == fixture["source"]["sha256"],
            "Result source fingerprint changed",
        )
        require(
            record["provenance"]["selection"] == fixture["selection"],
            "Result source selection changed",
        )
        np.testing.assert_allclose(
            record["provenance"]["geometry"]["affine"], fixture["affine"], rtol=0, atol=1e-12
        )
        compare_rows(
            record["provenance"]["measurements"],
            expected_rows(expected, expected_image, np.array(fixture["affine"]), fixture["unit"]),
        )
        require(
            record["provenance"]["external_labels"]["alignment"] == "same-native-zyx-grid",
            "Volume alignment provenance changed",
        )
        external = record["provenance"]["external_labels"]
        require(external["profile"] == "scalar-native-zyx/v1", "Import profile changed")
        require(
            external["file_sha256"] == fixture["labels"]["sha256"], "Imported file identity changed"
        )
        require(
            external["labels_sha256"] == fixture["data_sha256"], "Imported input values changed"
        )
    return {
        "schema": "loci.volume-workspace-array-oracle/v1",
        "status": "passed",
        "parent_id": parent_id,
        "child_id": child_id,
        "exact_arrays": True,
        "raw_measurements": True,
        "parent_unchanged": True,
        "scientific_validation": False,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    prep = commands.add_parser("prepare")
    prep.add_argument("--output", type=Path, required=True)
    prep.add_argument(
        "--evidence-root", type=Path, help="Explicit local evidence directory"
    )
    prep.add_argument(
        "--public-fixtures", type=Path, default=PUBLIC, help="CellSeg3D fixture root"
    )
    prep.add_argument(
        "--kidney-fixtures", type=Path, default=KIDNEY, help="CC0 kidney fixture root"
    )
    prep.add_argument(
        "--case",
        choices=["synthetic", "synthetic-large", "cellseg3d", "kidney"],
        default="synthetic",
    )
    check = commands.add_parser("verify")
    check.add_argument("--fixture", type=Path, required=True)
    check.add_argument("--study", type=Path, required=True)
    check.add_argument("--parent", required=True)
    check.add_argument("--child")
    args = parser.parse_args(argv)
    result = (
        prepare(
            args.output,
            args.case,
            evidence_root=args.evidence_root,
            public=args.public_fixtures,
            kidney=args.kidney_fixtures,
        )
        if args.command == "prepare"
        else verify(args.fixture, args.study, args.parent, args.child)
    )
    print(json.dumps(result, sort_keys=True, allow_nan=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
