"""Scalar Leica LIF v2 series. Resolve literal strides, never infer a stitch or dye."""

from __future__ import annotations

import io
import math
import re
import struct
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from typing import BinaryIO

import numpy as np

from .lif_spectrum import _BLOCK, LifScanError, _header, _integer, _number

_LAYOUT = "This LIF layout needs Bio-Formats. Choose Convert vendor images."
_INVALID = "The Leica series metadata and data blocks do not agree."
_MAX_SCENES = 4096


def _check(ok: bool, message: str = _INVALID) -> None:
    if not ok:
        raise LifScanError(message)


@dataclass(frozen=True, slots=True)
class LifScene:
    index: int
    width: int
    height: int
    channels: int
    depth: int
    frames: int
    dtype: str
    names: tuple[str, ...]
    spacing_um: tuple[float | None, float | None, float | None]
    interval_s: float | None
    offset: int
    strides: tuple[int, int, int]
    source_axes: str
    field: int
    tile: int | None

    def read(
        self, stream: BinaryIO, *, c: int, z: int, t: int, x: int, y: int, width: int, height: int
    ) -> np.ndarray:
        _check(all(type(i) is int and i >= 0 for i in (c, z, t, x, y, width, height)))
        _check(c < self.channels and z < self.depth and t < self.frames)
        _check(x < x + width <= self.width and y < y + height <= self.height)
        item = 1 if self.dtype == "uint8" else 2
        channel, plane, frame = self.strides
        start = self.offset + c * channel + z * plane + t * frame + (y * self.width + x) * item
        result = np.empty((height, width), dtype="<u1" if item == 1 else "<u2")
        if width == self.width:
            stream.seek(start)
            _check(stream.readinto(result) == result.nbytes)
        else:
            for row, values in enumerate(result):
                stream.seek(start + row * self.width * item)
                _check(stream.readinto(values) == values.nbytes)
        return result


def _blocks(stream: BinaryIO, size: int) -> dict[str, tuple[int, int]]:
    blocks = {}
    while stream.tell() < size:
        _check(len(blocks) < 8192, _LAYOUT)
        magic, length, b, count, c, chars = _BLOCK.unpack(stream.read(_BLOCK.size))
        _check((magic, b, c) == (112, 42, 42) and 0 < chars <= 256 and length == 14 + chars * 2)
        _check(stream.tell() + 2 * chars + count <= size)
        key = stream.read(chars * 2).decode("utf-16-le")
        _check(key not in blocks and bool(re.fullmatch(r"MemBlock_[0-9]{1,20}", key)))
        blocks[key] = stream.tell(), count
        stream.seek(count, io.SEEK_CUR)
    _check(stream.tell() == size)
    return blocks


def _step(axis: ET.Element | None, unit: str) -> float | None:
    if axis is None or axis.get("Unit") != unit or _integer(axis, "NumberOfElements") < 2:
        return None
    length = _number(axis, "Length")
    # Leica stores the distance between the first and last sample centres.
    value = length * (1e6 if unit == "m" else 1) / (_integer(axis, "NumberOfElements") - 1)
    _check(math.isfinite(value))
    return value if value > 0 else None


