"""Offline numerical reference for the Nimbus-Inference 0.0.5 single-field path.

Read named, pinned ZIP members and disassemble literal storage descriptions.
No unpickler, Torch model, publisher module or executable graph is involved.
"""

from __future__ import annotations

import hashlib
import io
import math
import pickletools
import zipfile

import cv2
import numpy as np
from scipy.special import expit
from skimage.measure import regionprops_table
from skimage.segmentation import find_boundaries

SIZE = 142_552_114
SHA256 = "0651a3852fbafc03be415a1ec80ef947cc1913a081cf0bc649301ade887a82a9"
_INDEX = "279be7326c6fb68cb7706819525f928b31073f84deeba1a92b88c22943fce693"
_PREFIX = "resUnet_baseline_hickey_tonic_dec_mskc_mskp_2_channel_halfres_512_bs32_cw_0.8/"


def named_parameters(data: bytes) -> dict[str, np.ndarray]:
    if type(data) is not bytes or len(data) != SIZE or hashlib.sha256(data).hexdigest() != SHA256:
        raise ValueError("Expected the pinned Nimbus V1.pt")
    params = {}
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        index = archive.read(_PREFIX + "data.pkl")
        if (
            hashlib.sha256(index).hexdigest() != _INDEX
            or archive.read(_PREFIX + "byteorder") != b"little"
            or len(archive.infolist()) != 158
        ):
            raise ValueError("Unexpected Nimbus storage index")
        ops = list(pickletools.genops(index))
        starts = [
            i
            for i, (op, arg, _) in enumerate(ops)
            if op.name == "BINUNICODE"
            and arg.endswith(
                (
                    ".weight",
                    ".bias",
                    ".running_mean",
                    ".running_var",
                    ".num_batches_tracked",
                )
            )
        ]
        starts.append(next(i for i, (op, _, _) in enumerate(ops) if op.name == "SETITEMS"))
        if len(starts) != 155:
            raise ValueError("Unexpected Nimbus parameter count")
        for number, start in enumerate(starts[:-1]):
            key = ops[start][1]
            group = ops[start + 1 : starts[number + 1]]
            ids = [s for op, s, _ in group if op.name == "BINUNICODE" and s.isdecimal()]
            count, offset, *layout = [i for op, i, _ in group if op.name.startswith("BININT")]
            shape, strides = layout[: len(layout) // 2], layout[len(layout) // 2 :]
            item = archive.getinfo(_PREFIX + "data/" + str(number))
            if (
                ids != [str(number)]
                or key in params
                or offset
                or count != math.prod(shape)
                or item.compress_type != zipfile.ZIP_STORED
            ):
                raise ValueError(f"Unexpected storage for {key}")
            block = archive.read(item)
            if key.endswith(".num_batches_tracked"):
                if shape or len(block) != 8:
                    raise ValueError("Invalid training counter")
                continue
            values = np.frombuffer(block, "<f4")
            # Recover logical indices from the recorded strides independently
            # of the engine's storage order. Singleton dimensions can tie.
            order = sorted(range(len(shape)), key=strides.__getitem__, reverse=True)
            physical = [shape[i] for i in order]
            if len(shape) not in (1, 4) or any(
                shape[d] > 1 and strides[d] != math.prod(physical[j + 1 :])
                for j, d in enumerate(order)
            ):
                raise ValueError(f"Unexpected layout for {key}")
            params[key] = values.reshape(physical).transpose(np.argsort(order))
    if len(params) != 136:
        raise ValueError("Missing Nimbus inference parameters")
    return params


def prepare(raw, labels, q=0.999):
    """Publisher utils.py operations on the complete deposited field."""
    marker = raw.astype(np.float32)
    factor = float(np.quantile(marker[marker > 0].astype(np.float64), q))
    marker /= factor
    inner = find_boundaries(labels.astype(np.uint32), mode="inner")
    foreground = ((labels > 0) & ~inner).astype(np.float32)
    size = (marker.shape[1] // 2, marker.shape[0] // 2)
    return np.stack(
        [
            cv2.resize(marker.clip(0, 1), size, interpolation=cv2.INTER_LINEAR),
            cv2.resize(foreground, size, interpolation=cv2.INTER_NEAREST),
        ],
        axis=-1,
    ), factor


def _forward(image, parameters):
    """Independent HWC matrix products for the five-level residual U-Net."""
    p = parameters.copy()

    def conv(x, name):
        w = p.pop(name + ".weight")
        bias = p.pop(name + ".bias")
        if w.shape[2:] == (1, 1):
            return x @ w[:, :, 0, 0].T + bias
        h, width, _ = x.shape
        padded = np.pad(x, ((1, 1), (1, 1), (0, 0)), mode="reflect")
        y = np.broadcast_to(bias, (h, width, bias.size)).copy()
        for iy, ix in np.ndindex(3, 3):
            y += padded[iy : iy + h, ix : ix + width] @ w[:, :, iy, ix].T
        return y

    def residual(x, prefix):
        skip = conv(x, prefix + ".conv2d_0")
        y = skip
        for i in (1, 2):
            y = conv(y, f"{prefix}.conv2d_{i}")
            bn = f"{prefix}.bn_{i}."
            y -= p.pop(bn + "running_mean")
            y /= np.sqrt(p.pop(bn + "running_var") + 1e-5)
            y *= p.pop(bn + "weight")
            y += p.pop(bn + "bias")
            np.maximum(y, 0, out=y)
        return skip + y

    def expand(x, prefix):
        kernel = p.pop(prefix + ".upconv.weight")
        bias = p.pop(prefix + ".upconv.bias")
        up = np.empty((x.shape[0] * 2, x.shape[1] * 2, bias.size), dtype=np.float32)
        for iy, ix in np.ndindex(2, 2):
            up[iy::2, ix::2] = x @ kernel[:, :, iy, ix] + bias
        return np.maximum(0, up)

    x = image
    skips = []
    for i in (0, 2, 4, 6):
        x = residual(x, f"contracting_layers.{i}")
        skips.append(x)
        h, w, c = x.shape
        x = x.reshape(h // 2, 2, w // 2, 2, c).max(axis=(1, 3))
    x = residual(x, "bottle_neck")
    for i in (0, 3, 6, 9):
        x = expand(x, f"expanding_layers.{i}")
        x = np.concatenate((skips.pop(), x), axis=2)
        x = residual(x, f"expanding_layers.{i + 2}")
    result = expit(conv(x, "final_conv")[:, :, 0])
    if p:
        raise ValueError("Unused V1 parameters")
    return result


def reference(prepared, labels, params):
    """Compare the late-bound loop variable in v0.0.5 to four distinct rotations."""
    rotations = [np.rot90(_forward(np.rot90(prepared, k), params), -k) for k in range(4)]
    flips = [np.flip(_forward(np.flip(prepared, axis), params), axis) for axis in (0, 1)]

    def score(views):
        y = np.mean(np.stack(views), axis=0)
        field = cv2.resize(y, labels.shape[::-1], interpolation=cv2.INTER_NEAREST)
        table = regionprops_table(
            label_image=labels.astype(np.int32),
            intensity_image=field,
            properties=["label", "centroid", "intensity_mean"],
        )
        return field, table["label"].astype(np.uint32), table["intensity_mean"]

    return score([rotations[3]] * 4 + flips), score(rotations + flips)
