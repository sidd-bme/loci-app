"""Regression tests for N-01 (Zarr/medical ADR-0006 nav), N-14 (single-pass OME-TIFF), N-04."""

from __future__ import annotations

import json
import os
from pathlib import Path

import numpy as np
import pytest
import SimpleITK as sitk
import tifffile

from loci_engine import medical_image, native_image, research_project
from loci_engine.native_image import NativeSelection
from loci_engine.research_project import ResearchProject
from loci_engine.viewer_image import viewer_histogram, viewer_tile
from loci_engine.viewer_medical import MedicalViewerSession
from loci_engine.workbench import Workbench
from loci_engine.zarr_adapter import ZarrAdapter


def _write_minimal_zarr(root: Path) -> Path:
    store = root / "sample.ome.zarr"
    (store / "0").mkdir(parents=True)
    (store / ".zgroup").write_text(json.dumps({"zarr_format": 2}), encoding="utf-8")
    (store / ".zattrs").write_text(
        json.dumps(
            {
                "multiscales": [
                    {
                        "version": "0.4",
                        "axes": [
                            {"name": "y", "type": "space", "unit": "micrometer"},
                            {"name": "x", "type": "space", "unit": "micrometer"},
                        ],
                        "datasets": [
                            {
                                "path": "0",
                                "coordinateTransformations": [
                                    {"type": "scale", "scale": [0.5, 0.5]}
                                ],
                            }
                        ],
                    }
                ]
            }
        ),
        encoding="utf-8",
    )
    arr = np.arange(32 * 32, dtype="<u2").reshape(32, 32)
    (store / "0" / ".zarray").write_text(
        json.dumps(
            {
                "zarr_format": 2,
                "shape": [32, 32],
                "chunks": [32, 32],
                "dtype": "<u2",
                "compressor": None,
                "fill_value": 0,
                "order": "C",
                "filters": None,
            }
        ),
        encoding="utf-8",
    )
    (store / "0" / "0.0").write_bytes(arr.tobytes())
    return store


def test_population_zarr_reuses_only_an_unchanged_verified_inventory(tmp_path, monkeypatch):
    store = _write_minimal_zarr(tmp_path)
    wb = Workbench(ResearchProject.create(tmp_path / "study", "Navigation"))
    try:
        source = wb.import_native(str(store))
        fetch = wb.project.source
        strict = []

        def track(source_id, **options):
            if options.get("verify"):
                strict.append(source_id)
            return fetch(source_id, **options)

        monkeypatch.setattr(wb.project, "source", track)
        for _ in range(3):
            wb.project.verify_source_identity(source["id"])
        assert strict == [source["id"]]
        chunk = store / "0" / "0.0"
        chunk.write_bytes(bytes(chunk.stat().st_size))
        with pytest.raises(ValueError, match="changed|unavailable|mismatch"):
            wb.project.verify_source_identity(source["id"])
        assert strict == [source["id"], source["id"]]
    finally:
        wb.close()


