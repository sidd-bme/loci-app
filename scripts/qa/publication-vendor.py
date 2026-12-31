#!/usr/bin/env python3
"""Serial, bounded public vendor conversion QA; no downloads or biological claims.

The TIFF/NumPy oracle independently checks decoded arithmetic and persistence,
not vendor decoding: Bio-Formats supplies both the native read and conversion.
Export runs only in a SIMULATED automated-review copy of an unreviewed study.
"""

from __future__ import annotations

import argparse
import hashlib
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


# Reuse QA receipt/export and independent NumPy utilities, never Loci arithmetic.
def helper(name):
    spec = importlib.util.spec_from_file_location(
        name, Path(__file__).with_name(name + ".py")
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


qa = helper("publication-fluorescence")
statistics = helper("publication-processing").statistics

REPO = Path(__file__).resolve().parents[2]
PINS = {
    "czi": "1e19c9c0cf5f067404bc0483c3ff608cc3ddb67dcfb39765ae91b5a50996d29e",
    "nd2": "77c921fa2d3ebce182c261d28790de97d119062e550029b5e501d6200720eb0d",
    "lif": "a4bc49b2fb9f1adf3a66872d01e1450db1d898fc7f4d2386aefa28836c2ec419",
    "czi-palm": "309ba0942eedbed3004adf571cfae146a05cb6e1de4514b3644b07e82f9858c3",
}
JAR_SHA = "c6e60665d53a334b66e4d635340151f403dfe57a64704c573dd4c03b873befb9"
CODEC_ERROR = (
    "The selected Java runtime cannot decode JPEG-XR with this reader. "
    "Choose a compatible Java runtime, or convert with a trusted external reader."
)
CROP = {"x": 50, "y": 60, "width": 32, "height": 24}
REQUEST = {
    "series": 0,
    "c": 0,
    "z": 0,
    "t": 0,
    "crop": CROP,
    "heap_mib": 512,
    "timeout_seconds": 120,
    "max_output_bytes": 16 << 20,
}
RECIPE = {
    "steps": [],
    "segmentation": {
        "method": "components",
        "threshold": 100.0,
        "polarity": "bright",
        "min_size": 0.0,
        "exclude_border": False,
    },
    "measurement_channels": [0],
    "gates": [],
    "working_bytes": 256 << 20,
}


def file_identity(file):
    stat = file.stat()
    return {
        "sha256": qa.sha(file),
        "size_bytes": stat.st_size,
        "mtime_ns": stat.st_mtime_ns,
    }


def choose_crop(original, args, directory, selected, pin):
    """First variable tile in a finite geometric scan, without count optimization."""
    from loci_engine.vendor_conversion import convert_vendor

    candidates = [dict(CROP)]
    # The large CZI plane exceeds the converter's 512 MiB decode bound.
    for fy in (0.5, 0.25, 0.75):
        for fx in (0.5, 0.25, 0.75):
            candidates.append(
                {
                    "x": round((selected["dimensions"]["x"] - 32) * fx),
                    "y": round((selected["dimensions"]["y"] - 24) * fy),
                    "width": 32,
                    "height": 24,
                }
            )
    probes = []
    for index, crop in enumerate(candidates):
        request = {**REQUEST, "crop": crop}
        destination = directory / f"probe-{index:02d}"
        try:
            conversion = convert_vendor(
                original,
                args.jar,
                destination,
                {**request, "crop": tuple(crop.values())},
                args.java,
                expected_source_sha256=pin,
            )
        except RuntimeError as exc:
            probes.append(
                {
                    "crop": crop,
                    "request": request,
                    "error": str(exc),
                    "published": destination.exists(),
                }
            )
            qa.write(directory / "crop-probes.json", probes)
            raise
        pixels = tifffile.imread(destination / "image.ome.tif")
        low, high = float(pixels.min()), float(pixels.max())
        probes.append(
            {
                "crop": crop,
                "minimum": low,
                "maximum": high,
                "pixel_sha256": conversion["artifact"]["pixel_sha256"],
                "variable": low < high,
            }
        )
        qa.write(directory / "crop-probes.json", probes)
        print(f"  probe {index}: crop={crop}, raw range={low}..{high}", flush=True)
        if low < high and bool(np.isfinite(pixels).all()):
            return request, probes
    raise AssertionError(
        "No variable crop in the declared ten-site geometric scan; no additional search attempted"
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--fixtures",
        type=Path,
        required=True,
        help="Verified acquisition directory containing vendor/ and rights/",
    )
    parser.add_argument("--jar", type=Path, required=True)
    parser.add_argument("--java", type=Path, required=True)
    parser.add_argument(
        "--czi-decoder-evidence",
        type=Path,
        help="Preserved exact-runtime ImageInfo stderr for the failed nonzero CZI crop",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=REPO / ".loci/evidence/2026-10-15/publication-readiness/vendor-public",
    )
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    run = args.output / (
        "run-"
        + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
        + "-"
        + uuid.uuid4().hex[:8]
    )
    run.mkdir()
    receipt = {
        "schema": "loci.public-vendor-qualification/v1",
        "status": "running",
        "checks": [],
        "cases": [],
        "inputs": [],
        "unsupported_cases": [],
        "initial_probe_request": REQUEST,
        "recipe_template": RECIPE,
        "gaps": [
            "One scalar crop per file, not whole-file or all-series qualification.",
            "Vendor decoding is Bio-Formats-dependent; the independent oracle checks converted TIFF arithmetic.",
            "Metadata records acquisition labels without assigning biological identity.",
            "Packaged GUI execution belongs to the integration lead.",
        ],
        "review": "SIMULATED automated export gate only, never human scientific approval",
    }
    wb = None
    try:
        from loci_engine.research_export import export_research_result
        from loci_engine.research_project import ResearchProject
        from loci_engine.research_vendor import convert_and_import
        from loci_engine.vendor_conversion import convert_vendor, inspect_vendor
        from loci_engine.workbench import Workbench

        receipt["identity"] = qa.identity()
        receipt["identity"]["script_sha256"] = qa.sha(__file__)
        receipt["identity"]["command"] = [
            sys.executable,
            str(Path(__file__).resolve()),
            *sys.argv[1:],
        ]
        receipt["identity"]["qa_helpers"] = {
            name: qa.sha(Path(__file__).with_name(name + ".py"))
            for name in ("publication-fluorescence", "publication-processing")
        }
        receipt["identity"]["engine_source_files"].update(
            {
                f"engine/src/loci_engine/{name}.py": qa.sha(
                    REPO / f"engine/src/loci_engine/{name}.py"
                )
                for name in ("vendor_conversion", "research_vendor")
            }
        )
        receipt["runtime_inputs"] = {
            "jar": str(args.jar.resolve()),
            "java": str(args.java.resolve()),
            "jar_identity": file_identity(args.jar),
            "java_identity": file_identity(args.java),
        }
        qa.check(receipt, "pinned Bio-Formats 8.5.0 JAR", qa.sha(args.jar) == JAR_SHA)
        study = run / "Public vendor conversion unreviewed QA.loci-study"
        empty = run / "Empty vendor GUI seed.loci-study"
        ResearchProject.create(empty, "Public vendor conversion — automated QA")
        receipt["gui_study"] = str(empty)
        receipt["source_study"] = str(study)
        wb = Workbench(
            ResearchProject.create(study, "Public vendor conversion — unreviewed QA")
        )
        for kind, pin in PINS.items():
            print(f"Inspecting/converting {kind}, serial 32×24 scalar crop", flush=True)
            if kind == "czi-palm":
                additional = args.fixtures / "czi-additional"
                original = additional / "Image 5_PALM_verrechnet.czi"
                acquisition_file = additional / "acquisition-receipt.json"
                raw_acquisition = json.loads(acquisition_file.read_text())
                rights_file = additional / "zenodo-10577621.json"
                primary = json.loads(rights_file.read_text())
                entry = next(f for f in primary["files"] if f["key"] == original.name)
                md5 = hashlib.md5(
                    original.read_bytes(), usedforsecurity=False
                ).hexdigest()
                qa.check(
                    receipt,
                    "czi-palm: exact supplier processed sample identity",
                    raw_acquisition["sha256"] == pin
                    and entry["size"] == raw_acquisition["bytes"] == 3906432
                    and entry["checksum"]
                    == raw_acquisition["supplier_checksum"]
                    == "md5:" + md5
                    and primary["metadata"]["license"]["id"]
                    == raw_acquisition["license"]["id"]
                    == "cc-by-4.0",
                )
                acquisition = {
                    **raw_acquisition,
                    "credit": raw_acquisition["attribution"],
                    "status": "verified_original_bytes",
                }
                rights = {
                    "rights_observation": primary["metadata"]["license"]["id"],
                    "rights_primary_url": raw_acquisition["record"],
                }
            else:
                original = args.fixtures / "vendor" / f"sample.{kind}"
                acquisition_file = (
                    args.fixtures / "continuation-receipts" / f"vendor_{kind}.json"
                )
                acquisition = json.loads(acquisition_file.read_text())
                rights_file = (
                    args.fixtures
                    / "rights"
                    / f"vendor_{kind}"
                    / "verified-primary-metadata.json"
                )
                rights = json.loads(rights_file.read_text())
            before = file_identity(original)
            qa.check(
                receipt,
                f"{kind}: exact verified CC-BY-4.0 input",
                before["sha256"] == pin
                and acquisition["sha256"] == pin
                and acquisition["bytes"] == before["size_bytes"]
                and acquisition["status"] == "verified_original_bytes"
                and rights["rights_observation"] == "cc-by-4.0",
            )
            receipt["inputs"].append(
                {
                    "format": kind,
                    "path": str(original.resolve()),
                    "identity": before,
                    "credit": acquisition["credit"],
                    "licence": "CC-BY-4.0",
                    "rights_url": rights["rights_primary_url"],
                    "rights_sha256": qa.sha(rights_file),
                    "acquisition_receipt_sha256": qa.sha(acquisition_file),
                }
            )
            inspection = inspect_vendor(
                original, args.jar, args.java, heap_mib=512, timeout_seconds=120
            )
            qa.check(
                receipt,
                f"{kind}: inspection identity/runtime",
                inspection["source_sha256"] == pin
                and inspection["runtime"]["bioformats_jar_sha256"] == JAR_SHA
                and inspection["runtime"]["java_sha256"]
                == receipt["runtime_inputs"]["java_identity"]["sha256"],
            )
            selected = inspection["series"][0]
            qa.check(
                receipt,
                f"{kind}: fixed plane/crop fits scalar acquisition",
                selected["samples_per_channel"][0] == 1
                and selected["dimensions"]["x"] >= 82
                and selected["dimensions"]["y"] >= 84,
            )
            directory = run / kind
            directory.mkdir()
            qa.write(directory / "inspection.json", inspection)
            try:
                conversion_request, probes = choose_crop(
                    original, args, directory, selected, pin
                )
            except RuntimeError as exc:
                if kind != "czi" or str(exc) != CODEC_ERROR:
                    raise
                probes = json.loads((directory / "crop-probes.json").read_text())
                qa.check(
                    receipt,
                    "czi: image-bearing crop fails closed without adoption",
                    not probes[-1]["published"]
                    and wb.project.list_sources() == []
                    and before == file_identity(original),
                    error=str(exc),
                )
                blocked = {
                    "name": kind,
                    "status": "unsupported",
                    "request": probes[-1]["request"],
                    "source_sha256": pin,
                    "inspection": inspection,
                    "probes": probes,
                    "error": str(exc),
                    "scope": "Image-bearing scalar conversion not qualified; all-zero corner excluded from positive evidence.",
                }
                if args.czi_decoder_evidence:
                    diagnostic = args.czi_decoder_evidence.read_text()
                    qa.check(
                        receipt,
                        "czi: retained exact JPEG-XR native-link diagnostic",
                        "ome.jxrlib.JXRJNI.new_DecodeContext()" in diagnostic
                        and "UnsatisfiedLinkError" in diagnostic,
                    )
                    blocked["decoder_diagnostic"] = {
                        "path": str(args.czi_decoder_evidence.resolve()),
                        "sha256": qa.sha(args.czi_decoder_evidence),
                        "cause": "Bio-Formats JPEG-XR JNI unavailable in this approved Java21 runtime",
                    }
                receipt["unsupported_cases"].append(blocked)
                receipt["gaps"].append(blocked["scope"])
                continue
            crop = conversion_request["crop"]
            destination = directory / "converted"
            params = {
                "source": str(original),
                "jar": str(args.jar),
                "java": str(args.java),
                "destination": str(destination),
                "request": conversion_request,
                "expected_source_sha256": pin,
            }
            adopted = convert_and_import(wb, params)
            source, conversion = adopted["source"], adopted["conversion"]
            record = json.loads((destination / "provenance.json").read_text())
            qa.check(
                receipt,
                f"{kind}: exact selection and native metadata",
                record["source_series"] == selected
                and conversion["selection"]
                == {
                    "series": 0,
                    "c": 0,
                    "z": 0,
                    "t": 0,
                    "crop_xywh": list(crop.values()),
                }
                and source["derivation"]["record"] == record,
            )
            with tifffile.TiffFile(destination / "image.ome.tif") as tif:
                pixels = tif.series[0].asarray()
                qa.check(
                    receipt,
                    f"{kind}: scalar YX TIFF shape/dtype",
                    tif.series[0].axes == "YX"
                    and pixels.shape == (24, 32)
                    and str(pixels.dtype) == selected["dtype"],
                )
            digest = hashlib.sha256(
                pixels.dtype.str.encode()
                + json.dumps(list(pixels.shape), separators=(",", ":")).encode()
                + pixels.tobytes()
            ).hexdigest()
            qa.check(
                receipt,
                f"{kind}: exact decoded pixel hash and finite min/max",
                digest == conversion["artifact"]["pixel_sha256"]
                and bool(np.isfinite(pixels).all())
                and float(pixels.min())
                == conversion["artifact"]["numeric_summary"]["minimum"]
                and float(pixels.max())
                == conversion["artifact"]["numeric_summary"]["maximum"],
            )
            selection = {
                "x": 0,
                "y": 0,
                "width": 32,
                "height": 24,
                "c": 0,
                "z": 0,
                "t": 0,
                "level": 0,
            }
            low, high = float(pixels.min()), float(pixels.max())
            threshold = low + (high - low) / 2
            recipe = {
                **RECIPE,
                "segmentation": {**RECIPE["segmentation"], "threshold": threshold},
            }
            qa.check(
                receipt,
                f"{kind}: nonconstant pixels and frozen midpoint threshold",
                low < threshold < high,
                minimum=low,
                maximum=high,
                threshold=threshold,
            )
            request = {
                "source_id": source["id"],
                "selection": selection,
                "recipe": recipe,
            }
            summary = wb.execute("run_recipe", request)["result"]
            result = wb.project.result(summary["id"])
            labels, _ = ndi.label(
                pixels > threshold, structure=ndi.generate_binary_structure(2, 1)
            )
            calibration = conversion["artifact"]["calibration"]
            # Native OME uses the micro sign; result geometry canonicalizes it to um.
            unit = (
                {"µm": "um", "μm": "um"}.get(calibration["unit"], calibration["unit"])
                if calibration
                else "px"
            )
            spacing = calibration["spacing"][-2:] if calibration else [1, 1]
            oracle = {
                "measurements": statistics(
                    labels, {"Channel 0": pixels}, float(np.prod(spacing)), "YX", unit
                )
            }
            actual_rows = result["provenance"]["measurements"]
            # Channel labels are immutable acquisition metadata; use the actual recorded key,
            # independently verify its raw acquisition index before comparing arithmetic.
            names = result["provenance"]["recipe"]["measurement_channels"]
            qa.check(
                receipt, f"{kind}: exact scalar raw measurement channel", names == [0]
            )
            if actual_rows:
                raw_name = next(iter(actual_rows[0]["intensity"]))
                qa.check(
                    receipt,
                    f"{kind}: preserved native acquisition channel name",
                    raw_name == f"1: {selected['channel_names'][0]}",
                )
                oracle = {
                    "measurements": statistics(
                        labels, {raw_name: pixels}, float(np.prod(spacing)), "YX", unit
                    )
                }
            qa.check(
                receipt,
                f"{kind}: independent threshold components/raw statistics",
                qa.matches(actual_rows, oracle["measurements"])
                and np.array_equal(
                    wb.project.load_array(result["arrays"]["labels"]), labels
                )
                and np.array_equal(
                    wb.project.load_array(result["arrays"]["image"]), pixels
                ),
            )
            qa.check(
                receipt,
                f"{kind}: result/source conversion binding",
                result["provenance"]["source_derivation"] == source["derivation"]
                and result["source_sha256"]
                == source["sha256"]
                == qa.sha(destination / "image.ome.tif")
                and qa.sha(destination / "provenance.json")
                == conversion["provenance"]["sha256"],
            )
            blocked = directory / "unreviewed-must-not-exist"
            try:
                export_research_result(
                    wb.project, result["id"], result["revision_hash"], blocked
                )
            except ValueError as exc:
                qa.check(
                    receipt,
                    f"{kind}: unreviewed export fails closed",
                    not blocked.exists(),
                    error=str(exc),
                )
            else:
                raise AssertionError("Unreviewed export succeeded")
            try:
                convert_vendor(
                    original,
                    args.jar,
                    destination,
                    {**conversion_request, "crop": tuple(crop.values())},
                    args.java,
                    expected_source_sha256=pin,
                )
            except RuntimeError as exc:
                qa.check(
                    receipt,
                    f"{kind}: conversion refuses overwrite",
                    "already exists" in str(exc)
                    and qa.sha(destination / "image.ome.tif") == source["sha256"],
                    error=str(exc),
                )
            else:
                raise AssertionError("Existing conversion was overwritten")
            qa.check(
                receipt,
                f"{kind}: original bytes/stat immutable",
                before == file_identity(original),
            )
            case = {
                "name": kind,
                "input_filename": original.name,
                "sample_scope": "Vendor-supplied processed PALM sample; no biological accuracy claim."
                if kind == "czi-palm"
                else "Declared public native scalar crop.",
                "request": conversion_request,
                "crop_selection": {
                    "policy": "Initial crop, then centre-first 3×3 geometric sites; first finite nonconstant tile wins. No count optimization.",
                    "probes": probes,
                    "threshold_policy": "Strict bright foreground above frozen raw-range midpoint.",
                },
                "inspection": inspection,
                "source": source,
                "conversion": conversion,
                "recipe_request": request,
                "result": summary,
                "oracle": oracle,
                "original_identity": before,
                "pixel_mapping": {
                    "derived_xy_to_selected_native_xy": [
                        [1, 0, crop["x"]],
                        [0, 1, crop["y"]],
                        [0, 0, 1],
                    ],
                    "meaning": "No resizing, projection or merging; original physical origin is not asserted.",
                },
                "arrays": {
                    n: {
                        "sha256": qa.array_sha(wb.project.load_array(d)),
                        "descriptor": d,
                    }
                    for n, d in result["arrays"].items()
                },
            }
            qa.write(directory / "result.json", result)
            receipt["cases"].append(case)
        wb.close()
        wb = None
        project = ResearchProject(study)
        for case in receipt["cases"]:
            result = project.result(case["result"]["id"])
            qa.check(
                receipt,
                f"{case['name']}: cold reopen exact result and arrays",
                result == json.loads((run / case["name"] / "result.json").read_text())
                and all(
                    qa.array_sha(project.load_array(d)) == case["arrays"][n]["sha256"]
                    for n, d in result["arrays"].items()
                ),
            )
        qa.export_simulation(study, receipt, run)
        qa.check(
            receipt,
            "original study wholly unreviewed",
            all(project.review_state(r["id"]) is None for r in project.list_results()),
        )
        receipt["status"] = (
            "passed-with-gaps" if receipt["unsupported_cases"] else "passed"
        )
    except Exception:  # noqa: BLE001 - record failure evidence and return nonzero
        receipt["status"] = "failed"
        receipt["error"] = traceback.format_exc()
    finally:
        if wb:
            wb.close()
        receipt["completed_case_count"] = len(receipt["cases"])
        receipt["passed_check_count"] = sum(c["passed"] for c in receipt["checks"])
        receipt["failed_check_count"] = sum(not c["passed"] for c in receipt["checks"])
        qa.write(run / "receipt.json", receipt)
        print(
            json.dumps(
                {
                    "status": receipt["status"],
                    "receipt": str(run / "receipt.json"),
                    "checks": receipt["passed_check_count"],
                    "cases": receipt["completed_case_count"],
                }
            ),
            flush=True,
        )
    return 0 if receipt["status"] in {"passed", "passed-with-gaps"} else 1


if __name__ == "__main__":
    sys.exit(main())
