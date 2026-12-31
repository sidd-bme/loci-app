"""Regression tests for N-10 (fused tiled publication & artifact quota) and N-09 (binary 3D)."""

from __future__ import annotations

import base64
import hashlib
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest
import tifffile

from loci_engine.research_project import ResearchProject
from loci_engine.research_tiled_store import (
    ObjectTableWriter,
    TiledArrayWriter,
    label_value_hash,
)
from loci_engine.workbench import Workbench


def _build_tiled_fixtures(project: ResearchProject, height: int, width: int, tile_size: int = 32):
    img = np.arange(height * width, dtype=np.uint16).reshape(height, width)
    labels = np.zeros((height, width), dtype=np.uint32)
    labels[2:10, 2:10] = 1
    labels[36:44, 36:44] = 2
    labels[2:10, 36:44] = 3

    img_writer = TiledArrayWriter(project, (height, width), "uint16", tile_size=tile_size)
    lbl_writer = TiledArrayWriter(project, (height, width), "uint32", tile_size=tile_size)
    for y in range(0, height, tile_size):
        for x in range(0, width, tile_size):
            img_writer.write(y, x, img[y : y + tile_size, x : x + tile_size])
            lbl_writer.write(y, x, labels[y : y + tile_size, x : x + tile_size])
    img_desc = img_writer.finish()
    lbl_desc = lbl_writer.finish()

    rows = []
    for lbl in (1, 2, 3):
        ys, xs = np.nonzero(labels == lbl)
        vals = img[ys, xs]
        rows.append(
            {
                "label": lbl,
                "voxel_count": int(len(ys)),
                "measure": float(len(ys)),
                "measure_kind": "area",
                "measure_unit": "pixel^2",
                "centroid_index": [float(ys.mean()), float(xs.mean())],
                "index_axes": "YX",
                "centroid_world_xyz": [float(xs.mean()), float(ys.mean()), 0.0],
                "world_frame": "image",
                "distance_unit": "pixel",
                "bbox_start": [int(ys.min()), int(xs.min())],
                "bbox_stop_exclusive": [int(ys.max()) + 1, int(xs.max()) + 1],
                "principal_rms_radii": [1.0, 1.0, 0.0],
                "touches_crop_border": False,
                "intensity": {
                    "1: Signal": {
                        "mean": float(vals.mean()),
                        "sum": float(vals.sum()),
                        "min": float(vals.min()),
                        "max": float(vals.max()),
                        "std_population": float(vals.std()),
                    }
                },
                "nearest_centroid_distance": 10.0,
            }
        )
    table_writer = ObjectTableWriter(project)
    for row in rows:
        table_writer.append(row)
    table_desc = table_writer.finalize()
    return img_desc, lbl_desc, table_desc


def test_tiled_writes_detect_in_place_growth_of_unreferenced_artifacts(tmp_path):
    project = ResearchProject.create(tmp_path / "quota", "Tile quota")
    orphan = project.arrays / "orphan"
    orphan.write_bytes(b"x")
    tile = np.zeros((32, 32), dtype=np.uint16)
    writer = TiledArrayWriter(project, (32, 64), "uint16", tile_size=32)
    writer.write(0, 0, tile)
    project.meta["disk_budget_bytes"] = project.artifact_bytes_used() + tile.nbytes + 4096
    orphan.write_bytes(b"xx")
    with pytest.raises(ValueError, match="artifact budget reached"):
        writer.write(0, 32, tile)


def test_n10_save_tiled_result_fuses_label_passes_and_keeps_exact_quota_and_tamper_abort(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    tif_path = tmp_path / "tiled.ome.tif"
    tifffile.imwrite(
        tif_path,
        np.zeros((64, 64), dtype=np.uint16),
        ome=True,
        metadata={"axes": "YX", "Channel": {"Name": ["Signal"]}},
    )
    wb = Workbench(ResearchProject.create(tmp_path / "study_n10", "N10 Tiled"))
    try:
        src = wb.import_native(str(tif_path))
        img_desc, lbl_desc, table_desc = _build_tiled_fixtures(wb.project, 64, 64, tile_size=32)
        expected_hash = label_value_hash(wb.project, lbl_desc)

        assert wb.project.artifact_bytes_used() == sum(
            path.stat().st_size for path in wb.project.arrays.iterdir() if path.is_file()
        )

        # Count load_array + verify_array calls on label tiles during save_tiled_result!
        lbl_shas = {t["artifact"]["sha256"] for t in lbl_desc["tiles"]}
        lbl_loads = 0
        lbl_verifies = 0
        orig_load = wb.project.load_array
        orig_verify = wb.project.verify_array

        def tracked_load(art):
            nonlocal lbl_loads
            if art["sha256"] in lbl_shas:
                lbl_loads += 1
            return orig_load(art)

        def tracked_verify(art):
            nonlocal lbl_verifies
            if art["sha256"] in lbl_shas:
                lbl_verifies += 1
            return orig_verify(art)

        monkeypatch.setattr(wb.project, "load_array", tracked_load)
        monkeypatch.setattr(wb.project, "verify_array", tracked_verify)

        saved = wb.project.save_tiled_result(
            source_id=src["id"],
            kind="large-components",
            arrays={"image": img_desc, "labels": lbl_desc},
            provenance={
                "geometry": {
                    "axes": "YX",
                    "unit": "pixel",
                    "frame": "image",
                    "affine": [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]],
                },
                "selection": {
                    "level": 0,
                    "t": 0,
                    "c": 0,
                    "z": 0,
                    "x": 0,
                    "y": 0,
                    "width": 64,
                    "height": 64,
                },
                "runtime": {"engine": "test"},
                "measurement_basis": "raw-selected-channel-values-on-result-grid",
                "segmentation": {"method": "components"},
            },
            object_table=table_desc,
            label_sha256=expected_hash,
        )
        assert saved["label_sha256"] == expected_hash
        # 4 label tiles -> 1 fused load per tile (4 loads, 0 redundant verify_array calls!).
        assert lbl_loads == len(lbl_desc["tiles"])
        assert lbl_verifies == 0

        # Tampering 1 byte of a label tile still aborts publication atomically!
        tamper_sha = lbl_desc["tiles"][0]["artifact"]["sha256"]
        tamper_path = wb.project.arrays / f"{tamper_sha}.npy"
        raw = tamper_path.read_bytes()
        tamper_path.write_bytes(raw[:-1] + bytes([raw[-1] ^ 1]))
        with pytest.raises(ValueError, match="hash/size|integrity"):
            wb.project.save_tiled_result(
                source_id=src["id"],
                kind="large-components",
                arrays={"image": img_desc, "labels": lbl_desc},
                provenance={
                    "geometry": {
                        "axes": "YX",
                        "unit": "pixel",
                        "frame": "image",
                        "affine": [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]],
                    },
                    "selection": {
                    "level": 0,
                    "t": 0,
                    "c": 0,
                    "z": 0,
                    "x": 0,
                    "y": 0,
                    "width": 64,
                    "height": 64,
                },
                    "runtime": {"engine": "test"},
                    "measurement_basis": "raw-selected-channel-values-on-result-grid",
                    "segmentation": {"method": "components"},
                },
                object_table=table_desc,
                label_sha256=expected_hash,
            )
    finally:
        wb.close()


