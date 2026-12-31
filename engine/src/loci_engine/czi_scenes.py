"""Bounded read-only inspection and native crop reading of ordinary Zeiss CZI scenes.

Supports complete Gray8/Gray16 scenes with exact, non-overlapping level-zero
coverage in single-file CZI 1.0 streams. Unsupported or ambiguous layouts
raise :class:`CziError` so callers can fall back explicitly to Bio-Formats.

This module never accesses filesystem paths and never includes paths in errors
or channel display names.
"""

from __future__ import annotations

import io
import math
import re
import struct
import unicodedata
import xml.etree.ElementTree as ET
from collections import Counter
from collections.abc import Iterator
from dataclasses import dataclass, field
from decimal import Decimal, DecimalException, InvalidOperation
from typing import BinaryIO, Literal

import numpy as np

from .czi_codecs import (
    CODEC_RESERVE,
    LZW,
    MAX_LZW_BYTES,
    PREFIX_BYTES,
    ZSTD0,
    ZSTD1,
    CziError,
    _require,
    check_prefix,
    decode,
)

# Segment header and fixed binary structure layouts from Zeiss ZISRAW / CZI 1.0.
_SEG_HEADER = struct.Struct("<16sqq")
_FILE_HEADER = struct.Struct("<iiii16s16siqqiq")
_META_HEADER = struct.Struct("<ii")
_DIR_COUNT = struct.Struct("<i")
_DIR_ENTRY_DV = struct.Struct("<2siqiiBB4si")
_DIM_ENTRY_DV1 = struct.Struct("<4siifi")
_SUBBLOCK_PREFIX = struct.Struct("<iiq")

_SID_FILE = b"ZISRAWFILE\x00\x00\x00\x00\x00\x00"
_SID_DIRECTORY = b"ZISRAWDIRECTORY\x00"
_SID_METADATA = b"ZISRAWMETADATA\x00\x00"
_SID_SUBBLOCK = b"ZISRAWSUBBLOCK\x00\x00"
_SID_ATTDIR = b"ZISRAWATTDIR\x00\x00\x00\x00"

_FILE_HEADER_MIN_ALLOC = 512
_META_HEADER_SIZE = 256
_DIR_HEADER_SIZE = 128
_SUBBLOCK_MIN_HEADER_SIZE = 256

# Bounded parsing and decode limits.
MAX_XML_BYTES = 16 * 1024 * 1024
MAX_XML_DEPTH = 128
MAX_XML_NODES = 200_000
MAX_DIRECTORY_BYTES = 32 * 1024 * 1024
MAX_SUBBLOCKS = 65_536
MAX_DIMENSION_ENTRIES = 16
MAX_SCENES = 4_096
MAX_CHANNELS = 64
MAX_AXIS_PIXELS = 65_536
MAX_READ_BYTES = 256 * 1024 * 1024
MAX_CHANNEL_NAME_LENGTH = 160

_PIXEL_TYPE_INFO: dict[int, tuple[Literal["uint8", "uint16"], str, int]] = {
    0: ("uint8", "Gray8", 1),
    1: ("uint16", "Gray16", 2),
}
_PIXEL_TYPE_NAME_TO_CODE = {"Gray8": 0, "Gray16": 1}
_KNOWN_DIMS = frozenset(("X", "Y", "Z", "C", "T", "R", "S", "I", "H", "V", "B", "M"))
_SINGLETON_EXTRA_DIMS = frozenset(("H", "R", "I", "V", "B"))
_SINGLETON_META_SIZE_TAGS = ("SizeH", "SizeR", "SizeI", "SizeV", "SizeB")

_FLOAT_RE = re.compile(r"^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$")
_INT_RE = re.compile(r"^[0-9]{1,12}$")
_CHANNEL_ID_RE = re.compile(r"^Channel:([0-9]{1,6})$")
_UNSAFE_PATH_PREFIX_RE = re.compile(r"(?:^[A-Za-z]:|://|\bfile:)", re.IGNORECASE)
_XML_PROLOG_DISALLOWED_RE = re.compile(r"<!\s*(?:DOCTYPE|ENTITY)", re.IGNORECASE)


def _is_exact_int(value: object) -> bool:
    return type(value) is int


def _read_exact(stream: BinaryIO, count: int) -> bytes | bytearray:
    if count < 0:
        raise CziError("Invalid negative read length.")
    if count == 0:
        return b""
    # A short-reading stream must not retain a Python object per tiny chunk.
    buffer = None
    remaining = count
    while remaining > 0:
        try:
            request = remaining if buffer is None else min(remaining, 64 << 10)
            chunk = stream.read(request)
        except (OSError, ValueError, TypeError):
            raise CziError("Failed to read from the CZI stream.") from None
        if not isinstance(chunk, (bytes, bytearray)) or not chunk:
            raise CziError("Unexpected end of CZI stream.")
        _require(len(chunk) <= request, "CZI stream returned more bytes than requested.")
        if buffer is None:
            if len(chunk) == count:
                return chunk
            buffer = bytearray(count)
        start = count - remaining
        buffer[start : start + len(chunk)] = chunk
        remaining -= len(chunk)
    return buffer


def _seek_exact(stream: BinaryIO, offset: int) -> None:
    try:
        pos = stream.seek(offset, io.SEEK_SET)
    except (OSError, ValueError, TypeError):
        raise CziError("Failed to seek in the CZI stream.") from None
    if pos != offset:
        raise CziError("Unexpected seek position in the CZI stream.")


def _stream_length(stream: BinaryIO) -> int:
    try:
        end = stream.seek(0, io.SEEK_END)
    except (OSError, ValueError, TypeError):
        raise CziError("CZI stream must be seekable.") from None
    if not _is_exact_int(end) or end < 0:
        raise CziError("Could not determine CZI stream size.")
    return end


