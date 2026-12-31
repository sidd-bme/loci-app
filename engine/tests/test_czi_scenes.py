"""Tests for bounded read-only Zeiss CZI multiscene inspection and native crop reading."""

from __future__ import annotations

import dataclasses
import hashlib
import io
import os
import struct
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from loci_engine.czi_scenes import CziError, CziScene, inspect_czi

_SEG_HEADER = struct.Struct("<16sqq")
_FILE_HEADER = struct.Struct("<iiii16s16siqqiq")
_META_HEADER = struct.Struct("<ii")
_DIR_ENTRY_DV = struct.Struct("<2siqiiBB4si")
_DIM_ENTRY_DV1 = struct.Struct("<4siifi")
_SUBBLOCK_PREFIX = struct.Struct("<iiq")

_SID_FILE = b"ZISRAWFILE\x00\x00\x00\x00\x00\x00"
_SID_DIRECTORY = b"ZISRAWDIRECTORY\x00"
_SID_METADATA = b"ZISRAWMETADATA\x00\x00"
_SID_SUBBLOCK = b"ZISRAWSUBBLOCK\x00\x00"
_SID_ATTDIR = b"ZISRAWATTDIR\x00\x00\x00\x00"

_DEFAULT_GUID = bytes(range(1, 17))


def _align32(n: int) -> int:
    return (n + 31) & ~31


def _pack_dim(
    name: str,
    start: int,
    size: int,
    *,
    start_coord: float = 0.0,
    stored_size: int | None = None,
) -> bytes:
    raw_name = name.encode("ascii")
    raw_name = raw_name + b"\x00" * (4 - len(raw_name))
    return _DIM_ENTRY_DV1.pack(
        raw_name[:4],
        start,
        size,
        start_coord,
        size if stored_size is None else stored_size,
    )


def _pack_dv_entry(
    dims: list[tuple[str, int, int, float, int]],
    *,
    pixel_type: int = 1,
    file_pos: int = 0,
    file_part: int = 0,
    compression: int = 0,
    pyramid_type: int = 0,
    schema: bytes = b"DV",
) -> bytes:
    header = _DIR_ENTRY_DV.pack(
        schema,
        pixel_type,
        file_pos,
        file_part,
        compression,
        pyramid_type,
        0,
        b"\x00\x00\x00\x00",
        len(dims),
    )
    body = b"".join(
        _pack_dim(name, start, size, start_coord=sc, stored_size=ssz)
        for name, start, size, sc, ssz in dims
    )
    return header + body


def _default_xml(
    *,
    size_x: int,
    size_y: int,
    size_c: int | None = 1,
    size_z: int | None = 1,
    size_t: int | None = 1,
    size_s: int | None = 1,
    extra_sizes: dict[str, int] | None = None,
    pixel_type: str | None = "Gray16",
    component_bits: int | None = None,
    channel_names: list[str | None] | None = None,
    channel_ids: list[str] | None = None,
    channel_pixel_types: list[str | None] | None = None,
    scene_indices: list[int] | None = None,
    scaling_m: dict[str, str] | None = None,
    scaling_unit: dict[str, str] | None = None,
    interval_s: str | None = None,
    interval_unit: str | None = None,
) -> str:
    parts: list[str] = [f"<SizeX>{size_x}</SizeX>", f"<SizeY>{size_y}</SizeY>"]
    if size_c is not None:
        parts.append(f"<SizeC>{size_c}</SizeC>")
    if size_z is not None:
        parts.append(f"<SizeZ>{size_z}</SizeZ>")
    if size_t is not None:
        parts.append(f"<SizeT>{size_t}</SizeT>")
    if size_s is not None:
        parts.append(f"<SizeS>{size_s}</SizeS>")
    if extra_sizes:
        for tag, val in extra_sizes.items():
            parts.append(f"<{tag}>{val}</{tag}>")
    if pixel_type is not None:
        parts.append(f"<PixelType>{pixel_type}</PixelType>")
    if component_bits is not None:
        parts.append(f"<ComponentBitCount>{component_bits}</ComponentBitCount>")

    dims_xml: list[str] = []
    if channel_names is not None:
        ch_items: list[str] = []
        for i, name in enumerate(channel_names):
            cid = channel_ids[i] if channel_ids is not None else f"Channel:{i}"
            attrs = f'Id="{cid}"'
            if name is not None:
                attrs += f' Name="{name}"'
            ch_body = ""
            if channel_pixel_types is not None and channel_pixel_types[i] is not None:
                ch_body = f"<PixelType>{channel_pixel_types[i]}</PixelType>"
            ch_items.append(f"<Channel {attrs}>{ch_body}</Channel>")
        dims_xml.append("<Channels>" + "".join(ch_items) + "</Channels>")

    if scene_indices is not None:
        s_items = "".join(f'<Scene Index="{idx}" Name="P{idx + 1}" />' for idx in scene_indices)
        dims_xml.append(f"<S><Scenes>{s_items}</Scenes></S>")

    if interval_s is not None:
        unit_xml = f"<Unit>{interval_unit}</Unit>" if interval_unit is not None else ""
        dims_xml.append(
            f"<T>{unit_xml}<Positions><Interval><Start>0</Start>"
            f"<Increment>{interval_s}</Increment></Interval></Positions></T>"
        )

    if dims_xml:
        parts.append("<Dimensions>" + "".join(dims_xml) + "</Dimensions>")

    scaling_xml = ""
    if scaling_m is not None:
        dist_items: list[str] = []
        for axis, val in scaling_m.items():
            u_xml = (
                f"<Unit>{scaling_unit[axis]}</Unit>"
                if scaling_unit and axis in scaling_unit
                else ""
            )
            dist_items.append(
                f'<Distance Id="{axis}"><Value>{val}</Value>'
                f"{u_xml}<DefaultUnitFormat>µm</DefaultUnitFormat></Distance>"
            )
        scaling_xml = "<Scaling><Items>" + "".join(dist_items) + "</Items></Scaling>"

    return (
        "<ImageDocument><Metadata><Information><Image>"
        + "".join(parts)
        + "</Image></Information>"
        + scaling_xml
        + "</Metadata></ImageDocument>"
    )


