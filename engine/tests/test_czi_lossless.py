"""Level-zero CZI tiles, bounded codecs and native session integration."""

from __future__ import annotations

import base64
import hashlib
import os
import struct
from pathlib import Path

import imagecodecs
import numpy as np
import pytest
from test_czi_scenes import _build_czi, _CountingStream, _default_xml, _plane_array

from loci_engine import czi_scenes
from loci_engine.czi_scenes import CziError, inspect_czi
from loci_engine.native_acquisition import browse, preview
from loci_engine.native_image import (
    NativeImageError,
    NativeImageSession,
    NativeReadBudgetError,
    NativeSelection,
    NativeSourceChangedError,
)


def _block(arr, x=0, y=0, *, m=None, c=None, compression=0, header=b"\x01"):
    h, w = arr.shape
    dims = [("X", x, w, 0, w), ("Y", y, h, 0, h)]
    for axis, index in (("C", c), ("M", m)):
        if index is not None:
            dims.append((axis, index, 1, 0, 1))
    pixels = arr.astype(arr.dtype.newbyteorder("<")).tobytes()
    if compression == 2:
        pixels = imagecodecs.lzw_encode(pixels)
    elif compression == 5:
        pixels = imagecodecs.zstd_encode(pixels)
    elif compression == 6:
        if header == b"\x03\x01\x01":
            pixels = pixels[0::2] + pixels[1::2]
        pixels = header + imagecodecs.zstd_encode(pixels)
    return dict(dims=dims, pixel_type=arr.itemsize - 1, compression=compression, pixels=pixels)


def _inspect(blocks, w, h, **kwargs):
    xml = _default_xml(size_x=w, size_y=h, **kwargs)
    raw = _build_czi(blocks, xml_text=xml)
    source = _CountingStream(raw)
    (scene,) = inspect_czi(source, len(raw))
    source.bytes_read = source.read_calls = 0
    return scene, source


@pytest.mark.parametrize("dtype", ["uint8", "uint16"])
@pytest.mark.parametrize(
    ("compression", "header"), [(2, b""), (5, b""), (6, b"\x01"), (6, b"\x03\x01\x00")]
)
def test_lossless_roundtrip_and_bounded_output(monkeypatch, compression, header, dtype):
    # Incompressible data crosses LZW width changes/resets and Zstd block boundaries.
    h, w = 293, 457
    arr = np.random.default_rng(41).integers(0, 2 ** (8 * np.dtype(dtype).itemsize), (h, w), dtype)
    block = _block(arr, compression=compression, header=header)
    method = "lzw_decode" if compression == 2 else "zstd_decode"
    decoder = getattr(imagecodecs, method)
    sizes = []

    def bounded(data, *, out):
        sizes.append(len(out))
        return decoder(data, out=out)

    monkeypatch.setattr(imagecodecs, method, bounded)
    scene, stream = _inspect([block], w, h, pixel_type="Gray8" if dtype == "uint8" else "Gray16")
    assert not sizes  # directory inspection only reads a bounded prefix
    patch = scene.read(stream, c=0, z=0, t=0, x=89, y=71, width=100, height=183)
    assert sizes == [arr.nbytes + (compression == 2)]
    assert stream.bytes_read == len(block["pixels"]) and stream.read_calls == 1
    assert patch.flags.owndata and patch.flags.c_contiguous and patch.dtype.isnative
    np.testing.assert_array_equal(patch, arr[71:254, 89:189])


def _tiles(arr, c=0):
    # Irregular T-junction at (113, 91), signed nonzero scene origin. M order
    # differs from spatial order, and codecs vary within each plane.
    return [
        _block(arr[:91, 113:], 100, 14, m=1, c=c, compression=5),
        _block(arr[:, :113], -13, 14, m=2, c=c, compression=6, header=b"\x03\x01\x01"),
        _block(arr[91:, 113:], 100, 105, m=0, c=c),
    ]


