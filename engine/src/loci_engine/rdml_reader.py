"""Read original RDML 1.3 measurements from a single run, without interpreting the calls."""

from __future__ import annotations

import hashlib
import io
import math
import re
import stat
import struct
import sys
import zipfile
import zlib
from dataclasses import dataclass
from typing import Literal
from xml.etree.ElementTree import Element
from xml.parsers import expat

MAX_ZIP_BYTES = 8 * 1024 * 1024
MAX_XML_BYTES = 16 * 1024 * 1024
MAX_REACTIONS = 2048
MAX_AXIS_POINTS = 4096
MAX_POINTS_PER_ROLE = 250_000
MAX_NAME_CHARS = 128
MAX_NUMBER_CHARS = 64
MAX_CYCLE_CHARS = 12
MAX_ENUM_CHARS = 16
MAX_XML_DEPTH = 16
MAX_XML_ELEMENTS = 2_000_000
MAX_IGNORED_ELEMENTS = 50_000
MAX_ATTRS_PER_ELEMENT = 8
MAX_NAMESPACE_DECLS = 16
MAX_ELEMENT_TEXT_CHARS = 16_384

_NS_SEP = " "
_RDML_ENTRY_NAME = "rdml_data.xml"
RDML_NAMESPACE = "http://www.rdml.org"

SAMPLE_TYPES = frozenset({"unkn", "ntc", "nac", "std", "ntp", "nrt", "pos", "opt"})
TARGET_TYPES = frozenset({"toi", "ref"})
SUPPORTED_FORMATS = frozenset({(8, 12), (16, 24)})

_ZIP_SIGNATURES = (b"PK\x03\x04", b"PK\x05\x06", b"PK\x06\x06", b"PK\x07\x08", b"PK\x01\x02")

_POS_INT_RE = re.compile(r"^[1-9][0-9]*$", re.ASCII)
_PLAIN_DECIMAL_RE = re.compile(r"^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$", re.ASCII)
_UNAVAILABLE_CQ_RE = re.compile(r"^-1(?:\.0+)?$", re.ASCII)
_DRIVE_PREFIX_RE = re.compile(r"^[A-Za-z]:", re.ASCII)
_FORBIDDEN_TEXT_RE = re.compile(
    r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069\ufeff\ufffd]"
)


@dataclass(frozen=True, slots=True)
class Reaction:
    """Immutable single reaction trace from an RDML v1.3 run."""

    well: str
    sample: str
    sample_type: str
    target: str
    target_type: str
    dye: str
    react_id: int
    data_index: int
    excluded: bool
    raw_call: str
    calls: tuple[float, ...]
    state: Literal["reported", "missing", "unavailable"]
    values: tuple[float, ...]
    raw_values: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class Table:
    """Immutable parsed RDML v1.3 amplification or melting table."""

    role: Literal["amplification", "melting"]
    axis: tuple[int, ...] | tuple[float, ...]
    raw_axis: tuple[str, ...]
    rows: tuple[Reaction, ...]


@dataclass(frozen=True, slots=True)
class Document:
    """A single recorded run with its original plate layout."""

    tables: dict[str, Table]
    rows: int
    columns: int
    xml_sha256: str


def _require(ok, message="Unsupported or inconsistent RDML content."):
    if not ok:
        raise ValueError(message)


