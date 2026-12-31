#!/usr/bin/env python3
"""Public kidney processing/registration QA, with disclosed authored controls.

No downloads. Pixel inputs are the exact CC0 original/OME pair pinned by the
fluorescence harness. Independent NumPy/SciPy oracles check arithmetic, physical
footprints, raw-channel statistics and coordinate resampling. Each new run leaves
an unreviewed GUI study. --simulate-review-gate exports a separate QA copy only.
"""

from __future__ import annotations

import argparse
import copy
import importlib.util
import json
import sys
import traceback
import uuid
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import tifffile
from scipy import ndimage as ndi

# Reuse receipt/export utilities, not any Loci numerical calculation helper.
HELPER = Path(__file__).with_name("publication-fluorescence.py")
_spec = importlib.util.spec_from_file_location("publication_fluorescence_qa", HELPER)
qa = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(qa)
REPO = qa.REPO
REGIONS = {
    "2d": {
        "x": 64,
        "y": 160,
        "width": 64,
        "height": 64,
        "z": 8,
        "t": 0,
        "c": 0,
        "level": 0,
    },
    "3d": {
        "x": 64,
        "y": 160,
        "width": 32,
        "height": 32,
        "z": 6,
        "z_stop": 9,
        "t": 0,
        "c": 0,
        "level": 0,
    },
}
STEPS = [
    {"op": "gaussian", "sigma": 2.48},
    {"op": "median", "radius": 2.48},
    {"op": "opening", "radius": 2.48},
    {"op": "closing", "radius": 2.48},
    {"op": "subtract_background", "sigma": 2.48, "clip_negative": False},
    {"op": "subtract_constant", "value": 500.0, "clip_negative": False},
    {"op": "flatfield", "clip_negative": True},
]
WORKING_BYTES = qa.WORKING_BYTES


def identity():
    value = qa.identity()
    value.update(
        script_sha256=qa.sha(__file__),
        helper_sha256=qa.sha(HELPER),
        command=[sys.executable, str(Path(__file__).resolve()), *sys.argv[1:]],
    )
    for name in ("research_registration", "temporal"):
        file = REPO / f"engine/src/loci_engine/{name}.py"
        value["engine_source_files"][str(file.relative_to(REPO))] = qa.sha(file)
    value["versions"]["SimpleITK"] = qa.importlib.metadata.version("SimpleITK")
    return value


def raw_crops(fixtures, region, receipt):
    raw = []
    crop = np.s_[
        region["y"] : region["y"] + region["height"],
        region["x"] : region["x"] + region["width"],
    ]
    zs = range(region["z"], region.get("z_stop", region["z"] + 1))
    with (
        tifffile.TiffFile(fixtures / "kidney.tif") as original,
        tifffile.TiffFile(fixtures / "Kidney fluorescence.ome.tiff") as ome,
    ):
        for c in range(3):
            a = np.stack([original.pages[z * 3 + c].asarray()[crop] for z in zs])
            b = np.stack([ome.pages[c * 16 + z].asarray()[crop] for z in zs])
            if "z_stop" not in region:
                a, b = a[0], b[0]
            qa.check(
                receipt,
                f"native {a.ndim}D channel {c}: original/OME exact pixels",
                np.array_equal(a, b),
                selection=region,
                channel=c,
                shape=list(a.shape),
                sha256=qa.array_sha(a),
            )
            raw.append(a)
    return raw


def authored_reference(y, x, z, dark=False):
    return (
        np.full(np.broadcast_shapes(np.shape(y), np.shape(x), np.shape(z)), 100.0)
        if dark
        else 1000.0 + x + 2 * y + 5 * z
    )


def write_controls(run, wb, receipt):
    y, x = np.indices((512, 512))
    controls = {}
    for name, dark in (
        ("AUTHORED positive flat control", False),
        ("AUTHORED dark control", True),
    ):
        file = run / f"{name}.ome.tiff"
        planes = (
            authored_reference(y, x, z, dark).astype(np.uint16) for z in range(16)
        )
        tifffile.imwrite(
            file,
            data=planes,
            shape=(16, 512, 512),
            dtype=np.uint16,
            ome=True,
            photometric="minisblack",
            compression="deflate",
            metadata={
                "axes": "ZYX",
                "PhysicalSizeX": 1.24,
                "PhysicalSizeY": 1.24,
                "PhysicalSizeZ": 1.25,
                "PhysicalSizeXUnit": "µm",
                "PhysicalSizeYUnit": "µm",
                "PhysicalSizeZUnit": "µm",
                "Channel": {"Name": [name]},
            },
        )
        source = wb.import_native(str(file))
        controls["darkfield" if dark else "flatfield"] = source
        receipt["authored_controls"].append(
            {
                "name": name,
                "path": str(file),
                "sha256": qa.sha(file),
                "source_id": source["id"],
                "formula_xyz_index": "100" if dark else "1000 + x + 2*y + 5*z",
                "meaning": "Authored positive arithmetic control, not measured illumination/dark calibration",
                "dtype": "uint16",
                "source_shape_zyx": [16, 512, 512],
                "selected_regions": REGIONS,
            }
        )
    return controls