def _read_segment_header(
    stream: BinaryIO, offset: int, size: int, expected_id: bytes
) -> tuple[int, int, int]:
    _require(
        offset >= 0 and offset + _SEG_HEADER.size <= size,
        "CZI segment offset out of bounds.",
    )
    _seek_exact(stream, offset)
    seg_id, alloc_size, used_size = _SEG_HEADER.unpack(_read_exact(stream, _SEG_HEADER.size))
    _require(seg_id == expected_id, "Missing or invalid CZI segment header.")
    _require(
        alloc_size >= 0 and offset + _SEG_HEADER.size + alloc_size <= size,
        "CZI segment size exceeds stream bounds.",
    )
    _require(0 <= used_size <= alloc_size, "CZI segment used size exceeds allocated size.")
    effective_used = alloc_size if used_size == 0 else used_size
    return alloc_size, used_size, effective_used


def _parse_dim_name(raw: bytes) -> str:
    stripped = raw.rstrip(b"\x00")
    _require(
        len(stripped) == 1 and b"\x00" not in stripped and stripped == raw[:1],
        "Malformed CZI dimension identifier.",
    )
    name = stripped.decode("ascii", errors="strict")
    _require(name in _KNOWN_DIMS, "Unsupported CZI dimension identifier.")
    return name


@dataclass(frozen=True, slots=True)
class _DimEntry:
    name: str
    start: int
    size: int
    start_coordinate: float
    stored_size: int


@dataclass(frozen=True, slots=True)
class _DirEntry:
    pixel_type: int
    file_position: int
    compression: int
    pyramid_type: int
    dims: tuple[_DimEntry, ...]
    dim_map: dict[str, _DimEntry]

    def start(self, axis: str) -> int:
        return self.dim_map[axis].start if axis in self.dim_map else 0


def _parse_dv_entry(buf: memoryview, offset: int) -> tuple[_DirEntry, int]:
    _require(offset + _DIR_ENTRY_DV.size <= len(buf), "Truncated CZI directory entry.")
    (
        schema,
        pixel_type,
        file_pos,
        file_part,
        compression,
        pyramid_type,
        _spare1,
        _spare2,
        dim_count,
    ) = _DIR_ENTRY_DV.unpack_from(buf, offset)
    _require(schema == b"DV", "Unsupported CZI directory entry schema.")
    _require(
        pixel_type in _PIXEL_TYPE_INFO,
        "Unsupported CZI pixel type; only Gray8 and Gray16 scalar planes are supported.",
    )
    _require(file_part == 0, "Multi-file CZI streams are not supported.")
    _require(compression in (0, LZW, ZSTD0, ZSTD1), "Compressed CZI codec is unsupported.")
    _require(pyramid_type in (0, 2), "Pyramidal CZI layout is unsupported.")
    _require(
        2 <= dim_count <= MAX_DIMENSION_ENTRIES,
        "CZI directory entry dimension count is out of supported bounds.",
    )
    end = offset + _DIR_ENTRY_DV.size + dim_count * _DIM_ENTRY_DV1.size
    _require(end <= len(buf), "Truncated CZI dimension entries.")

    dims: list[_DimEntry] = []
    seen: set[str] = set()
    cur = offset + _DIR_ENTRY_DV.size
    for _ in range(dim_count):
        raw_name, start, dim_size, start_coord, stored_size = _DIM_ENTRY_DV1.unpack_from(buf, cur)
        cur += _DIM_ENTRY_DV1.size
        try:
            name = _parse_dim_name(raw_name)
        except UnicodeDecodeError:
            raise CziError("Non-ASCII CZI dimension identifier.") from None
        _require(name not in seen, "Duplicate dimension entry in CZI subblock.")
        seen.add(name)
        _require(dim_size > 0, "CZI dimension size must be positive.")
        _require(math.isfinite(start_coord), "Non-finite CZI dimension start coordinate.")

        if name in ("X", "Y"):
            _require(
                1 <= dim_size <= MAX_AXIS_PIXELS,
                "CZI spatial dimension exceeds supported bounds.",
            )
            if pyramid_type:
                _require(
                    0 < stored_size < dim_size and dim_size % stored_size == 0,
                    "Pyramidal CZI subblock lacks a clear integer reduction.",
                )
            else:
                _require(
                    stored_size == dim_size,
                    "Downsampled or zoomed CZI subblocks are not supported.",
                )
        elif name in ("S", "C", "Z", "T"):
            _require(
                dim_size == 1 and stored_size in (0, 1) and start >= 0,
                "CZI subblock must address a single non-negative C/Z/T/S plane.",
            )
        elif name == "M":
            _require(
                dim_size == 1 and stored_size in (0, 1) and 0 <= start < MAX_SUBBLOCKS,
                "Invalid CZI mosaic index.",
            )
        else:
            _require(
                name in _SINGLETON_EXTRA_DIMS
                and dim_size == 1
                and stored_size in (0, 1)
                and start == 0,
                "CZI files with varying auxiliary dimensions are not supported.",
            )
        dims.append(_DimEntry(name, start, dim_size, start_coord, stored_size))

    _require("X" in seen and "Y" in seen, "CZI subblock is missing X or Y dimensions.")
    dim_map = {d.name: d for d in dims}
    if pyramid_type:
        x, y = dim_map["X"], dim_map["Y"]
        _require(
            x.size // x.stored_size == y.size // y.stored_size and "M" not in dim_map,
            "Pyramidal CZI subblock has ambiguous scaling or tile indexing.",
        )
    return _DirEntry(pixel_type, file_pos, compression, pyramid_type, tuple(dims), dim_map), end