def _archive(data: bytes) -> bytes:
    """One regular member at the root. Reject ambiguous sizes, extra streams and trailing data."""
    _require(len(data) <= MAX_ZIP_BYTES, "RDML files must be at most 8 MiB.")
    # Bound the directory before ZipFile builds any entry objects. No spanning or Zip64.
    end = data.rfind(b"PK\x05\x06")
    if end < 30 or end + 22 > len(data):
        raise ValueError("Incomplete RDML archive.")
    disk, start_disk, count, total, size, offset, n = struct.unpack_from("<4H2IH", data, end + 4)
    _require(
        (disk, start_disk, count, total) == (0, 0, 1, 1)
        and offset + size == end
        and end + 22 + n == len(data)
        and 46 <= size <= 46 + 3 * 65535,
        "Choose a single RDML file with rdml_data.xml at its root.",
    )
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        entries = archive.infolist()
        _require(len(entries) == 1)
        info = entries[0]
        _require(
            info.orig_filename == _RDML_ENTRY_NAME
            and info.header_offset == info.volume == 0
            and not info.external_attr & 0x18
            and stat.S_IFMT(info.external_attr >> 16) in (0, stat.S_IFREG)
        )
        _require(
            info.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
            and not info.flag_bits & ~0x80E,
            "Use an unencrypted, stored or deflated RDML file.",
        )
        _require(
            0 < info.file_size <= MAX_XML_BYTES, "RDML XML must be nonempty and at most 16 MiB."
        )
        _require(size == 46 + len(_RDML_ENTRY_NAME) + len(info.extra) + len(info.comment))

    # A streaming writer may supply lengths immediately after the payload.
    flags, method = struct.unpack_from("<HH", data, 6)
    crc, compressed, expanded, name, extra = struct.unpack_from("<IIIHH", data, 14)
    _require(data.startswith(b"PK\x03\x04") and data[30 : 30 + name] == _RDML_ENTRY_NAME.encode())
    _require((flags, method) == (info.flag_bits, info.compress_type))
    begin = 30 + name + extra
    stop = begin + info.compress_size
    _require(stop <= offset)
    sizes = info.CRC, info.compress_size, info.file_size
    if flags & 8:
        trailer = struct.pack("<III", *sizes)
        _require(
            (crc, compressed, expanded) == (0, 0, 0)
            and data[stop:offset] in (trailer, b"PK\x07\x08" + trailer)
        )
    else:
        _require(stop == offset and (crc, compressed, expanded) == sizes)
    # ZipExtFile can truncate output to a forged size. Require the real end of the stream.
    payload = data[begin:stop]
    if method == zipfile.ZIP_DEFLATED:
        decoder = zlib.decompressobj(-15)
        payload = decoder.decompress(payload, info.file_size + 1)
        _require(decoder.eof and not decoder.unused_data and not decoder.unconsumed_tail)
    _require(
        len(payload) == info.file_size and zlib.crc32(payload) == info.CRC,
        "The RDML file is incomplete or damaged.",
    )
    return payload


# Match a closed set of trace fields. Unrelated metadata is skipped in place.
_METADATA = {
    "rdml": [
        "dateMade",
        "dateUpdated",
        "id",
        "experimenter",
        "documentation",
        "thermalCyclingConditions",
    ],
    "dye": ("description", "dyeChemistry"),
    "sample": [
        "description",
        "documentation",
        "xRef",
        "annotation",
        "interRunCalibrator",
        "quantity",
        "calibratorSample",
        "cdnaSynthesisMethod",
        "templateQuantity",
    ],
    "target": [
        "description",
        "documentation",
        "xRef",
        "amplificationEfficiencyMethod",
        "amplificationEfficiency",
        "amplificationEfficiencySE",
        "meltingTemperature",
        "detectionLimit",
        "sequences",
        "commercialAssay",
    ],
    "experiment": ("description", "documentation"),
    "run": [
        "description",
        "documentation",
        "experimenter",
        "instrument",
        "dataCollectionSoftware",
        "backgroundDeterminationMethod",
        "cqDetectionMethod",
        "thermalCyclingConditions",
        "runDate",
    ],
}
_NOTES = frozenset(
    [
        "note",
        "N0",
        "ampEffMet",
        "ampEff",
        "ampEffSE",
        "corrF",
        "corrP",
        "corrCq",
        "endPt",
        "bgFluor",
        "bgFluorSlp",
        "quantFluor",
        "excl",
    ]
)
_CHILDREN = {
    "rdml": {"experiment", "sample", "target", "dye"},
    "sample": {"type"},
    "target": {"type", "dyeId"},
    "experiment": {"run"},
    "run": {"pcrFormat", "react"},
    "pcrFormat": {"rows", "columns", "rowLabel", "columnLabel"},
    "react": {"sample", "data"},
    "data": {"tar", "cq", "meltTemp", "adp", "mdp", *_NOTES},
    "adp": {"cyc", "tmp", "fluor"},
    "mdp": {"tmp", "fluor"},
}
_RESERVED = {"rdml", "experiment", "run", "pcrFormat", "react", "data", "partitions", "adp", "mdp"}
_REFERENCES = {"tar", "dyeId", "sample", "target", "dye", "experiment", "run", "react"}
_TEXT = {"type", "cyc", "tmp", "fluor", "cq", "meltTemp", *_CHILDREN["pcrFormat"]}
_POINTS = {"amplification": ("adp", "cyc", "cq"), "melting": ("mdp", "tmp", "meltTemp")}


