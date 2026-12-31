"""Regression tests for N-02 (authoritative viewer target verify) and N-07 (2D viewport speed)."""

from __future__ import annotations

import base64
import io
import json
import time
from pathlib import Path

import numpy as np
import pytest
import tifffile
from PIL import Image

from loci_engine import viewer_image
from loci_engine.native_image import NativeImageSession
from loci_engine.research_project import ResearchProject
from loci_engine.research_rpc import dispatch_research
from loci_engine.viewer_display import ResolvedChannelDisplay, render_channel_composite
from loci_engine.viewer_image import viewer_tile
from loci_engine.workbench import Workbench


def _decode_data_url(data_url: str) -> np.ndarray:
    prefix = "data:image/png;base64,"
    assert data_url.startswith(prefix)
    raw = base64.b64decode(data_url[len(prefix) :])
    with Image.open(io.BytesIO(raw)) as im:
        return np.asarray(im.convert("RGB"))


def test_n07_hidden_and_all_hidden_channels_skip_disk_reads_and_preserve_validation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    tif_path = tmp_path / "three_ch.ome.tif"
    rng = np.random.default_rng(7)
    arr = rng.integers(0, 4096, size=(3, 64, 64), dtype=np.uint16)
    tifffile.imwrite(
        tif_path,
        arr,
        ome=True,
        metadata={
            "axes": "CYX",
            "PhysicalSizeX": 0.5,
            "PhysicalSizeXUnit": "µm",
            "PhysicalSizeY": 0.5,
            "PhysicalSizeYUnit": "µm",
            "Channel": {"Name": ["Ch0", "Ch1", "Ch2"]},
        },
    )
    with NativeImageSession(str(tif_path)) as session:
        read_channels: list[int] = []
        orig_read = NativeImageSession.read_region

        def tracked_read(self, sel):
            if self is session:
                read_channels.append(sel.c)
            return orig_read(self, sel)

        monkeypatch.setattr(NativeImageSession, "read_region", tracked_read)

        channels_mixed = [
            {
                "channel": 0,
                "visible": False,
                "low": 0.0,
                "high": 4095.0,
                "gamma": 1.0,
                "color": "#ff0000",
                "opacity": 1.0,
            },
            {
                "channel": 1,
                "visible": True,
                "low": 0.0,
                "high": 4095.0,
                "gamma": 1.2,
                "color": "#00ff00",
                "opacity": 0.8,
            },
            {
                "channel": 2,
                "visible": True,
                "low": 0.0,
                "high": 4095.0,
                "gamma": 1.0,
                "color": "#0000ff",
                "opacity": 0.0,
            },
        ]
        # Normal tile reads ONLY channel 1 (skips visible=False ch 0 and opacity=0 ch 2).
        tile = viewer_tile(
            session,
            {
                "source_id": "src-1",
                "selection": {"x": 0, "y": 0, "width": 64, "height": 64, "t": 0, "z": 0, "c": 0},
                "channels": channels_mixed,
            },
        )
        assert read_channels == [1]

        # Exact decoded RGB parity vs full composite oracle.
        expected = render_channel_composite(
            {0: arr[0], 1: arr[1], 2: arr[2]},
            [
                ResolvedChannelDisplay(
                    0, 0.0, 4095.0, 1.0, (1.0, 0.0, 0.0), 1.0, False, "r", "g", "c", "o", "v"
                ),
                ResolvedChannelDisplay(
                    1, 0.0, 4095.0, 1.2, (0.0, 1.0, 0.0), 0.8, True, "r", "g", "c", "o", "v"
                ),
                ResolvedChannelDisplay(
                    2, 0.0, 4095.0, 1.0, (0.0, 0.0, 1.0), 0.0, True, "r", "g", "c", "o", "v"
                ),
            ],
        )
        np.testing.assert_array_equal(_decode_data_url(tile["image"]), expected)

        # Overview tile ALSO skips hidden & zero-opacity channels.
        read_channels.clear()
        ov = viewer_tile(
            session,
            {
                "source_id": "src-1",
                "overview": True,
                "t": 0,
                "z": 0,
                "max_edge": 64,
                "channels": channels_mixed,
            },
        )
        assert read_channels == [1]
        np.testing.assert_array_equal(_decode_data_url(ov["image"]), expected)

        # All-hidden channels read ZERO pixels and produce exact black canvas...
        read_channels.clear()
        all_hidden = [{**c, "visible": False} for c in channels_mixed]
        black_tile = viewer_tile(
            session,
            {
                "source_id": "src-1",
                "selection": {"x": 0, "y": 0, "width": 64, "height": 64, "t": 0, "z": 0, "c": 0},
                "channels": all_hidden,
            },
        )
        assert read_channels == []
        np.testing.assert_array_equal(
            _decode_data_url(black_tile["image"]), np.zeros((64, 64, 3), dtype=np.uint8)
        )

        # ...yet editing the source on disk STILL fails closed on all-hidden!
        tif_path.write_bytes(b"changed")
        with pytest.raises(Exception, match="changed|stat|identity"):
            viewer_tile(
                session,
                {
                    "source_id": "src-1",
                    "overview": True,
                    "t": 0,
                    "z": 0,
                    "max_edge": 64,
                    "channels": all_hidden,
                },
            )