def _parse_xml_strict(raw_xml: bytes | bytearray) -> ET.Element:
    _require(b"\x00" not in raw_xml, "CZI XML metadata contains NUL bytes.")
    try:
        xml_text = raw_xml.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise CziError("CZI XML metadata is not valid UTF-8.") from None
    _require(
        _XML_PROLOG_DISALLOWED_RE.search(xml_text) is None,
        "CZI XML metadata contains disallowed DTD or entity declarations.",
    )
    depth = 0
    nodes = 0
    try:
        parser = ET.iterparse(io.StringIO(xml_text), events=("start", "end"))
        for event, _elem in parser:
            if event == "start":
                depth += 1
                nodes += 1
                _require(
                    depth <= MAX_XML_DEPTH and nodes <= MAX_XML_NODES,
                    "CZI XML metadata exceeds structural bounds.",
                )
            else:
                depth -= 1
    except CziError:
        raise
    except ET.ParseError:
        raise CziError("Malformed CZI XML metadata.") from None

    root = parser.root
    _require(root is not None and root.tag == "ImageDocument", "Invalid CZI XML root element.")
    return root


def _parse_xml_int(text: str | None, *, min_value: int, message: str) -> int:
    _require(text is not None, message)
    stripped = text.strip()
    _require(_INT_RE.fullmatch(stripped) is not None, message)
    value = int(stripped)
    _require(value >= min_value, message)
    return value


def _parse_xml_decimal(text: str | None, *, message: str) -> Decimal:
    _require(text is not None, message)
    stripped = text.strip()
    _require(len(stripped) <= 64 and _FLOAT_RE.fullmatch(stripped) is not None, message)
    try:
        dec = Decimal(stripped)
    except InvalidOperation:
        raise CziError(message) from None
    _require(dec.is_finite(), message)
    return dec


def _decimal_to_float(dec: Decimal, *, message: str) -> float:
    try:
        value = float(dec)
    except (OverflowError, ValueError):
        raise CziError(message) from None
    _require(math.isfinite(value), message)
    _require(value != 0.0 or dec.is_zero(), message)
    return value


def _safe_channel_name(raw: str | None, index: int) -> str:
    default = f"Channel {index + 1}"
    if not raw:
        return default
    cleaned = " ".join(raw.split())
    if not cleaned or len(cleaned) > MAX_CHANNEL_NAME_LENGTH:
        return default
    if any(unicodedata.category(ch) in ("Cc", "Cf", "Cs") for ch in cleaned):
        return default
    if "/" in cleaned or "\\" in cleaned or ".." in cleaned:
        return default
    if _UNSAFE_PATH_PREFIX_RE.search(cleaned) is not None:
        return default
    if cleaned.casefold() == "(name not specified)":
        return default
    return cleaned


def _parse_spacing_um(
    metadata_el: ET.Element, *, max_depth: int
) -> tuple[float | None, float | None, float | None]:
    items = metadata_el.find("Scaling/Items")
    if items is None:
        return (None, None, None)

    metres: dict[str, Decimal] = {}
    for dist in items.findall("Distance"):
        axis = dist.get("Id", "").strip()
        _require(axis in ("X", "Y", "Z"), "Unsupported distance scaling axis in CZI metadata.")
        _require(axis not in metres, "Duplicate axis scaling entry in CZI metadata.")
        _require(
            len(dist.findall("Value")) == 1 and len(dist.findall("Unit")) <= 1,
            "Missing or ambiguous CZI distance scaling.",
        )
        unit_el = dist.find("Unit")
        if unit_el is not None and unit_el.text is not None and unit_el.text.strip():
            unit = unit_el.text.strip().casefold()
            _require(
                unit in ("m", "meter", "metre"),
                "Unsupported distance scaling unit in CZI metadata.",
            )
        val_el = dist.find("Value")
        metres[axis] = _parse_xml_decimal(
            val_el.text if val_el is not None else None,
            message="Invalid physical scaling value in CZI metadata.",
        )

    # pylibCZIrw.write_metadata defaults all three scales to zero. Only
    # this complete sentinel means unknown calibration, never a zero spacing.
    if metres.keys() == {"X", "Y", "Z"} and all(m.is_zero() for m in metres.values()):
        return (None, None, None)
    axes: dict[str, float] = {}
    for axis, dec_m in metres.items():
        if axis == "Z" and dec_m.is_zero() and max_depth == 1:
            continue
        _require(dec_m > 0, "CZI physical scaling must be positive.")
        try:
            microns = dec_m * Decimal(1_000_000)
        except DecimalException:
            raise CziError("CZI physical scaling overflowed or underflowed.") from None
        _require(microns > 0, "CZI physical scaling underflowed.")
        axes[axis] = _decimal_to_float(
            microns, message="CZI physical scaling overflowed or underflowed."
        )

    x_um = axes.get("X")
    y_um = axes.get("Y")
    z_um = axes.get("Z")
    _require(
        (x_um is None) == (y_um is None),
        "Incomplete X/Y physical scaling in CZI metadata.",
    )
    return (x_um, y_um, z_um)


def _parse_interval_s(info_img: ET.Element, *, max_frames: int) -> float | None:
    t_el = info_img.find("Dimensions/T")
    if t_el is None:
        return None
    interval_el = t_el.find("Positions/Interval")
    if interval_el is None:
        return None
    inc_el = interval_el.find("Increment")
    if inc_el is None:
        return None
    for parent in (t_el, interval_el):
        unit_el = parent.find("Unit")
        if unit_el is not None and unit_el.text is not None and unit_el.text.strip():
            unit = unit_el.text.strip().casefold()
            _require(
                unit in ("s", "sec", "second", "seconds"),
                "Unsupported time interval unit in CZI metadata.",
            )
    dec_s = _parse_xml_decimal(inc_el.text, message="Invalid time interval value in CZI metadata.")
    _require(dec_s >= 0, "Negative time interval in CZI metadata.")
    if max_frames <= 1:
        return None
    _require(dec_s > 0, "Non-positive time interval in multi-frame CZI metadata.")
    return _decimal_to_float(
        dec_s, message="Time interval overflowed or underflowed in CZI metadata."
    )