def test_partial_edge_tiles_mixed_codecs_and_strided_sampling():
    a = _plane_array(219, 175, dtype="uint16", seed=1)
    b = _plane_array(219, 175, dtype="uint16", seed=7)
    tiles = _tiles(b, c=1)
    scene, stream = _inspect(
        [*_tiles(a), *reversed(tiles)], 219, 175, size_c=2, extra_sizes={"SizeM": 3}
    )
    assert scene.tiled
    args = dict(c=1, z=0, t=0)
    crossing = scene.read(stream, **args, x=110, y=89, width=6, height=5)
    np.testing.assert_array_equal(crossing, b[89:94, 110:116])
    assert stream.bytes_read == sum(len(tile["pixels"]) for tile in tiles[:2]) + 3 * 3 * 2
    stream.bytes_read = 0
    edge = scene.read(stream, **args, x=211, y=172, width=8, height=3)
    assert stream.bytes_read == 8 * 3 * 2
    np.testing.assert_array_equal(edge, b[172:, 211:])
    for step in (1, 2, 7, 113, 219):
        stream.bytes_read = 0
        plan = scene.plan_read(**args, x=9, y=5, width=199, height=167, step=step)
        np.testing.assert_array_equal(plan.read(stream), b[5:172:step, 9:208:step])
    assert stream.bytes_read == len(tiles[1]["pixels"])  # step 219 selects just the left tile


def test_exact_cover_rejects_area_cancellation_and_malformed_indices():
    arr = np.ones((4, 4), dtype=np.uint16)
    left, right = _block(arr, m=0), _block(arr, 4, m=1)
    scene, _ = _inspect([_block(arr, 4), _block(arr)], 8, 4)
    assert scene.tiled  # exact XY alone is enough when there is no M dimension
    for blocks in (
        # A 1-pixel-wide overlap exactly compensates for a 1-pixel-wide hole.
        [_block(arr), _block(arr, 3), _block(arr, 8)],
        [left, _block(arr, 5, m=1)],
        [left, _block(arr, 4, m=0)],
        [left, _block(arr, 4, m=2)],
        [left, _block(arr, 4)],
        [left, _block(arr, 4, m=-1)],
        [_block(arr, -1), _block(arr, 65_534)],
    ):
        w = max(b["dims"][0][1] for b in blocks) + 4 - blocks[0]["dims"][0][1]
        with pytest.raises(CziError):
            _inspect(blocks, w, 4)
    with pytest.raises(CziError, match="SizeM"):
        _inspect([left, right], 8, 4, extra_sizes={"SizeM": 3})
    with pytest.raises(CziError, match="differs"):
        _inspect(
            [
                _block(arr, 0, c=0, m=0),
                _block(arr, 4, c=0, m=1),
                _block(arr, 0, c=1, m=1),
                _block(arr, 4, c=1, m=0),
            ],
            8,
            4,
            size_c=2,
        )


def test_masked_native_data_never_becomes_measurements_or_synthetic_zeros():
    a = np.full((4, 4), 514, np.uint16)
    mask = bytes.fromhex("67eae3cbfc5b2b49a16aece378031448") + struct.pack("<5i", 20, 4, 4, 0, 1)
    metadata = (
        b"<METADATA><AttachmentSchema><DataFormat>CHUNKCONTAINER</DataFormat>"
        b"</AttachmentSchema></METADATA>"
    )
    for attachment in (mask + b"\xf0\x70\xf0\xf0", mask, b"unknown"):
        masked = dict(_block(a, 4, m=1, compression=5), sb_att=attachment, sb_meta=metadata)
        with pytest.raises(CziError, match="mask"):
            _inspect([_block(a, m=0), masked], 8, 4)


def test_only_verified_reduced_layers_can_be_ignored():
    a = _plane_array(12, 8, dtype="uint16", seed=99)
    base = _block(a)
    reduced = dict(
        _block(np.zeros((4, 6), np.uint16)),
        pyramid_type=2,
        dims=[("X", 0, 12, 0, 6), ("Y", 0, 8, 0, 4)],
    )
    scene, stream = _inspect([reduced, base], 12, 8)
    np.testing.assert_array_equal(
        scene.read(stream, c=0, z=0, t=0, x=0, y=0, width=12, height=8), a
    )
    assert stream.bytes_read == a.nbytes
    for malformed in (
        [reduced],
        [base, reduced, reduced],
        [base, dict(reduced, dims=[("X", 1, 12, 0, 6), ("Y", 0, 8, 0, 4)])],
        [base, dict(reduced, dims=[("X", 0, 12, 0, 3), ("Y", 0, 8, 0, 4)])],
        [base, dict(reduced, sb_data_size=1)],
        [base, dict(reduced, sb_pyramid_type=0)],
    ):
        with pytest.raises(CziError):
            _inspect(malformed, 12, 8)


