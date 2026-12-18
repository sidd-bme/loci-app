"""Fixed program for the verified external CPython, also available in frozen workers."""

CPU_PROGRAM = r"""
import json
import logging
import os
import sys
from pathlib import Path

site, scratch, parent_pid = sys.argv[1:]
work = Path(scratch)
sys.path.append(site)
if os.name != "nt":
    import resource

    resource.setrlimit(resource.RLIMIT_CPU, (240, 250))
    resource.setrlimit(resource.RLIMIT_FSIZE, (64 << 20, 64 << 20))

def local_only(event, args):
    if event in {"socket.connect", "socket.getaddrinfo", "urllib.Request"}:
        raise PermissionError("Spotiflow inference is offline.")
sys.addaudithook(local_only)

import numpy as np
import pandas as pd
import torch
from spotiflow.model import Spotiflow

torch.set_num_threads(1)
torch.set_num_interop_threads(1)

class RequireInterpolation(logging.Handler):
    def emit(self, record):
        if record.getMessage().startswith("Spline interpolation failed"):
            raise ValueError("Spotiflow could not measure interpolated source intensities.")
logging.getLogger("spotiflow.model.spotiflow").addHandler(RequireInterpolation())

spec = json.loads((work / "input.json").read_text())
plane = np.memmap(work / "plane.raw", mode="r", dtype=spec["dtype"], shape=tuple(spec["shape"]))
model = Spotiflow.from_folder(str(work / "fluo_live"), which="best", map_location="cpu")
if model._prob_thresh != [0.5] or not model.config.compute_flow:
    raise ValueError("Unexpected released model settings")
if os.getppid() != int(parent_pid):
    raise InterruptedError("Spotiflow supervisor exited")
with torch.inference_mode():
    points, det = model.predict(plane, device="cpu", n_tiles=(4, 4), min_distance=1,
        normalizer="auto", subpix=None, exclude_border=False, scale=None, peak_mode="fast",
        fit_params=False, verbose=False)
n = len(points)
prob = np.asarray(det.prob)
intens = np.asarray(det.intens)
if (n > spec["max_points"] or points.shape != (n, 2) or prob.shape != (n,)
        or intens.shape != (n, 1) or not np.isfinite(det.heatmap).all()
        or not np.isfinite(det.flow).all()):
    raise ValueError("Unexpected Spotiflow result")
rows = np.column_stack((points, intens[:, 0], prob)).astype("<f8", copy=False)
if not np.isfinite(rows).all() or np.any((prob < 0.5) | (prob > 1)):
    raise ValueError("Invalid Spotiflow point values")
if os.getppid() != int(parent_pid):
    raise InterruptedError("Spotiflow supervisor exited")
rows.tofile(work / "points.raw")
# Keep the original column dtypes for rounding and pandas serialization.
# This is the four-column table written by spotiflow.cli.predict 0.6.5.
df = pd.DataFrame(np.round(points, 4), columns=["y", "x"])
df["intensity"] = np.round(intens, 2)
df["probability"] = np.round(prob, 3)
# The saved table and its digest use LF on both platforms. Without an
# explicit terminator pandas uses CRLF on Windows, including in the header.
df.to_csv(work / "points.csv", index=False, lineterminator="\n")
"""