def _build_czi(
    subblocks: list[dict[str, Any]],
    *,
    xml_text: str | None = None,
    xml_bytes: bytes | None = None,
    major: int = 1,
    minor: int = 0,
    file_part: int = 0,
    primary_guid: bytes = _DEFAULT_GUID,
    file_guid: bytes = _DEFAULT_GUID,
    update_pending: int = 0,
    include_attdir: bool = False,
    omit_metadata_pos: bool = False,
    dir_used_override: int | None = None,
    att_pos_override: int | None = None,
) -> bytes:
    """Build a synthetic CZI 1.0 binary stream for testing."""
    buf = bytearray(32 + 512)  # Reserve FileHeader segment at offset 0.

    dir_entries: list[bytes] = []
    for sb in subblocks:
        fpos = len(buf)
        pixels: bytes = sb["pixels"]
        dir_dims = sb["dims"]
        sb_dims = sb.get("sb_dims", dir_dims)
        dir_pix = sb.get("pixel_type", 1)
        sb_pix = sb.get("sb_pixel_type", dir_pix)
        dir_comp = sb.get("compression", 0)
        sb_comp = sb.get("sb_compression", dir_comp)
        dir_pyr = sb.get("pyramid_type", 0)
        sb_pyr = sb.get("sb_pyramid_type", dir_pyr)
        dir_fp = sb.get("file_part", 0)
        sb_fp = sb.get("sb_file_part", dir_fp)
        dir_schema = sb.get("schema", b"DV")
        sb_schema = sb.get("sb_schema", dir_schema)
        sb_inline_fpos = sb.get("sb_file_pos", fpos)
        sb_meta = sb.get("sb_meta", b"")
        sb_att = sb.get("sb_att", b"")
        sb_data_size = sb.get("sb_data_size", len(pixels))
        sb_sid = sb.get("sb_sid", _SID_SUBBLOCK)

        dir_entries.append(
            _pack_dv_entry(
                dir_dims,
                pixel_type=dir_pix,
                file_pos=sb.get("dir_file_pos", fpos),
                file_part=dir_fp,
                compression=dir_comp,
                pyramid_type=dir_pyr,
                schema=dir_schema,
            )
        )
        inline_dv = _pack_dv_entry(
            sb_dims,
            pixel_type=sb_pix,
            file_pos=sb_inline_fpos,
            file_part=sb_fp,
            compression=sb_comp,
            pyramid_type=sb_pyr,
            schema=sb_schema,
        )
        prefix = _SUBBLOCK_PREFIX.pack(len(sb_meta), len(sb_att), sb_data_size)
        raw_hdr = prefix + inline_dv
        hdr_pad = max(0, 256 - len(raw_hdr))
        payload = raw_hdr + bytes(hdr_pad) + sb_meta + pixels + sb_att
        alloc = _align32(len(payload))
        used = sb.get("sb_used", len(payload))
        buf.extend(_SEG_HEADER.pack(sb_sid, alloc, used))
        buf.extend(payload)
        buf.extend(bytes(alloc - len(payload)))

    # Metadata segment.
    meta_pos = len(buf)
    if xml_bytes is None:
        assert xml_text is not None
        xml_bytes = xml_text.encode("utf-8")
    meta_payload = _META_HEADER.pack(len(xml_bytes), 0) + bytes(256 - _META_HEADER.size) + xml_bytes
    meta_alloc = _align32(len(meta_payload))
    buf.extend(_SEG_HEADER.pack(_SID_METADATA, meta_alloc, len(meta_payload)))
    buf.extend(meta_payload)
    buf.extend(bytes(meta_alloc - len(meta_payload)))

    # Directory segment.
    dir_pos = len(buf)
    dir_payload = struct.pack("<i", len(dir_entries)) + bytes(124) + b"".join(dir_entries)
    dir_alloc = _align32(len(dir_payload))
    dir_used = len(dir_payload) if dir_used_override is None else dir_used_override
    buf.extend(_SEG_HEADER.pack(_SID_DIRECTORY, dir_alloc, dir_used))
    buf.extend(dir_payload)
    buf.extend(bytes(dir_alloc - len(dir_payload)))

    # Optional empty attachment directory segment.
    att_pos = 0
    if include_attdir:
        att_pos = len(buf)
        att_payload = struct.pack("<i", 0) + bytes(252)
        buf.extend(_SEG_HEADER.pack(_SID_ATTDIR, 256, 256))
        buf.extend(att_payload)
    if att_pos_override is not None:
        att_pos = att_pos_override

    # Write FileHeader segment at offset 0.
    file_hdr_payload = _FILE_HEADER.pack(
        major,
        minor,
        0,
        0,
        primary_guid,
        file_guid,
        file_part,
        dir_pos,
        0 if omit_metadata_pos else meta_pos,
        update_pending,
        att_pos,
    )
    buf[0:32] = _SEG_HEADER.pack(_SID_FILE, 512, 512)
    buf[32 : 32 + _FILE_HEADER.size] = file_hdr_payload
    return bytes(buf)


def _plane_array(width: int, height: int, *, dtype: str, seed: int) -> np.ndarray:
    yy, xx = np.indices((height, width), dtype=np.uint32)
    if dtype == "uint8":
        return ((seed * 37 + yy * 13 + xx * 3) % 256).astype(np.uint8)
    # Use values spanning low and high bytes to catch endianness bugs immediately.
    return ((seed * 1021 + yy * 257 + xx * 17 + 300) % 65536).astype(np.uint16)


