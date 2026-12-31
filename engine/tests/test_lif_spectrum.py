"""The spectral axis must never enter a conversion as Z or time."""

from __future__ import annotations

import base64
import hashlib
import io
import json
import os
import struct
from pathlib import Path
from types import SimpleNamespace

import pytest
from PIL import Image

from loci_engine import vendor_conversion as vendor
from loci_engine.research_rpc import dispatch_research
from loci_engine.vendor_conversion import VendorConversionError, inspect_lif

DEFINITION = (
    '<LambdaEmission ValidLambdaDetectionDefinition="1" LambdaDetectionBegin="420" '
    'LambdaDetectionEnd="460" LambdaDetectionStepCount="3" LambdaDetectionFirstEnd="440" '
    'LambdaDetectionLastBegin="440" LambdaDetectionStepSize="10" '
    'LambdaDetectionBandWidth="20" LambdaDetectionBandWidthMode="0"/>'
)


def _block(name: str, pixels: bytes) -> bytes:
    return (
        struct.pack("<IIBQBI", 112, 14 + 2 * len(name), 42, len(pixels), 42, len(name))
        + name.encode("utf-16-le")
        + pixels
    )


def _fixture(
    bits: int = 16, change: tuple[str, str] | None = None, *, pixels: bytes | None = None
) -> bytes:
    # Three 3x2 planes with distinguishable rows, one digital ceiling, then black.
    data = struct.pack(
        "<18" + ("B" if bits == 8 else "H"),
        *range(6),
        10,
        11,
        12,
        13,
        14,
        (1 << bits) - 1,
        *([0] * 6),
    )
    if pixels is not None:
        assert len(pixels) == len(data)
        data = pixels
    size = bits // 8
    xml = (
        '<LMSDataContainerHeader Version="2"><Element Name="/private/source"><Data><Image>'
        "<ImageDescription><Channels>"
        f'<ChannelDescription DataType="0" ChannelTag="0" Resolution="{bits}" '
        'BitInc="0" BytesInc="0"/>'
        "</Channels><Dimensions>"
        f'<DimensionDescription DimID="1" NumberOfElements="3" BitInc="0" BytesInc="{size}"/>'
        f'<DimensionDescription DimID="2" NumberOfElements="2" BitInc="0" BytesInc="{size * 3}"/>'
        f'<DimensionDescription DimID="5" NumberOfElements="3" BitInc="0" BytesInc="{size * 6}" '
        'Origin="4.20e-7" Length="2e-8" Unit="m"/>'
        "</Dimensions></ImageDescription>"
        f"{DEFINITION}{DEFINITION}</Image></Data>"
        f'<Memory Size="{len(data)}" MemoryBlockID="MemBlock_9"/>'
        "</Element></LMSDataContainerHeader>"
    )
    if change is not None:
        assert change[0] in xml
        xml = xml.replace(change[0], change[1], 1)
    return (
        struct.pack("<IIBI", 112, 5 + 2 * len(xml), 42, len(xml))
        + xml.encode("utf-16-le")
        + _block("MemBlock_1", b"")
        + _block("MemBlock_7", bytes(len(data)))
        + _block("MemBlock_9", data)
        + _block("MemBlock_10", b"other")
    )


@pytest.fixture
def source(tmp_path: Path) -> Path:
    p = tmp_path / "source.LIF"
    p.write_bytes(_fixture())
    return p


