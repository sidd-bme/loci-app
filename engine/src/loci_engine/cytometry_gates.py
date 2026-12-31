"""Validate an FCS recipe and evaluate population membership in acquisition order."""

from __future__ import annotations

import math
import re

import numpy as np

from .cytometry_reader import CHUNK

MAX_GATES = 16
MAX_VERTICES = 64
GATE_ID = re.compile(r"g[1-9][0-9]{0,3}")
CHANNEL_ID = re.compile(r"c[0-9a-f]{16}")
SHA256 = re.compile("[0-9a-f]{64}")


def _require(valid, message="Invalid FCS plot or gate request."):
    if not valid:
        raise ValueError(message)


def _keys(value, *keys):
    _require(isinstance(value, dict) and len(value) == len(keys) and all(k in value for k in keys))


def _axes(items):
    _require(isinstance(items, list) and 1 <= len(items) <= 2)
    axes = []
    for axis in items:
        _keys(axis, "channel", "transform")
        key = axis["channel"]
        _require(isinstance(key, str) and CHANNEL_ID.fullmatch(key))
        _require(axis["transform"] in ("linear", "logicle"))
        axes.append(dict(axis))
    _require(len({a["channel"] for a in axes}) == len(axes), "Choose distinct FCS axes.")
    return axes


def _pair(pair):
    _require(isinstance(pair, list) and len(pair) == 2)
    for x in pair:
        _require(
            (type(x) is int and abs(x) < 2**53)
            or (type(x) is float and math.isfinite(x) and abs(x) <= 1e30),
            "Use finite numeric gate coordinates.",
        )
    return list(map(float, pair))


def _cross(a, b, x, y):
    return (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])


def _intersect(a, b, c, d):
    for k in (0, 1):
        if max(a[k], b[k]) < min(c[k], d[k]) or max(c[k], d[k]) < min(a[k], b[k]):
            return False
    return _cross(a, b, *c) * _cross(a, b, *d) <= 0 and _cross(c, d, *a) * _cross(c, d, *b) <= 0


def _polygon(items):
    _require(
        isinstance(items, list) and 3 <= len(items) <= MAX_VERTICES,
        "Use 3 to 64 vertices for a polygon.",
    )
    vertices = [_pair(v) for v in items]
    message = "Use a simple polygon without crossings, duplicate or collinear adjacent vertices."
    n = len(vertices)
    for i, a in enumerate(vertices):
        b = vertices[(i + 1) % n]
        _require(_cross(a, b, *vertices[i - 1]) != 0, message)
        for j in range(i + 2, n):
            if not (i == 0 and j == n - 1):
                _require(not _intersect(a, b, vertices[j], vertices[(j + 1) % n]), message)
    return vertices


def validate_request(request):
    """Return a detached, bounded recipe. The reader separately verifies source compatibility."""
    _keys(request, "panel_sha256", "compensation", "gates", "population", "axes", "bins")
    panel = request["panel_sha256"]
    _require(isinstance(panel, str) and SHA256.fullmatch(panel))
    _require(request["compensation"] in ("recorded", "embedded"))
    _require(type(request["bins"]) is int and 8 <= request["bins"] <= 128)
    _require(
        isinstance(request["gates"], list) and len(request["gates"]) <= MAX_GATES,
        "Use at most 16 gates.",
    )
    ids = ["all"]
    gates = []
    for gate in request["gates"]:
        _require(isinstance(gate, dict) and gate.get("kind") in ("rectangle", "polygon"))
        rectangle = gate["kind"] == "rectangle"
        _keys(gate, "id", "parent", "kind", "axes", "bounds" if rectangle else "vertices")
        name = gate["id"]
        _require(isinstance(name, str) and GATE_ID.fullmatch(name) and name not in ids)
        _require(gate["parent"] in ids, "Place the parent population before its child gate.")
        ids.append(name)
        axes = _axes(gate["axes"])
        if rectangle:
            bounds = gate["bounds"]
            _require(isinstance(bounds, list) and len(bounds) == len(axes))
            bounds = [_pair(b) for b in bounds]
            _require(all(a < b for a, b in bounds), "Rectangle minima must be below maxima.")
            gates.append({**gate, "axes": axes, "bounds": bounds})
        else:
            _require(len(axes) == 2)
            gates.append({**gate, "axes": axes, "vertices": _polygon(gate["vertices"])})
    _require(request["population"] in ids, "Choose a population in this gating hierarchy.")
    return {**request, "axes": _axes(request["axes"]), "gates": gates}


