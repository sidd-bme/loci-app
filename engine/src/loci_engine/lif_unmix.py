"""Two reference spectra measured on one native Leica detector grid."""

from __future__ import annotations

import base64
import hashlib
import io
import os
import re
from contextlib import ExitStack
from pathlib import Path

import numpy as np
import tifffile
from PIL import Image

from .json_export import _validated_destination, comparison_zip, publish_bytes
from .lif_spectrum import read_emission
from .models import ENGINE_VERSION
from .research_project import canonical_json
from .vendor_conversion import _identity, _regular_file, _stable_sha256

MAX_PIXELS = 4 * 1024**2
MAX_CONDITION = 10.0
_ROLES = ("A", "B", "background")


class Unresolved(ValueError):
    """A valid acquisition or selection that cannot support this fit."""


def _bounds(areas, width, height):
    if not isinstance(areas, dict) or set(areas) != {*_ROLES, "sample"}:
        raise ValueError("Expected two references, a background and a sample area.")
    boxes = {}
    for name, area in areas.items():
        if not isinstance(area, list) or len(area) != 4 or any(type(v) is not int for v in area):
            raise ValueError("Choose an integer pixel rectangle.")
        x, y, w, h = area
        if not (0 <= x < x + w <= width and 0 <= y < y + h <= height):
            raise ValueError("Choose an area inside the scan.")
        boxes[name] = (slice(y, y + h), slice(x, x + w))
    for i, name in enumerate(_ROLES):
        for other in _ROLES[:i]:
            if all(
                max(a.start, b.start) < min(a.stop, b.stop)
                for a, b in zip(boxes[name], boxes[other], strict=True)
            ):
                raise Unresolved("Keep both references and the background separate.")
    return boxes


def _reference_basis(raw):
    net = raw[:2] - raw[2]
    peak = net.max(axis=1)
    if np.any(peak <= 0) or np.any(-net.min(axis=1) >= peak):
        raise Unresolved("Choose references with clear signal above the background.")
    # Solve on unit vectors for scale-independent conditioning. Convert each
    # coefficient back to the predicted height of that reference's peak band.
    basis = net / np.linalg.norm(net, axis=1, keepdims=True)
    corr = float(basis[0] @ basis[1])
    # Singular values are sqrt(1 ± corr). This is an engineering guard, not a
    # test for the presence of a fluorophore or an estimate of measurement error.
    if abs(corr) >= 1 or (1 + abs(corr)) > MAX_CONDITION**2 * (1 - abs(corr)):
        raise Unresolved("The two shapes are too similar. Choose more distinct references.")
    condition = float(np.sqrt((1 + abs(corr)) / (1 - abs(corr))))
    return basis, corr, condition


def _project(block, basis, corr):
    """Exact two-column nonnegative least squares over native detector bands."""
    u, v = np.einsum("ij,jk->ik", basis, block)
    a, b = (u - corr * v) / (1 - corr * corr), (v - corr * u) / (1 - corr * corr)
    # Outside the positive cone, compare projections onto the two rays
    # and the origin. Clamping the unconstrained solution would be biased.
    interior = (a >= 0) & (b >= 0)
    a = np.where(interior, a, np.where(u >= v, u.clip(min=0), 0))
    b = np.where(interior, b, np.where(u < v, v.clip(min=0), 0))
    error = block - basis[0, :, None] * a - basis[1, :, None] * b
    return a, b, error


