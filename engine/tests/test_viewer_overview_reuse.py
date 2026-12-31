"""Focused tests for bounded decode reuse across overview sampling and defaults."""

from __future__ import annotations

import base64
import io
import os
from dataclasses import replace
from pathlib import Path

import numpy as np
import pytest
import tifffile
from PIL import Image, ImageCms

import loci_engine.native_image as native_module
from loci_engine.native_image import (
    NativeImageError,
    NativeImageSession,
    NativeReadBudgetError,
    NativeSelection,
    NativeSourceChangedError,
)
from loci_engine.viewer_display import render_adjusted_source_rgb
from loci_engine.viewer_image import ViewerImageError, viewer_defaults, viewer_tile


def _decode_data_url(data_url: str) -> np.ndarray:
    prefix = "data:image/png;base64,"
    assert data_url.startswith(prefix)
    raw = base64.b64decode(data_url[len(prefix) :])
    with Image.open(io.BytesIO(raw)) as image:
        return np.asarray(image).copy()


def _expected_indices(length: int, output: int) -> np.ndarray:
    if output == length:
        return np.arange(length, dtype=np.int64)
    return np.rint(np.linspace(0, length - 1, output)).astype(np.int64)


def _srgb_icc() -> bytes:
    return ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()


@pytest.mark.parametrize("fmt", ["png", "jpeg"])
def test_ordinary_rgb_defaults_and_overview_decode_once_with_exact_parity(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, fmt: str
) -> None:
    height, width = 1200, 1400
    yy, xx = np.mgrid[:height, :width]
    pixels = np.stack(
        ((xx * 3) % 256, (yy * 5) % 256, ((xx + yy) * 2) % 256),
        axis=-1,
    ).astype(np.uint8)
    icc = _srgb_icc()
    path = tmp_path / f"sample.{fmt}"
    if fmt == "png":
        Image.fromarray(pixels, mode="RGB").save(path, compress_level=1, icc_profile=icc)
    else:
        Image.fromarray(pixels, mode="RGB").save(path, quality=90, icc_profile=icc)

    # Read back ground truth from the encoded file (JPEG is lossy).
    with Image.open(path) as ref:
        stored_truth = np.asarray(ref).copy()

    pil_opens = 0
    icc_applies = 0
    orig_open = Image.open
    orig_apply = ImageCms.applyTransform

    def counted_open(*args: object, **kwargs: object):
        nonlocal pil_opens
        pil_opens += 1
        return orig_open(*args, **kwargs)

    def counted_apply(*args: object, **kwargs: object):
        nonlocal icc_applies
        icc_applies += 1
        return orig_apply(*args, **kwargs)

    with NativeImageSession(path) as session:
        session_icc = session.display_icc()
        assert session_icc == icc
        monkeypatch.setattr(Image, "open", counted_open)
        monkeypatch.setattr(ImageCms, "applyTransform", counted_apply)

        defaults = viewer_defaults(session, {"source_id": "src-rgb", "auto": True})
        assert pil_opens == 1
        assert icc_applies == 0

        overview = viewer_tile(
            session,
            {
                "source_id": "src-rgb",
                "overview": True,
                "t": 0,
                "z": 0,
                "c": 0,
                "channels": defaults["channels"],
                "max_edge": 1024,
            },
            embedded_icc=session_icc,
        )
        # Overview reuses the sampled stored-RGB plane from defaults(auto=True).
        assert pil_opens == 1
        assert icc_applies == 1

        # Subsequent LUT edit on the same session performs zero file decodes.
        edited_channels = [
            {**defaults["channels"][0], "low": 16.0, "high": 220.0, "gamma": 1.4}
        ]
        edited = viewer_tile(
            session,
            {
                "source_id": "src-rgb",
                "overview": True,
                "t": 0,
                "z": 0,
                "c": 0,
                "channels": edited_channels,
                "max_edge": 1024,
            },
            embedded_icc=session_icc,
        )
        assert pil_opens == 1
        assert icc_applies == 2

        # Exact sampled index, percentile range, and ICC+LUT pixel parity.
        out_w, out_h = overview["width"], overview["height"]
        xs = _expected_indices(width, out_w)
        ys = _expected_indices(height, out_h)
        sampled_truth = stored_truth[np.ix_(ys, xs)]
        # Independent order statistics for the shared RGB envelope. The
        # gradients span the full range so the 2x gain limit is inactive.
        ordered = np.sort(sampled_truth.reshape(-1, 3), axis=0)
        tail = len(ordered) // 1000
        low, high = int(ordered[tail].min()), int(ordered[-1 - tail].max())
        assert defaults["channels"][0]["low"] == low
        assert defaults["channels"][0]["high"] == high
        outside = (sampled_truth < low) | (sampled_truth > high)
        assert defaults["basis"]["clipped_pixels"] == np.count_nonzero(outside.any(axis=-1))
        expected_overview = render_adjusted_source_rgb(
            sampled_truth,
            session.metadata.rgb_color_policy,
            low=defaults["channels"][0]["low"],
            high=defaults["channels"][0]["high"],
            gamma=1.0,
            embedded_icc=session_icc,
        )
        expected_edited = render_adjusted_source_rgb(
            sampled_truth,
            session.metadata.rgb_color_policy,
            low=16.0,
            high=220.0,
            gamma=1.4,
            embedded_icc=session_icc,
        )
        np.testing.assert_array_equal(_decode_data_url(overview["image"]), expected_overview)
        np.testing.assert_array_equal(_decode_data_url(edited["image"]), expected_edited)


