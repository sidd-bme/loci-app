"""Independent native-grid checks for a user-drawn edit on PlantSeg N590.

Only the archived, pinned inputs of verify_plantseg_ovules are accepted.
The stroke was chosen by inspecting published annotations. It exercises editing,
not held-out accuracy. Do not use this result to select or fit a model.

Run from the repository root with PYTHONPATH=engine/src:. as
python -m scripts.qa.plantseg_brush --reference DIR --worker EXE --output NEW
then run the packaged GUI journey and repeat with --verify.
On Windows x64 use PYTHONPATH=engine/src;. and the packaged
resources/loci-engine/loci-engine.exe. Keep NEW outside the checkout and app.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import sys
from pathlib import Path

import numpy as np

from scripts.qa.compare_worker_profiles import rpc, worker
from scripts.qa.verify_plantseg_ovules import LABELS, PINS, RAW, WEIGHTS_SHA256, read_reference

CHILD = "8d62ab88ed87bef7abc1451dea520a0c6a07ff2a3560b3da80d19648a788fc32"


def pixels(a):
    return hashlib.sha256(a.astype("<u4", copy=False).tobytes()).hexdigest()


def revision_hash_for_labels(a):
    header = json.dumps({"dtype": "<u4", "shape": list(a.shape)}, separators=(",", ":")).encode()
    digest = hashlib.sha256(b"loci-label-array-v1\0" + header + b"\0")
    digest.update(a.astype("<u4", copy=False).tobytes())
    return digest.hexdigest()


def oracle(labels, manual):
    """Coordinates in nm avoid sharing floating-point operations with the worker."""
    z, y, x = np.indices(labels.shape, dtype=np.int64)
    distance2 = (235 * (z - 29)) ** 2 + 150**2 * ((y - 48) ** 2 + (x - x.clip(71, 84)) ** 2)
    changed = (labels == 11) & (distance2 <= 280**2)
    slices, counts = np.unique(z[changed], return_counts=True)
    assert slices.tolist() == [28, 29, 30] and counts.tolist() == [14, 13, 7]
    assert (manual[changed] == 2038).all()
    assert (manual[labels == 20] == 2038).sum() == 32747
    out = labels.copy()
    out[changed] = 20
    assert pixels(out) == CHILD
    return out


def verify_array(study, descriptor, expected):
    path = study / "artifacts" / (descriptor["sha256"] + ".npy")
    assert path.resolve() == path and path.is_file() and path.stat().st_size < 4 * 1024**2
    contents = path.read_bytes()
    assert hashlib.sha256(contents).hexdigest() == descriptor["sha256"]
    grid = np.load(io.BytesIO(contents), allow_pickle=False)
    assert grid.shape == expected.shape and grid.dtype == expected.dtype
    np.testing.assert_array_equal(grid, expected)


def counts_and_contacts(labels, observed):
    ids, sizes = np.unique(labels[labels > 0], return_counts=True)
    counts = dict(zip(ids.tolist(), sizes.tolist(), strict=True))
    assert len(counts) == 38 and observed["unit"] == "um"
    assert {row["label"]: row["voxels"] for row in observed["objects"]} == counts
    for row in observed["objects"]:
        v = counts[row["label"]] * 235 * 150**2 / 10**9
        np.testing.assert_allclose(row["volume"], v, rtol=1e-10)
        x, y, z = row["anchor_xyz"]
        assert labels[z, y, x] == row["label"]

    # Count each unlike shared face once, with axes in XYZ order.
    expected = {}
    for xyz in range(3):
        by_axis = np.moveaxis(labels, 2 - xyz, 0)
        a, b = by_axis[:-1], by_axis[1:]
        faces = (a != 0) & (b != 0) & (a != b)
        pairs = np.sort(np.column_stack((a[faces], b[faces])), axis=1)
        unique, totals = np.unique(pairs, return_counts=True, axis=0)
        for pair, count in zip(unique.tolist(), totals.tolist(), strict=True):
            expected.setdefault(tuple(pair), [0, 0, 0])[xyz] = count
    assert len(observed["contacts"]) == len(expected)
    for pair in observed["contacts"]:
        key = (pair["a"], pair["b"])
        counts = expected.pop(key)
        assert pair["faces_xyz"] == counts
        area = (235 * 150 * (counts[0] + counts[1]) + 150**2 * counts[2]) / 10**6
        np.testing.assert_allclose(pair["area"], area, rtol=1e-10)
    assert not expected
    return {"objects": len(ids), "contacts": len(observed["contacts"]), "voxels": int(sizes.sum())}


def probe_membership(process, study, binding, grid, changes):
    """Probe one changed site per plane and a physical neighbourhood on either side."""
    totals = np.bincount(grid.ravel())
    checked = []

    def verify(shape, region, subset):
        observed = rpc(
            process,
            "research_execute",
            project=str(study),
            operation="volume_sphere_inspect" if shape == "sphere" else "volume_region_inspect",
            request={**binding, shape: region},
        )
        result_binding = observed["binding"]
        assert all(result_binding[key] == value for key, value in binding.items() if key != "t")
        assert result_binding["selection"]["t"] == binding["t"]
        assert result_binding["dimensions_xyz"] == list(grid.shape[::-1])
        assert result_binding["geometry"]["unit"] == "um"
        counts = np.bincount(subset.ravel(), minlength=len(totals))
        expected_rows = [
            {"label": i, "inside": int(counts[i]), "total": int(total), "included": bool(counts[i])}
            for i, total in enumerate(totals)
            if i and total
        ]
        assert observed["rows"] == expected_rows
        checked.append(
            {**region, "nonzero": {str(i): int(n) for i, n in enumerate(counts) if i and n}}
        )

    for z in (28, 29, 30):
        # The radius is smaller than one sample spacing along every axis.
        y, x = map(int, np.argwhere(changes[z])[0])
        assert grid[z, y, x] in (11, 20)
        verify(
            "sphere",
            {
                "name": "Point probe",
                "center_source_xyz": [x, y, z],
                "radius": 0.07,
                "unit": "um",
                "rule": "any",
            },
            grid[z : z + 1, y : y + 1, x : x + 1],
        )
    # A native box enclosing the entire brush and a larger physical sphere
    # exercise mixed, partially included objects as well as zero intersections.
    verify(
        "box",
        {"name": "Box probe", "start_xyz": [69, 46, 27], "stop_xyz": [87, 51, 32], "rule": "any"},
        grid[27:32, 46:51, 69:87],
    )
    z, y, x = np.ogrid[tuple(slice(0, size) for size in grid.shape)]
    distance2 = (235 * (z - 29)) ** 2 + 150**2 * ((y - 48) ** 2 + (x - 77) ** 2)
    verify(
        "sphere",
        {
            "name": "Neighbourhood",
            "center_source_xyz": [77, 48, 29],
            "radius": 1.217,
            "unit": "um",
            "rule": "any",
        },
        grid[distance2 <= 1217**2],
    )
    return checked


def prepare(process, study, reference, labels):
    project = {"project": str(study)}
    rpc(process, "research_create", path=str(study), title="Ovule · physical brush")
    imported = rpc(
        process,
        "research_import",
        **project,
        paths=[str(reference / RAW)],
        kind="files",
        include_import_receipt=True,
    )
    source = imported["imported_sources"][0]
    assert source["sha256"] == PINS[RAW]
    identity = {"source_id": source["id"], "source_sha256": source["sha256"]}
    selection = {"t": 0, "c": 0, "z": 0, "z_stop": 48, "level": 0}
    grant = rpc(
        process,
        "research_labels_import_grant",
        **project,
        **identity,
        path=str(reference / LABELS),
        selection=selection,
    )
    assert grant["axes"] == "ZYX" and grant["shape"] == list(labels.shape)
    assert grant["file_sha256"] == PINS[LABELS] and grant["labels_sha256"] == pixels(labels)
    assert grant["calibration_handling"]["microscopic_calibration"] == "verified-OME-spacing"
    producer = {
        "name": "PlantSeg external replay",
        "version": "PanSeg 2.3.0 decoder",
        "model": "confocal_3D_unet_ovules_ds1x",
        "mode": "3D boundaries + Multicut",
        "checkpoint": "Zenodo 7772553",
        "checkpoint_digest": "sha256:" + WEIGHTS_SHA256,
    }
    submission = rpc(
        process,
        "research_submit",
        **project,
        operation="labels_import",
        request_key="plantseg-n590-calibrated-brush",
        request={
            **identity,
            "grant_id": grant["grant_id"],
            "alignment": "same-native-zyx-grid",
            "producer": producer,
        },
    )
    adopted = rpc(process, "research_run", **project, job_id=submission["id"])
    assert adopted["job"]["state"] == "succeeded" and adopted["result"]["id"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("reference", "worker", "output"):
        parser.add_argument("--" + key, type=Path, required=True)
    parser.add_argument("--verify", action="store_true")
    args = parser.parse_args()
    if not __debug__:
        raise RuntimeError("Assertions are required")
    reference = args.reference.resolve(strict=True)
    executable = args.worker.resolve(strict=True)
    root = args.output.parent.resolve(strict=True) / args.output.name
    if root.resolve() != root or root.is_relative_to(reference):
        raise ValueError("Choose a separate disposable directory outside the reference")
    if sys.platform == "win32":
        if not all(len(p.drive) == 2 for p in (reference, executable, root)):
            raise ValueError("Use local Windows drive paths")
        if executable.parts[-3:] != ("resources", "loci-engine", "loci-engine.exe"):
            raise ValueError("Select the packaged Windows worker")
        checkout = Path(__file__).resolve().parents[2]
        if root.is_relative_to(checkout) or root.is_relative_to(executable.parents[2]):
            raise ValueError("Keep the disposable study outside the checkout and packaged app")
    _, _, labels, manual = read_reference(reference)
    expected = oracle(labels, manual)
    study = root / "N590.loci-study"
    if not args.verify:
        root.mkdir(mode=0o700)
        assert not study.exists()
    else:
        assert study.is_dir() and study.resolve() == study
    report = {
        "schema": "loci.n590-brush-check/v1",
        "source": PINS[RAW],
        "labels": PINS[LABELS],
        "worker": hashlib.sha256(executable.read_bytes()).hexdigest(),
        "states": [],
    }
    with worker([str(executable)], root) as (process, _):
        if not args.verify:
            prepare(process, study, reference, labels)
        rows = rpc(process, "research_snapshot", project=str(study))["results"]
        assert len(rows) == 1 + int(args.verify)
        rows.sort(key=lambda row: row["kind"] != "external-labels")
        for index, row in enumerate(rows):
            assert row["kind"] == ("volume-correction" if index else "external-labels")
            assert row["source_sha256"] == PINS[RAW]
            if index:
                assert row["parent_id"] == rows[0]["id"]
                assert row["arrays"]["image"] == rows[0]["arrays"]["image"]
                assert row["review"] is None
            grid = expected if index else labels
            verify_array(study, row["arrays"]["labels"], grid)
            binding = {
                "result_id": row["id"],
                "revision_hash": row["revision_hash"],
                "source_id": row["source_id"],
                "source_sha256": row["source_sha256"],
                "t": 0,
                "label_sha256": revision_hash_for_labels(grid),
            }
            scan = rpc(
                process,
                "research_execute",
                project=str(study),
                operation="volume_contacts",
                request=binding,
            )
            assert scan["binding"] == binding
            membership = probe_membership(process, study, binding, grid, expected != labels)
            report["states"].append(
                {**binding, **counts_and_contacts(grid, scan), "probes": membership}
            )
    if args.verify:
        initial = json.loads((root / "prepared.json").read_text())
        assert initial["worker"] == report["worker"] and initial["states"] == report["states"][:1]
        old, new = [state["probes"] for state in report["states"]]
        for before, after in zip(old[:3], new[:3], strict=True):
            assert before["nonzero"] == {"11": 1} and after["nonzero"] == {"20": 1}
        for before, after in zip(old[3:], new[3:], strict=True):
            assert before["nonzero"]["11"] - after["nonzero"].get("11", 0) == 34
            assert after["nonzero"]["20"] - before["nonzero"].get("20", 0) == 34
        report["changed_zyx"] = {"28": 14, "29": 13, "30": 7}
    with (root / ("verified.json" if args.verify else "prepared.json")).open("x") as f:
        json.dump(report, f, indent=2)
    print(json.dumps(report))


if __name__ == "__main__":
    main()