@dataclass(frozen=True, slots=True)
class _Tile:
    x: int
    y: int
    width: int
    height: int
    offset: int
    size: int
    compression: int

    def copy_into(self, stream: BinaryIO, target: np.ndarray, x: int, y: int, step: int) -> None:
        """Place original samples from one tile, releasing its buffers before the next."""
        rows, cols = target.shape
        itemsize = target.itemsize
        dtype = target.dtype.newbyteorder("<")
        if self.compression:
            _seek_exact(stream, self.offset)
            decoded, split = decode(
                _read_exact(stream, self.size),
                self.compression,
                self.width * self.height * itemsize,
                itemsize,
            )
            ys = slice(y, y + rows * step, step)
            xs = slice(x, x + cols * step, step)
            if split:
                # Zstd1 stores ALL low bytes, then ALL high bytes. Scatter the
                # chosen samples into the native destination without a second tile.
                planes = np.frombuffer(decoded, np.uint8).reshape(2, self.height, self.width)
                octets = target.view(np.uint8)
                low = 0 if np.little_endian else 1
                octets[:, low::2] = planes[0, ys, xs]
                octets[:, 1 - low :: 2] = planes[1, ys, xs]
            else:
                target[:] = np.frombuffer(decoded, dtype).reshape(self.height, self.width)[ys, xs]
            return

        stride = self.width * itemsize
        offset = self.offset + y * stride + x * itemsize
        if step == 1 and cols == self.width:
            _seek_exact(stream, offset)
            target[:] = np.frombuffer(_read_exact(stream, rows * stride), dtype).reshape(rows, cols)
            return
        count = ((cols - 1) * step + 1) * itemsize
        for row in range(rows):
            _seek_exact(stream, offset + row * step * stride)
            target[row] = np.frombuffer(_read_exact(stream, count), dtype)[::step]


def _intersection(grid: range, start: int, length: int) -> slice:
    """Indices of a scene-local sampling grid inside a half-open tile interval."""
    first = (start - grid.start + grid.step - 1) // grid.step
    stop = (start + length - grid.start + grid.step - 1) // grid.step
    return slice(max(first, 0), min(stop, len(grid)))


@dataclass(frozen=True, slots=True)
class _ReadPlan:
    tiles: tuple[_Tile, ...]
    xs: range
    ys: range
    dtype: np.dtype
    stream_size: int
    peak_bytes: int = field(init=False)

    def _parts(self) -> Iterator[tuple[_Tile, slice, slice]]:
        for tile in self.tiles:
            rows = _intersection(self.ys, tile.y, tile.height)
            cols = _intersection(self.xs, tile.x, tile.width)
            if rows.start < rows.stop and cols.start < cols.stop:
                yield tile, rows, cols

    def __post_init__(self) -> None:
        """Admit output and the largest live workspace before accessing payloads."""
        output = len(self.ys) * len(self.xs) * self.dtype.itemsize
        _require(output <= MAX_READ_BYTES, "Requested crop exceeds the bounded read memory limit.")
        scratch = 0
        compressed_work = lzw_bytes = samples = 0
        for tile, rows, cols in self._parts():
            _require(
                tile.offset >= 0 and tile.offset + tile.size <= self.stream_size,
                "Subblock pixel payload exceeds validated stream bounds.",
            )
            samples += (rows.stop - rows.start) * (cols.stop - cols.start)
            if tile.compression:
                decoded = tile.width * tile.height * self.dtype.itemsize
                compressed_work += tile.size + decoded
                work = tile.size + decoded + CODEC_RESERVE
                if tile.compression == LZW:
                    lzw_bytes += tile.size
                    # Older imagecodecs builds store expanded dictionary
                    # strings. Allow the previous and new buffers at realloc.
                    work += 2 * decoded
                scratch = max(scratch, work)
            else:
                columns = cols.stop - cols.start
                row_bytes = ((columns - 1) * self.xs.step + 1) * self.dtype.itemsize
                full_width = self.xs.step == 1 and columns == tile.width
                scratch = max(scratch, row_bytes * (rows.stop - rows.start if full_width else 1))
        _require(samples == len(self.ys) * len(self.xs), "Incomplete CZI sampling grid.")
        _require(
            compressed_work <= MAX_READ_BYTES and lzw_bytes <= MAX_LZW_BYTES,
            "Requested CZI region exceeds the cumulative compressed read limit.",
        )
        object.__setattr__(self, "peak_bytes", output + scratch)

    def read(self, stream: BinaryIO) -> np.ndarray:
        out = np.empty((len(self.ys), len(self.xs)), dtype=self.dtype)
        for tile, rows, cols in self._parts():
            tile.copy_into(
                stream,
                out[rows, cols],
                self.xs[cols.start] - tile.x,
                self.ys[rows.start] - tile.y,
                self.xs.step,
            )
        return out


