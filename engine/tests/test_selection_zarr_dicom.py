"""Regression tests for C-06 (quantitative selection) and C-07 (Zarr units & DICOM polarity)."""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pytest
import SimpleITK as sitk
import tifffile

from loci_engine.medical_image import MedicalImageError, inspect_medical, read_medical
from loci_engine.ome_zarr import SPATIAL_UNITS_TO_MICROMETRES
from loci_engine.quantitative import Geometry, segment_scalar
from loci_engine.research_project import ResearchProject
from loci_engine.workbench import Workbench, display_scalar
from loci_engine.zarr_adapter import ZarrAdapter


def _write_zarr_v2_store(root: Path, *, unit: str, scale_xy: float, trans_xy: float) -> Path:
    """Create a minimal valid OME-NGFF 0.4 / Zarr v2 2-level store with given spatial unit."""
    root.mkdir(parents=True, exist_ok=True)
    (root / ".zgroup").write_text(json.dumps({"zarr_format": 2}), encoding="utf-8")
    axes = [
        {"name": "c", "type": "channel"},
        {"name": "y", "type": "space", "unit": unit},
        {"name": "x", "type": "space", "unit": unit},
    ]
    datasets = [
        {
            "path": "0",
            "coordinateTransformations": [
                {"type": "scale", "scale": [1.0, scale_xy, scale_xy]},
                {"type": "translation", "translation": [0.0, trans_xy, trans_xy * 2.0]},
            ],
        },
        {
            "path": "1",
            "coordinateTransformations": [
                {"type": "scale", "scale": [1.0, scale_xy * 2.0, scale_xy * 2.0]},
                {"type": "translation", "translation": [0.0, trans_xy, trans_xy * 2.0]},
            ],
        },
    ]
    zattrs = {
        "multiscales": [
            {
                "version": "0.4",
                "name": "sample",
                "axes": axes,
                "datasets": datasets,
            }
        ]
    }
    (root / ".zattrs").write_text(json.dumps(zattrs), encoding="utf-8")
    for level_name, shape in (("0", (1, 16, 20)), ("1", (1, 8, 10))):
        lvl = root / level_name
        lvl.mkdir()
        arr = np.zeros(shape, dtype=np.uint16)
        arr[0, 2:6, 3:7] = 500
        (lvl / ".zarray").write_text(
            json.dumps(
                {
                    "zarr_format": 2,
                    "shape": list(shape),
                    "chunks": list(shape),
                    "dtype": "<u2",
                    "compressor": None,
                    "fill_value": 0,
                    "order": "C",
                    "filters": None,
                }
            ),
            encoding="utf-8",
        )
        (lvl / "0.0.0").write_bytes(arr.tobytes())
    return root


def _write_dicom_polarity_series(
    root: Path,
    *,
    name: str,
    photometric: str,
    dtype: type[np.integer],
    slope: int,
    intercept: int,
    mixed_photometric: bool = False,
    mixed_pixel_rep: bool = False,
) -> tuple[Path, ...]:
    folder = root / name
    folder.mkdir()
    paths: list[Path] = []
    for z in range(2):
        cur_dtype = np.uint16 if (mixed_pixel_rep and z == 1) else dtype
        if cur_dtype == np.int16:
            pixels = (
                int(intercept)
                + int(slope) * np.arange(16, dtype=np.int16).reshape(4, 4)
                + np.int16(z * 100)
            ).astype(np.int16)
        else:
            pixels = (
                np.arange(16, dtype=np.uint16).reshape(4, 4) * 10 + np.uint16(z * 100)
            ).astype(np.uint16)
        img = sitk.GetImageFromArray(pixels)
        img.SetSpacing((1.0, 1.0))
        tags = {
            "0008|0016": "1.2.840.10008.5.1.4.1.1.2",
            "0008|0018": f"1.2.826.0.1.3680043.8.498.9.{z + 1}",
            "0008|0060": "CT",
            "0020|000e": "1.2.826.0.1.3680043.8.498.8.1",
            "0020|0032": f"0\\0\\{z * 2.0}",
            "0020|0037": "1\\0\\0\\0\\1\\0",
            "0020|0052": "1.2.826.0.1.3680043.8.498.7.1",
            "0028|0002": "1",
            "0028|0004": "MONOCHROME2",
            "0028|0030": "1.0\\1.0",
            "0028|1052": str(intercept),
            "0028|1053": str(slope),
        }
        for k, v in tags.items():
            img.SetMetaData(k, v)
        p = folder / f"s{z}.dcm"
        writer = sitk.ImageFileWriter()
        writer.SetFileName(str(p))
        writer.KeepOriginalImageUIDOn()
        writer.Execute(img)
        target_pm = "MONOCHROME2" if (mixed_photometric and z == 1) else photometric
        if target_pm != "MONOCHROME2":
            raw = p.read_bytes()
            assert b"MONOCHROME2" in raw
            p.write_bytes(raw.replace(b"MONOCHROME2", target_pm.encode("ascii"), 1))
        paths.append(p)
    return tuple(paths)


