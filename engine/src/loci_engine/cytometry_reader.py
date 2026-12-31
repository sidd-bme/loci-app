"""Bounded single-dataset FCS input. Only detector labels in a small vocabulary leave here."""

from __future__ import annotations

import hashlib
import io
import json
import math
import re
import warnings
from contextlib import ExitStack
from pathlib import Path

import numpy as np

from .file_fingerprint import open_input, signature

MAX_FILE_BYTES = 128 * 1024 * 1024
MAX_EVENTS = 2_000_000
MAX_CHANNELS = 64
MAX_VALUES = 16_000_000
MAX_TEXT_BYTES = 1024 * 1024
CHUNK = 32768
_INVALID = "Choose a supported, complete FCS 3.0 or 3.1 list-mode file."
_LIMIT = "Use up to 128 MiB, 2 million events, 64 channels and 16 million values."
_SPILL = "The embedded spillover matrix is invalid, ambiguous or ill-conditioned."
# Free-form parameter names may contain private identifiers. No $PnS or keyword passthrough.
_DETECTOR = re.compile(
    r"(?:time|[A-Z]|[FS]SC(?:[- ]?[A-Z])?|FL\d{1,2}|(?:CH|CD|[BRVYG])\d{1,3}|"
    r"(?:BUV|BV|BB|AF|APC|FITC|PE|PerCP|Pacific Blue|Alexa(?: Fluor)?|AmCyan|DAPI|PI|GFP|YFP|RFP)"
    r"(?:[ -]?(?:Cy|eFluor|H)?\d{1,3}(?:\.5)?)?)(?:[ -]?[AHW])?",
    re.IGNORECASE | re.ASCII,
)


class _FcsError(ValueError):
    """Only raise with static, public diagnostics."""


def _require(condition, message=_INVALID):
    if not condition:
        raise _FcsError(message)