def _number(text):
    _require(
        len(text) <= MAX_NUMBER_CHARS and _PLAIN_DECIMAL_RE.fullmatch(text),
        "RDML readings must be nonnegative plain numbers.",
    )
    value = float(text)
    _require(
        math.isfinite(value) and (value >= sys.float_info.min or not text.strip("0.")),
        "An RDML value is outside the supported numerical range.",
    )
    return value


def _index(text):
    _require(
        len(text) <= MAX_CYCLE_CHARS and _POS_INT_RE.fullmatch(text),
        "Check the RDML reaction and cycle numbers.",
    )
    return int(text)


def _call(text, amp):
    if text is None:
        return "", (), "missing"
    if amp and len(text) <= MAX_NUMBER_CHARS and _UNAVAILABLE_CQ_RE.fullmatch(text):
        return text, (), "unavailable"
    return text, (_number(text),), "reported"


def _reference(node, tag):
    child = node.find(tag)
    _require(child is not None, "Missing RDML reference. Check sample, target and dye definitions.")
    return child.attrib["id"]


class _Reader:
    """Reduce each data element as it closes. Never build a tree for a whole plate."""

    def __init__(self):
        self.stack: list[Element] = []
        self.skipped = self.depth = self.count = self.namespaces = self.text_size = 0
        self.parts = []
        self.unique = set()
        self.layout = None
        self.dyes = set()
        self.samples = {}
        self.targets = {}
        self.wells = {}
        self.axes = {}
        self.counts = {"adp": 0, "mdp": 0}
        self.records = 0

    def namespace(self, prefix, uri):
        self.namespaces += 1
        _require(self.namespaces <= MAX_NAMESPACE_DECLS and uri == RDML_NAMESPACE)

    def start(self, name, attrs):
        ns, _, tag = name.rpartition(_NS_SEP)
        self.count += 1
        self.text_size = 0
        _require(
            self.count <= MAX_XML_ELEMENTS and len(self.stack) + self.depth < MAX_XML_DEPTH,
            "RDML document exceeds the supported complexity.",
        )
        _require(
            ns == RDML_NAMESPACE
            and len(attrs) <= MAX_ATTRS_PER_ELEMENT
            and all(_NS_SEP not in k and len(v) <= MAX_ELEMENT_TEXT_CHARS for k, v in attrs.items())
        )
        parent = self.stack[-1].tag if self.stack else None
        if self.depth or (tag in _METADATA.get(parent, ()) and len(self.stack) <= 3):
            self.skipped += 1
            _require(tag not in _RESERVED and self.skipped <= MAX_IGNORED_ELEMENTS)
            self.depth += 1
            return
        if parent is None:
            _require(
                tag == "rdml" and attrs == {"version": "1.3"}, "Choose an RDML version 1.3 file."
            )
        else:
            _require(
                tag in _CHILDREN.get(parent, ()), "Unsupported RDML field or reaction structure."
            )
            if parent == "sample":
                _require(len(self.stack) == 2)
            if tag in _REFERENCES:
                _require(set(attrs) == {"id"})
                value = attrs["id"]
                _require(
                    0 < len(value) <= MAX_NAME_CHARS
                    and value == value.strip()
                    and value.isprintable()
                    and value != "."
                    and not any(x in value for x in ("/", "\\", ".."))
                    and not _DRIVE_PREFIX_RE.match(value)
                    and not _FORBIDDEN_TEXT_RE.search(value),
                    "Unsupported RDML identifier.",
                )
            else:
                _require(not attrs, "Unsupported RDML attributes or sample type override.")
            if tag in ("experiment", "run", "pcrFormat"):
                _require(
                    tag not in self.unique,
                    "Choose one experiment and run with a single plate layout.",
                )
                self.unique.add(tag)
            if tag == "data":
                self.records += 1
                _require(self.records <= MAX_REACTIONS, "Too many RDML reactions.")
                self.trace_lengths = {"adp": 0, "mdp": 0}
                self.fields = set()
            elif tag in self.counts:
                self.trace_lengths[tag] += 1
                self.counts[tag] += 1
                _require(
                    self.trace_lengths[tag] <= MAX_AXIS_POINTS
                    and self.counts[tag] <= MAX_POINTS_PER_ROLE,
                    "RDML trace exceeds the supported size.",
                )
            elif parent == "data":
                _require(tag not in self.fields, "Duplicate RDML reaction field.")
                self.fields.add(tag)
        self.stack.append(Element(tag, attrs))

    def text(self, text):
        self.text_size += len(text)
        _require(self.text_size <= MAX_ELEMENT_TEXT_CHARS)
        if self.depth or not self.stack or self.stack[-1].tag in _NOTES:
            return
        if self.stack[-1].tag in _TEXT:
            _require(self.text_size <= max(MAX_ENUM_CHARS, MAX_NUMBER_CHARS))
            self.parts.append(text)
        elif text.strip():
            raise ValueError("Unexpected text in an RDML reference or container.")

    def end(self, _):
        if self.depth:
            self.depth -= 1
            return
        node = self.stack.pop()
        tag = node.tag
        parent = self.stack[-1] if self.stack else None
        if tag in _TEXT:
            node.text = "".join(self.parts)
            self.parts.clear()
        if tag in ("rdml", "experiment", "run"):
            return
        if parent.tag == "rdml":
            identifier = node.attrib["id"]
            registry = {"dye": self.dyes, "sample": self.samples, "target": self.targets}[tag]
            _require(
                identifier not in registry and len(registry) < MAX_IGNORED_ELEMENTS,
                "Duplicate or excessive RDML definitions.",
            )
            kind = node.findtext("type")
            if tag == "dye":
                self.dyes.add(identifier)
            elif tag == "sample":
                _require(kind in SAMPLE_TYPES, "Check the RDML sample type.")
                self.samples[identifier] = kind
            else:
                _require(kind in TARGET_TYPES, "Check the RDML target type.")
                self.targets[identifier] = (kind, _reference(node, "dyeId"))
        elif tag == "pcrFormat":
            grid = (_index(node.findtext("rows", "")), _index(node.findtext("columns", "")))
            _require(
                grid in SUPPORTED_FORMATS
                and node.findtext("rowLabel") == "ABC"
                and node.findtext("columnLabel") == "123",
                "Choose a 96 or 384 well plate with lettered rows and numbered columns.",
            )
            self.layout = grid
        elif tag == "data":
            self.read_data(node, _index(parent.attrib["id"]))
        elif tag == "react":
            identifier = _index(node.attrib["id"])
            _require(
                identifier in self.wells and self.wells[identifier][0] is None,
                "Missing data or duplicate RDML well.",
            )
            self.wells[identifier] = (_reference(node, "sample"), self.wells[identifier][1])
        else:
            if parent.tag != "data":
                _require(parent.find(tag) is None, "Duplicate RDML field.")
            parent.append(node)

    def read_data(self, node, identifier):
        _require(1 <= identifier <= 384, "Invalid RDML well address.")
        target = _reference(node, "tar")
        _, records = self.wells.setdefault(identifier, (None, []))
        values = {}
        for role, (point, coordinate, call) in _POINTS.items():
            raw_call, calls, state = _call(node.findtext(call), role == "amplification")
            points = node.findall(point)
            if not points:
                _require(state == "missing", "A reported RDML field has no recorded trace.")
                continue
            raw_axis = tuple(p.findtext(coordinate, "") for p in points)
            if role not in self.axes:
                parse = _index if point == "adp" else _number
                axis = tuple(map(parse, raw_axis))
                _require(
                    all(a < b for a, b in zip(axis[:-1], axis[1:], strict=True)),
                    "RDML coordinates must increase.",
                )
                self.axes[role] = axis, raw_axis
            _require(
                self.axes[role][1] == raw_axis,
                "The RDML reactions do not share the same recorded positions.",
            )
            if point == "adp":
                for p in points:
                    if (temp := p.findtext("tmp")) is not None:
                        _number(temp)
            raw = tuple(p.findtext("fluor", "") for p in points)
            values[role] = dict(
                raw_call=raw_call,
                calls=calls,
                state=state,
                raw_values=raw,
                values=tuple(map(_number, raw)),
            )
        _require(values, "Select a run with recorded fluorescence traces.")
        records.append((target, node.find("excl") is not None, values))

    def finish(self, digest):
        _require(
            self.layout and self.wells,
            "Choose one RDML run with a plate layout and recorded reactions.",
        )
        height, width = self.layout
        _require(all(dye in self.dyes for _, dye in self.targets.values()), "Undefined RDML dye.")
        rows = {role: [] for role in self.axes}
        for identifier, (sample, records) in sorted(self.wells.items()):
            _require(
                sample in self.samples and 1 <= identifier <= height * width,
                "Invalid RDML sample or well.",
            )
            y, x = divmod(identifier - 1, width)
            dyes = set()
            for i, (target, excluded, curves) in enumerate(records, 1):
                _require(target in self.targets, "Undefined RDML target.")
                _require(
                    curves.keys() == rows.keys(),
                    "Every reaction must include the same trace types.",
                )
                kind, dye = self.targets[target]
                _require(dye not in dyes, "A well has more than one reaction for the same dye.")
                dyes.add(dye)
                for role, curve in curves.items():
                    rows[role].append(
                        Reaction(
                            well=f"{chr(65 + y)}{x + 1}",
                            sample=sample,
                            sample_type=self.samples[sample],
                            target=target,
                            target_type=kind,
                            dye=dye,
                            react_id=identifier,
                            data_index=i,
                            excluded=excluded,
                            **curve,
                        )
                    )
        tables = {r: Table(r, *self.axes[r], tuple(records)) for r, records in rows.items()}
        return Document(tables, height, width, digest)