def test_c06_quantitative_selection_rejects_ambiguous_scope_and_uses_full_level0(tmp_path):
    """Lead's 3x1100x1320 OME-TIFF probe: preview stays bounded; quantitative refuses
    omitted Z and partial crops, and resolves full level-0 plane without 1024^2 truncation."""
    data = np.zeros((1, 1, 3, 1100, 1320), dtype=np.uint16)
    # Place a bright object OUTSIDE the 1024x1024 top-left box (at y=1050, x=1200) on Z=0!
    data[0, 0, 0, 1040:1060, 1190:1210] = 900
    ome_path = tmp_path / "probe_3x1100x1320.ome.tif"
    tifffile.imwrite(ome_path, data, ome=True, metadata={"axes": "TCZYX"})

    wb = Workbench(ResearchProject.create(tmp_path / "study", "Selection Scope Study"))
    try:
        source = wb.import_native(str(ome_path))

        # Preview defaults remain bounded (1024x1024, mid-Z=1) for viewport speed.
        preview_sel = wb.selection(source["id"], {"c": 0})
        assert preview_sel["z"] == 1
        assert (preview_sel["width"], preview_sel["height"]) == (1024, 1024)

        # Quantitative selection MUST fail closed when Z is omitted on a multi-Z stack.
        with pytest.raises(ValueError, match="Multi-Z stacks require an explicit z"):
            wb.quantitative_selection(source["id"], {"c": 0})
        with pytest.raises(ValueError, match="Multi-Z stacks require an explicit z"):
            wb.execute(
                "run_recipe",
                {
                    "source_id": source["id"],
                    "selection": {"c": 0},
                    "recipe": {"segmentation": {"method": "components", "threshold": 200}},
                },
            )

        # Partial crop MUST fail closed in quantitative mode.
        with pytest.raises(ValueError, match="all of x, y, width, and height"):
            wb.quantitative_selection(source["id"], {"c": 0, "z": 0, "x": 10})

        # Explicit Z with omitted crop resolves the FULL 1320x1100 level-0 plane!
        quant_sel = wb.quantitative_selection(source["id"], {"c": 0, "z": 0})
        assert quant_sel == {
            "x": 0,
            "y": 0,
            "width": 1320,
            "height": 1100,
            "z": 0,
            "t": 0,
            "c": 0,
            "level": 0,
        }

        # Preview-to-run parity: both see the exact same full-plane scope and find the object
        # at (y=1040..1060, x=1190..1210) that 1024^2 cropping previously lost!
        recipe_req = {
            "source_id": source["id"],
            "selection": {"c": 0, "z": 0},
            "recipe": {
                "segmentation": {"method": "components", "threshold": 200},
                "working_bytes": 256 * 1024**2,
            },
        }
        validated = wb.execute("validate_recipe", recipe_req)
        previewed = wb.execute("preview_recipe", recipe_req)
        saved = wb.execute("run_recipe", recipe_req)
        assert validated["selection"] == quant_sel
        assert previewed["object_count"] == 1
        assert saved["result"]["object_count"] == 1
        assert saved["result"]["selection"] == quant_sel
    finally:
        wb.close()