def process_oracle(raw, step, region, spacing):
    value = raw.astype(np.float64)
    if step["op"] in {"gaussian", "subtract_background"}:
        smooth = ndi.gaussian_filter(
            value, tuple(step["sigma"] / s for s in spacing), mode="reflect", truncate=4
        )
        return smooth if step["op"] == "gaussian" else value - smooth
    if step["op"] in {"median", "opening", "closing"}:
        extents = np.ceil(step["radius"] / np.asarray(spacing)).astype(int)
        offsets = np.meshgrid(
            *(np.arange(-n, n + 1) * s for n, s in zip(extents, spacing, strict=True)),
            indexing="ij",
        )
        footprint = sum(offset**2 for offset in offsets) <= step["radius"] ** 2 + 1e-12
        function = {
            "median": ndi.median_filter,
            "opening": ndi.grey_opening,
            "closing": ndi.grey_closing,
        }[step["op"]]
        return function(value, footprint=footprint, mode="reflect")
    if step["op"] == "subtract_constant":
        return value - step["value"]
    if value.ndim == 2:
        yy, xx = np.indices(value.shape)
        zz = region["z"]
    else:
        zz, yy, xx = np.indices(value.shape)
        zz += region["z"]
    flat = authored_reference(yy + region["y"], xx + region["x"], zz)
    illumination = flat - 100
    return np.maximum((value - 100) * illumination.mean() / illumination, 0)


def statistics(labels, channels, measure, axes, unit="um"):
    rows = []
    for label in np.unique(labels):
        if label == 0:
            continue
        mask = labels == label
        intensity = {}
        for name, image in channels.items():
            values = image[mask].astype(np.float64)
            intensity[name] = {
                "sum": float(values.sum()),
                "mean": float(values.mean()),
                "min": float(values.min()),
                "max": float(values.max()),
                "std_population": float(values.std()),
            }
        rows.append(
            {
                "label": int(label),
                "voxel_count": int(mask.sum()),
                "measure": float(mask.sum() * measure),
                "measure_kind": "area" if labels.ndim == 2 else "volume",
                "measure_unit": f"{unit}^{labels.ndim}",
                "index_axes": axes,
                "intensity": intensity,
            }
        )
    return rows


def save_case(wb, output, name, operation, request, oracle, run, receipt):
    from loci_engine.research_export import export_research_result

    result = wb.project.result(output["result"]["id"])
    directory = run / name
    directory.mkdir()
    qa.write(directory / "result.json", result)
    record = {
        "name": name,
        "operation": operation,
        "request": request,
        "result": output["result"],
        "oracle": oracle,
        "arrays": {
            n: {
                "sha256": qa.array_sha(wb.project.load_array(d)),
                "dtype": d["dtype"],
                "shape": d["shape"],
            }
            for n, d in result["arrays"].items()
        },
    }
    receipt["cases"].append(record)
    qa.check(
        receipt,
        f"{name}: independent raw/derived statistics",
        qa.matches(result["provenance"]["measurements"], oracle["measurements"]),
    )
    destination = directory / "unreviewed-export-must-not-exist"
    try:
        export_research_result(
            wb.project, result["id"], result["revision_hash"], destination
        )
    except ValueError as exc:
        qa.check(
            receipt,
            f"{name}: unreviewed export fails closed",
            "Review this exact" in str(exc) and not destination.exists(),
        )
    else:
        raise AssertionError("Unreviewed export succeeded")
    return result, record


def recipe(steps, channels=(0, 1, 2), references=None):
    value = {
        "steps": steps,
        "segmentation": {
            "method": "components",
            "threshold": 1000.0,
            "polarity": "bright",
            "min_size": 0.0,
            "exclude_border": False,
        },
        "measurement_channels": list(channels),
        "gates": [],
        "working_bytes": WORKING_BYTES,
    }
    if references:
        value["references"] = references
    return value


