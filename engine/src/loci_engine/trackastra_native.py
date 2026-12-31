"""Offline CPU inference for one byte-exact Trackastra general_2d release.

Fixed-shape implementation of the Trackastra 0.5.6 inference equations and
greedy_nodiv policy. See scripts/optional/TRACKASTRA.md for evidence and limits.
Neither checkpoint code nor its pickle or training configuration is loaded.
"""

# Trackastra copyright (c) 2024, Benjamin Gallusser, Martin Weigert.
# BSD-3-Clause terms and disclaimer in scripts/optional/TRACKASTRA-LICENSE.txt.

from __future__ import annotations

import hashlib
import io
import math
import platform
import sys
import threading
from importlib import metadata
from itertools import pairwise
from pathlib import Path
from zipfile import ZipFile

import numpy as np
import scipy
import skimage
from scipy.spatial.distance import cdist
from skimage.measure import regionprops

from .research_large_exchange import _read_bounded_bytes

_LOCK = threading.Lock()
MODEL_ID = "trackastra-general-2d"
ARCHIVE_SIZE = 39_869_788
MODEL = {
    "id": MODEL_ID,
    "archive_root": "general_2d/",
    "archive_bytes": ARCHIVE_SIZE,
    "code_license": "BSD-3-Clause",
    "model": "trackastra/general_2d",
    "version": "v0.3.0",
    "source": "https://github.com/weigertlab/trackastra-models/releases/download/v0.3.0/general_2d.zip",
    "asset_id": 250491623,
    "archive_sha256": "35cefd8634860d1dd43bcdcbdef7ae0caa24445f19bcfd35ec6b19039f2cd876",
    "model_pt_sha256": "5183fc65d759b09dad4a772ffb94c0598a8687dadf871050d41e4f5de1c37b6b",
    "repository_license": "BSD-3-Clause",
    "use": "Private evaluation. No separate weight licence in ZIP. Training rights unresolved.",
    "reference_implementation": "trackastra 0.5.6",
    "reference_wheel_sha256": "2bc6c1fce55233ab9224ec1ed4142abbe5df24d62d0ea113347fd9c84286c352",
    "features": "wrfeat/regionprops2",
    "normalization": "global TYX float32 p1,p99.8, epsilon 1e-8, no clipping",
    "window_frames": 4,
    "window_score_floor": 0.05,
    "radius_px": 256,
    "max_neighbors": 10,
    "mode": "greedy_nodiv",
    "threshold": 0.5,
}
VERSIONS = {"torch": "2.13.0", "numpy": "2.4.6", "scikit-image": "0.26.0", "scipy": "1.18.1"}
TORCH_COMMIT = "cf30153c4c131c8164ee7798e5022d810682e2cb"


def code_sha256(filename: str) -> str:
    """A frozen worker embeds the Python modules in its executable."""
    path = Path(sys.executable if getattr(sys, "frozen", False) else filename)
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def verified_archive(path: Path | bytes) -> bytes:
    """Verify both managed checkpoint bytes and an explicit local archive before parsing."""
    if type(path) is bytes:
        raw = path
    else:
        if (
            not isinstance(path, Path)
            or not path.is_absolute()
            or path.resolve(strict=True) != path
        ):
            raise ValueError("Choose the original model ZIP by absolute path without symlinks.")
        raw = _read_bounded_bytes(path, ARCHIVE_SIZE)
    if len(raw) != ARCHIVE_SIZE or hashlib.sha256(raw).hexdigest() != MODEL["archive_sha256"]:
        raise ValueError("Expected the exact general_2d v0.3.0 ZIP. Its fingerprint differs.")
    return raw


def _layout():
    """Publisher state_dict order, all independent contiguous little-endian float32."""

    def linear(name, width=320, height=320):
        yield name + ".weight", (height, width)
        yield name + ".bias", (height,)

    def norm(name):
        yield name + ".weight", (320,)
        yield name + ".bias", (320,)

    def mlp(name):
        yield from linear(name + ".fc1", 320, 640)
        yield from linear(name + ".fc2", 640, 320)

    yield from linear("proj", 152)
    yield from norm("norm")
    for stack in ("encoder", "decoder"):
        for layer in range(6):
            prefix = f"{stack}.{layer}."
            for name in ("q_pro", "k_pro", "v_pro", "proj"):
                yield from linear(prefix + "attn." + name)
            for axis, length in enumerate((14, 13, 13)):
                yield prefix + f"attn.rot_pos_enc.freqs.{axis}", (1, 1, length)
            yield from mlp(prefix + "mlp")
            yield from norm(prefix + "norm1")
            yield from norm(prefix + "norm2")
            if stack == "decoder":
                yield from norm(prefix + "norm3")
    yield from mlp("head_x")
    yield from mlp("head_y")
    for axis in range(7):
        yield f"feat_embed.freqs.{axis}", (1, 1, 4)
    for axis in range(3):
        yield f"pos_embed.freqs.{axis}", (1, 1, 16)