@pytest.mark.parametrize("bits", [8, 16])
def test_raw_emission_intervals_native_region_and_common_display(source, bits):
    original = _fixture(bits)
    source.write_bytes(original)
    sha = hashlib.sha256(original).hexdigest()
    result = dispatch_research(
        "research_lif_spectrum", {"source": str(source), "roi": None, "expected_sha256": None}
    )["scan"]
    ceiling = (1 << bits) - 1
    assert result["schema"] == "loci.lif-emission/v1"
    assert result["source_sha256"] == sha
    assert result["roi"] == [0, 0, 3, 2] and result["bit_depth"] == bits
    assert [(b["start_nm"], b["end_nm"]) for b in result["bands"]] == [
        (420, 440),
        (430, 450),
        (440, 460),
    ]
    assert [b["sum"] for b in result["bands"]] == [15, 60 + ceiling, 0]
    area = inspect_lif(source, roi=[1, 1, 2, 1], expected_sha256=sha)
    assert area["display_max"] == result["display_max"] == ceiling
    assert [(b["minimum"], b["maximum"], b["at_ceiling"], b["sum"]) for b in area["bands"]] == [
        (4, 5, 0, 9),
        (14, ceiling, 1, 14 + ceiling),
        (0, 0, 0, 0),
    ]
    assert "/private" not in json.dumps(area) and source.name not in json.dumps(area)
    for roi, full in zip(area["bands"], result["bands"], strict=True):
        assert "preview" not in roi
        with Image.open(io.BytesIO(base64.b64decode(full["preview"].split(",")[1]))) as im:
            assert im.mode == "L" and im.size == (3, 2)
            assert im.getpixel((2, 1)) == round(roi["maximum"] * 255 / ceiling)
    assert source.read_bytes() == original


@pytest.mark.parametrize(
    "change",
    [
        ('DimID="5"', 'DimID="4"'),
        ('DimID="5"', 'DimID="9"'),
        ('Version="2"', 'Version="1"'),
        ('DataType="0"', 'DataType="1"'),
        ('Resolution="16"', 'Resolution="12"'),
        ('ChannelTag="0"', 'ChannelTag="2"'),
        ('Unit="m"', 'Unit="nm"'),
        ('BitInc="0"', 'BitInc="1"'),
        ('Origin="4.20e-7"', 'Origin="NaN"'),
        ('Length="2e-8"', 'Length="3e-8"'),
        ('BytesInc="12"', 'BytesInc="10"'),
        ('NumberOfElements="3"', 'NumberOfElements="99999999"'),
        ('LambdaDetectionStepCount="3"', 'LambdaDetectionStepCount="2"'),
        ('LambdaDetectionFirstEnd="440"', 'LambdaDetectionFirstEnd="441"'),
        ('LambdaDetectionBandWidthMode="0"', 'LambdaDetectionBandWidthMode="1"'),
        ('LambdaDetectionStepSize="10"', 'LambdaDetectionStepSize="0"'),
        ('LambdaDetectionBegin="420"', 'LambdaDetectionBegin="private metadata"'),
        ('ValidLambdaDetectionDefinition="1"', 'ValidLambdaDetectionDefinition="0"'),
        (DEFINITION + DEFINITION, ""),
        ('MemoryBlockID="MemBlock_9"', 'MemoryBlockID="MemBlock_8"'),
        ("<Image>", '<Image><LambdaExcitation ValidLambdaExcitationDefinition="1"/>'),
        ("</Image>", "</Image><Image/>"),
        ("<Channels>", "<Channels><ChannelDescription/>"),
        ("<LMSDataContainerHeader", '<!DOCTYPE header [<!ENTITY a "b">]><LMSDataContainerHeader'),
    ],
)
def test_rejects_unsupported_or_ambiguous_metadata(source, change):
    source.write_bytes(_fixture(change=change))
    with pytest.raises(VendorConversionError) as exc:
        inspect_lif(source)
    assert "private" not in str(exc.value) and str(source) not in str(exc.value)


def test_invalid_block_bounds_and_ambiguous_payload(source):
    data = source.read_bytes()
    for invalid in [
        data[:10],
        data[:-1],
        data + _block("MemBlock_9", bytes(36)),
        data.replace(struct.pack("<QBI", 36, 42, 10), struct.pack("<QBI", 2**64 - 1, 42, 10)),
        data[:4] + struct.pack("<IBI", 5 + (18 << 20), 42, 9 << 20) + data[13:],
    ]:
        assert invalid != data
        source.write_bytes(invalid)
        with pytest.raises(VendorConversionError):
            inspect_lif(source)