def processing(wb, source, controls, fixtures, names, receipt, run):
    bases = {}
    for dimension, region in REGIONS.items():
        raw = raw_crops(fixtures, region, receipt)
        spacing = (1.25, 1.24, 1.24) if dimension == "3d" else (1.24, 1.24)
        channels = {f"{c + 1}: {names[c]}": a for c, a in enumerate(raw)}
        base_output = wb.execute(
            "run_recipe",
            {"source_id": source["id"], "selection": region, "recipe": recipe([])},
        )
        bases[dimension] = wb.project.result(base_output["result"]["id"])
        for step in STEPS:
            references = (
                {
                    role: {"source_id": control["id"], "selection": {**region, "c": 0}}
                    for role, control in controls.items()
                }
                if step["op"] == "flatfield"
                else None
            )
            request = {
                "source_id": source["id"],
                "selection": region,
                "recipe": recipe([step], references=references),
            }
            expected = process_oracle(raw[0], step, region, spacing)
            labels, _ = ndi.label(
                expected > 1000,
                structure=ndi.generate_binary_structure(expected.ndim, 1),
            )
            oracle = statistics(
                labels,
                channels,
                float(np.prod(spacing)),
                "ZYX" if expected.ndim == 3 else "YX",
            )
            output = wb.execute("run_recipe", request)
            result, record = save_case(
                wb,
                output,
                f"{dimension}-{step['op']}",
                "run_recipe",
                request,
                {"measurements": oracle},
                run,
                receipt,
            )
            actual = wb.project.load_array(result["arrays"]["image"])
            qa.check(
                receipt,
                f"{record['name']}: independent primitive pixels",
                np.allclose(actual, expected, **qa.TOLERANCE),
                maximum_absolute_error=float(np.max(np.abs(actual - expected))),
                formula=step,
            )
            qa.check(
                receipt,
                f"{record['name']}: independent foreground membership",
                np.array_equal(
                    wb.project.load_array(result["arrays"]["labels"]), labels
                ),
            )
            qa.check(
                receipt,
                f"{record['name']}: raw measurement basis and exact settings",
                result["provenance"]["measurement_basis"]
                == "raw-selected-channel-values-on-result-grid"
                and qa.matches(result["provenance"]["recipe"], request["recipe"]),
            )
            if step["op"] in {"subtract_background", "subtract_constant"}:
                qa.check(
                    receipt,
                    f"{record['name']}: signed values retained",
                    bool((actual < 0).any()),
                )
            record["gui_recipe"] = request["recipe"]
            record["gui_oracle"] = {"measurements": oracle}
    return bases


def resample_oracle(
    array, source_affine, output_affine, output_shape, moving_to_fixed, nearest
):
    # Explicit coordinates + map_coordinates, independent of affine_transform.
    ndim = array.ndim
    indices = np.indices(output_shape, dtype=float).reshape(ndim, -1)[::-1]
    xyz = np.zeros((4, indices.shape[1]))
    xyz[:ndim] = indices
    xyz[3] = 1
    coordinates = (
        np.linalg.inv(source_affine)
        @ np.linalg.inv(moving_to_fixed)
        @ output_affine
        @ xyz
    )[:ndim][::-1]
    sampled = ndi.map_coordinates(
        array if nearest else array.astype(np.float64),
        coordinates,
        order=0 if nearest else 1,
        mode="constant",
        cval=0,
        prefilter=False,
    )
    return sampled.reshape(output_shape)


def derived_oracle(wb, parent, geometry, shape, matrix):
    affine = np.asarray(geometry["affine"])
    values = {}
    for name in ("image", "labels"):
        values[name] = resample_oracle(
            wb.project.load_array(parent["arrays"][name]),
            np.asarray(parent["provenance"]["geometry"]["affine"]),
            affine,
            shape,
            matrix,
            name == "labels",
        )
    element = float(np.prod(np.linalg.norm(affine[:3, : len(shape)], axis=0)))
    rows = statistics(
        values["labels"],
        {"REGISTERED-DERIVED:image": values["image"]},
        element,
        geometry["axes"],
    )
    return values, rows