def _make_multiscene_czi(
    *,
    scene_specs: list[tuple[int, int, int, int]],  # (x0, y0, w, h) per scene
    channels: int = 2,
    depth: int = 2,
    frames: int = 2,
    dtype: str = "uint16",
    include_s: bool = True,
    include_singleton_mh: bool = False,
    sb_meta: bytes = b"",
    inline_zero_fpos: bool = False,
    xml_kwargs: dict[str, Any] | None = None,
    build_kwargs: dict[str, Any] | None = None,
) -> tuple[bytes, dict[tuple[int, int, int, int], np.ndarray]]:
    pix_code = 0 if dtype == "uint8" else 1
    pix_name = "Gray8" if dtype == "uint8" else "Gray16"
    file_dtype = "<u1" if dtype == "uint8" else "<u2"

    subblocks: list[dict[str, Any]] = []
    expected: dict[tuple[int, int, int, int], np.ndarray] = {}
    for s_idx, (x0, y0, w, h) in enumerate(scene_specs):
        for t_idx in range(frames):
            for z_idx in range(depth):
                for c_idx in range(channels):
                    seed = ((s_idx * 17 + t_idx) * 11 + z_idx) * 7 + c_idx + 1
                    arr = _plane_array(w, h, dtype=dtype, seed=seed)
                    expected[(s_idx, t_idx, z_idx, c_idx)] = arr
                    dims: list[tuple[str, int, int, float, int]] = [
                        ("X", x0, w, 0.0, w),
                        ("Y", y0, h, 0.0, h),
                        ("C", c_idx, 1, float(c_idx), 1),
                        ("Z", z_idx, 1, float(z_idx), 1),
                        ("T", t_idx, 1, float(t_idx), 1),
                    ]
                    if include_s:
                        dims.append(("S", s_idx, 1, float(s_idx), 1))
                    if include_singleton_mh:
                        dims.append(("M", 0, 1, 0.0, 1))
                        dims.append(("H", 0, 1, 0.0, 1))
                    sb: dict[str, Any] = {
                        "dims": dims,
                        "pixel_type": pix_code,
                        "pixels": arr.astype(file_dtype).tobytes(),
                        "sb_meta": sb_meta,
                    }
                    if inline_zero_fpos:
                        sb["sb_file_pos"] = 0
                    subblocks.append(sb)

    min_x = min(spec[0] for spec in scene_specs)
    max_x = max(spec[0] + spec[2] for spec in scene_specs)
    min_y = min(spec[1] for spec in scene_specs)
    max_y = max(spec[1] + spec[3] for spec in scene_specs)

    xkw: dict[str, Any] = {
        "size_x": max_x - min_x,
        "size_y": max_y - min_y,
        "size_c": channels,
        "size_z": depth,
        "size_t": frames,
        "size_s": len(scene_specs) if include_s else None,
        "pixel_type": pix_name,
        "channel_names": [f"Ch{i}" for i in range(channels)],
        "scaling_m": {"X": "1E-07", "Y": "2.5E-07", "Z": "1E-06"},
        "interval_s": "1.5" if frames > 1 else None,
    }
    if include_singleton_mh:
        xkw["extra_sizes"] = {"SizeM": 1, "SizeH": 1}
    if xml_kwargs:
        xkw.update(xml_kwargs)

    raw = _build_czi(subblocks, xml_text=_default_xml(**xkw), **(build_kwargs or {}))
    return raw, expected


class _CountingStream:
    """Seekable BinaryIO wrapper that records read byte counts and optionally chunks reads."""

    def __init__(self, data: bytes, *, max_chunk: int | None = None) -> None:
        self._inner = io.BytesIO(data)
        self._max_chunk = max_chunk
        self.bytes_read = 0
        self.read_calls = 0

    def seek(self, offset: int, whence: int = io.SEEK_SET) -> int:
        return self._inner.seek(offset, whence)

    def tell(self) -> int:
        return self._inner.tell()

    def read(self, n: int = -1) -> bytes:
        self.read_calls += 1
        if self._max_chunk is not None and n > self._max_chunk:
            n = self._max_chunk
        chunk = self._inner.read(n)
        self.bytes_read += len(chunk)
        return chunk


@pytest.mark.parametrize("dtype", ["uint8", "uint16"])
def test_multiscene_inspection_and_exact_native_crop_reads(dtype: str) -> None:
    raw, expected = _make_multiscene_czi(
        scene_specs=[(-500, 100, 24, 18), (1000, -40, 32, 20)],
        channels=2,
        depth=2,
        frames=2,
        dtype=dtype,
        include_singleton_mh=True,
        sb_meta=b"<METADATA><Tags><Tag>ok</Tag></Tags></METADATA>",
        inline_zero_fpos=True,
        xml_kwargs={
            "channel_names": ["DAPI", "GFP"],
            "scene_indices": [0, 1],
            "component_bits": 8 if dtype == "uint8" else 14,
        },
        build_kwargs={"include_attdir": True},
    )
    stream = _CountingStream(raw)
    scenes = inspect_czi(stream, len(raw))
    assert len(scenes) == 2

    s0, s1 = scenes
    assert isinstance(s0, CziScene)
    assert s0.index == 0 and (s0.width, s0.height) == (24, 18)
    assert s1.index == 1 and (s1.width, s1.height) == (32, 20)
    for scene in scenes:
        assert (scene.channels, scene.depth, scene.frames) == (2, 2, 2)
        assert scene.dtype == dtype
        assert scene.names == ("DAPI", "GFP")
        assert scene.spacing_um == (0.1, 0.25, 1.0)
        assert scene.interval_s == 1.5

    # Immutability check.
    with pytest.raises(dataclasses.FrozenInstanceError):
        s0.width = 999  # type: ignore[misc]

    # Verify every plane and sub-rectangle crop matches expected pixels bit-for-bit.
    itemsize = 1 if dtype == "uint8" else 2
    for scene in scenes:
        for t_idx in range(scene.frames):
            for z_idx in range(scene.depth):
                for c_idx in range(scene.channels):
                    exp = expected[(scene.index, t_idx, z_idx, c_idx)]
                    full = scene.read(
                        stream,
                        c=c_idx,
                        z=z_idx,
                        t=t_idx,
                        x=0,
                        y=0,
                        width=scene.width,
                        height=scene.height,
                    )
                    assert full.shape == (scene.height, scene.width)
                    assert full.dtype == np.dtype(dtype)
                    assert full.flags["C_CONTIGUOUS"]
                    assert np.array_equal(full, exp)

                    # Native sub-crop reads strictly width * height * itemsize bytes.
                    stream.bytes_read = 0
                    crop = scene.read(
                        stream, c=c_idx, z=z_idx, t=t_idx, x=5, y=3, width=7, height=6
                    )
                    assert stream.bytes_read == 7 * 6 * itemsize
                    assert crop.shape == (6, 7)
                    assert crop.dtype == np.dtype(dtype)
                    assert np.array_equal(crop, exp[3:9, 5:12])

                    # Full-width horizontal band reads in a single read call.
                    stream.bytes_read = 0
                    stream.read_calls = 0
                    band = scene.read(
                        stream, c=c_idx, z=z_idx, t=t_idx, x=0, y=4, width=scene.width, height=5
                    )
                    assert stream.read_calls == 1
                    assert stream.bytes_read == scene.width * 5 * itemsize
                    assert np.array_equal(band, exp[4:9, :])


