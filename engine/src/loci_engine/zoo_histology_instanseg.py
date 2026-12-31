"""InstanSeg brightfield_nuclei 0.1.1, numeric storages only.

The authenticated release has a fixed storage order. No pickle, ScriptModule,
loader from the publisher, or model-supplied Python is needed for inference.
"""

from __future__ import annotations

import io
from zipfile import ZipFile

import numpy as np
import scipy
from scipy import ndimage, sparse

from .zoo_histology import INSTANSEG, verify_payload

STRIDE = 1
RADIUS = 32
PEAK_DISTANCE = 5
SEED = 0.7
MASK = np.float32(0.53)
OVERLAP = np.float32(0.3)
MAX_SEEDS = 8192
BATCH = 32
MAX_MASK_PIXELS = 4_194_304
NEIGHBOURS = np.ones((3, 3), dtype=bool)


def _weights(torch, payload):
    verify_payload(INSTANSEG, payload)
    # Layout verified against each tensor in the publisher graph in isolated QA.
    # Data/0 is a target selector. Every seventh block tensor is a training counter.
    with ZipFile(io.BytesIO(payload)) as archive:

        def tensor(index, *shape):
            member = archive.getinfo(f"instanseg/data/{index}")
            if member.file_size != 4 * int(np.prod(shape)):
                raise ValueError("Invalid InstanSeg tensor dimensions")
            array = np.frombuffer(archive.read(member), dtype="<f4").reshape(shape)
            if not np.isfinite(array).all():
                raise ValueError("Non-finite InstanSeg tensor")
            return torch.from_numpy(array.copy())

        def block(base, cin, cout, kernel):
            # Conv weights and bias, then BatchNorm scale, shift, mean and variance.
            return (
                tensor(base, cout, cin, kernel, kernel),
                *(tensor(base + i, cout) for i in range(1, 6)),
            )

        stages = []
        cin = 3
        for level, cout in enumerate((32, 64, 128, 256, 128, 64, 32)):
            start = 1 + 35 * level if level < 4 else 141 + 42 * (level - 4)
            shapes = [(cin, 1), (cin, 3), (cout, 3), (cout, 3), (cout, 3)]
            if level >= 4:
                shapes.insert(1, (cout, 1))
            stages.append([block(start + 7 * i, c, cout, k) for i, (c, k) in enumerate(shapes)])
            cin = cout
        heads = [block(267 + 7 * i, 32, c, 1) for i, c in enumerate((2, 2, 1))]
        classifier = [
            (tensor(i, out, inp), tensor(i + 1, out))
            for i, inp, out in ((288, 4, 5), (290, 5, 5), (292, 5, 1))
        ]
    return stages, heads, classifier