def _weights(torch, raw):
    with ZipFile(io.BytesIO(raw)) as archive:
        checkpoint = archive.read("general_2d/model.pt")
    if hashlib.sha256(checkpoint).hexdigest() != MODEL["model_pt_sha256"]:
        raise ValueError("Unexpected model tensor archive")
    weights = {}
    with ZipFile(io.BytesIO(checkpoint)) as store:
        for index, (key, shape) in enumerate(_layout()):
            values = np.frombuffer(store.read(f"model/data/{index}"), dtype="<f4").reshape(shape)
            if not np.isfinite(values).all():
                raise ValueError("Non-finite model tensor")
            weights[key] = torch.from_numpy(values.copy())
    return weights


def _window(torch, weights, coordinates, features):
    """Unpadded batch of one. Only forward rows need the parental quiet softmax."""
    op = torch.nn.functional
    points = torch.from_numpy(coordinates).unsqueeze(0)
    frames = points[0, :, 0].long()
    # 0.5.6 broadcasts the first time index over all three coordinates.
    relative = points - frames.min()

    def angles(name, values):
        return [
            (math.pi / 2) * value.unsqueeze(-1) * weights[f"{name}.freqs.{i}"]
            for i, value in enumerate(values.unbind(-1))
        ]

    def encode(name, values):
        return torch.cat([f(a) for a in angles(name, values) for f in (torch.sin, torch.cos)], -1)

    def project(name, x):
        return op.linear(x, weights[name + ".weight"], weights[name + ".bias"])

    def norm(name, x):
        return op.layer_norm(x, (320,), weights[name + ".weight"], weights[name + ".bias"])

    def mlp(name, x):
        return project(name + ".fc2", op.gelu(project(name + ".fc1", x)))

    yx = relative[..., 1:]
    mask = torch.zeros((1, 4, len(frames), len(frames)))
    mask.masked_fill_((torch.cdist(yx, yx) > MODEL["radius_px"]).unsqueeze(1), -1000)
    mask += torch.exp(-0.1 * torch.cdist(relative, relative).unsqueeze(1))

    def attention(name, query, context):
        def heads(key, x):
            return project(name + "." + key, x).view(1, -1, 4, 80).transpose(1, 2)

        phase = angles(name + ".rot_pos_enc", relative)
        cosine, sine = (
            torch.cat([fn(a) for a in phase], -1).unsqueeze(1).repeat_interleave(2, dim=-1)
            for fn in (torch.cos, torch.sin)
        )

        def rotate(x):
            a, b = x.unflatten(-1, (-1, 2)).unbind(-1)
            return x * cosine + torch.stack((-b, a), -1).flatten(-2) * sine

        out = op.scaled_dot_product_attention(
            rotate(heads("q_pro", query)),
            rotate(heads("k_pro", context)),
            heads("v_pro", context),
            attn_mask=mask,
        )
        return project(name + ".proj", out.transpose(1, 2).reshape(1, -1, 320))

    tokens = torch.cat(
        (
            encode("pos_embed", relative),
            encode("feat_embed", torch.from_numpy(features).unsqueeze(0)),
        ),
        -1,
    )
    x = y = norm("norm", project("proj", tokens))
    for i in range(6):
        key = f"encoder.{i}."
        x = norm(key + "norm1", x)
        x = x + attention(key + "attn", x, x)
        x = x + mlp(key + "mlp", norm(key + "norm2", x))
    for i in range(6):
        key = f"decoder.{i}."
        y = norm(key + "norm1", y)
        y = y + attention(key + "attn", y, norm(key + "norm2", x))
        y = y + mlp(key + "mlp", norm(key + "norm3", y))
    logits = torch.einsum("bnd,bmd->bnm", mlp("head_x", x), mlp("head_y", y))[0]
    if not torch.isfinite(logits).all():
        raise ValueError("Non-finite Trackastra association logits")
    logits[torch.cdist(points[..., 1:], points[..., 1:])[0] > MODEL["radius_px"]] = -torch.inf

    def reduce_parents(values, reduction):
        index = frames - frames.min()
        per_frame = torch.zeros((MODEL["window_frames"], len(index)))
        per_frame.scatter_reduce_(0, index[:, None].expand_as(values), values, reduce=reduction)
        return per_frame[index]

    maximum = reduce_parents(logits, "amax")
    numerator = torch.exp(logits - maximum)
    denominator = reduce_parents(numerator, "sum") + 1e-6 + torch.exp(-maximum)
    return (numerator / denominator).numpy()


def _features(image, mask, t, rows):
    # regionprops allocates by max label. Compact within each frame only,
    # then check every original uint32 ID and YX centroid against Loci.
    ids = np.unique(mask)
    ids = ids[ids != 0]
    dense = np.searchsorted(ids, mask).astype(np.int32) + 1
    dense[mask == 0] = 0
    coords, features = [], []
    objects = regionprops(dense, intensity_image=image, cache=False)
    for obj, row in zip(objects, rows, strict=True):
        if int(ids[obj.label - 1]) != row["label"] or list(obj.centroid) != row["centroid_index"]:
            raise ValueError("Trackastra token does not match the measured label and centroid")
        y0, x0, y1, x1 = obj.bbox
        border = min(y0, x0, mask.shape[0] - y1, mask.shape[1] - x1, 5)
        coords.append([t, *obj.centroid])
        features.append(
            [
                obj.equivalent_diameter_area,
                obj.intensity_mean,
                *obj.inertia_tensor.ravel(),
                1 - np.float32(border) / 5,
            ]
        )
    return np.array(coords, np.float32), np.array(features, np.float32)


