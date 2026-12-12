"""Time verified OME-Zarr volume construction with and without Z-chunk reuse.

From the repository root, run
PYTHONPATH=engine/src engine/.venv/bin/python scripts/performance/volume_bricks.py

Each timed call includes the volume read transaction, display defaults, digest
and base64 encoding. Store creation, opening and independent pixel validation
are outside the timer. The store stays open and filesystem caches may be warm.
"""

import argparse
import base64
import hashlib
import json
import platform
import statistics
import time
from contextlib import closing, nullcontext
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import numpy as np
import zarr
from loci_engine import ome_zarr, viewer_volume, zarr_adapter
from loci_engine.viewer_volume import build_volume_payload
from loci_engine.zarr_adapter import ZarrAdapter
from numcodecs import Zlib

SHAPE_ZYX = (256, 320, 320)
CHUNKS_ZYX = (8, 80, 80)
GRID_XYZ = (160, 160, 128)
BUDGET = 32 * 1024**2


def make_store(path: Path) -> np.ndarray:
    # Axis-dependent ramps and deterministic low-bit noise expose swaps and stale slices.
    z, y, x = (np.arange(n, dtype=np.uint16) for n in SHAPE_ZYX)
    values = np.random.default_rng(123).integers(0, 8, SHAPE_ZYX, dtype=np.uint16)
    values += z[:, None, None] * 193
    values += y[None, :, None] * 31
    values += x[None, None, :] * 7
    group = zarr.open_group(str(path), mode="w", zarr_format=2)
    group.create_array("0", data=values, chunks=CHUNKS_ZYX, compressor=Zlib(level=1))
    group.attrs["multiscales"] = [
        {
            "version": "0.4",
            "axes": [{"name": a, "type": "space", "unit": "micrometer"} for a in "zyx"],
            "datasets": [
                {
                    "path": "0",
                    "coordinateTransformations": [{"type": "scale", "scale": [2, 0.5, 0.5]}],
                }
            ],
        }
    ]
    return values


def measure(session: ZarrAdapter, values: np.ndarray, reuse: bool) -> dict:
    decodes = 0
    decode = session.store._decode_chunk

    def counted_decode(spec, coordinate):
        nonlocal decodes
        decodes += 1
        return decode(spec, coordinate)

    # Only the control substitutes the ordinary, independently verified plane reader.
    reader = (
        nullcontext()
        if reuse
        else patch.object(session, "volume_region_reader", session.region_reader)
    )
    with reader, patch.object(session.store, "_decode_chunk", counted_decode):
        start = time.perf_counter_ns()
        block = build_volume_payload(
            session,
            source_id="1" * 32,
            channel_indices=[0],
            target_long_axis=max(GRID_XYZ),
            max_decoded_bytes=BUDGET,
        )["context"]
        elapsed_ms = (time.perf_counter_ns() - start) / 1e6

    sampling = block["sampling"]
    estimate = sampling["estimated_aggregate_bytes"]
    if not 0 < estimate <= BUDGET or sampling["aggregate_budget_bytes"] != BUDGET:
        raise ValueError("Unexpected display memory estimate or budget")
    if tuple(block["dimensions_xyz"]) != GRID_XYZ or block["level"] != 0:
        raise ValueError("Unexpected volume grid")
    x, y, z = sampling["source_indices_xyz"]
    for axis, n, count in zip((z, y, x), SHAPE_ZYX, reversed(GRID_XYZ), strict=True):
        expected = [round(i * (n - 1) / (count - 1)) for i in range(count)]
        if axis != expected:
            raise ValueError("Unexpected nearest whole-extent source indices")
    pixels = values[np.ix_(z, y, x)].astype("<u2", copy=False).tobytes()
    if base64.b64decode(block["data_base64"], validate=True) != pixels:
        raise ValueError("Returned voxels differ from the fixture")
    if hashlib.sha256(pixels).hexdigest() != block["data_sha256"]:
        raise ValueError("Returned voxel digest differs from the fixture")
    return {
        "elapsed_ms": round(elapsed_ms, 3),
        "chunk_decodes": decodes,
        "plane_reads": sampling["source_read_count"],
        "estimated_aggregate_bytes": estimate,
        "grid_sha256": block["data_sha256"],
    }


def run(samples: int) -> dict:
    results = {"uncached": {}, "reuse": {}}
    sources = {
        module.__name__: hashlib.sha256(Path(module.__file__).read_bytes()).hexdigest()
        for module in (ome_zarr, viewer_volume, zarr_adapter)
    }
    with TemporaryDirectory(prefix="loci-bricks-") as directory:
        path = Path(directory) / "fixture.ome.zarr"
        values = make_store(path)
        with closing(ZarrAdapter(str(path))) as session:
            for pair in range(samples + 1):
                for mode in reversed(results) if pair % 2 else results:
                    result = measure(session, values, mode == "reuse")
                    elapsed = result.pop("elapsed_ms")
                    if pair == 0:
                        results[mode].update(result, samples_ms=[])
                    elif any(results[mode][k] != v for k, v in result.items()):
                        raise ValueError(f"Inconsistent counts or bytes for {mode}")
                    else:
                        results[mode]["samples_ms"].append(elapsed)
            receipt = session.opening_receipt
    for mode in results.values():
        mode["median_ms"] = statistics.median(mode["samples_ms"])
    return {
        "platform": platform.platform(),
        "python": platform.python_version(),
        "numpy": np.__version__,
        "zarr": zarr.__version__,
        "script_sha256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        "engine_sources_sha256": sources,
        "source_manifest_sha256": receipt.content_manifest_sha256,
        "store_bytes": receipt.source_size_bytes,
        "uint16_bytes": values.nbytes,
        "shape_zyx": SHAPE_ZYX,
        "chunks_zyx": CHUNKS_ZYX,
        "codec": "zlib-1",
        "grid_xyz": GRID_XYZ,
        "aggregate_budget_bytes": BUDGET,
        "warmup_pairs": 1,
        "first_timed_pair": ["reuse", "uncached"],
        "alternating_pairs": samples,
        **results,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--samples", type=int, default=5)
    args = parser.parse_args()
    if args.samples < 1:
        parser.error("--samples must be positive")
    print(json.dumps(run(args.samples), indent=2))