def test_n07_raw_overview_lru_reuses_plane_across_lut_edits_and_fails_closed_on_source_change(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    tif_path = tmp_path / "large_single.ome.tif"
    rng = np.random.default_rng(11)
    arr = rng.integers(0, 65535, size=(600, 600), dtype=np.uint16)
    tifffile.imwrite(
        tif_path,
        arr,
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
    cache_root = tmp_path / "study_cache"
    cache_root.mkdir()
    with NativeImageSession(str(tif_path)) as session:
        read_count = 0
        orig_read = NativeImageSession.read_region

        def counted_read(self, sel):
            nonlocal read_count
            if self is session:
                read_count += 1
            return orig_read(self, sel)

        monkeypatch.setattr(NativeImageSession, "read_region", counted_read)

        # First overview samples tiles (600x600 with 512px tiles = 4 reads).
        first = viewer_tile(
            session,
            {
                "source_id": "src-2",
                "overview": True,
                "t": 0,
                "z": 0,
                "max_edge": 256,
                "channels": [
                    {
                        "channel": 0,
                        "visible": True,
                        "low": 0.0,
                        "high": 65535.0,
                        "gamma": 1.0,
                        "color": "#ffffff",
                        "opacity": 1.0,
                    }
                ],
            },
            cache_root=cache_root,
        )
        assert read_count == 4

        # Rapid LUT edits (gamma, min/max, color) hit raw overview LRU with ZERO disk reads!
        read_count = 0
        lut_edited = viewer_tile(
            session,
            {
                "source_id": "src-2",
                "overview": True,
                "t": 0,
                "z": 0,
                "max_edge": 256,
                "channels": [
                    {
                        "channel": 0,
                        "visible": True,
                        "low": 5000.0,
                        "high": 45000.0,
                        "gamma": 1.6,
                        "color": "#00ffcc",
                        "opacity": 0.9,
                    }
                ],
            },
            cache_root=cache_root,
        )
        assert read_count == 0
        assert lut_edited["image"] != first["image"]

        # Exact pixel parity vs fresh uncached session!
        with NativeImageSession(str(tif_path)) as fresh_session:
            fresh_lut = viewer_tile(
                fresh_session,
                {
                    "source_id": "src-2",
                    "overview": True,
                    "t": 0,
                    "z": 0,
                    "max_edge": 256,
                    "channels": [
                        {
                            "channel": 0,
                            "visible": True,
                            "low": 5000.0,
                            "high": 45000.0,
                            "gamma": 1.6,
                            "color": "#00ffcc",
                            "opacity": 0.9,
                        }
                    ],
                },
            )
            np.testing.assert_array_equal(
                _decode_data_url(lut_edited["image"]), _decode_data_url(fresh_lut["image"])
            )

        # Source change on disk invalidates raw overview LRU and fails closed!
        tif_path.write_bytes(b"replaced")
        with pytest.raises(Exception, match="changed|stat|identity"):
            viewer_tile(
                session,
                {
                    "source_id": "src-2",
                    "overview": True,
                    "t": 0,
                    "z": 0,
                    "max_edge": 256,
                    "channels": [
                        {
                            "channel": 0,
                            "visible": True,
                            "low": 1000.0,
                            "high": 40000.0,
                            "gamma": 1.3,
                            "color": "#ffffff",
                            "opacity": 1.0,
                        }
                    ],
                },
            )


def test_n07_lossless_png_compress_level_1_pixel_parity():
    rng = np.random.default_rng(19)
    rgb = rng.integers(0, 256, size=(256, 256, 3), dtype=np.uint8)
    t0 = time.perf_counter()
    fast = viewer_image._png_bytes(rgb)
    _ = time.perf_counter() - t0
    buf = io.BytesIO()
    Image.fromarray(rgb).save(buf, format="PNG", optimize=False, compress_level=6)
    default_png = buf.getvalue()
    with Image.open(io.BytesIO(fast)) as im_fast, Image.open(io.BytesIO(default_png)) as im_def:
        np.testing.assert_array_equal(np.asarray(im_fast), np.asarray(im_def))


def test_n02_verify_view_target_authoritative_check_on_viewer_rpc(tmp_path: Path):
    store = tmp_path / "tiny.ome.zarr"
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

    study = tmp_path / "study_n02"
    wb = Workbench(ResearchProject.create(study, "N02 Study"))
    try:
        src = wb.import_native(str(store))
    finally:
        wb.close()

    good_target = {
        "source_id": src["id"],
        "source_sha256": src["sha256"],
        "result_id": None,
        "result_revision_hash": None,
    }
    channels = [
        {
            "channel": 0,
            "visible": True,
            "low": 0.0,
            "high": 1024.0,
            "gamma": 1.0,
            "color": "#ffffff",
            "opacity": 1.0,
        }
    ]
    # Valid target succeeds for both research_execute and research_zarr_display_tiles.
    out = dispatch_research(
        "research_execute",
        {
            "project": str(study),
            "operation": "viewer_tile",
            "request": {
                "source_id": src["id"],
                "overview": True,
                "t": 0,
                "z": 0,
                "max_edge": 32,
                "channels": channels,
            },
            "verify_view_target": good_target,
        },
    )
    assert out["source_sha256"] == src["sha256"]

    batch = dispatch_research(
        "research_zarr_display_tiles",
        {
            "project": str(study),
            "request": {
                "source_id": src["id"],
                "source_sha256": src["sha256"],
                "channels": channels,
                "selections": [
                    {
                        "x": 0,
                        "y": 0,
                        "width": 16,
                        "height": 16,
                        "t": 0,
                        "z": 0,
                        "c": 0,
                        "level": 0,
                    },
                    {
                        "x": 16,
                        "y": 0,
                        "width": 16,
                        "height": 16,
                        "t": 0,
                        "z": 0,
                        "c": 0,
                        "level": 0,
                    },
                ],
            },
            "verify_view_target": good_target,
        },
    )
    assert len(batch["tiles"]) == 2

    # Stale source sha256 or stale result revision fails closed BEFORE decoding pixels!
    with pytest.raises(ValueError, match="source is stale"):
        dispatch_research(
            "research_execute",
            {
                "project": str(study),
                "operation": "viewer_tile",
                "request": {
                    "source_id": src["id"],
                    "overview": True,
                    "t": 0,
                    "z": 0,
                    "max_edge": 32,
                    "channels": channels,
                },
                "verify_view_target": {**good_target, "source_sha256": "0" * 64},
            },
        )
    with pytest.raises(ValueError, match="result is stale"):
        dispatch_research(
            "research_execute",
            {
                "project": str(study),
                "operation": "viewer_tile",
                "request": {
                    "source_id": src["id"],
                    "overview": True,
                    "t": 0,
                    "z": 0,
                    "max_edge": 32,
                    "channels": channels,
                },
                "verify_view_target": {
                    **good_target,
                    "result_id": "1" * 32,
                    "result_revision_hash": "2" * 64,
                },
            },
        )