def test_single_scene_without_s_axis_uncalibrated_and_chunked_stream() -> None:
    raw, expected = _make_multiscene_czi(
        scene_specs=[(0, 0, 16, 12)],
        channels=2,
        depth=1,
        frames=1,
        dtype="uint16",
        include_s=False,
        xml_kwargs={
            "size_z": None,
            "size_t": None,
            "size_s": None,
            "channel_names": None,
            "scaling_m": None,
            "interval_s": None,
        },
    )
    # Chunked stream returns at most 5 bytes per read() call to test partial-read handling.
    chunked = _CountingStream(raw, max_chunk=5)
    scenes = inspect_czi(chunked, len(raw))
    assert len(scenes) == 1
    scene = scenes[0]
    assert scene.index == 0
    assert (scene.width, scene.height, scene.channels, scene.depth, scene.frames) == (
        16,
        12,
        2,
        1,
        1,
    )
    assert scene.names == ("Channel 1", "Channel 2")
    assert scene.spacing_um == (None, None, None)
    assert scene.interval_s is None

    crop = scene.read(chunked, c=1, z=0, t=0, x=3, y=2, width=9, height=4)
    assert np.array_equal(crop, expected[(0, 0, 0, 1)][2:6, 3:12])


def test_legacy_shared_origin_multiscene_without_size_s_and_z_zero_2d() -> None:
    raw, expected = _make_multiscene_czi(
        scene_specs=[(0, 0, 10, 8), (0, 0, 10, 8)],
        channels=1,
        depth=1,
        frames=1,
        dtype="uint16",
        include_s=True,
        xml_kwargs={
            "size_s": None,
            "scaling_m": {"X": "5E-07", "Y": "5E-07", "Z": "0"},
            "interval_s": "0",
        },
    )
    with io.BytesIO(raw) as f:
        scenes = inspect_czi(f, len(raw))
        assert len(scenes) == 2
        assert scenes[0].spacing_um == (0.5, 0.5, None)
        assert scenes[0].interval_s is None
        assert np.array_equal(
            scenes[1].read(f, c=0, z=0, t=0, x=0, y=0, width=10, height=8),
            expected[(1, 0, 0, 0)],
        )


def test_channel_display_names_strip_paths_and_unsafe_characters() -> None:
    unsafe_names: list[str | None] = [
        "  Alexa   488 ",
        "/Users/patient/secret/slide.czi",
        r"C:\Lab\Patient01\img.czi",
        "../etc/passwd",
        "file:///tmp/private.czi",
        "Ch\u202eHidden",
        "(name not specified)",
        "A" * 161,
        None,
    ]
    raw, _ = _make_multiscene_czi(
        scene_specs=[(0, 0, 8, 8)],
        channels=len(unsafe_names),
        depth=1,
        frames=1,
        dtype="uint8",
        xml_kwargs={"channel_names": unsafe_names},
    )
    with io.BytesIO(raw) as f:
        (scene,) = inspect_czi(f, len(raw))
    assert scene.names == (
        "Alexa 488",
        "Channel 2",
        "Channel 3",
        "Channel 4",
        "Channel 5",
        "Channel 6",
        "Channel 7",
        "Channel 8",
        "Channel 9",
    )


@pytest.mark.parametrize("compression", [1, 2, 4, 5, 6, 1000])
def test_refuses_unsupported_codecs_or_invalid_compressed_prefixes(compression: int) -> None:
    pixels = bytes(8 * 8 * 2)
    sb = {
        "dims": [("X", 0, 8, 0.0, 8), ("Y", 0, 8, 0.0, 8)],
        "pixels": pixels,
        "compression": compression,
    }
    raw = _build_czi([sb], xml_text=_default_xml(size_x=8, size_y=8, size_s=None))
    with pytest.raises(CziError, match="Compressed"):
        inspect_czi(io.BytesIO(raw), len(raw))


@pytest.mark.parametrize(
    ("pix_code", "pix_name", "bpp"),
    [(2, "Gray32Float", 4), (3, "Bgr24", 3), (4, "Bgr48", 6), (9, "Bgra32", 4), (12, "Gray32", 4)],
)
def test_refuses_rgb_and_non_scalar_u8_u16_pixel_types(
    pix_code: int, pix_name: str, bpp: int
) -> None:
    sb = {
        "dims": [("X", 0, 4, 0.0, 4), ("Y", 0, 4, 0.0, 4)],
        "pixel_type": pix_code,
        "pixels": bytes(4 * 4 * bpp),
    }
    raw = _build_czi(
        [sb], xml_text=_default_xml(size_x=4, size_y=4, size_s=None, pixel_type=pix_name)
    )
    with pytest.raises(CziError, match="pixel type"):
        inspect_czi(io.BytesIO(raw), len(raw))


@pytest.mark.parametrize("pyramid_type", [1, 2])
def test_refuses_pyramid_and_downsampled_subblocks(pyramid_type: int) -> None:
    sb = {
        "dims": [("X", 0, 8, 0.0, 8), ("Y", 0, 8, 0.0, 8)],
        "pyramid_type": pyramid_type,
        "pixels": bytes(8 * 8 * 2),
    }
    raw = _build_czi([sb], xml_text=_default_xml(size_x=8, size_y=8, size_s=None))
    with pytest.raises(CziError, match="Pyramidal"):
        inspect_czi(io.BytesIO(raw), len(raw))

    sb_zoom = {
        "dims": [("X", 0, 8, 0.0, 4), ("Y", 0, 8, 0.0, 4)],
        "pixels": bytes(4 * 4 * 2),
    }
    raw_zoom = _build_czi([sb_zoom], xml_text=_default_xml(size_x=8, size_y=8, size_s=None))
    with pytest.raises(CziError, match="Downsampled"):
        inspect_czi(io.BytesIO(raw_zoom), len(raw_zoom))