def _append(
    scenes: list[LifScene], holder: ET.Element, field: int, blocks: dict[str, tuple[int, int]]
) -> None:
    (image,) = holder.findall("Data/Image")
    (memory,) = holder.findall("Memory")
    offset, count = blocks.pop(memory.attrib["MemoryBlockID"])
    _check(count == _integer(memory, "Size"))
    (description,) = image.findall("ImageDescription")
    (dimensions,) = description.findall("Dimensions")
    (channels,) = description.findall("Channels")
    _check(1 <= len(channels) <= 64 and 2 <= len(dimensions) <= 5, _LAYOUT)
    axes = {_integer(axis, "DimID"): axis for axis in dimensions}
    _check(len(axes) == len(dimensions) and {1, 2} <= axes.keys() <= {1, 2, 3, 4, 10}, _LAYOUT)
    _check(all(d.tag == "DimensionDescription" and not _integer(d, "BitInc") for d in dimensions))
    sizes = {i: _integer(axis, "NumberOfElements") for i, axis in axes.items()}
    _check(all(1 <= n <= 1_000_000 for n in sizes.values()))
    width, height = sizes[1], sizes[2]
    item = _integer(axes[1], "BytesInc")
    _check(item in (1, 2) and _integer(axes[2], "BytesInc") == item * width, _LAYOUT)
    strides = {i: _integer(axes[i], "BytesInc") if i in axes else 0 for i in (3, 4, 10)}
    tiles = sizes.get(10, 1)
    _check(len(scenes) + tiles <= _MAX_SCENES, _LAYOUT)
    _check(tiles == 1 or len(image.findall(".//Tile")) == tiles, _LAYOUT)
    step = _integer(channels[1], "BytesInc") if len(channels) > 1 else 0
    for index, channel in enumerate(channels):
        _check(
            channel.tag == "ChannelDescription"
            and all(_integer(channel, attr) == 0 for attr in ("DataType", "ChannelTag", "BitInc"))
            and _integer(channel, "Resolution") == item * 8
            and _integer(channel, "BytesInc") == index * step,
            _LAYOUT,
        )
    # Outer dimensions may be interleaved in any order, including tile and C.
    # A complete packing proof excludes aliasing, hidden axes and padded/partial data.
    outer = [(step, len(channels), "C")]
    outer.extend((strides[i], sizes.get(i, 1), k) for i, k in ((3, "Z"), (4, "T"), (10, "M")))
    expected = item * width * height
    order = "YX"
    for stride, length, label in sorted(outer):
        if length == 1:
            continue
        _check(stride == expected, _LAYOUT)
        expected *= length
        if label != "M":
            order = label + order
    _check(count == expected)
    spacing = _step(axes[1], "m"), _step(axes[2], "m"), _step(axes.get(3), "m")
    for tile in range(tiles):
        scenes.append(
            LifScene(
                index=len(scenes),
                width=width,
                height=height,
                channels=len(channels),
                depth=sizes.get(3, 1),
                frames=sizes.get(4, 1),
                dtype="uint8" if item == 1 else "uint16",
                names=tuple(f"Channel {i + 1}" for i in range(len(channels))),
                spacing_um=spacing,
                interval_s=_step(axes.get(4), "s"),
                offset=offset + tile * strides[10],
                strides=(step, strides[3], strides[4]),
                source_axes=order,
                field=field,
                tile=tile if tiles > 1 else None,
            )
        )


def inspect_lif_scenes(stream: BinaryIO, size: int) -> tuple[LifScene, ...]:
    """LIF memory references are independent of XML and file ordering."""
    try:
        root = _header(stream)
        _check(root.get("Version") == "2", _LAYOUT)
        _check(
            not any(
                n.get("ValidLambdaDetectionDefinition") == "1"
                and _integer(n, "LambdaDetectionStepCount") > 1
                for n in root.iter("LambdaEmission")
            ),
            "Use the emission viewer to inspect wavelength bands.",
        )
        _check(
            not any(
                n.get("ValidLambdaExcitationDefinition") == "1"
                for n in root.iter("LambdaExcitation")
            ),
            _LAYOUT,
        )
        blocks = _blocks(stream, size)
        holders = [e for e in root.iter("Element") if e.find("Data/Image") is not None]
        _check(len(holders) == len(root.findall(".//Image")) and 1 <= len(holders) <= _MAX_SCENES)
        scenes: list[LifScene] = []
        for field, holder in enumerate(holders):
            _append(scenes, holder, field, blocks)
        return tuple(scenes)
    except LifScanError:
        raise
    except (ET.ParseError, struct.error, LookupError, ValueError, OverflowError):
        raise LifScanError(_INVALID) from None