def test_n09_worker_framed_binary_volume_matches_base64_byte_for_byte(tmp_path: Path):
    """Spawn real worker subprocess and verify LOCIBIN1 binary transport parity vs JSON/base64."""
    vol = (np.arange(8 * 24 * 32, dtype=np.uint16) * 7).reshape(8, 24, 32)
    tif_path = tmp_path / "vol3d.ome.tif"
    tifffile.imwrite(
        tif_path,
        vol,
        ome=True,
        metadata={
            "axes": "ZYX",
            "PhysicalSizeX": 0.5,
            "PhysicalSizeXUnit": "µm",
            "PhysicalSizeY": 0.5,
            "PhysicalSizeYUnit": "µm",
            "PhysicalSizeZ": 1.0,
            "PhysicalSizeZUnit": "µm",
            "Channel": {"Name": ["DAPI"]},
        },
    )
    study = tmp_path / "study_n09"
    wb = Workbench(ResearchProject.create(study, "N09 Volume"))
    try:
        src = wb.import_native(str(tif_path))
    finally:
        wb.close()

    req_body = {
        "source_id": src["id"],
        "t": 0,
        "channel_indices": [0],
        "target_long_axis": 32,
        "focus_region_xyzxyz": [4, 19, 4, 15, 1, 5],
        "max_decoded_bytes": 16 * 1024**2,
    }
    proc = subprocess.Popen(
        [sys.executable, "-m", "loci_engine.worker"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    assert proc.stdin and proc.stdout
    try:
        # 1. Legacy JSON/base64 request (no binary: true flag)
        proc.stdin.write(
            (
                json.dumps(
                    {
                        "id": "b64-1",
                        "method": "research_execute",
                        "params": {
                            "project": str(study),
                            "operation": "viewer_volume",
                            "request": req_body,
                        },
                    }
                )
                + "\n"
            ).encode("utf-8")
        )
        proc.stdin.flush()
        b64_line = proc.stdout.readline().decode("utf-8")
        b64_resp = json.loads(b64_line)["result"]
        ctx_b64_bytes = base64.b64decode(b64_resp["context"]["data_base64"])
        foc_b64_bytes = base64.b64decode(b64_resp["focus"]["data_base64"])

        # 2. Framed binary LOCIBIN1 request (binary: true)
        proc.stdin.write(
            (
                json.dumps(
                    {
                        "id": "bin-2",
                        "method": "research_execute",
                        "params": {
                            "project": str(study),
                            "operation": "viewer_volume",
                            "request": req_body,
                        },
                        "binary": True,
                    }
                )
                + "\n"
            ).encode("utf-8")
        )
        proc.stdin.flush()
        magic = proc.stdout.readline().decode("ascii").strip()
        assert magic.startswith("LOCIBIN1 ")
        _, hdr_len_s, bin_len_s = magic.split(" ")
        hdr_bytes = proc.stdout.read(int(hdr_len_s))
        bin_bytes = proc.stdout.read(int(bin_len_s))
        hdr = json.loads(hdr_bytes.decode("utf-8"))
        assert hdr["id"] == "bin-2"
        parts = {
            tuple(p["path"]): bin_bytes[p["offset"] : p["offset"] + p["length"]]
            for p in hdr["_binary_parts"]
        }

        ctx_bin = parts[("context", "data_bytes")]
        foc_bin = parts[("focus", "data_bytes")]
        assert ctx_bin == ctx_b64_bytes
        assert foc_bin == foc_b64_bytes
        assert hashlib.sha256(ctx_bin).hexdigest() == b64_resp["context"]["data_sha256"]
        assert hashlib.sha256(foc_bin).hexdigest() == b64_resp["focus"]["data_sha256"]
        assert "data_base64" not in hdr["result"]["context"]
        assert "data_base64" not in hdr["result"]["focus"]
    finally:
        proc.stdin.close()
        proc.wait(timeout=10)