def test_refuses_mosaic_and_overlapping_tiles_in_scene() -> None:
    # Case 1: explicit M=0, M=1 mosaic tiles.
    sbs_m = [
        {
            "dims": [("X", 0, 8, 0.0, 8), ("Y", 0, 8, 0.0, 8), ("M", 0, 1, 0.0, 1)],
            "pixels": bytes(128),
        },
        {
            "dims": [("X", 6, 8, 0.0, 8), ("Y", 0, 8, 0.0, 8), ("M", 1, 1, 0.0, 1)],
            "pixels": bytes(128),
        },
    ]
    raw_m = _build_czi(
        sbs_m,
        xml_text=_default_xml(size_x=14, size_y=8, size_s=None, extra_sizes={"SizeM": 2}),
    )
    with pytest.raises(CziError, match="Mosaic"):
        inspect_czi(io.BytesIO(raw_m), len(raw_m))

    # Case 2: differing XY origins across channels within the same scene (no M axis).
    sbs_shift = [
        {
            "dims": [("X", 0, 8, 0.0, 8), ("Y", 0, 8, 0.0, 8), ("C", 0, 1, 0.0, 1)],
            "pixels": bytes(128),
        },
        {
            "dims": [("X", 2, 8, 0.0, 8), ("Y", 0, 8, 0.0, 8), ("C", 1, 1, 1.0, 1)],
            "pixels": bytes(128),
        },
    ]
    raw_shift = _build_czi(
        sbs_shift,
        xml_text=_default_xml(size_x=10, size_y=8, size_c=2, size_s=None),
    )
    with pytest.raises(CziError, match="Mosaic|variable-geometry"):
        inspect_czi(io.BytesIO(raw_shift), len(raw_shift))

    # Case 3: duplicate (C, Z, T) plane in same scene.
    sbs_dup = [
        {
            "dims": [("X", 0, 8, 0.0, 8), ("Y", 0, 8, 0.0, 8), ("C", 0, 1, 0.0, 1)],
            "pixels": bytes(128),
        },
        {
            "dims": [("X", 0, 8, 0.0, 8), ("Y", 0, 8, 0.0, 8), ("C", 0, 1, 0.0, 1)],
            "pixels": bytes(128),
        },
    ]
    raw_dup = _build_czi(sbs_dup, xml_text=_default_xml(size_x=8, size_y=8, size_s=None))
    with pytest.raises(CziError, match="Duplicate"):
        inspect_czi(io.BytesIO(raw_dup), len(raw_dup))


def test_refuses_missing_plane_and_non_contiguous_indices() -> None:
    # Missing Z=1 at T=1.
    sbs_missing = [
        {
            "dims": [
                ("X", 0, 4, 0.0, 4),
                ("Y", 0, 4, 0.0, 4),
                ("Z", 0, 1, 0.0, 1),
                ("T", 0, 1, 0.0, 1),
            ],
            "pixels": bytes(32),
        },
        {
            "dims": [
                ("X", 0, 4, 0.0, 4),
                ("Y", 0, 4, 0.0, 4),
                ("Z", 1, 1, 1.0, 1),
                ("T", 0, 1, 0.0, 1),
            ],
            "pixels": bytes(32),
        },
        {
            "dims": [
                ("X", 0, 4, 0.0, 4),
                ("Y", 0, 4, 0.0, 4),
                ("Z", 0, 1, 0.0, 1),
                ("T", 1, 1, 1.0, 1),
            ],
            "pixels": bytes(32),
        },
    ]
    raw_missing = _build_czi(
        sbs_missing,
        xml_text=_default_xml(size_x=4, size_y=4, size_z=2, size_t=2, size_s=None),
    )
    with pytest.raises(CziError, match="missing"):
        inspect_czi(io.BytesIO(raw_missing), len(raw_missing))

    # Non-contiguous scenes S=0, S=2.
    sbs_gap = [
        {
            "dims": [("X", 0, 4, 0.0, 4), ("Y", 0, 4, 0.0, 4), ("S", 0, 1, 0.0, 1)],
            "pixels": bytes(32),
        },
        {
            "dims": [("X", 0, 4, 0.0, 4), ("Y", 0, 4, 0.0, 4), ("S", 2, 1, 2.0, 1)],
            "pixels": bytes(32),
        },
    ]
    raw_gap = _build_czi(sbs_gap, xml_text=_default_xml(size_x=4, size_y=4, size_s=2))
    with pytest.raises(CziError, match="contiguous"):
        inspect_czi(io.BytesIO(raw_gap), len(raw_gap))

    # Heterogeneous Z depth across scenes (scene 1 missing Z=1).
    sbs_het = [
        {
            "dims": [
                ("X", 0, 4, 0.0, 4),
                ("Y", 0, 4, 0.0, 4),
                ("S", 0, 1, 0.0, 1),
                ("Z", 0, 1, 0.0, 1),
            ],
            "pixels": bytes(32),
        },
        {
            "dims": [
                ("X", 0, 4, 0.0, 4),
                ("Y", 0, 4, 0.0, 4),
                ("S", 0, 1, 0.0, 1),
                ("Z", 1, 1, 1.0, 1),
            ],
            "pixels": bytes(32),
        },
        {
            "dims": [
                ("X", 0, 4, 0.0, 4),
                ("Y", 0, 4, 0.0, 4),
                ("S", 1, 1, 1.0, 1),
                ("Z", 0, 1, 0.0, 1),
            ],
            "pixels": bytes(32),
        },
    ]
    raw_het = _build_czi(sbs_het, xml_text=_default_xml(size_x=4, size_y=4, size_z=2, size_s=2))
    with pytest.raises(CziError, match="SizeZ"):
        inspect_czi(io.BytesIO(raw_het), len(raw_het))


@pytest.mark.parametrize("axis", ["H", "R", "I", "V", "B"])
def test_refuses_varying_auxiliary_dimensions(axis: str) -> None:
    sbs = [
        {
            "dims": [("X", 0, 4, 0.0, 4), ("Y", 0, 4, 0.0, 4), (axis, 0, 1, 0.0, 1)],
            "pixels": bytes(32),
        },
        {
            "dims": [("X", 0, 4, 0.0, 4), ("Y", 0, 4, 0.0, 4), (axis, 1, 1, 1.0, 1)],
            "pixels": bytes(32),
        },
    ]
    raw = _build_czi(
        sbs,
        xml_text=_default_xml(size_x=4, size_y=4, size_s=None, extra_sizes={f"Size{axis}": 2}),
    )
    with pytest.raises(CziError, match="auxiliary"):
        inspect_czi(io.BytesIO(raw), len(raw))