def test_strict_compressed_headers_and_declared_lengths():
    a = np.zeros((8, 8), np.uint16)
    valid = _block(a, compression=5)
    zstd = valid["pixels"]
    for block in (
        dict(valid, sb_compression=6),
        dict(valid, pixels=imagecodecs.zstd_encode(bytes(129))),
        dict(valid, pixels=zstd[:4] + b"\x00\x40" + zstd[6:]),  # unknown content size
        dict(valid, pixels=zstd[:4] + b"\x80\xff" + zstd[6:]),  # oversized window
        dict(valid, pixels=zstd[:4] + b"\x21" + zstd[5:]),  # dictionary
        dict(valid, dims=[("X", 0, 65536, 0, 65536), ("Y", 0, 513, 0, 513)]),
        dict(valid, pixels=zstd + bytes(1400)),
        *(
            dict(valid, compression=6, pixels=prefix + zstd)
            for prefix in (b"\x03", b"\x03\x02\x01", b"\x03\x01\x81", b"\x00")
        ),
    ):
        with pytest.raises(CziError):
            _inspect([block], 8, 8)
    bad = _block(a.astype("uint8"), compression=6, header=b"\x03\x01\x01")
    with pytest.raises(CziError, match="Gray16"):
        _inspect([bad], 8, 8, pixel_type="Gray8")


def test_lazy_decode_rejects_corruption_truncation_excess_and_trailing_frames():
    arr = _plane_array(32, 16, dtype="uint16", seed=6)
    zstd = _block(arr, compression=5)["pixels"]
    lzw = _block(arr, compression=2)["pixels"]
    for codec, bad in (
        (5, zstd[:-1]),
        (5, zstd + imagecodecs.zstd_encode(b"")),
        (5, zstd + b"\x00"),
        (5, zstd[:4] + bytes([zstd[4] | 4]) + zstd[5:] + bytes(4)),  # bad checksum
        (2, lzw[:-2]),  # remove part of EOI even with a final zero flush octet
        (2, lzw + b"\xff"),
        (2, lzw + b"\x00\x00"),
        (2, imagecodecs.lzw_encode(bytes(arr.nbytes + 1))),
        (2, imagecodecs.lzw_encode(bytes(arr.nbytes - 1))),
    ):
        scene, stream = _inspect(
            [_block(arr), dict(_block(arr, 32), compression=codec, pixels=bad)], 64, 16
        )
        np.testing.assert_array_equal(
            scene.read(stream, c=0, z=0, t=0, x=0, y=0, width=32, height=16), arr
        )
        assert stream.bytes_read == arr.nbytes
        with pytest.raises(CziError):
            scene.read(stream, c=0, z=0, t=0, x=31, y=0, width=2, height=1)


def test_aggregate_decode_limit_before_any_pixel_access(monkeypatch):
    a = np.zeros((12, 10), np.uint16)
    scene, stream = _inspect([_block(a, 0, compression=5), _block(a, 10, compression=5)], 20, 12)
    monkeypatch.setattr(czi_scenes, "MAX_READ_BYTES", 400)
    with pytest.raises(CziError, match="cumulative"):
        scene.read(stream, c=0, z=0, t=0, x=9, y=0, width=2, height=1)
    assert stream.bytes_read == 0


def test_compatibility_is_limited_to_the_unnamed_singleton_and_all_zero_scale():
    block = _block(np.ones((3, 2), np.uint16), c=0, compression=5)
    zero = {"X": "0", "Y": "0", "Z": "0"}
    scene, _ = _inspect(
        [block], 2, 3, channel_names=[None], channel_ids=["Channel:1"], scaling_m=zero
    )
    assert scene.names == ("Channel 1",) and scene.spacing_um == (None, None, None)
    for scaling in (
        {"X": "0", "Y": "0"},
        dict(zero, Z="1e-6"),
        dict(zero, Y="1e-9"),
        {"X": "1e-1234567", "Y": "1e-9"},
        {"X": "1e1234567", "Y": "1e-9"},
    ):
        with pytest.raises(CziError):
            _inspect([block], 2, 3, scaling_m=scaling)
    for name, channel_id in [("Other", "Channel:1"), (None, "Channel:2")]:
        with pytest.raises(CziError):
            _inspect([block], 2, 3, channel_names=[name], channel_ids=[channel_id])


