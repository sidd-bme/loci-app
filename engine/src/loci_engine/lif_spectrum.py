"""Bounded read-only Leica emission scans. Detector intervals need not be disjoint."""

from __future__ import annotations

import base64
import io
import math
import re
import struct
import xml.etree.ElementTree as ET
from typing import Any, BinaryIO

import numpy as np
from PIL import Image

_HEADER = struct.Struct("<IIBI")
_BLOCK = struct.Struct("<IIBQBI")
_LAYOUT = (
    "Choose a single 2D Leica emission scan with one unsigned detector and constant bandwidth."
)
_INVALID = "The Leica scan has incomplete or conflicting metadata. No spectrum was measured."
_CHANGED = "The Leica source changed. Choose the original file again."


class LifScanError(ValueError):
    """A path-free failure that can be shown alongside the chosen acquisition."""


def _require(condition: bool, message: str = _INVALID) -> None:
    if not condition:
        raise LifScanError(message)


def _number(node: ET.Element, key: str) -> float:
    raw = node.attrib[key]
    _require(
        len(raw) <= 48
        and re.fullmatch(r"[+\-]?[0-9]+(?:\.[0-9]*)?(?:[eE][+\-]?[0-9]+)?", raw) is not None
    )
    value = float(raw)
    _require(math.isfinite(value))
    return value


def _integer(node: ET.Element, key: str) -> int:
    raw = node.attrib[key]
    _require(len(raw) <= 20 and raw.isascii() and raw.isdigit())
    return int(raw)


def _header(stream: BinaryIO) -> ET.Element:
    magic, size, marker, chars = _HEADER.unpack(stream.read(_HEADER.size))
    _require(magic == 112 and marker == 42 and size == 5 + chars * 2)
    _require(0 < chars <= 8 << 20, "This Leica file exceeds the 16 MiB header limit.")
    raw = stream.read(chars * 2)
    _require(len(raw) == chars * 2)
    xml = raw.decode("utf-16-le")
    _require(not re.search(r"<!\s*(?:DOCTYPE|ENTITY)", xml, re.I))
    # Limit node count and nesting while parsing, before traversal.
    depth = nodes = 0
    parser = ET.iterparse(io.StringIO(xml), events=("start", "end"))
    for event, _ in parser:
        if event == "start":
            nodes += 1
            depth += 1
            _require(depth <= 128 and nodes <= 200_000)
        else:
            depth -= 1
    _require(parser.root.tag == "LMSDataContainerHeader")
    return parser.root


def _data_offset(stream: BinaryIO, size: int, memory: ET.Element, expected: int) -> int:
    name = memory.attrib["MemoryBlockID"]
    _require(
        bool(re.fullmatch(r"MemBlock_[0-9]{1,20}", name)) and _integer(memory, "Size") == expected
    )
    found = None
    for _ in range(4096):
        if stream.tell() == size:
            break
        a, length, b, count, c, chars = _BLOCK.unpack(stream.read(_BLOCK.size))
        _require((a, b, c) == (112, 42, 42) and 0 < chars <= 256 and length == 14 + chars * 2)
        _require(stream.tell() + chars * 2 + count <= size)
        identifier = stream.read(chars * 2).decode("utf-16-le")
        if identifier == name:
            _require(found is None and count == expected)
            found = stream.tell()
        stream.seek(count, io.SEEK_CUR)
    _require(stream.tell() == size and found is not None)
    return found


def _intervals(image: ET.Element, axis: ET.Element, n: int) -> list[tuple[float, float]]:
    _require(axis.get("Unit") == "m")
    start = _number(axis, "Origin") * 1e9
    step = _number(axis, "Length") * 1e9 / (n - 1)
    definitions = image.findall(".//LambdaEmission")
    _require(1 <= len(definitions) <= 64)
    bands = []
    for item in definitions:
        _require(
            item.get("ValidLambdaDetectionDefinition") == "1"
            and item.get("LambdaDetectionBandWidthMode") == "0"
        )
        _require(_integer(item, "LambdaDetectionStepCount") == n)
        first = _number(item, "LambdaDetectionBegin")
        width = _number(item, "LambdaDetectionBandWidth")
        increment = _number(item, "LambdaDetectionStepSize")
        last = first + (n - 1) * increment
        _require(0 < first < last < last + width <= 100_000 and step > 0)
        _require(abs(first - start) <= 0.001 and abs(last - start - (n - 1) * step) <= 0.001)
        for key, value in (("FirstEnd", first + width), ("LastBegin", last), ("End", last + width)):
            _require(abs(_number(item, "LambdaDetection" + key) - value) <= 0.001)
        current = [(first + i * increment, first + i * increment + width) for i in range(n)]
        _require(not bands or current == bands)
        bands = current
    return bands


def _preview(plane: np.ndarray, display_max: int) -> str:
    # One linear scale for the entire field across all bands. Never measure this view.
    image = Image.fromarray(plane.astype(np.float32))
    image.thumbnail((512, 512), Image.Resampling.BOX)
    gray = np.rint(np.asarray(image) * (255.0 / display_max)).astype(np.uint8)
    result = io.BytesIO()
    Image.fromarray(gray).save(result, format="PNG")
    return "data:image/png;base64," + base64.b64encode(result.getvalue()).decode("ascii")


