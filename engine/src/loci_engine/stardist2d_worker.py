"""Fixed, source-reviewed program passed to the separately verified CPython.

Keeping the worker text in the engine module also makes it available in the
frozen application without asking an external Python to import the Loci package.
"""

CPU_PROGRAM = r"""
import json
import sys
from pathlib import Path

site, work = sys.argv[1:]
sys.path.append(site)
work = Path(work)

# Python 3.12 removed distutils. Activate just the verified setuptools shim
# required by TensorFlow 2.16, without executing any site initialization files.
import _distutils_hack
_distutils_hack.add_shim()

def local_only(event, args):
    if event in {"socket.connect", "socket.getaddrinfo", "urllib.Request"}:
        raise PermissionError("Network operations are disabled in StarDist 2D inference.")
sys.addaudithook(local_only)

import numpy as np
import tensorflow as tf
from csbdeep.utils import normalize
from stardist.models import StarDist2D

tf.config.set_visible_devices([], "GPU")
tf.config.threading.set_intra_op_parallelism_threads(1)
tf.config.threading.set_inter_op_parallelism_threads(1)
tf.config.experimental.enable_op_determinism()
tf.keras.utils.set_random_seed(0)

params = json.loads((work / "input.json").read_text())
source = np.memmap(
    work / "plane.raw", mode="r", dtype=params["dtype"], shape=tuple(params["shape"])
)
lo, hi = np.percentile(source.astype(np.float64, copy=False), [1, 99.8])
denom = np.float32(hi - lo)
if not np.isfinite(denom) or denom <= 0:
    raise ValueError("Invalid normalization window")
scaled = normalize(source, 1, 99.8, axis=(0, 1), clip=False)
if not np.isfinite(scaled).all():
    raise ValueError("Non-finite normalized StarDist 2D input")
model = StarDist2D(None, name="stardist_2d_versatile_fluo", basedir=str(work))
tiles = params["tiles"]
n_tiles = None if tiles == [1, 1] else tuple(tiles)
labels, _ = model.predict_instances(
    scaled,
    n_tiles=n_tiles,
    prob_thresh=float(params["prob_thresh"]),
    nms_thresh=float(params["nms_thresh"]),
    verbose=False,
)
if (
    labels.shape != source.shape
    or labels.dtype.kind not in "ui"
    or labels.min() < 0
    or labels.max() > np.iinfo(np.uint32).max
):
    raise ValueError("Unexpected StarDist 2D output grid")
labels.astype("<u4", copy=False).tofile(work / "labels.raw")
(work / "normalization.json").write_text(json.dumps([float(lo), float(hi)], allow_nan=False))
"""