def test_native_study_preview_detail_budget_and_source_binding(tmp_path, monkeypatch):
    path = tmp_path / "camera.czi"
    arr = _plane_array(771, 303, dtype="uint16", seed=9)
    blocks = _tiles(arr)
    xml = _default_xml(size_x=771, size_y=303, scaling_m={"X": "1.1e-7", "Y": "2e-7"})
    path.write_bytes(_build_czi(blocks, xml_text=xml))
    desc = browse(str(path))
    assert desc["series"][0]["spacing_um"] == [0.11, 0.2, None]
    token = desc["identity"]
    calls = []
    decode = czi_scenes.decode

    def record(data, compression, expected, itemsize):
        calls.append(compression)
        return decode(data, compression, expected, itemsize)

    monkeypatch.setattr(czi_scenes, "decode", record)
    for thumbnail, stride in ((True, 7), (False, 2)):
        calls.clear()
        result = preview(str(path), token, 0, 0, 0, 0, thumbnail)
        assert result["step"] == stride and sorted(calls) == [5, 6]
        assert (
            base64.b64decode(result["samples"]) == arr[::stride, ::stride].astype("<u2").tobytes()
        )
    detail = preview(str(path), token, 0, 0, 0, 0, False, {"x": 60, "y": 27})
    assert base64.b64decode(detail["samples"]) == arr[27:187, 60:220].astype("<u2").tobytes()
    with NativeImageSession(path) as session:
        meta = session.metadata
        assert meta.capabilities.tiled and not meta.capabilities.pyramid_levels
        assert meta.physical_calibration.spacing == (0.2, 0.11)
        calls.clear()
        with pytest.raises(NativeReadBudgetError) as exc:
            session.read_region(NativeSelection(112, 90, 3, 4, budget_bytes=1024))
        assert not calls
        peak = exc.value.required_bytes
        assert peak > len(blocks[0]["pixels"]) + arr[:91, 113:].nbytes
        region = session.read_region(NativeSelection(112, 90, 3, 4, budget_bytes=peak))
        assert region.estimated_peak_bytes == peak and sorted(calls) == [5, 6]
        assert not region.pixels.flags.writeable
        np.testing.assert_array_equal(region.pixels, arr[90:94, 112:115])
        calls.clear()
        session.read_region(NativeSelection(700, 250, 1, 1, budget_bytes=4))
        assert not calls
    path.write_bytes(b"changed")
    with pytest.raises(NativeSourceChangedError):
        preview(str(path), token, 0, 0, 0, 0, False)


def test_saved_mask_and_calibrated_measurements_cross_three_tiles(tmp_path):
    from loci_engine.research_project import ResearchProject
    from loci_engine.research_rpc import dispatch_research
    from loci_engine.workbench import Workbench

    a = np.zeros((128, 160), np.uint16)
    a[84:98, 106:126] = 0xCD01
    b = _plane_array(160, 128, dtype="uint16", seed=71)
    xml = _default_xml(size_x=160, size_y=128, size_c=2, scaling_m={"X": "1e-7", "Y": "3e-7"})
    path = tmp_path / "tiles.czi"
    path.write_bytes(_build_czi(_tiles(a) + _tiles(b, c=1), xml_text=xml))
    root = tmp_path / "crop.loci-study"
    ResearchProject.create(root, "CZI seam")
    (source,) = dispatch_research(
        "research_import",
        dict(
            project=str(root),
            paths=[str(path)],
            kind="files",
            include_import_receipt=True,
            acquisition=dict(series=0, identity=browse(str(path))["identity"]),
        ),
    )["imported_sources"]
    wb = Workbench(ResearchProject(root))
    try:
        result = wb.execute(
            "run_recipe",
            dict(
                source_id=source["id"],
                selection=dict(x=101, y=77, width=34, height=31, level=0, t=0, c=0, z=0),
                recipe=dict(
                    segmentation=dict(method="components", threshold=10_000),
                    measurement_channels=[0, 1],
                ),
            ),
        )
    finally:
        wb.close()
    project = ResearchProject(root)
    record = project.result(result["result"]["id"])
    labels = project.load_array(record["arrays"]["labels"])
    np.testing.assert_array_equal(labels, (a[77:108, 101:135] != 0).astype(np.uint32))
    (row,) = record["provenance"]["measurements"]
    assert row["measure"] == pytest.approx(14 * 20 * 0.1 * 0.3)
    means = [channel["mean"] for channel in row["intensity"].values()]
    assert means == pytest.approx([0xCD01, b[84:98, 106:126].mean()])