def _inside_polygon(x, y, vertices):
    # Gating-ML 2.0 §5.2 includes vertices and edges. A ray crossing alone
    # leaves points on one side of an aligned rectangle out of the result.
    inside = np.zeros(x.size, dtype=bool)
    edge = np.zeros_like(inside)
    for a, b in zip(vertices, vertices[1:] + vertices[:1], strict=True):
        cross = _cross(a, b, x, y)
        edge |= (
            (cross == 0)
            & (x >= min(a[0], b[0]))
            & (x <= max(a[0], b[0]))
            & (y >= min(a[1], b[1]))
            & (y <= max(a[1], b[1]))
        )
        inside ^= ((a[1] > y) != (b[1] > y)) & ((cross > 0) == (b[1] > a[1]))
    return inside | edge


def _coordinates(block, channels, axes):
    """Transform a channel once per block regardless of how many gates share it."""
    from flowutils.transforms import logicle, logicle_inverse

    columns = []
    for axis in axes:
        channel = channels[axis["channel"]]
        values = block[:, channel["index"] - 1]
        if axis["transform"] == "logicle":
            transformed = logicle(values, None, **channel["logicle"])
            _require(
                np.isfinite(transformed).all(), "Logicle values are outside the supported range."
            )
            # FlowUtils 1.2.2 also returns -1 on solver non-convergence. This can
            # be a legitimate off-scale value, so distinguish it via the inverse.
            ambiguous = transformed == -1
            if ambiguous.any():
                restored = logicle_inverse(transformed[ambiguous], None, **channel["logicle"])
                _require(
                    np.allclose(values[ambiguous], restored, atol=0, rtol=1e-12),
                    "Logicle calculation failed to converge.",
                )
            values = transformed
        columns.append(values)
    return columns


def evaluate(info, events, recipe, check):
    channels = {c["id"]: c for c in info["channels"]}
    gates = recipe["gates"]
    axes = {(a["channel"], a["transform"]): a for spec in [recipe, *gates] for a in spec["axes"]}
    _require(all(k in channels for k, _ in axes), "A selected channel is absent from the sample.")
    masks = {"all": np.ones(len(events), dtype=bool)}
    for gate in gates:
        masks[gate["id"]] = np.empty(len(events), dtype=bool)
    plot = np.empty((len(events), len(recipe["axes"])))
    for start in range(0, len(events), CHUNK):
        check()
        rows = slice(start, start + CHUNK)
        coords = dict(zip(axes, _coordinates(events[rows], channels, axes.values()), strict=True))
        for i, a in enumerate(recipe["axes"]):
            plot[rows, i] = coords[a["channel"], a["transform"]]
        for gate in gates:
            check()
            columns = [coords[a["channel"], a["transform"]] for a in gate["axes"]]
            mask = masks[gate["id"]][rows]
            mask[:] = masks[gate["parent"]][rows]
            if gate["kind"] == "rectangle":
                for values, (lo, hi) in zip(columns, gate["bounds"], strict=True):
                    mask &= (values >= lo) & (values < hi)
            else:
                mask &= _inside_polygon(*columns, gate["vertices"])
    return masks, plot


def density(plot, mask, bins, check):
    """Full sample axes remain fixed across linked selections. Rows run from low to high y."""
    ranges = []
    for values in plot.T:
        low, high = float(values.min()), float(values.max())
        # Avoid duplicate histogram edges for constant or nearly constant data.
        if high - low <= 256 * max(math.ulp(low), math.ulp(high)):
            pad = max(abs(low) * 0.01, 0.5)
            low -= pad
            high += pad
        ranges.append([low, high])
    counts = np.zeros((bins,) * len(ranges), dtype=np.int64)
    for i in range(0, len(plot), CHUNK):
        check()
        rows = slice(i, i + CHUNK)
        part = plot[rows][mask[rows]]
        # histogramdd has [x,y] order and includes the final right edge.
        counts += np.histogramdd(part, bins=bins, range=ranges)[0].astype(np.int64)
    total = int(counts.sum())
    _require(total == int(mask.sum()), "FCS binning did not conserve the selected event count.")
    return {"ranges": ranges, "bins": bins, "counts": counts.T.ravel().tolist(), "count": total}
