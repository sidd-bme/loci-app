"""StarDist 2D_versatile_he. Fixed HDF5 tensors, dense U-Net and global polygon NMS."""

from __future__ import annotations

import io

import h5py
import numpy as np
import skimage
from skimage.draw import polygon

from .zoo_histology import STARDIST, verify_payload

STRIDE = 2
RAYS = 32
PROB = 0.6924782541382084
NMS = 0.3
BORDER = 2
MAX_PROPOSALS = 32_768
MAX_BOX_PIXELS = 16_777_216
MAX_INSTANCES = 8192


def build(torch, payload):
    verify_payload(STARDIST, payload)
    layers = {
        "conv2d_1": (3, 32),
        "conv2d_2": (32, 32),
        "middle_0": (128, 256),
        "middle_2": (256, 128),
        "features": (32, 128),
        "prob": (128, 1),
        "dist": (128, RAYS),
    }
    for level, width in enumerate((32, 64, 128)):
        layers[f"down_level_{level}_no_0"] = (max(width // 2, 32), width)
        layers[f"down_level_{level}_no_1"] = (width, width)
        layers[f"up_level_{level}_no_0"] = (2 * width, width)
        layers[f"up_level_{level}_no_2"] = (width, max(width // 2, 32))
    weights = {}
    with h5py.File(io.BytesIO(payload), "r") as source:
        for name, (cin, cout) in layers.items():
            layer = source[name][name]
            kernel, bias = layer["kernel:0"], layer["bias:0"]
            k = 1 if name in {"prob", "dist"} else 3
            if (
                kernel.shape != (k, k, cin, cout)
                or bias.shape != (cout,)
                or kernel.dtype != np.float32
                or bias.dtype != np.float32
            ):
                raise ValueError("Unexpected StarDist layer shape or dtype")
            matrix = np.ascontiguousarray(kernel[...].transpose(3, 2, 0, 1))
            offset = bias[...]
            if not np.isfinite(matrix).all() or not np.isfinite(offset).all():
                raise ValueError("Non-finite StarDist parameters")
            weights[name] = torch.from_numpy(matrix), torch.from_numpy(offset)

    f = torch.nn.functional

    def conv(x, name):
        return f.conv2d(x, *weights[name], padding=1).relu_()

    def network(x):
        x = conv(conv(x, "conv2d_1"), "conv2d_2")
        skips = []
        for i in range(3):
            x = conv(f.max_pool2d(x, 2), f"down_level_{i}_no_0")
            x = conv(x, f"down_level_{i}_no_1")
            skips.append(x)
        x = conv(conv(f.max_pool2d(x, 2), "middle_0"), "middle_2")
        for i in reversed(range(3)):
            x = torch.cat([f.interpolate(x, scale_factor=2, mode="nearest"), skips.pop()], dim=1)
            x = conv(conv(x, f"up_level_{i}_no_0"), f"up_level_{i}_no_2")
        x = conv(x, "features")
        probability = f.conv2d(x, *weights["prob"]).sigmoid_()
        radii = f.conv2d(x, *weights["dist"]).clamp_min_(1e-3)
        return torch.cat([probability, radii], dim=1)

    def decode(dense, shape, check):
        return _instances(dense.numpy(), shape, check)

    return network, decode, {"h5py": h5py.__version__, "scikit-image": skimage.__version__}


def _suppress(vertices, check):
    """Greedy intersection/min-area on integer polygons, ordered by descending score.

    Pixel-centre coverage approximates the publisher's integer polygon clipper.
    Clip only when drawing final labels. Cropped borders must not bias NMS.
    """
    lower = vertices.min(axis=2)
    upper = vertices.max(axis=2)
    sizes = upper - lower
    if int(np.prod(sizes, axis=1).sum()) > MAX_BOX_PIXELS:
        raise ValueError("StarDist polygon budget exceeded, select a smaller H&E field")
    masks = {}

    def raster(i):
        if i not in masks:
            shape = tuple(sizes[i])
            mask = np.zeros(shape, bool)
            rr, cc = polygon(*(vertices[i] - lower[i, :, None] - 0.5), shape=shape)
            mask[rr, cc] = True
            masks[i] = mask, len(rr)
        return masks[i]

    alive = np.ones(len(vertices), dtype=bool)
    kept = []
    for i in range(len(vertices)):
        if not alive[i]:
            continue
        if len(kept) % 32 == 0:
            check()
        kept.append(i)
        if len(kept) > MAX_INSTANCES:
            raise ValueError("Too many StarDist nuclei, select a smaller H&E field")
        alive[i] = False
        low = np.maximum(lower, lower[i])
        high = np.minimum(upper, upper[i])
        candidates = np.flatnonzero(alive & (low < high).all(axis=1))
        for k, j in enumerate(candidates):
            if k and k % 128 == 0:
                check()
            a, area_a = raster(i)
            b, area_b = raster(j)
            dy, dx = high[j] - low[j]
            ay, ax = low[j] - lower[i]
            by, bx = low[j] - lower[j]
            shared = np.count_nonzero(a[ay : ay + dy, ax : ax + dx] & b[by : by + dy, bx : bx + dx])
            if shared > NMS * min(area_a, area_b):
                alive[j] = False
    return np.asarray(kept, dtype=np.intp)


def _instances(dense, shape, check):
    # StarDist's default sparse path excludes a 2-site border on the *padded*
    # grid, then removes centres beyond the unpadded field.
    mask = dense[0] > PROB
    mask[:BORDER] = mask[-BORDER:] = False
    mask[:, :BORDER] = mask[:, -BORDER:] = False
    mask[(shape[0] + 1) // 2 :] = False
    mask[:, (shape[1] + 1) // 2 :] = False
    yy, xx = np.nonzero(mask)
    if len(yy) > MAX_PROPOSALS:
        raise ValueError("Too many StarDist proposals, select a smaller H&E field")
    order = np.argsort(-dense[0, yy, xx], kind="stable")
    centres = STRIDE * np.stack((yy[order], xx[order]), axis=1)
    radii = dense[1:, yy[order], xx[order]].T
    if radii.max(initial=0) > 2 * max(shape):
        raise ValueError("StarDist ray exceeds the working field limit")

    angles = np.linspace(0, 2 * np.pi, RAYS, endpoint=False)
    directions = np.stack((np.sin(angles), np.cos(angles)))
    coords = (radii[:, None, :] * directions).astype(np.float32)
    coords += centres[..., None]
    kept = _suppress(coords.astype(np.int32), check)
    labels = np.zeros(shape, dtype=np.uint32)
    for index in reversed(range(len(kept))):
        if index % 64 == 0:
            check()
        rr, cc = polygon(*coords[kept[index]], shape=shape)
        labels[rr, cc] = index + 1
    return labels, parameters(len(order), len(kept))


def parameters(proposals, polygons):
    return {
        "graph": "2D_versatile_he/numeric-v1",
        "rays": RAYS,
        "stride": STRIDE,
        "probability_threshold": PROB,
        "nms_threshold": NMS,
        "padded_border": BORDER,
        "proposals": proposals,
        "polygons": polygons,
        "nms": "integer polygon pixel-centre intersection/min-area",
        "conflict": "highest score, then earliest grid position in YX order",
    }