@pytest.mark.parametrize("dtype", [np.uint8, np.uint16])
def test_ordinary_scalar_png_defaults_and_overview_decode_once_with_exact_parity(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, dtype: type[np.unsignedinteger]
) -> None:
    height, width = 1100, 1300
    yy, xx = np.mgrid[:height, :width]
    if dtype is np.uint8:
        pixels = ((xx + 3 * yy) % 256).astype(np.uint8)
    else:
        pixels = ((xx * 29 + yy * 17) % 65536).astype(np.uint16)
    path = tmp_path / f"scalar_{dtype.__name__}.png"
    Image.fromarray(pixels).save(path, compress_level=1)

    pil_opens = 0
    orig_open = Image.open

    def counted_open(*args: object, **kwargs: object):
        nonlocal pil_opens
        pil_opens += 1
        return orig_open(*args, **kwargs)

    with NativeImageSession(path) as session:
        monkeypatch.setattr(Image, "open", counted_open)

        defaults = viewer_defaults(session, {"source_id": "src-scalar", "auto": True})
        assert pil_opens == 1

        overview = viewer_tile(
            session,
            {
                "source_id": "src-scalar",
                "overview": True,
                "t": 0,
                "z": 0,
                "c": 0,
                "channels": defaults["channels"],
                "max_edge": 1024,
            },
        )
        assert pil_opens == 1

        out_w, out_h = overview["width"], overview["height"]
        xs = _expected_indices(width, out_w)
        ys = _expected_indices(height, out_h)
        sampled = pixels[np.ix_(ys, xs)]
        assert defaults["channels"][0]["low"] == float(sampled.min())
        assert defaults["channels"][0]["high"] == float(sampled.max())

    # Compare against a fresh cold overview on the same settings.
    with NativeImageSession(path) as fresh:
        fresh_overview = viewer_tile(
            fresh,
            {
                "source_id": "src-scalar",
                "overview": True,
                "t": 0,
                "z": 0,
                "c": 0,
                "channels": defaults["channels"],
                "max_edge": 1024,
            },
        )
        np.testing.assert_array_equal(
            _decode_data_url(overview["image"]),
            _decode_data_url(fresh_overview["image"]),
        )


@pytest.mark.parametrize("rowsperstrip", [16, 1200])
@pytest.mark.parametrize("photometric", ["minisblack", "rgb"])
def test_stripped_compressed_tiff_decodes_each_strip_once_across_defaults_and_overview(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    rowsperstrip: int,
    photometric: str,
) -> None:
    height, width = 1200, 1400
    yy, xx = np.mgrid[:height, :width]
    if photometric == "minisblack":
        pixels = ((xx * 13 + yy * 7) % 65536).astype(np.uint16)
    else:
        pixels = np.stack(
            ((xx * 3) % 256, (yy * 5) % 256, ((xx + yy) * 2) % 256),
            axis=-1,
        ).astype(np.uint8)
    path = tmp_path / f"stripped_{photometric}_{rowsperstrip}.tif"
    tifffile.imwrite(
        path,
        pixels,
        photometric=photometric,
        compression="zlib",
        rowsperstrip=rowsperstrip,
    )
    expected_strips = (height + rowsperstrip - 1) // rowsperstrip

    seg_reads = 0
    orig_fh_read = tifffile.FileHandle.read

    def counted_fh_read(self, n: int = -1):
        nonlocal seg_reads
        data = orig_fh_read(self, n)
        seg_reads += 1
        return data

    with NativeImageSession(path) as session:
        # Warm TIFF tag parsing isn't counted; only segment reads during sampling.
        monkeypatch.setattr(tifffile.FileHandle, "read", counted_fh_read)
        defaults = viewer_defaults(session, {"source_id": "src-tif", "auto": True})
        after_defaults = seg_reads
        # FileHandle.read also parses IFD tags (~10-15 reads on TiffFile open);
        # strip reads stay near 1x expected_strips rather than 3x horizontal tiles.
        assert after_defaults < expected_strips + 25

        overview = viewer_tile(
            session,
            {
                "source_id": "src-tif",
                "overview": True,
                "t": 0,
                "z": 0,
                "c": 0,
                "channels": defaults["channels"],
                "max_edge": 1024,
            },
        )
        # Reuses raw overview from defaults(auto=True): zero additional TIFF reads.
        assert seg_reads == after_defaults

    # Verify exact pixel parity against a fresh cold session with cache disabled.
    with NativeImageSession(path) as fresh:
        cold = viewer_tile(
            fresh,
            {
                "source_id": "src-tif",
                "overview": True,
                "t": 0,
                "z": 0,
                "c": 0,
                "channels": defaults["channels"],
                "max_edge": 1024,
            },
        )
        np.testing.assert_array_equal(
            _decode_data_url(overview["image"]),
            _decode_data_url(cold["image"]),
        )