def fit(pixels, areas):
    bands, height, width = pixels.shape
    if bands < 3:
        raise Unresolved("Choose a scan with at least three bands to assess the fit.")
    if width * height > MAX_PIXELS:
        raise Unresolved("Unmixing supports up to 4,194,304 pixels per plane.")
    boxes = _bounds(areas, width, height)
    valid = pixels.max(axis=0) < np.iinfo(pixels.dtype).max
    for role in _ROLES:
        if not valid[boxes[role]].all():
            raise Unresolved(f"Choose a new {role} area. Some pixels reached the digital ceiling.")
    raw = np.array([pixels[(slice(None), *boxes[r])].mean(axis=(1, 2)) for r in _ROLES])
    basis, corr, condition = _reference_basis(raw)
    peaks = basis.max(axis=1)
    planes = np.zeros((3, height * width), dtype="<f4")
    flat = pixels.reshape(bands, -1)
    sample = np.zeros_like(valid)
    sample[boxes["sample"]] = True
    sample &= valid
    count = int(sample.sum())
    if not count:
        raise Unresolved("All sample pixels reached the digital ceiling. Choose a different area.")
    observed = np.zeros(bands)
    residual = np.zeros(bands)
    residual_sq = np.zeros(bands)
    peak_totals = np.zeros(2)
    # Keep all working matrices below 8 MiB each, even on a 64-band scan.
    for start in range(0, flat.shape[1], 16384):
        part = slice(start, start + 16384)
        block = flat[:, part].astype(np.float64) - raw[2, :, None]
        a, b, error = _project(block, basis, corr)
        planes[0, part] = a * peaks[0]
        planes[1, part] = b * peaks[1]
        planes[2, part] = np.sqrt(np.mean(error**2, axis=0))
        chosen = sample.ravel()[part]
        if chosen.any():
            observed += np.sum(block, axis=1, where=chosen)
            residual += np.sum(error, axis=1, where=chosen)
            residual_sq += np.sum(error**2, axis=1, where=chosen)
            peak_totals += peaks * [a[chosen].sum(), b[chosen].sum()]
    planes[:, ~valid.ravel()] = 0
    report = {
        "areas": areas,
        "condition": condition,
        "omitted": int(valid.size - valid.sum()),
        "sample_pixels": count,
        "mean_peaks": (peak_totals / count).tolist(),
        "rms": float(np.sqrt(residual_sq.mean() / count)),
        "observed": (observed / count).tolist(),
        "fitted": ((observed - residual) / count).tolist(),
        "band_rms": np.sqrt(residual_sq / count).tolist(),
        "peak_max": float(planes[:2].max()),
        "rms_max": float(planes[2].max()),
    }
    return report, raw, planes.reshape(3, height, width), valid


def _maps(planes, valid):
    # Nearest-neighbour sampling preserves the omitted mask. Preview colours
    # and display scales never participate in any measurement.
    height, width = valid.shape
    scale = min(1.0, 512 / max(width, height))
    size = (max(1, round(width * scale)), max(1, round(height * scale)))

    def resized(a):
        return np.asarray(Image.fromarray(a).resize(size, Image.Resampling.NEAREST))

    def scaled(a, maximum):
        return resized(a).astype(np.float64) / maximum if maximum else np.zeros(size[::-1])

    peak_max = float(planes[:2].max())
    a, b = (scaled(v, peak_max) for v in planes[:2])
    rms = scaled(planes[2], float(planes[2].max()))
    omitted = ~resized(valid)

    def uri(rgb):
        out = np.rint(255 * rgb.clip(0, 1)).astype(np.uint8)
        out[omitted] = [255, 48, 64]
        buf = io.BytesIO()
        Image.fromarray(out).save(buf, format="PNG")
        return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")

    return {
        "mix": uri(a[:, :, None] * [0.16, 0.88, 1.0] + b[:, :, None] * [1.0, 0.67, 0.12]),
        **{
            key: uri(np.stack([plane] * 3, axis=-1))
            for key, plane in (("A", a), ("B", b), ("error", rms))
        },
    }


def _sha(data):
    return hashlib.sha256(data).hexdigest()