def test_codec_failures_are_path_free_for_browse_and_native_read(tmp_path, monkeypatch):
    path = tmp_path / "private.czi"
    a = np.ones((12, 10), np.uint16)
    path.write_bytes(
        _build_czi([_block(a, compression=5)], xml_text=_default_xml(size_x=10, size_y=12))
    )
    token = browse(str(path))["identity"]

    def failed(*_args, **_kwargs):
        raise RuntimeError("/secret/reader.czi")

    monkeypatch.setattr(imagecodecs, "zstd_decode", failed)
    with pytest.raises(NativeImageError, match="decode") as exc:
        preview(str(path), token, 0, 0, 0, 0, True)
    assert "secret" not in str(exc.value)
    with (
        NativeImageSession(path) as session,
        pytest.raises(NativeImageError, match="decode") as exc,
    ):
        session.read_region(NativeSelection(5, 6, 1, 1))
    assert "secret" not in str(exc.value)


def test_msb_lzw_literal_stream_requires_complete_eoi_and_only_zero_pad():
    # Six literal bytes between CLEAR and EOI put the final bit on a byte
    # boundary. Include imagecodecs' alternative final flush byte.
    words = [256, 0, 1, 2, 3, 254, 255, 257]
    encoded = int("".join(format(i, "09b") for i in words), 2).to_bytes(9, "big")
    a = np.array([[0, 1, 2], [3, 254, 255]], dtype=np.uint8)
    block = dict(_block(a), compression=2)
    args = dict(c=0, z=0, t=0, x=0, y=0, width=3, height=2)
    for good in (encoded, encoded + b"\0"):
        scene, stream = _inspect([dict(block, pixels=good)], 3, 2, pixel_type="Gray8")
        np.testing.assert_array_equal(scene.read(stream, **args), a)
    for bad in (encoded[:-1], encoded + b"\1", encoded + b"\0\0"):
        scene, stream = _inspect([dict(block, pixels=bad)], 3, 2, pixel_type="Gray8")
        with pytest.raises(CziError):
            scene.read(stream, **args)


def test_reject_duplicate_geometry_and_calibration_before_read():
    block = _block(np.zeros((8, 8), np.uint16), compression=5)
    xml = _default_xml(size_x=8, size_y=8, scaling_m={"X": "1e-7", "Y": "1e-7"})
    for conflict in (
        xml.replace("</SizeX>", "</SizeX><SizeX>9</SizeX>"),
        xml.replace("</Image>", "<SizeM>1</SizeM><SizeM>2</SizeM></Image>"),
        xml.replace("</Value>", "</Value><Value>2e-7</Value>", 1),
    ):
        raw = _build_czi([block], xml_text=conflict)
        with pytest.raises(CziError):
            inspect_czi(_CountingStream(raw), len(raw))


