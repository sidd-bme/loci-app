"""Framing and bounded decoding for scalar, lossless CZI subblocks."""

from __future__ import annotations

from dataclasses import dataclass

LZW = 2
ZSTD0 = 5
ZSTD1 = 6
# Longest accepted prefix: 3 Zstd1 bytes, magic, descriptor, window and 8-byte size.
PREFIX_BYTES = 17
MAX_BLOCK_BYTES = 64 << 20
MAX_LZW_BYTES = 8 << 20
# Single-shot Zstd uses the destination as history. Leave room for codec tables
# and bounded input buffering, in addition to the encoded and decoded buffers.
CODEC_RESERVE = 1 << 20


class CziError(ValueError):
    """Path-free error raised when a CZI stream cannot be inspected or read safely."""


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise CziError(message)


@dataclass(frozen=True, slots=True)
class _Frame:
    start: int
    blocks: int
    checksum: bool
    split_bytes: bool


def check_prefix(
    data: bytes | bytearray | memoryview, compression: int, size: int, expected: int, itemsize: int
) -> _Frame | None:
    """Check a bounded prefix at inspection, and again on the bytes actually decoded."""
    _require(
        0 < expected <= MAX_BLOCK_BYTES and 0 < size <= min(MAX_BLOCK_BYTES, expected * 2 + 1024),
        "Compressed CZI subblock exceeds the decode limit.",
    )
    if compression == LZW:
        _require(
            size <= MAX_LZW_BYTES
            and expected <= MAX_LZW_BYTES
            and size >= 4
            and data[0] == 0x80
            and data[1] < 128,
            "Compressed CZI LZW subblock exceeds bounds or lacks its initial clear code.",
        )
        return None

    start = 0
    split_bytes = False
    if compression == ZSTD1:
        if data[0] == 1:
            start = 1
        else:
            _require(
                len(data) >= 3 and data[:2] == b"\x03\x01" and data[2] in (0, 1),
                "Compressed CZI Zstd1 header is invalid.",
            )
            start = 3
            split_bytes = bool(data[2])
            _require(not split_bytes or itemsize == 2, "CZI byte splitting requires Gray16.")
    else:
        _require(compression == ZSTD0, "Compressed CZI codec is unsupported.")

    # RFC 8878 §3.1.1.1. Require a single ordinary frame of known length, no
    # dictionary or reserved flags. Never size an allocation from a frame.
    _require(
        len(data) >= start + 6 and data[start : start + 4] == b"\x28\xb5\x2f\xfd",
        "Compressed CZI Zstd frame is invalid.",
    )
    flags = data[start + 4]
    _require(not flags & 0x1B, "Unsupported CZI Zstd frame flags.")
    single = bool(flags & 0x20)
    cursor = start + 5
    if not single:
        window = data[cursor]
        cursor += 1
        base = 1 << (10 + (window >> 3))
        _require(base + (base >> 3) * (window & 7) <= MAX_BLOCK_BYTES, "CZI window is too large.")
    length = (int(single), 2, 4, 8)[flags >> 6]
    end = cursor + length
    checksum = bool(flags & 4)
    _require(
        length > 0 and end <= len(data) and end + 3 + 4 * checksum <= size,
        "Compressed CZI Zstd frame has unknown size or is truncated.",
    )
    declared = int.from_bytes(data[cursor:end], "little") + (256 if length == 2 else 0)
    _require(declared == expected, "CZI Zstd content size disagrees with tile geometry.")
    return _Frame(start, end, checksum, split_bytes)


def _check_frame_end(data: memoryview, frame: _Frame) -> None:
    # ZSTD_decompress also accepts concatenated and skippable frames. Walk
    # only block headers so even an empty trailing frame cannot go unnoticed.
    pos = frame.blocks
    end = len(data) - 4 * frame.checksum
    for _ in range(65_536):
        _require(pos + 3 <= end, "Truncated CZI Zstd block.")
        header = int.from_bytes(data[pos : pos + 3], "little")
        kind = (header >> 1) & 3
        _require(kind != 3, "Invalid CZI Zstd block type.")
        pos += 3 + (1 if kind == 1 else header >> 3)
        if header & 1:
            _require(pos == end, "Truncated or trailing data in CZI Zstd frame.")
            return
    raise CziError("Too many CZI Zstd blocks.")


def _check_lzw_codes(data: memoryview) -> None:
    """TIFF 6.0 §13, MSB-first. The codec alone accepts EOF in place of EOI."""
    bits = pending = 0
    width = 9
    # After each clear the first data code is a literal and adds no entry.
    next_code = 257
    for pos, byte in enumerate(data):
        bits = (bits << 8) | byte
        pending += 8
        if pending < width:
            continue
        pending -= width
        code = bits >> pending
        bits &= (1 << pending) - 1
        if code == 256:
            width, next_code = 9, 257
        elif code == 257:
            # imagecodecs also flushes a zero octet when EOI ends exactly
            # at a byte boundary. No other post-EOI payload is accepted.
            flush = pending == 0 and pos + 2 == len(data) and data[-1] == 0
            _require(
                bits == 0 and (pos + 1 == len(data) or flush), "Trailing data in CZI LZW stream."
            )
            return
        else:
            _require(code <= next_code < 4096, "Invalid CZI LZW code.")
            next_code += 1
            if next_code in (511, 1023, 2047):
                width += 1
    raise CziError("Missing end code in CZI LZW stream.")


def decode(
    encoded: bytes | bytearray, compression: int, expected: int, itemsize: int
) -> tuple[memoryview, bool]:
    """Return a bounded byte buffer and whether it contains separate low/high planes."""
    data = memoryview(encoded)
    frame = check_prefix(data, compression, len(data), expected, itemsize)
    if frame is None:
        _check_lzw_codes(data)
    else:
        _check_frame_end(data, frame)
    try:
        import imagecodecs

        if frame is None:
            # The LZW decoder stops when full. One extra byte detects overrun.
            decoded = imagecodecs.lzw_decode(data, out=bytearray(expected + 1))
        else:
            decoded = imagecodecs.zstd_decode(data[frame.start :], out=bytearray(expected))
    except (
        ImportError,
        AttributeError,
        RuntimeError,
        ValueError,
        TypeError,
        OverflowError,
        OSError,
    ):
        raise CziError("Could not decode compressed CZI subblock.") from None
    _require(len(decoded) == expected, "Decoded CZI byte count disagrees with tile geometry.")
    return memoryview(decoded), frame is not None and frame.split_bytes