def test_c06_and_c07_ome_zarr_angstrom_centimeter_units_and_multilevel_selection(tmp_path):
    """C-07: ZarrAdapter shares OME-Zarr angstrom/centimeter factors incl. translation.
    C-06: Multi-level OME-Zarr requires explicit level in quantitative mode."""
    for unit, scale_xy, trans_xy in (("angstrom", 5000.0, 10000.0), ("centimeter", 0.0002, 0.001)):
        factor = SPATIAL_UNITS_TO_MICROMETRES[unit]
        store_path = _write_zarr_v2_store(
            tmp_path / f"sample_{unit}.zarr",
            unit=unit,
            scale_xy=scale_xy,
            trans_xy=trans_xy,
        )
        adapter = ZarrAdapter(str(store_path))
        cal = adapter.metadata.physical_calibration
        assert cal is not None
        assert cal.unit == "um"
        assert np.allclose(cal.spacing, (scale_xy * factor, scale_xy * factor))

        geom = adapter.geometry(
            {"level": 0, "x": 3, "y": 2, "width": 10, "height": 8, "z": 0, "t": 0, "c": 0},
            volume=False,
        )
        assert geom.unit == "um"
        affine = np.asarray(geom.affine)
        assert np.isclose(affine[0, 0], scale_xy * factor)
        assert np.isclose(affine[1, 1], scale_xy * factor)
        # X origin = (2*trans_xy + scale_xy * 3) * factor; Y = (trans_xy + scale_xy * 2) * factor
        assert np.isclose(affine[0, 3], (trans_xy * 2.0 + scale_xy * 3) * factor)
        assert np.isclose(affine[1, 3], (trans_xy + scale_xy * 2) * factor)

        wb = Workbench(ResearchProject.create(tmp_path / f"study_{unit}", f"Zarr {unit}"))
        try:
            source = wb.import_native(str(store_path))
            # Multi-level Zarr: preview uses coarsest level (1); quantitative refuses omission.
            assert wb.selection(source["id"], {"c": 0})["level"] == 1
            with pytest.raises(ValueError, match="explicit pyramid level"):
                wb.quantitative_selection(source["id"], {"c": 0})
            # Explicit level=0 resolves full 20x16 plane and measures calibrated area accurately.
            saved = wb.execute(
                "run_recipe",
                {
                    "source_id": source["id"],
                    "selection": {"level": 0, "c": 0},
                    "recipe": {"segmentation": {"method": "components", "threshold": 100}},
                },
            )
            assert saved["result"]["selection"]["width"] == 20
            assert saved["result"]["selection"]["height"] == 16
            expected_area = 16 * (scale_xy * factor) ** 2
            assert np.isclose(saved["measurements"][0]["measure"], expected_area)
            assert saved["measurements"][0]["measure_unit"] == "um^2"
        finally:
            wb.close()