def test_refuses_directory_and_subblock_header_disagreements() -> None:
    base_dims = [("X", 0, 4, 0.0, 4), ("Y", 0, 4, 0.0, 4), ("C", 0, 1, 0.0, 1)]
    xml = _default_xml(size_x=4, size_y=4, size_s=None)

    # Inline subblock dims disagree with directory entry.
    sb_bad_dims = {
        "dims": base_dims,
        "sb_dims": [("X", 0, 4, 0.0, 4), ("Y", 0, 4, 0.0, 4), ("C", 1, 1, 1.0, 1)],
        "pixels": bytes(32),
    }
    raw = _build_czi([sb_bad_dims], xml_text=xml)
    with pytest.raises(CziError, match="disagrees"):
        inspect_czi(io.BytesIO(raw), len(raw))

    # Inline subblock has wrong non-zero FilePosition.
    sb_bad_fpos = {"dims": base_dims, "sb_file_pos": 123456, "pixels": bytes(32)}
    raw = _build_czi([sb_bad_fpos], xml_text=xml)
    with pytest.raises(CziError, match="disagrees"):
        inspect_czi(io.BytesIO(raw), len(raw))

    # Subblock DataSize != width * height * itemsize.
    sb_bad_ds = {"dims": base_dims, "sb_data_size": 30, "pixels": bytes(32)}
    raw = _build_czi([sb_bad_ds], xml_text=xml)
    with pytest.raises(CziError, match="byte size"):
        inspect_czi(io.BytesIO(raw), len(raw))

    # Subblock marked DELETED.
    sb_del = {
        "dims": base_dims,
        "sb_sid": b"DELETED\x00\x00\x00\x00\x00\x00\x00\x00\x00",
        "pixels": bytes(32),
    }
    raw = _build_czi([sb_del], xml_text=xml)
    with pytest.raises(CziError, match="segment header"):
        inspect_czi(io.BytesIO(raw), len(raw))

    # Directory entries aliasing the exact same subblock offset (overlapping segments).
    sbs_alias = [
        {
            "dims": [("X", 0, 4, 0.0, 4), ("Y", 0, 4, 0.0, 4), ("C", 0, 1, 0.0, 1)],
            "pixels": bytes(32),
        },
        {
            "dims": [("X", 0, 4, 0.0, 4), ("Y", 0, 4, 0.0, 4), ("C", 1, 1, 1.0, 1)],
            "dir_file_pos": 544,
            "pixels": bytes(32),
        },
    ]
    raw_alias = _build_czi(
        sbs_alias, xml_text=_default_xml(size_x=4, size_y=4, size_c=2, size_s=None)
    )
    with pytest.raises(CziError):
        inspect_czi(io.BytesIO(raw_alias), len(raw_alias))


def test_refuses_file_header_and_container_violations() -> None:
    sb = {"dims": [("X", 0, 4, 0.0, 4), ("Y", 0, 4, 0.0, 4)], "pixels": bytes(32)}
    xml = _default_xml(size_x=4, size_y=4, size_s=None)

    for kwargs in (
        {"major": 2},
        {"minor": 1},
        {"file_part": 1},
        {"file_guid": bytes(16)},
        {"update_pending": 0xFFFF},
        {"omit_metadata_pos": True},
        {"dir_used_override": 140},
        {"att_pos_override": 544},  # Overlaps SubBlock 0
    ):
        raw = _build_czi([sb], xml_text=xml, **kwargs)
        with pytest.raises(CziError):
            inspect_czi(io.BytesIO(raw), len(raw))

    valid = _build_czi([sb], xml_text=xml)
    with pytest.raises(CziError, match="length"):
        inspect_czi(io.BytesIO(valid), len(valid) - 1)
    with pytest.raises(CziError):
        inspect_czi(io.BytesIO(b"NOTACZI" + bytes(600)), 607)
    with pytest.raises(CziError):
        inspect_czi(io.BytesIO(valid), True)  # type: ignore[arg-type]


@pytest.mark.parametrize(
    "bad_xml_kwargs",
    [
        {"size_x": 999},
        {"size_y": 999},
        {"size_c": 2},
        {"size_z": 2},
        {"size_t": 2},
        {"size_s": 2},
        {"pixel_type": "Gray8"},
        {"pixel_type": "Bgr24"},
        {"component_bits": 32},
        {"channel_names": ["A", "B"]},
        {"channel_names": ["A"], "channel_ids": ["Channel:1"]},
        {"channel_names": ["A"], "channel_pixel_types": ["Gray8"]},
        {"scene_indices": [0, 1]},
        {"scene_indices": [1]},
        {"scaling_m": {"X": "1E-07"}},  # Incomplete X without Y
        {"scaling_m": {"X": "0", "Y": "1E-07"}},
        {"scaling_m": {"X": "-1E-07", "Y": "1E-07"}},
        {"scaling_m": {"X": "1E-07", "Y": "1E-07"}, "scaling_unit": {"X": "mm"}},
        {"scaling_m": {"X": "1E-07", "Y": "1E-07", "Q": "1E-07"}},
        {"interval_s": "-1"},
        {"interval_s": "1.0", "interval_unit": "ms"},
    ],
)
def test_refuses_xml_metadata_disagreements_and_invalid_calibration(
    bad_xml_kwargs: dict[str, Any],
) -> None:
    raw, _ = _make_multiscene_czi(
        scene_specs=[(0, 0, 8, 6)],
        channels=1,
        depth=1,
        frames=1,
        dtype="uint16",
        include_s=True,
        xml_kwargs=bad_xml_kwargs,
    )
    with pytest.raises(CziError):
        inspect_czi(io.BytesIO(raw), len(raw))


def test_refuses_multi_frame_zero_interval_and_unsafe_xml() -> None:
    raw_zero_t, _ = _make_multiscene_czi(
        scene_specs=[(0, 0, 4, 4)],
        channels=1,
        depth=1,
        frames=2,
        xml_kwargs={"interval_s": "0"},
    )
    with pytest.raises(CziError, match="Non-positive time interval"):
        inspect_czi(io.BytesIO(raw_zero_t), len(raw_zero_t))

    sb = {"dims": [("X", 0, 4, 0.0, 4), ("Y", 0, 4, 0.0, 4)], "pixels": bytes(32)}
    base_xml = _default_xml(size_x=4, size_y=4, size_s=None)

    for bad_bytes in (
        b'<!DOCTYPE foo [<!ENTITY xxe "bad">]>' + base_xml.encode("utf-8"),
        base_xml.encode("utf-8") + b"\x00",
        b"\xff\xfe<ImageDocument/>",
        b"<WrongRoot/>",
        b"<ImageDocument>" + b"<a>" * 130 + b"</a>" * 130 + b"</ImageDocument>",
    ):
        raw = _build_czi([sb], xml_bytes=bad_bytes)
        with pytest.raises(CziError):
            inspect_czi(io.BytesIO(raw), len(raw))


