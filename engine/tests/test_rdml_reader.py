"""Independent archive and trace cases for the deliberately narrow RDML profile."""

import hashlib
import io
import stat
import struct
import warnings
import zipfile
import zlib
from dataclasses import FrozenInstanceError

import pytest

from loci_engine import rdml_reader as reader
from loci_engine.rdml_reader import MAX_NAME_CHARS, MAX_ZIP_BYTES, recognize


def archive(
    xml,
    *,
    name="rdml_data.xml",
    mode=0,
    compression=zipfile.ZIP_DEFLATED,
    duplicate=False,
    streaming=False,
):
    class Stream(io.BytesIO):
        def seek(self, *args):
            raise io.UnsupportedOperation

    buf = Stream() if streaming else io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        info = zipfile.ZipInfo(name)
        info.compress_type = compression
        info.external_attr = mode << 16
        z.writestr(info, xml)
        if duplicate:
            with warnings.catch_warnings():
                warnings.simplefilter("ignore", UserWarning)
                z.writestr(name, xml)
    return buf.getvalue()


AMP = "<adp><cyc>3</cyc><fluor>0</fluor></adp><adp><cyc>4</cyc><fluor>2.20</fluor></adp>"
MELT = "<mdp><tmp>60.00</tmp><fluor>10</fluor></mdp><mdp><tmp>61</tmp><fluor>9</fluor></mdp>"
TARGET = '<target id="Gene"><type>toi</type><dyeId id="Blue"/></target>'
SAMPLE = '<sample id="Specimen"><type>unkn</type></sample>'
LAYOUT = (
    "<pcrFormat><rows>8</rows><columns>12</columns><rowLabel>ABC</rowLabel>"
    "<columnLabel>123</columnLabel></pcrFormat>"
)
DYE = '<dye id="Blue"/>'
RECORD = f'<data><tar id="Gene"/><cq>0</cq>{AMP}{MELT}</data>'


def well(position=1, record=RECORD):
    return f'<react id="{position}"><sample id="Specimen"/>{record}</react>'


def document(wells=None, metadata=""):
    if wells is None:
        wells = well()
    return (
        f'<rdml xmlns="http://www.rdml.org" version="1.3">{metadata}{DYE}{SAMPLE}{TARGET}'
        f'<experiment id="E"><run id="R">{LAYOUT}{wells}</run></experiment></rdml>'
    )


def parse(text):
    return recognize(archive(text))


@pytest.mark.parametrize(
    "unrelated",
    [b"", b"  ", b"PK", b"PK_assay", b"Well\tSample", b"<rdml/>", b"x" * (MAX_ZIP_BYTES + 1)],
)
def test_non_zip_inputs_return_none(unrelated):
    assert recognize(unrelated) is None


@pytest.mark.parametrize("streaming", [True, False])
@pytest.mark.parametrize("compression", [zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED])
def test_canonical_order_and_source_ordinals(streaming, compression):
    extra = '<dye id="Red"/><target id="Ref"><type>ref</type><dyeId id="Red"/></target>'
    other = RECORD.replace("Gene", "Ref").replace("<cq>0</cq>", "<cq>-1.0</cq><excl>false</excl>")
    xml = document(well(96) + well(13) + well(1, RECORD + other), extra).encode()
    doc = recognize(archive(xml, streaming=streaming, compression=compression))
    assert doc.xml_sha256 == hashlib.sha256(xml).hexdigest()
    assert (doc.rows, doc.columns) == (8, 12)
    amp, melt = doc.tables["amplification"], doc.tables["melting"]
    assert amp.axis == (3, 4) and melt.raw_axis == ("60.00", "61")
    assert [r.well for r in amp.rows] == ["A1", "A1", "B1", "H12"]
    first, second, *_ = amp.rows
    assert (first.raw_call, first.calls, first.state) == ("0", (0.0,), "reported")
    assert first.raw_values == ("0", "2.20") and first.values == (0.0, 2.2)
    assert (second.raw_call, second.calls, second.state) == ("-1.0", (), "unavailable")
    assert second.excluded and melt.rows[1].excluded and not first.excluded
    assert (second.target, second.dye, second.react_id, second.data_index) == ("Ref", "Red", 1, 2)
    assert melt.rows[1].state == "missing" and melt.rows[1].raw_call == ""
    with pytest.raises(FrozenInstanceError):
        second.excluded = False