@dataclass(frozen=True, slots=True)
class CziScene:
    """Validated geometry, calibration, and plane index for one CZI scene."""

    index: int
    width: int
    height: int
    channels: int
    depth: int
    frames: int
    dtype: Literal["uint8", "uint16"]
    names: tuple[str, ...]
    spacing_um: tuple[float | None, float | None, float | None]
    interval_s: float | None
    _planes: tuple[tuple[_Tile, ...], ...] = field(default=(), repr=False, compare=False)
    _stream_size: int = field(default=0, repr=False, compare=False)

    @property
    def tiled(self) -> bool:
        return bool(self._planes and len(self._planes[0]) > 1)

    def plan_read(
        self, *, c: int, z: int, t: int, x: int, y: int, width: int, height: int, step: int = 1
    ) -> _ReadPlan:
        for value in (c, z, t, x, y, width, height, step):
            _require(_is_exact_int(value), "Read coordinates and dimensions must be integers.")
        _require(0 <= c < self.channels, "Channel index out of bounds.")
        _require(0 <= z < self.depth, "Z index out of bounds.")
        _require(0 <= t < self.frames, "Time index out of bounds.")
        _require(width > 0 and height > 0 and step > 0, "Crop sizes and step must be positive.")
        _require(
            x >= 0 and y >= 0 and x + width <= self.width and y + height <= self.height,
            "Crop rectangle exceeds scene bounds.",
        )
        _require(self.dtype in ("uint8", "uint16"), "Unsupported scene dtype.")
        _require(
            len(self._planes) == self.frames * self.depth * self.channels,
            "Scene plane table is uninitialized or invalid.",
        )
        return _ReadPlan(
            self._planes[(t * self.depth + z) * self.channels + c],
            range(x, x + width, step),
            range(y, y + height, step),
            np.dtype(self.dtype),
            self._stream_size,
        )

    def read(
        self, stream: BinaryIO, *, c: int, z: int, t: int, x: int, y: int, width: int, height: int
    ) -> np.ndarray:
        """Return a native-endian, contiguous (height, width) rectangle."""
        plan = self.plan_read(c=c, z=z, t=t, x=x, y=y, width=width, height=height)
        return plan.read(stream)


def _check_non_overlapping(intervals: list[tuple[int, int]]) -> None:
    intervals.sort()
    prev_end = 0
    for start, end in intervals:
        _require(start >= prev_end, "Overlapping CZI segments detected.")
        prev_end = end


@dataclass(frozen=True, slots=True)
class _Layout:
    index: int
    width: int
    height: int
    channels: int
    depth: int
    frames: int
    pixel_type: int
    planes: tuple[tuple[_Tile, ...], ...]


def _check_cover(tiles: tuple[_Tile, ...], width: int, height: int) -> None:
    # Signed corners are the 2D finite difference of the pixel coverage
    # function. Their double prefix sum recovers the count at every (x, y).
    # Equality with one rectangle proves count == 1 throughout, including
    # T-junctions and cases where a gap and an overlap have equal area.
    corners: Counter[tuple[int, int]] = Counter()
    for tile in tiles:
        left, top = tile.x, tile.y
        right, bottom = left + tile.width, top + tile.height
        corners[left, top] += 1
        corners[right, top] -= 1
        corners[left, bottom] -= 1
        corners[right, bottom] += 1
    _require(
        corners == Counter({(0, 0): 1, (width, 0): -1, (0, height): -1, (width, height): 1}),
        "Mosaic CZI tiles overlap or leave gaps in the scene.",
    )


def _scene_layout(index: int, items: list[tuple[_DirEntry, int, int]]) -> _Layout:
    native = [entry for entry, _, _ in items if not entry.pyramid_type]
    _require(bool(native), "Pyramidal CZI scene has no native pixels.")
    x0 = min(entry.start("X") for entry in native)
    y0 = min(entry.start("Y") for entry in native)
    width = max(entry.start("X") + entry.dim_map["X"].size for entry in native) - x0
    height = max(entry.start("Y") + entry.dim_map["Y"].size for entry in native) - y0
    _require(
        width <= MAX_AXIS_PIXELS and height <= MAX_AXIS_PIXELS,
        "CZI scene exceeds supported spatial bounds.",
    )
    pixel_type = native[0].pixel_type
    has_m = "M" in native[0].dim_map
    # Key by actual axis indices, never acquisition order or stage location.
    planes: dict[tuple[int, int, int], dict[tuple[int, ...], _Tile]] = {}
    reduced: dict[tuple[int, int, int, int], list[_Tile]] = {}
    for entry, offset, size in items:
        _require(entry.pixel_type == pixel_type, "Mixed pixel types within a CZI scene.")
        x, y = entry.dim_map["X"], entry.dim_map["Y"]
        key = (entry.start("T"), entry.start("Z"), entry.start("C"))
        tile = _Tile(x.start - x0, y.start - y0, x.size, y.size, offset, size, entry.compression)
        if entry.pyramid_type:
            factor = x.size // x.stored_size
            reduced.setdefault((*key, factor), []).append(tile)
            continue
        _require(("M" in entry.dim_map) == has_m, "Inconsistent presence of CZI axis M.")
        layout = planes.setdefault(key, {})
        position = (tile.y, tile.x, tile.height, tile.width, entry.start("M"))
        _require(position not in layout, "Duplicate subblock coordinates in CZI scene.")
        layout[position] = tile

    frames = len({key[0] for key in planes})
    depth = len({key[1] for key in planes})
    channels = len({key[2] for key in planes})
    _require(
        channels <= MAX_CHANNELS
        and all(t < frames and z < depth and c < channels for t, z, c in planes),
        "CZI C/Z/T indices must be contiguous starting from 0 and within bounds.",
    )
    _require(len(planes) == frames * depth * channels, "CZI scene is missing C/Z/T planes.")
    reference = planes[0, 0, 0]
    if has_m:
        _require(
            {pos[-1] for pos in reference} == set(range(len(reference))),
            "CZI mosaic indices must be unique and contiguous starting from 0.",
        )
    _check_cover(tuple(reference.values()), width, height)
    ordered = []
    for key in sorted(planes):
        plane = planes[key]
        _require(
            plane.keys() == reference.keys(),
            "Mosaic or variable-geometry CZI layout differs between planes.",
        )
        ordered.append(tuple(plane[pos] for pos in reference))

    # A legacy pyramid flag alone is insufficient. Each omitted layer must
    # also have an explicit reduction and cover an existing native plane.
    for (t, z, c, _), tiles in reduced.items():
        _require((t, z, c) in planes, "Pyramidal CZI subblocks lack a matching native plane.")
        _check_cover(tuple(tiles), width, height)
    return _Layout(index, width, height, channels, depth, frames, pixel_type, tuple(ordered))


