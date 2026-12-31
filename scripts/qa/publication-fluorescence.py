#!/usr/bin/env python3
"""Fixed public CC0 kidney fluorescence QA; no downloads or biological claims.

Run with the existing engine environment and this checkout on PYTHONPATH. Each
run writes fresh evidence and an unreviewed GUI study. --simulate-review-gate
exercises export in a separate copy; it does not constitute scientific review.
The independent oracle uses direct TIFF IFD pixels, NumPy statistics and SciPy
Gaussian derivatives, never Loci's measurement or quantification helpers.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import importlib.metadata
import json
import platform
import shutil
import subprocess
import sys
import traceback
import uuid
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import tifffile
from scipy import ndimage as ndi

REPO = Path(__file__).resolve().parents[2]
PINS = {
    "kidney.tif": "80c0799bc58b08cf6eaa53ecd202305eb42fd7bc73746cb6c5064dbeae7e8476",
    "Kidney fluorescence.ome.tiff": "83f9df040b58d0d4ee175730e3087216bb313cb4d450c59ac5d612525c6c9564",
}
REGION = {
    "x": 48,
    "y": 96,
    "width": 64,
    "height": 64,
    "z": 8,
    "t": 0,
    "c": 0,
    "level": 0,
}
WORKING_BYTES = 512 * 1024**2
TOLERANCE = {"rtol": 1e-12, "atol": 1e-9}
CONTROL = "Fixed CC0 public-field QA; descriptive intensity only. No stain, PSF, molecule, biological truth or independent-replicate inference."


def sha(file):
    digest = hashlib.sha256()
    with Path(file).open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def array_sha(array):
    return hashlib.sha256(array.tobytes(order="C")).hexdigest()


def write(file, value):
    Path(file).write_text(
        json.dumps(value, indent=2, sort_keys=True, allow_nan=False) + "\n"
    )


def check(receipt, name, passed, **evidence):
    receipt["checks"].append(dict(name=name, passed=bool(passed), **evidence))
    if not passed:
        raise AssertionError(name)


def matches(actual, expected):
    if isinstance(expected, dict):
        return isinstance(actual, dict) and all(
            k in actual and matches(actual[k], v) for k, v in expected.items()
        )
    if isinstance(expected, list):
        return (
            isinstance(actual, list)
            and len(actual) == len(expected)
            and all(matches(a, b) for a, b in zip(actual, expected, strict=True))
        )
    if expected is None:
        return actual is None
    if isinstance(expected, bool):
        return actual is expected
    if isinstance(expected, (int, float)):
        return (
            isinstance(actual, (int, float))
            and not isinstance(actual, bool)
            and np.isfinite(actual)
            and bool(np.isclose(actual, expected, **TOLERANCE))
        )
    return actual == expected


def identity():
    from loci_engine import workbench

    expected = REPO / "engine/src/loci_engine/workbench.py"
    if Path(workbench.__file__).resolve() != expected:
        raise AssertionError("PYTHONPATH must select this QA checkout's engine")
    modules = (
        "workbench",
        "quantitative",
        "research_quantification",
        "research_field_assay",
        "fluorescence_assay",
        "research_project",
        "research_export",
        "native_image",
    )
    return {
        "head": subprocess.check_output(
            ["git", "rev-parse", "HEAD"], cwd=REPO, text=True
        ).strip(),
        "tree": subprocess.check_output(
            ["git", "rev-parse", "HEAD^{tree}"], cwd=REPO, text=True
        ).strip(),
        "working_tree": subprocess.check_output(
            ["git", "status", "--short"], cwd=REPO, text=True
        ).splitlines(),
        "engine_source_files": {
            f"engine/src/loci_engine/{m}.py": sha(
                REPO / f"engine/src/loci_engine/{m}.py"
            )
            for m in modules
        },
        "script_sha256": sha(__file__),
        "engine_module_path": str(expected),
        "python_executable": sys.executable,
        "python_version": platform.python_version(),
        "versions": {
            m: importlib.metadata.version(m)
            for m in ("loci-engine", "numpy", "scipy", "scikit-image", "tifffile")
        },
        "command": [sys.executable, str(Path(__file__).resolve()), *sys.argv[1:]],
    }


def inspect_inputs(fixtures, receipt):
    manifest_file = fixtures / "provenance.json"
    entries = {r["file"]: r for r in json.loads(manifest_file.read_text())}
    receipt["source_manifest"] = {
        "path": str(manifest_file),
        "sha256": sha(manifest_file),
        "selected_entries": [entries[n] for n in PINS],
    }
    for name, pin in PINS.items():
        check(
            receipt,
            f"pinned CC0 source: {name}",
            sha(fixtures / name) == pin
            and entries[name]["sha256"] == pin
            and entries[name]["licence"] == "CC0-1.0",
        )
    raw = []
    with (
        tifffile.TiffFile(fixtures / "kidney.tif") as original,
        tifffile.TiffFile(fixtures / "Kidney fluorescence.ome.tiff") as ome,
    ):
        check(
            receipt,
            "declared original ZCYX and derived CZYX layouts",
            original.series[0].axes == "ZCYX"
            and original.series[0].shape == (16, 3, 512, 512)
            and ome.series[0].axes == "CZYX"
            and ome.series[0].shape == (3, 16, 512, 512)
            and original.series[0].dtype == ome.series[0].dtype == np.dtype("uint16"),
        )
        pixels = ET.fromstring(ome.ome_metadata).find(".//{*}Pixels")
        spacing = {axis: float(pixels.attrib[f"PhysicalSize{axis}"]) for axis in "XYZ"}
        units = {axis: pixels.attrib[f"PhysicalSize{axis}Unit"] for axis in "XYZ"}
        names = [c.attrib["Name"] for c in pixels.findall("{*}Channel")]
        check(
            receipt,
            "declared anisotropic micrometre calibration",
            spacing == {"X": 1.24, "Y": 1.24, "Z": 1.25}
            and all(unit in ("µm", "um") for unit in units.values()),
        )
        s = REGION
        region = np.s_[s["y"] : s["y"] + s["height"], s["x"] : s["x"] + s["width"]]
        for c in range(3):
            a = original.pages[s["z"] * 3 + c].asarray()[region]
            b = ome.pages[c * 16 + s["z"]].asarray()[region]
            check(
                receipt,
                f"pixel-identical declared crop channel {c}",
                np.array_equal(a, b),
                original_ifd=s["z"] * 3 + c,
                derived_ifd=c * 16 + s["z"],
                sha256=array_sha(a),
            )
            raw.append(a.copy())
    receipt["metadata"] = {
        "original_axes": "ZCYX",
        "derived_axes": "CZYX",
        "shape": [3, 16, 512, 512],
        "dtype": "uint16",
        "spacing": spacing,
        "units": units,
        "channel_names": names,
    }
    receipt["raw_crop_arrays"] = [
        {
            "channel": c,
            "sha256": array_sha(a),
            "shape": list(a.shape),
            "dtype": str(a.dtype),
        }
        for c, a in enumerate(raw)
    ]
    return raw, spacing, names


def measurement_oracle(labels, raw, spacing, names, channels):
    rows = []
    for label in np.unique(labels):
        if label == 0:
            continue
        mask = labels == label
        intensity = {}
        for c in channels:
            values = raw[c][mask].astype(np.float64)
            intensity[f"{c + 1}: {names[c]}"] = {
                "sum": float(values.sum()),
                "mean": float(values.mean()),
                "min": float(values.min()),
                "max": float(values.max()),
                "std_population": float(values.std()),
            }
        count = int(mask.sum())
        rows.append(
            {
                "label": int(label),
                "voxel_count": count,
                "measure": count * spacing["X"] * spacing["Y"],
                "measure_kind": "area",
                "measure_unit": "um^2",
                "index_axes": "YX",
                "intensity": intensity,
            }
        )
    return rows


def colocal_oracle(raw, ta, tb):
    a, b = (raw[c].astype(np.float64).ravel() for c in (0, 1))
    am, bm = a > ta, b > tb
    ca, cb = a - a.mean(), b - b.mean()
    denominator = float(np.linalg.norm(ca) * np.linalg.norm(cb))
    asum, bsum = float(a[am].sum()), float(b[bm].sum())
    return {
        "pearson_r": float(np.dot(ca, cb) / denominator) if denominator else None,
        "manders_first": float(a[am & bm].sum() / asum) if asum else None,
        "manders_second": float(b[am & bm].sum() / bsum) if bsum else None,
        "threshold_first": ta,
        "threshold_second": tb,
        "voxel_pairs": len(a),
    }


def add_case(wb, receipt, run, name, operation, request, oracle):
    output = wb.execute(operation, request)
    result = wb.project.result(output["result"]["id"])
    directory = run / name
    directory.mkdir()
    write(directory / "result.json", result)
    case = {
        "name": name,
        "operation": operation,
        "request": request,
        "result": output["result"],
        "oracle": oracle,
        "arrays": {
            n: {
                "sha256": array_sha(wb.project.load_array(d)),
                "dtype": d["dtype"],
                "shape": d["shape"],
            }
            for n, d in result["arrays"].items()
        },
    }
    receipt["cases"].append(case)
    check(
        receipt,
        f"{name}: exact source/revision binding",
        result["source_id"] == request["source_id"]
        and result["source_sha256"] == receipt["source_binding"]["sha256"]
        and result["revision_hash"] == output["result"]["revision_hash"],
    )
    if "measurements" in oracle:
        check(
            receipt,
            f"{name}: independent raw mask statistics",
            matches(result["provenance"]["measurements"], oracle["measurements"]),
        )
    if "metrics" in oracle:
        check(
            receipt,
            f"{name}: independent colocalisation metrics",
            matches(result["provenance"]["colocalisation"], oracle["metrics"]),
        )
    if "summary" in oracle:
        check(
            receipt,
            f"{name}: independent signed field integral",
            matches(result["provenance"]["summary"], oracle["summary"]),
        )
    from loci_engine.research_export import export_research_result

    destination = directory / "unreviewed-export-must-not-exist"
    try:
        export_research_result(
            wb.project, result["id"], result["revision_hash"], destination
        )
    except ValueError as exc:
        check(
            receipt,
            f"{name}: unreviewed export fails closed",
            "Review this exact" in str(exc) and not destination.exists(),
            error=str(exc),
        )
    else:
        raise AssertionError("Unreviewed export succeeded")
    write(directory / "case.json", case)
    return result, case


def cases(wb, source, raw, spacing, names, receipt, run):
    base = {
        "source_id": source["id"],
        "selection": REGION,
        "working_bytes": WORKING_BYTES,
    }
    # Signed processed pixels drive masks; object intensities remain raw acquisition bytes.
    recipe = {
        "steps": [{"op": "subtract_constant", "value": 65535, "clip_negative": False}],
        "segmentation": {
            "method": "components",
            "threshold": -64535,
            "polarity": "bright",
            "min_size": 0,
            "exclude_border": False,
        },
        "measurement_channels": [0, 1, 2],
        "gates": [],
        "working_bytes": WORKING_BYTES,
    }
    request = {"source_id": source["id"], "selection": REGION, "recipe": recipe}
    # Direct face-connectivity components are an independent mask oracle for this fixed recipe.
    labels, _ = ndi.label(
        raw[0] > 1000, structure=np.array([[0, 1, 0], [1, 1, 1], [0, 1, 0]], dtype=bool)
    )
    expected = measurement_oracle(labels, raw, spacing, names, [0, 1, 2])
    result, recipe_case = add_case(
        wb,
        receipt,
        run,
        "signed-scalar-multichannel",
        "run_recipe",
        request,
        {"measurements": expected},
    )
    stored = {n: wb.project.load_array(d) for n, d in result["arrays"].items()}
    check(
        receipt,
        "signed processing preserves exact negative values",
        np.array_equal(stored["image"], raw[0].astype(np.float64) - 65535)
        and bool((stored["image"] < 0).any()),
    )
    check(
        receipt,
        "independent threshold component membership",
        np.array_equal(stored["labels"], labels),
    )
    check(
        receipt,
        "raw multichannel basis and exact requested recipe",
        result["provenance"]["measurement_basis"]
        == "raw-selected-channel-values-on-result-grid"
        and result["provenance"]["recipe"]["measurement_channels"] == [0, 1, 2],
    )
    check(
        receipt,
        "exact scalar recipe settings persisted",
        matches(result["provenance"]["recipe"], recipe),
    )
    recipe_case["gui_recipe"] = {**recipe, "measurement_channels": [1]}
    recipe_case["gui_oracle"] = {
        "measurements": measurement_oracle(labels, raw, spacing, names, [1])
    }
    puncta = {
        **base,
        "sigma": 1.24,
        "response_threshold": 200.0,
        "raw_threshold": 1000.0,
        "minimum_distance": 2.48,
        "aperture_radius": 3.72,
        "exclude_border": True,
        "control": CONTROL,
    }
    before = wb.project.list_results()
    preview = wb.execute("puncta_preview", puncta)
    check(
        receipt,
        "puncta preview is display-only",
        preview["preview"] is True
        and preview["adopted"] is False
        and wb.project.list_results() == before,
    )
    result, puncta_case = add_case(wb, receipt, run, "puncta", "puncta_run", puncta, {})
    prov = result["provenance"]
    check(
        receipt,
        "puncta exact explicit resolved physical settings",
        matches(
            prov["puncta"],
            {
                k: v
                for k, v in puncta.items()
                if k not in {"source_id", "selection", "working_bytes"}
            },
        )
        and prov["puncta"]["sigma_voxels_array_axes"] == [1.0, 1.0],
    )
    labels = wb.project.load_array(result["arrays"]["labels"])
    expected = measurement_oracle(labels, raw, spacing, names, [0])
    puncta_case["oracle"] = {"measurements": expected, "peaks": prov["peaks"]}
    check(
        receipt,
        "puncta unchanged preview/adoption peaks and measurements",
        preview["peaks"] == prov["peaks"]
        and preview["measurements"] == prov["measurements"]
        and matches(prov["measurements"], expected),
    )
    response = np.zeros(raw[0].shape, dtype=np.float64)
    for order in ((2, 0), (0, 2)):
        response -= ndi.gaussian_filter(
            raw[0].astype(np.float64),
            sigma=(1, 1),
            order=order,
            mode="reflect",
            truncate=4,
        )
    check(
        receipt,
        "puncta independent Gaussian derivative response",
        np.allclose(
            wb.project.load_array(result["arrays"]["response"]), response, **TOLERANCE
        ),
    )
    for peak in prov["peaks"]:
        y, x = peak["index"]
        check(
            receipt,
            f"puncta peak {peak['label']}: exact raw/response and strict gates",
            matches(peak["raw"], float(raw[0][y, x]))
            and matches(peak["response"], float(response[y, x]))
            and response[y, x] > 200
            and raw[0][y, x] > 1000
            and min(y, x, 63 - y, 63 - x) * 1.24 >= 3.72,
        )
    coords = np.asarray([p["index"] for p in prov["peaks"]], dtype=float)
    if len(coords) > 1:
        distances = (
            np.sqrt(((coords[:, None] - coords[None, :]) ** 2).sum(axis=2)) * 1.24
        )
        check(
            receipt,
            "puncta physical NMS minimum distance",
            bool((distances[np.triu_indices(len(coords), 1)] >= 2.48 - 1e-12).all()),
        )
    check(
        receipt,
        "prespecified colocalisation thresholds equal actual pinned crop pixels",
        raw[0][12, 12] == 168 and raw[1][12, 12] == 103,
        threshold_first=168,
        threshold_second=103,
        crop_index_yx=[12, 12],
    )
    strict = colocal_oracle(raw, 168, 103)
    inclusive = colocal_oracle(raw, 167.5, 102.5)
    check(
        receipt,
        "strict-threshold oracle discriminates inclusion of equality pixels",
        strict["manders_first"] != inclusive["manders_first"]
        and strict["manders_second"] != inclusive["manders_second"],
    )
    for name, ta, tb in (
        ("colocalisation", 168.0, 103.0),
        ("colocalisation-empty-threshold", 65535.0, 65535.0),
    ):
        request = {
            **base,
            "first_channel": 0,
            "second_channel": 1,
            "threshold_first": ta,
            "threshold_second": tb,
            "control": CONTROL,
        }
        result, _ = add_case(
            wb,
            receipt,
            run,
            name,
            "colocalisation_run",
            request,
            {"metrics": colocal_oracle(raw, ta, tb)},
        )
        check(
            receipt,
            f"{name}: exact paired raw arrays",
            np.array_equal(wb.project.load_array(result["arrays"]["image"]), raw[0])
            and np.array_equal(
                wb.project.load_array(result["arrays"]["paired_image"]), raw[1]
            ),
        )
    # An illustrative pixel-edge rectangle matches the 64x64 declared crop exactly.
    annotation = {
        "kind": "rectangle",
        "points": [
            {"x": x, "y": y} for x, y in ((48, 96), (112, 96), (112, 160), (48, 160))
        ],
        "label": "Illustrative QA focus; no biological truth",
        "color": "#ffcc66",
        "z": 8,
        "t": 0,
    }
    annotations = wb.execute(
        "annotate_source",
        {
            "source_id": source["id"],
            "source_sha256": source["sha256"],
            "expected_revision": 0,
            "action": "add",
            "annotation": annotation,
        },
    )
    focus_id = annotations["annotations"][0]["id"]
    assay = {
        "source_id": source["id"],
        "nuclei_channel": 0,
        "signal_channel": 1,
        "z": 8,
        "t": 0,
        "focus_annotation_id": focus_id,
        "background_value": 65535.0,
        "manual_count": 3,
        "segmentation_method": "manual",
        "threshold_manual": 1000.0,
        "background_estimator": "median",
        "exclude_boundary_nuclei": True,
        "config": {
            "nuclear_threshold": 1000.0,
            "segmentation_method": "manual",
            "background_estimator": "median",
            "exclude_boundary_nuclei": True,
            "min_nucleus_area_px": 10,
            "max_nucleus_area_px": 5000,
            "watershed_min_distance_px": 5,
            "endpoint_status": "exploratory",
        },
    }
    total = float(raw[1].astype(np.float64).sum())
    signed = total - 4096 * 65535.0
    oracle = {
        "focus_pixels": 4096,
        "effective_measurement_pixels": 4096,
        "raw_signal_sum_adu": total,
        "background_value_adu": 65535.0,
        "integrated_signal_minus_background_adu": signed,
        "mean_signal_minus_background_adu": signed / 4096,
        "reviewed_nuclei_count": 3,
        "count_mode": "manual_override",
        "field_ratio_integrated_signal_per_accepted_nucleus_adu": signed / 3,
        "endpoint_status": "exploratory",
    }
    before = wb.project.list_results()
    preview = wb.execute("field_assay_preview", assay)
    check(
        receipt,
        "field preview signed integral, explicit illustrative count and no publication",
        matches(preview["summary"], oracle)
        and signed < 0
        and wb.project.list_results() == before,
    )
    result, case = add_case(
        wb,
        receipt,
        run,
        "field-assay-signed",
        "field_assay_run",
        assay,
        {"summary": oracle},
    )
    case["illustration"] = (
        "Background=65535 ADU and manual count=3 are fixed numerical QA choices, not measured cell-free background or biological count."
    )
    mask = np.zeros((512, 512), dtype=bool)
    mask[96:160, 48:112] = True
    check(
        receipt,
        "exact pixel-edge focus raster and manual measurement mask",
        np.array_equal(wb.project.load_array(result["arrays"]["focus_mask"]) > 0, mask)
        and np.array_equal(
            wb.project.load_array(result["arrays"]["effective_mask"]) > 0, mask
        ),
    )
    null_assay = {**assay, "manual_count": 0}
    zero = wb.execute("field_assay_preview", null_assay)
    check(
        receipt,
        "zero illustrative count returns documented empty undefined ratio",
        zero["summary"]["field_ratio_integrated_signal_per_accepted_nucleus_adu"] == ""
        and zero["summary"]["integrated_signal_minus_background_adu"] == signed,
    )
    receipt["field_zero_count_preview"] = {
        "request": null_assay,
        "summary": zero["summary"],
        "undefined_ratio_representation": "Empty string in the existing field-assay summary contract",
    }


def export_simulation(study, receipt, run):
    from loci_engine.research_export import export_research_result
    from loci_engine.research_project import ResearchProject

    copy = run / "SIMULATED-automated-review.loci-study"
    shutil.copytree(study, copy)
    project = ResearchProject(copy)
    receipt["review_gate_simulation"] = {
        "study": str(copy),
        "meaning": "Automated gate simulation, never human scientific review; existing API actor field is human",
    }
    for case in receipt["cases"]:
        result = project.result(case["result"]["id"])
        project.review(result["id"], result["revision_hash"], "reviewed")
        destination = run / (case["name"] + "-export")
        export_research_result(
            project, result["id"], result["revision_hash"], destination
        )
        exported = json.loads((destination / "result.json").read_text())["result"]
        check(
            receipt,
            f"{case['name']}: exact exported identity/provenance",
            exported["revision_hash"] == result["revision_hash"]
            and exported["provenance"] == result["provenance"],
        )
        for name, descriptor in result["arrays"].items():
            array = np.load(destination / f"{name}.npy", allow_pickle=False)
            check(
                receipt,
                f"{case['name']}: exact exported {name}",
                array_sha(array) == case["arrays"][name]["sha256"]
                and str(array.dtype) == descriptor["dtype"]
                and list(array.shape) == descriptor["shape"],
            )
        manifest = json.loads((destination / "manifest.json").read_text())
        check(
            receipt,
            f"{case['name']}: atomic export manifest hashes",
            all(sha(destination / f["name"]) == f["sha256"] for f in manifest["files"]),
        )
        with (destination / "objects.csv").open(newline="") as stream:
            rows = list(csv.DictReader(stream))
        for actual, expected in zip(
            rows,
            case["oracle"].get("measurements", []),
            strict=bool(case["oracle"].get("measurements")),
        ):
            check(
                receipt,
                f"{case['name']}: CSV exact raw statistics label {expected['label']}",
                int(actual["label"]) == expected["label"]
                and all(
                    matches(float(actual[f"intensity:{c}:{stat}"]), value)
                    for c, stats in expected["intensity"].items()
                    for stat, value in stats.items()
                ),
            )
        case["export"] = {
            "destination": str(destination),
            "manifest_sha256": sha(destination / "manifest.json"),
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
        / ".loci/evidence/2026-10-15/publication-readiness/fluorescence-public",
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
        "schema": "loci.public-fluorescence-qualification/v1",
        "status": "running",
        "created_at_utc": datetime.now(timezone.utc).isoformat(),
        "fixed_region": REGION,
        "working_bytes": WORKING_BYTES,
        "oracle_tolerance": TOLERANCE,
        "checks": [],
        "cases": [],
        "failures": [],
        "interpretation": CONTROL,
        "gaps": [
            "Source-engine evidence only; packaged GUI journey remains for the lead.",
            "Object-mask statistics and LoG response are independently checked; puncta watershed/plateau selection is not an independent detector validation.",
            "The fixed real channels are not constant: constant-channel Pearson-null behavior is not exercised.",
            "The source check measures all three channels. The packaged check selects channel 2 alone.",
            "One declared field/crop, no independent biological replicates or human scientific validation.",
        ],
    }
    wb = None
    try:
        receipt["identity"] = identity()
        raw, spacing, names = inspect_inputs(args.fixtures.resolve(), receipt)
        from loci_engine.research_project import ResearchProject
        from loci_engine.workbench import Workbench

        study = run / "Public kidney fluorescence unreviewed QA.loci-study"
        wb = Workbench(
            ResearchProject.create(
                study, "Public kidney fluorescence — unreviewed computational QA"
            )
        )
        source = wb.import_native(
            str(args.fixtures.resolve() / "Kidney fluorescence.ome.tiff")
        )
        receipt.update(gui_study=str(study), source_binding=source)
        cases(wb, source, raw, spacing, names, receipt, run)
        wb.close()
        wb = None
        project = ResearchProject(study)
        for case in receipt["cases"]:
            result = project.result(case["result"]["id"])
            frozen = json.loads((run / case["name"] / "result.json").read_text())
            check(
                receipt,
                f"{case['name']}: cold reopen exact identity/provenance and unreviewed state",
                result == frozen and project.review_state(result["id"]) is None,
            )
            check(
                receipt,
                f"{case['name']}: cold reopen exact numerical arrays",
                all(
                    array_sha(project.load_array(d)) == case["arrays"][n]["sha256"]
                    for n, d in result["arrays"].items()
                ),
            )
        if args.simulate_review_gate:
            export_simulation(study, receipt, run)
        else:
            receipt["gaps"].append(
                "Successful export requires explicit --simulate-review-gate or packaged automated-review QA."
            )
        check(
            receipt,
            "original GUI study remains wholly unreviewed",
            all(project.review_state(r["id"]) is None for r in project.list_results()),
        )
        for file, pin in PINS.items():
            check(
                receipt,
                f"source immutable after quantification/reopen/export: {file}",
                sha(args.fixtures / file) == pin,
            )
        receipt["end_identity"] = identity()
        check(
            receipt,
            "software identity unchanged during run",
            receipt["end_identity"] == receipt["identity"],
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
        subprocess.SubprocessError,
        ET.ParseError,
    ) as exc:
        receipt["status"] = "failed"
        receipt["failures"].append(
            {"error": str(exc), "traceback": traceback.format_exc()}
        )
    finally:
        if wb:
            wb.close()
        receipt["failed_check_count"] = sum(not c["passed"] for c in receipt["checks"])
        receipt["completed_case_count"] = len(receipt["cases"])
        receipt["finished_at_utc"] = datetime.now(timezone.utc).isoformat()
        for case in receipt["cases"]:
            write(run / case["name"] / "case.json", case)
        write(run / "receipt.json", receipt)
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