def test_prefixed_namespace_sparse_melting_without_cycles():
    import re

    trace = RECORD.replace(AMP, "").replace("<cq>0</cq>", "<meltTemp>85.60</meltTemp>")
    xml = (
        document(well(384, trace))
        .replace("8</rows>", "16</rows>")
        .replace("12</columns>", "24</columns>")
    )
    xml = re.sub(r"<(/?)([A-Za-z])", r"<\1p:\2", xml).replace("xmlns=", "xmlns:p=")
    doc = parse(xml)
    assert list(doc.tables) == ["melting"]
    row = doc.tables["melting"].rows[0]
    assert (row.well, row.calls, row.raw_call) == ("P24", (85.6,), "85.60")


@pytest.mark.parametrize("kind", sorted(reader.SAMPLE_TYPES))
def test_types_and_source_exclusion(kind):
    trace = RECORD.replace(MELT, "").replace("<cq>0</cq>", "<excl/>")
    doc = parse(document(well(1, trace)).replace("unkn", kind))
    r = doc.tables["amplification"].rows[0]
    assert r.excluded and r.sample_type == kind and r.state == "missing"


@pytest.mark.parametrize(
    "change",
    [
        {"name": "data.xml"},
        {"name": "folder/rdml_data.xml"},
        {"name": "../rdml_data.xml"},
        {"duplicate": True},
        {"mode": stat.S_IFLNK},
        {"mode": stat.S_IFIFO},
        {"mode": stat.S_IFDIR},
        {"compression": zipfile.ZIP_BZIP2},
    ],
)
def test_require_one_plain_xml_member(change):
    data = archive(document(), **change)
    with pytest.raises(ValueError):
        recognize(data)


def test_ambiguous_or_damaged_content(monkeypatch):
    raw = document().encode()
    data = archive(raw)
    directory = data.rfind(b"PK\x01\x02")
    for i in (
        6,
        8,
        14,
        18,
        22,
        30,
        52,
        directory + 8,
        directory + 16,
        directory + 46,
        len(data) - 6,
    ):
        changed = bytearray(data)
        changed[i] ^= 1
        with pytest.raises(ValueError):
            recognize(bytes(changed))
    for altered in (
        data[:-5],
        data + b"junk",
        data[:25],
        data + data,
        b"PK\x05\x06" + bytes(18),
        data + bytes(MAX_ZIP_BYTES),
        archive(b""),
    ):
        with pytest.raises(ValueError):
            recognize(altered)
    # A declared length and CRC that match only the prefix must not truncate the stream.
    forged = bytearray(archive(raw + b" " * 4096))
    cd = forged.rfind(b"PK\x01\x02")
    for crc, length in [(14, 22), (cd + 16, cd + 24)]:
        struct.pack_into("<I", forged, crc, zlib.crc32(raw))
        struct.pack_into("<I", forged, length, len(raw))
    with pytest.raises(ValueError):
        recognize(bytes(forged))
    monkeypatch.setattr(reader, "MAX_XML_BYTES", len(raw) - 1)
    with pytest.raises(ValueError):
        recognize(data)


@pytest.mark.parametrize(
    "payload",
    [
        document().encode("utf-16"),
        document().encode("utf-32"),
        '<?xml version="1.0" encoding="ISO-8859-1"?>' + document(),
        '<?xml version="1.1"?>' + document(),
        b"\xef\xbb\xbf" * 2 + document().encode(),
        b"\0" + document().encode(),
        b"\xff" + document().encode(),
        document()[:-1],
        '<!DOCTYPE rdml [<!ENTITY a "1">]>' + document(),
        '<!DOCTYPE rdml SYSTEM "http://example.invalid/rdml.dtd">' + document(),
        "<?proc instruction?>" + document(),
        document().replace("xmlns=", 'xmlns:x="urn:x" xmlns='),
        document().replace("www.rdml.org", "example.org"),
        document(metadata="<documentation><react/></documentation>"),
        document(metadata="<documentation>" * 18 + "</documentation>" * 18),
        document(metadata="<documentation>" + "x" * 17000 + "</documentation>"),
        document(metadata="<!--" + "x" * 17000 + "-->"),
    ],
)
def test_refuse_unsupported_or_ambiguous_xml(payload):
    with pytest.raises(ValueError):
        recognize(archive(payload))