def test_read_argument_validation_and_path_free_errors() -> None:
    raw, _ = _make_multiscene_czi(
        scene_specs=[(0, 0, 8, 6)], channels=1, depth=1, frames=1, dtype="uint16"
    )
    with io.BytesIO(raw) as f:
        (scene,) = inspect_czi(f, len(raw))
        for bad_kwargs in (
            {"c": -1, "z": 0, "t": 0, "x": 0, "y": 0, "width": 1, "height": 1},
            {"c": 1, "z": 0, "t": 0, "x": 0, "y": 0, "width": 1, "height": 1},
            {"c": 0, "z": 1, "t": 0, "x": 0, "y": 0, "width": 1, "height": 1},
            {"c": 0, "z": 0, "t": 1, "x": 0, "y": 0, "width": 1, "height": 1},
            {"c": True, "z": 0, "t": 0, "x": 0, "y": 0, "width": 1, "height": 1},
            {"c": 0, "z": 0, "t": 0, "x": -1, "y": 0, "width": 1, "height": 1},
            {"c": 0, "z": 0, "t": 0, "x": 0, "y": 0, "width": 0, "height": 1},
            {"c": 0, "z": 0, "t": 0, "x": 5, "y": 0, "width": 4, "height": 1},
            {"c": 0, "z": 0, "t": 0, "x": 0, "y": 4, "width": 1, "height": 3},
        ):
            with pytest.raises(CziError):
                scene.read(f, **bad_kwargs)

    # Truncated stream on read raises CziError cleanly.
    with io.BytesIO(raw[:600]) as truncated, pytest.raises(CziError):
        scene.read(truncated, c=0, z=0, t=0, x=0, y=0, width=8, height=6)

    # Stream raising OSError with a private path must not leak the path into CziError.
    class _FailingStream:
        def seek(self, offset: int, whence: int = 0) -> int:
            raise OSError(2, "No such file", "/private/patient/secret.czi")

        def read(self, n: int = -1) -> bytes:
            raise OSError(5, "I/O error", "/private/patient/secret.czi")

    with pytest.raises(CziError) as exc_info:
        scene.read(_FailingStream(), c=0, z=0, t=0, x=0, y=0, width=1, height=1)  # type: ignore[arg-type]
    assert "/private" not in str(exc_info.value)
    assert "secret.czi" not in str(exc_info.value)

    # Hand-constructed scene without plane table refuses read cleanly.
    bare = CziScene(
        index=0,
        width=4,
        height=4,
        channels=1,
        depth=1,
        frames=1,
        dtype="uint8",
        names=("Channel 1",),
        spacing_um=(None, None, None),
        interval_s=None,
    )
    with pytest.raises(CziError, match="plane table"):
        bare.read(io.BytesIO(bytes(64)), c=0, z=0, t=0, x=0, y=0, width=2, height=2)


def test_used_size_zero_and_additional_malformed_edge_cases() -> None:
    # ZISRAW spec: UsedSize == 0 means UsedSize equals AllocatedSize.
    sb = {
        "dims": [("X", 0, 4, 0.0, 4), ("Y", 0, 4, 0.0, 4)],
        "pixels": _plane_array(4, 4, dtype="uint16", seed=5).astype("<u2").tobytes(),
        "sb_used": 0,
    }
    raw_zero_used = _build_czi(
        [sb],
        xml_text=_default_xml(size_x=4, size_y=4, size_s=None),
        dir_used_override=0,
    )
    with io.BytesIO(raw_zero_used) as f:
        (scene,) = inspect_czi(f, len(raw_zero_used))
        assert np.array_equal(
            scene.read(f, c=0, z=0, t=0, x=0, y=0, width=4, height=4),
            _plane_array(4, 4, dtype="uint16", seed=5),
        )

    # Inconsistent Z axis presence across subblocks.
    sbs_inconsistent = [
        {
            "dims": [("X", 0, 4, 0.0, 4), ("Y", 0, 4, 0.0, 4), ("C", 0, 1, 0.0, 1)],
            "pixels": bytes(32),
        },
        {
            "dims": [
                ("X", 0, 4, 0.0, 4),
                ("Y", 0, 4, 0.0, 4),
                ("C", 1, 1, 1.0, 1),
                ("Z", 0, 1, 0.0, 1),
            ],
            "pixels": bytes(32),
        },
    ]
    raw_inc = _build_czi(
        sbs_inconsistent, xml_text=_default_xml(size_x=4, size_y=4, size_c=2, size_s=None)
    )
    with pytest.raises(CziError, match="Inconsistent"):
        inspect_czi(io.BytesIO(raw_inc), len(raw_inc))

    # Malformed XML and floating-point underflow in scaling.
    raw_bad_xml = _build_czi([sb], xml_bytes=b"<ImageDocument><Unclosed>")
    with pytest.raises(CziError, match="Malformed"):
        inspect_czi(io.BytesIO(raw_bad_xml), len(raw_bad_xml))

    raw_underflow, _ = _make_multiscene_czi(
        scene_specs=[(0, 0, 4, 4)],
        channels=1,
        depth=1,
        frames=1,
        xml_kwargs={"scaling_m": {"X": "1e-400", "Y": "1e-400"}},
    )
    with pytest.raises(CziError, match="underflow"):
        inspect_czi(io.BytesIO(raw_underflow), len(raw_underflow))


def _czi_ref_dir() -> Path | None:
    env_dir = os.environ.get("LOCI_QA_CZI_DIR")
    if env_dir:
        candidate = Path(env_dir)
        if candidate.is_dir():
            return candidate
    repo_ref = Path(__file__).resolve().parents[2] / ".loci" / "czi-ref"
    return repo_ref if repo_ref.is_dir() else None