def test_n01_zarr_cached_overview_and_histogram_use_full_inventory_not_verify_strict(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    store = _write_minimal_zarr(tmp_path)
    adapter = ZarrAdapter(str(store))
    try:
        cache_dir = tmp_path / "cache"
        cache_dir.mkdir()
        strict_calls = 0
        orig_strict = adapter.verify_strict

        def counted_strict():
            nonlocal strict_calls
            strict_calls += 1
            return orig_strict()

        monkeypatch.setattr(adapter, "verify_strict", counted_strict)
        req = {
            "source_id": "zarr-1",
            "overview": True,
            "t": 0,
            "z": 0,
            "max_edge": 32,
            "channels": [
                {
                    "channel": 0,
                    "visible": True,
                    "low": 0.0,
                    "high": 1024.0,
                    "gamma": 1.0,
                    "color": "#ffffff",
                    "opacity": 1.0,
                }
            ],
        }
        # First call populates cache; second call hits cache; histogram runs identity check.
        viewer_tile(adapter, req, cache_root=cache_dir)
        viewer_tile(adapter, req, cache_root=cache_dir)
        viewer_histogram(adapter, {"source_id": "zarr-1", "t": 0, "z": 0, "c": 0, "bins": 16})
        assert strict_calls == 0

        # Modifying a nested chunk file (even with unchanged root directory mtime!) fails closed.
        chunk = store / "0" / "0.0"
        root_stat = store.stat()
        chunk.write_bytes(bytes(32 * 32 * 2))
        os.utime(store, ns=(root_stat.st_atime_ns, root_stat.st_mtime_ns))
        with pytest.raises(Exception, match="changed"):
            viewer_tile(adapter, req, cache_root=cache_dir)
    finally:
        adapter.close()


def test_n01_medical_nhdr_detached_payload_and_histogram_use_stat_identity_and_catch_edits(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    raw_file = tmp_path / "payload.raw"
    nhdr_file = tmp_path / "volume.nhdr"
    values = np.arange(4 * 16 * 16, dtype="<u2").reshape(4, 16, 16)
    raw_file.write_bytes(values.tobytes())
    nhdr_file.write_text(
        "NRRD0005\n"
        "type: unsigned short\n"
        "dimension: 3\n"
        "space: left-posterior-superior\n"
        "sizes: 16 16 4\n"
        "space directions: (0.5,0,0) (0,0.5,0) (0,0,1.0)\n"
        'space units: "mm" "mm" "mm"\n'
        "space origin: (0,0,0)\n"
        "endian: little\n"
        "encoding: raw\n"
        "data file: payload.raw\n",
        encoding="ascii",
    )
    session = MedicalViewerSession(nhdr_file)
    hash_calls = 0
    orig_hash = medical_image._hash_files

    def counted_hash(*args, **kwargs):
        nonlocal hash_calls
        hash_calls += 1
        return orig_hash(*args, **kwargs)

    monkeypatch.setattr(medical_image, "_hash_files", counted_hash)

    # Read-only navigation uses stat-verified-session (0 full file hashes!)
    region = session.read_region(
        NativeSelection(x=0, y=0, width=16, height=16, z=1, budget_bytes=1024 * 1024)
    )
    assert region.integrity_mode == "stat-verified-session"
    np.testing.assert_array_equal(region.pixels, values[1])
    cache_dir = tmp_path / "med_cache"
    cache_dir.mkdir()
    tile_req = {
        "source_id": "med-1",
        "overview": True,
        "t": 0,
        "z": 0,
        "max_edge": 16,
        "channels": [
            {
                "channel": 0,
                "visible": True,
                "low": 0.0,
                "high": 1024.0,
                "gamma": 1.0,
                "color": "#ffffff",
                "opacity": 1.0,
            }
        ],
    }
    viewer_tile(session, tile_req, cache_root=cache_dir)
    viewer_tile(session, tile_req, cache_root=cache_dir)
    viewer_histogram(session, {"source_id": "med-1", "t": 0, "z": 0, "c": 0, "bins": 16})
    assert hash_calls == 0

    # Strict scientific boundary still runs full hash!
    session.verify_strict()
    assert hash_calls == 1

    # Editing ONLY the detached payload file (not the .nhdr header!) fails closed immediately!
    hdr_stat = nhdr_file.stat()
    raw_file.write_bytes((values + 1).astype("<u2").tobytes())
    os.utime(nhdr_file, ns=(hdr_stat.st_atime_ns, hdr_stat.st_mtime_ns))
    with pytest.raises(Exception, match="changed|identity"):
        viewer_tile(session, tile_req, cache_root=cache_dir)
    with pytest.raises(Exception, match="changed|identity"):
        session.read_region(
            NativeSelection(x=0, y=0, width=16, height=16, z=1, budget_bytes=1024 * 1024)
        )


def test_n14_ome_tiff_source_verify_hashes_once_and_preserves_checks(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    tif_path = tmp_path / "sample.ome.tif"
    img = np.arange(32 * 32, dtype=np.uint16).reshape(32, 32)
    tifffile.imwrite(
        tif_path,
        img,
        ome=True,
        metadata={
            "axes": "YX",
            "PhysicalSizeX": 0.5,
            "PhysicalSizeXUnit": "µm",
            "PhysicalSizeY": 0.5,
            "PhysicalSizeYUnit": "µm",
            "Channel": {"Name": ["DAPI"]},
        },
    )
    wb = Workbench(ResearchProject.create(tmp_path / "study", "N14 Study"))
    try:
        src = wb.import_native(str(tif_path))

        stable_calls = 0
        native_calls = 0
        orig_stable = research_project._sha256_file_stable
        orig_native = native_image._sha256

        def counted_stable(*args, **kwargs):
            nonlocal stable_calls
            stable_calls += 1
            return orig_stable(*args, **kwargs)

        def counted_native(*args, **kwargs):
            nonlocal native_calls
            native_calls += 1
            return orig_native(*args, **kwargs)

        monkeypatch.setattr(research_project, "_sha256_file_stable", counted_stable)
        monkeypatch.setattr(native_image, "_sha256", counted_native)

        rec = wb.project.source(src["id"], verify=True)
        assert rec["sha256"] == src["sha256"]
        assert stable_calls == 0
        assert native_calls == 1

        # Cancellation check still propagates.
        def cancel():
            raise RuntimeError("cancelled-check")

        with pytest.raises(RuntimeError, match="cancelled-check"):
            wb.project.source(src["id"], verify=True, check=cancel)

        # Size/content modification still fails closed with exact error.
        tif_path.write_bytes(b"corrupted")
        with pytest.raises(ValueError, match="Registered source changed"):
            wb.project.source(src["id"], verify=True)
    finally:
        wb.close()


def test_n04_population_navigation_warm_reads_zero_hashes_and_strict_fallback_on_change(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    tif_path = tmp_path / "pop.ome.tif"
    img = np.zeros((32, 32), dtype=np.uint16)
    img[2:8, 2:8] = 500
    img[14:20, 14:20] = 800
    tifffile.imwrite(
        tif_path,
        img,
        ome=True,
        metadata={
            "axes": "YX",
            "PhysicalSizeX": 0.5,
            "PhysicalSizeXUnit": "µm",
            "PhysicalSizeY": 0.5,
            "PhysicalSizeYUnit": "µm",
            "Channel": {"Name": ["Signal"]},
        },
    )
    wb = Workbench(ResearchProject.create(tmp_path / "study_pop", "N04 Study"))
    try:
        src = wb.import_native(str(tif_path))
        run = wb.run_recipe(
            {
                "source_id": src["id"],
                "selection": {"level": 0, "t": 0, "c": 0, "z": 0},
                "recipe": {
                    "steps": [],
                    "segmentation": {"method": "components", "threshold": 200, "min_size": 4},
                },
            }
        )
        res = run["result"]

        native_hashes = 0
        orig_native = native_image._sha256

        def counted_native(*args, **kwargs):
            nonlocal native_hashes
            native_hashes += 1
            return orig_native(*args, **kwargs)

        monkeypatch.setattr(native_image, "_sha256", counted_native)

        # Cold population_query verifies once (start caches stat identity; end is warm hit!).
        q1 = wb.execute(
            "population_query",
            {"result_id": res["id"], "revision_hash": res["revision_hash"], "offset": 0},
        )
        assert q1["total_count"] == 2
        assert native_hashes == 1

        # Warm navigation (selection, sort, locate) reads 0 full-file SHA-256 passes!
        native_hashes = 0
        q2 = wb.execute(
            "population_query",
            {
                "result_id": res["id"],
                "revision_hash": res["revision_hash"],
                "offset": 0,
                "selected_label": q1["rows"][0]["label"],
            },
        )
        assert q2["query_sha256"] != q1["query_sha256"]
        loc = wb.execute(
            "population_locate",
            {
                "result_id": res["id"],
                "revision_hash": res["revision_hash"],
                "label": q1["rows"][0]["label"],
            },
        )
        assert len(loc["point_index"]) == 2
        assert native_hashes == 0

        # Editing source on disk immediately triggers fallback strict check and fails closed!
        tif_path.write_bytes(b"tampered source")
        with pytest.raises(ValueError, match="Registered source changed"):
            wb.execute(
                "population_query",
                {"result_id": res["id"], "revision_hash": res["revision_hash"], "offset": 0},
            )
    finally:
        wb.close()


def test_n01_dicom_series_stat_identity_catches_single_slice_change(tmp_path: Path):
    """DICOM series identity checks every slice file, never just the parent directory timestamp."""
    dicom_dir = tmp_path / "dicom"
    dicom_dir.mkdir()
    writer = sitk.ImageFileWriter()
    writer.KeepOriginalImageUIDOn()
    paths = []
    for i in range(3):
        arr = np.full((16, 16), 100 + i * 20, dtype=np.int16)
        img = sitk.GetImageFromArray(arr)
        img.SetSpacing((1.0, 1.0))
        img.SetOrigin((0.0, 0.0))
        img.SetMetaData("0008|0060", "CT")
        img.SetMetaData("0020|000d", "1.2.826.0.1.3680043.8.498.1")
        img.SetMetaData("0020|000e", "1.2.826.0.1.3680043.8.498.2")
        img.SetMetaData("0008|0018", f"1.2.826.0.1.3680043.8.498.3.{i + 1}")
        img.SetMetaData("0020|0013", str(i + 1))
        img.SetMetaData("0020|0032", f"0\\0\\{float(i * 2)}")
        img.SetMetaData("0020|0037", "1\\0\\0\\0\\1\\0")
        img.SetMetaData("0028|0030", "1.0\\1.0")
        img.SetMetaData("0018|0050", "2.0")
        img.SetMetaData("0028|1052", "0")
        img.SetMetaData("0028|1053", "1")
        out = dicom_dir / f"slice_{i:02d}.dcm"
        writer.SetFileName(str(out))
        writer.Execute(img)
        paths.append(out)

    session = MedicalViewerSession(paths)
    session.validate_source()
    # Edit slice 1 while preserving directory mtime.
    dir_st = dicom_dir.stat()
    raw = paths[1].read_bytes()
    paths[1].write_bytes(raw[:-1] + bytes([raw[-1] ^ 1]))
    os.utime(dicom_dir, ns=(dir_st.st_atime_ns, dir_st.st_mtime_ns))
    with pytest.raises(ValueError, match="changed"):
        session.validate_source()
