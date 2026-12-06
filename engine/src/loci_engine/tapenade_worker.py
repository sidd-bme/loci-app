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
        raise PermissionError("Network operations are disabled in Tapenade inference.")
sys.addaudithook(local_only)

import numpy as np
import tensorflow as tf
from stardist.models import StarDist3D

tf.config.set_visible_devices([], "GPU")
tf.config.threading.set_intra_op_parallelism_threads(1)
tf.config.threading.set_inter_op_parallelism_threads(1)
tf.config.experimental.enable_op_determinism()
tf.keras.utils.set_random_seed(0)
params = json.loads((work / "input.json").read_text())
source = np.memmap(
    work / "volume.raw", mode="r", dtype=params["dtype"], shape=tuple(params["shape"])
)
lo, hi = np.percentile(source.astype(np.float64, copy=False), [1, 99.8])
denom = np.float32(hi - lo)
if not np.isfinite(denom) or denom <= 0:
    raise ValueError("Invalid normalization window")
scaled = np.array(source, dtype=np.float32, copy=True)
np.subtract(scaled, np.float32(lo), out=scaled)
np.divide(scaled, denom, out=scaled)
np.clip(scaled, 0, 1, out=scaled)
model = StarDist3D(None, name="tapenade_stardist", basedir=str(work))
labels, _ = model.predict_instances(scaled, n_tiles=tuple(params["tiles"]),
    prob_thresh=0.465262536359377, nms_thresh=0.30000000000000004, verbose=False)
if (labels.shape != source.shape or labels.dtype.kind not in "ui"
        or labels.min() < 0 or labels.max() > np.iinfo(np.uint32).max):
    raise ValueError("Unexpected StarDist output grid")
labels.astype("<u4", copy=False).tofile(work / "labels.raw")
(work / "normalization.json").write_text(json.dumps([float(lo), float(hi)], allow_nan=False))
"""