@pytest.mark.parametrize(
    ("source", "replacement"),
    [
        ('version="1.3"', 'version="1.2"'),
        ('version="1.3"', ""),
        (DYE, ""),
        (DYE, DYE * 2),
        (TARGET, TARGET * 2),
        (SAMPLE, SAMPLE * 2),
        ("unkn", "other"),
        ("toi", "unknown"),
        ("unkn", " unkn"),
        ("<type>unkn", '<type targetId="Gene">unkn'),
        ("<type>unkn</type>", "<type>unkn</type><type>std</type>"),
        ('<tar id="Gene"/>', '<tar id="Other"/>'),
        ('<sample id="Specimen"/>', '<sample id="Other"/>'),
        ('<sample id="Specimen"/>', '<sample id="Specimen">other</sample>'),
        (LAYOUT, ""),
        (LAYOUT, LAYOUT * 2),
        ("8</rows>", "08</rows>"),
        ("ABC", "123"),
        ("123", "ABC"),
        ('<run id="R">', '<run id="R"></run><run id="B">'),
        ('<experiment id="E">', '<experiment id="E"></experiment><experiment id="B">'),
        (well(), ""),
        (well(), well() * 2),
        (well(), well(97)),
        (well(), well(0)),
        (well(), well("01")),
        (RECORD, RECORD * 2),
        (RECORD, ""),
        (RECORD, "<partitions/>" + RECORD),
        ("<data>", '<data><tar id="Gene"/>'),
        ("<data>", "<data><excl/><excl/>"),
        ("<data>", "<data><cq>1</cq>"),
        ("<data>", "<data><unknown/>"),
        ("<data>", "<data><meltTemp>9;10</meltTemp>"),
        (AMP, ""),
        (AMP + MELT, ""),
        ("<cq>0</cq>", "<cq/>"),
        ("<cq>0</cq>", "<cq>-2</cq>"),
        ("<cq>0</cq>", "<cq> 1</cq>"),
        ("<adp>", "<adp><tmp>-1</tmp>"),
        ("4</cyc>", "3</cyc>"),
        ("4</cyc>", "04</cyc>"),
        ("4</cyc>", "4.0</cyc>"),
        ("61</tmp>", "60</tmp>"),
        ("61</tmp>", "60.0000000000000001</tmp>"),
        ("<fluor>0</fluor>", ""),
        ("0</fluor>", "-1</fluor>"),
        ("0</fluor>", "1e-3</fluor>"),
        ("0</fluor>", "NaN</fluor>"),
    ],
)
def test_refuse_structural_and_numeric_errors(source, replacement):
    xml = document()
    assert source in xml
    with pytest.raises(ValueError):
        parse(xml.replace(source, replacement))


@pytest.mark.parametrize(
    "change",
    [
        RECORD.replace(MELT, ""),
        RECORD.replace("60.00", "60"),
        RECORD.replace("4</cyc>", "5</cyc>"),
        RECORD.replace("<adp><cyc>3</cyc><fluor>0</fluor></adp>", ""),
    ],
)
def test_each_target_must_have_the_same_exact_axes(change):
    for wells in (well() + well(2, change), well(2, change) + well()):
        with pytest.raises(ValueError):
            parse(document(wells))


def test_duplicate_dye_and_hidden_call():
    duplicate = TARGET.replace("Gene", "Second")
    with pytest.raises(ValueError):
        parse(document(well(1, RECORD + RECORD.replace("Gene", "Second")), duplicate))
    with pytest.raises(ValueError, match="no recorded trace"):
        parse(document().replace(MELT, "<meltTemp>71</meltTemp>"))


@pytest.mark.parametrize(
    ("attribute", "limit"),
    [
        ("MAX_REACTIONS", 1),
        ("MAX_AXIS_POINTS", 1),
        ("MAX_POINTS_PER_ROLE", 3),
        ("MAX_XML_ELEMENTS", 10),
        ("MAX_IGNORED_ELEMENTS", 1),
    ],
)
def test_enforce_cumulative_bounds(monkeypatch, attribute, limit):
    monkeypatch.setattr(reader, attribute, limit)
    with pytest.raises(ValueError):
        parse(document(well() + well(2), "<documentation/><documentation/>"))


@pytest.mark.parametrize(
    "bad_name",
    [
        "",
        " ",
        " S1",
        "S1 ",
        "A" * (MAX_NAME_CHARS + 1),
        "S1\x7f",
        "S1\x85",
        "S1\u202e",
        "S1\u2066",
        "S1\u200e",
        "S1\u200f",
        "S1\u061c",
        "S1\u2028",
        "S1\ufeff",
        "S1\ufffd",
        "S1\u200b",
        "S1\xa0x",
        "/etc/passwd",
        "dir/sample",
        r"C:\lab\sample",
        "../secret",
        "..",
        ".",
        "file:///etc/passwd",
        "C:secret",
    ],
)
@pytest.mark.parametrize("kind", ["dye", "sample", "target"])
def test_labels_never_expose_invalid_identifiers(kind, bad_name):
    tag = {"sample": "Specimen", "target": "Gene", "dye": "Blue"}[kind]
    text = document().replace('id="' + tag + '"', 'id="' + bad_name + '"')
    with pytest.raises(ValueError) as error:
        parse(text)
    assert "Specimen" not in str(error.value) and "Gene" not in str(error.value)
