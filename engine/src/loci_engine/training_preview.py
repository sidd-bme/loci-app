"""Bounded, study-local display planes for a linked cell inspection.

Keep a single 8-bit rendition and at most three packed edge maps. No source
pixels, model tensors or instance IDs are cached for future computation.
A new preview invalidates the previous handle. A receipt, measurement or
saved mask is always derived afresh from the verified original grid.
"""

from __future__ import annotations

import time
import uuid
from dataclasses import dataclass

import numpy as np
from PIL import Image

from .training_config import exact_keys
from .training_files import identifier
from .training_pixels import normalize
from .workbench import _png

MAX_PIXELS = 64 * 1024**2
TILE = 512
LIFETIME = 15 * 60


@dataclass(frozen=True)
class _Display:
    token: str
    deadline: float
    image: np.ndarray
    masks: tuple[np.ndarray, ...]


def _edges(labels):
    """Four-neighbour inner boundaries. Include both sides of an instance seam."""
    edges = np.zeros(labels.shape, dtype=bool)
    # Limit transient comparisons to one stripe. The extra row belongs to both
    # stripes. Outside the source plane is unknown, not additional background.
    rows = max(1, 512 * 1024 // labels.shape[1])
    for top in range(0, len(labels), rows):
        view = slice(top, top + rows + 1)
        a, edge = labels[view], edges[view]
        change = a[1:] != a[:-1]
        edge[1:] |= change
        edge[:-1] |= change
        change = a[:, 1:] != a[:, :-1]
        edge[:, 1:] |= change
        edge[:, :-1] |= change
        edge &= a != 0
    return edges


def _shrink(edge, target):
    """Project each edge pixel into exactly one overview bin, keeping thin outlines."""
    if edge.shape == target:
        return edge
    for axis, size in enumerate(target):
        # Assign by pixel centre, independent of the tile size or zoom.
        length = edge.shape[axis]
        starts = (2 * np.arange(size, dtype=np.int64) * length + size - 1) // (2 * size)
        edge = np.logical_or.reduceat(edge, starts, axis=axis)
    return edge


def _overlay(image, edge):
    rgb = np.repeat(image[:, :, None], 3, axis=2)
    rgb[edge] = (77, 231, 183)
    return _png(rgb)


def layers(wb, image, masks, *, side, detail):
    if image.ndim != 2 or image.size > MAX_PIXELS or not 1 <= len(masks) <= 3:
        raise ValueError("Choose one bounded native field")
    if any(a.shape != image.shape for a in masks):
        raise ValueError("Cell outlines do not share the image grid")
    if detail:
        wb.training_display = None
    gray = (normalize(image, 1) * 255).round().astype(np.uint8)
    picture = Image.fromarray(gray)
    picture.thumbnail((side, side), resample=Image.Resampling.LANCZOS)
    small = np.asarray(picture)
    urls = [_png(small)]
    packed = []
    for grid in masks:
        edge = _edges(grid)
        urls.append(_overlay(small, _shrink(edge, small.shape)))
        if detail:
            packed.append(np.packbits(edge, axis=1))
        del edge
    if not detail:
        return urls, {}
    token = uuid.uuid4().hex
    wb.training_display = _Display(token, time.monotonic() + LIFETIME, gray, tuple(packed))
    h, w = gray.shape
    return urls, {"detail": {"token": token, "width": w, "height": h, "side": TILE}}


def detail_request(wb, request, *, release=False):
    exact_keys(request, {"token"} if release else {"token", "x", "y"}, "Cell inspection")
    token = identifier(request["token"])
    item = wb.training_display
    same = isinstance(item, _Display) and item.token == token
    if release:
        if same:
            wb.training_display = None
        return {"released": same}
    if not same or time.monotonic() >= item.deadline:
        if same:
            wb.training_display = None
        raise ValueError("This preview expired. Preview the same field again to inspect it.")
    height, width = item.image.shape
    x, y = request["x"], request["y"]
    if type(x) is not int or type(y) is not int or not (0 <= x < width and 0 <= y < height):
        raise ValueError("Choose an integer pixel centre inside this field")
    left = max(0, min(x - TILE // 2, width - TILE))
    top = max(0, min(y - TILE // 2, height - TILE))
    rows = slice(top, top + TILE)
    image = item.image[rows, left : left + TILE]
    images = [_png(image)]
    offset = left % 8
    for packed in item.masks:
        strip = packed[rows, left // 8 : (left + image.shape[1] + 7) // 8]
        edge = np.unpackbits(strip, axis=1)[:, offset : offset + image.shape[1]]
        images.append(_overlay(image, edge.view(bool)))
    return {
        "token": token,
        "x": left,
        "y": top,
        "width": image.shape[1],
        "height": image.shape[0],
        "layers": images,
    }