def test_ordinary_lif_is_deferred_but_wavelength_never_reaches_java(source):
    ordinary = _fixture(change=('DimID="5"', 'DimID="3"')).replace(
        'ValidLambdaDetectionDefinition="1"'.encode("utf-16-le"),
        'ValidLambdaDetectionDefinition="0"'.encode("utf-16-le"),
    )
    source.write_bytes(ordinary)
    assert inspect_lif(source) is None
    for dimension in (5, 9):
        source.write_bytes(_fixture(change=('DimID="5"', f'DimID="{dimension}"')))
        with pytest.raises(VendorConversionError, match="wavelength"):
            vendor._inspect(SimpleNamespace(source=source), heap_mib=768, timeout_seconds=10)


@pytest.mark.parametrize(
    "roi", [[0, 0, 0, 1], [1, 1, 3, 1], [1, True, 1, 1], [0, 0, 1.0, 1], [1, -1, 1, 1], [1, 1]]
)
def test_invalid_native_region(source, roi):
    sha = hashlib.sha256(source.read_bytes()).hexdigest()
    with pytest.raises(VendorConversionError):
        inspect_lif(source, roi=roi, expected_sha256=sha)


def test_remeasure_requires_the_original_bytes_and_an_explicit_grant(source):
    region = [1, 0, 1, 1]
    with pytest.raises(VendorConversionError):
        inspect_lif(source, roi=region)
    with pytest.raises(ValueError, match="unknown"):
        dispatch_research("research_lif_spectrum", {"source": str(source), "preview": True})
    sha = inspect_lif(source)["source_sha256"]
    source.write_bytes(_fixture(8))
    with pytest.raises(VendorConversionError, match="changed"):
        inspect_lif(source, roi=region, expected_sha256=sha)
    if os.name != "nt":
        link = source.with_name("alias.lif")
        link.symlink_to(source)
        with pytest.raises(VendorConversionError, match="non-symlink"):
            inspect_lif(link)


def test_public_convallaria_against_independent_bioformats_bytes():
    # Row = native sum, minimum, maximum, count at 65535, followed by LF.
    # Digests from ImageReader.openBytes(i), never the OME time labels.
    file = os.environ.get("LOCI_QA_LEICA_EMISSION")
    if not file:
        pytest.skip("Optional public Convallaria scan from Zenodo 14976703")
    sha = "27f1282cf02f87e11f8c7d3064066a4517ad4c9c769c796b32e459774f18c62a"
    assert hashlib.sha256(Path(file).read_bytes()).hexdigest() == sha
    for roi, expected in [
        (None, "eb96e3ae3c80c1ee08a4d195ee6269e0d163a2b0dd6169c0a194f35e8201199a"),
        ([137, 73, 91, 43], "1e410b8ea12a9d8ba21f6d69aa588084fea12c20eb7c1f4e74420c03cf80f642"),
        ([412, 359, 63, 85], "9266178cc7749668dcd08bcc52cb084751800a8ee7514f8ac846ef9894910186"),
        ([0, 0, 1, 1], "fbf1ba231dd0d6d3f4d0b5bd4d33f80d045082049f04ba969df15403fa59746e"),
        ([511, 511, 1, 1], "203886897d36985b8e5bbc1827afb2229ee06eab938b3438a29296fe4bead120"),
    ]:
        result = inspect_lif(file, roi=roi, expected_sha256=sha if roi else None)
        assert result["source_sha256"] == sha and result["roi"] == (roi or [0, 0, 512, 512])
        assert len(result["bands"]) == 29
        rows = []
        for i, band in enumerate(result["bands"]):
            assert (band["start_nm"], band["end_nm"]) == (420 + i * 10, 440 + i * 10)
            rows.append(",".join(str(band[k]) for k in ("sum", "minimum", "maximum", "at_ceiling")))
        assert hashlib.sha256(("\n".join(rows) + "\n").encode("ascii")).hexdigest() == expected
    with pytest.raises(VendorConversionError, match="wavelength"):
        inspect_lif(file, preview=False)