def test_aligned_tiled_tiff_does_not_cache_unshared_tiles(tmp_path: Path) -> None:
    pixels = np.arange(1024 * 1024, dtype=np.uint16).reshape(1024, 1024)
    path = tmp_path / "tiled_256.tif"
    tifffile.imwrite(path, pixels, tile=(256, 256), compression="zlib")
    with NativeImageSession(path) as session, tifffile.TiffFile(path) as tif:
        cache = native_module._TiffSegmentCache()
        for y0 in (0, 512):
            for x0 in (0, 512):
                sel = NativeSelection(x=x0, y=y0, width=512, height=512)
                arr, _, _ = native_module._read_tiff_segments(
                    tif, session.metadata, sel, cache
                )
                np.testing.assert_array_equal(arr, pixels[y0 : y0 + 512, x0 : x0 + 512])
                assert cache.total_bytes == 0


def test_ordinary_region_reader_enforces_identity_budget_and_expiry(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "ordinary.png"
    other = tmp_path / "other.png"
    pixels = np.arange(64 * 80 * 3, dtype=np.uint32).reshape(64, 80, 3) % 256
    Image.fromarray(pixels.astype(np.uint8), mode="RGB").save(path)
    Image.fromarray(((pixels + 1) % 256).astype(np.uint8), mode="RGB").save(other)

    # 1. Budget rejection happens BEFORE any Image.open.
    opens = 0
    orig_open = Image.open

    def counted_open(*args: object, **kwargs: object):
        nonlocal opens
        opens += 1
        return orig_open(*args, **kwargs)

    with NativeImageSession(path) as session:
        monkeypatch.setattr(Image, "open", counted_open)
        with session.region_reader() as read_region:
            with pytest.raises(NativeReadBudgetError):
                read_region(NativeSelection(x=0, y=0, width=16, height=16, budget_bytes=1024))
            assert opens == 0

            # Valid reads decode once and return exact slices.
            r1 = read_region(NativeSelection(x=0, y=0, width=32, height=32))
            r2 = read_region(NativeSelection(x=32, y=16, width=48, height=48))
            assert opens == 1
            np.testing.assert_array_equal(r1.pixels, pixels[0:32, 0:32])
            np.testing.assert_array_equal(r2.pixels, pixels[16:64, 32:80])

        # Expired reader refuses reuse.
        with pytest.raises(NativeImageError, match="scoped ordinary region reader is closed"):
            read_region(NativeSelection(x=0, y=0, width=8, height=8))

    # 2. Wrong file descriptor is rejected before Pillow decodes it.
    monkeypatch.undo()
    with NativeImageSession(path) as session:
        wrong_stream = other.open("rb")
        orig_path_open = Path.open

        def replaced_open(selected: Path, *args: object, **kwargs: object):
            if selected == path:
                return wrong_stream
            return orig_path_open(selected, *args, **kwargs)

        def fail_if_pil_called(*args: object, **kwargs: object):
            pytest.fail("Unverified descriptor reached Pillow.")

        monkeypatch.setattr(Path, "open", replaced_open)
        monkeypatch.setattr(Image, "open", fail_if_pil_called)
        with (
            pytest.raises(NativeSourceChangedError, match="opened ordinary image"),
            session.region_reader() as read_region,
        ):
            read_region(NativeSelection(x=0, y=0, width=8, height=8))
        assert wrong_stream.closed

    # 3. Source change mid-batch is caught even after cached decode.
    monkeypatch.undo()
    with (
        NativeImageSession(path) as session,
        pytest.raises(NativeSourceChangedError),
        session.region_reader() as read_region,
    ):
        read_region(NativeSelection(x=0, y=0, width=8, height=8))
        if os.name != "nt":
            other.replace(path)
        else:
            st = path.stat()
            os.utime(path, ns=(st.st_atime_ns, st.st_mtime_ns + 5_000_000_000))
        read_region(NativeSelection(x=8, y=0, width=8, height=8))


def test_cached_rgb_and_scalar_overview_fail_closed_on_source_change_bad_icc_and_cancel(
    tmp_path: Path,
) -> None:
    icc = _srgb_icc()
    path = tmp_path / "profiled.png"
    pixels = np.arange(600 * 600 * 3, dtype=np.uint32).reshape(600, 600, 3) % 256
    Image.fromarray(pixels.astype(np.uint8), mode="RGB").save(path, icc_profile=icc)

    with NativeImageSession(path) as session:
        # Mid-sample cancellation must not cache partial state or publish PNGs.
        checks = 0

        def cancel() -> None:
            nonlocal checks
            checks += 1
            if checks == 3:
                raise RuntimeError("cancelled-mid-sample")

        with pytest.raises(RuntimeError, match="cancelled-mid-sample"):
            viewer_defaults(session, {"source_id": "s1", "auto": True}, cancellation_check=cancel)

        defaults = viewer_defaults(session, {"source_id": "s1", "auto": True})

        # Invalid/missing ICC still fails closed even on a raw overview cache hit.
        with pytest.raises(ViewerImageError, match="ICC"):
            viewer_tile(
                session,
                {
                    "source_id": "s1",
                    "overview": True,
                    "channels": defaults["channels"],
                    "max_edge": 1024,
                },
                embedded_icc=b"not-the-profile",
            )

        # Source change on disk invalidates the cached stored-RGB overview and fails closed.
        path.write_bytes(b"tampered")
        with pytest.raises(NativeSourceChangedError):
            viewer_tile(
                session,
                {
                    "source_id": "s1",
                    "overview": True,
                    "channels": defaults["channels"],
                    "max_edge": 1024,
                },
                cache_root=tmp_path,
                embedded_icc=icc,
            )
        assert not list((tmp_path / "viewer-overviews").glob("*.png")) if (
            tmp_path / "viewer-overviews"
        ).exists() else True


def test_tiff_segment_cache_respects_tight_budget_and_source_change(tmp_path: Path) -> None:
    pixels = np.arange(600 * 1024, dtype=np.uint16).reshape(600, 1024)
    path = tmp_path / "tight_budget.tif"
    tifffile.imwrite(path, pixels, compression="zlib", rowsperstrip=16)

    with NativeImageSession(path) as session, session.region_reader() as read_region:
        first = read_region(NativeSelection(x=0, y=0, width=512, height=512))
        np.testing.assert_array_equal(first.pixels, pixels[0:512, 0:512])
        # Exact budget succeeds; 1 byte under budget fails before decode.
        tight = replace(
            NativeSelection(x=512, y=0, width=512, height=512),
            budget_bytes=first.estimated_peak_bytes,
        )
        second = read_region(tight)
        np.testing.assert_array_equal(second.pixels, pixels[0:512, 512:1024])
        with pytest.raises(NativeReadBudgetError):
            read_region(replace(tight, budget_bytes=first.estimated_peak_bytes - 1))


def test_scalar_defaults_overview_cache_fails_closed_on_source_change(tmp_path: Path) -> None:
    path = tmp_path / "scalar_change.png"
    pixels = np.arange(600 * 600, dtype=np.uint32).reshape(600, 600) % 256
    Image.fromarray(pixels.astype(np.uint8), mode="L").save(path, compress_level=1)

    with NativeImageSession(path) as session:
        defaults = viewer_defaults(session, {"source_id": "s-scalar", "auto": True})
        path.write_bytes(b"replaced-scalar")
        with pytest.raises(NativeSourceChangedError):
            viewer_tile(
                session,
                {
                    "source_id": "s-scalar",
                    "overview": True,
                    "channels": defaults["channels"],
                    "max_edge": 1024,
                },
                cache_root=tmp_path,
            )
        cache_dir = tmp_path / "viewer-overviews"
        assert not cache_dir.exists() or not list(cache_dir.glob("*.png"))
