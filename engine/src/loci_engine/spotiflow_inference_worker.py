"""Fixed program for the verified external CPython, also available in frozen workers."""

CPU_PROGRAM = r"""
import hashlib
import json
import logging
import os
import sys
from importlib.metadata import version
from pathlib import Path

site, scratch, parent_pid, expected_json = sys.argv[1:]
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

# The verified supervisor supplies the selected identity out of band. Recheck
# the scratch manifest and materialized bytes before any model deserialization.
spec = json.loads((work / "input.json").read_text())
expected = json.loads(expected_json)
if spec["model"] != expected or os.environ.get("TORCH_FORCE_WEIGHTS_ONLY_LOAD") != "1":
    raise ValueError("Unexpected Spotiflow model identity or load policy")
folder = work / "model"
members = expected["model_files_sha256"]
if folder.is_symlink() or set(p.name for p in folder.iterdir()) != set(members):
    raise ValueError("Unexpected Spotiflow model directory")
for name, digest in members.items():
    path = folder / name
    if path.is_symlink() or not path.is_file() or path.stat().st_size > 48_000_000:
        raise ValueError("Unexpected Spotiflow model file")
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != digest:
            raise ValueError("Unexpected Spotiflow model file digest")
if version("spotiflow") != "0.6.5":
    raise ValueError("Unexpected Spotiflow runtime version")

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

plane = np.memmap(work / "plane.raw", mode="r", dtype=spec["dtype"], shape=tuple(spec["shape"]))
# Pinned 0.6.5 loads best.pt via torch.load(..., weights_only=True).
model = Spotiflow.from_folder(str(folder), which="best", map_location="cpu")
threshold = expected["prob_thresh"]
if model._prob_thresh != [threshold] or not model.config.compute_flow:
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
if not np.isfinite(rows).all() or np.any((prob < threshold) | (prob > 1)):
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