def derived_checks(wb, result, expected, receipt, name):
    for array, values in expected.items():
        actual = wb.project.load_array(result["arrays"][array])
        qa.check(
            receipt,
            f"{name}: independent resampled {array}",
            np.array_equal(actual, values)
            if array == "labels"
            else np.allclose(actual, values, **qa.TOLERANCE),
            maximum_absolute_error=float(np.max(np.abs(actual.astype(float) - values))),
        )
    qa.check(
        receipt,
        f"{name}: derived measurement basis explicit",
        result["provenance"]["measurement_basis"]
        == "REGISTERED-DERIVED scalar values and output-grid geometry",
    )


def registrations(wb, source, bases, receipt, run):
    fixed = bases["2d"]
    geometry = fixed["provenance"]["geometry"]
    image, labels = (
        wb.project.load_array(fixed["arrays"][n]) for n in ("image", "labels")
    )
    controls = []
    # Translation is periodic pixel rearrangement, not an independent acquisition.
    translate = np.eye(4)
    translate[:2, 3] = [-4 * 1.24, 3 * 1.24]
    controls.append(
        (
            "translation",
            np.roll(image, (3, -4), (0, 1)),
            np.roll(labels, (3, -4), (0, 1)),
            geometry,
            np.linalg.inv(translate),
        )
    )
    # Identical public pixels on an explicitly rotated/translated physical grid.
    angle = np.deg2rad(3.0)
    rotation = np.eye(4)
    rotation[:2, :2] = [[np.cos(angle), -np.sin(angle)], [np.sin(angle), np.cos(angle)]]
    center = np.asarray(geometry["affine"]) @ np.array([31.5, 31.5, 0, 1])
    rotation[:2, 3] = center[:2] - rotation[:2, :2] @ center[:2] + [2.48, -1.24]
    rotated_geometry = {
        **geometry,
        "affine": (rotation @ np.asarray(geometry["affine"])).tolist(),
    }
    controls.append(("rigid", image, labels, rotated_geometry, np.linalg.inv(rotation)))
    outputs = [
        {
            "array": "image",
            "output_name": "image",
            "kind": "scalar",
            "interpolation": "linear",
            "default_value": 0.0,
        },
        {
            "array": "labels",
            "output_name": "labels",
            "kind": "labels",
            "interpolation": "nearest",
            "default_value": 0.0,
        },
    ]
    for (
        name,
        moving_pixels,
        moving_labels,
        moving_geometry,
        expected_transform,
    ) in controls:
        moving = wb.project.save_result(
            source_id=source["id"],
            kind="processed",
            parent_id=fixed["id"],
            arrays={"image": moving_pixels, "labels": moving_labels},
            provenance={
                "geometry": moving_geometry,
                "selection": REGIONS["2d"],
                "measurements": [],
                "qa_control": {
                    "meaning": "Authored public-pixel derivative, not independent acquisition or measured registration truth",
                    "generator": "periodic np.roll(dy=3,dx=-4)"
                    if name == "translation"
                    else "Same scalar pixels; grid rotated3 degrees about physical crop centre and translated(+2.48,-1.24)um",
                    "known_moving_to_fixed_xyz_world": expected_transform.tolist(),
                    "parent_result_id": fixed["id"],
                    "parent_revision_hash": fixed["revision_hash"],
                },
            },
        )
        settings = (
            {"upsample_factor": 20, "min_normalized_correlation": 0.95}
            if name == "translation"
            else {
                "iterations": 100,
                "learning_rate": 0.25,
                "minimum_step": 0.0001,
                "min_correlation": 0.95,
                "min_overlap": 0.9,
            }
        )
        request = {
            "fixed": {
                "result_id": fixed["id"],
                "revision_hash": fixed["revision_hash"],
                "array": "image",
            },
            "moving": {
                "result_id": moving["id"],
                "revision_hash": moving["revision_hash"],
                "array": "image",
            },
            "method": "translation_phase_correlation"
            if name == "translation"
            else "sitk_rigid",
            "settings": settings,
            "outputs": outputs,
            "working_bytes": WORKING_BYTES,
        }
        frozen = wb.project.list_results()
        preview = wb.execute("registration_preview", request)
        qa.check(
            receipt,
            f"{name}: preview never publishes",
            wb.project.list_results() == frozen,
        )
        matrix = np.asarray(
            preview["preview"]["transform"]["moving_to_fixed"]["homogeneous_matrix"]
        )
        # Known world-space corners discriminate translation direction/XY order/rotation.
        corners = np.array(
            [[0, 0, 0, 1], [63, 0, 0, 1], [0, 63, 0, 1], [63, 63, 0, 1]]
        ).T
        world = np.asarray(moving_geometry["affine"]) @ corners
        errors = np.linalg.norm(((matrix - expected_transform) @ world)[:3], axis=0)
        qa.check(
            receipt,
            f"{name}: known authored transform corners",
            errors.max() <= (1e-8 if name == "translation" else 0.62),
            maximum_world_error_um=float(errors.max()),
            tolerance_um=1e-8 if name == "translation" else 0.62,
            expected_moving_to_fixed=expected_transform.tolist(),
            actual_moving_to_fixed=matrix.tolist(),
        )
        tampered = json.loads(preview["preview_json"])
        tampered["settings"]["seed"] = 1
        try:
            wb.execute(
                "registration_run",
                {"preview": tampered, "preview_sha256": preview["preview_sha256"]},
            )
        except ValueError:
            qa.check(
                receipt,
                f"{name}: changed preview rejected without publication",
                wb.project.list_results() == frozen,
            )
        else:
            raise AssertionError("Changed preview was adopted")
        run_request = {
            "preview_json": preview["preview_json"],
            "preview_sha256": preview["preview_sha256"],
        }
        expected, rows = derived_oracle(wb, moving, geometry, image.shape, matrix)
        result, case = save_case(
            wb,
            wb.execute("registration_run", run_request),
            f"registration-{name}",
            "registration_run",
            request,
            {"measurements": rows},
            run,
            receipt,
        )
        derived_checks(wb, result, expected, receipt, case["name"])
        qa.check(
            receipt,
            f"{name}: exact adopted preview bytes and parent binding",
            result["parent_id"] == moving["id"]
            and result["provenance"]["registration_preview"]["sha256"]
            == preview["preview_sha256"]
            and result["provenance"]["registration_preview"]["receipt"]
            == json.loads(preview["preview_json"]),
        )
        case.update(
            preview=preview,
            known_transform=expected_transform.tolist(),
            known_transform_tolerance_um=1e-8 if name == "translation" else 0.62,
        )
        stale = copy.deepcopy(request)
        stale["moving"]["revision_hash"] = "0" * 64
        frozen_after_adoption = wb.project.list_results()
        try:
            wb.execute("registration_preview", stale)
        except ValueError as exc:
            qa.check(
                receipt,
                f"{name}: stale input revision fails closed",
                "stale" in str(exc)
                and wb.project.list_results() == frozen_after_adoption,
            )
        else:
            raise AssertionError("Stale input accepted")
    for dimension, parent in bases.items():
        grid = (
            {"start": [4, 6], "shape": [24, 20], "spacing": [1.86, 2.48]}
            if dimension == "2d"
            else {
                "start": [0, 2, 3],
                "shape": [2, 12, 10],
                "spacing": [1.25, 1.86, 2.48],
            }
        )
        request = {
            "parent": {
                "result_id": parent["id"],
                "revision_hash": parent["revision_hash"],
                "array": "image",
            },
            "grid": grid,
            "outputs": outputs,
            "working_bytes": WORKING_BYTES,
        }
        affine = np.asarray(parent["provenance"]["geometry"]["affine"]).copy()
        ndim = len(grid["shape"])
        start = np.zeros(4)
        start[:ndim] = grid["start"][::-1]
        start[3] = 1
        origin = affine @ start
        for axis, scale in enumerate(grid["spacing"][::-1]):
            affine[:3, axis] *= scale / np.linalg.norm(affine[:3, axis])
        affine[:3, 3] = origin[:3]
        geometry = {**parent["provenance"]["geometry"], "affine": affine.tolist()}
        expected, rows = derived_oracle(wb, parent, geometry, grid["shape"], np.eye(4))
        result, case = save_case(
            wb,
            wb.execute("resample_grid", request),
            f"grid-{dimension}",
            "resample_grid",
            request,
            {"measurements": rows},
            run,
            receipt,
        )
        derived_checks(wb, result, expected, receipt, case["name"])
        qa.check(
            receipt,
            f"{case['name']}: explicit origin/anisotropic spacing and exact grid",
            qa.matches(result["provenance"]["geometry"], geometry)
            and result["provenance"]["output_grid"]["request"] == grid,
        )
    qa.check(
        receipt,
        "immutable raw registration/grid parents",
        all(wb.project.result(r["id"]) == r for r in bases.values()),
    )
    receipt["base_results"] = {
        name: {"id": r["id"], "revision_hash": r["revision_hash"]}
        for name, r in bases.items()
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--fixtures",
        type=Path,
        default=REPO
        / ".loci/archive/qualification/2026-09-08/image-first/public-fixtures",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=REPO
        / ".loci/evidence/2026-10-15/publication-readiness/processing-public",
    )
    parser.add_argument("--simulate-review-gate", action="store_true")
    args = parser.parse_args()
    run = args.output.resolve() / (
        "run-"
        + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
        + "-"
        + uuid.uuid4().hex[:8]
    )
    run.mkdir(parents=True, exist_ok=False)
    receipt = {
        "schema": "loci.public-processing-qualification/v1",
        "status": "running",
        "checks": [],
        "cases": [],
        "failures": [],
        "authored_controls": [],
        "regions": REGIONS,
        "steps": STEPS,
        "working_bytes": WORKING_BYTES,
        "oracle_tolerance": qa.TOLERANCE,
        "meaning": "Declared correlated crops/public-pixel derivatives and authored references; no independent biological replicates, measured calibration or biological registration accuracy",
        "gaps": [
            "Source evidence only; packaged GUI execution belongs to the lead.",
            "Registration covers 2D authored translation/rotation; no independently acquired pair or 3D rigid optimizer claim.",
        ],
    }
    wb = None
    try:
        receipt["identity"] = identity()
        qa.REGION = REGIONS["2d"]
        _, _, names = qa.inspect_inputs(args.fixtures.resolve(), receipt)
        from loci_engine.research_project import ResearchProject
        from loci_engine.workbench import Workbench

        study = run / "Public pixel processing unreviewed QA.loci-study"
        wb = Workbench(
            ResearchProject.create(
                study, "Public pixel processing — unreviewed computational QA"
            )
        )
        source = wb.import_native(
            str(args.fixtures.resolve() / "Kidney fluorescence.ome.tiff")
        )
        receipt.update(gui_study=str(study), source_binding=source)
        controls = write_controls(run, wb, receipt)
        bases = processing(
            wb, source, controls, args.fixtures.resolve(), names, receipt, run
        )
        registrations(wb, source, bases, receipt, run)
        wb.close()
        wb = None
        project = ResearchProject(study)
        for case in receipt["cases"]:
            result = project.result(case["result"]["id"])
            qa.check(
                receipt,
                f"{case['name']}: cold reopen exact result/arrays",
                result == json.loads((run / case["name"] / "result.json").read_text())
                and all(
                    qa.array_sha(project.load_array(d)) == case["arrays"][n]["sha256"]
                    for n, d in result["arrays"].items()
                ),
            )
        if args.simulate_review_gate:
            qa.export_simulation(study, receipt, run)
        else:
            receipt["gaps"].append(
                "Successful export fidelity not exercised without explicit --simulate-review-gate or packaged automated-review QA."
            )
        qa.check(
            receipt,
            "original study wholly unreviewed",
            all(project.review_state(r["id"]) is None for r in project.list_results()),
        )
        for file, pin in qa.PINS.items():
            qa.check(
                receipt,
                f"immutable public source: {file}",
                qa.sha(args.fixtures / file) == pin,
            )
        for control in receipt["authored_controls"]:
            qa.check(
                receipt,
                f"immutable authored control: {control['name']}",
                qa.sha(control["path"]) == control["sha256"],
            )
        receipt["end_identity"] = identity()
        qa.check(
            receipt,
            "software unchanged during run",
            receipt["identity"] == receipt["end_identity"],
        )
        receipt["status"] = "passed"
    except (
        AssertionError,
        ValueError,
        OSError,
        RuntimeError,
        TypeError,
        KeyError,
        IndexError,
        ImportError,
    ) as exc:
        receipt["status"] = "failed"
        receipt["failures"].append(
            {"error": str(exc), "traceback": traceback.format_exc()}
        )
    finally:
        if wb:
            wb.close()
        receipt.update(
            failed_check_count=sum(not c["passed"] for c in receipt["checks"]),
            completed_case_count=len(receipt["cases"]),
            finished_at_utc=datetime.now(timezone.utc).isoformat(),
        )
        for case in receipt["cases"]:
            qa.write(run / case["name"] / "case.json", case)
        qa.write(run / "receipt.json", receipt)
        print(
            json.dumps(
                {
                    "status": receipt["status"],
                    "output": str(run),
                    "checks": len(receipt["checks"]),
                    "failures": receipt["failures"],
                }
            )
        )
    return 0 if receipt["status"] == "passed" else 1


if __name__ == "__main__":
    raise SystemExit(main())