def build(torch, payload):
    stages, heads, classifier = _weights(torch, payload)
    f = torch.nn.functional

    def conv(x, params, *, activate=True):
        kernel, bias, scale, shift, mean, var = params
        x = f.conv2d(x, kernel, bias, padding=kernel.shape[-1] // 2)
        x = f.batch_norm(x, mean, var, scale, shift, training=False, eps=1e-5)
        return x.relu_() if activate else x

    def network(x):
        skips = []
        for level, stage in enumerate(stages):
            if level >= 4:
                x = f.interpolate(x, scale_factor=2, mode="nearest")
                projection, skip, a, b, c, d = stage
                y = conv(x, a) + conv(skips.pop(), skip)
            else:
                if level:
                    skips.append(x)
                    x = f.max_pool2d(x, 2)
                projection, a, b, c, d = stage
                y = conv(x, a)
            x = conv(x, projection) + conv(y, b)
            x = x + conv(conv(x, c), d)
        return torch.cat([conv(x, head, activate=False) for head in heads], dim=1)

    def decode(dense, shape, check):
        h, w = shape
        output = dense[:, :h, :w]
        score = output[4] / 15 + 0.5
        peak, indices = f.max_pool2d(
            score[None], 2 * PEAK_DISTANCE + 1, stride=1, padding=PEAK_DISTANCE, return_indices=True
        )
        peaks = (peak[0] > SEED) & (indices[0] == torch.arange(h * w).reshape(h, w))
        seeds = torch.nonzero(peaks)
        if len(seeds) > MAX_SEEDS:
            raise ValueError("Too many InstanSeg seeds, select a smaller H&E field")
        embedding = (output[:2].sigmoid() - 0.5) * 8
        # The embedding offsets are XY. Tensor indices and seed positions are YX.
        embedding[0] += torch.linspace(0, w / 4, w, dtype=torch.float32)[None, :]
        embedding[1] += torch.linspace(0, h / 4, h, dtype=torch.float32)[:, None]
        positions = torch.cat([embedding, output[2:4]], dim=0)
        proposals = _proposals(torch, positions, seeds, classifier, check)
        labels = _resolve(proposals, shape, check)
        return labels, parameters(len(seeds))

    return network, decode, {"scipy": scipy.__version__}


def parameters(seeds):
    return {
        "graph": "brightfield_nuclei-1821767/numeric-v1",
        "seeds": seeds,
        "mask_threshold": 0.53,
        "seed_threshold": SEED,
        "peak_distance": PEAK_DISTANCE,
        "overlap_threshold": 0.3,
        "window_radius": RADIUS,
        "conflict": "highest probability, then earliest seed in YX order",
        "merge": "connected components of intersection/min-area > threshold",
        "cleanup": "8-neighbour seed flood and 3-pixel hole seeding",
    }


def _proposals(torch, positions, seeds, classifier, check):
    # Per-seed windows can overlap. Bound activations independently of seed count.
    _, h, w = positions.shape
    window = 2 * RADIUS
    offsets = torch.arange(window)
    for start in range(0, len(seeds), BATCH):
        check()
        sy, sx = seeds[start : start + BATCH].T
        top = (sy - RADIUS).clamp(0, h - window)
        left = (sx - RADIUS).clamp(0, w - window)
        iy = top[:, None, None] + offsets[None, :, None]
        ix = left[:, None, None] + offsets[None, None, :]
        values = positions[:, iy, ix]
        values[:2] -= positions[:2, sy, sx, None, None]
        x = values.permute(1, 2, 3, 0).reshape(-1, 4)
        for layer, (weight, bias) in enumerate(classifier):
            x = torch.nn.functional.linear(x, weight, bias)
            if layer < 2:
                x.relu_()
        if not torch.isfinite(x).all():
            raise ValueError("Non-finite InstanSeg pixel classifier output")
        batch = x.sigmoid().view(-1, window, window).numpy()
        for i, scores in enumerate(batch):
            y, x0 = int(top[i]), int(left[i])
            local_seed = (int(sy[i]) - y, int(sx[i]) - x0)
            yield y, x0, _cleanup(scores, local_seed)


def _cleanup(scores, seed):
    # Match the export's two bounded floods. The seed may itself be below threshold.
    mask = scores >= MASK
    origin = np.zeros_like(mask)
    origin[seed] = True
    side = scores.shape[0]
    first = ndimage.binary_dilation(origin, NEIGHBOURS) & mask
    keep = ndimage.binary_dilation(first, NEIGHBOURS, iterations=side - 1, mask=mask)
    outside = ~ndimage.maximum_filter(keep, size=7, mode="constant")
    holes = ~(ndimage.binary_dilation(outside, NEIGHBOURS, iterations=side, mask=~keep) | keep)
    scores[~keep] = 0
    scores[holes] = MASK
    return scores


def _resolve(proposals, shape, check):
    """Resolve ties before merging. Keep original seed IDs, including gaps."""
    h, w = shape
    best = np.zeros(shape, dtype=np.float32)
    labels = np.zeros(shape, dtype=np.uint32)
    columns, indptr = [], [0]
    for index, (y, x, scores) in enumerate(proposals, 1):
        rows, cols = np.where(scores >= MASK)
        prob = scores[rows, cols]
        rows += y
        cols += x
        wins = prob > best[rows, cols]
        labels[rows[wins], cols[wins]] = index
        best[rows[wins], cols[wins]] = prob[wins]
        indptr.append(indptr[-1] + len(rows))
        if indptr[-1] > MAX_MASK_PIXELS:
            raise ValueError("Too many overlapping InstanSeg pixels, select a smaller field")
        columns.append((rows * w + cols).astype(np.int32))
    if not columns or not indptr[-1]:
        return labels
    check()
    # Sparse products avoid the export's unbounded dense seed-by-seed matrix.
    masks = sparse.csr_matrix(
        (np.ones(indptr[-1], np.int32), np.concatenate(columns), np.asarray(indptr, np.int32)),
        shape=(len(columns), h * w),
    )
    graph = (masks @ masks.T).tocoo()
    sizes = np.diff(indptr)
    minimum = np.minimum(sizes[graph.row], sizes[graph.col])
    graph.data = graph.data.astype(np.float32) / minimum.astype(np.float32) > OVERLAP
    graph.eliminate_zeros()
    n, components = sparse.csgraph.connected_components(graph, directed=False)
    roots = np.full(n, len(columns) + 1, dtype=np.uint32)
    np.minimum.at(roots, components, np.arange(1, len(columns) + 1, dtype=np.uint32))
    return np.r_[np.uint32(0), roots[components]][labels]