def _refuse(*_):
    raise ValueError("RDML must not include DTDs, processing instructions or external references.")


def _declaration(version, encoding, standalone):
    _require(
        version == "1.0" and (encoding or "utf-8").lower() == "utf-8",
        "Use UTF-8 XML in the RDML file.",
    )


def recognize(data: bytes) -> Document | None:
    """Return None for unrelated text exports. Never fall back after recognizing a ZIP."""
    if not isinstance(data, bytes):
        raise ValueError("RDML input must be bytes.")
    if not data.startswith(_ZIP_SIGNATURES):
        return None
    try:
        xml = _archive(data)
    except (
        zipfile.BadZipFile,
        zipfile.LargeZipFile,
        UnicodeError,
        RuntimeError,
        EOFError,
        OSError,
        struct.error,
        zlib.error,
    ):
        raise ValueError("Invalid or damaged RDML archive.") from None
    _require(b"\0" not in xml, "Use UTF-8 XML in the RDML file.")
    reader = _Reader()
    parser = expat.ParserCreate(encoding="utf-8", namespace_separator=_NS_SEP)
    parser.SetParamEntityParsing(expat.XML_PARAM_ENTITY_PARSING_NEVER)
    parser.XmlDeclHandler = _declaration
    parser.StartNamespaceDeclHandler = reader.namespace
    parser.StartDoctypeDeclHandler = parser.EntityDeclHandler = parser.ExternalEntityRefHandler = (
        _refuse
    )
    parser.ProcessingInstructionHandler = _refuse
    parser.CommentHandler = lambda t: _require(len(t) <= MAX_ELEMENT_TEXT_CHARS)
    parser.StartElementHandler = reader.start
    parser.EndElementHandler = reader.end
    parser.CharacterDataHandler = reader.text
    try:
        parser.Parse(xml, True)
    except expat.ExpatError:
        raise ValueError("Malformed XML in the RDML archive.") from None
    return reader.finish(hashlib.sha256(xml).hexdigest())
