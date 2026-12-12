"""Verify a synthetic 1 GiB XY pyramid on macOS or Linux with a temporary local store.

Run with PYTHONPATH=engine/src from the repository root. Write all chunks,
verify both overviews and a translated full-resolution focus independently,
then remove the store. Peak RSS includes fixture creation and array validation.
"""

import base64
import hashlib
import json
import platform
import resource
import sys
import time
import zlib
from contextlib import closing
from itertools import product
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import numpy as np
from loci_engine import ome_zarr, viewer_volume, zarr_adapter

LEVELS = [1, 4, 8]
CHUNK = [8, 128, 128]
FOCUS = [486, 581, 371, 450, 211, 274]
BUDGET = 32 * 1024**2
LIMIT = 100_000_000


def sha(data):
    return hashlib.sha256(data).hexdigest()


def rss_bytes():
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return peak if sys.platform == "darwin" else peak * 1024


def fixture(root):
    """All 4,416 chunks exist. Write one 256 KiB slab tile at a time."""
    stored = allocated = 0

    def write(path, data):
        nonlocal stored, allocated
        if isinstance(data, dict):
            data = json.dumps(data, sort_keys=True).encode()
        assert stored + len(data) < LIMIT
        path.write_bytes(data)
        stored += len(data)
        allocated += path.stat().st_blocks * 512
        assert allocated < LIMIT and rss_bytes() < 256_000_000

    root.mkdir()
    write(root / ".zgroup", {"zarr_format": 2})
    datasets = []
    dz, dy, dx = np.ogrid[:8, :128, :128]
    for level, factor in enumerate(LEVELS):
        width = 1024 // factor
        path = root / str(level)
        path.mkdir()
        x0, y0 = (1, 2) if level else (0, 0)
        datasets.append(
            {
                "path": str(level),
                "coordinateTransformations": [
                    {"type": "scale", "scale": [2, factor / 2, factor / 4]},
                    {"type": "translation", "translation": [0, y0 / 2, x0 / 4]},
                ],
            }
        )
        write(
            path / ".zarray",
            {
                "zarr_format": 2,
                "shape": [512, width, width],
                "chunks": CHUNK,
                "dtype": "<u2",
                "order": "C",
                "filters": None,
                "fill_value": 0,
                "compressor": {"id": "zlib", "level": 1},
            },
        )
        local = (101 * dz + (7 * dy + dx) * factor + 7 * y0 + x0).astype("<u2")
        for z, y, x in product(range(64), range(width // 128), range(width // 128)):
            base = 808 * z + 128 * factor * (7 * y + x)
            encoded = zlib.compress((local + base).astype("<u2", copy=False), level=1)
            write(path / f"{z}.{y}.{x}", encoded)
    axes = [{"name": name, "type": "space", "unit": "micrometer"} for name in "zyx"]
    write(
        root / ".zattrs",
        {"multiscales": [{"version": "0.4", "axes": axes, "datasets": datasets}]},
    )
    return stored, allocated


def verify(block, level, target, required):
    # Reconstruct the grids independently from integer endpoints, without engine sampling helpers.
    factor = LEVELS[level]
    width = 1024 // factor
    extent = FOCUS if not level else [0, width - 1, 0, width - 1, 0, 511]
    shape = [target, target, target // 2] if level else [96, 80, 64]
    source = []
    for start, end, count in zip(extent[::2], extent[1::2], shape, strict=True):
        # All denominators are odd, so no halfway ties occur.
        source.append(
            [
                start + (i * (end - start) + (count - 1) // 2) // (count - 1)
                for i in range(count)
            ]
        )
    chunks = [
        {n // size for n in axis} for axis, size in zip(source[::-1], CHUNK, strict=True)
    ]
    required.update((str(level), xyz) for xyz in product(*chunks))
    native = source
    if level:
        native = [
            [factor * x + 1 for x in source[0]],
            [factor * y + 2 for y in source[1]],
            source[2],
        ]
    sampling = block["sampling"]
    assert block["level"] == level and block["dimensions_xyz"] == shape
    assert block["source_extent_xyzxyz"] == extent and block["scalar_type"] == "uint16"
    assert (
        sampling["source_indices_xyz"] == source
        and sampling["level_zero_indices_xyz"] == native
    )
    assert sampling["estimated_aggregate_bytes"] <= sampling["aggregate_budget_bytes"]
    assert block["unit"] == "um"
    spacing = [0.25, 0.5, 2]
    assert block["origin_xyz"] == [
        axis[0] * step for axis, step in zip(native, spacing, strict=True)
    ]
    expected_spacing = [
        (axis[-1] - axis[0]) * step / (len(axis) - 1)
        for axis, step in zip(native, spacing, strict=True)
    ]
    np.testing.assert_allclose(block["spacing_xyz"], expected_spacing, rtol=1e-12, atol=0)
    # Compute expected native values plane by plane from absolute coordinates.
    x, y, z = native
    expected_xy = np.add.outer(np.multiply(y, 7), x)
    expected = hashlib.sha256()
    for index in z:
        expected.update((expected_xy + 101 * index).astype("<u2"))
    actual = base64.b64decode(block["data_base64"], validate=True)
    assert expected.hexdigest() == sha(actual) == block["data_sha256"]
    assert len(actual) == block["byte_length"] == 2 * np.prod(shape)
    return {
        "level": level,
        "grid_xyz": shape,
        "native_corner_xyz": [a[0] for a in native],
        "native_last_xyz": [a[-1] for a in native],
        "spacing_um_xyz": block["spacing_xyz"],
        "grid_sha256": sha(actual),
        "bytes": len(actual),
        **{
            key: sampling[key]
            for key in (
                "source_read_count",
                "estimated_aggregate_bytes",
                "aggregate_budget_bytes",
                "peak_source_read_bytes",
            )
        },
    }


def request(session, target, level, focus=False):
    seen = []
    decode = session.store._decode_chunk

    def count(spec, coordinate):
        seen.append((spec.relative_path, coordinate))
        return decode(spec, coordinate)

    with patch.object(session.store, "_decode_chunk", count):
        start = time.perf_counter()
        reply = viewer_volume.build_volume_payload(
            session,
            source_id="1" * 32,
            target_long_axis=target,
            max_decoded_bytes=BUDGET,
            focus_region_xyzxyz=FOCUS if focus else None,
        )
        milliseconds = round(1000 * (time.perf_counter() - start), 3)
    required = set()
    blocks = {"context": verify(reply["context"], level, target, required)}
    if focus:
        blocks["focus"] = verify(reply["focus"], 0, target, required)
    else:
        assert reply["focus"] is None
    assert sum(block["aggregate_budget_bytes"] for block in blocks.values()) == BUDGET
    assert required == set(seen) and len(seen) == len(required)
    return {
        "target": target,
        "elapsed_ms": milliseconds,
        "decodes_by_level": [sum(entry[0] == str(i) for entry in seen) for i in range(3)],
        "exact_unique_chunks_verified": True,
        **blocks,
    }


def main():
    if not __debug__:
        raise RuntimeError(
            "Run this benchmark without Python optimization to preserve checks."
        )
    hashes = {}
    for module in (ome_zarr, viewer_volume, zarr_adapter):
        path = Path(module.__file__)
        source = path.read_bytes()
        hashes[path.name] = sha(source)
    with TemporaryDirectory(prefix="loci-pyramid-") as temp:
        path = Path(temp) / "bounded.ome.zarr"
        stored, allocated = fixture(path)
        start = time.perf_counter()
        with closing(zarr_adapter.ZarrAdapter(str(path))) as session:
            opened = round(1000 * (time.perf_counter() - start), 3)
            receipt = session.opening_receipt
            assert receipt.source_size_bytes == stored
            requests = [
                request(session, 128, 2),
                request(session, 160, 1),
                request(session, 128, 2, True),
            ]
            # The focus request splits its budget across both blocks. Only that field changes.
            assert requests[0]["context"]["aggregate_budget_bytes"] == BUDGET
            assert requests[2]["focus"]["aggregate_budget_bytes"] == BUDGET // 2
            assert requests[2]["context"] == {
                **requests[0]["context"],
                "aggregate_budget_bytes": BUDGET // 2,
            }
    assert not Path(temp).exists()
    peak = rss_bytes()
    assert peak < 256_000_000
    print(
        json.dumps(
            {
                "workload": "complete synthetic XY pyramid, one warm run per request",
                "module_sha256": hashes,
                "script_sha256": sha(Path(__file__).read_bytes()),
                "python": platform.python_version(),
                "numpy": np.__version__,
                "platform": platform.platform(),
                "dtype": "<u2",
                "formula": "101*z + 7*y + x at native coordinates",
                "shapes_zyx": [[512, 1024 // n, 1024 // n] for n in LEVELS],
                "chunks_zyx": CHUNK,
                "codec": "zlib-1",
                "native_bytes": 512 * 1024**2 * 2,
                "stored_bytes": stored,
                "allocated_file_bytes": allocated,
                "manifest_sha256": receipt.content_manifest_sha256,
                "strict_open_ms": opened,
                "peak_rss_bytes": peak,
                "temporary_store_removed": True,
                "request_budget_bytes": BUDGET,
                "requests": requests,
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