@pytest.mark.parametrize(
    ("dtype", "slope", "intercept", "expected_rep"),
    [
        (np.int16, 2, -1024, "signed"),
        (np.uint16, 1, 0, "unsigned"),
        (np.uint16, 2, -100, "unsigned"),
    ],
)
def test_c07_dicom_monochrome1_signed_and_unsigned_no_double_invert_and_provenance(
    tmp_path, dtype, slope, intercept, expected_rep
):
    """GDCMImageIO already reverses the decoded ramp for MONOCHROME1 (both signed & unsigned).
    Verify no double-inversion, consistent display/threshold semantics, and explicit provenance."""
    m2_paths = _write_dicom_polarity_series(
        tmp_path,
        name=f"m2_{dtype.__name__}_{slope}",
        photometric="MONOCHROME2",
        dtype=dtype,
        slope=slope,
        intercept=intercept,
    )
    m1_paths = _write_dicom_polarity_series(
        tmp_path,
        name=f"m1_{dtype.__name__}_{slope}",
        photometric="MONOCHROME1",
        dtype=dtype,
        slope=slope,
        intercept=intercept,
    )

    insp_m2 = inspect_medical(m2_paths)
    insp_m1 = inspect_medical(m1_paths)
    assert insp_m2.series["photometric_interpretation"] == "MONOCHROME2"
    assert "decoder_polarity_inversion" not in insp_m2.series
    assert insp_m1.series["photometric_interpretation"] == "MONOCHROME1"
    assert insp_m1.series["decoder_polarity_inversion"] is True
    assert insp_m1.series["pixel_representation"] == expected_rep

    vol_m2 = read_medical(m2_paths)
    vol_m1 = read_medical(m1_paths)
    # MONOCHROME2 increases monotonically along the ramp; GDCM already reversed MONOCHROME1.
    ramp_m2 = vol_m2.array[0].ravel()
    ramp_m1 = vol_m1.array[0].ravel()
    assert np.all(np.diff(ramp_m2) > 0)
    assert np.all(np.diff(ramp_m1) < 0)

    # Display mapping preserves GDCM monotonic direction (no double-inversion):
    # pixel 0 is darkest in MONOCHROME2 and brightest in MONOCHROME1.
    disp_m2, _ = display_scalar(vol_m2.array[0])
    disp_m1, _ = display_scalar(vol_m1.array[0])
    assert disp_m2[0, 0, 0] < disp_m2[-1, -1, 0]
    assert disp_m1[0, 0, 0] > disp_m1[-1, -1, 0]

    # Threshold semantics match the decoded GDCM values (bright selects high decoded values).
    mid_m1 = float(np.median(vol_m1.array[0]))
    plane_geom = Geometry("YX", vol_m1.geometry.affine, vol_m1.geometry.unit, vol_m1.geometry.frame)
    labels_bright, _ = segment_scalar(
        vol_m1.array[0],
        plane_geom,
        {"method": "components", "threshold": mid_m1, "polarity": "bright"},
    )
    assert labels_bright[0, 0] > 0 and labels_bright[-1, -1] == 0

    # Quantitative recipe provenance clearly identifies transformed MONOCHROME1 data.
    wb = Workbench(ResearchProject.create(tmp_path / f"med_{dtype.__name__}_{slope}", "DICOM"))
    try:
        src = wb.project.register_medical_source([str(p) for p in m1_paths], name="m1-series")
        saved = wb.execute(
            "run_recipe",
            {
                "source_id": src["id"],
                "selection": {"z": 0},
                "recipe": {
                    "segmentation": {
                        "method": "components",
                        "threshold": mid_m1,
                        "polarity": "bright",
                    }
                },
            },
        )
        rec = wb.project.result(saved["result"]["id"])
        assert rec["provenance"]["dicom_series"]["photometric_interpretation"] == "MONOCHROME1"
        assert rec["provenance"]["dicom_series"]["decoder_polarity_inversion"] is True
        assert (
            rec["provenance"]["measurement_basis"]
            == "dicom-monochrome1-gdcm-inverted-values-on-result-grid"
        )
    finally:
        wb.close()


def test_c07_dicom_guards_mixed_polarity_and_mixed_pixel_representation(tmp_path):
    mixed_pm = _write_dicom_polarity_series(
        tmp_path,
        name="mixed_pm",
        photometric="MONOCHROME1",
        dtype=np.uint16,
        slope=1,
        intercept=0,
        mixed_photometric=True,
    )
    with pytest.raises(MedicalImageError, match="mixed photometric"):
        inspect_medical(mixed_pm)

    mixed_rep = _write_dicom_polarity_series(
        tmp_path,
        name="mixed_rep",
        photometric="MONOCHROME2",
        dtype=np.int16,
        slope=1,
        intercept=0,
        mixed_pixel_rep=True,
    )
    with pytest.raises(MedicalImageError, match="mixed pixel representations"):
        inspect_medical(mixed_rep)