def test_public_zeiss_zenodo_10708864_ztacktimeposition16bit() -> None:
    """Verify official CC-BY Zeiss sample ztacktimeposition16bit.czi (Zenodo 10708864)."""
    ref_dir = _czi_ref_dir()
    path = ref_dir / "ztacktimeposition16bit.czi" if ref_dir is not None else None
    if path is None or not path.is_file():
        pytest.skip("Optional public Zeiss CZI fixture from Zenodo 10708864 not present")

    raw = path.read_bytes()
    assert len(raw) == 6_402_464
    assert hashlib.md5(raw).hexdigest() == "83be956a0b125f6f56363906ed0c1e6a"
    assert (
        hashlib.sha256(raw).hexdigest()
        == "7298e245460885f13ee83340a72438b3b0aa435df9bc29a6ad1294790b184db7"
    )

    stream = _CountingStream(raw)
    scenes = inspect_czi(stream, len(raw))
    assert len(scenes) == 3

    rows: list[str] = []
    for idx, scene in enumerate(scenes):
        assert scene.index == idx
        assert (scene.width, scene.height) == (512, 512)
        assert (scene.channels, scene.depth, scene.frames) == (1, 2, 2)
        assert scene.dtype == "uint16"
        assert scene.names == ("ChS1",)
        assert scene.spacing_um[0] == pytest.approx(0.4151329120498975, rel=1e-12)
        assert scene.spacing_um[1] == pytest.approx(0.4151329120498975, rel=1e-12)
        assert scene.spacing_um[2] == pytest.approx(0.7914114732172285, rel=1e-12)
        assert scene.interval_s is None

        for t_idx in range(scene.frames):
            for z_idx in range(scene.depth):
                full = scene.read(stream, c=0, z=z_idx, t=t_idx, x=0, y=0, width=512, height=512)
                assert full.shape == (512, 512) and full.dtype == np.uint16
                stream.bytes_read = 0
                crop = scene.read(stream, c=0, z=z_idx, t=t_idx, x=137, y=73, width=64, height=48)
                assert stream.bytes_read == 64 * 48 * 2  # Never loads the 512 KiB plane
                assert np.array_equal(crop, full[73 : 73 + 48, 137 : 137 + 64])
                rows.append(
                    f"{idx},{t_idx},{z_idx},0,"
                    f"{int(full.sum(dtype=np.uint64))},{int(full.min())},{int(full.max())},"
                    f"{hashlib.sha256(full.tobytes()).hexdigest()}"
                )

    assert (
        hashlib.sha256(("\n".join(rows) + "\n").encode("ascii")).hexdigest()
        == "4499ae7ed63e114afd69867fa365c9a8b5cf4632b259edd8ba152c3db28cccf0"
    )


def test_public_zeiss_zenodo_7015307_multiscene_and_mosaic_refusal() -> None:
    """Verify official CC-BY Zeiss ZEN 3.x fixtures (Zenodo 7015307)."""
    ref_dir = _czi_ref_dir()
    if ref_dir is None:
        pytest.skip("Optional public Zeiss CZI fixtures from Zenodo 7015307 not present")

    cases = [
        (
            "S=3_CH=2.czi",
            "a9cb43ef186c3ae1be8ff9a254f832f9",
            3,
            (256, 256, 2, 1, 1),
            ("EGFP", "AF405"),
            (0.1, 0.1, None),
            None,
            "69c1fff7128cafff28ee362fda7057fc2436f392f8ab6a3587fabe1687b5f24f",
        ),
        (
            "S=2_T=3_Z=5_CH=1.czi",
            "424167a1abd0215d23e509ef9d4ef711",
            2,
            (256, 256, 1, 5, 3),
            ("EGFP",),
            (0.1, 0.1, 1.0),
            2.5149999999999997,
            "e24ce4e7e930236c98f7649e27c0d1fb8985c6df6e804eb0c955256404980c2e",
        ),
        (
            "T=3_Z=5_CH=2.czi",
            "56111d5f701ecad433cd4725bacd1ed6",
            1,
            (256, 256, 2, 5, 3),
            ("EGFP", "AF405"),
            (0.1, 0.1, 1.0),
            2.526,
            "ea919ce453a36298437eccd5bd36b132cd81d2f7e515a334c105b5d1d831982a",
        ),
    ]
    checked_any = False
    for filename, exp_md5, n_scenes, shape, names, spacing, interval, exp_digest in cases:
        path = ref_dir / filename
        if not path.is_file():
            continue
        checked_any = True
        raw = path.read_bytes()
        assert hashlib.md5(raw).hexdigest() == exp_md5
        with io.BytesIO(raw) as f:
            scenes = inspect_czi(f, len(raw))
            assert len(scenes) == n_scenes
            rows: list[str] = []
            for idx, scene in enumerate(scenes):
                assert scene.index == idx
                assert (
                    scene.width,
                    scene.height,
                    scene.channels,
                    scene.depth,
                    scene.frames,
                ) == shape
                assert scene.dtype == "uint16"
                assert scene.names == names
                assert scene.spacing_um == spacing
                assert scene.interval_s == interval
                for t_idx in range(scene.frames):
                    for z_idx in range(scene.depth):
                        for c_idx in range(scene.channels):
                            arr = scene.read(
                                f,
                                c=c_idx,
                                z=z_idx,
                                t=t_idx,
                                x=0,
                                y=0,
                                width=scene.width,
                                height=scene.height,
                            )
                            rows.append(
                                f"{idx},{t_idx},{z_idx},{c_idx},"
                                f"{int(arr.sum(dtype=np.uint64))},{int(arr.min())},{int(arr.max())},"
                                f"{hashlib.sha256(arr.tobytes()).hexdigest()}"
                            )
            assert (
                hashlib.sha256(("\n".join(rows) + "\n").encode("ascii")).hexdigest() == exp_digest
            )

    mosaic_path = ref_dir / "S=2_2x2_CH=1.czi"
    if mosaic_path.is_file():
        checked_any = True
        raw_mosaic = mosaic_path.read_bytes()
        assert hashlib.md5(raw_mosaic).hexdigest() == "10f8076f58f490b02e8a1a31f94f057b"
        with pytest.raises(CziError, match="Mosaic"):
            inspect_czi(io.BytesIO(raw_mosaic), len(raw_mosaic))

    if not checked_any:
        pytest.skip("Optional public Zeiss CZI fixtures from Zenodo 7015307 not present")
