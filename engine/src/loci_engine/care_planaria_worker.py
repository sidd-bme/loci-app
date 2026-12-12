"""Fixed program for calling the verified Planaria SavedModel in isolated Python."""

from .care_planaria_spec import BLOCK_MULTIPLE, MAX_SIDE, MAX_VOXELS

CPU_PROGRAM = (
    f"BLOCK, MAX_SIDE, MAX_VOXELS = {BLOCK_MULTIPLE}, {MAX_SIDE}, {MAX_VOXELS}\n"
    + r"""
import math
import os
import sys
from pathlib import Path

site, working, expected_parent, *axes = sys.argv[1:]
zyx = tuple(map(int, axes))
if (len(zyx) != 3 or any(n < BLOCK or n > MAX_SIDE or n % BLOCK for n in zyx)
        or math.prod(zyx) > MAX_VOXELS):
    raise ValueError("Invalid bounded CARE worker dimensions.")
if os.getppid() != int(expected_parent):
    raise RuntimeError("CARE parent process ended.")

sys.path.append(site)
work = Path(working)

# Import the shim from the audited runtime without executing site startup hooks.
import _distutils_hack
_distutils_hack.add_shim()

def local_only(event, _args):
    if event in {"socket.connect", "socket.getaddrinfo", "socket.sendto", "urllib.Request"}:
        raise PermissionError("Network access is disabled for CARE inference.")

sys.addaudithook(local_only)

import numpy as np
import tensorflow as tf

if tf.__version__ != "2.16.2":
    raise RuntimeError("Unexpected CARE TensorFlow version.")

shape = (1, *zyx, 1)
if (work / "input.f32").stat().st_size != math.prod(zyx) * 4:
    raise ValueError("CARE worker input size disagrees with its native grid.")
signal = np.memmap(work / "input.f32", mode="r", dtype="<f4", shape=shape)
configuration = tf.compat.v1.ConfigProto(
    intra_op_parallelism_threads=2, inter_op_parallelism_threads=1, device_count={"GPU": 0},
)
with tf.Graph().as_default(), tf.compat.v1.Session(config=configuration) as session:
    graph = tf.compat.v1.saved_model.loader.load(session, ["serve"], str(work / "model"))
    signature = graph.signature_def["serving_default"]
    if (set(signature.inputs) != {"input"} or set(signature.outputs) != {"output"}
            or signature.inputs["input"].name != "input_1:0"
            or signature.outputs["output"].name != "concatenate_3/concat:0"):
        raise ValueError("Unexpected CARE model signature.")
    values = session.run("concatenate_3/concat:0", {"input_1:0": signal})

if os.getppid() != int(expected_parent):
    raise RuntimeError("CARE parent process ended.")
if values.shape != (1, *zyx, 2) or values.dtype != np.float32:
    raise ValueError("Unexpected CARE output grid or dtype.")
values.astype("<f4", copy=False).tofile(work / "output.f32")
"""
)