def _cube(
    stream: BinaryIO, size: int, root: ET.Element
) -> tuple[np.ndarray, list[tuple[float, float]]]:
    _require(root.get("Version") == "2" and len(root.findall(".//Image")) == 1, _LAYOUT)
    _require(
        not any(
            i.get("ValidLambdaExcitationDefinition") == "1" for i in root.iter("LambdaExcitation")
        ),
        _LAYOUT,
    )
    (holder,) = (e for e in root.iter("Element") if e.find("Data/Image") is not None)
    (image,) = holder.findall("Data/Image")
    (memory,) = holder.findall("Memory")
    (description,) = image.findall("ImageDescription")
    channels = description.findall("Channels/ChannelDescription")
    dimensions = description.findall("Dimensions/DimensionDescription")
    axes = {_integer(d, "DimID"): d for d in dimensions}
    _require(len(channels) == 1 and len(dimensions) == 3 and set(axes) == {1, 2, 5}, _LAYOUT)
    channel = channels[0]
    bits = _integer(channel, "Resolution")
    _require(
        bits in (8, 16)
        and all(
            _integer(channel, key) == 0 for key in ("DataType", "BytesInc", "ChannelTag", "BitInc")
        ),
        _LAYOUT,
    )
    w, h, n = (_integer(axes[i], "NumberOfElements") for i in (1, 2, 5))
    item = bits // 8
    expected = w * h * n * item
    _require(
        1 <= w <= 16384
        and 1 <= h <= 16384
        and 2 <= n <= 64
        and expected <= 128 << 20
        and size <= 256 << 20,
        "This emission scan exceeds the limits of 64 bands, 128 MiB of pixels or 256 MiB per file.",
    )
    for axis, stride in ((1, item), (2, w * item), (5, w * h * item)):
        _require(
            _integer(axes[axis], "BytesInc") == stride and _integer(axes[axis], "BitInc") == 0,
            _LAYOUT,
        )
    intervals = _intervals(image, axes[5], n)
    stream.seek(_data_offset(stream, size, memory, expected))
    pixels = np.frombuffer(stream.read(expected), dtype="<u2" if bits == 16 else "u1").reshape(
        (n, h, w)
    )
    return pixels, intervals


def read_lif(
    stream: BinaryIO, size: int, *, preview: bool, roi: list[int] | None = None
) -> dict[str, Any] | None:
    result = read_emission(stream, size, preview=preview)
    if result is None:
        _require(roi is None, _CHANGED)
        return None
    pixels, intervals = result
    _, h, w = pixels.shape
    include_previews = roi is None
    if roi is None:
        roi = [0, 0, w, h]
    _require(isinstance(roi, list) and len(roi) == 4 and all(type(v) is int for v in roi))
    x, y, rw, rh = roi
    _require(
        0 <= x < x + rw <= w and 0 <= y < y + rh <= h, "Choose a region inside the Leica image."
    )
    bits = pixels.dtype.itemsize * 8
    display_max = max(1, int(pixels.max()))
    bands = []
    for (start, end), plane in zip(intervals, pixels, strict=True):
        region = plane[y : y + rh, x : x + rw]
        bands.append(
            {
                "start_nm": start,
                "end_nm": end,
                "sum": int(region.sum(dtype=np.uint64)),
                "minimum": int(region.min()),
                "maximum": int(region.max()),
                "at_ceiling": int(np.count_nonzero(region == (1 << bits) - 1)),
                **({"preview": _preview(plane, display_max)} if include_previews else {}),
            }
        )
    return {
        "schema": "loci.lif-emission/v1",
        "width": w,
        "height": h,
        "bit_depth": bits,
        "roi": roi,
        "display_max": display_max,
        "bands": bands,
    }


def read_emission(
    stream: BinaryIO, size: int, *, preview: bool
) -> tuple[np.ndarray, list[tuple[float, float]]] | None:
    """Return None only for non-spectral files. Never let wavelength become time."""
    try:
        root = _header(stream)
        spectral = any(
            _integer(axis, "DimID") in (5, 9) and _integer(axis, "NumberOfElements") != 1
            for axis in root.iter("DimensionDescription")
        )
        if not spectral:
            # A valid multi-step scan declaration without its axis is ambiguous.
            _require(
                not any(
                    i.get("ValidLambdaDetectionDefinition") == "1"
                    and _integer(i, "LambdaDetectionStepCount") > 1
                    for i in root.iter("LambdaEmission")
                )
            )
            _require(
                not any(
                    i.get("ValidLambdaExcitationDefinition") == "1"
                    and _integer(i, "LambdaExcitationStepCount") > 1
                    for i in root.iter("LambdaExcitation")
                )
            )
            return None
        _require(
            preview,
            "This Leica scan contains wavelength bands. Open it in Vendor file "
            "to inspect the spectrum. Time-series conversion is unavailable.",
        )
        return _cube(stream, size, root)
    except LifScanError:
        raise
    except (ET.ParseError, struct.error, LookupError, ValueError, OverflowError):
        raise LifScanError(_INVALID) from None