def _archive(meta, key, raw, planes, valid):
    files = {}
    for name, data in zip(
        ("A_peak", "B_peak", "rms", "valid"), (*planes, valid.astype("u1")), strict=True
    ):
        stream = io.BytesIO()
        tifffile.imwrite(stream, data, photometric="minisblack", metadata={"axes": "YX"})
        files[f"{name}.tif"] = stream.getvalue()
    r = meta["sample_summary"]
    rows = ["start_nm\tend_nm\tA_raw\tB_raw\tbackground_raw\tsample_net\tfit\tmean_residual\trms"]
    for i, bounds in enumerate(meta["intervals_nm"]):
        measured, predicted = r["observed"][i], r["fitted"][i]
        row = [*bounds, *raw[:, i], measured, predicted, measured - predicted, r["band_rms"][i]]
        rows.append("\t".join(map(str, row)))
    files["spectra.tsv"] = ("\n".join(rows) + "\n").encode()
    manifest = {
        **meta,
        "result_sha256": key,
        "files_sha256": {name: _sha(data) for name, data in files.items()},
        "method": (
            "Pixelwise nonnegative least squares. Subtract the same per-band background from "
            "each pixel and both reference means. Equal weight per measured interval."
        ),
        "units": (
            "Detector counts. A and B are fitted peak heights for the two net reference shapes, "
            "not concentrations or dye identities."
        ),
        "sampling": (
            "Full native YX maps. Rectangles are x, y, width, height in pixels, zero based. "
            "Spectra are means over valid sample pixels. Residual is observed minus fitted."
        ),
        "validity": (
            "Exclude any pixel at the digital ceiling in any band. Where valid.tif is zero the "
            "other maps contain zero padding, not measurements."
        ),
        "condition_limit": MAX_CONDITION,
    }
    files["manifest.json"] = (canonical_json(manifest) + "\n").encode()
    return comparison_zip(files, limit=56 * 1024**2)


def unmix(source, expected_sha256, areas, *, destination=None, result_sha256=None):
    """Recompute from pinned native pixels for both preview and no-replace export."""
    if (
        not isinstance(source, str)
        or not Path(source).is_absolute()
        or Path(source).suffix.lower() != ".lif"
        or not isinstance(expected_sha256, str)
        or not re.fullmatch("[0-9a-f]{64}", expected_sha256)
    ):
        raise ValueError("Choose the original Leica scan.")
    if (destination is None) != (result_sha256 is None):
        raise ValueError("Map this scan again before exporting.")
    with ExitStack() as pins:
        path, identity = _regular_file(source, "Leica file", pins=pins)

        def verify():
            if _stable_sha256(path, identity) != expected_sha256:
                raise ValueError("The scan changed. Open the original file again.")

        with path.open("rb") as stream:
            info = os.fstat(stream.fileno())
            if (info.st_dev, info.st_ino) != (identity.device, identity.inode):
                raise ValueError("The scan changed while opening.")
            cube = read_emission(stream, identity.size, preview=True)
            if cube is None:
                raise ValueError("Choose a Leica emission scan.")
            pixels, intervals = cube
        verify()
        try:
            report, raw, planes, valid = fit(pixels, areas)
        except Unresolved as exc:
            if destination is not None:
                raise
            return {"unresolved": str(exc)}
        meta = {
            "schema": "loci.lif-unmix/v1",
            "engine_version": ENGINE_VERSION,
            "source_sha256": expected_sha256,
            "shape_yx": list(valid.shape),
            "bit_depth": 8 * pixels.itemsize,
            "intervals_nm": intervals,
            "sample_summary": report,
            "maps_sha256": _sha(planes.tobytes()),
            "valid_sha256": _sha(valid.tobytes()),
        }
        key = _sha(canonical_json(meta).encode())
        if destination is None:
            maps = _maps(planes, valid)
            if _identity(path) != identity:
                raise ValueError("The scan changed during fitting. Open the original file again.")
            return {
                **report,
                "result_sha256": key,
                "source_sha256": expected_sha256,
                "maps": maps,
            }
        if key != result_sha256:
            raise ValueError("The selected regions changed. Map the scan again before exporting.")
        target = _validated_destination(None, destination, ".zip")
        if any(p.suffix.lower() in {".loci-study", ".loci-project"} for p in target.parents):
            raise ValueError("Save the maps outside the study directory.")
        archive = _archive(meta, key, raw, planes, valid)
        return {
            "archive_sha256": publish_bytes(target, archive, before_publish=verify),
            "result_sha256": key,
        }