@pytest.mark.parametrize(
    ("name", "source_hash", "shape", "spacing", "channels", "planes_hash", "crop_hash"),
    [
        (
            "CellDivision_T10_Z20_CH2_X600_Y500_DCV_ZSTD.czi",
            "40a276d44af82f24f35c00760e899506bebcbbbe951e0e1d38a432e5978d31f1",
            (1, 10, 2, 20, 500, 600),
            (0.09057667415221031, 0.09057667415221031, 0.32),
            ("LED555", "LED470"),
            "2d7c86060ff8594a75bda782607cc34aa94f8ca0e270b18fcc9e5066e535eb01",
            "96c8177e6b96a3a225d56bd03bdd84eb506bb5a3c7927405c0e4bbd2eb84da13",
        ),
        (
            "CellDivision_T3_Z6_CH1_X300_Y200_DCV_ZSTD.czi",
            "22c6910aec8f4592554e36d8b36e6d8169246e02b23cce0cb7525385acc1dea2",
            (1, 3, 1, 6, 200, 300),
            (0.09057667415221031, 0.09057667415221031, 0.32),
            ("LED555",),
            "7e73263085016a17901179450e26ff7612d5eebe417568ec99f30d279c8973f1",
            "ce689ed41578a47f655000dc560d126128647c29109a50a5a09e82450fe694e9",
        ),
        (
            "testwell96_A1-D12_S48_T1_C2_Z1_X640_Y480_ZSTD.czi",
            "69e613453c28bb8aa8615782d9317ef8d3905d9c9cdc5cfd2490d0cbd5ab10c4",
            (48, 1, 2, 1, 480, 640),
            (0.45715068250381635, 0.45715068250381635, None),
            ("AF568", "AF488"),
            "2bead4e6653bb989258d5ef5193c3bb3a170906ae8b926d5c1a9b0b65e8750da",
            "9ecbdc8ec08f07fc35acca464f84b4a5303abd7f41fcc92c0a5c2aa272f1d7fb",
        ),
        (
            "10x10.czi",
            "f76425491ae1c795b1039b5c775d61639d96e7e79ed37244cf6ab281a68c357a",
            (1, 1, 1, 1, 6000, 6000),
            (0.1, 0.1, 0.1),
            ("C1",),
            "539dd3c91a26056c98cc7f20402bb910aec2ddb20ce109705c542be8f12c11c1",
            "e408e4ffe5385b6804a4fa245f4248eeb3c8b2c5068b3da0e116f92f3630d934",
        ),
        (
            "newCZI_compressed.czi",
            "f9c1ae9995679a96f9b5547362f20d929fd4f8ca0dcc60604e96f6c885ad6e82",
            (1, 1, 1, 1, 512, 512),
            (None, None, None),
            ("Channel 1",),
            "dd6b1c0ae5f37644433ca1632d6c34938662b30ec550f6ac73ee598501067a5c",
            "cd9f5d3edfa943c54a3171d69210bb1dabb3075dbb5f6e3bb8adb089d0910c61",
        ),
        (
            "RatBrain_Z79_ZSTD.czi",
            "2ff556ae3422690f957c02d44efccef2dba2af0b57c6358e91561527badc80fa",
            (1, 1, 1, 79, 320, 320),
            (0.16125, 0.16125, 0.27),
            ("Channel 1",),
            "f670a5d104df7446e6b378e5dc2cb9d3f768fac49ff88a61a90baac1f312282e",
            "9e25ea68fa75ab313e11a51f0adc394db98fbee6a947e66841e5fb852e815961",
        ),
    ],
)
def test_public_czi_original_samples_against_bioformats(
    name, source_hash, shape, spacing, channels, planes_hash, crop_hash
):
    """See docs/design/CZI_SCENES.md for sources and the Bio-Formats 8.5.0 comparison."""
    root = os.environ.get("LOCI_QA_CZI_LOSSLESS_DIR")
    if not root or not (path := Path(root) / name).is_file():
        pytest.skip(f"Public CZI fixture {name} is unavailable")
    num_scenes, frames, nc, depth, height, width = shape
    tiled = name == "10x10.czi"
    combined = hashlib.sha256()
    with path.open("rb") as stream:
        assert hashlib.file_digest(stream, "sha256").hexdigest() == source_hash
        scenes = inspect_czi(stream, path.stat().st_size)
        assert len(scenes) == num_scenes
        for scene in scenes:
            axes = (scene.frames, scene.channels, scene.depth, scene.height, scene.width)
            assert axes == shape[1:]
            assert scene.spacing_um == spacing and scene.names == channels
            assert scene.interval_s is None and scene.tiled == tiled
            assert scene.dtype == ("uint8" if tiled else "uint16")
            for t in range(frames):
                for z in range(depth):
                    for c in range(nc):
                        raw = scene.read(
                            stream, c=c, z=z, t=t, x=0, y=0, width=width, height=height
                        )
                        little = raw.astype(raw.dtype.newbyteorder("<"), copy=False)
                        combined.update(hashlib.sha256(little).digest())
    assert combined.hexdigest() == planes_hash
    series, t, z, c = num_scenes - 1, frames - 1, depth // 2, nc - 1
    x, y = width // 2 - 80, height // 2 - 80
    info = browse(str(path))
    detail = preview(str(path), info["identity"], series, c, z, t, False, {"x": x, "y": y})
    payload = base64.b64decode(detail["samples"])
    assert hashlib.sha256(payload).hexdigest() == crop_hash
    with NativeImageSession(path, series=series, expected_sha256=source_hash) as session:
        selected = session.read_region(NativeSelection(x, y, 160, 160, t, c, z, series=series))
        assert selected.pixels.astype(selected.pixels.dtype.newbyteorder("<")).tobytes() == payload
        if tiled:
            full = session.read_region(NativeSelection(0, 0, width, height))
            assert full.estimated_peak_bytes == 45_000_000
            np.testing.assert_array_equal(full.pixels[y : y + 160, x : x + 160], selected.pixels)