def _hash(record):
    return hashlib.sha256(
        json.dumps(record, allow_nan=False, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


def _snapshot(source, check):
    if isinstance(source, bytes):
        _require(0 < len(source) <= MAX_FILE_BYTES, _LIMIT)
        return source
    _require(isinstance(source, (str, Path)))
    with ExitStack() as stack:
        path = Path(source)
        try:
            stream, before = open_input(stack, path, MAX_FILE_BYTES)
        except (ValueError, OSError, RuntimeError):
            raise ValueError("Choose a plain local FCS file of at most 128 MiB.") from None
        buffer = io.BytesIO()
        while buffer.tell() < before[2]:
            check()
            try:
                data = stream.read(min(1024 * 1024, before[2] - buffer.tell()))
            except OSError:
                raise ValueError("Could not read the FCS file.") from None
            _require(data)
            buffer.write(data)
        try:
            after = signature(path, MAX_FILE_BYTES)
        except (OSError, ValueError, RuntimeError):
            after = None
        _require(before == after, "The FCS file changed while reading.")
        return buffer.getvalue()


def _uint(token):
    _require(re.fullmatch(r" *[0-9]{1,12} *", token))
    return int(token)


def _number(token):
    token = token.strip()
    _require(
        len(token) <= 48
        and re.fullmatch(r"[+-]?(?:\d+\.?\d*|\.\d+)(?:[Ee][+-]?\d+)?", token, re.ASCII)
    )
    x = float(token)
    _require(math.isfinite(x) and abs(x) <= 1e30)
    _require(x != 0 or not re.search("[1-9]", token.lower().split("e")[0]))
    return x


def _metadata(data):
    """Preflight offsets and sizes before FlowIO. Reject duplicate or shadowed fields."""
    _require(len(data) >= 58 and data[:10] in (b"FCS3.0    ", b"FCS3.1    "))
    offsets = [_uint(data[i : i + 8].decode("ascii")) for i in range(10, 58, 8)]
    first, last, start, end, analysis, analysis_end = offsets
    _require(58 <= first < last < len(data) and last - first < MAX_TEXT_BYTES)
    _require(analysis == analysis_end == 0, "Separate FCS ANALYSIS segments are unsupported.")
    raw = data[first : last + 1]
    delim = raw[:1]
    _require(
        (delim in (b"|", b"/", b"\\", b"*", b"!", b"~", b";") or 0 < raw[0] < 32)
        and delim == raw[-1:]
    )
    # FlowIO removes dollar signs and normalizes case. Detect aliases before that can
    # change a scientific keyword. Doubled delimiters are escapes inside values.
    d = re.escape(delim)
    fields = re.split(b"(?<!" + d + b")" + d + b"(?!" + d + b")", raw[1:-1], maxsplit=8192)
    _require(2 <= len(fields) <= 8192 and len(fields) % 2 == 0)
    text = {}
    for key, value in zip(fields[::2], fields[1::2], strict=True):
        name = key.decode("ascii").lower().replace("$", "")
        _require(0 < len(name) <= 128 and value and name not in text and delim not in key)
        if name in ("spill", "spillover"):
            _require(key.lower() in (name.encode(), b"$" + name.encode()), _SPILL)
        if re.fullmatch(
            r"p\d+(?:[begnrsfloptv]|calibration)|par|tot|mode|datatype|byteord|"
            r"nextdata|(?:begin|end)(?:s?text|analysis|data)|timestep|cyt|cytsn|comp",
            name,
        ):
            _require(key.lower() == b"$" + name.encode("ascii"))
        text[name] = value.replace(delim * 2, delim).decode(
            "utf-8" if data[5:6] == b"1" else "latin1"
        )
    _require(text.get("mode") == "L" and text.get("datatype") in ("I", "F", "D"))
    _require(text.get("byteord") in ("1,2,3,4", "4,3,2,1", "1,2", "2,1"))
    _require(
        all(
            _uint(text[k]) == 0
            for k in ("nextdata", "beginstext", "endstext", "beginanalysis", "endanalysis")
        ),
        "Use a single FCS dataset without supplemental TEXT or ANALYSIS.",
    )
    n, p = _uint(text["tot"]), _uint(text["par"])
    _require(0 < n <= MAX_EVENTS and 0 < p <= MAX_CHANNELS and n * p <= MAX_VALUES, _LIMIT)
    for key in text:
        match = re.fullmatch(r"p(\d+)(?:[begnrsfloptv]|calibration)", key)
        if match:
            ordinal = match[1]
            _require(not ordinal.startswith("0") and 1 <= _uint(ordinal) <= p)
    a, b = _uint(text["begindata"]), _uint(text["enddata"])
    _require((a, b) == (start, end) or (b > 99_999_999 and start == end == 0))
    _require(last < a <= b < len(data))
    widths = [_uint(text[f"p{i}b"]) for i in range(1, p + 1)]
    allowed = {"I": (8, 16, 24, 32), "F": (32,), "D": (64,)}[text["datatype"]]
    _require(all(w in allowed for w in widths) and b - a + 1 == n * sum(widths) // 8)
    _require(len(text["byteord"]) == 7 or max(widths) <= 16)
    return text, n, widths, a


def _channels(text, widths):
    names = []
    channels = []
    identities = {}
    if "timestep" in text:
        _require(_number(text["timestep"]) > 0)
    for i, width in enumerate(widths, 1):
        prefix = f"p{i}"
        name = text[prefix + "n"]
        _require(0 < len(name) <= 128 and name.isprintable() and name.strip() == name)
        _require(
            name.casefold() not in {s.casefold() for s in names}, "Duplicate FCS channel names."
        )
        names.append(name)
        key = "c" + hashlib.sha256(name.encode()).hexdigest()[:16]
        _require(key not in identities)
        pnr = _uint(text[prefix + "r"])
        _require(1 < pnr <= 2**32 and (text["datatype"] != "I" or pnr <= 2**width))
        decades, zero = map(_number, text[prefix + "e"].split(","))
        gain = _number(text.get(prefix + "g", "1"))
        _require(
            gain > 0
            and (
                (decades == zero == 0)
                or (text["datatype"] == "I" and 0 < decades <= 15 and zero > 0 and gain == 1)
            ),
            "Unsupported or ambiguous FCS amplification or gain.",
        )
        calibration = text.get(prefix + "calibration")
        if calibration is not None:
            factor, unit = calibration.split(",", 1)
            _require(_number(factor) > 0 and unit.strip())
        # Hash original tokens, including optional stain descriptions and optics.
        # Missing and explicit defaults remain distinct for cross-sample review.
        identities[key] = {k: text.get(prefix + k) for k in (*"nbregsfloptv", "calibration")}
        channels.append(
            {
                "id": key,
                "index": i,
                "name": name if _DETECTOR.fullmatch(name) else f"Parameter {i}",
                "unit": "time ticks"
                if name.lower() == "time"
                else ("log channel" if decades else "recorded channel"),
                "bits": width,
                "pnr": pnr,
                "gain": gain,
                "amplification": [decades, zero],
                "logicle": {"t": pnr, "m": 4.5, "w": 0.5, "a": 0.0},
                "compensated": False,
            }
        )
    return names, channels, identities


def _spillover(text, names, channels):
    fields = [text[k] for k in ("spillover", "spill") if k in text]
    if not fields:
        return None
    _require(len(fields) == 1 and "comp" not in text, _SPILL)
    tokens = fields[0].split(",", MAX_CHANNELS**2 + MAX_CHANNELS + 1)
    size = _uint(tokens[0])
    _require(2 <= size <= len(names) and len(tokens) == 1 + size + size**2, _SPILL)
    labels = [s.strip() for s in tokens[1 : 1 + size]]
    _require(
        len(set(labels)) == size and all(s in names and s.lower() != "time" for s in labels), _SPILL
    )
    ids = [channels[names.index(s)]["id"] for s in labels]
    matrix = np.array([_number(v) for v in tokens[1 + size :]]).reshape(size, size)
    _require(np.all(matrix.diagonal() == 1) and np.linalg.cond(matrix) <= 1e8, _SPILL)
    # Canonicalize both dimensions together. A reordered acquisition must use the
    # identical solve order even for events exactly at a cutoff.
    order = sorted(range(size), key=ids.__getitem__)
    return {"channels": sorted(ids), "matrix": matrix[np.ix_(order, order)].tolist()}


def _parse(data, flowio):
    try:
        text, count, widths, start = _metadata(data)
        names, channels, identities = _channels(text, widths)
        spillover = _spillover(text, names, channels)
        # Avoid FlowIO's Python-sized integer mask/list and support 24-bit list
        # data. For floats FlowIO decodes the actual payload, without preprocessing.
        with warnings.catch_warnings():
            warnings.simplefilter("error")
            fcs = flowio.FlowData(io.BytesIO(data), only_text=text["datatype"] == "I")
        _require(
            fcs.pnn_labels == names
            and fcs.event_count == count
            and fcs.channel_count == len(widths)
        )
        _require(
            all(
                fcs.text[k] == text[k]
                for k in (
                    "datatype",
                    "byteord",
                    "mode",
                    "begindata",
                    "enddata",
                    "beginanalysis",
                    "endanalysis",
                )
            )
        )
    except _FcsError:
        raise
    except Exception:
        # Never forward parser diagnostics containing file keywords, values or names.
        raise ValueError(_INVALID) from None
    panel = _hash(
        {
            "version": fcs.version,
            "channels": identities,
            "spillover": spillover,
            "acquisition": {
                k: text.get(k)
                for k in (
                    "timestep",
                    "datatype",
                    "cyt",
                    "cytsn",
                    "comp",
                    "analog_comp",
                    "apply compensation",
                    "transformation",
                )
            },
        }
    )
    notes = []
    if "comp" in text or "analog_comp" in text or "transformation" in text:
        notes.append("Check prior processing. Acquisition or transformation metadata is present.")
    if any("calibration" in key for key in text if key.startswith("p")):
        notes.append("Physical calibration metadata is present. No unit conversion was applied.")
    if any(c["amplification"][0] for c in channels):
        notes.append("Recorded log channels already contain instrument log amplification.")
    if any(c["name"].startswith("Parameter ") for c in channels):
        notes.append("Some detector names are hidden. Check their parameter numbers in the source.")
    return (
        fcs,
        start,
        {
            "version": fcs.version,
            "event_count": count,
            "channels": channels,
            "panel_sha256": panel,
            "spillover": spillover,
            "warnings": notes,
            "datatype": text["datatype"],
            "timestep_seconds": (float(text["timestep"]) if "timestep" in text else None),
        },
    )


def _integers(data, start, info, little, check):
    """Decode byte-aligned unsigned words, ignoring high bits per FCS $PnR."""
    n = info["event_count"]
    raw = np.frombuffer(
        data, dtype=np.uint8, count=n * sum(c["bits"] // 8 for c in info["channels"]), offset=start
    ).reshape(n, -1)
    events = np.empty((n, len(info["channels"])), dtype=np.float64, order="F")
    offset = 0
    for i, c in enumerate(info["channels"]):
        check()
        size = c["bits"] // 8
        value = np.zeros(n, dtype=np.uint32)
        for j in range(size):
            value <<= 8
            value |= raw[:, offset + (size - 1 - j if little else j)]
        value &= (1 << (c["pnr"] - 1).bit_length()) - 1
        _require(value.max() < c["pnr"], "Integer data exceed a declared channel range.")
        events[:, i] = value
        offset += size
    return events


def read_fcs(source, expected_sha256, check):
    try:
        import flowio
    except ImportError:
        raise ValueError("FCS reading requires FlowIO.") from None
    data = _snapshot(source, check)
    sha = hashlib.sha256()
    for i in range(0, len(data), 1024 * 1024):
        check()
        sha.update(memoryview(data)[i : i + 1024 * 1024])
    digest = sha.hexdigest()
    _require(
        expected_sha256 is None or digest == expected_sha256,
        "FCS content changed. Reopen the original sample.",
    )
    fcs, start, info = _parse(data, flowio)
    check()
    if fcs.data_type == "I":
        events = _integers(data, start, info, fcs.text["byteord"].startswith("1"), check)
    else:
        events = fcs.as_array(preprocess=False)
    _require(events.shape == (info["event_count"], len(info["channels"])))
    info.update(sha256=digest, byte_length=len(data), flowio_version=flowio.__version__)
    return info, events


def prepare_values(info, events, compensation, check):
    """Recorded = encoded channel values. Convert only spillover channels to scale before solve."""
    spill = info["spillover"]
    indices = []
    if compensation == "embedded":
        from flowutils.compensate import compensate

        _require(spill is not None, "This FCS file has no supported embedded spillover matrix.")
        ids = [c["id"] for c in info["channels"]]
        indices = [ids.index(k) for k in spill["channels"]]
        matrix = np.array(spill["matrix"])
        info["warnings"].append(
            "Verify the matrix and prior processing before using compensated values."
        )
    elif spill:
        info["warnings"].append("Embedded spillover is available and has not been applied.")
    for start in range(0, len(events), CHUNK):
        check()
        part = events[start : start + CHUNK]
        _require(
            np.isfinite(part).all() and np.abs(part).max() <= 1e30,
            "FCS events include non-finite or unsupported values.",
        )
        if indices:
            values = part[:, indices]
            try:
                with np.errstate(over="raise", divide="raise", invalid="raise", under="raise"):
                    for j, index in enumerate(indices):
                        channel = info["channels"][index]
                        decades, zero = channel["amplification"]
                        if decades:
                            values[:, j] = zero * 10 ** (decades * values[:, j] / channel["pnr"])
                        else:
                            values[:, j] /= channel["gain"]
                    solved = compensate(values, matrix)
            except (np.linalg.LinAlgError, FloatingPointError):
                raise ValueError(_SPILL) from None
            _require(np.isfinite(solved).all() and np.abs(solved).max() <= 1e30, _SPILL)
            part[:, indices] = solved
    for i, c in enumerate(info["channels"]):
        check()
        if i in indices:
            c.update(unit="compensated scale", compensated=True)
        c["range"] = [float(events[:, i].min()), float(events[:, i].max())]