def inspect_czi(stream: BinaryIO, size: int) -> tuple[CziScene, ...]:
    """Validate and inspect a scalar CZI stream into immutable scenes."""
    _require(
        _is_exact_int(size) and size >= _SEG_HEADER.size + _FILE_HEADER_MIN_ALLOC,
        "CZI stream is too small or has an invalid size.",
    )
    actual_size = _stream_length(stream)
    _require(actual_size == size, "CZI stream length does not match declared size.")

    # 1. File header segment at offset 0.
    file_alloc, _file_used, file_eff_used = _read_segment_header(stream, 0, size, _SID_FILE)
    _require(
        file_alloc >= _FILE_HEADER_MIN_ALLOC and file_eff_used >= _FILE_HEADER.size,
        "Invalid CZI file header segment size.",
    )
    (
        major,
        minor,
        _res1,
        _res2,
        primary_guid,
        file_guid,
        file_part,
        dir_pos,
        meta_pos,
        update_pending,
        att_dir_pos,
    ) = _FILE_HEADER.unpack(_read_exact(stream, _FILE_HEADER.size))
    _require(major == 1 and minor == 0, "Unsupported CZI format version.")
    _require(file_part == 0 and primary_guid == file_guid, "Multi-file CZI sets are not supported.")
    _require(update_pending == 0, "CZI file has pending updates and may be incomplete.")

    file_end = _SEG_HEADER.size + file_alloc
    _require(
        dir_pos >= file_end and dir_pos + _SEG_HEADER.size <= size,
        "Invalid CZI subblock directory position.",
    )
    _require(
        meta_pos >= file_end and meta_pos + _SEG_HEADER.size <= size,
        "CZI metadata segment is missing or out of bounds.",
    )
    _require(
        att_dir_pos == 0 or (att_dir_pos >= file_end and att_dir_pos + _SEG_HEADER.size <= size),
        "Invalid CZI attachment directory position.",
    )

    # 2. Global XML metadata segment.
    meta_alloc, meta_used, meta_eff_used = _read_segment_header(
        stream, meta_pos, size, _SID_METADATA
    )
    _require(
        meta_alloc >= _META_HEADER_SIZE and meta_eff_used >= _META_HEADER_SIZE,
        "Invalid CZI metadata segment size.",
    )
    xml_size, meta_att_size = _META_HEADER.unpack(_read_exact(stream, _META_HEADER.size))
    _require(
        0 < xml_size <= MAX_XML_BYTES and meta_att_size >= 0,
        "CZI XML metadata size is invalid or exceeds bounds.",
    )
    meta_content_end = _META_HEADER_SIZE + xml_size + meta_att_size
    _require(
        meta_content_end <= meta_alloc and (meta_used == 0 or meta_content_end <= meta_eff_used),
        "CZI metadata payload exceeds segment bounds.",
    )
    _seek_exact(stream, meta_pos + _SEG_HEADER.size + _META_HEADER_SIZE)
    xml_root = _parse_xml_strict(_read_exact(stream, xml_size))

    # 3. SubBlock directory segment.
    dir_alloc, dir_used, dir_eff_used = _read_segment_header(stream, dir_pos, size, _SID_DIRECTORY)
    _require(
        _DIR_HEADER_SIZE <= dir_eff_used <= MAX_DIRECTORY_BYTES,
        "CZI subblock directory size is invalid or exceeds bounds.",
    )
    dir_payload = _read_exact(stream, dir_eff_used)
    (entry_count,) = _DIR_COUNT.unpack_from(dir_payload, 0)
    _require(
        1 <= entry_count <= MAX_SUBBLOCKS,
        "CZI subblock count is zero or exceeds supported bounds.",
    )

    dir_view = memoryview(dir_payload)
    entries: list[_DirEntry] = []
    cursor = _DIR_HEADER_SIZE
    for _ in range(entry_count):
        entry, cursor = _parse_dv_entry(dir_view, cursor)
        file_pos = entry.file_position
        _require(
            file_pos >= file_end and file_pos + _SEG_HEADER.size <= size,
            "CZI subblock offset is out of bounds.",
        )
        entries.append(entry)
    if dir_used > 0:
        _require(cursor == dir_used, "CZI subblock directory length does not match its entries.")
    else:
        _require(cursor <= dir_alloc, "CZI subblock directory exceeds allocated segment size.")

    # 4. Validate every actual SubBlockSegment header against its directory entry.
    intervals: list[tuple[int, int]] = [
        (0, file_end),
        (meta_pos, meta_pos + _SEG_HEADER.size + meta_alloc),
        (dir_pos, dir_pos + _SEG_HEADER.size + dir_alloc),
    ]
    if att_dir_pos > 0:
        att_alloc, _att_used, _att_eff = _read_segment_header(
            stream, att_dir_pos, size, _SID_ATTDIR
        )
        intervals.append((att_dir_pos, att_dir_pos + _SEG_HEADER.size + att_alloc))
    payloads: list[tuple[int, int]] = []
    for entry in entries:
        sb_alloc, sb_used, sb_eff_used = _read_segment_header(
            stream, entry.file_position, size, _SID_SUBBLOCK
        )
        _require(
            sb_alloc >= _SUBBLOCK_MIN_HEADER_SIZE and sb_eff_used >= _SUBBLOCK_MIN_HEADER_SIZE,
            "Invalid CZI subblock segment size.",
        )
        intervals.append((entry.file_position, entry.file_position + _SEG_HEADER.size + sb_alloc))

        inline_header_len = (
            _SUBBLOCK_PREFIX.size + _DIR_ENTRY_DV.size + len(entry.dims) * _DIM_ENTRY_DV1.size
        )
        _require(inline_header_len <= sb_eff_used, "Truncated CZI subblock header.")
        raw_sb_header = _read_exact(stream, inline_header_len)
        sb_meta_size, sb_att_size, sb_data_size = _SUBBLOCK_PREFIX.unpack_from(raw_sb_header, 0)
        _require(
            sb_meta_size >= 0 and sb_att_size >= 0 and sb_data_size > 0,
            "Invalid CZI subblock payload sizes.",
        )

        inline, parsed_end = _parse_dv_entry(memoryview(raw_sb_header), _SUBBLOCK_PREFIX.size)
        _require(parsed_end == inline_header_len, "Unexpected CZI subblock directory entry size.")
        _require(
            inline.pixel_type == entry.pixel_type
            and inline.file_position in (0, entry.file_position)
            and inline.compression == entry.compression
            and inline.pyramid_type == entry.pyramid_type
            and inline.dims == entry.dims,
            "CZI subblock header disagrees with subblock directory entry.",
        )

        header_len = max(_SUBBLOCK_MIN_HEADER_SIZE, inline_header_len)
        _dtype_name, _pixel_name, itemsize = _PIXEL_TYPE_INFO[entry.pixel_type]
        width = entry.dim_map["X"].stored_size
        height = entry.dim_map["Y"].stored_size
        expected_data_size = width * height * itemsize
        _require(
            entry.compression != 0 or sb_data_size == expected_data_size,
            "CZI subblock byte size does not match uncompressed plane geometry.",
        )
        total_used = header_len + sb_meta_size + sb_data_size + sb_att_size
        _require(
            total_used <= sb_alloc and (sb_used == 0 or sb_used == total_used),
            "CZI subblock payload exceeds or disagrees with segment bounds.",
        )
        pixel_offset = entry.file_position + _SEG_HEADER.size + header_len + sb_meta_size
        _require(
            pixel_offset + sb_data_size <= entry.file_position + _SEG_HEADER.size + sb_alloc,
            "CZI subblock pixel data exceeds segment bounds.",
        )
        # Native subblock attachments may contain a valid-pixel mask. Do not
        # silently measure invalid samples or infer that they denote zero.
        _require(
            entry.pyramid_type != 0 or sb_att_size == 0,
            "CZI native subblock masks or attachments are unsupported.",
        )
        if entry.compression:
            _seek_exact(stream, pixel_offset)
            prefix = _read_exact(stream, min(PREFIX_BYTES, sb_data_size))
            check_prefix(prefix, entry.compression, sb_data_size, expected_data_size, itemsize)
        payloads.append((pixel_offset, sb_data_size))

    _check_non_overlapping(intervals)

    # 5. Native and reduced layers must refer to the same axis system.
    for axis in ("S", "C", "Z", "T"):
        present = [axis in entry.dim_map for entry in entries]
        _require(
            all(present) or not any(present),
            f"Inconsistent presence of CZI axis {axis} across subblocks.",
        )

    grouped: dict[int, list[tuple[_DirEntry, int, int]]] = {}
    for entry, (offset, data_size) in zip(entries, payloads, strict=True):
        grouped.setdefault(entry.start("S"), []).append((entry, offset, data_size))
    scene_ids = sorted(grouped)
    _require(1 <= len(scene_ids) <= MAX_SCENES, "CZI scene count is out of supported bounds.")
    _require(
        scene_ids == list(range(len(scene_ids))),
        "CZI scene indices must be contiguous starting from 0.",
    )
    scene_records = [_scene_layout(s_idx, grouped[s_idx]) for s_idx in scene_ids]
    native = [entry for entry in entries if not entry.pyramid_type]
    min_x = min(e.start("X") for e in native)
    max_x = max(e.start("X") + e.dim_map["X"].size for e in native)
    min_y = min(e.start("Y") for e in native)
    max_y = max(e.start("Y") + e.dim_map["Y"].size for e in native)

    # 6. Cross-validate XML metadata against observed binary layout.
    metadata_el = xml_root.find("Metadata")
    _require(metadata_el is not None, "Missing Metadata element in CZI XML.")
    info_img = metadata_el.find("Information/Image")
    _require(info_img is not None, "Missing Information/Image element in CZI XML.")
    _require(
        len(xml_root.findall("Metadata")) == 1
        and len(metadata_el.findall("Information/Image")) == 1
        and len(metadata_el.findall("Scaling")) <= 1
        and len(metadata_el.findall("Scaling/Items")) <= 1,
        "Ambiguous CZI image or scaling metadata.",
    )
    for tag in (
        "SizeX",
        "SizeY",
        "SizeS",
        "SizeC",
        "SizeZ",
        "SizeT",
        "SizeM",
        *_SINGLETON_META_SIZE_TAGS,
        "PixelType",
        "ComponentBitCount",
    ):
        _require(len(info_img.findall(tag)) <= 1, f"Duplicate {tag} in CZI XML.")

    global_x_span = max_x - min_x
    global_y_span = max_y - min_y
    xml_size_x = _parse_xml_int(
        info_img.findtext("SizeX"), min_value=1, message="Missing or invalid SizeX in CZI XML."
    )
    xml_size_y = _parse_xml_int(
        info_img.findtext("SizeY"), min_value=1, message="Missing or invalid SizeY in CZI XML."
    )
    _require(
        xml_size_x == global_x_span and xml_size_y == global_y_span,
        "CZI XML SizeX/SizeY disagrees with subblock bounding geometry.",
    )

    max_channels = max(rec.channels for rec in scene_records)
    max_depth = max(rec.depth for rec in scene_records)
    max_frames = max(rec.frames for rec in scene_records)
    num_scenes = len(scene_records)

    for tag, sizes in (
        ("SizeC", {rec.channels for rec in scene_records}),
        ("SizeZ", {rec.depth for rec in scene_records}),
        ("SizeT", {rec.frames for rec in scene_records}),
    ):
        el = info_img.find(tag)
        if el is not None:
            declared = _parse_xml_int(el.text, min_value=1, message=f"Invalid {tag} in CZI XML.")
            _require(
                sizes == {declared},
                f"CZI XML {tag} disagrees with subblock dimensions.",
            )
        else:
            _require(
                sizes == {1},
                f"CZI XML omits {tag} while subblocks contain multiple indices.",
            )

    size_s_el = info_img.find("SizeS")
    if size_s_el is not None:
        declared_s = _parse_xml_int(
            size_s_el.text, min_value=1, message="Invalid SizeS in CZI XML."
        )
        _require(declared_s == num_scenes, "CZI XML SizeS disagrees with subblock scene count.")

    size_m_el = info_img.find("SizeM")
    if size_m_el is not None:
        declared_m = _parse_xml_int(
            size_m_el.text, min_value=1, message="Invalid SizeM in CZI XML."
        )
        _require(
            declared_m == max(entry.start("M") for entry in native) + 1,
            "CZI XML SizeM disagrees with native mosaic indices.",
        )

    for tag in _SINGLETON_META_SIZE_TAGS:
        el = info_img.find(tag)
        if el is not None:
            declared = _parse_xml_int(el.text, min_value=1, message=f"Invalid {tag} in CZI XML.")
            _require(
                declared == 1,
                f"CZI files with {tag} > 1 are not supported.",
            )

    xml_pixel_type_el = info_img.find("PixelType")
    if xml_pixel_type_el is not None and xml_pixel_type_el.text is not None:
        xml_pixel_type = xml_pixel_type_el.text.strip()
        if xml_pixel_type:
            _require(
                xml_pixel_type in _PIXEL_TYPE_NAME_TO_CODE,
                "Unsupported PixelType in CZI XML metadata.",
            )
            expected_code = _PIXEL_TYPE_NAME_TO_CODE[xml_pixel_type]
            _require(
                all(rec.pixel_type == expected_code for rec in scene_records),
                "CZI XML PixelType disagrees with subblock pixel types.",
            )

    comp_bits_el = info_img.find("ComponentBitCount")
    if comp_bits_el is not None and comp_bits_el.text is not None and comp_bits_el.text.strip():
        comp_bits = _parse_xml_int(
            comp_bits_el.text, min_value=1, message="Invalid ComponentBitCount in CZI XML."
        )
        for rec in scene_records:
            max_bits = 8 * _PIXEL_TYPE_INFO[rec.pixel_type][2]
            _require(
                comp_bits <= max_bits,
                "CZI XML ComponentBitCount exceeds stored pixel bit depth.",
            )

    scene_els = info_img.findall("Dimensions/S/Scenes/Scene")
    if scene_els:
        _require(
            len(scene_els) == num_scenes,
            "CZI XML scene metadata count disagrees with subblock scenes.",
        )
        declared_indices: set[int] = set()
        for scene_el in scene_els:
            raw_idx = scene_el.get("Index")
            if raw_idx is not None:
                idx = _parse_xml_int(
                    raw_idx, min_value=0, message="Invalid Scene Index attribute in CZI XML."
                )
                _require(idx not in declared_indices, "Duplicate Scene Index in CZI XML.")
                declared_indices.add(idx)
        if declared_indices:
            _require(
                declared_indices == set(range(num_scenes)),
                "CZI XML Scene Index values disagree with subblock scenes.",
            )

    channel_els = info_img.findall("Dimensions/Channels/Channel")
    global_names: tuple[str, ...] | None = None
    if channel_els:
        _require(
            len(channel_els) == max_channels
            and all(rec.channels == max_channels for rec in scene_records),
            "CZI XML channel count disagrees with subblock channels.",
        )
        names_list: list[str] = []
        for idx, ch_el in enumerate(channel_els):
            ch_id = ch_el.get("Id", "").strip()
            match = _CHANNEL_ID_RE.fullmatch(ch_id)
            if match is not None:
                # An extracted, unnamed singleton can retain its original
                # Channel:1 ID. No channel name or other identity is assigned.
                unnamed_singleton = (
                    max_channels == 1
                    and "C" in native[0].dim_map
                    and ch_id == "Channel:1"
                    and ch_el.get("Name") is None
                )
                _require(
                    int(match.group(1)) == idx or unnamed_singleton,
                    "CZI XML channel Id ordering disagrees with channel index.",
                )
            ch_pix_el = ch_el.find("PixelType")
            if ch_pix_el is not None and ch_pix_el.text is not None and ch_pix_el.text.strip():
                ch_pix = ch_pix_el.text.strip()
                _require(
                    ch_pix in _PIXEL_TYPE_NAME_TO_CODE,
                    "Unsupported channel PixelType in CZI XML.",
                )
                ch_code = _PIXEL_TYPE_NAME_TO_CODE[ch_pix]
                _require(
                    all(rec.pixel_type == ch_code for rec in scene_records),
                    "CZI XML channel PixelType disagrees with subblock pixel types.",
                )
            names_list.append(_safe_channel_name(ch_el.get("Name"), idx))
        global_names = tuple(names_list)

    spacing_um = _parse_spacing_um(metadata_el, max_depth=max_depth)
    declared_interval_s = _parse_interval_s(info_img, max_frames=max_frames)

    scenes: list[CziScene] = []
    for rec in scene_records:
        dtype_name = _PIXEL_TYPE_INFO[rec.pixel_type][0]
        names = (
            global_names
            if global_names is not None
            else tuple(f"Channel {i + 1}" for i in range(rec.channels))
        )
        scene_interval_s = declared_interval_s if rec.frames > 1 else None
        scenes.append(
            CziScene(
                index=rec.index,
                width=rec.width,
                height=rec.height,
                channels=rec.channels,
                depth=rec.depth,
                frames=rec.frames,
                dtype=dtype_name,
                names=names,
                spacing_um=spacing_um,
                interval_s=scene_interval_s,
                _planes=rec.planes,
                _stream_size=size,
            )
        )
    return tuple(scenes)


__all__ = ["CziError", "CziScene", "inspect_czi"]