def _scores(torch, weights, frames, check=None):
    coords, features = zip(*frames, strict=True)
    sums = [np.zeros((len(a), len(b)), np.float32) for a, b in pairwise(coords)]
    counts = [np.zeros_like(s) for s in sums]
    window = min(len(frames), MODEL["window_frames"])
    for start in range(len(frames) - window + 1):
        if check is not None:
            check()
        span = slice(start, start + window)
        points = np.concatenate(coords[span])
        scores = _window(torch, weights, points, np.concatenate(features[span]))
        if scores.shape != (len(points),) * 2 or not np.all((scores >= 0) & (scores <= 1)):
            raise ValueError("Invalid Trackastra association scores")
        # Upstream averages only windows which retain that particular edge.
        for t in range(start, start + window - 1):
            block = scores[np.ix_(points[:, 0] == t, points[:, 0] == t + 1)]
            keep = block >= MODEL["window_score_floor"]
            sums[t][keep] += block[keep]
            counts[t][keep] += 1
    for values, count in zip(sums, counts, strict=True):
        np.divide(values, count, out=values, where=count > 0)
    return sums


def _link(coords, scores):
    """Yield all eligible one-frame proposals, retaining losing alternatives."""
    for t, ((left, right), matrix) in enumerate(zip(pairwise(coords), scores, strict=True)):
        distances = cdist(left[:, 1:], right[:, 1:])
        eligible = []
        for i, row in enumerate(distances):
            nearest = [
                j for j in np.argsort(row) if row[j] <= MODEL["radius_px"] and matrix[i, j] > 0
            ]
            for j in nearest[: MODEL["max_neighbors"]]:
                weight = float(matrix[i, j])
                if weight >= MODEL["threshold"]:
                    eligible.append((i, int(j), weight))
        # With no gaps or divisions, competing edges share a frame pair.
        used_sources, used_targets = set(), set()
        for i, j, weight in sorted(eligible, key=lambda e: -e[2]):
            selected = i not in used_sources and j not in used_targets
            if selected:
                used_sources.add(i)
                used_targets.add(j)
            yield t, i, j, weight, selected


def predict(path, images, masks, rows, check=None):
    """Serialize CPU inference and delay importing Torch until identity checks pass."""
    with _LOCK:
        if check is not None:
            check()
        return _predict(path, images, masks, rows, check)


def _predict(path, images, masks, rows, check):
    raw = verified_archive(path)
    try:
        # The frozen worker includes NumPy itself without its dist-info.
        versions = {
            name: np.__version__
            if name == "numpy" and getattr(sys, "frozen", False)
            else metadata.version(name)
            for name in VERSIONS
        }
    except metadata.PackageNotFoundError as exc:
        raise ValueError("Install the optional locked Trackastra CPU environment first.") from exc
    if (
        versions != VERSIONS
        or np.__version__ != versions["numpy"]
        or scipy.__version__ != versions["scipy"]
        or skimage.__version__ != versions["scikit-image"]
        or platform.system() != "Darwin"
        or platform.machine() != "arm64"
        or platform.python_version() != "3.12.13"
    ):
        raise ValueError("Use the locked Apple silicon CPU environment in TRACKASTRA.md.")
    import torch

    if (
        torch.version.git_version != TORCH_COMMIT
        or torch.version.cuda is not None
        or str(torch.__version__) != VERSIONS["torch"]
    ):
        raise ValueError("Unexpected PyTorch build")
    torch.set_num_threads(1)
    if torch.get_num_interop_threads() != 1:
        torch.set_num_interop_threads(1)
    data = np.array(images, dtype=np.float32, copy=True)
    stride = 4 if min(data.shape[-2:]) > 256 else 1
    low, high = np.percentile(data[:, ::stride, ::stride], (1, 99.8)).astype(np.float32)
    if high <= low:
        raise ValueError("Insufficient contrast for Trackastra percentile normalization")
    data -= low
    data /= high - low + 1e-8
    frames = [
        _features(a, b, t, r) for t, (a, b, r) in enumerate(zip(data, masks, rows, strict=True))
    ]
    with torch.inference_mode(), torch.device("cpu"):
        weights = _weights(torch, raw)
        del raw
        scores = _scores(torch, weights, frames, check)
    proposals = list(_link([c for c, _ in frames], scores))
    return proposals, {
        **MODEL,
        "runtime": versions,
        "torch_git": TORCH_COMMIT,
        "device": "cpu",
        "threads": 1,
        "python": platform.python_version(),
        "platform": platform.platform(),
        "stride_yx": stride,
        "percentiles": [float(low), float(high)],
        "effective_window": min(len(frames), MODEL["window_frames"]),
        "implementation_sha256": code_sha256(__file__),
    }
